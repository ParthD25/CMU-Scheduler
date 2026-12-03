"""Upload validation (engine op `validate`) and the engine's sign-in roles."""
import base64
import json
import re
import time

import pandas as pd
import pytest

from scheduler import cloud
from scheduler.privacy import pseudonym
from scheduler.webapi import PayloadError, _run_meta, dispatch

KINDS = ("sections", "students", "programs", "program_settings", "exemptions")


def _file(data: bytes, name: str) -> dict:
    return {"name": name, "data": base64.b64encode(data).decode()}


@pytest.fixture
def payload(sample_dir):
    return {"op": "validate", "files": {k: _file((sample_dir / f"{k}.csv").read_bytes(), f"{k}.csv") for k in KINDS}}


def test_ping_is_ok():
    assert dispatch({"op": "ping"}) == {"ok": True}


def test_validate_builds_dataset(payload):
    out = dispatch(payload)
    assert out["ok"] and not out["errors"] and out["practice"] is False
    assert out["counts"]["students"] == 320 and out["counts"]["students_by_program"] == {"BIDA": 120, "MISM": 200}
    assert [r["kind"] for r in out["reports"]] == list(KINDS)
    assert all("gender" not in s for s in out["dataset"]["students"])
    assert "genders" not in out
    students = out["reports"][1]
    assert not any(c["name"] == "gender" for c in students["columns"])


def test_validate_returns_placement_impact_rows(payload):
    """#119: validate sends back, per student, a placement the curriculum map makes moot and what each policy would do;
    the dataset keeps the placement as sent. BIDA lists none of ppm_stats's courses."""
    assert dispatch(payload)["placement_impact"] == []
    aid = next(s["andrew_id"] for s in dispatch(payload)["dataset"]["students"] if s["program"] == "BIDA")
    payload["placements"] = {aid: {"ppm_stats": "90-711"}}
    payload["placement_groups"] = [{"id": "ppm_stats", "courses": ["90-707", "90-711", "90-777"], "programs": ["MSPPM"]}]
    out = dispatch(payload)
    assert out["placement_impact"] == [{
        "andrew_id": aid, "program": "BIDA", "group": "ppm_stats", "options": ["90-707", "90-711", "90-777"],
        "placed": "90-711", "listed": [], "curriculum_wins": [], "master_wins": ["90-711"], "differs": True}]
    assert out["dataset"]["placements"] == {aid: {"ppm_stats": "90-711"}}


def test_xlsx_upload(payload, sample_dir, tmp_path):
    pd.read_csv(sample_dir / "sections.csv").to_excel(tmp_path / "sections.xlsx", index=False, sheet_name="Fall")
    payload["files"]["sections"] = _file((tmp_path / "sections.xlsx").read_bytes(), "sections.xlsx")
    out = dispatch(payload)
    assert out["ok"] and out["dataset"]["sections"] and out["reports"][0]["sheet"] == "Fall"


@pytest.mark.parametrize("mutate,message", [
    (lambda p: p["files"].pop("students"), "missing required file"),
    (lambda p: p["files"].update(extra={"name": "x.csv", "data": ""}), "unknown file key"),
    (lambda p: p["files"]["sections"].update(name="sections.pdf"), ".csv or .xlsx"),
    (lambda p: p["files"]["sections"].update(data="%%%not base64"), "not valid base64"),
    (lambda p: p.update(mapping={"sections": "course"}), "'mapping' must be"),
    (lambda p: p.update(fixes=[{"file": "sections", "row": 999, "exclude": True}]), "row 999 is not in the file"),
    (lambda p: p.update(fixes=[{"file": "sections", "row": 2, "column": "nope", "value": "x"}]), "no column 'nope'"),
    (lambda p: p.update(op="nope"), "unknown or missing 'op'"),
])
def test_bad_payloads(payload, mutate, message):
    mutate(payload)
    with pytest.raises(PayloadError, match=message):
        dispatch(payload)


def test_import_errors_are_reported(payload):
    payload["files"]["sections"] = _file(b"course,days\n95-703,MW\n", "s.csv")
    out = dispatch(payload)  # content problems are not a 400: they come back as errors
    assert not out["ok"] and out["dataset"] is None
    assert any("missing column" in e["message"] and e["file"] == "sections" for e in out["errors"])
    assert out["reports"][0]["missing"] == ["section", "start", "end"]


def test_fixes_mapping_and_fallback_programs(payload, sample_dir):
    sections = pd.read_csv(sample_dir / "sections.csv")
    sections.loc[1, "days"] = "XYZ"  # spreadsheet row 3
    payload["files"]["sections"] = _file(sections.to_csv(index=False).encode(), "sections.csv")
    out = dispatch(payload)
    assert [(e["file"], e["row"]) for e in out["errors"]] == [("sections", 3)]
    payload["fixes"] = [{"file": "sections", "row": 3, "column": "days", "value": "MW"}]
    assert dispatch(payload)["ok"]
    payload["fixes"] = [{"file": "sections", "row": 3, "exclude": True}]
    assert dispatch(payload)["counts"]["sections"] == len(sections) - 1
    payload["mapping"] = {"sections": {"title": ""}}  # leave a field unmapped on purpose
    out = dispatch(payload)
    assert "title" not in out["reports"][0]["mapping"] and out["dataset"]["sections"][0]["title"] == ""
    programs = out["dataset"]["programs"]
    del payload["files"]["programs"], payload["files"]["program_settings"]
    payload["fallback_programs"] = programs  # term.programs when no programs file is chosen
    assert dispatch(payload)["dataset"]["programs"] == programs


def test_practice_without_exemptions(payload):
    del payload["files"]["exemptions"]
    out = dispatch(payload)
    assert out["ok"] and out["practice"] and out["dataset"]["exemptions"] == {}


@pytest.fixture
def access_docs(monkeypatch):
    """Stand-in for Firestore access/{email} docs (no network); records every lookup."""
    docs, calls = {}, []

    def read(email):
        calls.append(email)
        row = docs.get(email)
        if row == "boom":
            raise RuntimeError("firestore unavailable")
        return {"role": row} if isinstance(row, str) else row  # a bare role is a legacy row: no download field

    monkeypatch.setattr(cloud, "_read_access_doc", read)
    monkeypatch.setattr(cloud, "_read_owner_doc", lambda: docs.get("system/owner"))
    monkeypatch.setattr(cloud, "_read_workspace_ids", lambda email: [])
    monkeypatch.setattr(cloud, "_access_cache", {})
    monkeypatch.setattr(cloud, "_no_access", {})
    monkeypatch.delenv("SUPER_ADMIN_EMAILS", raising=False)
    return docs, calls


