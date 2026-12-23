"""Hook-aware cut points and hook/title choice for the clip pipeline.

Standard library only (like clip_selection.py), so main.py can import it
without pulling in the video stack and tests can run it anywhere.

Measured 20-dec-2026 on a 24.7-minute video (6 clips, test C): four of the six
hooks Gemini wrote quoted a sentence spoken 0.4 to 6.5 seconds OUTSIDE the clip
it had just proposed. The moment was right; the edges missed it by a sentence.
So the order is now:

1. ``finalize_clip``: widen the proposal to hold the hook's own sentence (when
   it sits within ``HOOK_REACH`` seconds of an edge), snap to sentence
   boundaries as before (``clip_selection.snap_clip_to_words``), then polish
   the two edges: no ending on a fragment or a lead-in, no opening on "and"/"but".
2. ``choose_hooks``: the hook shown on screen must be said in the first 75% of
   the finished clip (a tease, not the payoff). Otherwise Gemini rewrites it
   from that clip's own transcript, else a spoken line, else a late line of the
   picker's, else none. A title that has little to do with the clip is
   rewritten the same way.

``CLIP_POLISH=0`` switches all of it off (main.py then behaves as before).
Every step is fail-open: a problem here must never cost a clip.
"""
import json
import os
import re

HOOK_REACH = 8.0          # seconds a hook may sit outside an edge and still pull it in
EARLY_FRACTION = 0.70     # a hook must be spoken in this first share of the clip

_SENT_END = (".", "?", "!", "\u2026")

_STOP = set("""a an and are as at be but by for from had has have he her his how i if in is it its
me my of on or our out she so that the their them then there they this to too up us was we were what when
which who will with would you your yours just like not no yes oh yeah well all can could do does did get got
going gonna into more some than very about because been being here now one two i'm i'll i've i'd it's
that's you're we're they're he's she's there's here's what's don't doesn't didn't can't won't isn't aren't
wasn't weren't let's you'll we'll they'll you've we've they've""".split())

_FILLER_START = {"okay", "ok", "so", "and", "but", "yeah", "well", "oh", "um", "uh", "like", "right", "all"}
# A clip must not open on a word that only continues the previous sentence.
_CONTINUATION = {"and", "but", "because", "which", "then", "plus", "or", "cause", "'cause", "though", "although"}
# A clip must not close on one of these: the sentence is not finished.
_DANGLERS = {"and", "but", "so", "because", "or", "the", "a", "an", "to", "of", "in", "that", "which",
             "if", "when", "with", "for", "my", "your", "i", "you", "he", "she", "they", "we", "is",
             "are", "was", "were", "it", "this", "at", "on", "as", "then", "than", "from", "by"}
_LEAD_IN = re.compile(
    r"(here'?s (the thing|what|why|how)|the (question|problem|catch|secret|key|real (test|reason)) is|"
    r"let me (ask|tell|show) you|watch (this|what)|what happened (next|was)|and then|but wait|"
    r"guess what|you (won'?t|wont) believe)\W*$", re.I)
_PLUG = re.compile(
    r"\b(subscribe|link (in|below)|in the description|follow me|join my|my (course|program|channel|ministry|"
    r"newsletter)|check out|sign up|support my|use code|promo code)\b", re.I)


# --- words and sentences -------------------------------------------------------

def _ends_sentence(text):
    t = str(text or "").strip().rstrip("\"'\u201d\u2019)]}")
    return t.endswith(_SENT_END)


def content_words(text):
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


def is_grounded(text, spoken, threshold=0.5):
    """True when most of the meaningful words in ``text`` are in ``spoken``."""
    wanted = content_words(text)
    if not wanted:
        return False
    hits = len(wanted & content_words(spoken))
    # a short hook must not pass on a single shared word
    return hits >= min(2, len(wanted)) and hits / len(wanted) >= threshold


def words_from_transcript(transcript):
    """Flat ``[{'w','s','e'}]`` from a Whisper transcript dict (segments[].words[])."""
    out = []
    for seg in (transcript or {}).get("segments", []) or []:
        for w in seg.get("words") or []:
            token = str(w.get("word", "")).strip()
            if token:
                out.append({"w": token, "s": float(w.get("start", 0)), "e": float(w.get("end", 0))})
    return out


