"""Turn main.py's output folder into one package per clip for the dashboard.

out/clip_01/{master.mp4, clip.json, thumb.jpg} ... and out/manifest.json.
All times in clip.json are seconds from the start of master.mp4.
Stdlib + ffmpeg only.
"""
import argparse
import glob
import json
import os
import subprocess
import sys


def read_json(path, default=None):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def write_json(path, data):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)


def words_between(transcript, start, end):
    """Words heard inside [start, end], re-timed to the start of the file."""
    out = []
    for seg in transcript.get("segments", []):
        for w in seg.get("words") or []:
            if w["end"] <= start or w["start"] >= end:
                continue
            out.append({"word": w["word"].strip(),
                        "start": round(max(w["start"], start) - start, 3),
                        "end": round(min(w["end"], end) - start, 3)})
    return out


def ffmpeg(*args):
    subprocess.run(["ffmpeg", "-y", "-v", "error", *args], check=True)


def package(src_dir, out_dir, job_id):
    metas = glob.glob(os.path.join(src_dir, "*_metadata.json"))
    if len(metas) != 1:
        sys.exit(f"Expected one metadata file in {src_dir}, found {len(metas)}")
    meta = read_json(metas[0])
    title = os.path.basename(metas[0])[: -len("_metadata.json")]
    transcript = meta.get("transcript") or {}
    clips = []
    for i, c in enumerate(meta.get("shorts", []), 1):
        video = os.path.join(src_dir, f"{title}_clip_{i}.mp4")
        if not os.path.exists(video):
            print(f"Clip {i} did not render, skipped")
            continue
        name = f"clip_{i:02d}"
        folder = os.path.join(out_dir, name)
        os.makedirs(folder, exist_ok=True)
        master = c.get("master") or {"start": c["start"], "end": c["end"]}
        start, end = master["start"], master["end"]
        cut_in, cut_out = round(c["start"] - start, 3), round(c["end"] - start, 3)
        # Stream copy: no quality change, moves the index so browsers can seek.
        ffmpeg("-i", video, "-c", "copy", "-movflags", "+faststart",
               os.path.join(folder, "master.mp4"))
        ffmpeg("-ss", str(cut_in + min(1.0, (cut_out - cut_in) / 2)), "-i", video,
               "-frames:v", "1", "-vf", "scale=360:-2", os.path.join(folder, "thumb.jpg"))
        width, height = subprocess.check_output(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                                                 "stream=width,height", "-of", "csv=p=0:s=x", video], text=True).strip().split("x")[:2]
        data = {
            "version": 1,
            "shape": "3:4" if abs(int(width) / int(height) - 0.75) < 0.02 else "9:16",
            "title": c.get("video_title_for_youtube_short", ""),
            "original_title": c.get("picker_title", ""),
            "description_tiktok": c.get("video_description_for_tiktok", ""),
            "description_instagram": c.get("video_description_for_instagram", ""),
            "hooks": list(dict.fromkeys(
                h.strip() for h in (c.get("viral_hook_text"), c.get("picker_hook_text"))
                if h and h.strip())),
            "score": c.get("predicted_score"),
            "source_start": c["start"],
            "source_end": c["end"],
            "master_duration": round(end - start, 3),
            "in": cut_in,
            "out": cut_out,
            "words": words_between(transcript, start, end),
            "language": transcript.get("language"),
            "layout": c.get("layout_ranges")
                      or read_json(video + ".layout.json", []),
            "edge_notes": c.get("edge_notes"),
        }
        write_json(os.path.join(folder, "clip.json"), data)
        clips.append({"id": name, "title": data["title"],
                      "duration": round(cut_out - cut_in, 3), "score": data["score"]})
    if not clips:
        sys.exit("No clips were rendered")
    write_json(os.path.join(out_dir, "manifest.json"), {"job": job_id, "clips": clips})
    print(f"Packaged {len(clips)} clips")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("src")
    ap.add_argument("out")
    ap.add_argument("--job", required=True)
    a = ap.parse_args()
    package(a.src, a.out, a.job)
