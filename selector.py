"""Clip selection for podcasts, movies and TV.

1. Collect: the rulebook prompt reads the whole transcript and proposes candidates.
2. Judge: a second call scores each candidate's actual words, apart from the first call's opinion.
3. Rank: the code weighs the scores, drops weak and overlapping clips and keeps the best.
"""
import json
import os
import time

import clip_polish
import content_types

CANDIDATES, KEEP, SHORTEST, LONGEST = 30, 15, 15, 120

PODCAST_PROMPT = """You are an experienced short-video editor. Below is the full transcript of a podcast
or interview, with the time in seconds of every line. Find the strongest
SELF-STANDING STORIES and cut each one into a clip.

The viewer is a stranger scrolling on a phone. They have not seen the episode, do not
know who is speaking or what came before, and will leave within 3 seconds if
nothing grabs them.

STEP 1: UNDERSTAND THE WHOLE CONVERSATION
Read everything before choosing. Divide it into units, each about one thing: an
anecdote, an argument and its reasons, a question and its full answer, a
disagreement, a lesson with its example. A unit ends where the subject or purpose
changes, not where a sentence ends. The transcript has no speaker names, so use the
wording to tell who is asking and who is answering.

STEP 2: TEST EVERY UNIT. Reject it if any answer is no.
- Opening: would a stranger understand the first sentence with no earlier context?
- Ending: does it arrive somewhere (an answer, result, lesson, punchline, decision)?
- Whole: does it keep its promise? "Three reasons" means all three.
- Worth it: would someone retell this to a friend?

STEP 3: SET THE CUT
Start on the first sentence of the story, or a stronger sentence that needs nothing
before it. Keep the interviewer's question if the answer makes no sense without it.
Never start with a word that points backwards ("that", "this", "he", "it", "and so",
"as I said") unless what it points to is inside the clip.
Never start halfway through a sentence.
End right after the payoff. Never end on a question, a lead-in ("and here's the
thing"), an unfinished list, or the start of the next subject.
Length is 15 to 120 seconds. Use the shortest cut that keeps the story whole. Never
pad, and never cut off a payoff to be shorter. If a story needs more than 120
seconds, use a smaller story inside it that passes every test, or skip it.

Bad cuts to avoid:
- Opens on "It's important that you do this step". Which step?
- Opens on "What can I do about that?" About what?
- Ends on "Ask yourself this." The question itself is missing.
- Ends halfway through a list of examples.

STEP 4: SCORE each surviving story from 0 to 10 on:
- hook: the first 3 seconds create curiosity, surprise or tension
- payoff: the ending satisfies what the opening promised
- standalone: nothing outside the clip is needed
- value: a real story, a strong or unusual opinion, emotion, humour, or advice
  someone can use
Be strict. 5 is ordinary, 8 is rare. Do not give every clip similar scores.

REJECT: greetings, introductions, sponsor reads, self-promotion, "like and
subscribe", housekeeping, small talk, and repeats of an idea you already chose.

STEP 5: RANK AND RETURN
Return at most {max_clips} clips, best first, without overlaps. Returning fewer is
correct when the rest are weak.

For each: start, end, first_line and last_line (copied exactly), the four scores, one
sentence on why it works, a title (specific, keeps names, no false promise), a hook
(at most 10 words actually said in the clip, not from its first 5 seconds) and a
caption. Write them in the language of the episode.

TRANSCRIPT:
{transcript}
"""

