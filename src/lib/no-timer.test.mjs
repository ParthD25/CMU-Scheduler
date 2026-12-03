// Round 9 (owner's ask): no build timer and no "how fast it ran" text on any page. The Build page keeps a plain
// "Building the schedule…" line with a spinner; the run's timingMs is still sent with the run and stored (the API and
// the activity record are unchanged). Source pins, like the other page checks in this folder.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const PAGES = {
  build: read("../app/(app)/run/page.tsx"),
  results: read("../app/(app)/results/page.tsx"),
  dashboard: read("../app/(app)/page.tsx"),
  history: read("../app/(app)/history/page.tsx"),
  buildStatus: read("../components/BuildStatus.tsx"),
};

test("no page shows a build timer, a time limit or how fast a run was", () => {
  const banned = [
    /Time used/,
    /\d s limit|\} s limit/, // "60 s limit"
    /well under/i,
    /deterministic/i,
    /607 students/,
    /LIMIT_S/,
    /timingMs \/ 1000/, // "in 2.3 s", "· 2.3 s"
    /\(seed \$\{/, // the engine/seed line
    /elapsed\.toFixed/,
    /\{seconds\} s/,
  ];
  for (const [name, src] of Object.entries(PAGES)) {
    for (const re of banned) assert.doesNotMatch(src, re, `${name}: ${re}`);
  }
});

test("Build keeps a plain 'Building the schedule…' line with a spinner, and no ticking clock", () => {
  assert.match(PAGES.build, /<LoaderCircle size=\{14\} className="spin" aria-hidden \/> Building the schedule…/);
  assert.doesNotMatch(PAGES.build, /setInterval|performance\.now\(\)/, "no clock is kept while it builds");
  assert.doesNotMatch(PAGES.build, /<Progress\b/, "no time bar");
  assert.doesNotMatch(PAGES.build, /time: ms\(/, "the steps carry no times");
  assert.doesNotMatch(PAGES.buildStatus, /setInterval/, "BuildStatus counts no seconds");
  assert.match(PAGES.buildStatus, /className="spin"/);
});

test("timingMs still goes with the run (storage and API unchanged)", () => {
  assert.match(PAGES.build, /timingMs: result\.timingMs,/);
  const types = read("./types.ts");
  assert.match(types, /timingMs\?: number;/, "CreateRunBody keeps timingMs");
});

test("round 9 (review): CLIENT_GUIDE promises no seconds counter on Build either", () => {
  const guide = read("../../docs/CLIENT_GUIDE.md").replace(/\s+/g, " ");
  assert.doesNotMatch(guide, /· \d+ s"|the stage and the seconds|for how long \(/, "a seconds counter in the guide");
  assert.match(guide, /shows what it is doing \("Checking data…", "Building schedule…", "Filing outputs…"\), with no seconds counter and a still-working note after 45 seconds\./);
  assert.match(guide, /the status line shows the stage, with no seconds counter \("Converting the school files", then/);
});
