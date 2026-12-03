"""Local (offline) version of the scheduler UI: streamlit run local/streamlit_app.py

Runs locally. Uploaded files stay in memory on this machine; the only thing
written to disk is the history database (data/history.db) when you save a run.
"""
from __future__ import annotations

import os
import sys
import time
from pathlib import Path

import altair as alt
import pandas as pd
import streamlit as st

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from scheduler import assistant  # noqa: E402
from scheduler.engine import STOPPED_WARNING, Settings, run  # noqa: E402
from scheduler.exports import (  # noqa: E402
    assignments_workbook,
    import_assignments,
    program_workbook,
    s3_rosters_workbook,
    schedule_workbook,
    student_grid,
    unplaced_frame,
)
from scheduler.history import History  # noqa: E402
from scheduler.ingest import load_dataset, normalize_course, validate_dataset  # noqa: E402
from scheduler.limits import ENGINE_BUDGET_S  # noqa: E402
from scheduler.metrics import hard_conflicts, section_report, student_report, summarize  # noqa: E402
from scheduler.models import Dataset, Program, Schedule  # noqa: E402
from scheduler.overrides import apply_move, mark_missing_as_unplaced, preview_move, set_lock, validate_schedule  # noqa: E402
from scheduler.privacy import check_password  # noqa: E402
from scheduler.timeparse import fmt_time  # noqa: E402

st.set_page_config(page_title="Heinz Program Scheduler", layout="wide")
ss = st.session_state

# ---- access gate ----------------------------------------------------------------
# Check before session auth and history: a cached session must not bypass a changed bind.
if not os.environ.get("SCHEDULER_PASSWORD") and st.get_option("server.address") not in {"127.0.0.1", "localhost", "::1"}:
    st.error("Passwordless use requires --server.address 127.0.0.1. Set SCHEDULER_PASSWORD for network access.")
    st.stop()

if not ss.get("authed"):
    if check_password(""):
        ss.authed = True
    else:
        st.title("Heinz Program Scheduler")
        pw = st.text_input("Password", type="password")
        if pw and check_password(pw):
            ss.authed = True
            st.rerun()
        elif pw:
            st.error("Incorrect password")
        st.stop()


@st.cache_resource
def history() -> History:
    return History(ROOT / "data" / "history.db")


def need_data() -> Dataset | None:
    if "ds" not in ss:
        st.info("Load data first (Data tab).")
        return None
    return ss.ds


def need_schedule() -> Schedule | None:
    if need_data() is None:
        return None
    if "sch" not in ss:
        st.info("Run the scheduler first (Run tab).")
        return None
    return ss.sch


st.title("Heinz Program Scheduler")
st.caption("First-semester core schedules: conflict-free, balanced sections and minis, ready for S3 and advisors.")

tabs = st.tabs(["1 · Data", "2 · Run", "3 · Review & override", "4 · Grid", "5 · Reports", "6 · Export / import",
                "7 · History", "💬 Assistant"])

