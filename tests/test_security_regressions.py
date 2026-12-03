"""Runtime regressions for the four findings in the 2026-10-11 security scan."""
import copy
import csv
import io

import pandas as pd
import pytest

from scheduler.cli import main as cli_main
from scheduler.exports import assignments_csv
from scheduler.ingest import _read_csv, read_table
from scheduler.privacy import anonymize_frame, pseudonym
from scheduler.models import Dataset, Schedule, Section, Student
from scheduler.webapi import PayloadError, dataset_from_json, dataset_to_json

SECRET = "test term secret of 16+"


@pytest.mark.parametrize("binary", [False, True])
def test_multiline_wide_csv_rejected_before_dataframe(monkeypatch, binary):
    text = '"Course\nnumber",' + ','.join(f"c{i}" for i in range(200)) + '\n'
    source = io.BytesIO(text.encode()) if binary else io.StringIO(text)
    def no_frame(*args, **kwargs):
        pytest.fail("wide CSV must be rejected before constructing a DataFrame")
    monkeypatch.setattr(pd, "DataFrame", no_frame)
    with pytest.raises(ValueError, match="more than 200 columns"):
        _read_csv(source)
    assert source.tell() == 0 and not source.closed


def test_csv_logical_records_and_limits(monkeypatch):
    from scheduler import ingest

    source = io.BytesIO(b'\xef\xbb\xbfCourse,course,course_2,title\r\n95-703,A,B,"line 1,\r\nline 2"\r\n')
    df = read_table(source)
    assert list(df.columns) == ["course", "course_2", "course_2_3", "title"]
    assert df.iloc[0].tolist() == ["95-703", "A", "B", "line 1,\r\nline 2"]
    assert read_table(source).equals(df)  # caller's stream stays usable
    with pytest.raises(ValueError, match="more fields"):
        read_table(io.StringIO("a,b\n1,2,3\n"))
    with pytest.raises(ValueError, match="more than 200 columns"):
        read_table(io.StringIO("a\n" + ",".join("x" for _ in range(201))))
    monkeypatch.setattr(ingest, "MAX_XLSX_ROWS", 1)
    with pytest.raises(ValueError, match="more than 1 rows"):
        read_table(io.StringIO("a\n1\n2\n"))


def test_anonymize_cli_fails_without_writing_or_overwriting(tmp_path, capsys):
    source, target = tmp_path / "input.csv", tmp_path / "output.csv"
    source.write_text("student_id,program\nabc12,BIDA\n")
    args = ["anonymize", str(source), str(target), "--secret", SECRET]
    assert cli_main(args) == 1
    assert not target.exists()
    target.write_text("existing output")
    assert cli_main(args) == 1
    assert target.read_text() == "existing output"
    assert "abc12" not in capsys.readouterr().err
    assert cli_main(args + ["--id-column", "student_id"]) == 0
    assert pd.read_csv(target).student_id.tolist() == [pseudonym("abc12", SECRET)]
    source.write_text("Andrew ID,andrew-id\nabc12,xyz12\n")
    assert cli_main(args) == 1
    assert "abc12" not in target.read_text()


def test_anonymize_exact_unique_selection_and_personal_headers():
    df = pd.DataFrame({"Student ID": ["abc12"], "legal_name": ["Example Person"], "personal_email": ["abc12@example.edu"]})
    with pytest.raises(ValueError, match="exactly one header"):
        anonymize_frame(df, secret=SECRET)
    out = anonymize_frame(df, id_column="student_id", secret=SECRET)
    assert out.to_dict("list") == {"Student ID": [pseudonym("abc12", SECRET)]}
    for columns in (["Andrew ID", "andrew-id"], ["andrew_id", "andrew_id"]):
        with pytest.raises(ValueError, match="exactly one header"):
            anonymize_frame(pd.DataFrame([["abc12", "xyz12"]], columns=columns), secret=SECRET)


@pytest.mark.parametrize("start,end", [(-1, 60), (60, 60), (100, 60), (0, 10**12), (0, 1441), (1.5, 60)])
def test_engine_rejects_out_of_day_meetings(sample_ds, start, end):
    ds = copy.deepcopy(dataset_to_json(sample_ds))
    ds["sections"][0]["meetings"] = [{"days": "M", "start": start, "end": end}]
    with pytest.raises(PayloadError, match="valid dataset"):
        dataset_from_json(ds)


