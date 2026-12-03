"""Independent check (V1) of "wrong file in a slot" handling in the school import (round 8: QA W01-W16, U16, U22).

Builds every input in code (synthetic only: no files read, no real people; sentinel strings stand in for whatever a
real cell might hold) and sends each one through the `school_bundle` op, then prints one PASS/FAIL line per case with
counts. The matrix (36 cases + 5 controls + 1 reachability probe):

  W01-W12  each of the four slots holding each of the other three workbooks (plausible copies with sentinel cells)
  S01-S12  the same with the engine's own synthetic workbooks (school_synth.workbooks_as_bytes)
  C01-C04  a CSV renamed to .xlsx in each slot          C05-C08  a CSV (named .csv) in each xlsx slot
  O01-O04  an OLE stub (D0 CF 11 E0: old .xls / password-protected) in each slot
  H01-H04  the right workbook with every tab hidden    H05-H08  its usable tabs hidden next to an empty visible one
  M01      all four right files at once -> clean        M02      three right + one wrong -> only that slot errors
  R01-R04  each sentinel workbook alone in its own slot -> clean (control)

For every refusal: an error (or error-level warning group) exists that names the slot label (or the file) and, where
the file is a workbook, the tabs found; the sentinel strings planted in the wrong file appear nowhere in the whole
JSON answer; nothing of the file became data.

Transport: the op is called in-process through `scheduler.webapi.dispatch` (the same code the running devserver
imports from this checkout). Set ENGINE_ID_TOKEN=<Auth-emulator ID token> to POST to http://127.0.0.1:8000/api/engine
instead; that is off by default because every HTTP `school_bundle` call appends a data.export entry to the shared
audit chain in Firestore. An authless HTTP probe (expect 401) is always made so the served build is known to be up.

Run from the repository root:

    .venv/bin/python -I scripts/verify/wrong_files.py

Exit status is 1 when any case fails. Prints counts and message text only (synthetic cells, no names or IDs).
"""
from __future__ import annotations

import base64
import io
import json
import os
import re
import sys
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))  # -I leaves the script dir and cwd off sys.path

from openpyxl import Workbook  # noqa: E402

from scheduler.school_bundle import SCHOOL_FILE_LABELS  # noqa: E402
from scheduler.school_synth import workbooks_as_bytes  # noqa: E402
from scheduler.webapi import OLE_MAGIC, PayloadError, dispatch  # noqa: E402

ENGINE_URL = "http://127.0.0.1:8000/api/engine"
SLOTS = ("master_sheet", "conflict_sheets", "curriculum_map", "room_capacity")
SENTINEL_PREFIX = "ZZSENTINEL_"
FAILS: list[str] = []
EXAMPLES: dict[str, str] = {}  # one exact message per case type, printed at the end


def report(case: str, ok: bool, detail: str) -> None:
    print(f"CASE {case} {'PASS' if ok else 'FAIL'}: {detail}")
    if not ok:
        FAILS.append(case)


# ---- inputs ------------------------------------------------------------------------------------------------------
def _xlsx(sheets: dict[str, list[list]], hidden: dict[str, str] | None = None) -> bytes:
    """``hidden``: sheet name -> "hidden" / "veryHidden" (at least one sheet must stay visible for openpyxl)."""
    wb = Workbook()
    first = True
    for name, rows in sheets.items():
        ws = wb.active if first else wb.create_sheet(name)
        if first:
            ws.title = name
            first = False
        for row in rows:
            ws.append(row)
        if hidden and name in hidden:
            ws.sheet_state = hidden[name]
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def hide_every_tab(raw: bytes) -> bytes:
    """Excel and openpyxl refuse to save a workbook with no visible tab; another tool could still write one. Mark every
    <sheet> in xl/workbook.xml hidden."""
    src = zipfile.ZipFile(io.BytesIO(raw))
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for item in src.infolist():
            data = src.read(item.filename)
            if item.filename == "xl/workbook.xml":
                def fix(m: re.Match) -> str:
                    tag = re.sub(r'\s+state="[^"]*"', "", m.group(0))
                    return tag.replace("<sheet ", '<sheet state="hidden" ', 1)
                data = re.sub(r"<sheet\b[^>]*>", fix, data.decode()).encode()
            z.writestr(item, data)
    return out.getvalue()