# ---- 1. Data ------------------------------------------------------------------
with tabs[0]:
    st.write("Upload this term's files (CSV or XLSX). Column names are flexible; see `templates/` and "
             "`docs/DATA_FORMATS.md`.")
    c1, c2 = st.columns(2)
    f_sec = c1.file_uploader("Course sections (S3 / Tableau export) *", type=["csv", "xlsx"])
    f_stu = c1.file_uploader("Students (Slate / HCIS) *", type=["csv", "xlsx"])
    f_prog = c2.file_uploader("Program requirements (program, course) *", type=["csv", "xlsx"])
    f_set = c2.file_uploader("Program settings (unit targets, emails)", type=["csv", "xlsx"])
    f_ex = c2.file_uploader("Exemption results", type=["csv", "xlsx"])
    if st.button("Import", type="primary", disabled=not (f_sec and f_stu and f_prog)):
        ds, rep = load_dataset(f_sec, f_stu, f_prog, f_set, f_ex)
        ss.ds, ss.report = ds, rep
        ss.pop("sch", None)

    if "ds" in ss:
        ds: Dataset = ss.ds
        rep = ss.report
        m = st.columns(5)
        m[0].metric("Students", len(ds.students))
        m[1].metric("Programs", len(ds.programs))
        m[2].metric("Courses", len(ds.courses()))
        m[3].metric("Sections", len(ds.sections))
        m[4].metric("Students with exemptions", len(ds.exemptions))
        for e in rep.errors:
            st.error(e)
        if rep.warnings:
            with st.expander(f"{len(rep.warnings)} warning(s)"):
                for w in rep.warnings:
                    st.warning(w)

        st.subheader("Program requirements")
        st.caption("Edit unit targets and required courses here. Changes apply to the next run.")
        prog_df = pd.DataFrame(
            [{"program": p.name, "core_courses": ", ".join(p.core_courses), "core_unit_target": p.core_unit_target,
              "elective_units": p.elective_units, "advisor_emails": p.advisor_emails,
              "director_emails": p.director_emails} for p in ds.programs.values()]
        )
        edited = st.data_editor(prog_df, num_rows="dynamic", use_container_width=True, key="prog_editor")
        if st.button("Save program changes"):
            new = {}
            for row in edited.to_dict("records"):
                name = str(row.get("program") or "").strip().upper()
                if not name:
                    continue
                new[name] = Program(
                    name,
                    [normalize_course(c) for c in str(row.get("core_courses") or "").split(",") if c.strip()],
                    int(row.get("core_unit_target") or 0),
                    int(row.get("elective_units") or 0),
                    str(row.get("advisor_emails") or ""),
                    str(row.get("director_emails") or ""),
                )
            ds.programs = new
            ss.report = validate_dataset(ds)
            st.success("Saved.")
            st.rerun()

        with st.expander("Preview sections"):
            st.dataframe(pd.DataFrame([{"section": s.key, "title": s.title, "units": s.units, "mini": s.mini,
                                        "times": s.describe_times(), "capacity": s.capacity,
                                        "existing_enrolled": s.enrolled} for s in ds.sections.values()]),
                         use_container_width=True, hide_index=True)

# ---- 2. Run -------------------------------------------------------------------
with tabs[1]:
    ds = need_data()
    if ds is not None:
        with st.form("run"):
            programs = st.multiselect("Programs to schedule (empty = all)", sorted(ds.programs),
                                      help="Pilot one program (e.g. BIDA) first. Students in other programs keep "
                                           "their current sections and still count toward section loads.")
            c1, c2, c3 = st.columns(3)
            span = c1.slider("Longest comfortable day (hours)", 4, 12, 8)
            keep_locks = c2.checkbox("Keep locked / manually edited assignments", value=True)
            w_bal = c3.slider("Weight: even sections", 1, 30, 10)
            w_mini = c2.slider("Weight: mini balance", 0, 10, 3)
            w_day = c3.slider("Weight: long days", 0, 10, 4)
            go = st.form_submit_button("Run scheduler", type="primary")
        if go:
            settings = Settings(weight_balance=w_bal, weight_mini=w_mini, weight_long_day=w_day,
                                max_day_span_minutes=span * 60)
            base = ss.get("sch") if keep_locks or programs else None
            if base is not None and not keep_locks:
                base = Schedule(dict(base.assignments), set(), list(base.unplaced))
            with st.spinner("Scheduling…"):  # round 10 (L1): the same time limit as the hosted build
                ss.sch = run(ds, settings, base=base, programs=set(programs) or None,
                             deadline=time.perf_counter() + ENGINE_BUDGET_S)
            ss.settings = settings
            ss.run_programs = programs
        if "sch" in ss:
            if ss.sch.stopped_early:
                st.warning(STOPPED_WARNING)
            s = summarize(ds, ss.sch, ss.get("settings"))
            m = st.columns(6)
            m[0].metric("Assignments", s.assignments)
            m[1].metric("Time conflicts", s.hard_conflicts)
            m[2].metric("Unplaced requests", s.unplaced)
            m[3].metric("Max section spread", s.max_section_spread, help="Per course, the largest gap from target: each section's load less its share (by max), most over less most under")
            m[4].metric("Over-capacity sections", s.over_capacity_sections)
            m[5].metric("Students with a long day", s.students_with_long_days)
            if s.unplaced:
                st.warning("Some requests could not be placed without a conflict. Resolve them in the Review tab.")
                st.dataframe(unplaced_frame(ss.sch, ds), use_container_width=True, hide_index=True)
            else:
                st.success("Every required course is placed without a time conflict.")

