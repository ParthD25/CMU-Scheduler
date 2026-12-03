"""The platform operator on the engine's side (round 10, F2; scheduler/cloud.py _operator_access, the twin of
src/lib/operator.ts): the configured address (never .edu), verified, signed in with Google, the uid pin (env, else
the doc the Next.js /api/me captured: 1 read, only for this address) and the Google sub when pinned. The engine
never captures, so until /api/me has, the address is refused here too; the App owner always wins; the chain names
the operator role "operator" with operator: True (audit_chain.actor_of), byte for byte as node does (the
operator_actor_flag vector). Every address is synthetic."""
from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path

import pytest

from scheduler import audit_chain as A
from scheduler import cloud

OPER = "operator@example.com"
VECTORS = json.loads((Path(__file__).resolve().parent / "fixtures" / "audit_vectors.json").read_text(encoding="utf-8"))
ENV_KEYS = ("PLATFORM_OPERATOR_EMAIL", "PLATFORM_OPERATOR_UID", "PLATFORM_OPERATOR_GOOGLE_SUB")


def claims(email: str = OPER, uid: str = f"uid-{OPER}", sub: str | None = f"sub-{OPER}", verified: bool = True,
           provider: str = "google.com") -> dict:
    """A decoded ID token as firebase_admin gives it (the shape test-firestore.mjs issues on the node side)."""
    ids = {"google.com": [sub]} if provider == "google.com" and sub else {}
    return {"uid": uid, "email": email, "email_verified": verified,
            "firebase": {"sign_in_provider": provider, "identities": ids}}


@pytest.fixture
def world(monkeypatch):
    """access/{email} rows, system/owner and system/operator in a dict, with the reads counted; no operator env set."""
    docs: dict = {}
    reads: list[str] = []

    def read(path):
        reads.append(path)
        return docs.get(path)

    monkeypatch.setattr(cloud, "_read_access_doc", lambda email: read(f"access/{email}"))
    monkeypatch.setattr(cloud, "_read_owner_doc", lambda: read("system/owner"))
    monkeypatch.setattr(cloud, "_read_operator_doc", lambda: read("system/operator"))
    monkeypatch.setattr(cloud, "_no_access", {})
    for var in ENV_KEYS:
        monkeypatch.delenv(var, raising=False)
    return docs, reads


def role(c: dict):
    return cloud.role_for(c["email"], c["email_verified"], c["uid"], c)


def test_the_setting_is_one_exact_non_edu_address():
    assert cloud.operator_email({"PLATFORM_OPERATOR_EMAIL": " Operator@Example.COM "}) == OPER
    for bad in ("op@school.edu", "op@andrew.cmu.edu", "op@edu", "a@example.com,b@example.com", "nonsense", ""):
        assert cloud.operator_email({"PLATFORM_OPERATOR_EMAIL": bad}) is None, bad
    assert cloud.operator_email({}) is None


def test_unset_the_operators_address_is_nobody_and_costs_no_operator_read(world):
    docs, reads = world
    docs["system/operator"] = {"email": OPER, "uid": f"uid-{OPER}", "googleSub": f"sub-{OPER}"}  # left behind: ignored
    assert role(claims()) is None
    assert "system/operator" not in reads
    assert OPER in cloud._no_access  # an ordinary outsider, remembered for a few seconds as before


def test_a_dotedu_setting_is_refused(world, monkeypatch):
    docs, reads = world
    monkeypatch.setenv("PLATFORM_OPERATOR_EMAIL", "op@school.edu")
    monkeypatch.setenv("PLATFORM_OPERATOR_UID", "uid-op@school.edu")
    assert role(claims("op@school.edu", "uid-op@school.edu", "sub-op@school.edu")) is None


def test_the_env_pin_matches_with_no_read_of_the_pin_doc(world, monkeypatch):
    docs, reads = world
    monkeypatch.setenv("PLATFORM_OPERATOR_EMAIL", OPER)
    monkeypatch.setenv("PLATFORM_OPERATOR_UID", f"uid-{OPER}")
    access = role(claims())
    assert access == cloud.Access("superadmin", True) and access.operator is True and access.owner is False
    assert isinstance(access, cloud.OperatorAccess)
    assert "system/operator" not in reads
    assert cloud.check_email(OPER, True, f"uid-{OPER}", claims()) == (OPER, access)


