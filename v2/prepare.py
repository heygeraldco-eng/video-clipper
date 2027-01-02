import json, math, os, subprocess, sys
import boto3
from botocore.config import Config

B, KEY = os.environ["BUCKET"], os.environ["KEY"]
s3 = boto3.client("s3", endpoint_url="https://t3.storage.dev", region_name="auto",
                  config=Config(signature_version="s3v4", s3={"addressing_style": "virtual"}))
url = s3.generate_presigned_url("get_object", Params={"Bucket": B, "Key": KEY}, ExpiresIn=43200)
print(f"::add-mask::{url}", flush=True)
base = KEY.rsplit("/", 1)[0]

def probe(target):
    return float(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", target]))

if sys.argv[1] == "plan":
    hours = list(range(math.ceil(probe(url) / 3600)))
    with open(os.environ["GITHUB_OUTPUT"], "a") as f:
        f.write(f"hours={json.dumps(hours)}\n")
    sys.exit()

hour = int(sys.argv[2]); start = hour * 3600; name = f"{hour:03d}"
subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", str(start), "-i", url,
    "-t", "3600", "-map", "0:v:0", "-map", "0:a:0", "-vf", "scale=-2:360,fps=30", "-c:v", "libx264",
    "-preset", "veryfast", "-crf", "30", "-g", "60", "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", "p.mp4",
    "-t", "3605", "-map", "0:a:0", "-ac", "1", "-ar", "16000", "a.wav"], check=True)

from faster_whisper import WhisperModel
segments, _ = WhisperModel("base.en", compute_type="int8").transcribe("a.wav", vad_filter=True)
lines = [[round(start + s.start, 1), s.text.strip()] for s in segments if s.start < 3600]
s3.upload_file("p.mp4", B, f"{base}/preview/{name}.mp4", ExtraArgs={"ContentType": "video/mp4"})
s3.put_object(Bucket=B, Key=f"{base}/transcript/{name}.json", ContentType="application/json",
              Body=json.dumps({"hour": hour, "duration": probe("p.mp4"), "lines": lines}))