def sentinel_sheets(kind: str, tag: str | None = None) -> dict[str, list[list]]:
    """A plausible copy of each school workbook with sentinel cells where a real file carries data (a name, a note, a
    room, a course title, a program code). The sentinel base is ZZSENTINEL_<tag> (tag defaults to the kind)."""
    base = SENTINEL_PREFIX + (tag or kind)
    name, note, room, title, code = (f"{base}_NAME", f"{base}_NOTE", f"{base}-ROOM 9901", f"{base}_TITLE", f"{base}CODE")
    if kind == "master_sheet":
        return {
            "courses": [
                ["Course", "Units (Course)", "Long Title", "New enrollment", "Actual Enrollment", "Maximum Enrollment",
                 "over/under", "room\nCapacity", "enrolled", "", "Day", "Begin Time", "End Time", "Building Id", "Room Number"],
                ["95703 A", 12, title, 0, 8, 50, 42, 63, 8, "", "MW", "11:00AM", "12:20PM", "HBH", 1002],
                ["95703 B", 12, title, 0, 8, 50, 42, 63, 8, "", "TR", "11:00AM", "12:20PM", room, ""],
            ],
            "Students": [
                ["Andrew ID", "Last", "First", "Degree Program Track Code", "95-703"],
                ["test001", name, name, code, "95703 A"],
                ["test002", name, name, "MISMBI", "95703 B"],
            ],
            "90711 exemptions": [["Andrew ID", "Last", "First", "Degree Program Track Code", "exempt/placement"],
                                 ["test001", name, name, code, note]],
        }
    if kind == "conflict_sheets":
        header = ["", "Course No", "Section", "Course Title", "Units", "Day", "Begin Time", "End Time",
                  "Review Day", "Review Begin Time", "Review End Time"]
        return {
            "MISM": [header,
                     [note, "95-703", "A", title, 12, "MW", "11:00AM", "12:20PM", "", "", ""],
                     ["", "", "", note, "", "", "", "", "", "", ""]],
            "BIDA": [header, [note, "95-891", "A", title, 12, "TR", "02:00PM", "03:20PM", "F", "9:00AM", "10:20AM"]],
        }
    if kind == "curriculum_map":
        return {"Sheet1": [
            [f"*This curriculum map applies to students starting at Heinz in F26. {note}"],
            [None, "Fall 1"],
            ["MISM", f"Python (95-896) {title}"],
            [None, f"Database (95-703) {name}"],
            ["BIDA", "Statistics (95-796)"],
        ]}
    if kind == "room_capacity":
        return {"Sheet1": [
            ["OLD\nNumber", "Room Number", "Capacity"],
            ["NEW", room, 63],
            [name, "HBH 1004", 30],
        ]}
    raise AssertionError(kind)


def sentinel_workbook(kind: str, tag: str | None = None) -> bytes:
    return _xlsx(sentinel_sheets(kind, tag))


def hidden_only_workbook(kind: str) -> bytes:
    return hide_every_tab(sentinel_workbook(kind))


def hidden_plus_cover_workbook(kind: str) -> bytes:
    """The realistic shape (Excel keeps one tab visible): the usable tabs hidden next to an empty visible Cover tab."""
    sheets = {"Cover": [[]], **sentinel_sheets(kind)}
    hidden = {name: ("veryHidden" if i % 2 else "hidden") for i, name in enumerate(sentinel_sheets(kind))}
    return _xlsx(sheets, hidden)


def csv_bytes(slot: str) -> bytes:
    return f"course,section,note\n95-703,A,{SENTINEL_PREFIX}csv_{slot}\n".encode()


def ole_bytes(slot: str) -> bytes:
    body = OLE_MAGIC + b"\x00" * 8 + f"{SENTINEL_PREFIX}ole_{slot}".encode()
    return body + b"\x00" * (1024 - len(body))


# ---- transport ---------------------------------------------------------------------------------------------------
def body_for(files: dict[str, tuple[str, bytes]], **extra) -> dict:
    return {"op": "school_bundle",
            "files": {slot: {"name": name, "data": base64.b64encode(raw).decode()} for slot, (name, raw) in files.items()},
            **extra}


def _no_proxy_opener() -> urllib.request.OpenerDirector:
    return urllib.request.build_opener(urllib.request.ProxyHandler({}))  # the outbound proxy breaks localhost


def call(body: dict) -> tuple[int, dict]:
    """(status, json) as the HTTP handler would answer: 200 + result, or 400 + {"error"} for a PayloadError."""
    token = os.environ.get("ENGINE_ID_TOKEN")
    if token:
        req = urllib.request.Request(ENGINE_URL, data=json.dumps(body).encode(), method="POST",
                                     headers={"content-type": "application/json", "authorization": f"Bearer {token}"})
        try:
            with _no_proxy_opener().open(req, timeout=120) as resp:
                return resp.status, json.loads(resp.read())
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read() or b"{}")
    try:
        return 200, dispatch(body)
    except PayloadError as exc:
        return 400, {"error": str(exc)}