def sentences(words, pause=1.0):
    """``[(start, end, text)]``: split on punctuation Whisper wrote, or on a
    silence of ``pause`` seconds after a word without any."""
    out, cur = [], []
    n = len(words)
    for i, w in enumerate(words):
        cur.append(w)
        gap = 99.0 if i == n - 1 else float(words[i + 1]["s"]) - float(w["e"])
        if _ends_sentence(w["w"]) or gap >= pause:
            out.append((float(cur[0]["s"]), float(cur[-1]["e"]),
                        " ".join(str(x["w"]).strip() for x in cur)))
            cur = []
    return out


def _boundaries(words):
    """End-of-thought candidates ``(time, n_words_in_it, rank)``; rank 0 is
    punctuation, 1 a pause >= 1.0 s, 2 a pause >= 0.5 s."""
    out, count = [], 0
    n = len(words)
    for i, w in enumerate(words):
        count += 1
        gap = 99.0 if i == n - 1 else float(words[i + 1]["s"]) - float(w["e"])
        rank = 0 if _ends_sentence(w["w"]) else 1 if gap >= 1.0 else 2 if gap >= 0.5 else None
        if rank and re.sub(r"[^\w']", "", str(w["w"]).lower()) in _DANGLERS:
            rank = None   # a pause after "and"/"I"/"the" is a hesitation, not an end
        if rank is not None:
            out.append((float(w["e"]), count, rank))
            count = 0
    return out


# --- 1. a clip that holds its own hook -----------------------------------------

def locate_hook(hook, sents, near=None, threshold=0.6, max_span=3):
    """``(start, end, score)`` of the run of up to ``max_span`` consecutive
    sentences that says the hook, or None. When several runs say it equally
    well the one closest to ``near`` = (start, end) wins."""
    wanted = content_words(hook)
    if len(wanted) < 2:
        return None
    best = None
    for i in range(len(sents)):
        heard = set()
        for span in range(1, max_span + 1):
            if i + span > len(sents):
                break
            heard |= content_words(sents[i + span - 1][2])
            score = len(wanted & heard) / len(wanted)
            if score < threshold:
                continue
            # a run is only as long as the hook needs: both of its ends say something of it
            if not (wanted & content_words(sents[i][2])) or not (wanted & content_words(sents[i + span - 1][2])):
                continue
            s, e = sents[i][0], sents[i + span - 1][1]
            if near:
                dist = max(0.0, near[0] - e, s - near[1])
            else:
                dist = 0.0
            key = (-round(score, 1), dist, span)
            if best is None or key < best[0]:
                best = (key, (s, e, score))
            break  # the shortest run that reaches the threshold from here
    return best[1] if best else None


def anchor_to_hook(start, end, hook, sents, max_duration, reach=HOOK_REACH):
    """Widen ``[start, end]`` to hold the hook's sentence.

    Returns ``(start, end, note)``; ``note`` is None when nothing moved."""
    loc = locate_hook(hook, sents, near=(start, end))
    if not loc:
        return start, end, None
    hs, he, _ = loc
    if hs >= start - 0.05 and he <= end + 0.05:
        return start, end, None                       # already inside
    gap = max(0.0, start - he, hs - end)
    if gap > reach:
        return start, end, None                       # too far to be this clip's moment
    new_start, new_end = min(start, hs), max(end, he)
    if new_end - new_start > max_duration:
        if hs < start:                                # pulled the start earlier: keep the hook, lose the tail
            new_end = new_start + max_duration
        else:
            new_start = new_end - max_duration
    if new_start >= hs + 0.05 or new_end <= he - 0.05:
        return start, end, None                       # the hook still would not fit
    side = "start" if new_start < start - 0.05 else "end"
    return new_start, new_end, f"hook line ({hs:.1f}-{he:.1f}s) pulled the {side} in"


# --- 2. clean edges ------------------------------------------------------------

def _last_word_index(words, t):
    idx = None
    for i, w in enumerate(words):
        if float(w["e"]) <= t + 0.05:
            idx = i
        else:
            break
    return idx


def _tail_after(words, i, video_duration, max_tail=0.45):
    nxt = float(words[i + 1]["s"]) if i + 1 < len(words) else None
    gap = max(0.0, nxt - float(words[i]["e"])) if nxt is not None else max_tail * 2
    return min(float(video_duration), float(words[i]["e"]) + min(max_tail, gap / 2))


