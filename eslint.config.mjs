import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  // .claude/worktrees: the build agents' git worktrees (each a full copy, some with their own .next); never linted here
  // docs/round2/work (2026-10-31): the round's archived scratch (repros, splice fragments), kept as evidence, not built
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts", ".venv/**", "node_modules/**", ".claude/worktrees/**", "docs/round2/work/**"]),
]);
