"""The office's short name for a course (2026-10-30): the Master sheet's Students tab headers ("95703\\nDB",
"10-601\\nML") carry it; the converter writes it on every section of the course, ingest reads it back, the engine's
dataset JSON keeps it (only when set, so an older dataset keeps its hash), and Ask reads it as a nickname."""
from __future__ import annotations

import io

import pandas as pd
from openpyxl import Workbook

from scheduler.ingest import load_sections
from scheduler.models import Meeting, Section
from scheduler.school_bundle import header_short_name, parse_master_students


def test_header_short_name_is_what_follows_the_course_number():
    assert header_short_name("94700\nODI") == "ODI"
    assert header_short_name("10-601\nML") == "ML"
    assert header_short_name("90812\nIntro\nPython") == "Intro Python"
    assert header_short_name("0 units\n93840\nEIM\nSeminar") == "EIM Seminar"
    assert header_short_name("93861\nScript &\nStory (6)") == "Script & Story"
    assert header_short_name("90713\nPolicy/\nPolitics\nINTL") == "Policy/Politics INTL"
    assert header_short_name("95703") == "" and header_short_name(95762.0) == "" and header_short_name(None) == ""
    assert len(header_short_name("95703\n" + "x" * 80)) == 40


def test_students_tab_headers_give_each_course_its_short_name():
    wb = Workbook()
    ws = wb.active
    ws.title = "Students"
    ws.append(["Andrew ID", "Last", "First", "Degree Program Track Code", "95703\nDB", "10-601\nML", 95762.0])
    ws.append(["test001", "Doe", "Jane", "MISM", "95703 A", "", ""])
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    buf.name = "Master sheet.xlsx"
    parsed = parse_master_students(buf)
    assert parsed.short_names == {"95-703": "DB", "10-601": "ML"}


def test_ingest_reads_the_short_name_column(tmp_path):
    csv = tmp_path / "sections.csv"
    pd.DataFrame([
        {"course": "95-703", "section": "A", "title": "Database Management", "short_name": " DB ", "units": 12,
         "days": "MW", "start": "9:00", "end": "10:20", "mini": "F", "capacity": 40},
        {"course": "95-891", "section": "A", "title": "Intro to AI", "short_name": "", "units": 12,
         "days": "TR", "start": "9:00", "end": "10:20", "mini": "F", "capacity": 40},
    ]).to_csv(csv, index=False)
    secs = load_sections(str(csv))
    secs = secs[0] if isinstance(secs, tuple) else secs
    assert secs["95-703 A"].short_name == "DB" and secs["95-891 A"].short_name == ""


def test_the_engine_json_keeps_a_short_name_only_when_set(tiny_ds):
    from scheduler.webapi import dataset_from_json, dataset_to_json

    d = dataset_to_json(tiny_ds)
    assert all("short_name" not in s for s in d["sections"])  # older datasets: unchanged, same hash
    d["sections"][0]["short_name"] = "DB"
    back = dataset_to_json(dataset_from_json(d))["sections"]
    assert back[0]["short_name"] == "DB" and all("short_name" not in s for s in back[1:])
    assert Section("95-703", "A", meetings=[Meeting("MW", 540, 620)]).short_name == ""


def test_the_converted_sections_carry_the_short_name_of_their_course():
    from scheduler.school_bundle import load_school_bundle
    from scheduler.school_synth import workbooks_as_bytes

    files = workbooks_as_bytes(n_students=12)

    def wb(key, name):
        buf = io.BytesIO(files[key])
        buf.name = name
        return buf

    out = load_school_bundle(conflict_sheets=wb("conflict_sheets", "Conflict Sheets.xlsx"),
                             curriculum_map=wb("curriculum_map", "Curriculum map.xlsx"),
                             room_capacity=wb("room_capacity", "Room capacity.xlsx"),
                             master_sheet=wb("master_sheet", "Master sheet.xlsx"), placeholder_ids=True)
    shorts = dict(out.sections[["course", "short_name"]].drop_duplicates().itertuples(index=False))
    assert shorts["95-703"] == "DB" and shorts["94-700"] == "ODI"


def test_a_generic_word_alone_is_no_short_name():
    assert header_short_name("0 units\n93847\nSeminar") == ""
    assert header_short_name("0 units\n90727\nPPM\nSeminar") == "PPM Seminar"


def test_the_cli_convert_keeps_the_short_name(tmp_path):
    from scheduler.ingest import load_folder
    from scheduler.school_bundle import load_school_bundle, write_bundle_csvs
    from scheduler.school_synth import workbooks_as_bytes

    files = workbooks_as_bytes(n_students=12)

    def wb(key, name):
        buf = io.BytesIO(files[key])
        buf.name = name
        return buf

    bundle = load_school_bundle(conflict_sheets=wb("conflict_sheets", "Conflict Sheets.xlsx"),
                                curriculum_map=wb("curriculum_map", "Curriculum map.xlsx"),
                                room_capacity=wb("room_capacity", "Room capacity.xlsx"),
                                master_sheet=wb("master_sheet", "Master sheet.xlsx"), placeholder_ids=True)
    write_bundle_csvs(bundle, tmp_path)
    ds = load_folder(str(tmp_path))
    ds = ds[0] if isinstance(ds, tuple) else ds
    assert any(s.short_name == "DB" for s in ds.sections.values())