def _ending_status(words, end):
    """``(kind, text)`` of how the clip closes: kind is "ok", "fragment"
    (no sentence or pause boundary at the cut), "dangler" (ends on a word that
    needs a next one) or "lead-in" (a sentence that sets up the next one)."""
    i = _last_word_index(words, end)
    if i is None:
        return "ok", ""
    # the sentence this ends, back to the previous boundary
    j = i
    while j > 0:
        prev = words[j - 1]
        gap = float(words[j]["s"]) - float(prev["e"])
        if _ends_sentence(prev["w"]) or gap >= 1.0:
            break
        j -= 1
    text = " ".join(str(w["w"]).strip() for w in words[j:i + 1])
    gap = 99.0 if i == len(words) - 1 else float(words[i + 1]["s"]) - float(words[i]["e"])
    boundary = _ends_sentence(words[i]["w"]) or gap >= 0.5
    last = re.sub(r"[^\w']", "", str(words[i]["w"]).lower())
    if not boundary:
        return "fragment", text
    if text.rstrip().endswith(":") or _LEAD_IN.search(text):
        return "lead-in", text
    if last in _DANGLERS and not _ends_sentence(words[i]["w"]):
        return "dangler", text
    return "ok", text


def polish_edges(start, end, words, video_duration, min_duration, max_duration, keep=None):
    """Fix a clip that opens on a continuation or closes on a fragment.

    ``keep`` = (start, end) a moment that must stay inside (the hook's line).
    Returns ``(start, end, notes)``; unchanged when no safe fix exists."""
    notes = []
    if not words:
        return start, end, notes
    bnds = _boundaries(words)

    def ok_len(a, b):
        return min_duration <= b - a <= max_duration

    def keeps(a, b):
        return not keep or (a <= keep[0] + 0.05 and b >= keep[1] - 0.05)

    # --- ending
    kind, text = _ending_status(words, end)
    if kind != "ok":
        anchor = start
        fixed = None
        li = _last_word_index(words, end)
        last_e = float(words[li]["e"]) if li is not None else end
        back = [(t, n, r) for t, n, r in bnds
                if end - 10.0 <= t < last_e - 0.05 and n >= 3 and ok_len(anchor, t + 0.2) and keeps(anchor, t)]
        fwd = [(t, n, r) for t, n, r in bnds
               if end < t <= end + (8.0 if kind == "lead-in" else 6.0) and n >= 3 and ok_len(anchor, t + 0.2)]
        # a lead-in wants its payoff, so look ahead first (unless that is a plug);
        # a fragment wants the thought it cut, trimmed back before running on.
        def pick(cands, latest=True):
            for rank in (0, 1, 2):
                level = [c for c in cands if c[2] == rank]
                if level:
                    return max(level, key=lambda c: c[0]) if latest else min(level, key=lambda c: c[0])
            return None
        if kind == "lead-in":
            cand = pick(fwd, latest=False)
            if cand:
                k = _last_word_index(words, cand[0])
                nxt_text = " ".join(str(w["w"]) for w in words if end <= float(w["s"]) <= cand[0] + 0.05)
                if not _PLUG.search(nxt_text):
                    fixed = (cand[0], k, "ended on a lead-in, now closes on its payoff")
            if not fixed:
                cand = pick(back)
                if cand:
                    fixed = (cand[0], _last_word_index(words, cand[0]), "ended on a lead-in, trimmed back")
        else:
            cand = pick(back) or pick(fwd, latest=False)
            if cand:
                fixed = (cand[0], _last_word_index(words, cand[0]),
                         f"ended on a {kind} ('...{text[-28:]}'), moved to a finished sentence")
        if fixed and fixed[1] is not None:
            new_end = _tail_after(words, fixed[1], video_duration)
            if ok_len(start, new_end) and keeps(start, new_end):
                end = new_end
                notes.append(fixed[2])

    # --- opening
    i0 = next((i for i, w in enumerate(words) if float(w["s"]) >= start - 0.05), None)
    if i0 is not None and i0 > 0:
        first = re.sub(r"[^\w']", "", str(words[i0]["w"]).lower())
        if first in _CONTINUATION:
            sents = sentences(words)
            prev = [s for s in sents if s[1] <= float(words[i0]["s"]) + 0.05 and float(words[i0]["s"]) - s[0] <= 8.0]
            if prev:
                ps = prev[-1][0]
                gap = max(0.0, ps - max([float(w["e"]) for w in words if float(w["e"]) <= ps - 0.01] or [0.0]))
                new_start = max(0.0, ps - min(0.35, gap / 2))
                if ok_len(new_start, end):
                    start = new_start
                    notes.append(f"opened on '{first}', moved back to the sentence it continues")
    return start, end, notes