def probe_engine() -> None:
    """The served build is up and refuses a request without a token (nothing is written)."""
    req = urllib.request.Request(ENGINE_URL, data=json.dumps({"op": "ping"}).encode(), method="POST",
                                 headers={"content-type": "application/json"})
    try:
        with _no_proxy_opener().open(req, timeout=10) as resp:
            status, text = resp.status, resp.read().decode()
    except urllib.error.HTTPError as exc:
        status, text = exc.code, exc.read().decode()
    except (urllib.error.URLError, OSError) as exc:
        report("P01 engine reachable at 127.0.0.1:8000 (authless probe)", False, f"no answer: {type(exc).__name__}")
        return
    ok = status == 401 and "error" in text
    mode = "HTTP with ENGINE_ID_TOKEN" if os.environ.get("ENGINE_ID_TOKEN") else "in-process dispatch()"
    report("P01 engine reachable at 127.0.0.1:8000 (authless probe)", ok, f"status={status} json_error={'error' in text}; "
           f"matrix transport: {mode}")


# ---- assertions --------------------------------------------------------------------------------------------------
def error_groups(res: dict) -> list[dict]:
    return [g for g in res.get("warning_groups", []) if g.get("level") == "error"]


def sentinel_hits(res: dict, base: str = SENTINEL_PREFIX) -> int:
    return json.dumps(res).count(base)


def data_rows(res: dict) -> int:
    n = 0
    for key in ("sections_csv", "programs_csv", "rooms_csv", "students_csv", "exemptions_csv"):
        text = res.get(key) or ""
        n += max(0, len(text.strip().splitlines()) - 1)
    return n


def visible_tabs(kind: str) -> list[str]:
    return list(sentinel_sheets(kind))


def check_wrong_workbook(case: str, slot: str, wrong_tabs: list[str], status: int, res: dict,
                         sentinel_base: str, extra_forbidden: tuple[str, ...] = ()) -> None:
    label = SCHOOL_FILE_LABELS[slot]
    errors = res.get("errors", [])
    slot_errors = [e for e in errors if e.startswith(label) and "right workbook for this slot" in e]
    tabs_named = sum(1 for t in wrong_tabs if slot_errors and t in slot_errors[0])
    groups = error_groups(res)
    hits = sentinel_hits(res, sentinel_base) + sum(json.dumps(res).count(s) for s in extra_forbidden)
    rows = data_rows(res)
    ok = (status == 200 and len(slot_errors) >= 1 and "tabs:" in slot_errors[0] and tabs_named == len(wrong_tabs)
          and len(groups) >= 1 and hits == 0 and rows == 0
          and res.get("tabs_found", {}).get(slot) == wrong_tabs and res.get("ok") is False)
    EXAMPLES.setdefault(case.split()[0][0], slot_errors[0] if slot_errors else (errors[0] if errors else "<no error>"))
    report(case, ok, f"status={status} errors={len(errors)} slot_errors={len(slot_errors)} error_groups={len(groups)} "
                     f"tabs_named={tabs_named}/{len(wrong_tabs)} sentinel_hits={hits} data_rows={rows}")


def check_refused_file(case: str, slot: str, fname: str, status: int, res: dict, must_say: tuple[str, ...]) -> None:
    """A 400 whose message names the file and says what to do; the file's bytes never echoed."""
    msg = str(res.get("error", ""))
    said = [s for s in must_say if s.lower() in msg.lower()]
    hits = sentinel_hits(res)
    ok = status == 400 and fname in msg and len(said) == len(must_say) and hits == 0
    EXAMPLES.setdefault(case[0], msg or "<no error>")
    report(case, ok, f"status={status} names_file={fname in msg} says={len(said)}/{len(must_say)} sentinel_hits={hits}")


