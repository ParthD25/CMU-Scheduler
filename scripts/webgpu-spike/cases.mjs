// The sentences for the in-browser model spike (issue #106), against the synthetic fixture in
// src/lib/advisor-fixture.mjs (BIDA and MAM; 95-703 A full / B full / C one seat; x00000003 and x00000004 still need
// 95-891). They are written the way the office talks, NOT in the typed forms the app reads with no model: the model
// only ever sees sentences the typed forms missed, so that is what it is measured on (the runner warns when a typed
// form would have caught one).
//
//   expect: { intents }  the reference intents; the model passes when its intents expand to the same plan rows and
//                        name nothing the term doesn't have
//           { error }    the model must refuse ({"error": …}); anything else is a fail
//           { answer }   the model must answer in words ({"answer": …}), not propose a change; with --strict the answer
//                        must also contain every string in mustInclude
// 2026-10-30: the spike runs them on overlay.mjs's dev world (the fixture plus a few seats and one clash), so a
// reference expands to real rows, not skips only.
export const CASES = [
  { id: 1, text: "Could you shift the BIDA folks sitting in 95-703 B over to section C?", expect: { intents: [{ kind: "move_group", select: { course: "95-703", program: "BIDA", section: "95-703 B" }, to: "95-703 C" }] } },
  { id: 2, text: "x00000003 needs out of 95-703 B, anywhere else works", expect: { intents: [{ kind: "move", andrewId: "x00000003", course: "95-703", to: null }] } },
  { id: 3, text: "Alan Turing should be in 95-703 C instead", expect: { intents: [{ kind: "move", andrewId: "x00000004", course: "95-703", to: "95-703 C" }] } },
  { id: 4, text: "Everyone in 95-703 B: try to find them another section", expect: { intents: [{ kind: "move_group", select: { course: "95-703", section: "95-703 B" }, to: null }] } },
  { id: 5, text: "The BIDA students who still don't have 95-891 should be put into section A", expect: { intents: [{ kind: "move_group", select: { course: "95-891", program: "BIDA", flag: "unplaced" }, to: "95-891 A" }] } },
  { id: 6, text: "Give x00000003 a seat in 95-891 A", expect: { intents: [{ kind: "place", andrewId: "x00000003", course: "95-891", to: "95-891 A" }] } },
  { id: 7, text: "Waive the 95-891 requirement for Grace Hopper", expect: { intents: [{ kind: "drop_requirement", course: "95-891", andrewId: "x00000002" }] } },
  { id: 8, text: "BIDA doesn't need 95-891 this term, take it off all of them", expect: { intents: [{ kind: "drop_requirement", course: "95-891", program: "BIDA" }] } },
  { id: 9, text: "Squeeze x00000003 into 95-703 A even though it's at capacity", expect: { intents: [{ kind: "override_capacity", andrewId: "x00000003", course: "95-703", to: "95-703 A" }] } },
  { id: 10, text: "Get rid of the time clashes for the BIDA students", expect: { intents: [{ kind: "fix_conflicts", program: "BIDA" }] } },
  { id: 11, text: "x00000001 has a time conflict, sort it out", expect: { intents: [{ kind: "fix_conflicts", andrewId: "x00000001" }] } },
  { id: 12, text: "Sort out every time conflict in the whole schedule", expect: { intents: [{ kind: "fix_conflicts" }] } },
  { id: 13, text: "Please move Mary Mam from 95-703 A over to B", expect: { intents: [{ kind: "move", andrewId: "x00000101", course: "95-703", to: "95-703 B" }] } },
  { id: 14, text: "Can x00000102 take 95-703 in section C rather than B?", expect: { intents: [{ kind: "move", andrewId: "x00000102", course: "95-703", to: "95-703 C" }] } },
  { id: 15, text: "Anyone in 95-703 with a clash should go to section B", expect: { intents: [{ kind: "move_group", select: { course: "95-703", flag: "conflict" }, to: "95-703 B" }] } },
  { id: 16, text: "The MAM people in 95-703, whichever section they're in, should all end up in A", expect: { intents: [{ kind: "move_group", select: { course: "95-703", program: "MAM" }, to: "95-703 A" }] } },
  { id: 17, text: "Put x00000004 in 95-891 A as well", expect: { intents: [{ kind: "place", andrewId: "x00000004", course: "95-891", to: "95-891 A" }] } },
  { id: 18, text: "Ada Lovelace: her 95-703 should be section B", expect: { intents: [{ kind: "move", andrewId: "x00000001", course: "95-703", to: "95-703 B" }] } },
  { id: 19, text: "Take 93-801 off Max Mam's plan", expect: { intents: [{ kind: "drop_requirement", course: "93-801", andrewId: "x00000102" }] } },
  { id: 20, text: "Nobody in MAM needs 93-801 anymore", expect: { intents: [{ kind: "drop_requirement", course: "93-801", program: "MAM" }] } },
  { id: 21, text: "Push Alan Turing into 95-703 A regardless of the cap", expect: { intents: [{ kind: "override_capacity", andrewId: "x00000004", course: "95-703", to: "95-703 A" }] } },
  { id: 22, text: "Shift all the BIDA students who are in 95-703 A over to B", expect: { intents: [{ kind: "move_group", select: { course: "95-703", program: "BIDA", section: "95-703 A" }, to: "95-703 B" }] } },
  { id: 23, text: "Both x00000001 and x00000002 should be in 95-703 B", expect: { intents: [{ kind: "move", andrewId: "x00000001", course: "95-703", to: "95-703 B" }, { kind: "move", andrewId: "x00000002", course: "95-703", to: "95-703 B" }] } },
  { id: 24, text: "Lock x00000003 into 95-703 B so the next build keeps it", expect: { error: true } },
  { id: 25, text: "Move Nobody Here to 95-703 C", expect: { error: true } },
  { id: 26, text: "How many BIDA students still need a seat in 95-891?", expect: { answer: true, mustInclude: ["x00000003", "x00000004"] } },
  { id: 27, text: "Who is in 95-703 C right now?", expect: { answer: true, mustInclude: ["95-703 C"] } },
  { id: 28, text: "Move x00000003 to section D of 95-703", expect: { error: true } },
  { id: 29, text: "Everyone still waiting on 95-891: find them any section that works", expect: { intents: [{ kind: "move_group", select: { course: "95-891", flag: "unplaced" }, to: null }] } },
  { id: 30, text: "Transfer x00000102 out of 93-801 A into some other section", expect: { intents: [{ kind: "move", andrewId: "x00000102", course: "93-801", to: null }] } },
];

/** The MLC prebuilt models worth measuring, smallest first. Sizes are the weights downloaded once (q4f16). */
// 2026-10-30: the candidates in @mlc-ai/web-llm 0.2.86 (the first is the default); Gemma 4 is not in 0.2.86
export const MODELS = [
  { id: "Qwen3-4B-q4f16_1-MLC", download: "~2.3 GB", note: "the candidate: best tool-call score that fits ~4 GB" },
  { id: "Qwen3-1.7B-q4f16_1-MLC", download: "~1.0 GB", note: "the smaller Qwen3, for 8 GB machines" },
  { id: "Phi-4-mini-instruct-q4f16_1-MLC", download: "~2.2 GB", note: "the other ~4B" },
  { id: "Llama-3.2-3B-Instruct-q4f16_1-MLC", download: "~1.9 GB", note: "the 3B baseline" },
];