def finalize_clip(short, words, video_duration, min_duration, max_duration, snap=None):
    """Hook-aware replacement for the plain snap in ``get_viral_clips``.

    Reads ``short['start']/['end']/['viral_hook_text']``, writes the final
    ``start``/``end`` back (plus ``edge_notes``, ``hook_anchored``) and
    returns the notes."""
    if snap is None:
        from clip_selection import snap_clip_to_words as snap
    start, end = float(short.get("start", 0)), float(short.get("end", 0))
    hook = str(short.get("viral_hook_text") or "").strip()
    notes = []
    keep = None
    if os.environ.get("CLIP_POLISH", "1").strip() != "0" and words:
        sents = sentences(words)
        a_start, a_end, note = anchor_to_hook(start, end, hook, sents, max_duration)
        if note:
            notes.append(note)
            start, end = a_start, a_end
            loc = locate_hook(hook, sents, near=(start, end))
            keep = (loc[0], loc[1]) if loc else None
            short["hook_anchored"] = True
    ns, ne = snap(start, end, words, video_duration,
                  min_duration=min_duration, max_duration=max_duration)
    if os.environ.get("CLIP_POLISH", "1").strip() != "0" and words:
        ps, pe, pnotes = polish_edges(ns, ne, words, video_duration, min_duration, max_duration, keep=keep)
        ns, ne = round(ps, 3), round(pe, 3)
        notes.extend(pnotes)
    short["start"], short["end"] = ns, ne
    if notes:
        short["edge_notes"] = notes
    return notes


# --- 3. hook and title ----------------------------------------------------------

def _said_early(text, sents, start, span, early_text):
    """True when ``text`` is said in the first EARLY_FRACTION of the clip.

    Uses the sentence the text is said in when it can be found (so a line that
    only shares words with an early sentence does not pass); otherwise falls
    back to word overlap with the early part."""
    loc = locate_hook(text, sents)
    if loc:
        return (loc[0] - start) < EARLY_FRACTION * span
    return is_grounded(text, early_text)


def title_is_safe(title, spoken):
    """A rewritten title may not bring in a number the clip never says."""
    nums = {w for w in content_words(title) if any(c.isdigit() for c in w)}
    return nums <= content_words(spoken)


def _clip_words(words, start, end):
    return [w for w in words if float(w["e"]) > start and float(w["s"]) < end]


def best_spoken_line(sents, start, end, max_words=12, min_score=2.5):
    """The most hook-like sentence in the clip's first 60%: a question or a
    number. A plain statement makes a weak hook, and no hook beats a bad one."""
    span = max(1.0, end - start)
    best, best_score = None, 0.0
    for s, e, text in sents:
        n = len(text.split())
        if not 4 <= n <= max_words or (s - start) > 0.6 * span:
            continue
        score = 1.0 + (2.0 if "?" in text else 0.0) + (2.0 if re.search(r"\d", text) else 0.0)
        score += 1.0 if 5 <= n <= 10 else 0.0
        score -= 2.0 if text.split()[0].lower().strip(",.") in _FILLER_START else 0.0
        score -= (s - start) / span
        if score >= min_score and score > best_score:
            best, best_score = text, score
    return best


REWRITE_PROMPT = """Below is everything said in a short vertical video clip (about {seconds:.0f} seconds). Each line shows when it is spoken and whether it is EARLY (first 70% of the clip) or LATE (the last part, where the payoff usually is).

Write an on-screen HOOK for the first 4 seconds and a TITLE.

HOOK rules:
- At most 10 words, plain sentence case, no emojis, no hashtags, no quotation marks.
- Take it from the speaker's own words (or a close paraphrase) in EARLY lines only. Never reveal what a LATE line says: the hook teases, it does not give away the ending.
- Name the most concrete thing in the clip: a number, a name, a claim. A line that would fit any clip of this video is wrong.
- A cold viewer must want to see what happens next.

TITLE rules:
- At most 80 characters. Say what actually happens in THIS clip, using a concrete detail from the transcript.
- No claim or promise the clip does not deliver.

Reply with JSON only: {{"hook": "...", "title": "..."}}

Working title (context only, may be wrong): {title}

Transcript:
{lines}
"""


