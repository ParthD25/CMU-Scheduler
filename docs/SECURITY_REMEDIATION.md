# Security scan remediation — 2026-10-11

All four reportable findings from scan `9c0d57bc-5c2f-4f4e-b3af-3f14d1a2cc72` are fixed and covered by runtime
regressions. The original scan reviewed revision `f41850e244b5039c846fc1bfb4cd40022bf6e600` with an evolving worktree;
its sealed findings, coverage, manifest, Markdown and SARIF artifacts remain unchanged.

| Scan rule | Fix | Regression evidence |
|---|---|---|
| `unbounded-allocation.stored-timetable-range` | Next dataset writes and Python dataset parsing require integer minutes with `0 <= start < end <= 1440`. Rendering independently bounds hours to 0–24 and excludes invalid blocks. | Python rejects negative, reversed, fractional and enormous times; JavaScript tests the write guard and bounded rendering geometry; browser workflow verifies invalid uploads return 400. |
| `algorithmic-complexity.csv-headers` | Parse complete logical records with `csv.reader`; reject oversized headers and rows before a DataFrame exists. Normalize headers with a set and ensure unique resulting names. | Binary/text multiline-header bypass reproductions are rejected before table allocation. BOM, embedded commas/newlines, duplicates, row/column limits and reusable input streams are covered. The existing 300,000-column test passes. |
| `anonymization.fail-open-id-column` | Require one exact normalized identifier header. Preserve original headers during CLI input so duplicates cannot be hidden by importer renaming. On failure, exit nonzero before creating or overwriting output; remove personal headers with `is_pii`. | Missing/default `student_id`, explicit selection, ambiguous/duplicate headers and preservation of an existing output file are tested. |
| `csv-formula-injection.offline-export` | Streamlit downloads use `assignments_csv`, the shared exporter used by the hosted engine. | An AppTest captures the actual offline CSV download and parses formula-leading titles with embedded commas/newlines. Additional tests cover all six guarded leading characters in identifiers and titles. |

## Validation on the remediated worktree

- `.venv/bin/python -m pytest -q`: **133 passed**.
- `node --test 'src/**/*.test.mjs'`: **33 passed** after the local continuation; includes in-browser XLSX cleaning
  round trips through openpyxl and the real Next ESLint rule's replacement-glob integration.
- `npm run lint`, `npm run typecheck`, `npm run build`: **passed**.
- `npm run e2e`: **42 steps passed**, using only loopback Auth and Firestore emulators. Includes concurrent run and
  version writes (exactly one succeeds), stale-finalize rejection, access-role administration, direct Firestore
  read/write denial for anonymous and signed-in users, audit checks, disabled/forged-token rejection and sign-out
  state clearing. Existing emulator data was exported and restored before restarting the updated engine.

## Dependency follow-up

