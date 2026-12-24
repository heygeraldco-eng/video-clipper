"""What each dashboard content type changes: what the picker looks for, how the clip is
framed, and which second check runs. The type arrives in the CONTENT_TYPE variable."""
import os
import subprocess

# style: what to look for. check: "payoff" (talking) or "moments" (action, uses loudness).
# wide: keep the whole picture over blurred bands instead of following a face.
TYPES = {
    "influencer": {"check": "payoff", "style": "an influencer talking to camera. Prefer strong opinions, "
                   "personal stories, surprising claims and practical advice"},
    "streamer_chat": {"check": "payoff", "style": "a streamer chatting. Prefer funny or surprising stories, "
                      "hot takes and reactions to chat that make sense without having watched the stream"},
    "creator": {"check": "moments", "style": "a creator video with challenges and fast action. Prefer high "
                "stakes, reveals, wins and losses and big reactions, with enough setup to know what is at risk"},
    "streamer_action": {"check": "moments", "wide": True, "style": "a stream full of action. Prefer sudden "
                        "events and big reactions, including a few seconds of what led to them"},
    "gaming": {"check": "moments", "wide": True, "style": "gameplay. Prefer clutch plays, wins, funny fails, "
               "jump scares and loud reactions, including a few seconds of the build-up"},
    "anime": {"check": "moments", "wide": True, "style": "an anime. Prefer complete scenes: fights, reveals, "
              "emotional or funny moments that work on their own. Avoid openings, endings and recaps"},
    "movie": {"check": "moments", "wide": True, "style": "a movie. Prefer complete scenes that work on their "
              "own: confrontations, twists, great lines. Avoid credits and studio logos"},
}

CURRENT = TYPES.get(os.environ.get("CONTENT_TYPE", ""), {})
FRAMING = "WIDE" if CURRENT.get("wide") else None
# Added to the picker's prompts. No braces: they get .format()ed.
EXTRA = (f"\n\nThis video is {CURRENT['style']}. A good moment opens on a clear hook and contains its payoff: "
         "never stop before the answer, result or conclusion.\n") if CURRENT else ""

PROMPT = """This video is {style}.
Below is its sound, line by line, with times in seconds. [LOUD] marks sudden or intense sound
(shouting, impacts, cheering, music hits). Loud stretches without speech are often the action itself.
Pick the {count} best separate moments, best first. Each must last {shortest} to {longest} seconds,
make sense to someone who saw nothing before it, and end after its payoff, not on the build-up.
Return JSON: {{"clips": [{{"start": <seconds>, "end": <seconds>, "title": "<short title>",
"hook": "<words said inside the clip, at most 10>", "description": "<caption for TikTok>"}}]}}.
Write title, hook and description in the language of the video.

{lines}"""


def loudness(source, step=0.5):
    """Loudness in dB for every half second of the video's sound."""
    import numpy as np
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", source, "-vn", "-ac", "1", "-ar", "8000",
                          "-f", "s16le", "-"], capture_output=True, check=True).stdout
    x = np.frombuffer(raw[:len(raw) // 2 * 2], dtype=np.int16).astype(float)
    size = int(8000 * step)
    return [float(20 * np.log10(np.sqrt(np.mean(x[i:i + size] ** 2)) + 1)) for i in range(0, len(x), size)]


def timed_lines(sents, levels, step=0.5):
    """The transcript with loud sentences marked, plus the loud stretches nobody speaks over."""
    ordered = sorted(levels) or [0]
    limit = max(ordered[len(ordered) // 2] + 6, ordered[int(len(ordered) * 0.9)])
    loud = [v >= limit for v in levels]
    rows = []
    for start, end, text in sents:
        mark = " [LOUD]" if any(loud[int(start / step):int(end / step) + 1]) else ""
        rows.append((start, end, text + mark))
    spoken = [False] * len(loud)
    for start, end, _ in sents:
        for i in range(int(start / step), min(int(end / step) + 1, len(spoken))):
            spoken[i] = True
    i = 0
    while i < len(loud):
        if loud[i] and not spoken[i]:
            j = i
            while j < len(loud) and loud[j] and not spoken[j]:
                j += 1
            if (j - i) * step >= 1.5:
                rows.append((i * step, j * step, "(no speech) [LOUD]"))
            i = j
        else:
            i += 1
    return "\n".join(f"[{a:.1f}-{b:.1f}] {t}" for a, b, t in sorted(rows))


def pick_moments(shorts, transcript, source, duration, ask=None, shortest=15, longest=75):
    """New clip list chosen with loudness in view; the picker's own list if anything goes wrong."""
    import clip_polish
    import payoff
    try:
        sents = clip_polish.sentences(clip_polish.words_from_transcript(transcript))
        reply = (ask or payoff.ask)(PROMPT.format(
            style=CURRENT["style"], count=max(len(shorts), 3), shortest=shortest, longest=longest,
            lines=timed_lines(sents, loudness(source))))
        picked = []
        for c in reply["clips"]:
            start, end = max(0.0, float(c["start"])), min(float(c["end"]), duration)
            overlaps = any(min(end, p["end"]) - max(start, p["start"]) > 0.3 * (end - start) for p in picked)
            if not shortest <= end - start <= longest + 1 or overlaps:
                continue
            picked.append({"start": round(start, 3), "end": round(end, 3),
                           "video_title_for_youtube_short": str(c.get("title", "Clip")),
                           "viral_hook_text": str(c.get("hook", "")),
                           "video_description_for_tiktok": str(c.get("description", "")),
                           "video_description_for_instagram": str(c.get("description", ""))})
        if not picked:
            raise ValueError("no usable moments in the answer")
        for n, c in enumerate(picked, 1):
            print(f"Moment {n}: {c['start']:.1f}-{c['end']:.1f} {c['video_title_for_youtube_short'][:60]}")
        return picked
    except Exception as e:
        print(f"Moment picking skipped ({type(e).__name__}: {e}); keeping the first picks.")
        return shorts


def refine(clips_data, transcript, source, duration):
    check = CURRENT.get("check")
    if check == "payoff":
        import payoff
        payoff.fix_endings(clips_data["shorts"], transcript, duration)
    elif check == "moments":
        clips_data["shorts"] = pick_moments(clips_data["shorts"], transcript, source, duration)