def test_unverified_another_provider_wrong_uid_or_sub_are_refused(world, monkeypatch):
    docs, reads = world
    monkeypatch.setenv("PLATFORM_OPERATOR_EMAIL", OPER)
    monkeypatch.setenv("PLATFORM_OPERATOR_UID", f"uid-{OPER}")
    with pytest.raises(cloud.AuthError) as err:
        cloud.check_email(OPER, False, f"uid-{OPER}", claims(verified=False))
    assert err.value.status == 403
    assert role(claims(provider="password")) is None
    assert role(claims(uid="uid-recreated")) is None
    monkeypatch.setenv("PLATFORM_OPERATOR_GOOGLE_SUB", "sub-someone-else")
    assert role(claims()) is None
    monkeypatch.setenv("PLATFORM_OPERATOR_GOOGLE_SUB", f"sub-{OPER}")
    assert role(claims()) is not None
    assert role(claims(email="other@example.com")) is None  # anyone else: no operator read either
    assert reads.count("system/operator") == 0
    assert OPER not in cloud._no_access  # the operator's address is never remembered as "no access"


def test_the_captured_pin_one_read_and_never_a_capture_here(world, monkeypatch):
    docs, reads = world
    monkeypatch.setenv("PLATFORM_OPERATOR_EMAIL", OPER)
    # not captured yet: refused (only the full /api/me captures), and nothing is written
    assert role(claims()) is None
    assert reads.count("system/operator") == 1
    assert "system/operator" not in docs
    docs["system/operator"] = {"email": OPER, "uid": f"uid-{OPER}", "googleSub": f"sub-{OPER}"}
    assert isinstance(role(claims()), cloud.OperatorAccess)
    assert role(claims(uid="uid-recreated")) is None
    assert role(claims(sub="sub-other")) is None  # the captured sub is pinned too
    monkeypatch.setenv("PLATFORM_OPERATOR_GOOGLE_SUB", "sub-other")
    assert isinstance(role(claims(sub="sub-other")), cloud.OperatorAccess)  # the env sub pin wins over the captured one
    monkeypatch.delenv("PLATFORM_OPERATOR_GOOGLE_SUB")
    docs["system/operator"] = {"email": "previous@example.com", "uid": f"uid-{OPER}", "googleSub": f"sub-{OPER}"}
    assert role(claims()) is None  # a pin left for an earlier address is not this one's
    # someone else costs no read of the pin
    before = reads.count("system/operator")
    assert role(claims(email="other@example.com", uid="uid-other")) is None
    assert reads.count("system/operator") == before


def test_the_owner_always_wins_and_a_row_is_never_the_operator(world, monkeypatch):
    docs, reads = world
    boss = "boss@example.com"
    monkeypatch.setenv("PLATFORM_OPERATOR_EMAIL", boss)
    monkeypatch.setenv("PLATFORM_OPERATOR_UID", f"uid-{boss}")
    docs["system/owner"] = {"email": boss, "uid": f"uid-{boss}", "googleSub": f"sub-{boss}", "gen": 1}
    access = role(claims(boss, f"uid-{boss}", f"sub-{boss}"))
    assert isinstance(access, cloud.OwnerAccess) and access.owner is True and access.operator is False
    # the operator has no row: a hand-written row at its address (not a staff role it can hold) is no access
    monkeypatch.setenv("PLATFORM_OPERATOR_EMAIL", OPER)
    monkeypatch.setenv("PLATFORM_OPERATOR_UID", f"uid-{OPER}")
    docs[f"access/{OPER}"] = {"role": "viewer"}
    assert role(claims()) is None


