"""Issue #67: time the app's engine workflows on synthetic data and list the engine's hot spots.

Usage: .venv/bin/python scripts/profile_engine.py [--repeat 3] [--top 15] [--json OUT.json]

Workloads (all synthetic; no real student, nothing leaves this machine):
  school-200 / school-666   the fake Erin-format workbooks (scheduler.school_synth) at 200 and 666 students, run the
                            way the browser runs them: convert (school_bundle) -> validate -> every choice "fill by
                            seats" -> build (schedule) -> report -> export
  synth-607 / synth-666 / synth-1332   scheduler.synth's seven-program CSVs (607 = its default, 666 = the real term's
                            size, 1332 = twice that, a stress point), validate -> build -> report -> export
  setb-3765 (with --setb)   scripts/synth_setb.py's term at Set B's size (3,765 students, about 16,000 requests, shared
                            rooms, a Friday block pooled in a hall): build -> report -> export, the size the hosted
                            engine budget (limits.ENGINE_BUDGET_S) has to hold
Each op goes through scheduler.webapi.dispatch, the same entry api/engine.py calls. Times are wall-clock medians of
--repeat runs; the build is then run once more under cProfile for the hot-spot table.
"""
from __future__ import annotations

import argparse
import cProfile
import json
import pstats
import statistics
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "scripts"))

from compare_fill_by_seats import FILL_BY_SEATS, _csv, apply_picks, convert, validate  # noqa: E402

from scheduler import synth  # noqa: E402
from scheduler.school_synth import write_school_workbooks  # noqa: E402
from scheduler.webapi import dispatch  # noqa: E402

RUN = {"term": "Perf synthetic", "number": 1, "status": "test", "practice": True, "data_mode": "synthetic"}
EXPORTS = ["schedule.xlsx", "assignments.xlsx", "s3_rosters.xlsx", "section_capacity.xlsx", "conflict_sheets.xlsx",
           "section_rosters.zip"]


def school_dataset(n: int) -> dict:
    with tempfile.TemporaryDirectory() as tmp:
        write_school_workbooks(tmp, n_students=n)  # the op caps the demo at 200; the generator itself does not
        bundle = convert(Path(tmp))
    if not bundle["ok"]:
        raise RuntimeError(f"School workbook conversion failed: {bundle['errors'][:3]}")
    checked = validate(bundle)
    if not checked["ok"]:
        raise RuntimeError(f"School workbook validation failed: {checked['errors'][:3]}")
    return apply_picks(checked["dataset"], bundle["choice_items"], lambda _i: FILL_BY_SEATS)


def school_convert(n: int) -> dict:
    with tempfile.TemporaryDirectory() as tmp:
        write_school_workbooks(tmp, n_students=n)
        return convert(Path(tmp))


def synth_files(n: int) -> dict:
    total = sum(synth.DEFAULT_COUNTS.values())
    counts = {p: max(1, round(c * n / total)) for p, c in synth.DEFAULT_COUNTS.items()}
    frames = synth.generate(counts=counts, seed=42)
    return {k: _csv(f"{k}.csv", df.to_csv(index=False)) for k, df in frames.items()}


def timed(fn, repeat: int):
    times, out = [], None
    for _ in range(repeat):
        t = time.perf_counter()
        out = fn()
        times.append(time.perf_counter() - t)
    return round(statistics.median(times) * 1000, 1), out


def hot_spots(fn, top: int) -> list[dict]:
    prof = cProfile.Profile()
    prof.enable()
    fn()
    prof.disable()
    stats = pstats.Stats(prof)
    total = stats.total_tt
    rows = []
    for (file, line, func), (_cc, ncalls, tottime, cumtime, _callers) in stats.stats.items():
        rows.append({"function": f"{Path(file).name}:{line}({func})", "calls": ncalls,
                     "tottime_ms": round(tottime * 1000, 1), "cumtime_ms": round(cumtime * 1000, 1),
                     "self_pct": round(100 * tottime / total, 1) if total else 0.0})
    rows.sort(key=lambda r: -r["tottime_ms"])
    return [{"profiled_total_ms": round(total * 1000, 1)}, *rows[:top]]


def workload(name: str, make_dataset, convert_fn, repeat: int, top: int) -> dict:
    out: dict = {"workload": name, "ms": {}}
    if convert_fn is not None:
        out["ms"]["convert"], _ = timed(convert_fn, repeat)
    out["ms"]["validate+prepare"], ds = timed(make_dataset, repeat)
    build = lambda: dispatch({"op": "schedule", "dataset": ds, "settings": {}, "programs": [],  # noqa: E731
                              "assignments": [], "unplaced": []})
    out["ms"]["build (schedule op)"], res = timed(build, repeat)
    out["engine_stage_ms"] = res["timings"]
    out["students"] = len(ds["students"])
    out["sections"] = len(ds["sections"])
    out["assignments"] = len(res["assignments"])
    out["unplaced"] = len(res["unplaced"])
    out["hard_conflicts"] = res["summary"]["hard_conflicts"]
    state = {"dataset": ds, "settings": {}, "assignments": res["assignments"], "unplaced": res["unplaced"]}
    out["ms"]["report"], _ = timed(lambda: dispatch({"op": "report", **state}), repeat)
    out["ms"]["export preflight"], _ = timed(lambda: dispatch({"op": "export", **state, "run": RUN}), repeat)
    for f in EXPORTS:
        out["ms"][f"export {f}"], _ = timed(lambda f=f: dispatch({"op": "export", **state, "run": RUN, "file": f}),
                                             repeat)
    out["hot_spots_build"] = hot_spots(build, top)
    return out


def main(argv=None) -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--repeat", type=int, default=3)
    p.add_argument("--top", type=int, default=15)
    p.add_argument("--json")
    p.add_argument("--setb", action="store_true", help="add the Set-B-sized synthetic term (scripts/synth_setb.py)")
    p.add_argument("--only-setb", action="store_true", help="run the Set-B-sized term alone")
    a = p.parse_args(argv)
    results = []
    if not a.only_setb:
        for n in (200, 666):
            results.append(workload(f"school-{n}", lambda n=n: school_dataset(n), lambda n=n: school_convert(n),
                                    a.repeat, a.top))
        for n in (607, 666, 1332):
            files = synth_files(n)

            def make(files=files):
                checked = dispatch({"op": "validate", "files": files})
                if not checked["ok"]:
                    raise RuntimeError(f"Synthetic dataset validation failed: {checked['errors'][:3]}")
                return checked["dataset"]
            results.append(workload(f"synth-{n}", make, None, a.repeat, a.top))
    if a.setb or a.only_setb:
        from synth_setb import build  # noqa: E402  (scripts/ is on sys.path above)

        from scheduler.webapi import dataset_to_json
        ds = build()
        results.append(workload(f"setb-{len(ds.students)}", lambda: dataset_to_json(ds), None, a.repeat, a.top))
    text = json.dumps(results, indent=1)
    if a.json:
        Path(a.json).write_text(text + "\n")
    print(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
