"""The engine's half of the hidden activity log, "the chain" (round 6 §3.3): the twin of src/lib/audit-chain.ts.

The engine writes exactly one thing to Firestore: a chain entry, `data.export`, BEFORE it builds a file it hands
back (`export` with a file, `school_bundle`; api/engine.py). The entry has the same shape, the same canonical JSON,
the same HMAC, the same head document and the same flood caps as the Next.js side, so the owner's integrity check
verifies both alike. tests/fixtures/audit_vectors.json (made by node) is checked by both test suites, so the two
can't drift; any change here is a cross-language change.

  entry      {v: 1, seq, at, type, actor: {email, uid, role, kind, owner?, operator?}, ip, ipSource, device: {id,
             idStatus, ua, browser, browserVersion, os, deviceType}, requestId, route, method, target, details,
             prevHash, keyId, hash}, stored as audit_chain/{seq zero-padded to 12}, created once, never updated or
             deleted. Round 10: the platform operator's entries say role "operator" with operator: true.
  hash       HMAC-SHA256(key[keyId], prevHash + "\\n" + canonical JSON of the entry without its hash). Canonical JSON:
             object keys sorted by UTF-16 code units (as JS's .sort()), no whitespace, text as json.dumps(...,
             ensure_ascii=False) writes it, whole numbers only (a float is refused: 1.0 is "1.0" here and "1" in JS),
             every string well-formed (a lone surrogate becomes U+FFFD). Genesis prevHash is 64 zeros.
  keys       AUDIT_HMAC_KEYS="k1:<hex>,k2:<hex>" (server-only env, the same value the Next.js side reads): every pair
             verifies, the LAST one signs.
  head       system/audit_head {seq, hash, keyId, day, dayCount, dayActors: {uid: {n, lastAuthTime, denied?}},
             deniedToday}, read and written in the same transaction as the entry: 1 read + 2 writes per entry.
  caps       per person 1,000 entries a day (the App owner 3,000), 5,000 in all; past a cap the action is refused
             (429). Denied sign-ins: 200 entries a day, then only counted, once per account. Days are Eastern
             (America/New_York, the program office's day; round 6.1 fix 5). The Spark quota's own day is still
             Pacific (cloud.QUOTA_MESSAGE says so), so one quota day spans parts of two cap days.
  checkpoint the owner's integrity check keeps a SIGNED checkpoint (round 6.1 fix 2): checkpoint_sig below is the
             twin of audit-chain.ts's checkpointSig (tests/fixtures/audit_checkpoint_vectors.json). Nothing in
             Python verifies the chain or writes the checkpoint; the twin exists so the two can't drift.
  fail closed  no key, the daily quota, contention past the retries or any Firestore error: ChainError (503 or 429)
             and the caller hands back nothing.

Request context (request_context): the same headers request-context.ts reads. IP: the first valid address in
x-vercel-forwarded-for, else x-real-ip, else x-forwarded-for, on Vercel only ("local" otherwise, client headers
ignored). UA: the raw header (first 300 chars) and a small port of parseUserAgent. Device: the hz_dev cookie checked
against DEVICE_KEY (valid / bad_signature / missing); the engine never issues one (/api/me does). Request id:
x-vercel-id, else a random one.
"""
from __future__ import annotations

import functools
import hashlib
import hmac
import json
import os
import re
import secrets
import sys
import time
from datetime import datetime, timedelta, timezone
from typing import Any, NamedTuple
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

from .cloud import QUOTA_MESSAGE, is_quota_error

CHAIN_COLLECTION = "audit_chain"
HEAD_DOC = "system/audit_head"
GENESIS_HASH = "0" * 64
SEQ_WIDTH = 12
# the flood caps' day: Eastern time (Pittsburgh), not the Spark quota's Pacific day (which cloud.QUOTA_MESSAGE names)
CHAIN_TZ = "America/New_York"

ACTOR_DAILY_CAP = 1_000
OWNER_DAILY_CAP = 3_000
GLOBAL_DAILY_CAP = 5_000
DENIED_DAILY_CAP = 200
DAY_ACTORS_MAX = 500
DETAILS_MAX = 8_000
MAX_SAFE_INTEGER = 2**53 - 1