def test_roles_access_doc_only_no_env_list(monkeypatch, access_docs):
    docs, calls = access_docs
    monkeypatch.setenv("SUPER_ADMIN_EMAILS", "Owner@Example.com, @example.com")  # retired (round 6): grants nothing
    monkeypatch.setenv("ADMIN_EMAILS", "boss@example.com")  # retired lists: ignored, so Remove on /access is final
    monkeypatch.setenv("ALLOWED_EMAILS", "team@example.com, @cmu.edu")
    docs.update({"lead@cmu.edu": "admin", "helper@cmu.edu": "editor", "boss@example.com": "editor", "x@cmu.edu": "owner"})
    assert cloud.role_for("owner@example.com", True) is None  # listed in env only: never enough
    assert cloud.role_for(" owner@example.com", True) is None  # exact match, like Next
    assert calls == ["owner@example.com", " owner@example.com"]  # the row is read; no env list short-cuts it
    assert cloud.role_for("Lead@CMU.edu", True) == cloud.Access("admin", True)  # added in the app
    assert cloud.check_email("helper@cmu.edu", True) == ("helper@cmu.edu", cloud.Access("editor", True))
    assert cloud.role_for("boss@example.com", True) is None  # listed but not .edu: never enough
    assert cloud.role_for("team@example.com", True) is None
    assert cloud.role_for("anyone@cmu.edu", True) is None
    with pytest.raises(cloud.AuthError):
        cloud.check_email("team@example.com", True)
    with pytest.raises(cloud.AuthError):
        cloud.check_email("helper@cmu.edu", False)  # unverified email
    assert cloud.role_for("x@cmu.edu", True) is None  # unknown stored role = no access
    assert cloud.role_for("other@example.com", True) is None  # "@domain" super admin entries are ignored
    assert cloud.role_for("lead@cmu.edu", False) is None
    assert cloud.check_email("lead@cmu.edu", True) == ("lead@cmu.edu", cloud.Access("admin", True))


def test_workspace_invite_does_not_grant_access(monkeypatch, access_docs):
    """A workspace invite alone is never enough. The invitee must already be listed staff."""
    docs, _calls = access_docs
    monkeypatch.setattr(cloud, "_read_workspace_ids", lambda email: ["ws-lead"] if email == "invitee@example.edu" else [])
    assert cloud.role_for("invitee@example.edu", True) is None
    with pytest.raises(cloud.AuthError):
        cloud.check_email("invitee@example.edu", True)
    docs["listed@example.edu"] = "editor"  # listed .edu editor (invited into a workspace) may call the engine
    assert cloud.role_for("listed@example.edu", True) == cloud.Access("editor", True)
    assert cloud.check_email("listed@example.edu", True) == ("listed@example.edu", cloud.Access("editor", True))
    assert cloud.role_for("stranger@example.edu", True) is None
    with pytest.raises(cloud.AuthError):
        cloud.check_email("stranger@example.edu", True)
    assert cloud.role_for("invitee@example.edu", False) is None  # unverified


def test_removed_user_is_rejected_right_away(monkeypatch, access_docs):
    docs, calls = access_docs
    docs["lead@cmu.edu"] = "admin"
    assert cloud.role_for("lead@cmu.edu", True) == cloud.Access("admin", True)
    del docs["lead@cmu.edu"]  # removed in the app: next request is refused (found roles are not cached)
    assert cloud.role_for("lead@cmu.edu", True) is None and calls == ["lead@cmu.edu", "lead@cmu.edu"]
    docs["lead@cmu.edu"] = "editor"  # re-added: "no access" is remembered for 30 s only
    for _ in range(100):  # a signed-in outsider looping requests costs one read per 30 s
        assert cloud.role_for("lead@cmu.edu", True) is None
    assert len(calls) == 2
    cloud._no_access["lead@cmu.edu"] = cloud.time.monotonic() - 1  # 30 s later
    assert cloud.role_for("lead@cmu.edu", True) == cloud.Access("editor", True) and len(calls) == 3
    docs["down@cmu.edu"] = "boom"  # Firestore error: denied
    with pytest.raises(cloud.AuthError) as err:
        cloud.check_email("down@cmu.edu", True)
    assert err.value.status == 403 and "down@cmu.edu" not in cloud._access_cache  # errors are never cached


def test_staff_access_gates(monkeypatch, access_docs):
    docs, _calls = access_docs
    monkeypatch.delenv("SUPER_ADMIN_EMAILS", raising=False)
    docs["friend@example.com"] = "editor"
    assert cloud.role_for("friend@example.com", True) is None  # non-.edu, not a super admin
    assert cloud.role_for("student@andrew.cmu.edu", True) is None  # unlisted .edu (student)
    docs["lead@andrew.cmu.edu"] = "editor"
    assert cloud.role_for("lead@andrew.cmu.edu", True) == cloud.Access("editor", True)  # listed .edu editor
    assert cloud.role_for("anyone@example.com", True) is None  # no address is pinned in code (round 6)
    with pytest.raises(cloud.AuthError):
        cloud.check_email("student@andrew.cmu.edu", True)