# ---- 3. Review & override -----------------------------------------------------------
with tabs[2]:
    sch = need_schedule()
    if sch is not None:
        ds = ss.ds
        c1, c2 = st.columns([1, 2])
        prog = c1.selectbox("Program", ["All"] + sorted(ds.programs), key="rv_prog")
        ids = sorted(a for a, s in ds.students.items() if prog == "All" or s.program == prog)
        unplaced_ids = sorted({u.andrew_id for u in sch.unplaced if u.andrew_id in ids})
        only_unplaced = c1.checkbox(f"Only students needing attention ({len(unplaced_ids)})")
        aid = c1.selectbox("Student (Andrew ID)", unplaced_ids if only_unplaced else ids, key="rv_student")
        if aid:
            with c2:
                cur = sch.student_sections(aid)
                rows = [{"course": c, "section": ds.sections[k].section, "mini": ds.sections[k].mini,
                         "times": ds.sections[k].describe_times(), "locked": (aid, c) in sch.locked}
                        for c, k in sorted(cur.items())]
                st.write(f"**{aid}** · {ds.students[aid].program} · exempt: "
                         f"{', '.join(sorted(ds.exemptions.get(aid, []))) or 'none'}")
                st.dataframe(pd.DataFrame(rows), use_container_width=True, hide_index=True)
                for u in sch.unplaced:
                    if u.andrew_id == aid:
                        st.error(f"{u.course}: {u.reason}")

                courses = sorted(set(ds.required_courses(aid)) | set(cur))
                course = st.selectbox("Course to change", courses, key="rv_course")
                options = ["(drop)"] + [s.key for s in ds.sections_for(course)]
                default = options.index(cur[course]) if course in cur else 0
                target = st.selectbox("Move to section", options, index=default, key=f"rv_target_{aid}_{course}")
                to_key = None if target == "(drop)" else target
                pv = preview_move(ds, sch, aid, course, to_key)
                (st.success if pv.ok else st.error)(pv.message() if to_key else "Drop this course for the student")
                reason = st.text_input("Reason (saved to the audit log)", key="rv_reason")
                b1, b2, b3 = st.columns(3)
                force = b3.checkbox("Allow conflict", help="Only if you will resolve it in S3")
                if b1.button("Apply change", type="primary", disabled=(not pv.ok and not force)):
                    apply_move(ds, sch, aid, course, to_key, force=force)
                    history().log_edit(aid, course, pv.from_section, to_key, user=ss.get("user", ""),
                                       term=ss.get("term", ""), reason=reason)
                    st.rerun()
                if course in cur:
                    locked = (aid, course) in sch.locked
                    if b2.button("Unlock" if locked else "Lock"):
                        set_lock(sch, aid, course, not locked)
                        st.rerun()

# ---- 4. Grid ------------------------------------------------------------------
MINI_COLORS = alt.Scale(domain=["Mini 1", "Mini 2", "Full"], range=["#4C78A8", "#F58518", "#54A24B"])
DAY_ORDER = ["Mon", "Tue", "Wed", "Thu", "Fri"]


