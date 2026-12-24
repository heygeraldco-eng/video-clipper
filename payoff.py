"""Influencer jobs: give each clip a start that makes sense on its own and an end where its point lands.
Keeps the old cut on any problem, and always prints what it decided."""
import json
import os
import time

import clip_polish

PROMPT = """These are numbered lines from a talking video, with their times in seconds.
A short clip currently runs from line {first} to line {last}. Choose better first and last lines.
- The first line must make sense to someone who has seen nothing before it. Never start on a line that
  leans on earlier talk ("that", "this same problem", "and so") or on the second half of a thought.
- The last line must deliver the payoff of what the clip opens with: the answer, result or conclusion.
  Never end on a question, a lead-in or half of a list of examples.
- The clip must last between {shortest:.0f} and {longest:.0f} seconds, and be no longer than it needs.
- Stay on the same idea as the current clip. If it is already right, return the current lines.
Return JSON: {{"start_line": <number>, "end_line": <number>}}.

{lines}"""


def ask(prompt):
    from google import genai
    from google.genai import types
    # Keep the client in a variable: a temporary one is closed before the request is sent.
    client = genai.Client(api_key=os.environ["GEMINI_API_KEY"], http_options={"timeout": 120_000})
    for wait in (5, 15, 30, None):   # "high demand" errors usually pass
        try:
            reply = client.models.generate_content(
                model=os.environ.get("GEMINI_MODEL") or "gemini-3.1-flash-lite", contents=prompt,
                config=types.GenerateContentConfig(response_mime_type="application/json", temperature=0))
            return json.loads(reply.text)
        except Exception as e:
            if wait is None:
                raise
            print(f"Payoff check: retrying in {wait}s ({type(e).__name__})")
            time.sleep(wait)


def fix_endings(shorts, transcript, duration, ask=ask, longest=75.0, shortest=15.0):
    sents = clip_polish.sentences(clip_polish.words_from_transcript(transcript))
    for n, clip in enumerate(shorts, 1):
        try:
            start, end = float(clip["start"]), float(clip["end"])
            near = [s for s in sents if s[1] > start - 30 and s[0] < end + 40]
            inside = [i for i, s in enumerate(near) if s[1] > start + 0.2 and s[0] < end - 0.2]
            lines = "\n".join(f"{i} [{s[0]:.1f}-{s[1]:.1f}]: {s[2]}" for i, s in enumerate(near))
            reply = ask(PROMPT.format(first=inside[0], last=inside[-1], lines=lines,
                                      shortest=shortest, longest=longest))
            a, b = int(reply["start_line"]), int(reply["end_line"])
            if not 0 <= a <= b < len(near):
                print(f"Payoff check, clip {n}: kept (unusable answer {a}-{b})")
                continue
            new_start, new_end = max(0.0, near[a][0] - 0.15), min(near[b][1] + 0.3, duration)
            if a:   # do not reach back into the line before, or forward into the one after
                new_start = max(new_start, min(near[a - 1][1], near[a][0]))
            if b + 1 < len(near):
                new_end = min(new_end, max(near[b][1], near[b + 1][0]))
            length = new_end - new_start
            shared = min(end, new_end) - max(start, new_start)
            if not shortest <= length <= longest:
                print(f"Payoff check, clip {n}: kept (suggestion was {length:.0f}s long)")
            elif shared < 0.4 * min(length, end - start):
                print(f"Payoff check, clip {n}: kept (suggestion moved to a different part)")
            else:
                print(f"Payoff check, clip {n}: {start:.1f}-{end:.1f} -> {new_start:.1f}-{new_end:.1f}")
                clip["start"], clip["end"] = round(new_start, 3), round(new_end, 3)
        except Exception as e:
            print(f"Payoff check, clip {n}: kept ({type(e).__name__}: {e})")
