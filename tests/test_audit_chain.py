"""The engine's half of the chain (scheduler/audit_chain.py, round 6 §3.3, §3.9, §9.36): the cross-language vectors
node made (tests/fixtures/audit_vectors.json, audit_checkpoint_vectors.json, request_context_vectors.json), canonical
JSON, the keys, the Eastern day (round 6.1 fix 5), the signed checkpoint's twin (round 6.1 fix 2), and append_entry on
a fake transactional Firestore: 1 read + 2 writes, contiguous seq, the caps, the sign-in and denied dedupe, fail
closed. The fake below is also what tests/test_ops.py runs the engine handler on."""
from __future__ import annotations

import copy
import hashlib
import hmac
import json
from datetime import datetime, timezone
from pathlib import Path

import pytest
from google.api_core import exceptions as gexc

from scheduler import audit_chain as A
from scheduler import cloud

FIXTURES = Path(__file__).resolve().parent / "fixtures"
VECTORS = json.loads((FIXTURES / "audit_vectors.json").read_text(encoding="utf-8"))
CHECKPOINT_VECTORS = json.loads((FIXTURES / "audit_checkpoint_vectors.json").read_text(encoding="utf-8"))
CONTEXT_VECTORS = json.loads((FIXTURES / "request_context_vectors.json").read_text(encoding="utf-8"))
K1 = "11" * 32
K2 = "22" * 32
KEYS1 = A.parse_chain_keys(f"k1:{K1}")
DAY = 86_400_000
ANN = {"email": "ann@example.edu", "uid": "uid-ann", "role": "admin", "kind": "user"}
OWNER = {"email": "owner@example.edu", "uid": "uid-owner", "role": "superadmin", "kind": "user", "owner": True}


def utc_ms(*parts) -> int:
    return round(datetime(*parts, tzinfo=timezone.utc).timestamp() * 1000)


NOW = utc_ms(2026, 10, 22, 15, 4, 5) + 678  # 2026-10-22T15:04:05.678Z, 8:04 AM PDT (the node tests' NOW)


# ---------- a fake transactional Firestore (google.cloud.firestore's shapes, in memory) ----------
class FakeSnap:
    def __init__(self, data):
        self._data = copy.deepcopy(data)
        self.exists = data is not None

    def to_dict(self):
        return copy.deepcopy(self._data) if self.exists else None


class FakeDocRef:
    def __init__(self, db: "FakeDb", path: str):
        self.db, self.path = db, path
        self.id = path.rsplit("/", 1)[-1]

    def get(self, transaction=None, **_kwargs):
        if self.db.fail_read is not None:
            raise self.db.fail_read
        self.db.reads += 1
        if transaction is not None:
            if transaction.ops:
                raise AssertionError("Firestore wants every read before any write")
            transaction.seen[self.path] = self.db.versions.get(self.path, 0)
        return FakeSnap(self.db.docs.get(self.path))


class FakeCollection:
    def __init__(self, db: "FakeDb", name: str):
        self.db, self.name = db, name

    def document(self, doc_id: str) -> FakeDocRef:
        return FakeDocRef(self.db, f"{self.name}/{doc_id}")


class _Conflict(Exception):
    pass


class FakeTransaction:
    def __init__(self, db: "FakeDb"):
        self.db, self.ops, self.seen = db, [], {}

    def create(self, ref: FakeDocRef, data: dict):
        self.ops.append(("create", ref.path, copy.deepcopy(data)))

    def set(self, ref: FakeDocRef, data: dict):
        self.ops.append(("set", ref.path, copy.deepcopy(data)))

    def commit(self):
        """All or nothing, like Firestore: a document read by this attempt that changed since is a conflict (the
        attempt re-runs); a create over an existing doc is ALREADY_EXISTS; a write `fail_write` names throws."""
        db = self.db
        if any(db.versions.get(p, 0) != v for p, v in self.seen.items()):
            raise _Conflict()
        for op, path, _ in self.ops:
            if op == "create" and path in db.docs:
                raise gexc.AlreadyExists(f"Document already exists: {path}")
            if db.fail_write is not None and db.fail_write[0](path):
                raise db.fail_write[1]
        for _op, path, data in self.ops:
            db.docs[path] = data
            db.versions[path] = db.versions.get(path, 0) + 1
        db.writes += len(self.ops)
        db.commits += 1


