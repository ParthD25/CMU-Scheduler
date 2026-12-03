"""Smoke test for the Streamlit UI: with data loaded, run and render every tab."""
from pathlib import Path

import pytest

st_testing = pytest.importorskip("streamlit.testing.v1")

from scheduler.ingest import ImportReport  # noqa: E402

APP = str(Path(__file__).resolve().parents[1] / "local" / "streamlit_app.py")


def test_app_happy_path(monkeypatch, sample_ds):
    monkeypatch.delenv("SCHEDULER_PASSWORD", raising=False)
    at = st_testing.AppTest.from_file(APP, default_timeout=60)
    at.run()
    assert not at.exception
    assert any(b.label == "Import" for b in at.button)  # upload-only data tab
    at.session_state["ds"] = sample_ds  # stands in for an upload (AppTest can't drive file uploads)
    at.session_state["report"] = ImportReport()
    at.run()
    assert not at.exception
    next(b for b in at.button if b.label == "Run scheduler").click().run()
    assert not at.exception
    assert "sch" in at.session_state
    metrics = {m.label: m.value for m in at.metric}
    assert metrics["Time conflicts"] == "0"
    assert metrics["Unplaced requests"] == "0"
    at.chat_input[0].set_value("summary BIDA").run()
    assert not at.exception


def test_password_gate(monkeypatch):
    monkeypatch.setenv("SCHEDULER_PASSWORD", "pw")
    at = st_testing.AppTest.from_file(APP, default_timeout=60)
    at.run()
    assert not at.exception
    assert at.text_input[0].label == "Password"
    assert not at.tabs


def test_offline_xlsx_download_has_no_formulas(monkeypatch, sample_ds):
    import copy
    import io
    import zipfile
    import streamlit as st
    from scheduler.engine import run

    monkeypatch.delenv("SCHEDULER_PASSWORD", raising=False)
    ds = copy.deepcopy(sample_ds)
    for section in ds.sections.values():
        section.title = '=HYPERLINK("https://example.invalid/","line 1,\nline 2")'
    downloads = {}
    original = st.download_button
    def capture(label, data, *args, **kwargs):
        downloads[label] = data
        return original(label, data, *args, **kwargs)
    monkeypatch.setattr(st, "download_button", capture)
    at = st_testing.AppTest.from_file(APP, default_timeout=60)
    at.session_state["ds"] = ds
    at.session_state["sch"] = run(ds)
    at.session_state["report"] = ImportReport()
    at.run()
    assert not at.exception
    assert "Assignments (XLSX)" in downloads, list(downloads)
    raw = downloads["Assignments (XLSX)"]
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        xml = "".join(z.read(n).decode() for n in z.namelist() if n.startswith("xl/worksheets/"))
    assert "<f>" not in xml and "<f " not in xml
    assert "HYPERLINK" in xml


@pytest.mark.parametrize("address", [None, "0.0.0.0", "::", "192.0.2.1"])
def test_passwordless_network_binding_blocked(monkeypatch, address):
    import streamlit as st
    from scheduler.history import History
    monkeypatch.delenv("SCHEDULER_PASSWORD", raising=False)
    original = st.get_option
    monkeypatch.setattr(st, "get_option", lambda key: address if key == "server.address" else original(key))
    monkeypatch.setattr(History, "__init__", lambda *a, **k: pytest.fail("history accessed before gate"))
    at = st_testing.AppTest.from_file(APP, default_timeout=60)
    at.session_state["authed"] = True
    at.run()
    assert not at.exception
    assert not at.tabs
    assert "Passwordless use requires" in at.error[0].value


def test_network_binding_still_requires_configured_password(monkeypatch):
    import streamlit as st
    monkeypatch.setenv("SCHEDULER_PASSWORD", "synthetic-password")
    original = st.get_option
    monkeypatch.setattr(st, "get_option", lambda key: "0.0.0.0" if key == "server.address" else original(key))
    at = st_testing.AppTest.from_file(APP, default_timeout=60).run()
    assert not at.exception and not at.tabs
    assert at.text_input[0].label == "Password"
    at.text_input[0].set_value("wrong").run()
    assert not at.tabs
    at.text_input[0].set_value("synthetic-password").run()
    assert not at.exception and at.tabs
