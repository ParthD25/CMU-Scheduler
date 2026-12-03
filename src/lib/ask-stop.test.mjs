// node --test src/lib/ask-stop.test.mjs — round 10 (L3): the staff Ask box's Stop. While a question is out, Stop takes
// Ask's place and aborts the request (api.assistantAsk's signal; the route passes req.signal on to the model call,
// pinned in ask-model.test.mjs); the chat says it stopped and the question goes back in the box. An Apply (a write) is
// never given a Stop. Source pins, like the other page checks in this folder (a React component has no node harness).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const box = readFileSync(new URL("../components/AskBox.tsx", import.meta.url), "utf8");
const api = readFileSync(new URL("./api.ts", import.meta.url), "utf8");

test("a question goes out with its own Stop, and Stop replaces Ask while it is out", () => {
  // issue #106: the body is built first, since the browser model's answer goes back with the same one
  assert.match(box, /const stop = new AbortController\(\);\s+stopRef\.current = stop;\s+try \{\s+const body = \{[\s\S]*?\};\s+const res: AskReply = await assistantAsk\(body, \{ signal: stop\.signal \}\);/, "the request carries the Stop's signal");
  assert.match(box, /await assistantAsk\(\{ \.\.\.body, localModel: true, localAnswer: [^)]*\}, \{ signal: stop\.signal \}\)/, "and so does the browser model's answer");
  // round 10 (integration): Stop is its own element with no default action, so the click that stops the question
  // never lands on the submit Ask that takes its place (which sent the question straight back out)
  assert.match(box, /\{busy === "ask" \? \(\s+\/\/ round 10 \(L3\)[^\n]*\n(\s+\/\/[^\n]*\n)+\s+<Button\s+key="stop"\s+type="button"\s+icon=\{CircleStop\}\s+onClick=\{\(e\) => \{\s+e\.preventDefault\(\);\s+stopRef\.current\?\.abort\(\);\s+\}\}\s+>\s+Stop\s+<\/Button>\s+\) : \(\s+<Button key="ask" type="submit"/);
  assert.doesNotMatch(box, /"Asking…"/, "no disabled Asking… button while a Stop is offered");
  assert.match(api, /export const assistantAsk = \(\s+body: \{[\s\S]*?\},\s+opts\?: RequestOptions,\s+\) =>/, "the wrapper takes the options (F1)");
  assert.match(api, /withLimit\(opts, ASK_TIMEOUT_MS\),\s+\);/);
});

test("a stopped question says so in words and goes back in the box; any other failure is still an error", async () => {
  assert.match(box, /if \(stopped\(err\)\) \{[^}]*add\(\{ role: "ask", text: ASK_STOPPED_TEXT \}\);\s+setText\(\(now\) => now \|\| q\);\s+\} else add\(\{ role: "ask", text: errorText\(err\), error: true \}\);/);
  assert.match(box, /finally \{\s+stopRef\.current = null;\s+setBusy\(null\);/);
  const words = box.match(/export const ASK_STOPPED_TEXT = "([^"]+)";/)?.[1];
  assert.equal(words, "Stopped. Nothing was changed; your question is back in the box.");
  assert.doesNotMatch(words, /\d/, "no seconds");
});

test("an Apply is a write: it is never given a Stop", () => {
  const apply = box.slice(box.indexOf("async function apply("), box.indexOf("/** An undo saved"));
  assert.ok(apply.includes("createVersion(termId, runId, {"));
  assert.doesNotMatch(apply, /signal/);
});