class FakeDb:
    def __init__(self):
        self.docs: dict[str, dict] = {}
        self.versions: dict[str, int] = {}
        self.reads = self.writes = self.commits = 0
        self.fail_read: Exception | None = None
        self.fail_write: tuple | None = None
        self.between = None  # a callable run after an attempt's reads, before its commit (another writer)

    def document(self, path: str) -> FakeDocRef:
        return FakeDocRef(self, path)

    def collection(self, name: str) -> FakeCollection:
        return FakeCollection(self, name)

    def transaction(self, max_attempts: int = 5) -> FakeTransaction:
        self.max_attempts_asked = getattr(self, "max_attempts_asked", []) + [max_attempts]
        return FakeTransaction(self)

    def seed(self, path: str, data: dict):
        self.docs[path] = copy.deepcopy(data)
        self.versions[path] = self.versions.get(path, 0) + 1

    def entries(self) -> list[dict]:
        return [self.docs[p] for p in sorted(self.docs) if p.startswith(f"{A.CHAIN_COLLECTION}/")]

    def head(self) -> dict | None:
        return self.docs.get(A.HEAD_DOC)


def fake_transactional(fn):
    """firestore.transactional's contract: run fn(transaction), commit, re-run on a conflict (5 attempts, then
    ABORTED); any exception from fn or the commit propagates and nothing is written."""

    def run(transaction, *args, **kwargs):
        tx = transaction
        for _attempt in range(5):
            result = fn(tx, *args, **kwargs)
            if tx.db.between is not None:
                hook, tx.db.between = tx.db.between, None
                hook()
            try:
                tx.commit()
                return result
            except _Conflict:
                tx = FakeTransaction(tx.db)
        raise gexc.Aborted("Too much contention on these documents. Please try again.")

    return run


@pytest.fixture
def db(monkeypatch):
    fake = FakeDb()
    monkeypatch.setattr(A, "_transactional", fake_transactional)
    monkeypatch.setattr(cloud, "_firestore", lambda: fake)
    monkeypatch.setenv("AUDIT_HMAC_KEYS", f"k1:{K1}")
    return fake


def append(db, actor, event, now=NOW, keys=KEYS1, ctx=None):
    return A.append_entry(db, actor, event, ctx, now=now, keys=keys)


def verify(db: FakeDb, keys=KEYS1) -> list[str]:
    """What the owner's integrity check would report, in Python (the node verifier does the same walk)."""
    problems, prev_seq, prev_hash = [], 0, A.GENESIS_HASH
    for e in db.entries():
        if e["seq"] != prev_seq + 1:
            problems.append(f"{e['seq']}:gap")
        if e["prevHash"] != prev_hash:
            problems.append(f"{e['seq']}:link")
        key = keys.all.get(e["keyId"])
        if key is None or A.entry_hash(e, key) != e["hash"]:
            problems.append(f"{e['seq']}:hash")
        prev_seq, prev_hash = e["seq"], e["hash"]
    head = A.head_of(db.head())
    if head["seq"] != prev_seq or head["hash"] != prev_hash:
        problems.append(f"{head['seq']}:head")
    return problems


# ---------- the cross-language vectors ----------
@pytest.mark.parametrize("vector", VECTORS, ids=[v["name"] for v in VECTORS])
def test_the_node_vectors_canonicalize_and_hash_byte_for_byte(vector):
    entry, key = vector["entry"], bytes.fromhex(vector["key_hex"])
    assert "hash" not in entry
    assert A.canonical_json(entry) == vector["canonical"]  # the exact bytes node hashed
    assert A.canonical_json(entry).encode("utf-8") == vector["canonical"].encode("utf-8")
    assert A.entry_hash(entry, key) == vector["hash"]
    text = f"{vector['prev_hash']}\n{vector['canonical']}".encode("utf-8")
    assert hmac.new(key, text, hashlib.sha256).hexdigest() == vector["hash"]
    assert A.well_formed(entry) == entry  # what append_entry would store
    keys = A.parse_chain_keys(f"{vector['key_id']}:{vector['key_hex']}")
    assert keys.signing_id == vector["key_id"] and keys.signing_key == key


def test_the_vectors_cover_what_the_two_languages_could_disagree_on():
    names = {v["name"] for v in VECTORS}
    assert len(VECTORS) >= 8
    assert {"ascii_basic", "unicode_strings", "nested_details", "arrays", "empty_details", "control_chars",
            "long_string", "genesis", "engine_export", "operator_actor_flag"} <= names  # round 10: the operator
    assert next(v for v in VECTORS if v["name"] == "genesis")["prev_hash"] == "0" * 64 == A.GENESIS_HASH
    control = next(v for v in VECTORS if v["name"] == "control_chars")["canonical"]
    assert "\\u0000" in control and "\\u001f" in control and " " in control and "\u007f" in control
    assert "\U0001F600" in next(v for v in VECTORS if v["name"] == "unicode_strings")["canonical"]


