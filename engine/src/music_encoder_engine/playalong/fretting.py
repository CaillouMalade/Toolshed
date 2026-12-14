"""Choose a string and fret for every note: the playability rule behind the draft tab.

The same pitch can be played in several places on a guitar (E4 is the open first string, the
fifth fret of the second, the ninth of the third...). The tab picks, for the whole piece at
once, the positions that keep the fretting hand still, with dynamic programming (Viterbi):

1. Notes that start within `CHORD_WINDOW_S` of each other are one event (a chord, or a note).
2. For each event, every way to put its notes on distinct strings within reach of one hand
   (`MAX_STRETCH` frets between the lowest and highest fretted note) is a candidate.
3. A candidate's own cost: how high up the neck it sits and how wide it stretches.
   Its cost from the previous candidate: how far the hand moves. The hand covers four frets
   (one per finger, `HAND_SPAN`), so a note inside that window costs nothing; one outside
   shifts the window just enough to reach it. Big jumps cost more, moves after a long rest less.
4. The cheapest path through all events wins. Open strings need no hand, so they are cheap
   and never move it.

Every weight is a named constant, explained in docs/justification/engine.md, section 16.
No learning: the rule is deterministic and the same notes always give the same tab.
"""

from __future__ import annotations

from dataclasses import dataclass
from itertools import product

GUITAR_TUNING = (40, 45, 50, 55, 59, 64)  # E2 A2 D3 G3 B3 E4, lowest string first
BASS_TUNING = (28, 33, 38, 43)  # E1 A1 D2 G2
GUITAR_FRETS = 22
BASS_FRETS = 20

CHORD_WINDOW_S = 0.05  # notes starting this close together are played together
MAX_STRETCH = 4  # frets between the lowest and highest fretted note of one chord (a 5-fret span)
MAX_CANDIDATES = 48  # per event, cheapest first; keeps long chords fast

W_HEIGHT = 0.08  # per fret of hand position: lower positions are easier and more common
W_STRETCH = 0.6  # per fret of stretch inside a chord
W_MOVE = 1.0  # per fret the hand moves between events
W_BIG_JUMP = 1.5  # extra per fret beyond JUMP_FREE frets
JUMP_FREE = 4
REST_DISCOUNT_S = 1.0  # a rest this long or longer halves the cost of moving
OPEN_BONUS = 0.1  # an open string is slightly cheaper than the same note fretted
HAND_SPAN = 3  # the hand reaches its index finger's fret and the three above without moving


@dataclass(frozen=True)
class Instrument:
    name: str
    tuning: tuple[int, ...]  # MIDI note of each open string, lowest string first
    frets: int

    @property
    def lowest(self) -> int:
        return self.tuning[0]

    @property
    def highest(self) -> int:
        return self.tuning[-1] + self.frets


GUITAR = Instrument("guitar", GUITAR_TUNING, GUITAR_FRETS)
BASS = Instrument("bass", BASS_TUNING, BASS_FRETS)
INSTRUMENTS = {"guitar": GUITAR, "bass": BASS}


@dataclass
class Note:
    start: float
    end: float
    midi: int
    velocity: float = 1.0


@dataclass
class Placed:
    start: float
    end: float
    midi: int
    velocity: float
    string: int  # 0 = the lowest string
    fret: int


def group_events(notes: list[Note], window: float = CHORD_WINDOW_S) -> list[list[Note]]:
    """Notes sorted by start, grouped into events whose notes start within `window` of the first."""
    events: list[list[Note]] = []
    for n in sorted(notes, key=lambda n: (n.start, n.midi)):
        if events and n.start - events[-1][0].start <= window:
            events[-1].append(n)
        else:
            events.append([n])
    return events


def positions(midi: int, inst: Instrument) -> list[tuple[int, int]]:
    """Every (string, fret) that plays `midi`."""
    return [(s, midi - open_) for s, open_ in enumerate(inst.tuning) if 0 <= midi - open_ <= inst.frets]


def hand_position(frets: tuple[int, ...]) -> int | None:
    """The lowest fretted position of a fingering (None when every string is open)."""
    fretted = [f for f in frets if f > 0]
    return min(fretted) if fretted else None


def stretch(frets: tuple[int, ...]) -> int:
    fretted = [f for f in frets if f > 0]
    return max(fretted) - min(fretted) if fretted else 0


def local_cost(frets: tuple[int, ...]) -> float:
    hand = hand_position(frets)
    opens = sum(1 for f in frets if f == 0)
    return W_HEIGHT * (hand or 0) + W_STRETCH * stretch(frets) - OPEN_BONUS * opens


def shift_hand(prev: int | None, frets: tuple[int, ...]) -> int | None:
    """Where the hand (its index finger's fret) is after playing `frets`: it stays when every
    fretted note is in its window, otherwise it moves just enough. Open strings need no hand."""
    fretted = [f for f in frets if f > 0]
    if not fretted:
        return prev
    lo, hi = min(fretted), max(fretted)
    if prev is None:
        return lo
    if prev <= lo and hi <= prev + HAND_SPAN:
        return prev
    if lo < prev:
        return lo
    return min(lo, hi - HAND_SPAN)


def move_cost(prev_hand: int | None, hand: int | None, gap_s: float) -> float:
    """Cost of moving the hand between two events `gap_s` apart (None: no hand placed yet)."""
    if prev_hand is None or hand is None:
        return 0.0
    d = abs(hand - prev_hand)
    cost = W_MOVE * d + W_BIG_JUMP * max(0, d - JUMP_FREE)
    return cost * (0.5 if gap_s >= REST_DISCOUNT_S else 1.0)