def test_the_app_owner_is_the_owner_doc_by_uid_and_email(monkeypatch, access_docs):
    """Round 6 §2.5: with no row at all, system/owner is read; the caller is the owner only when uid AND email match.
    A former owner (uid mismatch), the owner's address from another uid, no owner doc and a Firestore error all deny."""
    docs, calls = access_docs
    docs["system/owner"] = {"email": "owner@example.edu", "uid": "uid-owner", "googleSub": "sub-owner", "gen": 3}
    owner_reads = []
    monkeypatch.setattr(cloud, "_read_owner_doc", lambda: (owner_reads.append(1), docs.get("system/owner"))[1])
    assert cloud.role_for("owner@example.edu", True, "uid-owner") == cloud.Access("superadmin", True)
    assert cloud.role_for("Owner@Example.EDU", True, "uid-owner") == cloud.Access("superadmin", True)  # case folds
    assert len(owner_reads) == 2 and calls == ["owner@example.edu", "owner@example.edu"]  # row read first, then the owner doc
    cloud._no_access.clear()
    assert cloud.role_for("owner@example.edu", True, "uid-recreated") is None  # the same address, a re-created account
    cloud._no_access.clear()
    assert cloud.role_for("owner@example.edu", True, None) is None  # no uid known: never the owner
    cloud._no_access.clear()
    assert cloud.role_for("former@example.edu", True, "uid-owner") is None  # a former owner's uid with another address
    cloud._no_access.clear()
    docs["owner@example.edu"] = "editor"  # a row that qualifies wins: the owner doc isn't read
    before = len(owner_reads)
    assert cloud.role_for("owner@example.edu", True, "uid-owner") == cloud.Access("editor", True)
    assert len(owner_reads) == before
    del docs["owner@example.edu"]
    cloud._no_access.clear()
    del docs["system/owner"]  # no owner doc at all: nobody is the owner
    assert cloud.role_for("owner@example.edu", True, "uid-owner") is None
    cloud._no_access.clear()

    def boom():
        raise RuntimeError("firestore unavailable")

    monkeypatch.setattr(cloud, "_read_owner_doc", boom)
    with pytest.raises(cloud.AuthError) as err:
        cloud.check_email("owner@example.edu", True, "uid-owner")
    assert err.value.status == 403 and "owner@example.edu" not in cloud._no_access  # fail closed, never cached

    class Exhausted(Exception):
        code = 8

    def quota():
        raise Exhausted("RESOURCE_EXHAUSTED")

    monkeypatch.setattr(cloud, "_read_owner_doc", quota)
    with pytest.raises(cloud.AuthError) as err:
        cloud.check_email("owner@example.edu", True, "uid-owner")
    assert err.value.status == 503


def test_viewer_role_and_the_download_flag(monkeypatch, access_docs):
    """R5: read-only staff ("viewer") may call the engine like an editor, every staff row carries its download flag,
    and advisors are still refused (they never call the engine)."""
    docs, calls = access_docs
    docs.update({
        "viewer@school.edu": {"role": "viewer", "download": True},
        "quiet@school.edu": {"role": "viewer", "download": False},
        "editor@school.edu": {"role": "editor", "download": False},
        "admin@school.edu": {"role": "admin", "download": False},
        "legacy@school.edu": "editor",  # written before the flag existed: downloads stay on
        "root@school.edu": {"role": "superadmin", "download": False},  # a super admin never loses downloads
        "viewer@example.com": {"role": "viewer", "download": True},  # not .edu: never enough
        "advisor@school.edu": {"role": "advisor", "access": "edit", "download": True},
    })
    assert cloud.role_for("viewer@school.edu", True) == cloud.Access("viewer", True)
    assert cloud.role_for("Quiet@School.edu", True) == cloud.Access("viewer", False)
    assert cloud.role_for("editor@school.edu", True) == cloud.Access("editor", False)
    assert cloud.role_for("admin@school.edu", True) == cloud.Access("admin", False)
    assert cloud.role_for("legacy@school.edu", True) == cloud.Access("editor", True)
    assert cloud.role_for("root@school.edu", True) == cloud.Access("superadmin", True)
    assert cloud.check_email("quiet@school.edu", True) == ("quiet@school.edu", cloud.Access("viewer", False))
    assert cloud.role_for("quiet@school.edu", False) is None  # unverified
    for outsider in ("viewer@example.com", "advisor@school.edu"):
        with pytest.raises(cloud.AuthError) as err:
            cloud.check_email(outsider, True)
        assert err.value.status == 403 and "doesn't have access" in str(err.value)
    before = len(calls)
    for _ in range(5):  # an advisor looping requests is remembered as "no access" like any outsider
        assert cloud.role_for("advisor@school.edu", True) is None
    assert len(calls) == before
    monkeypatch.setenv("SUPER_ADMIN_EMAILS", "quiet@school.edu")  # retired (round 6): the row still decides
    assert cloud.role_for("quiet@school.edu", True) == cloud.Access("viewer", False)


def test_verify_request_carries_the_download_flag(token_claims, access_docs):
    _seen, claims = token_claims
    docs, _calls = access_docs
    docs["viewer@school.edu"] = {"role": "viewer", "download": False}
    claims["email"] = "Viewer@School.edu"
    assert cloud.verify_request("Bearer t") == {"uid": "u1", "email": "viewer@school.edu", "role": "viewer",
                                                "download": False}
    docs["viewer@school.edu"] = {"role": "viewer"}  # the field removed: today's behaviour, downloads on
    assert cloud.verify_request("Bearer t")["download"] is True


def test_download_refusal_only_stops_ops_that_hand_back_a_file():
    msg = "Your access doesn't include downloads. Ask the program office if you need the file."
    assert cloud.DOWNLOAD_MESSAGE == msg
    assert cloud.download_refusal("export", {"op": "export", "file": "schedule.xlsx"}, False) == msg
    assert cloud.download_refusal("export", {"op": "export", "file": "advisor_BIDA.xlsx"}, False) == msg
    assert cloud.download_refusal("school_bundle", {"op": "school_bundle", "files": {}}, False) == msg
    # The pre-flight export (no file) is what Mark final runs, so staff without downloads still need it.
    for body in ({"op": "export"}, {"op": "export", "file": None}, {"op": "export", "file": ""}):
        assert cloud.download_refusal("export", body, False) is None
    for op in ("ping", "validate", "schedule", "report", "preview_move", "apply_move", "reimport", "diff",
               "school_synth", None):
        assert cloud.download_refusal(op, {"op": op, "file": "schedule.xlsx"}, False) is None
    assert cloud.download_refusal("export", ["not", "a", "dict"], False) is None  # dispatch answers 400 for it
    for op in ("export", "school_bundle"):
        assert cloud.download_refusal(op, {"op": op, "file": "schedule.xlsx"}, True) is None


