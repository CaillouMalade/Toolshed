"""Ranking YouTube results against a Deezer track, on invented fixture metadata."""

from music_encoder_engine.links.ranking import Candidate, Target, markers_in, normalise, rank, search_query, strip_featuring

from .link_fakes import SEA_GLASS_RESULTS, yt


def cands(*entries):
    return [Candidate.from_search_entry(e) for e in entries]


def best(target, *entries):
    return rank(target, cands(*entries))


def test_topic_channel_with_the_same_length_beats_the_music_video_live_cover_and_lyrics():
    ranked = best(Target("Sea Glass", "Paper Lanterns", 214), *SEA_GLASS_RESULTS)
    assert ranked[0].candidate.id == "topic000001"
    assert ranked[0].confidence == "high"
    assert "same length" in ranked[0].reasons
    order = [s.candidate.id for s in ranked]
    # The live take and the cover come last, whatever their views.
    assert set(order[-2:]) == {"live0000001", "cover000001"}
    live = next(s for s in ranked if s.candidate.id == "live0000001")
    assert "live version" in live.warnings and live.confidence == "low"


def test_a_live_track_on_deezer_prefers_the_live_upload():
    target = Target("Sea Glass (Live at the Harbour Hall)", "Paper Lanterns", 262, version="(Live at the Harbour Hall)")
    ranked = best(target, *SEA_GLASS_RESULTS)
    assert ranked[0].candidate.id == "live0000001"
    assert any("as on Deezer" in r for r in ranked[0].reasons)
    studio = next(s for s in ranked if s.candidate.id == "topic000001")
    assert "not marked as live version" in studio.warnings


def test_sped_up_and_slowed_edits_lose_even_with_far_more_views():
    ranked = best(Target("Night Drive", "Kite Harbour", 180),
                  yt("s1", "Kite Harbour - Night Drive (sped up)", "speedy edits", 150, 9_000_000),
                  yt("s2", "Night Drive (slowed + reverb)", "slow vibes", 210, 4_000_000),
                  yt("ok", "Kite Harbour - Night Drive (Official Audio)", "Kite Harbour", 181, 20_000))
    assert ranked[0].candidate.id == "ok"
    assert "official audio" in ranked[0].reasons and "the artist's channel" in ranked[0].reasons


def test_a_remix_on_deezer_prefers_the_remix():
    target = Target("Night Drive (Lumen Remix)", "Kite Harbour", 240)
    ranked = best(target,
                  yt("orig", "Kite Harbour - Night Drive (Official Audio)", "Kite Harbour", 181, 1_000_000),
                  yt("rmx", "Kite Harbour - Night Drive (Lumen Remix)", "Lumen", 241, 5_000))
    assert ranked[0].candidate.id == "rmx"


def test_karaoke_instrumental_and_lessons_are_pushed_down():
    ranked = best(Target("Night Drive", "Kite Harbour", 180),
                  yt("k", "Night Drive - Kite Harbour (Karaoke Version)", "Sing King", 180, 800_000),
                  yt("i", "Kite Harbour - Night Drive (Instrumental)", "Kite Harbour", 180, 100_000),
                  yt("l", "How to play Night Drive by Kite Harbour - guitar lesson", "Guitar Pal", 600, 50_000),
                  yt("t", "Night Drive", "Kite Harbour - Topic", 180, 9_000))
    assert ranked[0].candidate.id == "t"
    assert all(s.confidence == "low" for s in ranked[1:])


def test_duration_breaks_a_tie_between_identical_titles():
    ranked = best(Target("Glass", "Oda", 214),
                  yt("a", "Oda - Glass", "Oda", 199, 1000),
                  yt("b", "Oda - Glass", "Oda", 214, 1000))
    assert [s.candidate.id for s in ranked] == ["b", "a"]
    assert ranked[1].duration_diff_s == 15


def test_hour_long_loops_and_far_off_lengths_are_penalised():
    ranked = best(Target("Night Drive", "Kite Harbour", 180),
                  yt("loop", "Kite Harbour - Night Drive (1 hour loop)", "Loops", 3600, 2_000_000),
                  yt("ok", "Kite Harbour - Night Drive", "some uploader", 182, 300))
    assert ranked[0].candidate.id == "ok"
    loop = ranked[1]
    assert "loop or extended version" in loop.warnings and any("length differs" in w for w in loop.warnings)


def test_live_streams_are_dropped_and_duplicates_kept_once():
    ranked = best(Target("Night Drive", "Kite Harbour", 180),
                  yt("x", "Kite Harbour - Night Drive", "Kite Harbour", 180),
                  yt("x", "Kite Harbour - Night Drive", "Kite Harbour", 180),
                  yt("live", "Kite Harbour 24/7 radio", "Kite Harbour", None, live_status="is_live"))
    assert [s.candidate.id for s in ranked] == ["x"]


def test_featuring_accents_and_ampersands_do_not_break_the_title_match():
    assert strip_featuring("Golden Hour (feat. Ada Moss)") == "Golden Hour"
    assert strip_featuring("Golden Hour - feat. Ada Moss") == "Golden Hour"
    assert normalise("Café Noir & Co") == "cafe noir and co"
    ranked = best(Target("Café Noir (feat. Ada Moss)", "Léa & The Moths", 200),
                  yt("a", "Lea and The Moths - Cafe Noir ft. Ada Moss", "Lea and the Moths", 200))
    assert ranked[0].reasons[:2] == ["same title", "same artist"]
    assert ranked[0].confidence == "high"


def test_markers_and_query():
    assert markers_in("Song (Live at Wembley)") == {"live"}
    assert markers_in("Song - Sped Up Version") == {"sped_up"}
    assert markers_in("Song (Official Audio)") == set()
    assert search_query(Target("Golden Hour (feat. Ada Moss)", "Oda", 1)) == "Oda - Golden Hour"
    assert search_query(Target("Sea Glass (Live)", "Paper Lanterns", 1, version="(Live)")) == "Paper Lanterns - Sea Glass (Live)"
    assert search_query(Target("Sea Glass", "Paper Lanterns", 1, version="(Acoustic)")) == "Paper Lanterns - Sea Glass Acoustic"


def test_scores_serialise_for_the_contract():
    s = best(Target("Sea Glass", "Paper Lanterns", 214), *SEA_GLASS_RESULTS)[0].as_dict()
    assert s["url"] == "https://www.youtube.com/watch?v=topic000001"
    assert s["thumbnail_url"] == "https://i.ytimg.com/vi/topic000001/mqdefault.jpg"
    assert s["confidence"] == "high" and s["duration_diff_s"] == 0