def test_engine_allows_full_day_boundary(sample_ds):
    ds = dataset_to_json(sample_ds)
    ds["sections"][0]["meetings"] = [{"days": "M", "start": 0, "end": 1440}]
    assert dataset_from_json(ds).sections


@pytest.mark.parametrize("prefix", ["=", "+", "-", "@", "\t", "\r"])
def test_assignments_csv_keeps_ids_and_titles_inert(prefix):
    identifier = prefix + 'identifier,\nwith quotes "here"'
    title = prefix + 'title,\nwith quotes "here"'
    section = Section("95-703", "A", title=title)
    ds = Dataset({section.key: section}, {identifier: Student(identifier, "BIDA")}, {}, {})
    sch = Schedule(assignments={(identifier, section.course): section.key})
    row = next(csv.DictReader(io.StringIO(assignments_csv(ds, sch))))
    assert row["andrew_id"] == "'" + identifier
    assert row["title"] == "'" + title


@pytest.mark.parametrize("drop_pii", [True, False])
def test_anonymize_removes_alternate_identifiers(drop_pii):
    from scheduler.privacy import anonymize_frame
    import pandas as pd
    source = pd.DataFrame({"Andrew ID": ["ab1"], "student_id": ["raw-alt"], "user_id": ["raw-user"], "program": ["BIDA"]})
    result = anonymize_frame(source, secret="synthetic-term-secret", drop_pii=drop_pii)
    assert list(result.columns) == ["Andrew ID", "program"]
    assert result.iloc[0, 0] != "ab1"
    assert "raw-alt" not in result.to_csv() and "raw-user" not in result.to_csv()


def test_engine_demand_expansion_rejected_before_allocation(monkeypatch):
    from scheduler.models import Program
    from scheduler.engine import run
    from scheduler.ingest import validate_dataset
    from scheduler.webapi import dispatch
    ds = Dataset({}, {f"s{i}": Student(f"s{i}", "P") for i in range(1001)},
                 {"P": Program("P", [f"C{i}" for i in range(100)])}, {})
    monkeypatch.setattr(Dataset, "required_courses", lambda *a: pytest.fail("demand allocation reached"))
    with pytest.raises(ValueError, match="100000 student-course"):
        run(ds)
    with pytest.raises(PayloadError, match="100000 student-course"):
        dispatch({"op": "schedule", "dataset": dataset_to_json(ds)})
    assert "100000 student-course" in validate_dataset(ds).errors[0]


def test_engine_compact_high_cardinality_payload_rejected():
    from scheduler.models import Program
    import json
    ds = Dataset({}, {f"s{i}": Student(f"s{i}", "P") for i in range(10000)},
                 {"P": Program("P", [f"C{i}" for i in range(10000)])}, {})
    body = dataset_to_json(ds)
    assert len(json.dumps(body)) < 4_400_000
    with pytest.raises(PayloadError, match="100 entries"):
        dataset_from_json(body)


def test_engine_demand_boundary_remains_accepted():
    from scheduler.models import Program
    from scheduler.limits import check_workload
    ds = Dataset({}, {f"s{i}": Student(f"s{i}", "P") for i in range(1000)},
                 {"P": Program("P", [f"C{i}" for i in range(100)])}, {})
    check_workload(ds)
    assert len(dataset_from_json(dataset_to_json(ds)).students) == 1000


def test_school_identity_headers_removed_and_same_names_keep_distinct_ids():
    from scheduler.ingest import load_students
    source = pd.DataFrame({'Andrew ID': ['s0000001', 's0000002', 's0000003'],
                           'First': ['Alex', 'Alex', 'Jordan'], 'Last': ['Chen'] * 3,
                           'program': ['BIDA'] * 3})
    cleaned = anonymize_frame(source, id_column='Andrew ID', secret=SECRET)
    assert list(cleaned.columns) == ['Andrew ID', 'program']
    assert len(load_students(cleaned.rename(columns={'Andrew ID': 'andrew_id'}))) == 3