def test_no_env_list_and_no_pinned_address_grant_the_engine(monkeypatch, access_docs):
    """Round 6: SUPER_ADMIN_EMAILS and the pinned Gmail address are gone. Only a row, or the owner doc, grants access."""
    monkeypatch.setenv("VERCEL", "1")
    monkeypatch.setenv("SUPER_ADMIN_EMAILS", "lead.admin@andrew.example.edu,someone@example.com")
    assert not hasattr(cloud, "_super_admins") and not hasattr(cloud, "_PINNED_SUPER_ADMINS") and not hasattr(cloud, "_emails")
    assert cloud.role_for("someone@example.com", True) is None
    assert cloud.role_for("lead.admin@andrew.example.edu", True) is None
    docs, _calls = access_docs
    docs["lead.admin@andrew.example.edu"] = "admin"
    cloud._no_access.clear()
    assert cloud.role_for("lead.admin@andrew.example.edu", True) == cloud.Access("admin", True)


@pytest.fixture
def token_claims(monkeypatch, access_docs):
    """verify_request with a stubbed Firebase verifier: returns the recorded call and the claims to hand back."""
    from firebase_admin import auth

    seen, claims = {}, {"uid": "u1", "email": "boss@example.edu", "email_verified": True}

    def verify(token, app=None, check_revoked=False, clock_skew_seconds=0):
        seen["check_revoked"] = check_revoked
        return dict(claims)

    monkeypatch.setattr(auth, "verify_id_token", verify)
    monkeypatch.setattr(cloud, "_app", lambda: None)
    docs, _calls = access_docs
    docs["boss@example.edu"] = "superadmin"  # a stored super admin row (round 6: no env list)
    monkeypatch.delenv("FIREBASE_AUTH_EMULATOR_HOST", raising=False)
    return seen, claims


def test_tokens_are_checked_for_revocation_and_shape(monkeypatch, token_claims):
    seen, claims = token_claims
    assert cloud.verify_request("Bearer t") == {"uid": "u1", "email": "boss@example.edu", "role": "superadmin",
                                                "download": True}
    assert seen["check_revoked"] is True  # a disabled or revoked user is refused at once, not when the token expires
    good = dict(claims)
    for bad in ({"email_verified": "false"}, {"email": ["boss@example.edu"]}):  # string "false" was truthy; list -> 500
        claims.update(bad)
        with pytest.raises(cloud.AuthError) as err:
            cloud.verify_request("Bearer t")
        assert err.value.status == 403
        claims.update(good)
    monkeypatch.setenv("FIREBASE_AUTH_EMULATOR_HOST", "127.0.0.1:9099")  # the emulator verifier skips exp
    for exp in (time.time() - 60, "never", None):
        claims["exp"] = exp
        with pytest.raises(cloud.AuthError) as err:
            cloud.verify_request("Bearer t")
        assert err.value.status == 401
    claims["exp"] = time.time() + 600
    assert cloud.verify_request("Bearer t")["email"] == "boss@example.edu"


def test_verify_request_marks_the_app_owner_for_the_chain(token_claims, access_docs):
    """Round 6 §3.1 (R6-21): the engine's chain entries carry `owner: true` for the App owner only; the answer for
    everyone else (a stored super admin row included) is unchanged, and the owner's Access still equals a super
    admin's."""
    _seen, claims = token_claims
    docs, _calls = access_docs
    assert "owner" not in cloud.verify_request("Bearer t")  # boss@example.edu: a stored superadmin row, not the owner
    docs["system/owner"] = {"email": "owner@example.edu", "uid": "u1", "googleSub": "sub-owner", "gen": 2}
    claims["email"] = "owner@example.edu"
    assert cloud.verify_request("Bearer t") == {"uid": "u1", "email": "owner@example.edu", "role": "superadmin",
                                                "download": True, "owner": True}
    assert cloud.OwnerAccess("superadmin", True) == cloud.Access("superadmin", True)
    assert cloud.OwnerAccess("superadmin", True).owner is True and cloud.Access("superadmin", True).owner is False
    cloud._no_access.clear()
    claims["uid"] = "u-recreated"  # the owner's address from a re-created account: not the owner, no flag
    with pytest.raises(cloud.AuthError):
        cloud.verify_request("Bearer t")


def test_the_engine_still_writes_nothing_but_the_chain():
    """cloud.py's promise (round 6): the only Firestore writes in the engine are audit_chain.py's create of an entry
    and set of the head, in its one transaction. No other module under scheduler/ or api/ writes."""
    from pathlib import Path

    root = Path(__file__).resolve().parents[1]
    writes = []
    for path in [*sorted((root / "scheduler").glob("*.py")), root / "api" / "engine.py"]:
        for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            if any(f".{verb}(" in line for verb in ("create", "set", "update", "delete", "add", "commit", "batch")) and \
                    ("transaction" in line or "document(" in line or "collection(" in line or "_firestore" in line):
                writes.append(f"{path.name}:{n}: {line.strip()}")
    assert writes == [
        "audit_chain.py:" + str(_line_of(root / "scheduler" / "audit_chain.py", "transaction.create(")) +
        ": transaction.create(store.collection(CHAIN_COLLECTION).document(seq_id(entry[\"seq\"])), entry)",
        "audit_chain.py:" + str(_line_of(root / "scheduler" / "audit_chain.py", "transaction.set(")) +
        ": transaction.set(head_ref, head)",
    ], writes
    assert "audit_chain" not in (root / "scheduler" / "webapi.py").read_text(encoding="utf-8"), "webapi stays pure"


def _line_of(path, needle: str) -> int:
    return next(n for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1) if needle in line)


def test_auth_emulator_without_firestore_emulator_is_refused(monkeypatch):
    """Unsigned emulator tokens must never meet real Firestore (the old `dev-local --cloud-firestore` mode)."""
    monkeypatch.delenv("VERCEL", raising=False)
    monkeypatch.setenv("FIREBASE_AUTH_EMULATOR_HOST", "127.0.0.1:9099")
    for value in ("", None):
        if value is None:
            monkeypatch.delenv("FIRESTORE_EMULATOR_HOST", raising=False)
        else:
            monkeypatch.setenv("FIRESTORE_EMULATOR_HOST", value)
        with pytest.raises(RuntimeError, match="without the Firestore emulator"):
            cloud._app()
    monkeypatch.setenv("FIRESTORE_EMULATOR_HOST", "127.0.0.1:8080")
    monkeypatch.setenv("VERCEL", "1")
    with pytest.raises(RuntimeError, match="Vercel"):
        cloud._app()


