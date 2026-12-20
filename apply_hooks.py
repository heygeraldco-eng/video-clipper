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
import re
import shutil
import sys


_STOP = set("""a an and are as at be but by for from had has have he her his how i if in is it its
me my of on or our out she so that the their them then there they this to too up us was we were what when
which who will with would you your yours just like not no yes oh yeah well all can could do does did get got
going gonna into more some than very about because been being here now one two i'm i'll i've i'd it's
that's you're we're they're he's she's there's here's what's don't doesn't didn't can't won't isn't aren't
wasn't weren't let's you'll we'll they'll you've we've they've""".split())


def _content_words(text):
    """Lower-case words that carry meaning (numbers such as 10.72 included)."""
    found = re.findall(r"[a-z0-9][a-z0-9.'\-]*", str(text).lower())
    words = set()
    for w in found:
        w = w.rstrip(".'-")
        if w.endswith("'s"):
            w = w[:-2]
        if w and w not in _STOP and (len(w) > 2 or w.isdigit()):
            words.add(w)
    return words


def is_grounded(text, clip_text, threshold=0.5):
    """True when most of the meaningful words in ``text`` are spoken in the clip.

    The moment picker writes the hook and title from a window that is wider than
    the clip it ends up cutting, so a hook can quote a line from just outside it
    (19-dec-2026: three of six hooks did). Burning that on screen promises
    something the viewer never hears."""
    wanted = _content_words(text)
    if not wanted:
        return False
    heard = _content_words(clip_text)
    return len(wanted & heard) / len(wanted) >= threshold


def pick_hook_text(short, transcript, threshold=0.5):
    """The hook text to show for this clip, or None when nothing fits it."""
    from hook_grounding import clip_words

    spoken = clip_words(transcript, float(short.get("start", 0)), float(short.get("end", 0)))
    for key in ("viral_hook_text", "video_title_for_youtube_short"):
        text = str(short.get(key) or "").strip()
        if text and is_grounded(text, spoken, threshold):
            return text, key
    return None, None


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
    parser.add_argument("--dry-run", action="store_true", help="only report which hook each clip would get")
    parser.add_argument("--any-text", action="store_true", help="burn the hook even if the clip never says it")
    args = parser.parse_args(argv)

    from hooks import add_hook_to_video

    with open(os.path.join(args.output, "input_metadata.json"), encoding="utf-8") as f:
        meta = json.load(f)
    shorts = meta.get("shorts", [])
    transcript = meta.get("transcript") or {}

    done = failed = 0
    for number, short in enumerate(shorts, 1):
        text = str(short.get("viral_hook_text") or "").strip()
        path = clip_file(args.output, number)
        if args.any_text:
            source = "viral_hook_text"
        else:
            text, source = pick_hook_text(short, transcript)
            if not text and str(short.get("viral_hook_text") or "").strip():
                print(f"⏭️  Clip {number}: hook '{short.get('viral_hook_text')}' is not said in this clip, skipped")
                continue
        if not text or (not path and not args.dry_run):
            print(f"⏭️  Clip {number}: nothing to do ({'no hook text' if not text else 'no clip file'})")
            continue
        if args.dry_run:
            print(f"🔎 Clip {number}: would show '{text}' (from {source})")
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