def test_append_entry_writes_exactly_the_node_entry_for_the_engine_export_vector(db):
    """Python's append produces node's bytes: the engine_export vector, appended for real on the fake Firestore."""
    vector = next(v for v in VECTORS if v["name"] == "engine_export")
    e = vector["entry"]
    db.seed(A.HEAD_DOC, {"seq": e["seq"] - 1, "hash": e["prevHash"], "keyId": "k1", "day": A.chain_day(NOW),
                         "dayCount": 3, "dayActors": {}, "deniedToday": 0})
    ctx = {k: e[k] for k in ("ip", "ipSource", "device", "requestId", "route", "method")}
    at = round(datetime.fromisoformat(e["at"].replace("Z", "+00:00")).timestamp() * 1000)
    assert A.iso(at) == e["at"]
    written = A.append_entry(db, e["actor"], {"type": e["type"], "target": e["target"], "details": e["details"]}, ctx,
                             now=at, keys=A.parse_chain_keys(f"k1:{vector['key_hex']}"))
    assert len(written) == 1
    stored = db.docs[f"{A.CHAIN_COLLECTION}/{A.seq_id(e['seq'])}"]
    assert stored == {**e, "hash": vector["hash"]}
    assert db.head()["hash"] == vector["hash"] and db.head()["seq"] == e["seq"]


@pytest.mark.parametrize("vector", CHECKPOINT_VECTORS, ids=[v["name"] for v in CHECKPOINT_VECTORS])
def test_the_checkpoint_vectors_sign_byte_for_byte(vector):
    """Round 6.1 fix 2: the integrity check's checkpoint (system/audit_verify) is signed with the same key material
    as the entries; the twin here signs node's exact bytes, so the two can't drift. Python never writes or verifies
    a checkpoint; the twin exists for that one reason."""
    cp, key = vector["checkpoint"], bytes.fromhex(vector["key_hex"])
    assert sorted(cp) == ["at", "by", "full", "hash", "lastFullAt", "seq"]
    assert A.checkpoint_body(cp) == vector["body"]
    assert A.checkpoint_sig(cp, key) == vector["sig"]
    assert hmac.new(key, vector["body"].encode("utf-8"), hashlib.sha256).hexdigest() == vector["sig"]
    # keyId and sig are never part of the signed text; every other field is
    assert A.checkpoint_sig({**cp, "keyId": "k9", "sig": "x" * 64}, key) == vector["sig"]
    for patch in ({"seq": cp["seq"] + 1}, {"hash": "f" * 64}, {"at": "2026-01-01T00:00:00.000Z"},
                  {"by": "x@example.edu"},
                  {"lastFullAt": "2026-01-01T00:00:00.000Z" if cp["lastFullAt"] is None else None},
                  {"full": None if cp["full"] else {"seq": 1, "hash": "a" * 64, "startedAt": cp["at"]}}):
        assert A.checkpoint_sig({**cp, **patch}, key) != vector["sig"], patch
    # a doc without lastFullAt / full signs them as null, which is what node stores for them
    assert A.checkpoint_sig({k: v for k, v in cp.items() if v is not None}, key) == vector["sig"]
    assert A.checkpoint_sig(cp, bytes.fromhex(K2 if vector["key_hex"] == K1 else K1)) != vector["sig"]


# ---------- canonical JSON ----------
def test_canonical_json_sorts_keys_by_utf16_code_units_and_escapes_like_json_stringify():
    # the same literals the node test asserts
    assert A.canonical_json({"b": 1, "a": {"d": [3, {"z": 1, "y": 2}], "c": "é中😀"}}) == '{"a":{"c":"é中😀","d":[3,{"y":2,"z":1}]},"b":1}'
    assert A.canonical_json([None, 1, "x", [], {}]) == '[null,1,"x",[],{}]'
    assert A.canonical_json("\u0000\u0007\b\t\n\u000b\f\r\u001b\u001f") == '"\\u0000\\u0007\\b\\t\\n\\u000b\\f\\r\\u001b\\u001f"'
    assert A.canonical_json('"\\/\u007f  ') == '"\\"\\\\/\u007f  "'
    # 😀 (UTF-16 D83D DE00) sorts before ～ (FF5E) by code units, after it by code points: sorted() alone would differ
    assert A.canonical_json({"～": 1, "😀": 2, "B": 3, "a": 4, "10": 5, "9": 6}) == '{"10":5,"9":6,"B":3,"a":4,"😀":2,"～":1}'
    assert sorted(["～", "😀"]) == ["～", "😀"]  # what code-point order would have given
    assert A.canonical_json({"n": 0, "m": -1, "big": 9007199254740991, "t": True, "f": False, "z": None}) == \
        '{"big":9007199254740991,"f":false,"m":-1,"n":0,"t":true,"z":null}'
    assert A.canonical_json(("a", 1)) == '["a",1]'  # a tuple is a list