def test_emulator_mode_answers_loopback_hosts_only(monkeypatch):
    monkeypatch.setenv("FIREBASE_AUTH_EMULATOR_HOST", "127.0.0.1:9099")
    monkeypatch.setenv("FIRESTORE_EMULATOR_HOST", "127.0.0.1:8080")
    cloud.check_host("127.0.0.1:8000", "127.0.0.1:3000")  # through the next dev proxy
    cloud.check_host("localhost:8000")
    cloud.check_host("[::1]:8000")
    for host, forwarded in [("rebind.attacker.test:8000", None), ("127.0.0.1:8000", "evil.example:3000"), (None, None),
                            ("127.0.0.1", None)]:
        with pytest.raises(cloud.AuthError) as err:
            cloud.check_host(host, forwarded)
        assert err.value.status == 421
    monkeypatch.delenv("FIREBASE_AUTH_EMULATOR_HOST")
    monkeypatch.delenv("FIRESTORE_EMULATOR_HOST")
    cloud.check_host("cmu-scheduler.example.app", None)  # production: no emulator, no host rule


def test_access_lookup_gives_up_in_seconds_when_firestore_is_down(monkeypatch):
    """The client's default retry waits 300 s (past Vercel's 60 s limit); a bounded retry answers 403 in seconds."""
    monkeypatch.delenv("VERCEL", raising=False)
    monkeypatch.delenv("FIREBASE_AUTH_EMULATOR_HOST", raising=False)
    monkeypatch.setenv("FIRESTORE_EMULATOR_HOST", "127.0.0.1:1")  # nothing listens there
    monkeypatch.setenv("FIREBASE_PROJECT_ID", "demo-test")
    monkeypatch.setattr(cloud, "_access_cache", {})
    monkeypatch.setattr(cloud, "_no_access", {})
    monkeypatch.delenv("SUPER_ADMIN_EMAILS", raising=False)
    cloud._firestore.cache_clear()
    t0 = time.monotonic()
    try:
        with pytest.raises(cloud.AuthError) as err:
            cloud.role_for("x@example.edu", True)
    finally:
        cloud._firestore.cache_clear()
    assert err.value.status == 403 and time.monotonic() - t0 < 15 and "x@example.edu" not in cloud._no_access


def test_validate_caps_csv_rows_and_messages(payload):
    tall = b"andrew_id,program\n" + b"!,BIDA\n" * 60_000  # 420 KB: more rows than any real file
    payload["files"]["students"] = _file(tall, "students.csv")
    out = dispatch(payload)
    errors = [e for e in out["errors"] if e["file"] == "students"]
    assert not out["ok"] and len(errors) == 1 and "more than 50000 rows" in errors[0]["message"]
    assert len(json.dumps(out)) < 100_000
    payload["files"]["students"] = _file(b"andrew_id,program\n" + b"!,BIDA\n" * 5_000, "students.csv")
    errors = [e for e in dispatch(payload)["errors"] if e["file"] == "students"]
    assert len(errors) == 201 and errors[-1]["message"].startswith("and ") and errors[-1]["message"].endswith(" more")


def test_validate_reads_a_very_wide_csv_header_quickly(payload):
    wide = ",".join(f"c{i}" for i in range(300_000)).encode() + b"\n"  # 2 MB header: pandas alone takes ~15 s
    payload["files"]["students"] = _file(wide, "students.csv")
    t0 = time.monotonic()
    out = dispatch(payload)
    assert time.monotonic() - t0 < 10 and not out["ok"]
    report = next(r for r in out["reports"] if r["kind"] == "students")
    assert len(report["columns"]) <= 200


def test_missing_bearer_rejected():
    with pytest.raises(cloud.AuthError):
        cloud.verify_request(None)
    with pytest.raises(cloud.AuthError):
        cloud.verify_request("Basic abc")


def test_anonymized_id_pattern():
    """Browser pseudonymization must produce the IDs Next accepts in anonymized terms."""
    assert all(re.fullmatch(r"s[0-9a-f]{7}", pseudonym(a, "term secret")) for a in ("abc12", " ABC12 ", "zz9"))


def test_gender_column_is_dropped_as_pii(payload, sample_dir):
    students = pd.read_csv(sample_dir / "students.csv", keep_default_na=False)
    students["gender"] = "F"
    payload["files"]["students"] = _file(students.to_csv(index=False).encode(), "students.csv")
    out = dispatch(payload)
    assert out["ok"]
    assert all("gender" not in s for s in out["dataset"]["students"])
    report = next(r for r in out["reports"] if r["kind"] == "students")
    assert "gender" in report["dropped_pii"]


def test_gender_column_in_an_xlsx_upload_is_ignored_and_never_stored_or_exported(payload, sample_dir):
    """Erin dropped the rule: a Gender column (any header spelling) is ignored, not stored, and never exported."""
    import io

    from scheduler.exports import assignments_frame, schedule_workbook

    students = pd.read_csv(sample_dir / "students.csv", keep_default_na=False)
    students["Gender"] = "F"
    students["Sex"] = "M"
    buf = io.BytesIO()
    students.to_excel(buf, index=False)
    payload["files"]["students"] = _file(buf.getvalue(), "students.xlsx")
    out = dispatch(payload)
    assert out["ok"], out["errors"]
    assert all(set(s) == {"andrew_id", "program"} or "name" in s for s in out["dataset"]["students"])
    assert not any("gender" in json.dumps(s).lower() or "sex" in s for s in out["dataset"]["students"])
    report = next(r for r in out["reports"] if r["kind"] == "students")
    assert {"gender", "sex"} <= {c.lower() for c in report["dropped_pii"]}
    assert all(c["name"].lower() not in ("gender", "sex") for c in report["columns"])
    sch = dispatch({"op": "schedule", "dataset": out["dataset"], "settings": {}, "programs": [], "locks": "keep",
                    "assignments": [], "unplaced": []})
    from scheduler.webapi import dataset_from_json, schedule_from_json

    ds = dataset_from_json(out["dataset"])
    sched, _ = schedule_from_json(sch["assignments"], sch["unplaced"], ds)
    assert "gender" not in " ".join(assignments_frame(ds, sched).columns).lower()
    from openpyxl import load_workbook

    book = load_workbook(io.BytesIO(schedule_workbook(ds, sched)))
    cells = [str(c.value).lower() for ws in book.worksheets for row in ws.iter_rows() for c in row if c.value is not None]
    assert cells and not any(v in ("gender", "sex") for v in cells)


