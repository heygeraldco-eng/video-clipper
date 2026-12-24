"""What each dashboard content type changes: what the picker looks for, how the clip is
framed, and which second check runs. The type arrives in the CONTENT_TYPE variable."""
import os
import re
import subprocess
from collections import Counter

# Focus for now: podcasts, movies, TV shows (trailers run through trailer.py).
# style: what to look for. check: "payoff" (talking) or "moments" (scenes, uses loudness).
# wide: keep the whole picture over blurred bands. bars: remove the film's own black bars.
TYPES = {
    "podcast": {"check": "payoff", "longest": 75, "style": "a podcast or interview. Prefer personal stories, "
                "strong opinions, disagreements, surprising facts and useful advice. Keep the question when "
                "the answer makes no sense without it"},
    "movie": {"check": "moments", "longest": 90, "wide": True, "bars": True, "style": "a movie. Prefer complete "
              "scenes that work on their own: confrontations, twists, great lines, emotional or funny "
              "exchanges and big action. Avoid credits, studio logos and scenes that give away the ending"},
    "tv": {"check": "moments", "longest": 90, "wide": True, "bars": True, "style": "a TV show episode. Prefer "
           "complete scenes that work on their own: conflicts, reveals, jokes with their setup and emotional "
           "moments. Avoid the intro, the recap, next-episode previews and credits"},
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


def black_bars(source):
    """A crop filter that removes a movie's own top and bottom black bars, or nothing."""
    size = subprocess.check_output(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                                    "stream=width,height", "-of", "csv=p=0:s=x", source], text=True)
    height = int(size.strip().split("x")[1])
    log = subprocess.run(["ffmpeg", "-i", source, "-an", "-vf", "fps=2,cropdetect=limit=24:round=2:reset=1",
                          "-f", "null", "-"], capture_output=True, text=True, errors="replace").stderr
    seen = Counter((int(h), int(y)) for h, y in re.findall(r"crop=\d+:(\d+):\d+:(\d+)", log))
    if not seen:
        return ""
    (h, y), count = seen.most_common(1)[0]
    # only real letterboxing: the same bars in much of the video, equal top and bottom
    if count < 0.3 * sum(seen.values()) or not 0.5 * height <= h < 0.97 * height or abs(height - h - 2 * y) > 8:
        return ""
    print(f"Removing black bars: picture height {height} -> {h}")
    return f"crop=iw:{h}:0:{y}"


def trim_bars(path):
    """Movies and TV: cut the black bars off one clip before it is framed."""
    if not CURRENT.get("bars"):
        return
    try:
        crop = black_bars(path)
        if crop:
            out = path + ".nobars.mp4"
            subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", path, "-vf", crop, "-c:v", "libx264",
                            "-preset", "veryfast", "-crf", "16", "-c:a", "copy", out], check=True)
            os.replace(out, path)
    except Exception as e:
        print(f"Black bars left in ({type(e).__name__}: {e})")


def whole_lines(start, end, sents, duration):
    """Never start or stop in the middle of a spoken sentence."""
    for a, b, _ in sents:
        if a < start < b:
            start = a - 0.15
        if a < end < b:
            end = b + 0.3
    return max(0.0, start), min(end, duration)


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
            start, end = whole_lines(float(c["start"]), float(c["end"]), sents, duration)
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
        payoff.fix_endings(clips_data["shorts"], transcript, duration, longest=CURRENT["longest"])
    elif check == "moments":
        clips_data["shorts"] = pick_moments(clips_data["shorts"], transcript, source, duration,
                                            longest=CURRENT["longest"])
