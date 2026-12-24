"""Trailer jobs: the whole video becomes one vertical clip, full picture over a blurred copy."""
import json
import subprocess
import sys

from content_types import black_bars
from main import transcribe_video

source, out = sys.argv[1], "output"
duration = float(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries", "format=duration",
                                          "-of", "csv=p=0", source]))
if duration > 300:
    sys.exit("Trailer is for videos up to 5 minutes. Pick another type for longer ones.")
subprocess.run(["mkdir", "-p", out], check=True)


crop = black_bars(source)
subprocess.run([
    "ffmpeg", "-y", "-v", "error", "-i", source, "-filter_complex",
    f"[0:v]{crop + ',' if crop else ''}split[a][b];[a]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,gblur=sigma=30[bg];"
    "[b]scale=1080:1920:force_original_aspect_ratio=decrease:force_divisible_by=2[fg];"
    "[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1[v]",
    "-map", "[v]", "-map", "0:a?", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
    "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", f"{out}/trailer_clip_1.mp4"], check=True)
try:
    transcript = transcribe_video(source)
except Exception as e:  # a trailer may have no speech: the clip is still made
    print(f"No captions ({type(e).__name__}: {e})")
    transcript = {}
with open(f"{out}/trailer_metadata.json", "w", encoding="utf-8") as f:
    json.dump({"transcript": transcript, "shorts": [
        {"start": 0, "end": round(duration, 3), "video_title_for_youtube_short": "Trailer"}]}, f)