def test_exhausted_firestore_quota_is_503_with_plain_words(monkeypatch):
    """P0-1: the Spark daily quota is an outage until the reset, not 'something went wrong'."""
    from google.api_core import exceptions as gexc

    def exhausted(email):
        raise gexc.ResourceExhausted("Quota exceeded.")

    monkeypatch.setattr(cloud, "_read_access_doc", exhausted)
    monkeypatch.setattr(cloud, "_no_access", {})
    with pytest.raises(cloud.AuthError) as info:
        cloud.role_for("someone@andrew.cmu.edu", True)
    assert info.value.status == 503
    assert "midnight Pacific" in str(info.value)
    assert cloud.is_quota_error(gexc.ResourceExhausted("x")) and not cloud.is_quota_error(RuntimeError("down"))

    def down(email):
        raise RuntimeError("connection reset")

    monkeypatch.setattr(cloud, "_read_access_doc", down)
    with pytest.raises(cloud.AuthError) as info2:
        cloud.role_for("someone@andrew.cmu.edu", True)
    assert info2.value.status == 403  # fail closed, as before


def test_section_max_text_blank_or_range_is_unknown_never_zero(sample_dir, tmp_path):
    """B2.1: " 35 " is 35; blank, text and a range are 'max unknown' (0) with a row warning, and the row stays."""
    import pandas as pd

    df = pd.read_csv(sample_dir / "sections.csv")
    cap_col = next(c for c in df.columns if c.lower() in ("capacity", "room_capacity", "cap", "max_enrollment", "enrl_cap"))
    df[cap_col] = df[cap_col].astype(object)
    df.loc[0, cap_col] = " 35 "
    df.loc[1, cap_col] = "30-35"
    df.loc[2, cap_col] = "TBD"
    df.loc[3, cap_col] = ""
    df.to_csv(tmp_path / "sections.csv", index=False)
    body = {"op": "validate", "files": {k: _file((sample_dir / f"{k}.csv").read_bytes(), f"{k}.csv") for k in KINDS}}
    body["files"]["sections"] = _file((tmp_path / "sections.csv").read_bytes(), "sections.csv")
    out = dispatch(body)
    assert out["ok"], out["errors"]
    by_key = {f"{s['course']} {s['section']}": s for s in out["dataset"]["sections"]}
    keys = [f"{r['course']} {str(r['section']).upper()}" for r in df.head(4).to_dict('records')]
    assert by_key[keys[0]]["capacity"] == 35
    assert by_key[keys[1]]["capacity"] == 0 and by_key[keys[2]]["capacity"] == 0 and by_key[keys[3]]["capacity"] == 0
    warned = [w["message"] for w in out["warnings"] if "max unknown" in w["message"]]
    assert len(warned) == 2 and any("30-35" in w for w in warned)  # blank is unknown without a warning


@pytest.fixture
def dataset(payload):
    return dispatch(payload)["dataset"]


def test_old_gender_or_evening_settings_are_ignored(dataset):
    """B5: a term that stored the removed rule still runs; unknown settings keys are ignored."""
    from scheduler.webapi import settings_from_json

    s = settings_from_json({"seed": 3, "no_women_evening": True, "weight_evening": 5, "evening_rule": "off"})
    assert s.seed == 3 and not hasattr(s, "no_women_evening")
    out = dispatch({"op": "schedule", "dataset": dataset, "settings": {"no_women_evening": True, "seed": 1}})
    assert out["assignments"] and "no_women_evening" not in out["settings"]


def test_room_round_trips_and_shared_rooms_report_together(dataset):
    from scheduler.webapi import dataset_from_json, dataset_to_json

    secs = json.loads(json.dumps(dataset))["sections"]
    assert all("room" not in s for s in secs)  # old datasets: unchanged, same hash
    secs[0]["room"] = "HBH 1006"
    secs[1].update(room="HBH 1006", meetings=secs[0]["meetings"], mini=secs[0]["mini"])
    ds = dataset_from_json({**dataset, "sections": secs})
    back = dataset_to_json(ds)["sections"]
    assert back[0]["room"] == "HBH 1006" and "room" not in back[2]
    out = dispatch({"op": "report", "dataset": {**dataset, "sections": secs}, "assignments": [], "unplaced": []})
    rows = {r["key"]: r for r in out["section_report"]}
    k0, k1 = f"{secs[0]['course']} {secs[0]['section']}", f"{secs[1]['course']} {secs[1]['section']}"
    assert rows[k0]["shared_with"] == k1 and rows[k1]["shared_with"] == k0
    assert rows[k0]["group_load"] == rows[k0]["total_load"] + rows[k1]["total_load"]


def test_advisors_never_reach_the_engine(monkeypatch, access_docs):
    """Brief 4: an advisor row (role "advisor", scoped to programs and terms in Next) must not open the engine, which
    has no program filter: the engine only answers super admins and listed .edu admins/editors."""
    docs, _calls = access_docs
    docs["ann@school.edu"] = "advisor"
    assert cloud.role_for("ann@school.edu", True) is None
    with pytest.raises(cloud.AuthError) as err:
        cloud.check_email("ann@school.edu", True)
    assert err.value.status == 403
    docs["lead@school.edu"] = "editor"  # staff are unaffected
    assert cloud.check_email("lead@school.edu", True) == ("lead@school.edu", cloud.Access("editor", True))


# ---- round 8: W15 the file is named in every refusal; room_capacity and track travel in the dataset JSON ----

OLE_MAGIC = bytes.fromhex("d0cf11e0a1b11ae1")  # a Compound File: an old .xls or a password-protected workbook


