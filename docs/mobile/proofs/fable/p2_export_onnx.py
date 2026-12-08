"""Proof 2: can HT Demucs 6 leave PyTorch? Export its network to ONNX with the STFT outside.

Phone runtimes (ONNX Runtime Mobile, Core ML, LiteRT, ExecuTorch) do not take complex tensors
or torch.stft. HTDemucs uses them only at the two ends, so this script cuts the model in three:
    host code:  STFT of the window  ->  "complex as channels" real tensor
    ONNX graph: everything learned (two U-Nets and the cross transformer), real tensors only
    host code:  inverse STFT of the spectral output, plus the waveform output
and checks the ONNX graph gives the same stems as the original PyTorch model.

Run (from engine/):  python ../docs/mobile/proofs/fable/p2_export_onnx.py <out_dir_outside_repo>
Writes htdemucs_6s_core.onnx (weights!) into <out_dir>, which must not be inside the repository.
"""
import json, sys, time
from pathlib import Path
import numpy as np, torch
from einops import rearrange

out_dir = Path(sys.argv[1]); out_dir.mkdir(parents=True, exist_ok=True)
from music_encoder_engine.separation.demucs_separator import DemucsSeparator
from music_encoder_engine.synth import band_mix, to_stereo

sep = DemucsSeparator("htdemucs_6s"); sep.load("cpu")
model = sep.model.models[0].eval()
SR = 44100; SEG = int(model.segment * SR)


class Core(torch.nn.Module):
    """HTDemucs.forward (demucs 4.1, htdemucs.py) without _spec, _mask and _ispec."""

    def __init__(self, m):
        super().__init__(); self.m = m

    def forward(self, mag, mix):  # mag (B,4,2048,T) real, mix (B,2,SEG)
        m = self.m
        x = mag
        B, C, Fq, T = x.shape
        mean = x.mean(dim=(1, 2, 3), keepdim=True); std = x.std(dim=(1, 2, 3), keepdim=True)
        x = (x - mean) / (1e-5 + std)
        xt = mix
        meant = xt.mean(dim=(1, 2), keepdim=True); stdt = xt.std(dim=(1, 2), keepdim=True)
        xt = (xt - meant) / (1e-5 + stdt)
        saved, saved_t, lengths, lengths_t = [], [], [], []
        for idx, encode in enumerate(m.encoder):
            lengths.append(x.shape[-1]); inject = None
            if idx < len(m.tencoder):
                lengths_t.append(xt.shape[-1]); tenc = m.tencoder[idx]; xt = tenc(xt)
                if not tenc.empty: saved_t.append(xt)
                else: inject = xt
            x = encode(x, inject)
            if idx == 0 and m.freq_emb is not None:
                frs = torch.arange(x.shape[-2], device=x.device)
                emb = m.freq_emb(frs).t()[None, :, :, None].expand_as(x)
                x = x + m.freq_emb_scale * emb
            saved.append(x)
        if m.crosstransformer:
            if m.bottom_channels:
                b, c, f, t = x.shape
                x = rearrange(x, "b c f t-> b c (f t)"); x = m.channel_upsampler(x)
                x = rearrange(x, "b c (f t)-> b c f t", f=f); xt = m.channel_upsampler_t(xt)
            x, xt = m.crosstransformer(x, xt)
            if m.bottom_channels:
                x = rearrange(x, "b c f t-> b c (f t)"); x = m.channel_downsampler(x)
                x = rearrange(x, "b c (f t)-> b c f t", f=f); xt = m.channel_downsampler_t(xt)
        for idx, decode in enumerate(m.decoder):
            skip = saved.pop(-1); x, pre = decode(x, skip, lengths.pop(-1))
            offset = m.depth - len(m.tdecoder)
            if idx >= offset:
                tdec = m.tdecoder[idx - offset]; length_t = lengths_t.pop(-1)
                if tdec.empty:
                    pre = pre[:, :, 0]; xt, _ = tdec(pre, None, length_t)
                else:
                    skip = saved_t.pop(-1); xt, _ = tdec(xt, skip, length_t)
        S = len(m.sources)
        x = x.view(B, S, -1, Fq, T) * std[:, None] + mean[:, None]
        xt = xt.view(B, S, -1, SEG) * stdt[:, None] + meant[:, None]
        return x, xt


def pre(m, mix):
    z = m._spec(mix)
    return m._magnitude(z), z


def post(m, z, x, xt):
    return xt + m._ispec(m._mask(z, x), SEG)


mix = torch.from_numpy(to_stereo(sum(band_mix(8.0, SR).values())).astype(np.float32)[:, :SEG])[None]
core = Core(model).eval()
res = {"segment_samples": SEG}
with torch.inference_mode():
    ref = model(mix)
    mag, z = pre(model, mix)
    x, xt = core(mag, mix)
    split = post(model, z, x, xt)
res["torch_split_vs_original_max_abs"] = float((split - ref).abs().max())
res["input_shapes"] = {"mag": list(mag.shape), "mix": list(mix.shape)}

path = out_dir / "htdemucs_6s_core.onnx"
errors = {}
for name, kw in (("dynamo", dict(dynamo=True)), ("torchscript", dict(dynamo=False, opset_version=17))):
    try:
        t = time.perf_counter()
        torch.onnx.export(core, (mag, mix), str(path), input_names=["mag", "mix"],
                          output_names=["spec_out", "wave_out"], **kw)
        res["exporter"] = name; res["export_s"] = round(time.perf_counter() - t, 1); break
    except Exception as exc:  # keep the reason: it is the finding if both fail
        errors[name] = f"{type(exc).__name__}: {str(exc)[:300]}"
res["export_errors"] = errors
if "exporter" in res:
    import onnx, onnxruntime as ort
    files = [p for p in out_dir.iterdir() if p.name.startswith("htdemucs_6s_core.onnx")]
    res["onnx_mb"] = round(sum(p.stat().st_size for p in files) / 2**20, 1)
    g = onnx.load(str(path), load_external_data=False)
    ops = sorted({n.op_type for n in g.graph.node})
    res["opset"] = g.opset_import[0].version; res["nodes"] = len(g.graph.node); res["op_types"] = ops
    so = ort.SessionOptions(); so.intra_op_num_threads = 4
    s = ort.InferenceSession(str(path), so, providers=["CPUExecutionProvider"])
    ox, oxt = s.run(None, {"mag": mag.numpy(), "mix": mix.numpy()})
    got = post(model, z, torch.from_numpy(ox), torch.from_numpy(oxt))
    err = (got - ref)
    res["onnx_vs_original_max_abs"] = float(err.abs().max())
    res["onnx_vs_original_snr_db"] = round(float(10 * torch.log10(ref.pow(2).sum() / err.pow(2).sum())), 1)
print(json.dumps(res, indent=1))