def check_hidden(case: str, slot: str, kind: str, status: int, res: dict, visible_left: list[str]) -> None:
    label = SCHOOL_FILE_LABELS[slot]
    real_tabs = visible_tabs(kind)
    warnings = res.get("warnings", [])
    hidden_warn = [w for w in warnings if w.startswith(label) and "hidden tab(s) skipped" in w]
    hidden_named = sum(1 for t in real_tabs if hidden_warn and t in hidden_warn[0])
    errors = res.get("errors", [])
    slot_errors = [e for e in errors if e.startswith(label)]
    groups = error_groups(res)
    hits = sentinel_hits(res)
    rows = data_rows(res)
    ok = (status == 200 and len(hidden_warn) == 1 and hidden_named == len(real_tabs)
          and res.get("hidden_tabs", {}).get(slot) == real_tabs and res.get("tabs_found", {}).get(slot) == visible_left
          and len(slot_errors) >= 1 and len(groups) >= 1 and hits == 0 and rows == 0 and res.get("ok") is False)
    EXAMPLES.setdefault(case[0], (hidden_warn[0] + "  ||  " if hidden_warn else "<no hidden warning>  ||  ")
                        + (slot_errors[0] if slot_errors else "<no slot error>"))
    report(case, ok, f"status={status} hidden_warnings={len(hidden_warn)} hidden_named={hidden_named}/{len(real_tabs)} "
                     f"slot_errors={len(slot_errors)} errors={len(errors)} error_groups={len(groups)} sentinel_hits={hits} "
                     f"data_rows={rows}")


def check_clean(case: str, status: int, res: dict, expect_rows_from: tuple[str, ...]) -> None:
    groups = error_groups(res)
    errors = res.get("errors", [])
    summary = res.get("summary", {})
    counts = {k: summary.get(k) for k in expect_rows_from}
    ok = status == 200 and res.get("ok") is True and not errors and not groups and all((counts[k] or 0) > 0 for k in counts)
    report(case, ok, f"status={status} ok={res.get('ok')} errors={len(errors)} error_groups={len(groups)} "
                     f"warning_groups={len(res.get('warning_groups', []))} counts={counts}")


