"""What each dashboard content type changes: how clips are chosen (selector.py) and framed.
The type arrives in the CONTENT_TYPE variable."""
import os
import re
import subprocess
from collections import Counter

# shots: frame each shot on its own, like trailers. bars: remove the film's own black bars.
TYPES = {
    "podcast": {"kind": "podcast"},
    "movie": {"kind": "movie", "shots": True, "bars": True},
    "tv": {"kind": "episode", "shots": True, "bars": True},
}

CURRENT = TYPES.get(os.environ.get("CONTENT_TYPE", ""), {})
FRAMING = None   # never force one layout on a whole clip
if CURRENT.get("shots"):
    # One face -> full 9:16 that follows it; anything else -> the picture over a blurred
    # copy, 36% of the screen high. Set before the framing code is loaded.
    os.environ.setdefault("GENERAL_CONTENT_HEIGHT_RATIO", "0.36")
    import split_layout
    split_layout.detect_split_scenes = lambda *args, **kwargs: {}   # never stack two people
EXTRA = ""   # gemini_worker.py adds this to the old picker's prompts; nothing to add now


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
