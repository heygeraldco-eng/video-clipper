"""Burn a hook onto each clip, for command-line runs.

``main.py`` writes the hook it generated (``viral_hook_text``) to
``input_metadata.json`` but does not draw it: the dashboard server does that
afterwards. A run without the server (a GitHub Actions workflow) calls this
once ``main.py`` has finished::

    python apply_hooks.py --output output/

It replaces each ``subtitled_*_input_clip_N.mp4`` with a copy that has the hook
on screen for the first few seconds. A clip whose hook fails is left as it was.

The hook must be something the clip says. The moment picker writes it from a
window wider than the clip it ends up cutting, so about 4 in 10 are lines from
just outside the clip (measured 20-dec-2026 over 18 clips). Per clip, in order:

1. the picker's own hook, if the clip says it;
2. a hook Gemini writes from that clip's transcript alone (needs GEMINI_API_KEY);
3. the best line actually spoken in the clip.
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

_FILLER_START = {"okay", "ok", "so", "and", "but", "yeah", "well", "oh", "um", "uh", "like", "right", "all"}
_SENTENCE_END = (".", "?", "!", "\u2026")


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
    """True when most of the meaningful words in ``text`` are spoken in the clip."""
    wanted = _content_words(text)
    if not wanted:
        return False
    heard = _content_words(clip_text)
    return len(wanted & heard) / len(wanted) >= threshold


def spoken_text(transcript, start, end):
    """What is said between ``start`` and ``end`` (source seconds)."""
    from hook_grounding import clip_words

    return clip_words(transcript, float(start), float(end))


def spoken_lines(transcript, start, end):
    """The clip's sentences as ``(start_time, text)``, split on punctuation."""
    lines, current, first = [], [], None
    for seg in (transcript or {}).get("segments", []) or []:
        for w in seg.get("words") or []:
            if w.get("end", 0) <= start or w.get("start", 0) >= end:
                continue
            token = str(w.get("word", "")).strip()
            if not token:
                continue
            if first is None:
                first = float(w.get("start", 0))
            current.append(token)
            if token.rstrip("\"'\u201d\u2019)]}").endswith(_SENTENCE_END):
                lines.append((first, " ".join(current)))
                current, first = [], None
    if current:
        lines.append((first, " ".join(current)))
    return lines


def best_spoken_line(transcript, start, end, max_words=12, min_score=2.5):
    """The most hook-like sentence in the clip, or None.

    Only a line with a question or a number in it qualifies: a plain statement
    ("This is what I do!") makes a weak hook, and no hook beats a bad one. The
    first 60% of the clip is searched first, then the whole clip."""
    lines = spoken_lines(transcript, start, end)
    span = max(1.0, float(end) - float(start))
    for limit in (0.6, 1.01):
        best, best_score = None, 0.0
        for when, text in lines:
            n = len(text.split())
            if not 4 <= n <= max_words or (when - float(start)) > limit * span:
                continue
            score = 1.0
            score += 2.0 if "?" in text else 0.0
            score += 2.0 if re.search(r"\d", text) else 0.0
            score += 1.0 if 5 <= n <= 10 else 0.0
            score -= 2.0 if text.split()[0].lower().strip(",.") in _FILLER_START else 0.0
            score -= (when - float(start)) / span  # earlier is better
            if score >= min_score and score > best_score:
                best, best_score = text, score
        if best:
            return best
    return None


def rewrite_hook(clip_text, title="", model=None):
    """Ask Gemini for a hook written only from this clip's words; None on any failure."""
    key = os.environ.get("GEMINI_API_KEY")
    if not key or not str(clip_text).strip():
        return None
    try:
        from google import genai
        from google.genai import types

        prompt = (
            "Below is everything said in a short vertical video clip. Write ONE on-screen hook for "
            "the first seconds of the clip: at most 10 words, plain sentence case, no emojis, no "
            "hashtags, no quotation marks.\n"
            "Rules: use the speaker's own words or a close paraphrase of something said in THIS "
            "transcript. Never mention anything that is not said here. Make a viewer want to keep "
            "watching.\n"
            'Reply with JSON only: {"hook": "..."}\n\n'
            f"Working title (context only): {title}\n\nTranscript:\n{clip_text}\n"
        )
        client = genai.Client(api_key=key)
        response = client.models.generate_content(
            model=model or os.environ.get("HOOK_MODEL") or "gemini-3.1-flash-lite",
            contents=prompt,
            config=types.GenerateContentConfig(
                response_mime_type="application/json", temperature=0.7, candidate_count=1),
        )
        hook = str(json.loads(response.text).get("hook") or "").strip().strip("\"'")
    except Exception as exc:  # network, quota, bad JSON: fall through to the next option
        print(f"   (Gemini hook rewrite unavailable: {exc})")
        return None
    return hook if 2 <= len(hook.split()) <= 12 else None


def pick_hook_text(short, transcript, ask=rewrite_hook, use_gemini=True, threshold=0.5):
    """``(text, source)`` for this clip's hook, or ``(None, None)``."""
    start, end = float(short.get("start", 0)), float(short.get("end", 0))
    spoken = spoken_text(transcript, start, end)
    picked = str(short.get("viral_hook_text") or "").strip()
    if picked and is_grounded(picked, spoken, threshold):
        return picked, "viral_hook_text"
    if use_gemini:
        rewritten = ask(spoken, str(short.get("video_title_for_youtube_short") or ""))
        if rewritten and is_grounded(rewritten, spoken, threshold):
            return rewritten, "gemini rewrite from the clip"
    line = best_spoken_line(transcript, start, end)
    if line:
        return line, "a line spoken in the clip"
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
    parser.add_argument("--dry-run", action="store_true", help="only report which hook each clip would get (no Gemini call)")
    parser.add_argument("--no-rewrite", action="store_true", help="never ask Gemini to write a replacement hook")
    parser.add_argument("--any-text", action="store_true", help="burn the picker's hook even if the clip never says it")
    args = parser.parse_args(argv)

    from hooks import add_hook_to_video

    with open(os.path.join(args.output, "input_metadata.json"), encoding="utf-8") as f:
        meta = json.load(f)
    shorts = meta.get("shorts", [])
    transcript = meta.get("transcript") or {}

    done = failed = 0
    for number, short in enumerate(shorts, 1):
        path = clip_file(args.output, number)
        if args.any_text:
            text, source = str(short.get("viral_hook_text") or "").strip(), "viral_hook_text"
        else:
            text, source = pick_hook_text(short, transcript,
                                          use_gemini=not (args.no_rewrite or args.dry_run))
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
            print(f"✅ Clip {number}: hook '{text}' (from {source})")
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
