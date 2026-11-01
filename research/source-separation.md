# Separating musical parts by sound signature

Research guide, 2026-10-27. This is a reading map and a set of proposed experiments, not an implementation or a report of results.

## 1. What are we trying to recover?

Music Encoder should find individual musical parts: lead guitar and rhythm guitar should remain separate, even though both are guitars. Here, a **part** is the musical performance we want to follow. A **stem** can contain one part or a group of parts; an audio **channel** technically means something like left or right. The mixer will present each recovered part as a separate track.

The research terms are **music source separation**, **blind source separation**, **auditory scene analysis**, and, for our specific ambition, **instance-level separation**. Identifying an instrument is a classification task; reconstructing its audio is a separation task. Those are different objectives. [Deep Clustering](https://www.merl.com/publications/docs/TR2016-003.pdf) is a useful introduction to grouping sources without assigning permanent instrument classes.

A simplified mono mixture is:

$$
x(t) = s_1(t) + s_2(t) + \cdots + s_K(t)
$$

We observe the sum and try to estimate the individual sources. Many decompositions can explain the same sum, so this needs assumptions or learned knowledge about sounds. Recovering every original studio track from an arbitrary finished recording is not guaranteed. See the problem formulation in [MixIT](https://proceedings.neurips.cc/paper/2020/file/28538c394c36e4d5ea8ff5ad60562a93-Paper.pdf).

## 2. What could a sound signature contain?

**There is no single wavelength that identifies a guitar.** Frequency describes oscillations per second; pitch relates to the note. Timbre describes why different instruments playing the same note can sound different. It depends on spectral structure and how that structure changes over time. [AudioLabs: Timbre](https://www.audiolabs-erlangen.de/resources/MIR/FMP/C1/C1S3_Timbre.html).

Useful cues to investigate include:

- **Harmonics and spectral shape.** Many pitched sounds have energy near multiples of a fundamental frequency. Relative strengths help describe tone colour; the fundamental alone does not identify the source.
- **Transients and the amplitude envelope.** How a note starts, decays and ends carries information. A pluck and a bowed note can differ strongly here. Pitched instruments also have noisy attacks; drums can have tonal resonances.
- **Rhythm and repetition.** Related events and recurring phrases can provide evidence for grouping. REPET demonstrates how repeated accompaniment can be separated from a changing foreground; it does not separate every instrument. [REPET](https://interactiveaudiolab.github.io/assets/papers/Rafii-Pardo%20-%20REpeating%20Pattern%20Extraction%20Technique%20%28REPET%29%20A%20Simple%20Method%20for%20Music-Voice%20Separation%20-%20TALSP%202013.pdf).

The first two cues are illustrated in the [timbre tutorial](https://www.audiolabs-erlangen.de/resources/MIR/FMP/C1/C1S3_Timbre.html). None is an immutable fingerprint: register, playing technique and effects change the sound. Keeping one part together through those changes is a target for our experiments.

A **spectrogram** shows frequency content over time: time horizontally, frequency vertically and energy as brightness. The short-time Fourier transform (STFT) computes spectra of overlapping windows. Short windows help locate attacks; long windows better resolve nearby frequencies. It is a representation of the mixture, not already separated tracks. Start with [AudioLabs: Fourier analysis](https://www.audiolabs-erlangen.de/resources/MIR/FMP/C2/C2.html) and its [STFT conventions and examples](https://www.audiolabs-erlangen.de/resources/MIR/FMP/C2/C2_STFT-Conventions.html).

## 3. How does following a part become separation?

A possible spectral approach is:

```mermaid
flowchart TD
    A[Mixed audio] --> B[Overlapping time-frequency windows]
    B --> C[Learn which regions belong together]
    C --> D[Estimate a mask for each source]
    D --> E[Reconstruct separated audio]
```

A mask estimates which contributions to retain across time and frequency. Overlapping harmonics and phase make reconstruction harder than drawing boundaries around visible lines. Deep Clustering learns an **embedding**, a numerical representation, for each time-frequency region and groups similar embeddings. Banquet instead conditions mask estimation on an audio example. These are research examples, not a chosen architecture. [Deep Clustering](https://www.merl.com/publications/docs/TR2016-003.pdf), [Banquet, section 3](https://arxiv.org/html/2406.18747v2#S3).

**Reconstruction uses numerical data, not a screenshot.** The plotted spectrogram displays magnitude or energy; a complex-valued STFT also retains phase. A separator can estimate masks for the sources and apply them to the mixture's complex STFT, then use the inverse STFT to obtain separate waveforms. Reusing mixture phase is an approximation; other models estimate complex-valued source representations or waveforms directly. The inverse transform is established signal processing; accurately estimating each source's contribution, including overlapping sounds, is the learning problem. See [librosa: inverse STFT](https://librosa.org/doc/main/api/generated/librosa.istft.html) and the reconstruction options in the [Hybrid Transformer Demucs implementation](https://github.com/adefossez/demucs/blob/main/demucs/htdemucs.py).

**Training and inference are different stages.** A pretrained separator has already learned from a collection of recordings. Applying its fixed weights to a new song is inference and does not require retraining on that song. This distinction also applies to other ML methods; deep learning is one approach to learning transferable separation patterns. Building our own model would likewise aim to train across recordings and evaluate on held-out songs. The [Demucs model and inference documentation](https://github.com/adefossez/demucs/blob/main/docs/training.md#model-zoo) gives concrete pretrained examples. Pretrained category outputs do not automatically provide individual-part discovery.

For our project, **tracking** means preserving the same part's identity through note changes, rests and processing windows. Detecting a pitch trajectory alone will not recover chords, attacks and the rest of the source audio. Two parts can share a rhythm or play in unison, so grouping by rhythm alone is ambiguous. Our hypothesis is that multiple cues plus temporal context will be needed; this still needs testing.

## 4. Papers to read, in order

### 1. Hear the difference between attacks and sustained tones

[Harmonic/Percussive Separation Using Median Filtering](https://dafx10.iem.at/papers/DerryFitzGerald_DAFx10_P15.pdf), Derry FitzGerald, DAFx 2010.

Harmonic/percussive source separation (HPSS) exploits a visual difference: sustained pitched energy often forms horizontal structures in a spectrogram; short broadband attacks form vertical ones. Median filters produce harmonic and percussive components. Read the figures and method first.

**Limit:** These components are not instrument identities. A guitar or piano attack can go into the percussive output while its sustain goes into the harmonic output. This paper explicitly discusses that behaviour.

### 2. Use repeating musical structure

[REpeating Pattern Extraction Technique (REPET): A Simple Method for Music/Voice Separation](https://interactiveaudiolab.github.io/assets/papers/Rafii-Pardo%20-%20REpeating%20Pattern%20Extraction%20Technique%20%28REPET%29%20A%20Simple%20Method%20for%20Music-Voice%20Separation%20-%20TALSP%202013.pdf), Zafar Rafii and Bryan Pardo, IEEE TASLP 2013.

Build a model of repeated spectrogram patterns and use it to separate repeating background from varying foreground. Read Figure 1 and section II. This directly connects to the idea of recognising a recurring musical signature.

**Limit:** Several instruments can repeat together, and the lead can repeat too. Repetition provides a grouping cue, not a unique identifier for each part.

### 3. Learn what belongs to the same source

[Deep Clustering: Discriminative Embeddings for Segmentation and Separation](https://www.merl.com/publications/docs/TR2016-003.pdf), John R. Hershey, Zhuo Chen, Jonathan Le Roux and Shinji Watanabe, ICASSP 2016.

Learn representations that bring regions from the same source together, then cluster them to build masks. This is close to the idea of recognising sound signatures without requiring outputs permanently named guitar, bass or piano. Read sections 1 and 2 before the loss derivation.

**Limit:** The experiments concern speech. The method needs source-group supervision during training, and clustering does not magically determine the correct number of musical parts. Class-independent does not mean unsupervised.

### 4. Describe a target using sound

[A Stem-Agnostic Single-Decoder System for Music Source Separation Beyond Four Stems](https://arxiv.org/abs/2406.18747), Karn N. Watcharasupat and Alexander Lerch, ISMIR 2024; system name **Banquet**.

An audio example is encoded into a query that conditions separation through one shared decoder. Figure 1 and sections 3.2 and 4.1 explain that connection between a sound representation and extraction.

**Limit:** This is queried separation, not automatic discovery. Fine instrument categories and similar query embeddings do not establish separation of two individual guitars. User guidance remains a possible V2 idea.

### 5. Discover the targets automatically

[Music Source Separation via Stem Discovery](https://arxiv.org/abs/2609.30912), V. Valtteri Kallinen, Eloi Moliner, Lauri Juvela and Vesa Välimäki, September 2026 preprint. [Listening examples](https://research.spa.aalto.fi/publications/papers/mus3d/).

**MuS3D** generates source-query embeddings recursively from the mixture, then uses them to condition separation. Read Figure 1, sections 2.2 and 3, and the conclusion. It connects most directly to our automatic-discovery goal.

**Limits:** Evaluation uses 10-second segments; whole-song consistency remains open. Training merges tracks sharing a fine instrument label and combines all vocals, so this does not demonstrate our desired two-guitar separation. It still misses or misidentifies stems. Separation scores are calculated on detected targets, so discovery errors must also be considered. Treat this as a recent research direction, not a validated desktop solution.

### Useful side readings

- [AudioLabs: NMF](https://www.audiolabs-erlangen.de/resources/MIR/FMP/C8/C8S3_NMFbasic.html) explains a spectrogram as spectral templates multiplied by their activations over time. Its [NMF toolbox paper and demos](https://www.audiolabs-erlangen.de/resources/MIR/NMFtoolbox) introduce temporal templates. Components do not automatically correspond to whole instruments.
- [Hybrid Transformers for Music Source Separation](https://arxiv.org/abs/2211.08553), Simon Rouard, Francisco Massa and Alexandre Défossez, 2022 preprint, combines waveform and spectral representations with attention. Read for temporal context and a comparison baseline; it is not evidence of arbitrary part discovery. The [author's Demucs repository](https://github.com/adefossez/demucs) documents pretrained models and their use. Its six-source variant adds guitar and piano categories, with limitations noted by the authors; it does not separate lead and rhythm guitar into distinct performances. This is a reference and possible baseline, not a selected project architecture.
- [Unsupervised Sound Separation Using Mixture Invariant Training](https://papers.neurips.cc/paper_files/paper/2020/hash/28538c394c36e4d5ea8ff5ad60562a93-Abstract.html), Scott Wisdom and collaborators, NeurIPS 2020, trains by mixing mixtures and learning outputs that reconstruct the original mixtures. Useful if isolated training sources are scarce; it does not guarantee outputs match our definition of musical parts.

## 5. Small notebook questions for us

These are proposed experiments, with no results yet:

1. **Visualise isolated sounds.** Compare the same pitch played on different instruments, then different pitches on one instrument. Inspect attacks, harmonic strengths and decay before looking at mixtures.
2. **Make a controlled two-part mixture.** Keep the isolated references. Try HPSS, then NMF or repetition-based grouping, and listen to exactly what each assumption preserves or loses.
3. **Challenge identity.** Compare two different instruments with two guitars. Add shared rhythm, unison, crossing melodies, silence/re-entry and a clean-to-distorted change in one part. Can each output follow the same performance throughout?
4. **Test which cues help.** Compare a learned separator using local information with versions that add temporal context or an auxiliary cue. Keep data and evaluation fixed; otherwise improvements cannot be attributed to the cue.

Before training, define one labelled example as a mixture plus the individual performances we want back. If training data combines both guitars into one target, it does not directly supervise their separation. Architecture, output-count handling and training budget remain decisions for Arthur and collaborators.

## 6. Data and evidence to keep honest

[MoisesDB](https://arxiv.org/abs/2307.15913), Pereira and collaborators, ISMIR 2023, contains 240 songs with individual sources and a hierarchical stem taxonomy. Inspect source files rather than assuming an instrument category equals a single performance. Its [official repository](https://github.com/moises-ai/moises-db#licensing) states **CC BY-NC-SA 4.0** for the dataset.

[MUSDB18](https://sigsep.github.io/datasets/musdb.html) is useful for conventional four-stem comparisons but cannot validate individual guitar separation: its targets are vocals, drums, bass and other. The provider restricts use to academic purposes and lists constituent recording licences. Dataset access and source-code licences are separate; neither implies permission to redistribute recordings or model weights.

For our own study, start with recordings we own or have appropriate permission to use. Split by song, preferably also performer, before extracting windows so excerpts from the same recording do not leak into training and test sets.

Evaluate source recovery and identity, not only whether the outputs add back to the mix. That sum is a sanity check: returning the mixture as one output can satisfy it without separating anything. Match anonymous outputs to references consistently across each evaluation excerpt, and record missing/extra sources and identity swaps. Compare audio with **SI-SDR**, specifying the implementation and treatment of silent targets, alongside listening checks for bleed, missing attacks and altered tone. [Le Roux and collaborators, SDR - Half-Baked or Well Done?, ICASSP 2019](https://merl.com/publications/TR2019-013).

The question to carry into the first experiment: **which combination of cues keeps a musical performance together while separating another similar performance?**
