"""Applies the editor's effects to a video. fx.json holds one row per 1/30 s that is not plain (see fx.js).
Usage: python fx.py in.mkv out.mkv fx.json"""
import json
import subprocess
import sys

import cv2
import numpy as np

W, H = 1080, 1920


def colour(img, bri, con, sat, sep):
    """The CSS filters brightness, contrast, saturate and sepia, in that order."""
    out = img.astype(np.float32)
    if bri != 1:
        out = np.clip(out * bri, 0, 255)
    if con != 1:
        out = np.clip((out - 127.5) * con + 127.5, 0, 255)
    if sat != 1:
        grey = np.array([0.213, 0.715, 0.072], np.float32)
        out = np.clip(cv2.transform(out, np.eye(3, dtype=np.float32) * sat + grey * (1 - sat)), 0, 255)
    if sep:
        brown = np.array([[0.393, 0.769, 0.189], [0.349, 0.686, 0.168], [0.272, 0.534, 0.131]], np.float32)
        out = np.clip(cv2.transform(out, np.eye(3, dtype=np.float32) * (1 - sep) + brown * sep), 0, 255)
    return out.astype(np.uint8)


# Deep cinema colour. Same numbers as CURVES in fx.js. Rows are RGB.
CURVE_AT = [0, 0.1, 0.25, 0.5, 0.75, 1]
CURVES = ([0, 0.045, 0.18, 0.53, 0.82, 1], [0, 0.045, 0.175, 0.5, 0.8, 0.97], [0, 0.025, 0.12, 0.39, 0.7, 0.9])


def cinema(img, k):
    x = np.arange(256) / 255
    lut = np.dstack([np.round(255 * (x + (np.interp(x, CURVE_AT, c) - x) * k)) for c in CURVES]).astype(np.uint8)
    img = cv2.LUT(img, lut)
    # local contrast first (the "HDR" depth), then fine detail
    for sigma, amount in ((18, 0.35), (1.4, 1.3)):
        img = cv2.addWeighted(img, 1 + amount * k, cv2.GaussianBlur(img, (0, 0), sigma), -amount * k, 0)
    return img


def apply(img, row, edges):
    _, z, ox, oy, dx, dy, blur, bri, con, sat, sep, r, g, b, a, vig, frame, cine = row
    if z != 1 or dx or dy:
        m = np.float32([[z, 0, (1 - z) * ox / 100 * W + dx / 100 * W], [0, z, (1 - z) * oy / 100 * H + dy / 100 * H]])
        img = cv2.warpAffine(img, m, (W, H), flags=cv2.INTER_CUBIC)
    if (bri, con, sat, sep) != (1, 1, 1, 0):
        img = colour(img, bri, con, sat, sep)
    if cine:
        img = cinema(img, cine)
    if blur > 0.5:   # done small and scaled back: the same look, many times faster
        s = 4 if blur >= 8 else 1
        small = cv2.resize(img, (W // s, H // s), interpolation=cv2.INTER_AREA)
        small = cv2.GaussianBlur(small, (0, 0), blur / s)
        img = cv2.resize(small, (W, H), interpolation=cv2.INTER_LINEAR)
    if frame:
        back = cv2.resize(cv2.resize(img, (27, 48), interpolation=cv2.INTER_AREA), (W, H), interpolation=cv2.INTER_CUBIC)
        back = (back * 0.7).astype(np.uint8)
        h = int(H * frame / 100)
        top = (H - h) // 2
        back[top:top + h] = img[top:top + h]
        img = back
    if a:
        img = cv2.addWeighted(img, 1 - a, np.full_like(img, (r, g, b)), a, 0)
    if vig:
        img = (img * (1 - edges * vig)).astype(np.uint8)
    return img


def main(source, target, table):
    global W, H
    W, H = map(int, subprocess.check_output(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                                             "stream=width,height", "-of", "csv=p=0:s=x", source], text=True).strip().split("x")[:2])
    rows = {int(r[0]): r for r in json.load(open(table))}
    num, den = subprocess.check_output(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                                        "stream=r_frame_rate", "-of", "csv=p=0", source], text=True).strip().split("\n")[0].strip(",").split("/")
    fps = int(num) / int(den)
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    dist = np.hypot((xx - W / 2) / (W / 2), (yy - H / 2) / (H / 2))
    edges = np.clip((dist - 0.45) / 0.9, 0, 1)[..., None]
    read = subprocess.Popen(["ffmpeg", "-nostdin", "-v", "error", "-i", source, "-map", "0:v:0", "-vf", f"scale={W}:{H}",
                             "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], stdout=subprocess.PIPE)
    write = subprocess.Popen(["ffmpeg", "-nostdin", "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}",
                              "-r", f"{num}/{den}", "-i", "-", "-i", source, "-map", "0:v", "-map", "1:a?", "-c:v", "libx264",
                              "-preset", "veryfast", "-crf", "14", "-pix_fmt", "yuv420p", "-c:a", "copy", target], stdin=subprocess.PIPE)
    n = 0
    while True:
        raw = read.stdout.read(W * H * 3)
        if len(raw) < W * H * 3:
            break
        row = rows.get(int(n * 30 / fps + 1e-6))
        if row:
            raw = apply(np.frombuffer(raw, np.uint8).reshape(H, W, 3), row, edges).tobytes()
        write.stdin.write(raw)
        n += 1
    write.stdin.close()
    if read.wait() or write.wait():
        sys.exit("effects pass failed")


if __name__ == "__main__":
    main(*sys.argv[1:4])