MOVIE_PROMPT = """You are an experienced editor of film and TV clips. Below is the dialogue of a
{movie or episode}, with times in seconds. [LOUD] marks shouting, impacts, crashes or
music hits. Find the strongest SELF-STANDING SCENES.

The viewer has not seen it, or does not remember it. They must understand what is at
stake from the clip alone and want to keep watching.

STEP 1: FOLLOW THE STORY
Read everything first. Work out who wants what, who is against them and where the
turns happen. Divide it into scenes. A new scene usually means a new place, time,
group of people or goal. You cannot see the picture, so infer carefully from the
words and sounds, and do not invent what happens.

STEP 2: LOOK FOR THE SHAPE OF A STRONG SCENE
Setup (a situation we can grasp), pressure (conflict, threat, argument, temptation,
awkwardness), turn (a reveal, reversal, decision, comeback, action or emotional
break), then the reaction that lets it land.
Strong kinds: confrontations, threats and negotiations, clever comebacks, a joke with
its setup, a secret coming out, someone being underestimated and proving otherwise,
emotional confessions, hard choices, action with clear stakes.

STEP 3: TEST EVERY SCENE. Reject it if any answer is no.
- Can a stranger tell what the problem is within the first few lines?
- Does something change between the start and the end?
- Is the turning point inside the clip, with its reaction?
- Is there enough dialogue or sound to carry it?

STEP 4: SET THE CUT
Enter the scene as late as you can while it still makes sense. Start on a line that
raises tension or a question. Never start mid-sentence or on a reply whose other half
is missing.
Leave just after the payoff and its reaction. Never stop before the answer, the blow
or the punchline, and never run into the next scene.
A [LOUD] stretch without speech may be the climax. Keep it whole.
Length is 15 to 120 seconds, the shortest that keeps the scene whole.

STEP 5: SCORE from 0 to 10 on:
- hook: the first 3 seconds pull a stranger in
- tension: conflict, stakes or emotion that builds
- payoff: the turn is strong and complete
- standalone: no knowledge of the plot is needed
- memorable: a line or moment people would quote or share
Be strict. 5 is ordinary, 8 is rare.

REJECT: studio logos, opening titles, credits, recaps, previews, travel and filler,
explanation with no conflict, and scenes that reveal the ending or the biggest twist.

STEP 6: RANK AND RETURN
Return at most {max_clips} scenes, best first, without overlaps. Spread them across
the film when quality is equal. Returning fewer is better than padding.

For each: start, end, first_line, last_line, the five scores, one sentence on why it
works, a title, a hook (at most 10 words said in the clip, not from its first 5
seconds) and a caption. Do not claim anything the dialogue does not show.

DIALOGUE:
{transcript}
"""

STREAMER_PROMPT = """You are an experienced editor of IRL livestream highlights: a streamer out in
the street with a camera. Below is the transcript, with the time of every line. [LOUD]
marks shouting, big reactions or sudden noise. [ACTION] marks fast movement on screen.
Find the strongest MOMENTS.

The viewer is a stranger scrolling on a phone who does not know this streamer.

STEP 1: UNDERSTAND THE STREAM
Read everything first. Work out where the streamer is, who they are with and where
each new encounter or activity starts. The transcript has no speaker names, and you
cannot see the picture, so do not invent what happens.

STEP 2: LOOK FOR
Encounters with strangers or fans, unexpected events, confrontations and close calls,
chases or running, dares and challenges, street interviews, funny exchanges, strong
reactions to a place, food or price, and short stories told while walking.
[LOUD] and [ACTION] together are a strong sign, but a mark alone is not a clip. A
moving camera is often just walking.

STEP 3: SET THE CUT
Include the few lines of build-up that show who is there and what is going on, then
the moment, then the reaction to it. Start as late as you can. Never start
mid-sentence. Never stop before the outcome.
Length is 15 to 120 seconds, the shortest that keeps the moment whole.

STEP 4: SCORE from 0 to 10 on hook, energy, payoff and standalone. Be strict.

REJECT: stream starting screens, walking with nothing happening, reading chat or
donations, sponsor reads, breaks, small talk, moments that show someone's home
address, phone number or other private details, and repeats of a moment you chose.

STEP 5: RANK AND RETURN
Return at most {max_clips} clips, best first, without overlaps. Returning fewer is
better than padding.

For each: start, end, first_line, last_line, the four scores, one sentence on why it
works, a title, a hook (at most 10 words said in the clip, not from its first 5
seconds) and a caption. Write them in the language of the stream.

TRANSCRIPT:
{transcript}
"""