# ---- the matrix --------------------------------------------------------------------------------------------------
def main() -> int:
    probe_engine()

    # W: each slot holding each of the other three sentinel workbooks (12)
    n = 0
    for slot in SLOTS:
        for wrong in SLOTS:
            if wrong == slot:
                continue
            n += 1
            status, res = call(body_for({slot: (f"upload_{n:02d}.xlsx", sentinel_workbook(wrong))}))
            check_wrong_workbook(f"W{n:02d} {slot} <- {wrong}", slot, visible_tabs(wrong), status, res,
                                 SENTINEL_PREFIX + wrong)

    # S: the engine's own synthetic workbooks in the wrong slots (12); their fake names must not surface either
    synth = workbooks_as_bytes(n_students=4)
    n = 0
    for slot in SLOTS:
        for wrong in SLOTS:
            if wrong == slot:
                continue
            n += 1
            status, res = call(body_for({slot: (f"synthetic_{n:02d}.xlsx", synth[wrong])}))
            label = SCHOOL_FILE_LABELS[slot]
            errors = res.get("errors", [])
            slot_errors = [e for e in errors if e.startswith(label) and "right workbook for this slot" in e]
            groups = error_groups(res)
            leaks = json.dumps(res).count("Test Student") + json.dumps(res).count("Test 0")
            rows = data_rows(res)
            ok = (status == 200 and len(slot_errors) >= 1 and "tabs:" in slot_errors[0] and len(groups) >= 1
                  and leaks == 0 and rows == 0 and res.get("ok") is False)
            report(f"S{n:02d} {slot} <- synthetic {wrong}", ok,
                   f"status={status} errors={len(errors)} slot_errors={len(slot_errors)} error_groups={len(groups)} "
                   f"fake_name_hits={leaks} data_rows={rows}")

    # C: a CSV renamed .xlsx (4), then a CSV named .csv in an xlsx slot (4)
    for i, slot in enumerate(SLOTS, 1):
        fname = f"renamed_{slot}.xlsx"
        status, res = call(body_for({slot: (fname, csv_bytes(slot))}))
        check_refused_file(f"C{i:02d} {slot} <- CSV renamed .xlsx", slot, fname, status, res,
                           ("Excel", ".xlsx"))
    for i, slot in enumerate(SLOTS, 5):
        status, res = call(body_for({slot: (f"table_{slot}.csv", csv_bytes(slot))}))
        label = SCHOOL_FILE_LABELS[slot]
        errors = res.get("errors", [])
        slot_errors = [e for e in errors if e.startswith(label) and "not an Excel workbook" in e]
        groups = error_groups(res)
        hits = sentinel_hits(res)
        rows = data_rows(res)
        ok = (status == 200 and len(slot_errors) == 1 and len(groups) >= 1 and hits == 0 and rows == 0
              and slot not in res.get("tabs_found", {}) and res.get("ok") is False)
        EXAMPLES.setdefault("c", slot_errors[0] if slot_errors else (errors[0] if errors else "<no error>"))
        report(f"C{i:02d} {slot} <- CSV named .csv", ok,
               f"status={status} errors={len(errors)} slot_errors={len(slot_errors)} error_groups={len(groups)} "
               f"sentinel_hits={hits} data_rows={rows}")

    # O: an OLE stub (old .xls / password-protected) in each slot (4)
    for i, slot in enumerate(SLOTS, 1):
        fname = f"locked_{slot}.xlsx"
        status, res = call(body_for({slot: (fname, ole_bytes(slot))}))
        check_refused_file(f"O{i:02d} {slot} <- OLE stub", slot, fname, status, res,
                           ("password-protected", "old .xls", "save it as .xlsx"))

    # H: the right workbook with every tab hidden (4), then its usable tabs hidden next to an empty visible one (4)
    for i, slot in enumerate(SLOTS, 1):
        status, res = call(body_for({slot: (f"allhidden_{slot}.xlsx", hidden_only_workbook(slot))}))
        check_hidden(f"H{i:02d} {slot} <- every tab hidden", slot, slot, status, res, visible_left=[])
    for i, slot in enumerate(SLOTS, 5):
        status, res = call(body_for({slot: (f"hiddenplus_{slot}.xlsx", hidden_plus_cover_workbook(slot))}))
        check_hidden(f"H{i:02d} {slot} <- usable tabs hidden + empty Cover", slot, slot, status, res, visible_left=["Cover"])

    # M01: all four right files at once -> clean
    right = {slot: (f"{slot}.xlsx", sentinel_workbook(slot)) for slot in SLOTS}
    status, res = call(body_for(right))
    check_clean("M01 all four right files", status, res, ("sections", "program_core_rows", "students", "rooms"))

    # M02: three right + the Master slot holding a Conflict Sheets copy (its own sentinel tag) -> only that slot errors
    drop = dict(right)
    drop["master_sheet"] = ("master_sheet.xlsx", sentinel_workbook("conflict_sheets", tag="WRONGDROP"))
    status, res = call(body_for(drop))
    errors = res.get("errors", [])
    labels_in_errors = sorted({lab for lab in SCHOOL_FILE_LABELS.values() if any(e.startswith(lab) for e in errors)})
    master_errors = [e for e in errors if e.startswith("Master sheet") and "right workbook for this slot" in e]
    groups = error_groups(res)
    hits = sentinel_hits(res, SENTINEL_PREFIX + "WRONGDROP")
    summary = res.get("summary", {})
    others_parsed = all((summary.get(k) or 0) > 0 for k in ("sections", "program_core_rows", "rooms"))
    ok = (status == 200 and res.get("ok") is False and labels_in_errors == ["Master sheet"] and len(master_errors) >= 1
          and len(groups) >= 1 and hits == 0 and others_parsed and (summary.get("students") or 0) == 0)
    EXAMPLES.setdefault("M", master_errors[0] if master_errors else (errors[0] if errors else "<no error>"))
    report("M02 three right + Master slot <- Conflict Sheets", ok,
           f"status={status} errors={len(errors)} slots_named_in_errors={labels_in_errors} master_errors={len(master_errors)} "
           f"error_groups={len(groups)} wrong_file_sentinel_hits={hits} sections={summary.get('sections')} "
           f"cores={summary.get('program_core_rows')} rooms={summary.get('rooms')} students={summary.get('students')}")

    # R: each sentinel workbook alone in its own slot -> no error-level group (control)
    expect = {"master_sheet": ("students",), "conflict_sheets": ("sections",), "curriculum_map": ("program_core_rows",),
              "room_capacity": ("rooms",)}
    for i, slot in enumerate(SLOTS, 1):
        status, res = call(body_for({slot: right[slot]}))
        check_clean(f"R{i:02d} {slot} <- the right file alone", status, res, expect[slot])

    print("\nOne exact message per case type (synthetic cells only):")
    for key, label in (("W", "W wrong workbook"), ("C", "C CSV renamed .xlsx"), ("c", "C CSV named .csv"),
                       ("O", "O OLE stub"), ("H", "H hidden tabs"), ("M", "M multi-drop wrong slot")):
        if key in EXAMPLES:
            print(f"  {label}: {EXAMPLES[key]}")
    print(f"\n{'ALL PASS' if not FAILS else 'FAILED (' + str(len(FAILS)) + '): ' + ', '.join(c.split()[0] for c in FAILS)}")
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(main())
