// node --test src/lib/ask-header.test.mjs — round 9 (owner's ask): Ask is a fixed button in the page header that opens
// a panel docked on the right; no floating button. Source pins on AppShell, AskLauncher and their styles: the button
// sits in the header bar and keeps the "Open Ask" name, the panel keeps the dialog role and opens with show() (non-modal),
// Esc and the close button put focus back, the chip reads the run from the app (QA D3), and a wide screen makes room.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const src = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const shell = src("../components/AppShell.tsx");
const launcher = src("../components/AskLauncher.tsx");
const css = src("../components/AskLauncher.module.css");
const shellCss = src("../components/components.css");

test("the Ask button sits in the header bar, once; the panel is mounted once, inside the protected wrapper", () => {
  const bar = shell.slice(shell.indexOf('<div className="main-bar">'), shell.indexOf("{!liveOn"));
  assert.ok(bar.length > 0, "a header bar at the top of <main>");
  assert.doesNotMatch(bar, /DataModeStamp/, "no data-mode stamp in the bar");
  assert.match(bar, /\{ask && <AskHeaderButton ask=\{ask\} open=\{askShown\}/);
  assert.equal(shell.match(/<AskHeaderButton /g)?.length, 1);
  assert.equal(shell.match(/<AskLauncher /g)?.length, 1);
  const protectedPart = shell.slice(shell.indexOf("<ProtectedData"), shell.indexOf("</ProtectedData>"));
  assert.match(protectedPart, /\{ask && <AskLauncher ask=\{ask\} open=\{askShown\} onClose=\{closeAsk\} \/>\}/, "its student data is protected like the page's");
  assert.match(shell, /const ask = useAskState\(\);/, "one state for the button and the panel");
  assert.match(shell, /<div className=\{cx\("app", askShown && "ask-open"\)\} style=\{/);
  assert.match(shell, /const closeAsk = useCallback\(\(\) => \{\s*setAskOpen\(false\);\s*askButton\.current\?\.focus\(\);\s*\}, \[\]\);/, "closing puts focus back on the button");
});

test("no floating button: the header button keeps the accessible name; the panel is a non-modal dialog", () => {
  assert.ok(!/\bfab\b/.test(launcher) && !/\.fab\b/.test(css), "the round floating button is gone");
  assert.ok(!/showModal\(/.test(launcher), "non-modal: the page stays usable beside the panel");
  assert.match(launcher, /if \(open && !d\.open\) d\.show\(\);/);
  assert.match(launcher, /aria-label="Open Ask"/);
  assert.match(launcher, /aria-haspopup="dialog"/);
  assert.match(launcher, /aria-expanded=\{open\}/);
  assert.match(launcher, />\s*Ask\s*<\/Button>/, "the visible word is Ask (in the name 'Open Ask')");
  assert.match(launcher, /<dialog\s+ref=\{ref\}\s+id="ask-panel"/, "a <dialog>: the dialog role the e2e and V3 selectors use");
  assert.match(launcher, /aria-labelledby=\{titleId\}/);
  assert.match(launcher, /aria-label="Close Ask" onClick=\{onClose\}/);
  // Esc: a non-modal dialog gets no cancel event, so the panel handles it, but not an Esc meant for a confirm inside
  assert.match(launcher, /e\.key === "Escape" && !e\.defaultPrevented && \(e\.target as Element\)\.closest\("dialog"\) === e\.currentTarget/);
  assert.ok(!/::backdrop/.test(css), "no backdrop: nothing covers the page");
});

test("QA D3: the chip reads the run the app knows (currentRun, the head run) and says Loading… until it is known", () => {
  assert.match(launcher, /const \{ term, terms, user, canEdit, accessUnconfirmed, runId, versionId, currentRun \} = useApp\(\);/);
  assert.match(launcher, /const \{ run, version, loading \} = useRunData\(\);/);
  assert.match(launcher, /known: \[currentRun, term\.headRun\],/);
  assert.match(launcher, /headRunId: term\.headRunId,/);
  assert.match(launcher, /\{askContextLine\(termName, termStatus, chip\)\}/);
});

test("the panel docks under the header bar on the right; a wide screen makes room, and the toasts move beside it", () => {
  assert.match(css, /\.sheet \{[^}]*position: fixed;[^}]*inset: var\(--main-bar-h\) 0 0 auto;[^}]*width: var\(--ask-width\);/s);
  assert.match(shellCss, /\.main-bar \{[^}]*position: sticky;[^}]*top: 0;[^}]*height: var\(--main-bar-h\);/s);
  assert.match(shellCss, /@media \(min-width: 1200px\) \{\s*\.app\.ask-open \.main \{\s*padding-right: var\(--ask-width\);/);
  assert.match(shellCss, /\.app\.ask-open \.toasts \{\s*right: calc\(var\(--ask-width\) \+ 16px\);/);
  assert.ok(!/floating Ask/.test(shellCss.replace(/no floating Ask button any more/, "")), "nothing makes room for a floating button");
});

test("round 9 review: the panel draws the viewer's watermark itself (a fixed box beside the page on a wide screen)", () => {
  const pd = src("../components/ProtectedData.tsx");
  // the wrapper hands the viewer down only while protection is on; the panel's copy draws the same tile
  assert.match(pd, /const viewer = useMemo\(\(\) => \(active \? \{ email, ip \} : null\), \[active, email, ip\]\);/);
  assert.match(pd, /<WatermarkViewer\.Provider value=\{viewer\}>/);
  assert.match(pd, /export function ProtectedWatermark\(\) \{\s*const viewer = useContext\(WatermarkViewer\);\s*return viewer \? <Watermark email=\{viewer\.email\} ip=\{viewer\.ip\} \/> : null;/);
  assert.match(launcher, /import \{ ProtectedWatermark \} from "\.\/ProtectedData";/);
  const dialog = launcher.slice(launcher.indexOf('id="ask-panel"'), launcher.indexOf("</dialog>"));
  assert.match(dialog, /<\/div>\s*<ProtectedWatermark \/>\s*$/, "inside the panel (position: fixed anchors it), over the box");
  assert.match(css, /\.sheet \{[^}]*position: fixed;/s, "the panel is positioned, so the watermark's inset: 0 covers it");
  assert.ok(!/is watermarked/.test(launcher), "no claim the page's watermark covers it");
});

test("2026-10-30 (round 11): the drawer can be made wider or narrower; the shell sets the width inline only when stored", () => {
  // AppShell: the stored width (null on the server and when nothing is stored) goes on .app; otherwise the CSS default
  assert.match(shell, /import \{ askWidthOnServer, askWidthSnapshot, subscribeAskWidth \} from "@\/lib\/ask-width";/);
  assert.match(shell, /const askWidth = useSyncExternalStore\(subscribeAskWidth, askWidthSnapshot, askWidthOnServer\);/);
  assert.match(shell, /style=\{askWidth === null \? undefined : \(\{ "--ask-width": `min\(\$\{askWidth\}px, 100vw\)` \} as CSSProperties\)\}/);
  assert.match(shellCss, /\.app \{[^}]*--ask-width: min\(460px, 100vw\);/s, "the CSS default stays");
  // the handle is the sheet's first child; the watermark stays last (the round 9 test above pins that)
  assert.match(launcher, /aria-labelledby=\{titleId\}[\s\S]*?>\s*<ResizeHandle \/>\s*<div className=\{s\.inner\}>/);
  const handle = launcher.slice(launcher.indexOf("function ResizeHandle()"), launcher.indexOf("function PlansBox("));
  for (const attr of [/role="separator"/, /aria-orientation="vertical"/, /aria-label="Resize Ask"/, /aria-valuemin=\{ASK_WIDTH\.min\}/, /aria-valuemax=\{ASK_WIDTH\.max\}/, /aria-valuenow=\{width\}/, /tabIndex=\{0\}/]) {
    assert.match(handle, attr);
  }
  assert.match(handle, /setPointerCapture\(e\.pointerId\)/);
  assert.match(handle, /onDoubleClick=\{\(\) => commit\(null\)\}/, "a double-click resets");
  // the keys: only these are taken, so Esc still reaches the panel's own handler
  assert.match(handle, /ArrowLeft: width \+ ASK_WIDTH\.step,\s*ArrowRight: width - ASK_WIDTH\.step,\s*Home: ASK_WIDTH\.min,\s*End: Infinity,\s*Enter: null,/);
  assert.match(handle, /if \(!Object\.hasOwn\(keys, e\.key\)\) return;[^\n]*\n\s*e\.preventDefault\(\);/);
  assert.ok(!/Escape/.test(handle), "the handle leaves Esc alone");
  assert.match(css, /\.resize \{[^}]*position: absolute;[^}]*cursor: col-resize;[^}]*touch-action: none;/s);
  assert.match(css, /@media \(max-width: 719px\) \{\s*\.resize \{\s*display: none;/, "no handle on a narrow screen");
});

test("round 9 review: Esc on a confirm inside the box closes the confirm, not the panel", () => {
  // React sends a nested <dialog>'s close event up to the panel's onClose too: only the panel's own close counts
  assert.match(launcher, /onClose=\{\(e\) => \{\s*if \(e\.target === e\.currentTarget\) onClose\(\);\s*\}\}/);
});

test("round 9 review: Ask going away closes the panel, so it doesn't reopen by itself and take focus", () => {
  assert.match(shell, /if \(askOpen && !ask\) setAskOpen\(false\);\s*const askShown = askOpen && !!ask;/);
});

test("round 9 review: anchor jumps land below the sticky header bar", () => {
  assert.match(shellCss, /:root \{[^}]*--main-bar-h: 52px;/s, "on :root, so html can read it");
  assert.ok(!/\.app \{[^}]*--main-bar-h/s.test(shellCss), "defined once");
  assert.match(shellCss, /html:has\(\.main-bar\) \{\s*scroll-padding-top: var\(--main-bar-h\);/);
});

test("round 10 (integration): while an editor's run is still loading the panel waits for plans mode, never a questions box first", () => {
  // the questions box was replaced by the plans box once the run loaded, dropping a question typed meanwhile, its
  // answer, or Stop's "your question is back in the box"
  assert.match(launcher, /const runPending = loading && !run && canEdit && term\?\.status === "open" && !accessUnconfirmed && !!runId && !!versionId;/);
  assert.match(launcher, /const mode = runPending \? "plans" : askLauncherMode\(/);
  assert.match(launcher, /if \(mode === "plans" && !loaded && !runPending\) return null;/);
  assert.match(launcher, /\{mode === "plans" && !plans \? \(\s*<p className="small muted" role="status">\s*Loading the run on screen…/);
});