def candidates(event: list[Note], inst: Instrument) -> list[tuple[tuple[int, int], ...]]:
    """Fingerings of one event: one (string, fret) per note, strings all different, within
    one hand's stretch. Cheapest first, at most MAX_CANDIDATES. When the notes cannot all be
    played at once (more notes than strings, or out of reach), the caller drops notes."""
    options = [positions(n.midi, inst) for n in event]
    out = []
    for combo in product(*options):
        strings = [s for s, _ in combo]
        if len(set(strings)) != len(strings):
            continue
        frets = tuple(f for _, f in combo)
        if stretch(frets) > MAX_STRETCH:
            continue
        out.append(combo)
    out.sort(key=lambda c: local_cost(tuple(f for _, f in c)))
    return out[:MAX_CANDIDATES]


def playable_subset(event: list[Note], inst: Instrument) -> list[Note]:
    """Drop the quietest notes of an event until a fingering exists (a chord with more notes
    than strings, or two notes only playable on the same string)."""
    kept = sorted(event, key=lambda n: -n.velocity)[: len(inst.tuning)]
    while kept and not candidates(kept, inst):
        kept = kept[:-1]
    return sorted(kept, key=lambda n: n.midi)


def assign(notes: list[Note], inst: Instrument) -> tuple[list[Placed], int]:
    """Place every note on a string and fret. Returns (placed notes sorted by time, number of
    notes dropped because they were out of range or could not be played together)."""
    in_range = [n for n in notes if inst.lowest <= n.midi <= inst.highest]
    dropped = len(notes) - len(in_range)
    events = []
    for ev in group_events(in_range):
        kept = playable_subset(ev, inst)
        dropped += len(ev) - len(kept)
        if kept:
            events.append(kept)
    if not events:
        return [], dropped

    cands = [candidates(ev, inst) for ev in events]
    # Viterbi: best[i][j] = cheapest cost of events 0..i ending with candidate j of event i.
    # `hands` carries the hand position, which stays where it was over all-open events.
    best: list[list[float]] = []
    back: list[list[int]] = []
    hands: list[list[int | None]] = []
    first = cands[0]
    best.append([local_cost(tuple(f for _, f in c)) for c in first])
    back.append([-1] * len(first))
    hands.append([shift_hand(None, tuple(f for _, f in c)) for c in first])
    for i in range(1, len(events)):
        gap = events[i][0].start - events[i - 1][0].start
        row, ptr, hrow = [], [], []
        for c in cands[i]:
            frets = tuple(f for _, f in c)
            own = local_cost(frets)
            costs, moved = [], []
            for k in range(len(cands[i - 1])):
                hand = shift_hand(hands[i - 1][k], frets)
                moved.append(hand)
                costs.append(best[i - 1][k] + move_cost(hands[i - 1][k], hand, gap))
            k = min(range(len(costs)), key=costs.__getitem__)
            row.append(costs[k] + own)
            ptr.append(k)
            hrow.append(moved[k])
        best.append(row)
        back.append(ptr)
        hands.append(hrow)

    j = min(range(len(best[-1])), key=best[-1].__getitem__)
    chosen = [0] * len(events)
    for i in range(len(events) - 1, -1, -1):
        chosen[i] = j
        j = back[i][j]

    placed: list[Placed] = []
    active: list[Placed] = []
    for ev, cand_list, j in zip(events, cands, chosen):
        # The DP prices attacks. Keep ringing notes on their strings across later attacks
        # when possible, including notes held across several intervening events.
        start = min(n.start for n in ev)
        active = [p for p in active if p.end > start]

        def releases(combo):
            used = {s for s, _ in combo}
            held = [p for p in active if p.string not in used]
            frets = tuple(f for _, f in combo)
            # Release outliers until the fretted strings fit a single hand.
            while stretch(frets + tuple(p.fret for p in held)) > MAX_STRETCH:
                held.remove(min(held, key=lambda p: stretch(frets + tuple(q.fret for q in held if q is not p))))
            return [p for p in active if p not in held]

        preferred = cand_list[j]
        chosen_combo = preferred
        stop = releases(preferred)
        if stop:
            for combo in cand_list:
                release = releases(combo)
                if len(release) < len(stop):
                    chosen_combo, stop = combo, release
                    if not stop:
                        break
        for p in stop:
            p.end = start
            active.remove(p)
        for note, (string, fret) in zip(ev, chosen_combo):
            placed.append(Placed(note.start, note.end, note.midi, note.velocity, string, fret))
            active.append(placed[-1])
    placed.sort(key=lambda p: (p.start, p.string))
    return placed, dropped


def lowest_fret_baseline(notes: list[Note], inst: Instrument) -> list[Placed]:
    """The naive rule the DP is compared with: each note at its lowest fret, on its own.
    (Used by the evaluation only.)"""
    out = []
    for n in notes:
        pos = positions(n.midi, inst)
        if pos:
            s, f = min(pos, key=lambda p: p[1])
            out.append(Placed(n.start, n.end, n.midi, n.velocity, s, f))
    return out


def hand_travel(placed: list[Placed]) -> float:
    """Total frets the hand moves over a placed sequence, with the same four-fret window as
    the rule (open strings keep it still): the playability number the evaluation reports."""
    events: dict[int, list[int]] = {}
    for p in placed:
        events.setdefault(round(p.start / CHORD_WINDOW_S), []).append(p.fret)
    travel, hand = 0.0, None
    for key in sorted(events):
        new = shift_hand(hand, tuple(events[key]))
        if hand is not None and new is not None:
            travel += abs(new - hand)
        hand = new
    return travel
