"""Vercel Python function: POST /api/engine — the stateless scheduling engine (docs/API_CONTRACT.md §2).

Body {"op": "<op>", ...}. Every call verifies the Firebase ID token and the caller's role first. Nothing is stored
but the activity log (round 6 §9.36): before an op builds a file to hand back (`export` with a file,
`school_bundle`), one `data.export` chain entry is written (scheduler/audit_chain.py, with the request's IP, device
and request id). If it can't be written, nothing is built and no file goes out: 503 with "The activity log couldn't
be written, so nothing was changed." (or the daily-quota sentence), 429 past the day's activity limit. The pre-flight
`export` (no file) and every other op write nothing.
Errors: 400 bad input (message shown), 401/403 auth, 403 a file op (`export` with a file, `school_bundle`) for staff
whose download is off, 405 non-POST, 413 body > 4.4 MB, 421 emulator mode reached through a non-loopback host name,
429/503 the activity log (above), 500 unexpected. Every error is a JSON {"error"} body, including the ones
http.server raises itself (unknown method, bad request line). A 500 is logged as a reference id, the exception type
and the traceback frames only, never the exception message (it could quote student data).
"""
import json
import os
import sys
import traceback
import uuid
from http.server import BaseHTTPRequestHandler

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from scheduler import audit_chain, cloud  # noqa: E402
from scheduler.webapi import FILE_OPS, PayloadError, dispatch  # noqa: E402

MAX_BODY_BYTES = 4_400_000


class handler(BaseHTTPRequestHandler):
    server_version = "engine"  # no Python version banner
    sys_version = ""

    def _send(self, status: int, body: dict) -> None:
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        if status == 405:
            self.send_header("Allow", "POST")
        self.end_headers()
        if getattr(self, "command", None) != "HEAD":
            self.wfile.write(data)

    def send_error(self, code, message=None, explain=None):  # noqa: ARG002
        """Every error http.server raises itself (501 for a method with no do_*, 400 bad request line, 414, 431,
        505) as contract JSON instead of its HTML page; never echoes its message (it quotes the raw request line)."""
        self.close_connection = True
        if code == 501:
            return self._send(405, {"error": "use POST"})
        self._send(code, {"error": "bad request"})

    def do_POST(self):  # noqa: N802 (name required by BaseHTTPRequestHandler)
        try:
            cloud.check_host(self.headers.get("Host"), self.headers.get("X-Forwarded-Host"))
            caller = cloud.verify_request(self.headers.get("Authorization"))
            try:
                length = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                raise PayloadError("bad Content-Length") from None
            if length > MAX_BODY_BYTES:
                return self._send(413, {"error": "The request is larger than 4.4 MB."})
            if length <= 0:
                raise PayloadError("the request body is empty")
            try:
                body = json.loads(self.rfile.read(length))
            except (json.JSONDecodeError, UnicodeDecodeError):
                raise PayloadError("the request body is not valid JSON") from None
            # Staff whose download is off may still run every op, including an export with no `file` (the pre-flight
            # check behind Mark final); only the ops that hand back a file are refused.
            op = body.get("op") if isinstance(body, dict) else None
            refusal = cloud.download_refusal(op, body, caller.get("download") is True)
            if refusal:
                return self._send(403, {"error": refusal})
            if op in FILE_OPS:
                # the chain entry first (round 6 §9.36): the op calls this once the request is checked, before it
                # builds the file; a ChainError here means no file is built or returned
                context = audit_chain.request_context(self.headers, getattr(self, "path", ""), "POST")
                actor = audit_chain.actor_of(caller)
                result = dispatch(body, before_file=lambda event: audit_chain.append_entry(None, actor, event, context))
            else:
                result = dispatch(body)
                # PR 4b-1: the verdict the decision write checks (with the digest of what the check ran on), signed here
                # with the room-check key derived from the activity log's (webapi stays pure)
                if op == "room_check":
                    result["verdict"] = audit_chain.sign_room_verdict(result["verdict"])
            self._send(200, result)
        except cloud.AuthError as exc:
            self._send(exc.status, {"error": str(exc)})
        except audit_chain.ChainError as exc:
            self._send(exc.status, {"error": exc.message})
        except PayloadError as exc:
            self._send(400, {"error": str(exc)})
        except Exception as exc:
            ref = uuid.uuid4().hex[:8]
            frames = "".join(traceback.format_tb(exc.__traceback__))
            print(f"engine error ref={ref} type={type(exc).__name__}\n{frames}", file=sys.stderr, flush=True)
            self._send(500, {"error": f"Something went wrong (ref {ref})."})