@pytest.mark.parametrize("bad, where", [
    ({"x": 1.0}, "details.x is 1.0"),  # JS writes "1", Python "1.0": refused, never written
    ({"x": 1.5}, "details.x is 1.5"),
    ({"a": {"b": [0.25]}}, "details.a.b[0] is 0.25"),
    ({"n": float("nan")}, "details.n is nan"),
    ({"n": float("inf")}, "details.n is inf"),
    ({"n": 2 ** 53}, "details.n is 9007199254740992"),
    ({"n": -(2 ** 53)}, "details.n is -9007199254740992"),
    ({1: "int key"}, "text keys only"),
    ({"when": datetime(2026, 1, 1)}, "JSON values only"),
    ({"raw": b"bytes"}, "JSON values only"),
])
def test_whole_numbers_and_json_values_only(db, bad, where):
    with pytest.raises(A.AuditValueError, match=where.replace("[", r"\[").replace("]", r"\]")):
        append(db, ANN, {"type": "data.export", "details": bad})
    assert db.writes == 0 and db.head() is None


def test_well_formed_text_is_stored_and_hashed_as_firestore_keeps_it(db):
    assert A.well_formed("\udc00x\ud800") == "�x�"
    assert A.well_formed("ok\ud83d") == "ok�"  # half an emoji
    assert A.well_formed("😀") == "😀"  # a pair of surrogates is the character JS sees
    assert A.well_formed({"k\ud800": ["\udc00", 1, None]}) == {"k�": ["�", 1, None]}
    entry = append(db, ANN, {"type": "data.export", "details": {"note": "cut \ud83d"}})[0]
    assert entry["details"]["note"] == "cut �"
    entry["details"]["note"].encode("utf-8")  # storable
    assert verify(db) == []


def test_oversized_details_become_a_note_and_bytes_count_utf16_units_like_js(db):
    entry = append(db, ANN, {"type": "data.export", "details": {"text": "x" * 9_000}})[0]
    assert entry["details"] == {"truncated": True, "bytes": 9_011}  # node writes the same for the same details
    emoji = append(db, ANN, {"type": "data.export", "details": {"t": "😀" * 4_000}})[0]
    assert emoji["details"] == {"truncated": True, "bytes": 8_008}  # 2 code units per emoji, as JS's .length


# ---------- keys, day, time ----------
def test_keys_parse_like_node_the_last_signs_every_one_verifies():
    both = A.parse_chain_keys(f"k1:{K1},k2:{K2}")
    assert both.signing_id == "k2" and both.signing_key.hex() == K2 and list(both.all) == ["k1", "k2"]
    sloppy = A.parse_chain_keys(f" k1 : {K1} , bad, k3:zz, :{K2}, k2:{K2} ")
    assert sloppy.signing_id == "k2" and list(sloppy.all) == ["k1", "k2"]
    assert A.parse_chain_keys("") is None and A.parse_chain_keys(None) is None
    assert A.parse_chain_keys("k1:abc") is None  # too short to be a key
    assert A.parse_chain_keys(f"{'k' * 33}:{K1}") is None  # an id past 32 chars
    assert A.parse_chain_keys(f"k1:{K1}a").signing_key.hex() == K1  # an odd last digit is dropped, as Buffer.from does
    assert A.chain_keys({"AUDIT_HMAC_KEYS": f"k9:{K1}"}).signing_id == "k9"
    assert A.chain_keys({}) is None


def test_chain_day_is_eastern_and_matches_node_across_both_dst_changes():
    """Round 6.1 fix 5: the caps' day is the program office's (America/New_York); the same instants the node test
    checks. 23:59:59.999 EDT on Oct 21 is 03:59:59.999Z on Oct 22; midnight EDT is 04:00:00.000Z."""
    assert A.chain_day(utc_ms(2026, 10, 22, 3, 59, 59) + 999) == "2026-10-21"
    assert A.chain_day(utc_ms(2026, 10, 22, 4)) == "2026-10-22"
    # DST ends on the first Sunday of November (Nov 1, 2026, 2:00 EDT): midnight Eastern on Nov 2 is 05:00Z (EST)
    assert A.chain_day(utc_ms(2026, 11, 2, 4, 59, 59) + 999) == "2026-11-01"
    assert A.chain_day(utc_ms(2026, 11, 2, 5)) == "2026-11-02"
    assert A.chain_day(utc_ms(2026, 11, 1, 5, 30)) == A.chain_day(utc_ms(2026, 11, 1, 6, 30)) == "2026-11-01"  # 1:30 twice
    # DST starts on the second Sunday of March (Mar 8, 2026, 2:00 EST): midnight Eastern on Mar 9 is 04:00Z (EDT)
    assert A.chain_day(utc_ms(2026, 3, 9, 3, 59, 59) + 999) == "2026-03-08"
    assert A.chain_day(utc_ms(2026, 3, 9, 4)) == "2026-03-09"
    assert A.chain_day(utc_ms(2026, 3, 8, 4, 59, 59) + 999) == "2026-03-07"
    assert A.chain_day(utc_ms(2026, 3, 8, 5)) == "2026-03-08"
    assert A.chain_day(utc_ms(2027, 1, 1, 4, 59, 59) + 999) == "2026-12-31"
    assert A.chain_day(utc_ms(2027, 1, 1, 5)) == "2027-01-01"
    assert A.CHAIN_TZ == "America/New_York"
    assert A.FLOOD_MESSAGE == "You've reached today's activity limit; it resets at midnight Eastern time."
    assert not hasattr(A, "pacific_day")  # the engine counts nothing on the Spark quota's day
    assert "midnight Pacific" in cloud.QUOTA_MESSAGE  # the quota's own day really is Pacific: that message stays
    assert A.iso(NOW) == "2026-10-22T15:04:05.678Z"
    assert A.iso(utc_ms(2027, 1, 1)) == "2027-01-01T00:00:00.000Z"
    assert A.seq_id(42) == "000000000042" and len(A.seq_id(999_999_999_999)) == 12