def test_the_owners_address_from_another_uid_is_never_the_operator(world, monkeypatch):
    """Round 10 review: the owner's address set as the operator; a re-created account there (another uid) is the
    owner's lock, so the operator setting is never asked about it: not by a captured pin, not by one in env."""
    docs, reads = world
    boss = "boss@example.com"
    monkeypatch.setenv("PLATFORM_OPERATOR_EMAIL", boss)
    docs["system/owner"] = {"email": boss, "uid": f"uid-{boss}", "googleSub": f"sub-{boss}", "gen": 1}
    assert isinstance(role(claims(boss, f"uid-{boss}", f"sub-{boss}")), cloud.OwnerAccess)
    docs["system/operator"] = {"email": boss, "uid": "uid-recreated", "googleSub": f"sub-{boss}"}
    assert role(claims(boss, "uid-recreated", f"sub-{boss}")) is None
    assert "system/operator" not in reads
    monkeypatch.setenv("PLATFORM_OPERATOR_UID", "uid-recreated")
    assert role(claims(boss, "uid-recreated", f"sub-{boss}")) is None
    assert boss not in cloud._no_access  # still the operator's address: never remembered as "no access"


def test_verify_request_and_the_chain_name_the_operator(world, monkeypatch):
    from firebase_admin import auth

    monkeypatch.setenv("PLATFORM_OPERATOR_EMAIL", OPER)
    monkeypatch.setenv("PLATFORM_OPERATOR_UID", f"uid-{OPER}")
    for var in ("FIREBASE_AUTH_EMULATOR_HOST", "FIRESTORE_EMULATOR_HOST"):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setattr(cloud, "_app", lambda: None)
    monkeypatch.setattr(auth, "verify_id_token", lambda token, app=None, check_revoked=False: claims())
    caller = cloud.verify_request("Bearer t")
    assert caller == {"uid": f"uid-{OPER}", "email": OPER, "role": "superadmin", "download": True, "operator": True}
    assert A.actor_of(caller) == {"email": OPER, "uid": f"uid-{OPER}", "role": "operator", "kind": "user",
                                  "operator": True}
    # the owner wins in the actor too
    assert A.actor_of({**caller, "owner": True}) == {"email": OPER, "uid": f"uid-{OPER}", "role": "superadmin",
                                                     "kind": "user", "owner": True}


def test_the_engine_appends_exactly_the_node_entry_for_the_operator_vector(monkeypatch):
    """Python's append produces node's bytes for the operator's engine export (role "operator", operator: true)."""
    from tests.test_audit_chain import FakeDb, fake_transactional

    monkeypatch.setattr(A, "_transactional", fake_transactional)

    vector = next(v for v in VECTORS if v["name"] == "operator_actor_flag")
    e = vector["entry"]
    assert e["actor"] == {"email": OPER, "uid": "uid-operator", "role": "operator", "kind": "user", "operator": True}
    db = FakeDb()
    at = round(datetime.fromisoformat(e["at"].replace("Z", "+00:00")).timestamp() * 1000)
    db.seed(A.HEAD_DOC, {"seq": e["seq"] - 1, "hash": e["prevHash"], "keyId": "k1", "day": A.chain_day(at),
                         "dayCount": 3, "dayActors": {}, "deniedToday": 0})
    ctx = {k: e[k] for k in ("ip", "ipSource", "device", "requestId", "route", "method")}
    actor = A.actor_of({"uid": "uid-operator", "email": OPER, "role": "superadmin", "download": True, "operator": True})
    written = A.append_entry(db, actor, {"type": e["type"], "target": e["target"], "details": e["details"]}, ctx,
                             now=at, keys=A.parse_chain_keys(f"k1:{vector['key_hex']}"))
    assert len(written) == 1
    assert db.docs[f"{A.CHAIN_COLLECTION}/{A.seq_id(e['seq'])}"] == {**e, "hash": vector["hash"]}
    # the ordinary 1,000-a-day cap (the owner's 3,000 is the owner's alone)
    db.seed(A.HEAD_DOC, {**db.head(), "dayActors": {"uid-operator": {"n": A.ACTOR_DAILY_CAP, "lastAuthTime": None}}})
    with pytest.raises(A.ChainError) as err:
        A.append_entry(db, actor, {"type": "data.export"}, ctx, now=at, keys=A.parse_chain_keys(f"k1:{vector['key_hex']}"))
    assert err.value.status == 429