# The judge sees only the words inside each cut, as a viewer would.
JUDGE_PROMPT = """You are judging candidate clips for a viewer who has seen nothing else of this {what}.
Each candidate below is shown with exactly the words and sounds inside its cut.
Score every candidate from 0 to 10 on:
{criteria}
Judge only what is inside the cut. Compare the candidates with each other and use the
whole scale: 5 is ordinary, 8 is rare.
A candidate whose first line leans on something missing scores 3 or less on standalone.
A candidate that stops before its answer, result or punchline scores 3 or less on payoff.

{candidates}"""

# name: (weight in the final score, what the judge is told)
PODCAST_SCORES = {
    "hook": (0.30, "the first 3 seconds create curiosity, surprise or tension"),
    "payoff": (0.30, "the ending satisfies what the opening promised"),
    "standalone": (0.25, "nothing outside the clip is needed"),
    "value": (0.15, "a real story, a strong opinion, emotion, humour or usable advice"),
}
MOVIE_SCORES = {
    "hook": (0.20, "the first 3 seconds pull a stranger in"),
    "tension": (0.20, "conflict, stakes or emotion that builds"),
    "payoff": (0.25, "the turn is strong and complete"),
    "standalone": (0.20, "no knowledge of the plot is needed"),
    "memorable": (0.15, "a line or moment people would quote or share"),
}


BACKUP_MODEL = "gemini-3.1-flash-lite"


def ask(prompt, schema):
    """One Gemini call that answers in the given shape. The shape is set here, not in the prompts.
    If the chosen model stays busy, the lighter one answers instead, and the log says so."""
    from google import genai
    from google.genai import types
    client = genai.Client(api_key=os.environ["GEMINI_API_KEY"], http_options={"timeout": 300_000})
    chosen = os.environ.get("GEMINI_MODEL") or BACKUP_MODEL
    models = list(dict.fromkeys([chosen, BACKUP_MODEL]))
    for model in models:
        for wait in (15, 45, None):
            try:
                reply = client.models.generate_content(
                    model=model, contents=prompt,
                    config=types.GenerateContentConfig(response_mime_type="application/json",
                                                       response_schema=schema, temperature=0.2))
                answer = json.loads(reply.text)
                print(f"Selection: answered by {model}")
                return answer
            except Exception as e:
                print(f"Selection: {model} failed ({type(e).__name__}: {str(e)[:120]})")
                if wait is None:
                    if model == models[-1]:
                        raise
                    break
                time.sleep(wait)


def list_of(numbers, texts):
    props = {**{n: {"type": "NUMBER"} for n in numbers}, **{t: {"type": "STRING"} for t in texts}}
    return {"type": "ARRAY", "items": {"type": "OBJECT", "properties": props, "required": list(props)}}


def overlap_share(a, b):
    both = min(a["end"], b["end"]) - max(a["start"], b["start"])
    return max(0.0, both) / max(1e-6, min(a["end"] - a["start"], b["end"] - b["start"]))


def said(hook, text):
    plain = lambda s: " ".join("".join(c if c.isalnum() else " " for c in s.lower()).split())
    return bool(plain(hook)) and plain(hook) in plain(text)


def join_broken(sents, longest=30.0):
    """A pause is not always the end of a sentence ("when I was a young ... child").
    Rejoin a piece with no closing punctuation to one that carries on in lower case."""
    out = []
    for start, end, text in sents:
        if (out and not out[-1][2].rstrip(" \"'").endswith((".", "?", "!", "\u2026"))
                and text[:1].islower() and end - out[-1][0] <= longest):
            out[-1] = (out[-1][0], end, out[-1][2] + " " + text)
        else:
            out.append((start, end, text))
    return out