# ---------- append_entry ----------
def test_append_entry_one_read_two_writes_contiguous_seq_and_the_head(db):
    first = append(db, ANN, {"type": "data.export", "target": {"file": "schedule.xlsx"}, "details": {"op": "export"}})
    assert (db.reads, db.writes, db.commits) == (1, 2, 1)
    e1 = first[0]
    assert sorted(e1) == ["actor", "at", "details", "device", "hash", "ip", "ipSource", "keyId", "method", "prevHash",
                          "requestId", "route", "seq", "target", "type", "v"]
    assert (e1["v"], e1["seq"], e1["at"], e1["prevHash"], e1["keyId"]) == (1, 1, "2026-10-22T15:04:05.678Z", "0" * 64, "k1")
    assert e1["actor"] == ANN and e1["ip"] is None and e1["ipSource"] == "missing" and e1["device"] == A.EMPTY_DEVICE
    assert e1["requestId"].startswith("s-") and len(e1["requestId"]) == 14 and e1["route"] == "" and e1["method"] == ""
    assert e1["hash"] == A.entry_hash(e1, KEYS1.signing_key)
    assert list(db.docs) == [f"{A.CHAIN_COLLECTION}/000000000001", A.HEAD_DOC]
    assert db.head() == {"seq": 1, "hash": e1["hash"], "keyId": "k1", "day": "2026-10-22", "dayCount": 1,
                         "dayActors": {"uid-ann": {"n": 1, "lastAuthTime": None}}, "deniedToday": 0}
    second = append(db, OWNER, {"type": "data.export"})[0]
    assert second["seq"] == 2 and second["prevHash"] == e1["hash"] and second["actor"] == OWNER  # owner: true
    many = append(db, ANN, [{"type": "data.export"}, {"type": "data.export"}, {"type": "data.export"}])
    assert [e["seq"] for e in many] == [3, 4, 5]
    assert (db.reads, db.writes) == (3, 2 + 2 + 4)  # one read per call, one write per entry, one head write per call
    assert [p.rsplit("/", 1)[-1] for p in sorted(db.docs) if p.startswith("audit_chain/")] == \
        ["000000000001", "000000000002", "000000000003", "000000000004", "000000000005"]
    assert verify(db) == []


def test_append_entry_carries_the_request_context(db):
    ctx = {"ip": "203.0.113.7", "ipSource": "x-vercel-forwarded-for", "requestId": "iad1::abc", "route": "/api/engine",
           "method": "POST", "device": {"id": None, "idStatus": "missing", "ua": "curl/8", "browser": "bot",
                                        "browserVersion": "", "os": "other", "deviceType": "bot"}}
    e = append(db, ANN, {"type": "data.export"}, ctx=ctx)[0]
    assert {k: e[k] for k in ctx} == ctx


