"""Influencer jobs: move each clip's end to where its point actually lands. Keeps the old end on any problem."""
import json
import os

import clip_polish

PROMPT = """A short video clip starts at the first line below. It is currently cut after line {now}.
Pick the line after which it should end so the viewer hears the payoff: the answer, result, punchline
or conclusion of what the opening sets up. Do not end on a question or a lead-in. Keep it as short as
possible while complete. Return JSON: {{"end_line": <number>}}.

{lines}"""


def ask(prompt):
    from google import genai
    from google.genai import types
    # Keep the client in a variable: a temporary one is closed before the request is sent.
    client = genai.Client(api_key=os.environ["GEMINI_API_KEY"], http_options={"timeout": 60_000})
    reply = client.models.generate_content(
        model=os.environ.get("GEMINI_MODEL") or "gemini-3.1-flash-lite", contents=prompt,
        config=types.GenerateContentConfig(response_mime_type="application/json", temperature=0))
    return json.loads(reply.text)


def fix_endings(shorts, transcript, duration, ask=ask, longest=60.0, shortest=15.0):
    sents = clip_polish.sentences(clip_polish.words_from_transcript(transcript))
    for n, clip in enumerate(shorts, 1):
        try:
            start, end = float(clip["start"]), float(clip["end"])
            near = [s for s in sents if s[1] > start and s[0] < end + 40]
            now = max((i for i, s in enumerate(near) if s[0] < end - 0.2), default=0)
            lines = "\n".join(f"{i}: {s[2]}" for i, s in enumerate(near))
            pick = int(ask(PROMPT.format(now=now, lines=lines))["end_line"])
            if not 0 <= pick < len(near):
                continue
            new = min(near[pick][1] + 0.3, duration)
            if pick + 1 < len(near):
                new = min(new, max(near[pick][1], near[pick + 1][0]))
            if shortest <= new - start <= longest:
                print(f"Payoff check, clip {n}: end {end:.1f} -> {new:.1f}")
                clip["end"] = round(new, 3)
        except Exception as e:
            print(f"Payoff check skipped for clip {n} ({type(e).__name__}: {e})")
