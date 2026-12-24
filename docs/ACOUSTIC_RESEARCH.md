# Acoustic guitar decoding in Toolshed 0.5.1

Desktop and Android opt into the new decoder for fresh guitar tabs from guitar or other stems and v3 chords with either stem. Bass tabs, ChordNet and v2 bypass it. Existing projects keep their saved results. Update the desktop engine when prompted. Set TOOLSHED_ACOUSTIC=0 on desktop for stock behavior. Standalone Python uses TOOLSHED_ACOUSTIC=1 to opt in.

On first use the engine retrieves Toolshed-acoustic-v1.npz (14,441 bytes) from the GitHub release. It verifies the SHA-256 before loading numeric arrays without pickle. If unavailable, it uses the acoustic algorithm without learned scores. The decoder uses detected notes, a fit to string overtones and a hand-position search. Chords use pitch-class strengths and harmonic templates. A two-log-unit preference for the original chord limits overrides. Where the underlying triad agrees, the original seventh and bass survive. The phone uses a NumPy approximation for nonnegative least squares.

## Training and evaluation

We extracted aligned features from the authorized local [GuitarSet](https://zenodo.org/records/3371780) library by Q. Xi, R. M. Bittner, J. Pauwels, X. Ye and J. P. Bello, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The release contains fitted parameters. No audio or reference tracks are included.

360 performances, six players, 15 accompaniment families. We checked file hashes and timing, matched detected pitches to unused same-pitch reference onsets within 50 ms and assigned chord windows by midpoint. The feature database has 45,426 matched notes and 11,317 labeled chord windows. Index players and sorted accompaniment families from zero. Fit on players 0?3 and families 0?8 (16,375 notes, 3,942 chord windows), validate on player 4 and families 9?11, reserve player 5 and families 12?14 for the final comparison. Cross-split combinations were excluded. Neither IDs nor targets are model inputs.

Two independent training runs on Sim produced boosted trees and small network ensembles. With the hand search, validation tab F1 was 69.03% for trees and 68.67% for networks. Both raw chord classifiers trailed stock. With the stock preference, the network matched stock at 93.94% on five validation takes, versus 93.69% for trees. We combined the string trees and guarded chord network before final scoring.

| Reserved development recordings | Stock | Selected |
|---|---:|---:|
| Exact pitch, string and onset F1, 12 takes | 55.82% | 68.75% |
| Timed major/minor accuracy, 6 takes | 94.36% | 94.59% |

These are mean per-take scores on cached engine detections, including missed notes. Chords use a 10 ms grid and collapse sevenths to triads for both systems. The chord difference is too small to establish an improvement. The entire library was used in earlier exploratory comparisons, so these results are not an independent blind test. Performer and family separation does not prove unrelated musical material. Full mixes, different instruments and Android's numerical approximation need independent validation.

Run python -m pytest -q tests/test_acoustic.py from engine with PYTHONPATH=src. For integration set LOCAL_GUITAR_WAV to an authorized guitar WAV with Basic Pitch and the release model cached.

## Other candidates

TabCNN reached 68.8% but [the study](https://arxiv.org/abs/2405.14679) used GuitarSet in training. Exact take overlap is unresolved. Exclude all GuitarSet from blind scoring. [Original weights](https://zenodo.org/records/11406378) and [GGUF conversion](https://huggingface.co/cstr/tabcnn-GGUF) indicate [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Redistribution requires credit, source and license links, retained notices, identification of changes including conversion, and no additional restrictions. No weights bundled. This assessment does not clear underlying third-party material.
