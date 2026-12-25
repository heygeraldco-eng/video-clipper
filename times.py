"""The two-step flow.  transcribe: video -> transcript file for a chat model.
clips: the times sent back from the dashboard -> the list main.py cuts."""
import json
import os
import re
import subprocess
import sys

NOTE = """

---
The times above and below are written as H:MM:SS. The transcript follows the rules above.
After your explanations, finish with a block that starts with the word CLIPS on its own line,
then one line per clip, best first, exactly like this (no table, no bold):
CLIPS
0:12:05.0 - 0:13:20.5 | title | hook | caption
"""


def clock(seconds):
    t = round(seconds * 10)
    return f"{t // 36000}:{t // 600 % 60:02d}:{t % 600 / 10:04.1f}"


def transcribe(video, kind):
    import clip_polish
    import content_types
    import selector
    from main import transcribe_video
    duration = float(subprocess.check_output(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", video]))
    transcript = transcribe_video(video)
    sents = selector.join_broken(clip_polish.sentences(clip_polish.words_from_transcript(transcript)))
    if kind == "podcast":
        rows = [(a, b, t) for a, b, t in sents]
        prompt = selector.PODCAST_PROMPT
    else:   # movies and TV also get the loud moments marked
        lines = content_types.timed_lines(sents, content_types.loudness(video)).split("\n")
        rows = [(float(m[1]), float(m[2]), m[3]) for m in (re.match(r"\[([\d.]+)-([\d.]+)\] (.*)", l) for l in lines) if m]
        prompt = selector.MOVIE_PROMPT.replace("{movie or episode}", "movie" if kind == "movie" else "episode")
    body = "\n".join(f"[{clock(a)} - {clock(b)}] {t}" for a, b, t in rows)
    prompt = prompt.replace("{max_clips}", str(selector.KEEP))
    head, label = prompt.split("\n{transcript}")[0].rsplit("\n", 1)   # label: "TRANSCRIPT:"
    os.makedirs("transcript", exist_ok=True)
    with open("transcript/transcript.txt", "w", encoding="utf-8") as f:
        f.write(f"{head}{NOTE}\n{label}\n{body}\n")
    with open("transcript/transcript.json", "w", encoding="utf-8") as f:
        json.dump(transcript, f, ensure_ascii=False)
    with open("transcript/source.json", "w", encoding="utf-8") as f:
        json.dump({"video_url": os.environ.get("VIDEO_URL", ""), "duration": duration}, f)


def shorts(clips, duration):
    out = []
    for c in clips:
        start, end = max(0.0, float(c["start"])), min(float(c["end"]), duration)
        if end - start < 3:
            print(f"Skipped {c['start']}-{c['end']}: outside the video")
            continue
        out.append({"start": round(start, 3), "end": round(end, 3),
                    "video_title_for_youtube_short": c.get("title") or "Clip",
                    "viral_hook_text": c.get("hook", ""),
                    "video_description_for_tiktok": c.get("caption", ""),
                    "video_description_for_instagram": c.get("caption", "")})
    if not out:
        sys.exit("None of the times fall inside this video.")
    return out


if __name__ == "__main__":
    if sys.argv[1] == "transcribe":
        transcribe(sys.argv[2], os.environ["CONTENT_TYPE"])
    else:
        duration = float(subprocess.check_output(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", sys.argv[2]]))
        with open("clips.json", "w", encoding="utf-8") as f:
            json.dump({"shorts": shorts(json.loads(os.environ["CLIPS_JSON"]), duration)}, f)
