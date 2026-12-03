# Round 2 implementation policy (conservative defaults pending office decisions)

Every default below is the conservative choice. Each one must be named in the release report as
"default chosen, office to confirm". None of them weakens server authorization, scope isolation,
concurrency controls or explicit Apply.

## Ask (A/B/C)
- Question vs change: a request classified as a read-only question NEVER returns an applicable plan.
  It gets the factual answer, or "I can make this a plan if you ask for the change" (no rows).
- Unrepresentable or ambiguous population (an exclusion the action language cannot express, a pronoun
  with no referent, mixed courses): ask back, no plan.
- Exclusions ("everyone except BIDA") are represented explicitly (excluded programs/students) or
  asked back. Repair never adds a population that appears under negation.
- Destination is one of: a particular section | best feasible | leave unscheduled. "No section /
  leave it unscheduled" forbids any section row. "One that works / any" forbids a model-picked
  specific section unless the request names one.
- Course-scoped conflict fixing ("clashes involving Negotiation") is supported: it only moves
  students whose clash involves that course, and only that course's section of each clash. When
  no other section of it fits, the clash is skipped with the reason; the student's other course is
  never moved instead (2026-10-31, heldout2 #327). Otherwise ask back. Never silently widen to a
  global fix.
- Unique surname alone ("Shevchenko"): act on it (the plan card shows the full name and Andrew ID,
  and Apply is explicit). Shared surname alone: ask which student.
- Short name shared by two courses: when the named student (or the request's program) holds only
  one of them, that one; when the student holds both, or nobody narrows it, ask which course.
- The same semantic checks apply to API-model and browser-model output.
- Apply revalidates: permissions, writable term, current version, capacity, and that the applied
  actions equal the server's re-expansion of the stored intents.
- Factual questions are answered deterministically when the entity resolves. A specific entity
  that does not resolve (unknown or ambiguous section/course) asks back. It never falls through to a
  broader summary.

## Archive (E)
- Advisor-visible workbooks are generated server-side from the authorized term, run, head (or
  FINAL) version and program. They are stored with immutable server-written provenance (workspace,
  term, run, version, program, kind, generator, sha256 of stored bytes) and verified on every
  retrieval.
- Anything POSTed by clients is never advisor-publishable, whatever metadata it claims.
- Validation-read failure fails closed.
- No copy for the advisor's current run: 404 "not produced yet". An older run's copy is served
  only when explicitly requested, and it is labelled as older (run/version) in the response and the
  filename.

## Workbooks (F)
- An aggregate dense-cell budget of 2,000,000 cells across all worksheets a read follows, checked
  before the reader materializes rows (it admits about 50,000 x 22 plus the other tabs; make it a
  named constant).
- Merged ranges count toward extent.
- Legacy .xls (OLE) stays refused. PK-magic bytes always go through the xlsx preflight, whatever the
  extension.
- Conversion runs with a process time/memory bound where the platform allows; document the Vercel
  limit used.

## Rooms (#114, G)
- A physical room's occupancy at a time = the sum of the loads (including external `enrolled`) of
  all sections in that normalized room whose meetings overlap (pairwise, minis intersecting). The
  ceiling is the room's seats when known. Each section's own max still applies inside it.
- Unknown room seats, TBA or placeholder rooms: keep today's behaviour (the sum of section maxes),
  and flag "room seats unknown". Members disagreeing on seats: use the smaller.
- Going past a room's seats requires the same explicit confirmation as a section max, and the
  message names the room and its seats (office to confirm whether it should be a hard block).
- Cross-listed sections: each student holds one section, so no attendee is double counted.
  External `enrolled` per row is assumed to be that section's own count (office to confirm).

## Session / budget (H)
- Legacy device-wide plaintext secrets / ID maps: adopted only if they verify against the term's
  server verifier and the signed-in account can open the term. They are then moved to the
  account-scoped session copy and removed from localStorage once the user has acknowledged saving
  the secret (or immediately if a verified account-scoped copy already exists). Unverifiable legacy
  values are not adopted and are listed for the user to save or discard. Account switch must not
  expose another account's values.
- AI budget: a hard cap. Admission requires spent + reserved + this call's worst case <= budget,
  atomically. Settlement is idempotent per reservation id and charges at most the reservation.
  Failures keep the reservation (conservative). The UI shows spent, reserved and remaining
  consistently with admission.

## Deps / CI (I)
- glob override 14.0.3; range-scoped minimatch@^10 -> 11.0.3; document the dev-only minimatch@3
  residual (eslint plugins) as not-affected.
- Ruff pinned and configured without unrelated formatting churn.
- CI workflow hardening. Billing is the owner's to fix; local passes are never reported as CI.