GitHub's existing Dependabot alert #1 identified transitive `uuid@9.0.1`, pulled in by Firebase Admin's
`@google-cloud/storage -> gaxios` dependency. The override and lockfile now select **11.1.1**, a patched version
listed in the [maintainer advisory](https://github.com/uuidjs/uuid/security/advisories/GHSA-w5hq-g745-h8pq).
The installed `gaxios` uses `v4()` for multipart boundaries; a loopback multipart request and a fresh Firebase Admin
read from the emulator both passed after the upgrade. JavaScript tests, lint and the production build passed again.
`npm audit --omit=dev` reports **zero vulnerabilities** on this lockfile.

The full development audit also identified `fast-glob -> micromatch -> braces@3.0.3` through Next's ESLint plugin.
A version-scoped override replaces that plugin's single synchronous directory-glob dependency with
`tinyglobby@0.2.17`, removing the affected chain. Next's actual root-directory consumer and internal-link lint
rule pass a fixture integration test, including monorepo brace patterns. Lint, typecheck and build pass, and the
**full `npm audit` now reports zero vulnerabilities**, including development dependencies.

**Round 2 (2026-10-31): glob and minimatch.** Two advisories published 2026-10-30,
[GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4) (glob <= 14.0.1) and
[GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) (minimatch < 11.0.1), made the full audit
21 moderate entries (6 of them in the runtime tree). No parent has a release that drops them: Firebase Admin's
`google-gax` 5.x and `gcp-metadata` need `rimraf@5` (glob 10, minimatch 9), typescript-eslint needs minimatch ^10,
and eslint 9 and its plugins need minimatch ^3. Two overrides in `package.json` fix what can be fixed:

- `"glob": "14.0.3"`: the runtime chain. Neither `google-gax` nor `gaxios` requires rimraf or glob (loading
  `firebase-admin/firestore` and calling `getFirestore()` loads none of them), so this removes dead weight that was
  flagged, and `npm audit --omit=dev` is back to zero.
- `"minimatch@^10": "11.0.3"`: only the range typescript-eslint asks for (it uses the named `minimatch` export, which
  11 keeps). **Never a blanket `"minimatch"` override**: minimatch 11 is not a function, and eslint,
  `@eslint/eslintrc`, `eslint-plugin-react` and `eslint-plugin-jsx-a11y` call `require("minimatch")(...)`, so whole
  rules would break whenever they run. **Never npm's suggested fix** either: it is a downgrade to eslint 4 /
  eslint-config-next 0.2.4.

The lockfile was regenerated with `npm install`; `npm ci` from it reproduces it byte for byte, typecheck, lint, every
`src/lib` test and a Firebase Admin load all pass, and `src/lib/ci-deps.test.mjs` holds the overrides and the
resolved versions. `npm ls minimatch` marks the hoisted minimatch 11.0.3 "invalid" and exits 1: it compares the
override against typescript-estree's own `^10.2.2` range. That is cosmetic and expected; nothing in CI runs `npm ls`.

**Update 2026-11-19: the full audit is zero again.** `npm audit` reports 0 vulnerabilities for the whole tree,
development dependencies included, and `npm audit --omit=dev` is still 0. Nothing in `package.json` or the lockfile
changed for this. The advisory did: GHSA-g3hv-75wg-m249 now covers minimatch `>=7.0.0 <11.0.1` only (it read
`< 11.0.1` when the paragraph below was written), so the six copies of minimatch 3.1.5 under the ESLint tooling are
outside it. Both overrides stay: without `"minimatch@^10": "11.0.3"` typescript-eslint would get a 10.x, which is
inside the range. CI still gates the runtime tree only (`npm audit --omit=dev --audit-level=moderate`). The next
paragraph is the record of 2026-10-31 and no longer describes today's audit.

**Remaining on 2026-10-31: 15 moderate entries, development only, not affected.** They were the six copies of minimatch 3.1.5 under
eslint 9.39.5, `@eslint/config-array`, `@eslint/eslintrc`, `eslint-plugin-import`, `eslint-plugin-jsx-a11y` and
`eslint-plugin-react`, and the packages npm lists because they depend on them (`eslint-config-next`,
typescript-eslint's packages, `@next/eslint-plugin-next`, `@eslint-community/eslint-utils`). The advisory's flaw is in
minimatch's `firstPhasePreProcess` (pattern optimization level 2 and up), which minimatch 3.1.5 does not contain: the
3.x copies sit inside the advisory's broad version range without its code. They run only in `npm run lint`, on this
repository's own ESLint config patterns and file paths, never in the build output or on a request. There is no
compatible upgrade (the latest eslint 9 packages still need minimatch ^3; eslint 10 needs minimatch ^10 and the
plugins stop at eslint ^9). CI therefore gates `npm audit --omit=dev --audit-level=moderate`, the tree that ships.
**Re-check** when eslint, `@eslint/eslintrc` or the react/import/jsx-a11y plugins move to minimatch >= 11.0.1, or
when eslint-config-next supports eslint 10: then drop the scoped override and gate the full audit again.

**Ruff (round 2).** `ruff==0.17.1` is pinned in `requirements-dev.txt` (and the hashed `requirements-ci.txt`, from
`npm run lock:py`), `ruff.toml` writes the rule set out (`E4`, `E7`, `E9`, `F`: Ruff's pre-0.17 defaults, pyflakes plus
pycodestyle E4/E7/E9, chosen because the code passes them; an upgrade cannot change them), and CI runs `ruff check .`. The nine findings were fixed in the code (four unused imports, three
ambiguous `l` names, a lambda assigned to a name, and a duplicate `"MSISPM"` key with the same value). The code was
never formatted by Ruff (`ruff format` would rewrite 60 of 63 files), so there is no format check.

**CI (round 2).** Push runs only on `main` and `testing` (pull requests cover the rest), a newer push cancels the
older run of the same workflow and branch, every job has a timeout, and the runner is pinned to `ubuntu-24.04`
(`ubuntu-latest` moves to Ubuntu 26, under the Java 21 step). CI also runs the npm audit gate above, Ruff, and
`node scripts/webgpu-spike.mjs --dry --cases <set>` for each of `dev`, `heldout`, `heldout2` and `heldout3` (Ask's measurement references, no browser or model; the frozen `accept1` set is never run in CI). **No CI job has started
since 2026-10-17 22:04Z**: the last executed run is 39072322751 (`main`, success, 2026-10-17 21:46Z), and from
39073576771 (2026-10-17 22:04Z) on every job is refused before it starts with "The job was not started because recent account
payments have failed or your spending limit needs to be increased" (the repository is private). Only the account
owner can fix that, in GitHub's Billing & plans; until a run at the release commit actually executes, CI is not green
and local passes are not CI results. **Update 2026-11-25:** CI and Trivy no longer have a push trigger. Push review
(`push-review.yml`) runs them on every branch push, `main` and `testing` included, and there a push of a different
commit cancels nothing. Pull requests run them directly (docs/HANDOFF.md, "Push review").
See [ISSUE_VERIFICATION.md](ISSUE_VERIFICATION.md) for issue-by-issue evidence and user verification steps.

## Remaining boundaries

This is a remediation record, not a new repository-wide scan. The original scan's coverage remains **partial**:
it deferred a consistent immutable-snapshot review because files changed during that scan. Production Firebase
rules, IAM and Vercel configuration were not validated or changed during this remediation.

Before production release, follow [DEPLOYMENT.md](DEPLOYMENT.md): set a random `SIGNIN_AUDIT_KEY`; remove the retired
`SUPER_ADMIN_EMAILS`, `REAL_DATA_APPROVED`, `ALLOWED_EMAILS` and `ADMIN_EMAILS` settings and all emulator variables;
assign users through Access. Confirm deployment protection and deployed Firestore rules. Keep the release in draft
until those environment checks are complete.

Corrected 2026-11-19: this paragraph used to say to configure `SUPER_ADMIN_EMAILS` and to set `REAL_DATA_APPROVED=0`.
The app reads neither any more. The App owner is a database record, not an address list, and real Andrew IDs are the
normal term mode (`realDataApproved()` always answers true; [SECURITY.md](SECURITY.md)). Settings › System lists
either one if it is still set in Vercel.
