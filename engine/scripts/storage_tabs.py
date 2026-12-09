"""Score the guitar and bass tabs of one separated song against its true notes (MIDI), with the
parts stored as float WAV (v0.4.1), as 16-bit FLAC (the storage prototype: plain rounding) and as
16-bit FLAC with TPDF dither, plus the float parts again and with random noise of half a 16-bit
step, to tell the format's effect from the tab's own sensitivity (docs/ideas/STORAGE.md,
"Prototype"). Made for Tiny AAM songs (CC BY 4.0), which come with one MIDI file per instrument.

    python engine/scripts/storage_tabs.py <float WAV run> <scratch dir> <guitar .mid> <bass .mid> <out.json>

Run with the engine's interpreter and PYTHONPATH=engine/src. Writes only into <scratch dir>,
which the caller deletes afterwards (one song at a time).
"""
import io
import json
import shutil
import struct
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import storage_measure as sm  # noqa: E402
import soundfile as sf  # noqa: E402
from music_encoder_engine import storage  # noqa: E402
from music_encoder_engine.playalong.common import make_reporter  # noqa: E402
from music_encoder_engine.playalong.tab import run_tab  # noqa: E402


def midi_notes(path: Path) -> list[tuple[float, int]]:
    """(onset seconds, pitch) of every note in a standard MIDI file, with its tempo map."""
    data = path.read_bytes()
    assert data[:4] == b"MThd"
    _, ntracks, division = struct.unpack(">HHH", data[8:14])
    pos, events = 14, []
    for _ in range(ntracks):
        assert data[pos:pos + 4] == b"MTrk"
        length = struct.unpack(">I", data[pos + 4:pos + 8])[0]
        i, end, tick, status = pos + 8, pos + 8 + length, 0, 0
        while i < end:
            delta = 0
            while True:
                b = data[i]; i += 1
                delta = (delta << 7) | (b & 0x7F)
                if b < 0x80:
                    break
            tick += delta
            b = data[i]
            if b == 0xFF:
                kind, i = data[i + 1], i + 2
                ln = 0
                while True:
                    c = data[i]; i += 1
                    ln = (ln << 7) | (c & 0x7F)
                    if c < 0x80:
                        break
                if kind == 0x51:
                    events.append((tick, 0, "tempo", int.from_bytes(data[i:i + 3], "big")))
                i += ln
                continue
            if b in (0xF0, 0xF7):
                i += 1
                ln = 0
                while True:
                    c = data[i]; i += 1
                    ln = (ln << 7) | (c & 0x7F)
                    if c < 0x80:
                        break
                i += ln
                continue
            if b & 0x80:
                status, i = b, i + 1
            kind = status & 0xF0
            n = 1 if kind in (0xC0, 0xD0) else 2
            args = data[i:i + n]; i += n
            if kind == 0x90 and args[1] > 0:
                events.append((tick, 1, "on", args[0]))
        pos = end
    events.sort()
    tempo, last_tick, seconds, notes = 500000, 0, 0.0, []
    for tick, _, kind, value in events:
        seconds += (tick - last_tick) * tempo / 1e6 / division
        last_tick = tick
        if kind == "tempo":
            tempo = value
        else:
            notes.append((seconds, value))
    return notes


def score(found: list[tuple[float, int]], truth: list[tuple[float, int]], tol=0.05) -> dict:
    used, hit = set(), 0
    for t, p in found:
        for j, (u, q) in enumerate(truth):
            if j not in used and q == p and abs(u - t) <= tol:
                used.add(j); hit += 1
                break
    prec = hit / len(found) if found else 0.0
    rec = hit / len(truth) if truth else 0.0
    f = 2 * prec * rec / (prec + rec) if prec + rec else 0.0
    return {"notes": len(found), "truth": len(truth), "correct": hit,
            "precision": round(prec, 3), "recall": round(rec, 3), "f": round(f, 3)}


def dithered_flac(wav: Path, out: Path) -> None:
    """The prototype's FLAC, but with TPDF dither (two uniform +-half steps) before rounding."""
    r = sm.result_of(wav)
    out.mkdir(parents=True)
    (out / "stems").mkdir()
    rng = np.random.default_rng(11)
    files = [s["path"] for s in r["stems"]] + [r["mix"]["path"]]
    peak = max(float(np.max(np.abs(storage.read_part(wav / f)[0]))) for f in files)
    gain = storage.HEADROOM / peak if peak > storage.HEADROOM else 1.0
    for rel in files:
        a, sr = storage.read_part(wav / rel)
        x = a.T * (gain * 32768.0)
        x = x + rng.uniform(-0.5, 0.5, x.shape) + rng.uniform(-0.5, 0.5, x.shape)
        ints = np.clip(np.rint(x), -32768, 32767).astype(np.int16)
        sf.write(str(out / Path(rel).with_suffix(".flac")), ints, sr, subtype="PCM_16", format="FLAC")
    r["separator"].update({"stem_gain": gain, "format": "flac"})
    r["audio"]["sample_format"] = "int16"
    for s in r["stems"]:
        s["path"] = str(Path(s["path"]).with_suffix(".flac")).replace("\\", "/")
    r["mix"]["path"] = "mix.flac"
    (out / "result.json").write_text(json.dumps(r), encoding="utf-8")


def tab_notes(run: Path, part: str) -> list[tuple[float, int]]:
    shutil.rmtree(run / "playalong", ignore_errors=True)
    path = run_tab(run, part, make_reporter(io.StringIO(), True))
    tab = json.loads(Path(path).read_text(encoding="utf-8"))
    return sorted((round(float(n["start"]), 3), int(n["midi"])) for n in tab["notes"])


def noisy_copy(wav: Path, out: Path) -> None:
    """The float run with independent uniform noise of +-half a 16-bit step on every part."""
    sm.copy_run(wav, out)
    rng = np.random.default_rng(7)
    for s in sm.result_of(out)["stems"]:
        a, sr = storage.read_part(out / s["path"])
        storage.write_part(out / s["path"], a + rng.uniform(-0.5, 0.5, a.shape).astype(np.float32) / 32768, sr, storage.WAV)


def main() -> None:
    wav, work = Path(sys.argv[1]), Path(sys.argv[2])
    truth = {"guitar": midi_notes(Path(sys.argv[3])), "bass": midi_notes(Path(sys.argv[4]))}
    flac, dith, noisy = work / "flac", work / "flac-dither", work / "noisy"
    sm.to_flac(wav, flac)
    dithered_flac(wav, dith)
    noisy_copy(wav, noisy)
    runs = (("wav", wav), ("wav_again", wav), ("wav_plus_half_step_noise", noisy), ("flac", flac), ("flac_dither", dith))
    report = {"sizes_mb": {k: round(sm.folder_bytes(d) / 1e6, 1) for k, d in (("wav", wav), ("flac", flac), ("flac_dither", dith))}}
    for part in ("guitar", "bass"):
        found = {k: tab_notes(d, part) for k, d in runs}
        report[part] = {k: score(v, truth[part]) for k, v in found.items()}
        for k, v in found.items():
            report[part][k]["same_as_wav_within_50ms"] = score(v, found["wav"])["correct"]
    Path(sys.argv[5]).write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report))


if __name__ == "__main__":
    main()