def grid_chart(df: pd.DataFrame, height=520):
    df = df.copy()
    df["start_h"] = df["start"] / 60
    df["end_h"] = df["end"] / 60
    df["when"] = df["start"].map(fmt_time) + "–" + df["end"].map(fmt_time)
    base = alt.Chart(df).encode(
        x=alt.X("day:N", sort=DAY_ORDER, title=None, axis=alt.Axis(orient="top", labelAngle=0)),
        xOffset=alt.XOffset("mini:N"),
        y=alt.Y("start_h:Q", scale=alt.Scale(domain=[22, 7.5]), title="Hour"),
        y2="end_h:Q",
    )
    bars = base.mark_bar(opacity=0.85).encode(
        color=alt.Color("mini:N", scale=MINI_COLORS, title="Mini"),
        tooltip=["section", "title", "mini", "when"] + (["students"] if "students" in df else []),
    )
    text = base.mark_text(fontSize=10, color="white", dy=8, baseline="top").encode(text="section:N")
    return (bars + text).properties(height=height)


with tabs[3]:
    sch = need_schedule()
    if sch is not None:
        ds = ss.ds
        view = st.radio("View", ["Program cheat sheet", "One student"], horizontal=True)
        if view == "Program cheat sheet":
            prog = st.selectbox("Program", sorted(ds.programs), key="g_prog")
            counts = sch.section_counts()
            rows = []
            for c in ds.programs[prog].core_courses:
                for s in ds.sections_for(c):
                    n = sum(1 for (a, cc), k in sch.assignments.items()
                            if k == s.key and ds.students[a].program == prog)
                    for m in s.meetings:
                        for d in m.days:
                            rows.append({"day": dict(M="Mon", T="Tue", W="Wed", R="Thu", F="Fri")[d], "start": m.start,
                                         "end": m.end, "section": s.key, "title": s.title,
                                         "mini": {"1": "Mini 1", "2": "Mini 2", "F": "Full"}[s.mini],
                                         "students": f"{n} {prog} / {counts.get(s.key, 0) + s.enrolled} total"})
            if rows:
                st.altair_chart(grid_chart(pd.DataFrame(rows), 700), use_container_width=True)
            else:
                st.info("No sections for this program's courses.")
        else:
            aid = st.selectbox("Student", sorted(ds.students), key="g_student")
            df = student_grid(ds, sch, aid)
            if df.empty:
                st.info("No sections assigned.")
            else:
                st.altair_chart(grid_chart(df), use_container_width=True)

# ---- 5. Reports ---------------------------------------------------------------
with tabs[4]:
    sch = need_schedule()
    if sch is not None:
        ds = ss.ds
        prog = st.selectbox("Program filter", ["All"] + sorted(ds.programs), key="r_prog")
        sec = section_report(ds, sch)
        stu = student_report(ds, sch, ss.get("settings"))
        if prog != "All":
            sec = sec[sec["course"].isin(ds.programs[prog].core_courses)]
            stu = stu[stu["program"] == prog]
        st.subheader("Section loads")
        st.dataframe(sec, use_container_width=True, hide_index=True)
        st.subheader("Students: units, minis, long days")
        st.dataframe(stu, use_container_width=True, hide_index=True)
        conf = hard_conflicts(ds, sch)
        st.subheader(f"Time conflicts ({len(conf)})")
        if conf:
            st.dataframe(pd.DataFrame(conf, columns=["andrew_id", "section_a", "section_b"]), hide_index=True)