def format_lines(sents, start, end):
    span = max(1.0, end - start)
    rows = []
    for s, e, text in sents:
        rel = max(0.0, s - start)
        tag = "EARLY" if rel < EARLY_FRACTION * span else "LATE"
        rows.append(f"[{tag} {int(rel // 60)}:{int(rel % 60):02d}] {text}")
    return "\n".join(rows)


def gemini_ask(lines_text, title, seconds, model=None):
    """``{"hook", "title"}`` written from one clip's own transcript, or None."""
    key = os.environ.get("GEMINI_API_KEY")
    if not key or not str(lines_text).strip():
        return None
    try:
        from google import genai
        from google.genai import types

        client = genai.Client(api_key=key, http_options={"timeout": 60_000})
        response = client.models.generate_content(
            model=(model or os.environ.get("HOOK_MODEL") or os.environ.get("GEMINI_MODEL")
                   or "gemini-3.1-flash-lite"),
            contents=REWRITE_PROMPT.format(seconds=seconds, title=title or "", lines=lines_text),
            config=types.GenerateContentConfig(
                response_mime_type="application/json", temperature=0.7, candidate_count=1),
        )
        data = json.loads(response.text)
        hook = str(data.get("hook") or "").strip().strip("\"'")
        new_title = str(data.get("title") or "").strip().strip("\"'")
    except Exception as exc:  # network, quota, bad JSON: the next option takes over
        print(f"   (Gemini hook rewrite unavailable: {exc})")
        return None
    return {"hook": hook if 2 <= len(hook.split()) <= 12 else "",
            "title": new_title if 3 <= len(new_title) <= 100 else ""}


def choose_hooks(shorts, transcript, ask=None, use_gemini=True):
    """Set ``viral_hook_text`` (and a weak ``video_title_for_youtube_short``)
    of every clip so that both come from what the clip says. Empty hook text
    means: no hook for this clip. Returns a list of one summary line per clip."""
    ask = ask or gemini_ask
    words = words_from_transcript(transcript)
    report = []
    for n, short in enumerate(shorts, 1):
        start, end = float(short.get("start", 0)), float(short.get("end", 0))
        in_clip = _clip_words(words, start, end)
        sents = sentences(in_clip)
        span = max(1.0, end - start)
        spoken = " ".join(t for _, _, t in sents)
        early = " ".join(t for s, _, t in sents if s - start < EARLY_FRACTION * span)
        picker = str(short.get("viral_hook_text") or "").strip()
        title = str(short.get("video_title_for_youtube_short") or "").strip()
        short["picker_hook_text"] = picker

        picker_in_clip = bool(picker) and is_grounded(picker, spoken)
        picker_early = picker_in_clip and _said_early(picker, sents, start, span, early)

        result = None
        if use_gemini and spoken:
            result = ask(format_lines(sents, start, end), title, span)

        hook, source = None, None
        if picker_early:
            hook, source = picker, "the picker's hook, said early in the clip"
        rewrite = (result or {}).get("hook") or ""
        if not hook and rewrite and is_grounded(rewrite, spoken) and _said_early(rewrite, sents, start, span, early):
            hook, source = rewrite, "Gemini rewrite from this clip's own transcript"
        if not hook:
            line = best_spoken_line(sents, start, end)
            if line:
                hook, source = line, "a question or number spoken early in the clip"
        if not hook and picker_in_clip:
            hook, source = picker, "the picker's hook (said late in the clip, no better option)"
        short["viral_hook_text"] = hook or ""
        short["hook_source"] = source or "none"

        new_title = (result or {}).get("title") or ""
        if (new_title and os.environ.get("CLIP_TITLE_REWRITE", "1").strip() != "0"
                and title_is_safe(new_title, spoken) and new_title != title):
            short["picker_title"] = title
            short["video_title_for_youtube_short"] = new_title
            short["title_source"] = "Gemini rewrite from this clip's own transcript"

        line = (f"Clip {n}: hook '{hook}' ({source})" if hook
                else f"Clip {n}: no hook (nothing said in the clip made a good one)")
        if short.get("title_source"):
            line += f" | title rewritten: '{short['video_title_for_youtube_short']}'"
        report.append(line)
        print(f"   \U0001fa9d {line}")
    return report
