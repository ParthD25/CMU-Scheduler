// node --test src/lib/brand.test.mjs — round 9, the sidebar: the red Heinz College block at the top left (CMU red with
// white text, readable: WCAG contrast 4.5:1 or more for its small lines), the Rooms nav item for every staff role, the
// role label that names a co-owner, and the integrity banner for owner powers. Source pins on AppShell and its styles.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const src = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const shell = src("../components/AppShell.tsx");
const css = src("../components/components.css");
const globals = src("../app/globals.css");

/** WCAG relative luminance of an [r, g, b] in 0–255. */
const lum = (rgb) => {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
/** `alpha` white over `bg`, as the browser paints it. */
const whiteAt = (alpha, bg) => bg.map((v) => alpha * 255 + (1 - alpha) * v);

test("the brand block is CMU red with white text, and every line of it reads at 4.5:1 or more", () => {
  const red = globals.match(/--red: (#[0-9a-f]{6});/i)?.[1];
  assert.equal(red?.toLowerCase(), "#c41230", "CMU red");
  const block = css.match(/\.spine-brand \{([^}]*)\}/)?.[1] ?? "";
  assert.match(block, /background: var\(--red\);/);
  assert.match(block, /color: #fff;/);
  const small = css.match(/\.spine-brand \.spine-eyebrow,\s*\.spine-brand \.spine-product \{\s*color: rgb\(255 255 255 \/ ([0-9.]+)\);/);
  assert.ok(small, "the small lines are white at a set opacity");
  const alpha = Number(small[1]);
  assert.ok(contrast([255, 255, 255], hex(red)) >= 4.5, "the college name");
  const c = contrast(whiteAt(alpha, hex(red)), hex(red));
  assert.ok(c >= 4.5, `the eyebrow and product line: ${c.toFixed(2)}:1`);
  assert.match(css, /\.spine-college::after \{[^}]*background: #fff;/, "the short rule under the name is white on the red");
  // the markup is unchanged: CMU, Heinz College, the product
  assert.match(shell, /<p className="spine-eyebrow">Carnegie Mellon University<\/p>\s*<p className="spine-college">Heinz College<\/p>\s*<p className="spine-product">Program Scheduler<\/p>/);
});

test("a Rooms nav item under Records for every staff role; the role label names a co-owner; the banner follows owner powers", () => {
  const records = shell.slice(shell.indexOf('<ul aria-labelledby="nav-records">'), shell.indexOf("</nav>"));
  assert.match(records, /<NavItem href="\/rooms" active=\{path === "\/rooms"\} icon=\{DoorOpen\}>\s*Rooms\s*<\/NavItem>/);
  const before = records.slice(0, records.indexOf('href="/rooms"'));
  assert.ok(!/\{(canEdit|canDownload|owner|role)[^}]*&&\s*\(\s*$/.test(before.trimEnd()), "not behind a role check");
  // round 10 (O2): then the platform operator
  assert.match(shell, /owner \? "App owner · Super admin" : coOwner \? "Co-owner · Super admin" : operator \? "Platform operator · Super admin" : ROLE_LABEL\[role\]/);
  assert.match(shell, /\{ownerPowers && <IntegrityBanner \/>/);
  assert.ok(!/\{owner && <IntegrityBanner/.test(shell));
});