# ---- 6. Export / import -------------------------------------------------------------
with tabs[5]:
    sch = need_schedule()
    if sch is not None:
        ds = ss.ds
        st.subheader("For S3 roster entry")
        c1, c2 = st.columns(2)
        c1.download_button("S3 rosters (XLSX, one sheet per section)", s3_rosters_workbook(ds, sch),
                           "s3_rosters.xlsx")
        c2.download_button("Assignments (XLSX)", assignments_workbook(ds, sch),
                           "assignments.xlsx", key="assignments_xlsx")
        st.subheader("For advisors (one workbook per program)")
        cols = st.columns(max(1, len(ds.programs)))
        for col, p in zip(cols, sorted(ds.programs)):
            col.download_button(f"{p} advisor workbook", program_workbook(ds, sch, p, ss.get("settings")),
                                f"advisor_{p}.xlsx")
        st.caption("Each workbook has a Contacts sheet with advisor (To) and program director (CC) emails. "
                   "The app never sends email itself.")
        st.subheader("Working copy")
        st.download_button("Full schedule (XLSX, re-importable)", schedule_workbook(ds, sch, ss.get("settings")),
                           "schedule.xlsx", type="primary")
        st.download_button("Assignments (XLSX)", assignments_workbook(ds, sch),
                           "assignments.xlsx", key="working_assignments_xlsx")

    if "ds" in ss:
        st.subheader("Import an edited schedule")
        up = st.file_uploader("Assignments CSV, or schedule.xlsx edited in Excel", type=["csv", "xlsx"], key="imp")
        if up is not None and st.button("Validate & load"):
            new, problems = import_assignments(up, ss.ds)
            mark_missing_as_unplaced(ss.ds, new)
            problems += validate_schedule(ss.ds, new)
            ss.sch = new
            if problems:
                st.warning(f"Loaded with {len(problems)} issue(s):")
                st.dataframe(pd.DataFrame({"issue": problems}), hide_index=True, use_container_width=True)
            else:
                st.success("Loaded. No problems found.")

# ---- 7. History ---------------------------------------------------------------
with tabs[6]:
    h = history()
    if "ds" in ss and "sch" in ss:
        c1, c2, c3 = st.columns(3)
        term = c1.text_input("Term", value=ss.get("term", "Fall 2027"))
        label = c2.text_input("Label", placeholder="e.g. after S3 fixes")
        ss.user = c3.text_input("Your name (for the audit log)", value=ss.get("user", ""))
        ss.term = term
        if st.button("Save current schedule", type="primary"):
            s = summarize(ss.ds, ss.sch, ss.get("settings"))
            rid = h.save_run(ss.sch, term, label, ss.get("run_programs") or [], ss.ds,
                             (ss.get("settings") or Settings()).to_dict(), s.as_dict())
            st.success(f"Saved run #{rid}.")
    runs = h.list_runs()
    if runs:
        df = pd.DataFrame([{**{k: v for k, v in r.items() if k != "metrics"}, **r["metrics"]} for r in runs])
        st.dataframe(df, use_container_width=True, hide_index=True)
        pick = st.selectbox("Saved run", [r["id"] for r in runs], format_func=lambda i: f"#{i}")
        c1, c2 = st.columns(2)
        if c1.button("Restore as current schedule") and "ds" in ss:
            ss.sch = h.load_run(pick)
            ss.settings = Settings.from_dict(h.run_settings(pick))
            st.success(f"Restored run #{pick}.")
        if c2.button("Compare with current") and "sch" in ss:
            diff = h.diff(h.load_run(pick), ss.sch)
            st.write(f"{len(diff)} assignment(s) differ.")
            st.dataframe(pd.DataFrame(diff), use_container_width=True, hide_index=True)
    else:
        st.info("No saved runs yet.")
    with st.expander("Audit log of manual edits"):
        log = h.audit_log()
        st.dataframe(pd.DataFrame(log), use_container_width=True, hide_index=True) if log else st.write("Empty.")

# ---- Assistant ----------------------------------------------------------------
with tabs[7]:
    sch = need_schedule()
    if sch is not None:
        st.caption("Answers come from the schedule on this computer. Nothing is sent anywhere.")
        ss.setdefault("chat", [("assistant", assistant.Answer(assistant.HELP))])
        for role, ans in ss.chat:
            with st.chat_message(role):
                st.markdown(ans.text)
                if ans.table is not None and not ans.table.empty:
                    st.dataframe(ans.table, use_container_width=True)
        q = st.chat_input("Ask about the schedule…")
        if q:
            ss.chat.append(("user", assistant.Answer(q)))
            ss.chat.append(("assistant", assistant.ask(q, ss.ds, sch, ss.get("settings"))))
            st.rerun()
