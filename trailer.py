"""Trailer jobs: the whole video becomes one vertical clip, framed shot by shot."""
import json
import os
import subprocess
import sys
import tempfile

# Height of the picture in wide shots, as a share of the screen. Higher is bigger but
# cuts more off the sides. Must be set before the framing code is loaded.
os.environ.setdefault("GENERAL_CONTENT_HEIGHT_RATIO", "0.36")

import split_layout
from content_types import black_bars
from main import render_clip, transcribe_video

source, out = sys.argv[1], "output"
duration = float(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries", "format=duration",
                                          "-of", "csv=p=0", source]))
if duration > 300:
    sys.exit("Trailer is for videos up to 5 minutes. Pick another type for longer ones.")
subprocess.run(["mkdir", "-p", out], check=True)


# Frame it shot by shot, like the other clips: one face -> full 9:16 that follows it,
# anything else -> the picture over a blurred copy.
picture = source
crop = black_bars(source)
if crop:   # cut the film's own black bars first, so a full-height crop has no black in it
    picture = os.path.join(tempfile.gettempdir(), "trailer_nobars.mp4")
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", source, "-vf", crop, "-c:v", "libx264",
                    "-preset", "veryfast", "-crf", "16", "-c:a", "copy", picture], check=True)
# Two people side by side stay side by side; never stack them.
split_layout.detect_split_scenes = lambda *args, **kwargs: {}
if not render_clip(picture, f"{out}/trailer_clip_1.mp4", "vertical"):
    sys.exit("The trailer could not be framed.")
try:
    transcript = transcribe_video(source)
except Exception as e:  # a trailer may have no speech: the clip is still made
    print(f"No captions ({type(e).__name__}: {e})")
    transcript = {}
with open(f"{out}/trailer_metadata.json", "w", encoding="utf-8") as f:
    json.dump({"transcript": transcript, "shorts": [
        {"start": 0, "end": round(duration, 3), "video_title_for_youtube_short": "Trailer"}]}, f)