def test_flood_caps_per_person_the_owner_and_the_whole_day(db):
    for i in range(A.ACTOR_DAILY_CAP):
        append(db, ANN, {"type": "data.export", "details": {"i": i}})
    assert db.head()["dayActors"]["uid-ann"]["n"] == 1_000 and (db.reads, db.writes) == (1_000, 2_000)
    before = copy.deepcopy(db.docs)
    with pytest.raises(A.ChainError) as err:
        append(db, ANN, {"type": "data.export"})
    assert (err.value.status, err.value.message) == (429, A.FLOOD_MESSAGE)
    assert db.docs == before and db.writes == 2_000
    append(db, {**ANN, "uid": "uid-bob", "email": "bob@example.edu"}, {"type": "data.export"})  # someone else goes on
    # the owner: 3,000, and their sign-in, the integrity check and Settings stay possible at the cap
    db.seed(A.HEAD_DOC, {**db.head(), "dayActors": {"uid-owner": {"n": 2_999, "lastAuthTime": None}}})
    append(db, OWNER, {"type": "data.export"})
    with pytest.raises(A.ChainError):
        append(db, OWNER, {"type": "data.export"})
    assert len(append(db, OWNER, {"type": "auth.sign_in", "authTime": 7})) == 1
    assert len(append(db, OWNER, {"type": "settings.email"})) == 1
    # the whole day: 5,000, then everything but the exempt ones is refused
    db.seed(A.HEAD_DOC, {**db.head(), "dayCount": A.GLOBAL_DAILY_CAP})
    for actor in (ANN, OWNER, {**ANN, "uid": "uid-new"}):
        with pytest.raises(A.ChainError) as err:
            append(db, actor, {"type": "data.export"})
        assert err.value.status == 429
    assert len(append(db, OWNER, {"type": "audit.verified"})) == 1
    with pytest.raises(A.ChainError) as err:  # only the owner's settings changes are exempt (as in node)
        append(db, ANN, {"type": "settings.email_reply_to"})
    assert err.value.status == 429
    assert append(db, {"email": "x@example.com", "uid": "uid-x", "role": None, "kind": "user"},
                  {"type": "auth.sign_in_denied"}) == []  # counted, not refused
    # a new Eastern day lifts it
    assert len(append(db, ANN, {"type": "data.export"}, now=NOW + DAY)) == 1
    assert db.head()["day"] == "2026-10-23" and db.head()["dayCount"] == 1
    assert verify(db) == []


def test_denied_sign_ins_200_then_counted_once_per_account(db):
    out = lambda i: {"email": f"out{i}@example.com", "uid": f"uid-out{i}", "role": None, "kind": "user"}  # noqa: E731
    for i in range(A.DENIED_DAILY_CAP):
        assert len(append(db, out(i), {"type": "auth.sign_in_denied"})) == 1
    assert len(append(db, out(500), {"type": "auth.sign_in_denied"})) == 0
    assert db.head()["deniedToday"] == 201 and db.head()["seq"] == 200
    writes = db.writes
    for _ in range(50):
        append(db, out(3), {"type": "auth.sign_in_denied"})
        append(db, out(500), {"type": "auth.sign_in_denied"})
    assert db.writes == writes and db.head()["deniedToday"] == 201  # a repeat changes nothing, writes nothing
    assert db.head()["dayActors"]["uid-out500"] == {"n": 0, "lastAuthTime": None, "denied": True}


def test_day_actors_bounded_to_500(db):
    db.seed(A.HEAD_DOC, {"seq": 0, "hash": A.GENESIS_HASH, "keyId": "k1", "day": "2026-10-22", "dayCount": 0,
                         "dayActors": {f"u{i}": {"n": 1, "lastAuthTime": None} for i in range(500)}, "deniedToday": 0})
    assert len(append(db, ANN, {"type": "data.export"})) == 1
    assert "uid-ann" not in db.head()["dayActors"] and len(db.head()["dayActors"]) == 500


def test_sign_in_dedupe_by_auth_time_writes_nothing_the_second_time(db):
    assert len(append(db, ANN, {"type": "auth.sign_in", "authTime": 1_760_000_000})) == 1
    reads, writes = db.reads, db.writes
    assert append(db, ANN, {"type": "auth.sign_in", "authTime": 1_760_000_000}) == []
    assert (db.reads - reads, db.writes - writes) == (1, 0)
    assert len(append(db, ANN, {"type": "auth.sign_in", "authTime": 1_760_003_600})) == 1
    assert db.head()["dayActors"]["uid-ann"] == {"n": 2, "lastAuthTime": 1_760_003_600}


def test_parallel_writers_never_fork_the_chain(db):
    """Another writer commits between this append's read and its commit: the attempt re-runs on the new head."""
    append(db, ANN, {"type": "data.export"})
    db.between = lambda: append(db, OWNER, {"type": "data.export"})
    mine = append(db, ANN, {"type": "data.export", "details": {"mine": 1}})[0]
    assert mine["seq"] == 3 and [e["seq"] for e in db.entries()] == [1, 2, 3]
    assert db.entries()[1]["actor"] == OWNER and verify(db) == []


