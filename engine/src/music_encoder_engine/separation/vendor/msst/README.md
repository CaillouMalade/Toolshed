# Vendored model definitions

Network definitions copied from
[ZFTurbo/Music-Source-Separation-Training](https://github.com/ZFTurbo/Music-Source-Separation-Training)
at commit `a939b38dcf606c6e444aadacd133ef741e4df507` (2026-12-02), MIT licence (see `LICENSE`).
That repository is not a pip package, and the community checkpoints only load into exactly
this code, so the five files the engine needs are kept here.

| file here | upstream file | change (besides the origin comment at the top) |
|---|---|---|
| `attend.py` | `models/bs_roformer/attend.py` | none |
| `bs_roformer.py` | `models/bs_roformer/bs_roformer.py` | import of `Attend` made relative |
| `mel_band_roformer.py` | `models/bs_roformer/mel_band_roformer.py` | import of `Attend` made relative |
| `scnet.py` | `models/scnet/scnet.py` | import of `SeparationNet` points to `scnet_separation` |
| `scnet_separation.py` | `models/scnet/separation.py` | renamed only |

Each file starts with a short comment saying where it comes from and under which licence; the
upstream files have no header of their own.

The RoFormer code derives from lucidrains' [BS-RoFormer](https://github.com/lucidrains/BS-RoFormer)
(MIT, Copyright (c) 2023 Phil Wang); SCNet from the authors'
[starrytong/SCNet](https://github.com/starrytong/SCNet) (MIT, Copyright (c) 2024 starrytong).
`LICENSE` reproduces all three copyright notices: the upstream repository's licence file names
only its own author, so the notices of the two projects it copied from were added here from
their repositories (read on 2026-12-04).

Only code is vendored. Weights are downloaded at runtime (`../../weights.py`) and have their
own, separate licence status: see `THIRD_PARTY_NOTICES.md` at the top of the repository and
`docs/justification/engine.md`, section 11.8.