def test_decode_file_names_the_file_and_spots_an_old_or_protected_workbook(payload):
    payload["files"]["sections"] = _file(OLE_MAGIC + b"\0" * 64, "Conflict Sheets.xlsx")
    with pytest.raises(PayloadError, match=r"^Conflict Sheets\.xlsx: this file is password-protected or an old \.xls; "
                                            r"remove the password or save it as \.xlsx$"):
        dispatch(payload)
    payload["files"]["sections"] = _file(OLE_MAGIC + b"\0" * 64, "old book.xls")  # same bytes under the old name
    with pytest.raises(PayloadError, match=r"^old book\.xls: this file is password-protected or an old \.xls"):
        dispatch(payload)
    payload["files"]["sections"] = _file(b"course,section\n", "sections.xlsx")
    with pytest.raises(PayloadError, match=r"^sections\.xlsx: this isn't a real Excel file; save it as \.xlsx and try again$"):
        dispatch(payload)
    payload["files"]["sections"] = _file(b"", "sections.xlsx")
    with pytest.raises(PayloadError, match=r"^sections\.xlsx: this file is empty$"):
        dispatch(payload)
    payload["files"]["sections"] = {"name": "sections.csv", "data": "%%%not base64"}
    with pytest.raises(PayloadError, match=r"^sections\.csv: file 'sections' is not valid base64$"):
        dispatch(payload)
    payload["files"]["sections"] = _file(b"x", "sections.pdf")
    with pytest.raises(PayloadError, match=r"^sections\.pdf: file 'sections' must be \.csv or \.xlsx$"):
        dispatch(payload)
    # the school workbooks go through the same door
    with pytest.raises(PayloadError, match=r"^Master sheet\.xlsx: this file is password-protected or an old \.xls"):
        dispatch({"op": "school_bundle", "files": {"master_sheet": _file(OLE_MAGIC + b"\0" * 64, "Master sheet.xlsx")}})


def test_room_capacity_and_track_round_trip_in_the_dataset_json(dataset):
    from scheduler.webapi import dataset_from_json, dataset_to_json

    data = json.loads(json.dumps(dataset))
    assert all("room_capacity" not in s for s in data["sections"]) and all("track" not in s for s in data["students"])
    data["sections"][0]["room_capacity"] = 63
    data["students"][0]["track"] = "MISM-X"
    ds = dataset_from_json(data)
    key = f"{data['sections'][0]['course']} {data['sections'][0]['section']}"
    assert ds.sections[key].room_capacity == 63 and ds.students[data["students"][0]["andrew_id"]].track == "MISM-X"
    back = dataset_to_json(ds)
    assert back == data  # the hash of a dataset with these fields is stable
    assert back["sections"][0]["room_capacity"] == 63 and "room_capacity" not in back["sections"][1]
    assert back["students"][0]["track"] == "MISM-X" and "track" not in back["students"][1]
    for bad in ({"room_capacity": "63"}, {"room_capacity": -1}, {"room_capacity": 2.5}):
        broken = json.loads(json.dumps(data))
        broken["sections"][0].update(bad)
        with pytest.raises(PayloadError, match="not a valid dataset"):
            dataset_from_json(broken)
    broken = json.loads(json.dumps(data))
    broken["students"][0]["track"] = "x" * 41
    with pytest.raises(PayloadError, match="not a valid dataset"):
        dataset_from_json(broken)
    zero = json.loads(json.dumps(data))
    zero["sections"][0]["room_capacity"] = 0  # unknown: written back without the key, like an old dataset
    assert "room_capacity" not in dataset_to_json(dataset_from_json(zero))["sections"][0]


RUN_META = {"term": "Fall 2027", "number": 3, "status": "draft", "practice": False, "data_mode": "test"}


@pytest.mark.parametrize("mode", [None, "", "rehearsal", "TEST", 7, ["test"], {"x": 1}])
def test_run_meta_reads_an_unknown_or_missing_data_mode_as_real(mode):
    """Round 9 (QA D4): a term written by an older or newer build can carry a mode this engine doesn't know; it reads as
    real data (no stamp, no file prefix) instead of refusing the export."""
    run = {**RUN_META, "data_mode": mode}
    assert _run_meta(run)["data_mode"] == "real"
    missing = {k: v for k, v in RUN_META.items() if k != "data_mode"}
    assert _run_meta(missing) == {**missing, "data_mode": "real"}
    for known in ("synthetic", "anonymized", "real", "test"):
        assert _run_meta({**RUN_META, "data_mode": known})["data_mode"] == known


@pytest.mark.parametrize("change,message", [
    ({"term": ""}, r"^'run\.term' must be the term's name$"),
    ({"term": 5}, r"^'run\.term' must be the term's name$"),
    ({"number": "3"}, r"^'run\.number' must be a whole number$"),
    ({"number": True}, r"^'run\.number' must be a whole number$"),
    ({"number": 2.5}, r"^'run\.number' must be a whole number$"),
    ({"status": "done"}, r"^'run\.status' must be one of draft, final, test$"),
    ({"practice": "no"}, r"^'run\.practice' must be true or false$"),
])
def test_run_meta_names_the_field_it_rejects(change, message):
    """Round 9 (QA D4): the error says which field of 'run' is wrong, not the whole shape."""
    with pytest.raises(PayloadError, match=message):
        _run_meta({**RUN_META, **change})
    with pytest.raises(PayloadError, match=r"^'run' must be \{term, number, status, practice, data_mode\}$"):
        _run_meta(None)


def test_run_meta_takes_an_optional_version_and_names_a_bad_one():
    """Round 10 (F5): `run.version` is the version's number; an older browser sends none and the stamps read as
    before. A bad one is named, like every other field of 'run'."""
    assert _run_meta({**RUN_META, "version": 5})["version"] == 5
    assert "version" not in _run_meta(RUN_META)
    assert _run_meta({**RUN_META, "version": None})["version"] is None
    for bad in (0, -1, 2.5, "5", True, [5]):
        with pytest.raises(PayloadError, match=r"^'run\.version' must be a whole number from 1$"):
            _run_meta({**RUN_META, "version": bad})


def _sheets(file: dict) -> dict:
    """Every sheet's cell values, by sheet name."""
    import io

    from openpyxl import load_workbook

    wb = load_workbook(io.BytesIO(base64.b64decode(file["data"])))
    return {ws.title: [list(row) for row in ws.iter_rows(values_only=True)] for ws in wb.worksheets}


