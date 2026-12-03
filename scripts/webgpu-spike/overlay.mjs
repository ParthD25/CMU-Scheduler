// The spike's dev world (2026-10-30): src/lib/advisor-fixture.mjs, which 70-odd tests share and so is never edited
// here, plus a few seats and one clash, so the reference answers in cases.mjs expand to real rows instead of skips
// only (a wrong intent that also selects nobody used to pass). Spike only; the app never reads this.
//   95-703 B and C: one more seat each (4 and 2); 95-703 A stays full, as #9 and #21 say it is
//   95-891 A: Monday/Wednesday 9:00, the same time as 95-703 A, so x00000001 and x00000002 have a real clash
//   93-801 B: a second section, so "into some other section" (#30) has somewhere to go

/** The dataset, assignments and unplaced rows of the dev world. */
export function devWorld(fx) {
  const ds = fx.dataset();
  for (const s of ds.sections) {
    if (s.course === "95-703" && s.section === "B") s.capacity = 4;
    if (s.course === "95-703" && s.section === "C") s.capacity = 2;
  }
  const a703 = ds.sections.find((s) => s.course === "95-703" && s.section === "A");
  const a891 = ds.sections.find((s) => s.course === "95-891" && s.section === "A");
  a891.meetings = structuredClone(a703.meetings);
  const a801 = ds.sections.find((s) => s.course === "93-801" && s.section === "A");
  ds.sections.push({ ...structuredClone(a801), section: "B", meetings: a801.meetings.map((m) => ({ ...m, start: m.start + 240, end: m.end + 240 })) });
  return { dataset: ds, assignments: fx.assignments(), unplaced: fx.unplaced() };
}

/** References that stay skips only in this world, and why (the dry run checks every other one has a real row). */
export const SKIP_ONLY_OK = {
  16: "95-703 A must stay full for #9 and #21, so MAM students can't move into it",
};