def test_fail_closed_no_key_quota_contention_and_outages(db, monkeypatch):
    append(db, ANN, {"type": "data.export"})
    before, reads, writes = copy.deepcopy(db.docs), db.reads, db.writes

    def refused(status, message, **kwargs):
        with pytest.raises(A.ChainError) as err:
            A.append_entry(db, ANN, {"type": "data.export"}, None, now=NOW, **kwargs)
        assert (err.value.status, err.value.message) == (status, message)
        assert db.docs == before and db.writes == writes

    refused(503, A.CHAIN_KEY_MISSING, keys=None)
    assert db.reads == reads  # no key: not even the head is read
    monkeypatch.delenv("AUDIT_HMAC_KEYS")
    refused(503, A.CHAIN_KEY_MISSING)  # the env, as production reads it
    monkeypatch.setenv("AUDIT_HMAC_KEYS", "k1:short")
    refused(503, A.CHAIN_KEY_MISSING)
    monkeypatch.setenv("AUDIT_HMAC_KEYS", f"k1:{K1}")
    db.fail_write = (lambda p: p == A.HEAD_DOC, gexc.ResourceExhausted("Quota exceeded."))  # the head write: quota
    refused(503, cloud.QUOTA_MESSAGE)
    db.fail_write = (lambda p: p.startswith("audit_chain/"), gexc.ServiceUnavailable("backend went away"))
    refused(503, A.CHAIN_WRITE_FAILED)
    db.fail_write = None
    db.fail_read = gexc.DeadlineExceeded("deadline")  # the head can't be read
    refused(503, A.CHAIN_WRITE_FAILED)
    db.fail_read = None
    db.seed(f"{A.CHAIN_COLLECTION}/{A.seq_id(2)}", {"seq": 2})  # someone already wrote #2: create refuses, no fork
    before = copy.deepcopy(db.docs)
    refused(503, A.CHAIN_WRITE_FAILED)
    # contention past the retries: every attempt sees the head move
    del db.docs[f"{A.CHAIN_COLLECTION}/{A.seq_id(2)}"]
    before = copy.deepcopy(db.docs)

    def always_busy(fn):
        def run(transaction, *args):
            for _ in range(5):
                fn(FakeTransaction(db), *args)
            raise gexc.Aborted("Too much contention")
        return run

    monkeypatch.setattr(A, "_transactional", always_busy)
    refused(503, A.CHAIN_WRITE_FAILED)
    # no Firestore at all (a broken credential): the same plain answer
    monkeypatch.setattr(A, "_transactional", fake_transactional)
    monkeypatch.setattr(cloud, "_firestore", lambda: (_ for _ in ()).throw(ValueError("bad credential")))
    with pytest.raises(A.ChainError) as err:
        A.append_entry(None, ANN, {"type": "data.export"}, None)
    assert (err.value.status, err.value.message) == (503, A.CHAIN_WRITE_FAILED)


def test_the_failure_log_line_names_the_type_never_the_message(db, capsys):
    db.fail_write = (lambda p: True, gexc.ServiceUnavailable("ann@example.edu x00000001"))
    with pytest.raises(A.ChainError):
        append(db, ANN, {"type": "data.export"})
    err = capsys.readouterr().err
    assert "ServiceUnavailable" in err and "ann@example.edu" not in err and "x00000001" not in err


def test_actor_of_the_engine_caller():
    assert A.actor_of({"uid": "u1", "email": "e@example.edu", "role": "viewer", "download": False}) == \
        {"email": "e@example.edu", "uid": "u1", "role": "viewer", "kind": "user"}
    assert A.actor_of({"uid": "u1", "email": "o@example.edu", "role": "superadmin", "download": True, "owner": True}) == \
        {"email": "o@example.edu", "uid": "u1", "role": "superadmin", "kind": "user", "owner": True}


# ---------- the request context, against node's own answers ----------
@pytest.mark.parametrize("ua, expected", CONTEXT_VECTORS["ua"])
def test_parse_user_agent_matches_node(ua, expected):
    assert A.parse_user_agent(ua) == expected


@pytest.mark.parametrize("raw, expected", CONTEXT_VECTORS["valid_ip"])
def test_valid_ip_matches_node(raw, expected):
    assert A.valid_ip(raw) == expected


@pytest.mark.parametrize("headers, mode, expected", CONTEXT_VECTORS["client_ip"])
def test_client_ip_matches_node(headers, mode, expected):
    assert A.client_ip({k.lower(): v for k, v in headers.items()}, mode) == (expected["ip"], expected["ipSource"])


@pytest.mark.parametrize("cookie, key, expected", CONTEXT_VECTORS["cookie"])
def test_device_cookie_matches_node(cookie, key, expected):
    assert A.check_device_cookie(cookie, key) == expected