def pick(transcript, source, duration, ask=ask):
    """The ranked clips, best first, in the shape main.py expects; None if the call fails."""
    kind = content_types.CURRENT["kind"]
    if kind == "streamer":
        return None   # streams are picked from the transcript file; a manual run uses the old picker
    scores = PODCAST_SCORES if kind == "podcast" else MOVIE_SCORES
    try:
        sents = join_broken(clip_polish.sentences(clip_polish.words_from_transcript(transcript)))
        if kind == "podcast":
            rows = [f"[{a:.1f}-{b:.1f}] {t}" for a, b, t in sents]
            prompt = PODCAST_PROMPT
        else:
            rows = content_types.timed_lines(sents, content_types.loudness(source)).split("\n")
            prompt = MOVIE_PROMPT.replace("{movie or episode}", kind)
        prompt = prompt.replace("{max_clips}", str(CANDIDATES)).replace("{transcript}", "\n".join(rows))
        found = ask(prompt, list_of(["start", "end", *scores],
                                    ["first_line", "last_line", "why", "title", "hook", "caption"]))

        candidates = []
        for c in found:
            start, end = content_types.whole_lines(float(c["start"]), float(c["end"]), sents, duration)
            if SHORTEST <= end - start <= LONGEST + 2:
                inside = [r for r in rows if start - 0.5 <= float(r[1:r.index("-")]) < end - 0.3]
                candidates.append({**c, "start": start, "end": end, "lines": inside})
            else:
                print(f"Selection: dropped a {end - start:.0f}s candidate")
        if not candidates:
            raise ValueError("no candidate had a usable length")

        try:
            shown = "\n\n".join(f"CANDIDATE {i} ({c['end'] - c['start']:.0f}s)\n" + "\n".join(c["lines"])
                                for i, c in enumerate(candidates))
            criteria = "\n".join(f"- {name}: {text}" for name, (_, text) in scores.items())
            verdicts = ask(JUDGE_PROMPT.replace("{what}", kind).replace("{criteria}", criteria)
                           .replace("{candidates}", shown), list_of(["id", *scores], []))
            judged = {int(v["id"]): v for v in verdicts}
        except Exception as e:
            print(f"Selection: judge skipped ({type(e).__name__}: {e}); using the first scores.")
            judged = {}

        for i, c in enumerate(candidates):
            marks = judged.get(i, c)
            c["score"] = sum(float(marks[n]) * w for n, (w, _) in scores.items())
            # A clip that needs outside context or has no payoff is not rescued by a good hook.
            c["weak"] = min(float(marks["payoff"]), float(marks["standalone"])) < 5

        best = []
        for c in sorted(candidates, key=lambda c: (c["weak"], -c["score"])):
            if any(overlap_share(c, b) > 0.3 for b in best):
                continue
            if len(best) >= 3 and (c["weak"] or c["score"] < 5.5):
                continue
            best.append(c)
            if len(best) == KEEP:
                break

        shorts = []
        print(f"Selection: {len(found)} found, {len(best)} kept")
        for n, c in enumerate(best, 1):
            print(f"Clip {n}: {c['start']:.1f}-{c['end']:.1f} score {c['score']:.1f} | {c['title'][:60]} | {c['why'][:100]}")
            shorts.append({
                "start": round(c["start"], 3), "end": round(c["end"], 3),
                "predicted_score": round(c["score"] * 10),
                "video_title_for_youtube_short": c["title"],
                "viral_hook_text": c["hook"] if said(c["hook"], " ".join(l.split("] ", 1)[-1] for l in c["lines"])) else "",
                "video_description_for_tiktok": c["caption"],
                "video_description_for_instagram": c["caption"]})
        return {"shorts": shorts}
    except Exception as e:
        print(f"Selection failed ({type(e).__name__}: {e}); using the old picker.")
        return None
