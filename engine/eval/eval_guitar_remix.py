"""Guitar SDR on artificial mixes: real guitar recordings (GuitarSet) over MUSDB backing.

Usage: python eval/eval_guitar_remix.py <musdb_dir> <guitarset_mic_dir> <work_dir> <engine_exe>
                                        [limit] [--model NAME] [--keep-stems]

MUSDB has no guitar stem, so it cannot score a guitar output. For each of the 50 MUSDB test
clips this script builds a new 7-second mix:

    mix = MUSDB vocals + drums + bass (ground truth, the "other" stem is left out)
          + one GuitarSet excerpt (solo acoustic guitar, microphone recording, CC BY 4.0)

The guitar is duplicated to both channels and scaled to the level the clip's own "other" stem
had (or 12 dB below the backing when that stem is near-silent). The mix goes through the same
path as eval_musdb.py: AAC MP4 -> engine CLI -> stems -> museval.

What it reports per model, as median SDR over the clips against the true guitar:
- `guitar`: the model's guitar stem (6-stem models only).
- `non_vbd`: guitar + piano + other stems summed, i.e. everything that is not vocals, drums or
  bass. For a 4-stem model this is just its "other" stem. Since the true guitar is the only
  such instrument in these mixes, the gap between `guitar` and `non_vbd` is what the model
  loses by sending guitar to the wrong stem.
- `guitar_share`: energy of the guitar stem / energy of guitar + piano + other stems.
- `present_counts`: in how many clips the engine flagged each stem as present. Nothing in
  these mixes is a piano or an "other" instrument, so those two counts are false alarms.

`--with-other` builds the harder version: MUSDB's "other" stem (keyboards, synths, strings and,
in some songs, guitars) stays in the backing, so the model has to tell the added guitar from
other pitched instruments. Where the song already has a guitar in "other", a correct model
puts it in the guitar stem too and is marked down for it, so these scores are a floor and are
only good for comparing models on the same clips. `non_vbd` is not reported in that mode.

Limits, stated plainly: the guitar and the backing come from different songs (different key
and tempo), the guitar is always one centred acoustic guitar, and there is no electric or
distorted guitar and no second pitched instrument to confuse it with. It measures "can the
model pull a real guitar out of a busy mix", not guitar separation on real songs.

GuitarSet: https://zenodo.org/records/3371780 (audio_mono-mic.zip, 657 MB). Keep it and the
work directory outside the repository.
"""
import argparse
import json
import os
import shutil
import statistics
import subprocess
import time
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

import musdb
import museval
import numpy as np
import soundfile as sf

CLIP_OFFSET_S = 4.0  # skip the count-in / first notes of each GuitarSet take


def rms(x: np.ndarray) -> float:
    return float(np.sqrt(np.mean(x ** 2)))


def build_mix(track, guitar_path: Path, with_other: bool = False):
    """Return (mix, guitar, backing), each (samples, 2) float32 at 44.1 kHz. `backing` is
    everything in the mix that is not the added guitar."""
    n = track.audio.shape[0]
    backing = (track.targets["vocals"].audio + track.targets["drums"].audio
               + track.targets["bass"].audio).astype(np.float32)
    if with_other:
        backing = backing + track.targets["other"].audio.astype(np.float32)
    g, sr = sf.read(guitar_path, dtype="float32", always_2d=True)
    assert sr == 44100, sr
    start = int(CLIP_OFFSET_S * sr)
    g = g[start:start + n, 0]
    if len(g) < n:
        g = np.pad(g, (0, n - len(g)))
    other_rms, backing_rms = rms(track.targets["other"].audio), rms(backing)
    target = other_rms if other_rms > backing_rms * 10 ** (-20 / 20) else backing_rms * 10 ** (-12 / 20)
    g = g * (target / (rms(g) + 1e-9))
    guitar = np.stack([g, g], axis=1).astype(np.float32)
    return backing + guitar, guitar, backing


def sdr_of(reference: np.ndarray, rest: np.ndarray, estimate: np.ndarray, mix: np.ndarray) -> float | None:
    """Median over 1-second frames of museval's SDR for `estimate` against `reference`."""
    refs = np.stack([reference, rest])
    ests = np.stack([estimate, mix - estimate])
    sdr, _, _, _ = museval.evaluate(refs, ests, win=44100, hop=44100)
    v = sdr[0][np.isfinite(sdr[0])]
    return float(np.median(v)) if len(v) else None


_CACHE = {}


def _inputs(musdb_dir: str, guitarset: str):
    key = (musdb_dir, guitarset)
    if key not in _CACHE:
        takes = sorted(Path(guitarset).glob("*_mic.wav"))
        assert len(takes) == 360, f"expected the 360 GuitarSet mic takes, found {len(takes)}"
        _CACHE[key] = (musdb.DB(root=musdb_dir, subsets="test").tracks, takes)
    return _CACHE[key]


def take_for(index: int, takes: list) -> Path:
    return takes[(index * 7) % len(takes)]  # 7 is coprime with 360: spreads over players and styles