def test_request_context_from_the_engine_headers():
    valid = CONTEXT_VECTORS["cookie"][0][0]
    headers = {"Content-Length": "2", "User-Agent": "curl/8.5.0", "X-Vercel-Id": "iad1::abc-123",
               "X-Vercel-Forwarded-For": "203.0.113.7", "X-Forwarded-For": "192.0.2.1", "Cookie": f"a=1; {valid}"}
    env = {"VERCEL": "1", "DEVICE_KEY": "vector-device-key"}
    ctx = A.request_context(headers, "/api/engine?x=1", "POST", env)
    assert ctx == {"ip": "203.0.113.7", "ipSource": "x-vercel-forwarded-for",
                   "device": {"id": "0123456789abcdef0123456789abcdef", "idStatus": "valid", "ua": "curl/8.5.0",
                              "browser": "bot", "browserVersion": "", "os": "other", "deviceType": "bot"},
                   "requestId": "iad1::abc-123", "route": "/api/engine", "method": "POST"}
    # local (the emulators, next dev): client IP headers ignored; no DEVICE_KEY: nothing verifies; never issued
    local = A.request_context(headers, "/api/engine", "POST", {})
    assert (local["ip"], local["ipSource"]) == ("local", "local")
    assert local["device"]["idStatus"] == "bad_signature" and local["device"]["id"] == "0123456789abcdef0123456789abcdef"
    bare = A.request_context({"User-Agent": "x" * 1000, "X-Vercel-Id": "y" * 121}, "/api/engine", "POST", {"VERCEL": "1"})
    assert len(bare["device"]["ua"]) == A.UA_MAX and bare["device"]["idStatus"] == "missing"
    assert len(bare["requestId"]) == 16 and bare["requestId"] != "y" * 121  # random when Vercel's id is missing or too long
    assert (bare["ip"], bare["ipSource"]) == (None, "missing")
    forged = A.request_context({"Cookie": f"hz_dev={'0' * 32}.{'f' * 32}"}, "/api/engine", "POST",
                               {"DEVICE_KEY": "vector-device-key"})
    assert forged["device"]["idStatus"] == "bad_signature" and forged["device"]["id"] == "0" * 32  # recorded, not reissued


def test_a_new_signing_key_writes_one_key_rotated_entry_first_as_node_does(db):
    """Round 6 §5 step 2: appending a pair to AUDIT_HMAC_KEYS starts signing with it; the first entry it signs is
    preceded by audit.key_rotated {from, to} (a system entry), once; the old entries still verify with both keys."""
    k12 = A.parse_chain_keys(f"k1:{K1},k2:{'22' * 32}")
    append(db, ANN, {"type": "data.export"})
    out = append(db, ANN, {"type": "data.export"}, keys=k12)
    assert [e["type"] for e in out] == ["audit.key_rotated", "data.export"]
    assert out[0]["details"] == {"from": "k1", "to": "k2"} and out[0]["actor"]["kind"] == "system"
    assert [e["keyId"] for e in out] == ["k2", "k2"] and db.head()["keyId"] == "k2"
    assert [e["type"] for e in append(db, ANN, {"type": "data.export"}, keys=k12)] == ["data.export"]  # once
    assert verify(db, keys=k12) == []



def test_append_entry_retries_contention_past_the_transaction_helper_and_then_fails_closed(db, monkeypatch):
    """Round 8 code review: the engine's appends got no outer retry. A transaction that loses five times in a row is
    tried again in a fresh transaction (up to 3 more rounds); when every round loses, nothing is written and the
    caller gets CHAIN_WRITE_FAILED."""
    monkeypatch.setattr(A.time, "sleep", lambda s: None)
    losses = {"n": 0}
    real = A._transactional

    def flaky(fn):
        inner = real(fn)

        def run(tx, *a, **kw):
            if losses["n"] < losses["limit"]:
                losses["n"] += 1
                raise gexc.Aborted("Too much contention on these documents. Please try again.")
            return inner(tx, *a, **kw)

        return run

    monkeypatch.setattr(A, "_transactional", flaky)
    losses["limit"] = 2  # two whole rounds lost, the third commits
    written = append(db, ANN, {"type": "data.export", "target": {}, "details": {}})
    assert len(written) == 1 and losses["n"] == 2
    losses.update(n=0, limit=99)  # every round lost
    before = len(db.docs)
    with pytest.raises(A.ChainError) as err:
        append(db, ANN, {"type": "data.export", "target": {}, "details": {}})
    assert err.value.status == 503 and losses["n"] == A.CONTENTION_RETRY_ROUNDS + 1 and len(db.docs) == before
    # the retry rounds ask the transactional helper for fewer attempts of their own, and the deadline stops the rounds
    assert db.max_attempts_asked[-4:] == [5, A.CONTENTION_ROUND_ATTEMPTS, A.CONTENTION_ROUND_ATTEMPTS, A.CONTENTION_ROUND_ATTEMPTS]
    clock = iter([0.0, 13.0, 26.0, 39.0])
    monkeypatch.setattr(A.time, "monotonic", lambda: next(clock))
    losses.update(n=0, limit=99)
    with pytest.raises(A.ChainError):
        append(db, ANN, {"type": "data.export", "target": {}, "details": {}})
    assert losses["n"] == 1, "past the 12 s deadline after the first loss: no more rounds"
    assert not A.is_contention_error(A.ChainError(429, "flood")) and A.is_contention_error(gexc.Aborted("x"))
