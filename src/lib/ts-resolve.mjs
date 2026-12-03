// Test helper: the lib uses extensionless relative imports (bundler style) and the "@/…" alias (tsconfig paths); let
// Node find the .ts files. Import this first, then load modules with `await import("./x.ts")` (static imports run
// before hooks exist).
import { statSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const SRC = new URL("../", import.meta.url); // src/
const isFile = (path) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** "@/lib/x" → src/lib/x.ts (or .tsx, or …/index.ts). */
function aliased(spec) {
  const base = fileURLToPath(new URL(spec.slice(2), SRC));
  const hit = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find(isFile);
  return hit ? pathToFileURL(hit).href : null;
}

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith("@/")) {
      const url = aliased(spec);
      if (url) return next(url, ctx);
    }
    try {
      return next(spec, ctx);
    } catch (err) {
      if (/^\.\.?\//.test(spec) && !/\.\w+$/.test(spec)) return next(`${spec}.ts`, ctx);
      // "next/server" (a package subpath with no exports map entry): the bundler finds next/server.js.
      if (/^next\/[\w-]+$/.test(spec)) return next(`${spec}.js`, ctx);
      throw err;
    }
  },
});