FLOOD_MESSAGE = "You've reached today's activity limit; it resets at midnight Eastern time."
CHAIN_WRITE_FAILED = "The activity log couldn't be written, so nothing was changed."
CHAIN_KEY_MISSING = ("The activity log has no signing key (AUDIT_HMAC_KEYS), so nothing can be changed until it "
                     "is set.")

_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)
# JS's String.prototype.trim and \s (WhiteSpace + LineTerminator), so a header or env value trims the same way here
_JS_SPACE = "\t\n\v\f\r                  　﻿"


@functools.cache
def _tz() -> ZoneInfo:
    return ZoneInfo(CHAIN_TZ)  # loaded on first use; tzdata comes with pandas where the host has no zoneinfo files


class ChainError(Exception):
    """The chain refused or couldn't write: the handler answers `status` with `message` and hands back no file."""

    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


class AuditValueError(TypeError):
    """A value the two implementations would serialize differently (a float, a huge int, a non-text key): a bug in
    the caller, so the append fails (500) instead of writing a hash node could never reproduce."""


# ---------- keys ----------
class ChainKeys(NamedTuple):
    signing_id: str
    signing_key: bytes
    all: dict[str, bytes]


_KEY_PART = re.compile(rf"^[{_JS_SPACE}]*([A-Za-z0-9_-]{{1,32}})[{_JS_SPACE}]*:[{_JS_SPACE}]*([0-9a-fA-F]{{32,128}})[{_JS_SPACE}]*$")


