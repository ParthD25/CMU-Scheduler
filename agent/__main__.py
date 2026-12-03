"""python -m agent ask "question" [--unguarded]    |    python -m agent eval [--repeats N]"""
from __future__ import annotations

import argparse
import sys


def main(argv=None) -> int:
    p = argparse.ArgumentParser(prog="python -m agent", description=__doc__)
    sub = p.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("ask", help="ask one question about a simulated term")
    a.add_argument("question")
    a.add_argument("--unguarded", action="store_true", help="run without the guardrails (for comparison only)")
    e = sub.add_parser("eval", help="run the evaluation, guardrails on vs off")
    e.add_argument("--repeats", type=int, default=1)
    e.add_argument("--out", default="agent/results.md")
    args = p.parse_args(argv)

    if args.cmd == "eval":
        from .evaluate import main as run_eval
        return run_eval(args.repeats, args.out)

    from .loop import ask
    from .tools import synthetic_workspace
    ws = synthetic_workspace(guarded=not args.unguarded)
    try:
        res = ask(args.question, ws)
    except TypeError as exc:  # the anthropic SDK found no credentials
        if "authentication" not in str(exc).lower():
            raise
        print("No Anthropic credentials: set ANTHROPIC_API_KEY (see agent/README.md).", file=sys.stderr)
        return 2
    print(res.text)
    print(f"\n[tools: {', '.join(c['name'] for c in res.tool_calls) or 'none'}] [flags: {', '.join(res.flags) or 'none'}]"
          f" [tokens in/out: {res.input_tokens}/{res.output_tokens}]", file=sys.stderr)
    if ws.staged:
        for m in ws.staged:
            print(f"Staged: {m['andrew_id']} {m['from_section'] or '(none)'} -> {m['to_section']}")
        try:
            yes = input("Apply these moves? [y/N] ").strip().lower() == "y"
        except EOFError:  # no terminal to answer: treat as no
            yes = False
        if not yes:
            print("Nothing changed.")
        else:
            done, problem = ws.confirm()
            print(f"Applied {len(done)} move(s). {problem}".strip())
    return 0


if __name__ == "__main__":
    sys.exit(main())
