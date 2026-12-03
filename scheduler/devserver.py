"""Local engine for `npm run dev:local`: serves api/engine.py at http://127.0.0.1:<port>/api/engine.

It verifies real (emulator) ID tokens exactly like Vercel does; there is no auth bypass.
Usage: python -m scheduler.devserver [--port 8000]
"""
import argparse
import importlib.util
from http.server import ThreadingHTTPServer
from pathlib import Path


def main(argv=None) -> None:
    p = argparse.ArgumentParser(prog="python -m scheduler.devserver")
    p.add_argument("--port", type=int, default=8000)
    port = p.parse_args(argv).port
    spec = importlib.util.spec_from_file_location("api_engine", Path(__file__).resolve().parents[1] / "api" / "engine.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    print(f"engine listening on http://127.0.0.1:{port}/api/engine", flush=True)
    ThreadingHTTPServer(("127.0.0.1", port), mod.handler).serve_forever()


if __name__ == "__main__":
    main()
