"""Influencer jobs: move each clip's end to where its point actually lands. Keeps the old end on any problem.

One request covers every clip: the Gemini free tier allows 15 requests a minute, and the hook step needs
its share. Every clip prints one "Payoff check" line saying what happened.
"""
import json
import os
import time

import clip_polish

PROMPT = """Below are {count} short video clips. Each starts at its line 0 and is currently cut after the line named.
For each clip pick the line after which it should end so the viewer hears the payoff: the answer, result,
punchline or conclusion of what the opening sets up. Do not end on a question or a lead-in. Keep it as short
as possible while complete. Return JSON: {{"ends": [{{"clip": <number>, "end_line": <number>}}]}}.

{blocks}"""

WAITS = (15, 45)  # seconds before the 2nd and 3rd attempt; a free-tier limit clears within a minute


def ask(prompt):
    from google import genai
    from google.genai import types
    # Keep the client in a variable: a temporary one is closed before the request is sent.
    client = genai.Client(api_key=os.environ["GEMINI_API_KEY"], http_options={"timeout": 60_000})
    reply = client.models.generate_content(
        model=os.environ.get("GEMINI_MODEL") or "gemini-3.1-flash-lite", contents=prompt,
        config=types.GenerateContentConfig(response_mime_type="application/json", temperature=0))
    return json.loads(reply.text)


def ask_with_retries(prompt, ask, waits):
    for attempt in range(len(waits) + 1):
        try:
            return {int(x["clip"]): int(x["end_line"]) for x in ask(prompt)["ends"]}
        except Exception as e:
            if attempt == len(waits):
                raise
            print(f"Payoff check: attempt {attempt + 1} failed ({type(e).__name__}), retrying in {waits[attempt]}s")
            time.sleep(waits[attempt])


def fix_endings(shorts, transcript, duration, ask=ask, longest=60.0, shortest=15.0, waits=WAITS):
    try:
        sents = clip_polish.sentences(clip_polish.words_from_transcript(transcript))
        jobs, blocks = {}, []
        for n, clip in enumerate(shorts, 1):
            start, end = float(clip["start"]), float(clip["end"])
            near = [s for s in sents if s[1] > start and s[0] < end + 40]
            if not near:
                print(f"Payoff check, clip {n}: no speech found, end kept")
                continue
            now = max((i for i, s in enumerate(near) if s[0] < end - 0.2), default=0)
            jobs[n] = (clip, start, end, near, now)
            lines = "\n".join(f"{i}: {s[2]}" for i, s in enumerate(near))
            blocks.append(f"CLIP {n} (currently cut after line {now}):\n{lines}")
        if not jobs:
            return
        picks = ask_with_retries(PROMPT.format(count=len(jobs), blocks="\n\n".join(blocks)), ask, waits)
    except Exception as e:
        print(f"Payoff check skipped for all clips ({type(e).__name__}: {e})")
        return

    for n, (clip, start, end, near, now) in jobs.items():
        pick = picks.get(n)
        if pick is None or not 0 <= pick < len(near):
            print(f"Payoff check, clip {n}: no usable answer, end kept")
            continue
        if pick == now:
            print(f"Payoff check, clip {n}: end {end:.1f} already right")
            continue
        new = min(near[pick][1] + 0.3, duration)
        if pick + 1 < len(near):
            new = min(new, max(near[pick][1], near[pick + 1][0]))
        if not shortest <= new - start <= longest:
            print(f"Payoff check, clip {n}: wanted end {new:.1f}, but that makes {new - start:.0f}s "
                  f"(allowed {shortest:.0f}-{longest:.0f}s), end kept")
            continue
        print(f"Payoff check, clip {n}: end {end:.1f} -> {new:.1f}")
        clip["end"] = round(new, 3)
