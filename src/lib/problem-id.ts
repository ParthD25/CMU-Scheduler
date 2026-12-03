// A problem id names one pattern of one kind of problem (a clashing pair, an unplaced course+reason, a section over
// the max) so an "acknowledge" audit event can accept it for one run. Shared by the server (store.ts, which validates
// the posted item against the version), the types and lib/problems.ts (which builds the groups); it has no
// dependencies so both sides can import it. Warnings are grouped the same way but never acknowledged, so their ids
// are type-only: isProblemId refuses them.
// EGM review (2026-11-11): "fire" is the students the build's fire limit transferred from a full room's section to
// another of the course (kept locked there): information for the admin, acknowledged like a section past its max.
export type ProblemKind = "conflict" | "unplaced" | "fire" | "over_max" | "warning";
export type ProblemId = `${ProblemKind}:${string}`;
export const isProblemId = (v: unknown): v is ProblemId => typeof v === "string" && /^(conflict|unplaced|fire|over_max):.{1,300}$/.test(v);
/** The fire group of the students transferred from section `from` to section `to` ("fire:94-804 B1|94-804 B2"). */
export const fireProblemId = (from: string, to: string): ProblemId => `fire:${from}|${to}`;

/** The words every "requirement not met" reason holds: the engine's UNMET with its colon (scheduler/engine.py
 *  _list_unmet, the row the build's last step adds for a requirement left with no course and no row). They start the
 *  engine's own reason; when a Build page released a locked row of that course, its clash stands in front of them
 *  (build-schedule-seed.ts markReleasedUnplaced), so they are looked for anywhere in the text, as webapi._reports does. */
export const UNMET_MARK = "requirement not met:";
export const isUnmetReason = (reason: string): boolean => reason.includes(UNMET_MARK);

/** The build may prepend a released-lock explanation to a saved choice gap. */
export const isChoiceGapReason = (reason: string): boolean => /(?:^| and was not kept; )(?:choice needed|neither option offered)/i.test(reason);

/** How many characters of a reason an unplaced id keeps. */
const ID_REASON_CHARS = 200;
/** The characters digest() returns. */
const DIGEST_CHARS = 11;
/** A 53-bit digest of a text as 11 base-36 characters (the two mixed 32-bit passes known as cyrb53). It only keeps two
 *  ids apart: nothing secret is hashed and nothing is read back from it. The same on the server and in the browser. */
function digest(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36).padStart(DIGEST_CHARS, "0");
}

/** The first 188 UTF-16 units of a long reason, or 187 when the 188th and 189th are the two halves of one character. */
function keptOf(reason: string): string {
  const n = ID_REASON_CHARS - DIGEST_CHARS - 1;
  const last = reason.charCodeAt(n - 1);
  const next = reason.charCodeAt(n);
  return reason.slice(0, last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff ? n - 1 : n);
}

/** The engine's reason can run past 300 chars for a course with many sections; the id holds at most 200 of them (the
 *  table still shows the whole text). One place, so the server's check matches what the browser posts.
 *  A reason is its own student's words (the courses they hold, their own week, a released row's clash), and two can
 *  agree for 200 characters and differ after: the clash a Build page puts in front of a released row makes that easy.
 *  One id for both showed the second student under the first one's words, and an acknowledgement of one accepted the
 *  other. So a reason longer than 200 characters keeps its first 188, "~" and a digest of the whole text, 200 in all,
 *  and two reasons that differ get two ids (two texts with one 53-bit digest are not expected, and groupProblems keeps
 *  them on two lines even then). A reason of 200 characters or fewer keeps the id it always had. 2026-11-22 (review of
 *  #170): first for "requirement not met" reasons; round 6: for every long reason, so an acknowledgement saved before
 *  this change for a long reason of another kind (it named the first 200 characters) no longer matches, and that row
 *  asks again once. The lengths are UTF-16 units. Round 7: the 188 units end one unit earlier when they would end inside
 *  a character outside the BMP (an emoji, two units), so an id never holds half of one: Firestore stored U+FFFD in its
 *  place, and the line never showed as acknowledged. */
export const unplacedProblemId = (course: string, reason: string): ProblemId =>
  reason.length > ID_REASON_CHARS ? `unplaced:${course}|${keptOf(reason)}~${digest(reason)}` : `unplaced:${course}|${reason}`;
