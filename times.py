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


def short_lines(rows, words, longest=12.0, shortest=5.0):
    """Unpunctuated speech comes out as one very long line, which hides the real start of a
    point. Break such lines at a pause or a new capitalised sentence, using the word times."""
    out = []
    for start, end, text in rows:
        inside = [w for w in words if start <= (w["start"] + w["end"]) / 2 < end]
        if end - start <= longest or not inside:
            out.append((start, end, text))
            continue
        line = [inside[0]]
        for w in inside[1:]:
            word, length = w["word"].strip(), line[-1]["end"] - line[0]["start"]
            new_sentence = word[:1].isupper() and word.split("'")[0] != "I"
            if w["end"] - line[0]["start"] > longest or (
                    length >= shortest and (new_sentence or w["start"] - line[-1]["end"] >= 0.4)):
                out.append((line[0]["start"], line[-1]["end"], " ".join(x["word"].strip() for x in line)))
                line = []
            line.append(w)
        out.append((line[0]["start"], line[-1]["end"], " ".join(x["word"].strip() for x in line)))
    return out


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
    else:   # movies, TV and streams also get the loud moments marked
        lines = content_types.timed_lines(sents, content_types.loudness(video)).split("\n")
        rows = [(float(m[1]), float(m[2]), m[3]) for m in (re.match(r"\[([\d.]+)-([\d.]+)\] (.*)", l) for l in lines) if m]
        if kind == "streamer":
            prompt = selector.STREAMER_PROMPT
            try:
                rows = content_types.mark_action(rows, content_types.movement(video))
            except Exception as e:   # the transcript is still useful without these marks
                print(f"No movement marks ({type(e).__name__}: {e})")
        else:
            prompt = selector.MOVIE_PROMPT.replace("{movie or episode}", "movie" if kind == "movie" else "episode")
    words = [w for seg in transcript.get("segments", []) for w in seg.get("words") or []]
    rows = short_lines(rows, words)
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
