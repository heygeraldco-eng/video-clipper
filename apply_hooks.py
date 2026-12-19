"""Burn each clip's hook text onto its captioned clip, for command-line runs.

``main.py`` writes the hook it generated (``viral_hook_text``) to
``input_metadata.json`` but does not draw it: the dashboard server does that
afterwards. A run without the server (a GitHub Actions workflow) calls this
once ``main.py`` has finished::

    python apply_hooks.py --output output/

It replaces each ``subtitled_*_input_clip_N.mp4`` with a copy that has the hook
on screen for the first few seconds. A clip whose hook fails is left as it was.
"""
import argparse
import glob
import json
import os
import shutil
import sys


def clip_file(output_dir, number):
    """The captioned clip N, else the plain one (when captions were skipped)."""
    for pattern in (f"subtitled_*_input_clip_{number}.mp4", f"input_clip_{number}.mp4"):
        found = sorted(glob.glob(os.path.join(output_dir, pattern)))
        if found:
            return found[-1]
    return None


def main(argv=None):
    parser = argparse.ArgumentParser(description="Burn hook text onto the clips in an output folder.")
    parser.add_argument("--output", default="output", help="folder holding input_metadata.json and the clips")
    parser.add_argument("--style", default="pill", help="hook look (pill, classic, dark, yellow, red, outline, outline_yellow)")
    parser.add_argument("--seconds", type=float, default=4.0, help="how long the hook stays on screen")
    parser.add_argument("--position", default="auto", help="auto, top, center or bottom")
    args = parser.parse_args(argv)

    from hooks import add_hook_to_video

    with open(os.path.join(args.output, "input_metadata.json"), encoding="utf-8") as f:
        shorts = json.load(f).get("shorts", [])

    done = failed = 0
    for number, short in enumerate(shorts, 1):
        text = str(short.get("viral_hook_text") or "").strip()
        path = clip_file(args.output, number)
        if not text or not path:
            print(f"⏭️  Clip {number}: nothing to do ({'no hook text' if not text else 'no clip file'})")
            continue
        hooked = os.path.join(args.output, f".hooked_{os.path.basename(path)}")
        try:
            add_hook_to_video(path, text, hooked, position=args.position,
                              duration=args.seconds, style=args.style,
                              layout_ranges=short.get("layout_ranges") or None,
                              has_captions=os.path.basename(path).startswith("subtitled_"))
            shutil.move(hooked, path)
            done += 1
            print(f"✅ Clip {number}: hook '{text}'")
        except Exception as exc:  # one bad clip must not lose the others
            failed += 1
            print(f"⚠️ Clip {number}: hook skipped ({exc})")
        finally:
            if os.path.exists(hooked):
                os.remove(hooked)
    print(f"Hooks: {done} added, {failed} failed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