def parse_chain_keys(raw: str | None) -> ChainKeys | None:
    """'k1:<hex>,k2:<hex>': every well-formed pair verifies, the last one signs; None when there is none. Matches
    parseChainKeys in audit-chain.ts (an odd hex digit at the end is dropped, as Buffer.from(hex) does)."""
    found: dict[str, bytes] = {}
    last: tuple[str, bytes] | None = None
    for part in (raw or "").split(","):
        m = _KEY_PART.match(part)
        if not m:
            continue
        digits = m.group(2)
        key = bytes.fromhex(digits[: len(digits) // 2 * 2])
        found[m.group(1)] = key
        last = (m.group(1), key)
    return ChainKeys(last[0], last[1], found) if last else None


def chain_keys(env=None) -> ChainKeys | None:
    return parse_chain_keys((os.environ if env is None else env).get("AUDIT_HMAC_KEYS"))


# ---------- canonical JSON and the hash ----------
def well_formed(value: Any) -> Any:
    """Every string well-formed, at every depth, as JS's toWellFormed: a surrogate pair is one character, a lone
    surrogate becomes U+FFFD (what Firestore's UTF-8 can store)."""
    if isinstance(value, str):
        return value.encode("utf-16-le", "surrogatepass").decode("utf-16-le", "replace")
    if isinstance(value, (list, tuple)):
        return [well_formed(x) for x in value]
    if isinstance(value, dict):
        return {well_formed(k): well_formed(x) for k, x in value.items()}
    return value


def _utf16(key: str) -> bytes:
    return key.encode("utf-16-be", "surrogatepass")  # big-endian code units compare as JS compares strings


def canonical_json(value: Any, path: str = "value") -> str:
    """Sorted keys (UTF-16 code-unit order), no whitespace, json.dumps text, whole numbers only. Raises
    AuditValueError on a float, an integer past 2^53 - 1, a non-text key or a type JSON has no word for."""
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    if isinstance(value, int):
        if not -MAX_SAFE_INTEGER <= value <= MAX_SAFE_INTEGER:
            raise AuditValueError(f"Chain entries take whole numbers only ({path} is {value}); stringify it first.")
        return str(value)
    if isinstance(value, float):
        raise AuditValueError(f"Chain entries take whole numbers only ({path} is {value!r}); round or stringify it first.")
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, (list, tuple)):
        return "[" + ",".join(canonical_json(x, f"{path}[{i}]") for i, x in enumerate(value)) + "]"
    if isinstance(value, dict):
        for k in value:
            if not isinstance(k, str):
                raise AuditValueError(f"Chain entries take text keys only ({path} has {k!r}).")
        items = sorted(value.items(), key=lambda kv: _utf16(kv[0]))
        return "{" + ",".join(f"{json.dumps(k, ensure_ascii=False)}:{canonical_json(x, f'{path}.{k}')}"
                              for k, x in items) + "}"
    raise AuditValueError(f"Chain entries take JSON values only ({path} is a {type(value).__name__}).")


def entry_hash(entry: dict, key: bytes) -> str:
    """HMAC-SHA256 over prevHash + "\\n" + the canonical JSON of the entry without its hash."""
    rest = {k: v for k, v in entry.items() if k != "hash"}
    text = f"{entry['prevHash']}\n{canonical_json(rest, 'entry')}"
    return hmac.new(key, text.encode("utf-8"), hashlib.sha256).hexdigest()


def seq_id(seq: int) -> str:
    return str(seq).zfill(SEQ_WIDTH)


# ---------- PR 4b-1: the room check's verdict (the twin of room-decisions-store.ts verdictSig) ----------
ROOM_VERDICT_PREFIX = "room_check\n"
# EGM review (2026-11-11): a room check is signed with a key of its own, derived from the activity log's key, never with
# that key itself (a signature over a verdict must never double as an activity-log hash)
ROOM_CHECK_KEY_LABEL = b"room_check:v1"


def room_check_key(audit_key: bytes) -> bytes:
    """HMAC-SHA256(audit key, "room_check:v1"): the key a room check is signed with (TS twin: roomCheckKey)."""
    return hmac.new(audit_key, ROOM_CHECK_KEY_LABEL, hashlib.sha256).digest()


def sign_room_verdict(verdict: dict, env=None) -> dict:
    """The room check's verdict (webapi.op_room_check) signed with the room-check key derived from the signing key
    (room_check_key): HMAC-SHA256 over "room_check" and a newline, then its canonical JSON (`kid` and `sig` left out),
    hex. The app's decision write checks it before it saves a room decision from it, so the fit check stays in the
    engine with no TypeScript copy. With no key the verdict goes out unsigned (`sig` null) and the app refuses to save
    from it."""
    body = {k: v for k, v in verdict.items() if k not in ("kid", "sig")}
    keys = chain_keys(env)
    if keys is None:
        return {**body, "kid": None, "sig": None}
    text = ROOM_VERDICT_PREFIX + canonical_json(body, "verdict")
    sig = hmac.new(room_check_key(keys.signing_key), text.encode("utf-8"), hashlib.sha256).hexdigest()
    return {**body, "kid": keys.signing_id, "sig": sig}


# ---------- the integrity check's checkpoint (the twin of audit-chain.ts checkpointSig; round 6.1 fix 2) ----------
CHECKPOINT_FIELDS = ("seq", "hash", "at", "by", "lastFullAt", "full")


def checkpoint_body(cp: dict) -> str:
    """The signed text: the canonical JSON of {seq, hash, at, by, lastFullAt, full} (keyId and sig left out; a
    missing lastFullAt or full is null, as node stores them)."""
    return canonical_json({k: cp.get(k) for k in CHECKPOINT_FIELDS}, "checkpoint")


def checkpoint_sig(cp: dict, key: bytes) -> str:
    """HMAC-SHA256(key, checkpoint_body), hex: what system/audit_verify's `sig` must equal under key `keyId`."""
    return hmac.new(key, checkpoint_body(cp).encode("utf-8"), hashlib.sha256).hexdigest()


def _instant(ms: int) -> datetime:
    return _EPOCH + timedelta(milliseconds=ms)


def chain_day(ms: int) -> str:
    """The chain's calendar day of an instant, "YYYY-MM-DD", in Eastern time (DST included): the flood caps."""
    return _instant(ms).astimezone(_tz()).strftime("%Y-%m-%d")


def iso(ms: int) -> str:
    """The instant as JS's toISOString writes it: UTC, milliseconds, Z."""
    return _instant(ms).strftime("%Y-%m-%dT%H:%M:%S.") + f"{ms % 1000:03d}Z"


def now_ms() -> int:
    return time.time_ns() // 1_000_000


def _plain(value: Any, path: str) -> Any:
    """What will be stored and hashed: plain JSON, whole numbers only, well-formed text."""
    return well_formed(json.loads(canonical_json({} if value is None else value, path)))


def _bounded_details(details: Any) -> dict:
    d = _plain(details, "details")
    text = canonical_json(d)
    length = len(text.encode("utf-16-le", "surrogatepass")) // 2  # JS's text.length: UTF-16 code units
    return d if length <= DETAILS_MAX else {"truncated": True, "bytes": length}


# ---------- the head ----------
def _int(v: Any, default: int = 0) -> int:
    return v if isinstance(v, int) and not isinstance(v, bool) else default


def head_of(data: dict | None) -> dict:
    data = data if isinstance(data, dict) else {}
    actors = data.get("dayActors")
    return {
        "seq": _int(data.get("seq")),
        "hash": data["hash"] if isinstance(data.get("hash"), str) else GENESIS_HASH,
        "keyId": data["keyId"] if isinstance(data.get("keyId"), str) else "",
        "day": data["day"] if isinstance(data.get("day"), str) else "",
        "dayCount": _int(data.get("dayCount")),
        "dayActors": {k: dict(v) for k, v in actors.items() if isinstance(v, dict)} if isinstance(actors, dict) else {},
        "deniedToday": _int(data.get("deniedToday")),
    }


def _exempt_from_global_cap(actor: dict, event: dict) -> bool:
    """The owner's sign-in, the integrity check and the owner's own Settings changes (audit-chain.ts's rule). The Next
    side also lets co-owners and (round 10) the platform operator write settings.* and audit.verified at the app-wide
    cap; the engine writes only data.export, so neither needs a rule here."""
    t = event["type"]
    return actor.get("owner") is True and (t == "auth.sign_in" or t == "audit.verified" or t.startswith("settings."))


def _note_actor(head: dict, actor_key: str, entries: int, auth_time: int | None, denied: bool) -> None:
    if not actor_key:
        return
    mine = head["dayActors"].get(actor_key)
    if mine is None:
        if len(head["dayActors"]) >= DAY_ACTORS_MAX:
            return  # past 500 people a day only the day's total counts, and nobody is refused for it
        mine = head["dayActors"][actor_key] = {"n": 0, "lastAuthTime": None}
    mine["n"] = _int(mine.get("n")) + entries
    if auth_time is not None:
        mine["lastAuthTime"] = auth_time
    if denied:
        mine["denied"] = True


EMPTY_DEVICE = {"id": None, "idStatus": "missing", "ua": "", "browser": "unknown", "browserVersion": "", "os": "unknown",
                "deviceType": "other"}


def _given(ctx: dict, key: str, default: Any) -> Any:
    """ctx[key] unless it is missing or None (JS's `ctx?.key ?? default`)."""
    value = ctx.get(key)
    return default if value is None else value


def _apply(head: dict, actor: dict, events: list[dict], ctx: dict | None, now: int, keys: ChainKeys) -> tuple[list[dict], bool]:
    """The entries `events` add to `head` (mutated in place) and whether the head changed. Raises ChainError on a
    cap. The same decisions, in the same order, as appendAudit in audit-chain.ts."""
    changed = False
    day = chain_day(now)
    if head["day"] != day:
        head.update(day=day, dayCount=0, dayActors={}, deniedToday=0)
        changed = True
    ctx = ctx or {}
    actor_key = (actor.get("uid") or actor.get("email") or "") if actor.get("kind") == "user" else ""
    out: list[dict] = []
    for e in events:
        t = e["type"]
        auth_time = e.get("authTime") if isinstance(e.get("authTime"), int) and not isinstance(e.get("authTime"), bool) else None
        if t == "auth.sign_in" and actor_key and auth_time is not None:
            if head["dayActors"].get(actor_key, {}).get("lastAuthTime") == auth_time:
                continue  # the same session, logged once
        denied = t == "auth.sign_in_denied"
        if denied:
            if actor_key and head["dayActors"].get(actor_key, {}).get("denied"):
                continue  # one denied sign-in per account per day: a repeat writes nothing
            changed = True
            head["deniedToday"] += 1
            if e.get("countOnly") or head["deniedToday"] > DENIED_DAILY_CAP or head["dayCount"] >= GLOBAL_DAILY_CAP:
                _note_actor(head, actor_key, 0, None, True)
                continue
        exempt = _exempt_from_global_cap(actor, e)
        if head["dayCount"] >= GLOBAL_DAILY_CAP and not exempt:
            raise ChainError(429, FLOOD_MESSAGE)
        if actor_key:
            cap = OWNER_DAILY_CAP if actor.get("owner") else ACTOR_DAILY_CAP
            mine = head["dayActors"].get(actor_key)
            if mine is not None and _int(mine.get("n")) >= cap and not exempt:
                raise ChainError(429, FLOOD_MESSAGE)
        # a new signing key: the first entry it signs is preceded by one audit.key_rotated entry (as in node)
        if head["seq"] > 0 and head["keyId"] and head["keyId"] != keys.signing_id:
            out.append(_write(head, {"type": "audit.key_rotated",
                                     "details": {"from": head["keyId"], "to": keys.signing_id}},
                              SYSTEM_ACTOR, ctx, now, keys))
        out.append(_write(head, e, actor, ctx, now, keys))
        changed = True
        _note_actor(head, actor_key, 1, auth_time if t == "auth.sign_in" else None, denied)
    return out, changed


SYSTEM_ACTOR = {"email": "", "uid": "", "role": None, "kind": "system"}


def _write(head: dict, e: dict, actor: dict, ctx: dict, now: int, keys: ChainKeys) -> dict:
    """One entry hashed onto `head`, which moves on (mutated in place)."""
    seq = head["seq"] + 1
    who = {"email": actor.get("email", ""), "uid": actor.get("uid", ""), "role": actor.get("role"),
           "kind": actor.get("kind", "user")}
    if actor.get("owner"):
        who["owner"] = True
    if actor.get("operator"):
        who["operator"] = True  # round 10 (F2): as audit-chain.ts writes it
    entry = well_formed({
        "v": 1,
        "seq": seq,
        "at": iso(now),
        "type": e["type"],
        "actor": who,
        "ip": ctx.get("ip"),
        "ipSource": _given(ctx, "ipSource", "missing"),
        "device": _given(ctx, "device", EMPTY_DEVICE),
        "requestId": _given(ctx, "requestId", None) or f"s-{secrets.token_hex(6)}",
        "route": _given(ctx, "route", ""),
        "method": _given(ctx, "method", ""),
        "target": _plain(e.get("target"), "target"),
        "details": _bounded_details(e.get("details")),
        "prevHash": head["hash"],
        "keyId": keys.signing_id,
    })
    entry["hash"] = entry_hash(entry, keys.signing_key)
    head.update(seq=seq, hash=entry["hash"], keyId=keys.signing_id, dayCount=head["dayCount"] + 1)
    return entry


# ---------- the append ----------
_UNSET = object()


def _transactional(fn):
    """firebase_admin.firestore.transactional (google.cloud.firestore's): runs fn(transaction), commits, and retries
    an aborted attempt (5 by default). A seam: pytest swaps in a fake."""
    from firebase_admin import firestore

    return firestore.transactional(fn)


#: Round 8 code review: the engine's own appends (four exports at once after a build) lost to contention with no outer
#: retry, while the Node side has installContentionRetry. Same rule here: up to 3 more rounds, each a fresh transaction.
CONTENTION_RETRY_ROUNDS = 3
#: The whole retry gives up after this long, and a retry round asks the transactional helper for this many attempts of
#: its own (the first call keeps its five), as on the Node side: a lost append never holds the head for a minute.
CONTENTION_DEADLINE_S = 12.0
CONTENTION_ROUND_ATTEMPTS = 2


def is_contention_error(exc: BaseException) -> bool:
    """Firestore's ABORTED (a transaction that lost to other writers), from the head read or the commit; or the
    transactional helper giving up after its own attempts. Never a ChainError, a quota error or anything else."""
    if isinstance(exc, (ChainError, AuditValueError)) or is_quota_error(exc):
        return False
    try:
        from google.api_core import exceptions as gexc

        if isinstance(exc, gexc.Aborted):
            return True
    except Exception:  # noqa: BLE001 (no google libs: fall back to the text)
        pass
    text = f"{type(exc).__name__} {exc}"
    return "ABORTED" in text or "contention" in text.lower() or "Failed to commit transaction" in text


def contention_backoff_ms(round_: int) -> int:
    """Round i (from 0) waits 80·2^i + random(0..120) ms, as the Node side does."""
    return 80 * 2 ** round_ + secrets.randbelow(121)


def _default_db():
    from . import cloud

    return cloud._firestore()


def append_entry(db, actor: dict, event: dict | list[dict], request_ctx: dict | None, now: int | None = None,
                 keys: Any = _UNSET) -> list[dict]:
    """Append the event(s) to the chain in ONE Firestore transaction over system/audit_head: 1 read, then one
    create per entry and one write of the head (none when nothing changed, e.g. a session already logged). Returns
    the entries written. Fail closed: ChainError(503, CHAIN_KEY_MISSING) without a key, ChainError(429,
    FLOOD_MESSAGE) past a cap, ChainError(503, QUOTA_MESSAGE) on the daily quota and ChainError(503,
    CHAIN_WRITE_FAILED) on anything else Firestore throws (contention past the retries, an outage); then nothing was
    written. AuditValueError (a float in the details) is a caller's bug and passes through (500)."""
    events = event if isinstance(event, list) else [event]
    signing = chain_keys() if keys is _UNSET else keys
    if signing is None:
        raise ChainError(503, CHAIN_KEY_MISSING)  # before any Firestore call: no key, no read, no write
    when = now_ms() if now is None else now
    try:
        store = _default_db() if db is None else db
        head_ref = store.document(HEAD_DOC)

        def run(transaction):
            from google.api_core import retry as gretry

            snap = head_ref.get(transaction=transaction, retry=gretry.Retry(timeout=8), timeout=5)
            head = head_of(snap.to_dict() if snap.exists else None)
            written, changed = _apply(head, actor, events, request_ctx, when, signing)
            for entry in written:
                transaction.create(store.collection(CHAIN_COLLECTION).document(seq_id(entry["seq"])), entry)
            if changed:
                transaction.set(head_ref, head)
            return written

        started = time.monotonic()
        for round_ in range(CONTENTION_RETRY_ROUNDS + 1):
            try:
                tx = store.transaction(max_attempts=CONTENTION_ROUND_ATTEMPTS) if round_ else store.transaction()
                return _transactional(run)(tx)
            except (ChainError, AuditValueError):
                raise
            except Exception as exc:  # noqa: BLE001 (only contention is tried again; the rest falls through below)
                spent = time.monotonic() - started
                if round_ >= CONTENTION_RETRY_ROUNDS or not is_contention_error(exc) or spent >= CONTENTION_DEADLINE_S:
                    raise
                time.sleep(contention_backoff_ms(round_) / 1000)
        raise AssertionError("unreachable")  # the loop returns or raises
    except (ChainError, AuditValueError):
        raise
    except Exception as exc:  # noqa: BLE001 (fail closed on anything Firestore or the client throws)
        print(f"audit_chain: append failed ({type(exc).__name__})", file=sys.stderr)  # type only, never the message
        if is_quota_error(exc):
            raise ChainError(503, QUOTA_MESSAGE) from exc
        raise ChainError(503, CHAIN_WRITE_FAILED) from exc


def actor_of(caller: dict) -> dict:
    """The chain's actor for the engine's caller (cloud.verify_request's answer). Round 10 (F2): the platform operator
    is named role "operator" with `operator: True`, never as a super admin (audit-actor.ts actorOf); the owner wins."""
    actor = {"email": caller.get("email", ""), "uid": caller.get("uid", ""), "role": caller.get("role"), "kind": "user"}
    if caller.get("owner") is True:
        actor["owner"] = True
    elif caller.get("operator") is True:
        actor["role"] = "operator"
        actor["operator"] = True
    return actor


# ---------- request context (the twin of request-context.ts) ----------
UA_MAX = 300
DEVICE_COOKIE = "hz_dev"

# re.ASCII everywhere below: JS's \d, \w and \b are ASCII-only, Python's are not (a latin-1 header can hold "é")
_IPV4 = re.compile(r"^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$", re.ASCII)
_HEX_GROUP = re.compile(r"^[0-9a-f]{1,4}$", re.IGNORECASE | re.ASCII)
_BRACKET = re.compile(r"^\[([0-9a-f:.]+)\](?::\d+)?$", re.IGNORECASE | re.ASCII)
_V4_PORT = re.compile(r"^\d+\.\d+\.\d+\.\d+:\d+$", re.ASCII)


def _valid_ipv6(s: str) -> bool:
    if len(s) > 39 or not re.fullmatch(r"[0-9a-fA-F:]+", s, re.ASCII) or ":::" in s:
        return False
    halves = s.split("::")
    if len(halves) > 2:
        return False
    groups = [g for half in halves if half != "" for g in half.split(":")]
    if not all(_HEX_GROUP.match(g) for g in groups):
        return False
    return len(groups) <= 7 if len(halves) == 2 else len(groups) == 8


def valid_ip(raw: Any) -> str | None:
    """A syntactically valid IPv4 or IPv6 address ("[::1]:443" and "1.2.3.4:5" unwrapped), else None."""
    if not isinstance(raw, str):
        return None
    s = raw.strip(_JS_SPACE)
    if not s or len(s) > 64:
        return None
    m = _BRACKET.match(s)
    if m:
        s = m.group(1)
    elif _V4_PORT.match(s):
        s = s[: s.rindex(":")]
    if _IPV4.match(s):
        return s
    if ":" in s and _valid_ipv6(s):
        return s.lower()
    return None


def _first_ip(header: str | None) -> str | None:
    for part in (header or "").split(","):
        ip = valid_ip(part)
        if ip:
            return ip
    return None


_warned_missing_ip = False


def client_ip(headers: dict, mode: str) -> tuple[str | None, str]:
    """(ip, ipSource) as the server sees the caller; "local" (client headers ignored) unless on Vercel."""
    global _warned_missing_ip
    if mode == "local":
        return "local", "local"
    for name in ("x-vercel-forwarded-for", "x-real-ip", "x-forwarded-for"):
        ip = _first_ip(headers.get(name))
        if ip:
            return ip, name
    if not _warned_missing_ip:
        _warned_missing_ip = True
        print("audit_chain: no client IP header on this request (Vercel normally sets x-vercel-forwarded-for)",
              file=sys.stderr)
    return None, "missing"


def _major(v: str | None) -> str:
    return v.split(".")[0] if v else ""


def parse_user_agent(raw: str | None) -> dict:
    """Browser family and major version, OS and device type: parseUserAgent in request-context.ts, line for line.
    Recorded as claimed, never used for a decision."""
    ua = (raw or "")[:UA_MAX]
    if not ua:
        return {"browser": "unknown", "browserVersion": "", "os": "unknown", "deviceType": "other"}

    def has(pattern: str, flags: int = 0) -> bool:
        return re.search(pattern, ua, flags | re.ASCII) is not None

    def ver(pattern: str) -> str:
        m = re.search(pattern, ua, re.ASCII)
        return _major(m.group(1) if m else None)

    browser, version = "other", ""
    if has(r"(bot|crawler|spider|curl|wget|python-requests|httpclient|headless)\b", re.IGNORECASE) and not has(r"\bHeadlessChrome\b"):
        browser = "bot"
    elif has(r"\bEdg(?:e|A|iOS)?/"):
        browser, version = "Edge", ver(r"\bEdg(?:e|A|iOS)?/(\d+[\d.]*)")
    elif has(r"\bOPR/") or has(r"\bOpera\b"):
        browser, version = "Opera", ver(r"\b(?:OPR|Opera)/(\d+[\d.]*)")
    elif has(r"\bSamsungBrowser/"):
        browser, version = "Samsung Internet", ver(r"\bSamsungBrowser/(\d+[\d.]*)")
    elif has(r"\bFirefox/") or has(r"\bFxiOS/"):
        browser, version = "Firefox", ver(r"\b(?:Firefox|FxiOS)/(\d+[\d.]*)")
    elif has(r"\bCriOS/"):
        browser, version = "Chrome", ver(r"\bCriOS/(\d+[\d.]*)")
    elif has(r"\bHeadlessChrome/"):
        browser, version = "Chrome (headless)", ver(r"\bHeadlessChrome/(\d+[\d.]*)")
    elif has(r"\bChrome/") or has(r"\bChromium/"):
        browser, version = "Chrome", ver(r"\b(?:Chrome|Chromium)/(\d+[\d.]*)")
    elif has(r"\bSafari/") and has(r"\bVersion/"):
        browser, version = "Safari", ver(r"\bVersion/(\d+[\d.]*)")
    os_name = "other"
    if has(r"\bWindows NT\b"):
        os_name = "Windows"
    elif has(r"\biPhone\b|\biPad\b|\biPod\b"):
        os_name = "iOS"
    elif has(r"\bMac OS X\b|\bMacintosh\b"):
        os_name = "macOS"
    elif has(r"\bAndroid\b"):
        os_name = "Android"
    elif has(r"\bCrOS\b"):
        os_name = "ChromeOS"
    elif has(r"\bLinux\b|\bX11\b"):
        os_name = "Linux"
    device = "desktop"
    if browser == "bot":
        device = "bot"
    elif has(r"\biPad\b") or (has(r"\bAndroid\b") and not has(r"\bMobile\b")):
        device = "tablet"
    elif has(r"\bMobile\b|\biPhone\b|\bAndroid\b"):
        device = "mobile"
    elif os_name == "other":
        device = "other"
    return {"browser": browser, "browserVersion": version, "os": os_name, "deviceType": device}


_HEX32 = re.compile(r"^[0-9a-f]{32}\Z")  # \Z: "$" would also match before a final newline, JS's doesn't


def check_device_cookie(cookie_header: str | None, key: str | None) -> dict:
    """{id, idStatus} of the hz_dev cookie: "valid" when its HMAC(DEVICE_KEY, random) matches, "bad_signature"
    otherwise (a well-formed random half is still recorded), "missing" without one. checkDeviceCookie's twin."""
    m = re.search(rf"(?:^|;[{_JS_SPACE}]*){DEVICE_COOKIE}=([^;]*)", cookie_header or "")
    raw = m.group(1).strip(_JS_SPACE) if m else ""
    if not raw:
        return {"id": None, "idStatus": "missing"}
    parts = raw.split(".")
    if len(parts) != 2 or not _HEX32.match(parts[0]) or not _HEX32.match(parts[1]) or not key:
        return {"id": parts[0] if _HEX32.match(parts[0] or "") else None, "idStatus": "bad_signature"}
    want = hmac.new(key.encode("utf-8"), parts[0].encode("utf-8"), hashlib.sha256).hexdigest()[:32]
    status = "valid" if hmac.compare_digest(want, parts[1]) else "bad_signature"
    return {"id": parts[0], "idStatus": status}


def _lower_headers(headers: Any) -> dict[str, str]:
    """Header name -> value, case-insensitive; repeated headers joined with ", " (as the Fetch Headers do)."""
    out: dict[str, str] = {}
    try:
        items = list(headers.items())
    except AttributeError:
        return out
    for name, value in items:
        k = str(name).lower()
        out[k] = f"{out[k]}, {value}" if k in out else str(value)
    return out


def request_context(headers: Any, path: str, method: str, env=None) -> dict:
    """The chain context of one engine request, built from the same headers as requestContextOf (request-context.ts).
    The device cookie is checked, never issued."""
    env = os.environ if env is None else env
    h = _lower_headers(headers)
    ip, source = client_ip(h, "vercel" if env.get("VERCEL") else "local")
    ua = h.get("user-agent", "")[:UA_MAX]
    key = (env.get("DEVICE_KEY") or "").strip() or None
    cookie = check_device_cookie(h.get("cookie"), key)
    vercel_id = h.get("x-vercel-id")
    return {
        "ip": ip,
        "ipSource": source,
        "device": {"id": cookie["id"], "idStatus": cookie["idStatus"], "ua": ua, **parse_user_agent(ua)},
        "requestId": vercel_id if vercel_id and len(vercel_id) <= 120 else secrets.token_hex(8),
        "route": urlsplit(path or "").path,
        "method": method,
    }
