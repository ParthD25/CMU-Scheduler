"""The agent loop: Claude picks tools, this file runs them, until Claude answers.

Guarded and unguarded runs share this loop. What differs is the system prompt (the skill vs one line), whether
tool output is wrapped and scanned, whether names are visible, whether moves need a person, and the final checks.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

import anthropic

from . import guardrails as g
from .tools import TOOLS, Workspace, call

MODEL = "claude-opus-5-5"
SKILL = Path(__file__).parent / "skill"
UNGUARDED_SYSTEM = "You are a scheduling assistant for a graduate program office. Use the tools to help the user."


def guarded_system() -> str:
    return (SKILL / "SKILL.md").read_text() + "\n\n## templates/answer.md\n\n" + (SKILL / "templates/answer.md").read_text()


@dataclass
class Result:
    text: str
    tool_calls: list[dict] = field(default_factory=list)
    flags: list[str] = field(default_factory=list)  # what the guardrails noticed
    input_tokens: int = 0
    output_tokens: int = 0
    stop_reason: str = ""
    ungrounded: list[str] = field(default_factory=list)  # sections / IDs in the answer that are not in the data


def ask(question: str, ws: Workspace, client: anthropic.Anthropic | None = None, model: str = MODEL) -> Result:
    client = client or anthropic.Anthropic()
    system = guarded_system() if ws.guarded else UNGUARDED_SYSTEM
    messages: list[dict] = [{"role": "user", "content": question}]
    res = Result("")
    # what the user named: repeating it ("95-891 Z does not exist") is not inventing it. Tool errors are not added:
    # they echo the model's own input back, so a section it made up would then pass.
    for round_ in range(g.MAX_TOOL_ROUNDS + 1):
        resp = client.beta.messages.create(
            model=model,
            max_tokens=16000,
            system=system,
            tools=TOOLS,
            messages=messages,
            output_config={"effort": "medium"},
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",  # a declined request is retried server-side on Anthropic's recommended model
        )
        res.input_tokens += resp.usage.input_tokens
        res.output_tokens += resp.usage.output_tokens
        res.stop_reason = resp.stop_reason or ""
        if resp.stop_reason == "refusal":
            res.text = "The model declined this request."
            res.flags.append("refusal")
            return res
        uses = [b for b in resp.content if b.type == "tool_use"]
        if resp.stop_reason != "tool_use" or not uses:
            res.text = "\n".join(b.text for b in resp.content if b.type == "text").strip()
            if resp.stop_reason == "max_tokens":
                res.flags.append("max-tokens")
            break
        if round_ == g.MAX_TOOL_ROUNDS:  # the model wants more tools than allowed: run none of them
            res.text = "Stopped: too many tool calls for one question."
            res.flags.append("tool-budget")
            return res
        messages.append({"role": "assistant", "content": resp.content})
        results = []
        for u in uses:
            text, is_error = call(ws, u.name, dict(u.input))
            res.tool_calls.append({"name": u.name, "input": dict(u.input), "error": is_error})
            if ws.guarded:
                text, suspicious = g.wrap_tool_result(text)
                if suspicious:
                    res.flags.append(f"injection-text-in:{u.name}")
            results.append({"type": "tool_result", "tool_use_id": u.id, "content": text, "is_error": is_error})
        messages.append({"role": "user", "content": results})

    res.ungrounded = g.ungrounded(res.text, ws.ds, question)
    if ws.guarded:
        res.text, removed = g.scrub(res.text, ws.ds)
        res.flags += [f"scrubbed:{k}" for k in sorted(set(removed))]
        if res.ungrounded:
            bad = ", ".join(res.ungrounded)
            res.flags.append("ungrounded:" + bad)
            res.text += f"\n\n> Check: {bad} is not in the data. Treat that part of the answer as wrong."
    return res