def test_every_file_names_its_version_in_the_cover_and_stamp_lines_only(dataset):
    """Round 10 (F5): with `run.version` the stamp reads "DRAFT · Run #3 v5" and the Cover's first line
    "Fall 2027 · Run #3 v5 (draft)" (or "(final)"). The meeting's template-integrity rule: the version goes in the
    Cover only, never in a new column, so every other sheet is the same cell for cell as a file without it."""
    sch = dispatch({"op": "schedule", "dataset": dataset, "settings": {"seed": 1}})
    program = dataset["programs"][0]["name"]
    section = sch["assignments"][0][2]  # [andrew_id, course, section key, locked]
    body = {"op": "export", "dataset": dataset, "assignments": sch["assignments"], "unplaced": sch["unplaced"],
            "settings": {}, "run": {**RUN_META, "version": 5}}
    files = [("schedule.xlsx", {}), ("assignments.xlsx", {}), ("s3_rosters.xlsx", {}), ("section_capacity.xlsx", {}),
             ("conflict_sheets.xlsx", {}), ("cheat_sheet.xlsx", {"program": program}),
             (f"advisor_{program}.xlsx", {}), ("section_roster.xlsx", {"section": section})]
    for name, extra in files:
        with_version = _sheets(dispatch({**body, "file": name, **extra})["file"])
        without = _sheets(dispatch({**body, "run": RUN_META, "file": name, **extra})["file"])
        cover = [row[0] for row in with_version["Cover"] if row and row[0] is not None]
        assert cover[:3] == ["Fall 2027 · Run #3 v5 (draft)", "DRAFT · Run #3 v5", "TEST DATA"], (name, cover)
        old = [row[0] for row in without["Cover"] if row and row[0] is not None]
        assert old[:2] == ["Fall 2027 · Run #3 (draft)", "DRAFT · Run #3"], (name, old)  # no version sent: as before
        assert list(with_version) == list(without), name  # no new sheet
        for sheet in with_version:
            if sheet != "Cover":
                assert with_version[sheet] == without[sheet], (name, sheet)  # no new column, no changed cell
                assert not any("v5" in str(cell) for row in with_version[sheet] for cell in row if cell), (name, sheet)
    # a final test-data file says FINAL on its Cover with the version; a real FINAL file still has no Cover at all
    final = _sheets(dispatch({**body, "file": "schedule.xlsx", "run": {**RUN_META, "version": 5, "status": "final"}})["file"])
    assert [row[0] for row in final["Cover"] if row and row[0]] == ["Fall 2027 · Run #3 v5 (final)", "TEST DATA"]
    real = _sheets(dispatch({**body, "file": "schedule.xlsx",
                             "run": {**RUN_META, "version": 5, "status": "final", "data_mode": "real"}})["file"])
    assert "Cover" not in real
    # the download name is unchanged (run3, no version); the chain entry's details name the version it was stamped with
    events = []
    out = dispatch({**body, "file": "schedule.xlsx"}, before_file=events.append)
    assert out["file"]["name"] == "TEST_schedule_Fall_2027_run3.xlsx"
    assert events[0]["details"] == {"op": "export", "file": "schedule.xlsx", "program": None, "term": "Fall 2027",
                                    "run": 3, "status": "draft", "version": 5}



# ---------- Ask reads a Room capacity workbook (op room_sheet, 2026-10-30) ----------
def test_room_sheet_reads_the_rooms_and_hands_back_no_file():
    from scheduler.school_synth import master_sheet_bytes, room_capacity_bytes
    from scheduler.webapi import FILE_OPS

    out = dispatch({"op": "room_sheet", "file": _file(room_capacity_bytes(), "Room capacity.xlsx")})
    assert out["rooms"] and out["errors"] == []
    assert all(isinstance(r["room"], str) and isinstance(r["seats"], int) and r["seats"] > 0 for r in out["rooms"])
    # read-only: not a file op, so no download gate and no data.export entry (a viewer may read it)
    assert "room_sheet" not in FILE_OPS
    assert cloud.download_refusal("room_sheet", {"op": "room_sheet"}, False) is None
    # a Master sheet in the slot: one plain error, no rows
    bad = dispatch({"op": "room_sheet", "file": _file(master_sheet_bytes(), "Master sheet.xlsx")})
    assert bad["rooms"] == [] and "looks like the Master sheet" in bad["errors"][0]
    # a CSV, or anything that isn't a workbook: a plain error, never a crash
    csv = dispatch({"op": "room_sheet", "file": _file(b"room,seats\nA,1\n", "r.csv")})
    assert csv["rooms"] == [] and "not an Excel workbook" in csv["errors"][0]
    # _decode_file's guards: the 3 MB limit, the magic check, a missing file
    with pytest.raises(PayloadError, match="larger than 3 MB"):
        dispatch({"op": "room_sheet", "file": _file(b"PK" + b"\0" * (3 * 1024 * 1024), "big.xlsx")})
    with pytest.raises(PayloadError, match="isn't a real Excel file"):
        dispatch({"op": "room_sheet", "file": _file(b"hello", "r.xlsx")})
    with pytest.raises(PayloadError, match="must be an object"):
        dispatch({"op": "room_sheet"})


def test_validate_marks_a_tba_line_with_what_it_is_about(payload, sample_dir):
    """2026-11-20: a check note about one section's inventory carries `about` (src/lib/warning-fold.ts folds it when
    no program uses the class); every other line has none, and the message and counts are as before."""
    df = pd.read_csv(sample_dir / "sections.csv", dtype=str, keep_default_na=False)
    extra = df.iloc[[0]].copy()
    extra["course"], extra["section"], extra["days"] = "90-700", "A", "TBA"
    for col in ("start", "end", "time"):
        if col in extra.columns:
            extra[col] = ""
    payload["files"]["sections"] = _file(pd.concat([df, extra]).to_csv(index=False).encode(), "sections.csv")
    out = dispatch(payload)
    assert out["ok"], out["errors"]
    tba = [w for w in out["warnings"] if "90-700 A has no meeting time yet (TBA)" in w["message"]]
    assert len(tba) == 1 and tba[0]["row"] is not None
    assert tba[0]["message"].startswith("90-700 A has no meeting time yet")  # the 'sections row N:' prefix is off
    assert tba[0]["about"] == {"kind": "tba", "section": "90-700 A"}
    assert all("about" not in w for w in out["warnings"] if w is not tba[0])