def score_clip(musdb_dir: str, guitarset: str, index: int, clip_dir: str, keep: bool, wall: float,
               with_other: bool = False) -> dict:
    """Runs in a worker process: rebuild the (deterministic) mix and score the engine's stems."""
    tracks, takes = _inputs(musdb_dir, guitarset)
    tr, take, d = tracks[index], take_for(index, takes), Path(clip_dir)
    mix, guitar, backing = build_mix(tr, take, with_other)
    res = json.loads((d / "out" / "result.json").read_text(encoding="utf-8"))
    n = len(mix)
    stems = {}
    for s in res["stems"]:
        x, _ = sf.read(d / "out" / s["path"], dtype="float32")
        stems[s["name"]] = x[:n] if len(x) >= n else np.pad(x, ((0, n - len(x)), (0, 0)))
    non_vbd = sum(stems[k] for k in ("guitar", "piano", "other") if k in stems)
    row = {"track": tr.name, "take": take.name,
           "guitar_rel_backing_db": round(20 * np.log10(rms(guitar) / rms(backing)), 1), "wall_s": round(wall, 1),
           "present": {s["name"]: s["present"] for s in res["stems"]}}
    if {"vocals", "drums", "bass"} <= set(stems) and not with_other:  # needs guitar to be the only such part
        row["non_vbd"] = sdr_of(guitar, backing, non_vbd, mix)
    if "guitar" in stems:
        row["guitar"] = sdr_of(guitar, backing, stems["guitar"], mix)
        row["guitar_share"] = float(np.sum(stems["guitar"] ** 2) / (sum(
            np.sum(stems[k] ** 2) for k in ("guitar", "piano", "other") if k in stems) + 1e-12))
    if not keep:
        shutil.rmtree(d / "out")
    return row


def _finished(clip_dir: Path) -> bool:
    """True if an earlier run left a complete engine output for this clip."""
    try:
        json.loads((clip_dir / "out" / "result.json").read_text(encoding="utf-8"))
        return True
    except (OSError, ValueError):
        return False


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("musdb"), ap.add_argument("guitarset"), ap.add_argument("work"), ap.add_argument("exe")
    ap.add_argument("limit", nargs="?", type=int)
    ap.add_argument("--model")
    ap.add_argument("--keep-stems", action="store_true")
    ap.add_argument("--with-other", action="store_true",
                    help="keep MUSDB's 'other' stem in the backing (harder: other pitched instruments play)")
    ap.add_argument("--score-workers", type=int, default=4)
    ap.add_argument("--resume", action="store_true",
                    help="reuse stems a previous --keep-stems run left in <work_dir>; only score them")
    a = ap.parse_args()
    work = Path(a.work)
    work.mkdir(parents=True, exist_ok=True)
    tracks, takes = _inputs(a.musdb, a.guitarset)
    tracks = tracks[: a.limit] if a.limit else tracks
    engine_env = dict(os.environ)  # scoring workers get one maths thread each; the engine does not
    for var in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS"):
        os.environ[var] = "1"
    rows: list = [None] * len(tracks)
    pending = {}
    with ProcessPoolExecutor(max_workers=a.score_workers) as pool:
        for i, tr in enumerate(tracks):
            d = work / f"t{i:02d}"
            d.mkdir(exist_ok=True)
            if a.resume and _finished(d):
                pending[pool.submit(score_clip, a.musdb, a.guitarset, i, str(d), a.keep_stems, 0.0,
                                    a.with_other)] = i
                continue
            mix, _, _ = build_mix(tr, take_for(i, takes), a.with_other)
            wav, mp4 = d / "mix.wav", d / "mix.mp4"
            sf.write(wav, mix, 44100, subtype="FLOAT")
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=320x240:r=10",
                            "-i", str(wav), "-shortest", "-c:v", "libx264", "-c:a", "aac", "-b:a", "256k", str(mp4)],
                           check=True)
            wav.unlink()
            cmd = [a.exe, "process", str(mp4), "--out", str(d / "out"), "--json"]
            if a.model:
                cmd += ["--model", a.model]
            t0 = time.time()
            p = subprocess.run(cmd, capture_output=True, text=True, env=engine_env)
            mp4.unlink()
            if p.returncode != 0:
                rows[i] = {"track": tr.name, "error": p.stdout[-500:] + p.stderr[-500:]}
                print(f"[{i}] ENGINE ERROR", flush=True)
                continue
            pending[pool.submit(score_clip, a.musdb, a.guitarset, i, str(d), a.keep_stems, time.time() - t0,
                                a.with_other)] = i
        for fut in as_completed(pending):
            i = pending[fut]
            try:
                rows[i] = row = fut.result()
            except Exception as exc:
                rows[i] = {"track": tracks[i].name, "error": f"scoring failed: {exc!r}"}
                print(f"[{i}] {rows[i]['error']}", flush=True)
                continue
            print(f"[{i}] {row['take'][:28]:28s} over {row['track'][:30]:30s} " + " ".join(
                f"{k}={row[k]:.2f}" for k in ("guitar", "non_vbd", "guitar_share") if row.get(k) is not None), flush=True)
    ok = [r for r in rows if "error" not in r]
    summary = {"model": a.model or "(engine default)", "with_other": a.with_other,
               "clips_ok": len(ok), "clips": len(rows)}
    for k in ("guitar", "non_vbd", "guitar_share"):
        v = [r[k] for r in ok if r.get(k) is not None]
        if v:
            summary[f"median_{k}"] = round(statistics.median(v), 2)
            summary[f"mean_{k}"] = round(statistics.mean(v), 2)
    (work / "results.json").write_text(json.dumps({"summary": summary, "clips": rows}, indent=1), encoding="utf-8")
    print("\nSUMMARY", json.dumps(summary))


if __name__ == "__main__":
    main()
