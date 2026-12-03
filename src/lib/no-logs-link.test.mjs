// node --test src/lib/no-logs-link.test.mjs — round 9 wave 2 (QA S7): /logs answered 404 because the app had no such
// page; the audit log lives under History. 2026-11-09: /logs is now Records › Logs, the owner's failure log
// (src/lib/failure-log.ts), not the audit log. This pins that only the shell's nav item, shown to the App owner,
// co-owners and the platform operator, links to it, that the page guards itself the same way, and that the audit log is
// still a section of History.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { test } from "node:test";

const root = new URL("../../", import.meta.url);
const SOURCE = /\.(tsx?|mjs|js|css|json)$/;

/** Every source file under `dir` (relative to the repo root; none when it doesn't exist), tests left out. */
function files(dir) {
  const out = [];
  const walk = (u) => {
    for (const name of readdirSync(u)) {
      const child = new URL(name, u);
      if (statSync(child).isDirectory()) walk(new URL(`${name}/`, u));
      else if (SOURCE.test(name) && !/\.test\.mjs$/.test(name)) out.push(child);
    }
  };
  if (existsSync(new URL(dir, root))) walk(new URL(dir, root));
  return out;
}

// a quoted path that is /logs itself or starts with /logs/, /logs? or /logs# (an /api/... path ending in /logs is not one)
const LOGS = /["'`]\/logs(?:[/?#][^"'`]*)?["'`]/;

test("2026-11-09: only the shell's nav item links to /logs, and only for the App owner, co-owners and the operator", () => {
  const all = [...files("src/"), new URL("next.config.ts", root), ...files("public/")];
  assert.ok(all.length > 100, `${all.length} files scanned`);
  const hits = all.filter((u) => LOGS.test(readFileSync(u, "utf8"))).map((u) => u.pathname.slice(root.pathname.length));
  assert.deepEqual(hits, ["src/components/AppShell.tsx"], "a link to /logs outside the nav: the Logs are the owner's alone");
  const shell = readFileSync(new URL("src/components/AppShell.tsx", root), "utf8");
  assert.match(shell, /\{ownerPowers && \(\s*<li>\s*<NavItem href="\/logs"/, "the nav item is behind ownerPowers");
  // the pattern catches the forms a link takes, and not an API path that merely ends in /logs
  for (const s of ['href="/logs"', "router.push('/logs')", "`/logs?term=t1`", '"/logs/today"']) assert.match(s, LOGS, s);
  for (const s of ['"/api/terms/t1/logs"', '"/history"', '"/logsheet"', '"/api/owner/logs"']) assert.doesNotMatch(s, LOGS, s);
});

test("2026-11-09: /logs is the owner's failure log, guarded on the page too; the audit log is still a section of History", () => {
  const page = readFileSync(new URL("src/app/(app)/logs/page.tsx", root), "utf8");
  assert.match(page, /ownerPowers \? <LogsView \/> : <Notice/);
  assert.match(page, /api\.getFailures\(/);
  assert.doesNotMatch(page, /getAudit|audit_chain|access_log/, "failures only, never the activity record");
  const history = readFileSync(new URL("src/app/(app)/history/page.tsx", root), "utf8");
  assert.match(history, /header: "Audit log"/);
});
