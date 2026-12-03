import { HttpError, json, permissionsOfUser, readBody, requireRole, requireTermAccess, route, type User } from "@/lib/firebaseAdmin";
import { answerFromData, asksForAccess, EXPORT_RE, TOO_BROAD, unknownIdRefusal, unknownStudentIds, type AskScope } from "@/lib/advisor-ask";
import { asksForChange, asksToContact, finalNoProposals, NO_ACCESS_CHANGES, NO_MESSAGES, parseChangeCommand, STAFF_READ_ONLY_ASK } from "@/lib/ask-auto";
import {
  expandAskIntents,
  idListOfCommand,
  intentOfCommand,
  listIntentsOf,
  asksForAnalysis,
  looksLikeQuestion,
  namesInRequest,
  noModelHint,
  noModelQuestionsHint,
  NOT_HEAD_RUN,
  newerUploadId,
  notInRunReply,
  notUnderstood,
  overMaxAcrossCourses,
  parseAskIntents,
  parseGroupCommand,
  parseIdListCommand,
  planIntro,
  recognizesNothing,
  refineIntents,
  resolveIntentStudents,
  STILL_MANUAL,
  STILL_MANUAL_RE,
  UNDO_NOTHING,
  UNDO_READ_ONLY,
  UNDO_RE,
  undoOffer,
  unknownWhoRefuses,
  modelWhoGuess,
  VERIFY_RE,
  type AskIntent,
  type AskPlan,
  type HintPath,
  type AskWhere,
  type IdIntents,
  ASK_INTENTS_MAX,
  idListTooLong,
  notLatestVersion,
} from "@/lib/ask-plan";
import {
  answerAcrossTerms,
  courseProgramCount,
  OTHER_TERM_READ_ONLY,
  programsOfDataset,
  scopeForTerm,
  staffTermView,
  termChoice,
  termContextLines,
  termNotOnFile,
  termsInRequest,
  type TermView,
} from "@/lib/ask-terms";
import { ASK_NOT_CONFIGURED, askFitsUnbuilt, askPromptHash, isAskBudgetError, isAskLocalError, localOfferOf, type LocalModelOffer } from "@/lib/ask-model";
import { wordsSource, type AskSource } from "@/lib/ask-source";
import { askShortcutOf } from "@/lib/ask-launcher";
import { answerOrPlain, asksForCount, COUNT_HELP, notRecordedAnswer, scheduleMetric, type MoreNames } from "@/lib/ask-unrecorded";
import { askDownText, fitsBackup } from "@/lib/ask-backup-text";
import type { AskPeople } from "@/lib/ask-privacy";
import { askApiAvailability, askApiErrorOf, noteApiFailure, noteTakeover } from "@/lib/ask-health";
import type { AskProvider } from "@/lib/ask-providers";
import { askFailureReason, askFailureStatus, logAskFailure } from "@/lib/failure-log";
import { noteSchedulingFailure } from "@/lib/scheduling-review";
import type { FailureRecovered } from "@/lib/types";
import { isRoomWrite, parseRoomCommand, roomAnswer, roomPlanOf, roomReadOnlyAnswer, seatsTakenOf, type RoomWorld } from "@/lib/ask-rooms";
import { READ_ONLY_ROOMS } from "@/lib/rooms";
import { getRoomsOnFile, sectionMaxOf, sectionRoomOf } from "@/lib/rooms-store";
import { hasRole } from "@/lib/roles";
import { estimateTokens } from "@/lib/assistant-limits";
import { ANSWER_IN_WORDS, askContextLines, courseLabelIn, staffAskJsonSchema, translateAskIntents, type OtherTermContext } from "@/lib/assistant-ask";
import { askBackOf, followUpViolation, planViolation, QUESTION_NOT_A_PLAN, resolveAskRequest, whoOf, withWho } from "@/lib/ask-resolve";
import { ASK_RATE_PER_HOUR } from "@/lib/assistant-limits";
import { catalogFromDataset, type AssistantCatalog } from "@/lib/assistant-plan";
import { consumeAskQuota, rememberLocalOffer, spendLocalOffer } from "@/lib/assistant-rate";
import { askChangeStatus, headState, listAskHistory, type HeadState } from "@/lib/edits";
import { hardConflicts } from "@/lib/final-check";
import { DOWNLOAD_REFUSAL } from "@/lib/permissions";
import { askBodySchema } from "@/lib/request-schemas";
import { getDataset, getRun, listTermRefs } from "@/lib/store";
import type { Student, Term, TermRef } from "@/lib/types";
import { assertCurrentMember, assistantAskEnabled, defaultWorkspaceId, localModelAllowed } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// round 10 (F4): the model call has its own 20-second limit (ask-model.ts); this bounds the whole request
export const maxDuration = 30;

/** `enabled`: Anthropic can be asked right now (open questions and free-form requests): a usable key, and not every
 *  key skipped by the breaker (workspaces.ts assistantAskEnabled, ask-health.ts). Typed commands work without it. */
export const GET = route(async (req) => {
  await requireRole(req, "viewer");
  // local: the model in the person's browser may stand in when the API model is off or fails (issue #106)
  return json({ enabled: await assistantAskEnabled(), local: await localModelAllowed() });
});

const refOf = (t: Term): TermRef => ({ id: t.id, name: t.name, season: t.season, year: t.year, status: t.status });
const EMPTY_CATALOG: AssistantCatalog = { students: [], sections: [], programs: [] };

/** Another term the request names, read from its own head state: its view for the data answers and its state for the model. */
interface Loaded {
  tv: TermView;
  head: HeadState;
}

/** One other term's stored schedule, or null when it has none yet (never a guess from the term on screen's). Its view
 *  is the staff view the term on screen gets (every section, shared rooms counted together). */
async function loadOtherTerm(who: User, ref: TermRef): Promise<Loaded | null> {
  const t = await requireTermAccess(who, ref.id);
  const head = await headState(t);
  if (!head) return null;
  return { head, tv: staffTermView(refOf(t), head.dataset, head.version.assignments, head.version.unplaced, head.run.number) };
}

/** The rooms as the Rooms page reads them (ask-rooms.ts RoomWorld; 2026-11-05): the term's newest files, the
 *  workspace's saved capacities, the term's section maxes and moved sections, and the seats taken per section on the
 *  working run (its placed students plus the files' enrolled), so a room set below a section's count comes back red.
 *  The workspace's rooms on file (`sheet`) ride beside the term's own files, never as them: a term before its first
 *  upload reads its rooms from the sheet, as the Rooms page does, so "what rooms do we have" on a new term lists them
 *  instead of nothing (PR #131 review), and "remove room HBH 1004" knows a room on file from one the term's files
 *  name, so it offers the Rooms page's own Remove instead of refusing (PR #131 review, Codex). */
async function roomWorld(term: Term): Promise<RoomWorld> {
  const [{ roomCaps: caps, roomSheet }, latest, head] = await Promise.all([
    getRoomsOnFile(term.workspaceId),
    term.latestDatasetId ? getDataset(term.id, term.latestDatasetId).catch(() => null) : Promise.resolve(null),
    headState(term),
  ]);
  const ds = latest?.dataset ?? null;
  return { ds, termId: term.id, sheet: roomSheet, caps, maxes: sectionMaxOf(term.sectionMax), rooms: sectionRoomOf(term.sectionRoom), ...(ds ? { enrolled: seatsTakenOf(ds, head?.version.assignments ?? []) } : {}) };
}

/**
 * The staff Ask (the Ask button in every page's header). One request becomes ONE plan the person applies with one click:
 * typed forms first (one student, or a group: "move every MISM student in 95-703 A to B"), then a question answered
 * from the schedule itself, then the model (only when a key is set up) answering with the same intents. Every intent
 * is expanded and re-checked on the server against the schedule on screen (ask-plan.ts); the model never lists
 * students and never applies anything. A follow-up carries the previous plan's intents, so "only the MISM ones" can
 * narrow it. Counts against the Ask quota; the Apply (POST …/versions, kind batch) counts against the edit quota.
 *
 * Questions reach every term the person can see, for every staff role: the term on screen whatever its status, and
 * the other terms on file a request names ("Fall 2025", "last fall", "compare Fall 2025 with this year"; ask-terms.ts),
 * each answered from its own stored schedule. A term word that fits two terms on file ("Fall 2027" with two Fall 2027
 * terms) is asked about in one sentence before anything is read (#120). Changes stay on the term on screen: a change
 * needs edit rights and an open term, and a change that names another term is refused with one sentence.
 */
export const POST = route(async (req) => {
  // the backup's answer to a pending offer: the Logs entry the offer was waiting for is written once the request is
  // done, as "local_backup" only when that answer was taken (review of PR 2: it was written on spending the offer, so
  // an answer refused after, for a schedule changed between the two POSTs, still read "local_backup")
  const backup: BackupAnswer = { note: null, refused: false, used: false };
  let done = false;
  try {
    const res = await staffAsk(req, backup);
    done = true;
    return res;
  } finally {
    backup.note?.(done && backup.used && !backup.refused ? "local_backup" : "fallback_message");
  }
});

/** The backup's answer on this request: `note` writes its Logs entry with how Ask carried on; `refused`: the route
 *  didn't take the answer (it was for another prompt). */
interface BackupAnswer {
  note: ((recovered: "local_backup" | "fallback_message") => void) | null;
  refused: boolean;
  /** The backup's answer was read (a translate came back with source "local"). A request that returned before that, a
   *  run or version that no longer matches for one, never used it (PR #137 review, Bugbot). */
  used: boolean;
}

async function staffAsk(req: Request, backup: BackupAnswer): Promise<Response> {
  const who = await requireRole(req, "viewer");
  const body = await readBody(req);
  const parsed = askBodySchema.safeParse(body);
  if (!parsed.success) {
    const request = typeof body.request === "string" ? body.request.trim() : "";
    if (!request || request.length > 2000) throw new HttpError(400, "Type a short request (at most 2,000 characters).");
    throw new HttpError(400, "Missing the term.");
  }
  const { request, termId } = parsed.data;
  const perms = permissionsOfUser(who);
  // round 8 (QA A7): every answer says where it came from: the schedule's own rules, or the model (its intents are
  // still expanded and checked against the schedule here; its answers are its own words)
  // issue #106: when the API model is off or fails and the browser has a model, the reply (the answer the person sees
  // now) also carries the prompt for the browser's model; its answer comes back as localAnswer and goes through every
  // check below exactly as the API model's text does
  let offer: { system: string; prompt: string; promptHash: string; schema: Record<string, unknown>; inputTokens: number } | null = null;
  const offerOf = (o: LocalModelOffer) => ({ system: o.system, prompt: o.prompt, promptHash: askPromptHash(o.system, o.prompt), schema: o.schema ?? staffAskJsonSchema(), inputTokens: estimateTokens(o.system) + estimateTokens(o.prompt) });
  // 2026-10-31 (owner's decision): Ask's own model failed or couldn't be reached on this request, so the browser may
  // fetch the backup model in the background (BackupModelStatus); never for a used-up budget or a local-model error
  let modelTrouble = false;
  // 2026-11-09: the reply is Ask's "model unavailable" sentence (ask-backup-text.ts), with the hint it ends on: the chat
  // says it for this computer instead (the backup downloading, or one this computer can't run). too_large: the backup
  // was ready but this question's prompt doesn't fit it.
  let tooLarge = false;
  const reply = (text: string | null, plan: AskPlan | null = null, error: string | null = null, source: AskSource = "rules", downHint: string | null = null) =>
    json({
      error,
      answer: text,
      plan,
      source,
      ...(offer ? { localModel: offer } : {}),
      ...(modelTrouble ? { modelTrouble: true } : {}),
      ...(downHint !== null ? { askDown: { why: tooLarge ? "too_large" : "message", hint: downHint } } : {}),
    });
  type Read = { source: "model" | "local"; ownError?: true; scheduleFact?: true };
  const appSays = (text: string) => reply(text, null, null, "app");
  const words = (t: Read, text: string) => reply(text, null, null, wordsSource(t.source));
  const errorReply = (t: Read, text: string) => t.ownError ? words(t, text) : t.scheduleFact ? reply(text) : appSays(text);
  const downReply = (hint: string) => reply(askDownText({ kind: tooLarge ? "too_large" : "none" }, hint), null, null, "app", hint);
  // any status but deleted: a final or archived term still answers questions from its stored schedule
  const term = await requireTermAccess(who, termId);
  const reviewScope = { termId: term.id, workspaceId: term.workspaceId, runId: null, versionId: null };
  const offerScope = JSON.stringify([who.uid, term.workspaceId, term.id]);
  const noteHostedFailure = (reason: ReturnType<typeof askFailureReason>) => {
    if (req.signal.aborted) return;
    if (reason === "rate_limited") noteSchedulingFailure(reviewScope, "model_busy");
    if (reason === "cut_off") noteSchedulingFailure(reviewScope, "model_unreadable");
    if (reason === "timeout" || reason === "api_down" || reason === "bad_key" || reason === "no_credit") {
      noteSchedulingFailure(reviewScope, "model_unreachable");
    }
  };
  // 2026-11-09: the owner's Logs and Settings › System, for a question Anthropic couldn't answer: why (ask-model.ts names
  // it at the call) and how Ask carried on (the schedule's own answer, or the plain sentence). When the backup on the
  // person's computer was handed the question, both wait for its answer or its failure (the second POST, below), so
  // "local_backup" is written only when the backup answered. 2026-11-14 (re-review): with whose key the reason came
  // from, since the walk can reach the server's Anthropic key behind a saved Groq key
  const noteFailure = (reason: ReturnType<typeof askFailureReason>, status: number | null, recovered: Exclude<FailureRecovered, "retry"> | null, provider: AskProvider | null = null, recordHosted = true) => {
    logAskFailure({ reason, status, recovered, user: who, termId: term.id, workspaceId: term.workspaceId });
    if (provider && recordHosted) noteHostedFailure(reason);
    noteTakeover(recovered ?? "fallback_message", reason, status, provider);
  };
  // a Stop (or a closed tab) is the person's own doing, not a failure: nothing logged
  const noteAskFailure = (e: unknown, recovered: Exclude<FailureRecovered, "retry"> | null) => {
    if (!offer && !req.signal.aborted) noteFailure(askFailureReason(e), askFailureStatus(e), recovered, askApiErrorOf(e)?.provider ?? null);
  };
  // a model call that threw: the browser's model takes the question when it was offered and the prompt fits it (the
  // reply then carries the offer, and the person sees the reply's own text meanwhile); the error underneath, returned
  const takeOver = async (thrown: unknown): Promise<unknown> => {
    const o = localOfferOf(thrown);
    const e = o ? o.reason : thrown;
    if (o) {
      const made = offerOf(o);
      if (fitsBackup(made.inputTokens)) {
        offer = made;
        const reason = askFailureReason(e);
        const provider = askApiErrorOf(e)?.provider ?? null;
        if (provider) noteHostedFailure(reason);
        await rememberLocalOffer(who.email, made.promptHash, { reason, status: askFailureStatus(e), provider }, undefined, offerScope);
      } else tooLarge = true; // too much of the schedule for the backup's context: said so, never a silent nothing
    }
    // 2026-10-31 (owner's decision): the browser may fetch the backup in the background; never for a used-up budget
    // (nor a Stop, 2026-11-09)
    modelTrouble = !isAskLocalError(e) && !isAskBudgetError(e) && !req.signal.aborted;
    return e;
  };
  // 2026-11-14 (re-review): a question too large for every key that could take it in one call (Groq's window, a real
  // 413, or Groq skipped and the server's key failing too) with no backup answering is the question being too broad,
  // as the advisor's is (advisor-store.ts) and as the early check says when no key takes more: never "unavailable",
  // while smaller questions are answered at once. With a backup offer, the reply stays the one shown while it works.
  const tooBroad = (e: unknown): boolean => !offer && askApiErrorOf(e)?.reason === "request_too_large";
  // no model key and no browser model: translateAskIntents answers ASK_NOT_CONFIGURED without a throw, so no catch
  // below sees it; the Logs hear of it here
  const noteNotConfigured = (t: { error: string | null }, recovered: "data_answer" | "fallback_message") => {
    if (t.error === ASK_NOT_CONFIGURED) noteAskFailure(new Error(ASK_NOT_CONFIGURED), recovered);
  };
  // round 10 (F4): a model call is charged to the term's workspace's daily budget and ends with the request
  // the browser's model (issue #106): only when the browser has one and the owner didn't turn the model off
  const local = parsed.data.localModel === true && (await localModelAllowed());
  // 2026-11-20 (ask-privacy.ts, SEC-009): the students a hosted prompt may name, filled in below once the run(s) are
  // read, and what the person typed; every Andrew ID, name and email in them becomes a per-call token before it is sent
  const people: { students: Student[]; typed: string[]; catalog?: AskPeople["catalog"] } = { students: [], typed: [request] };
  const askCall = { workspaceId: term.workspaceId, signal: req.signal, localOk: local, local: local ? (parsed.data.localAnswer ?? null) : null, people };
  // 2026-11-14 (re-review 3): the prompt is built later (translateAskIntents), so its size isn't known at the gates and
  // only keys known refused hold them (ask-model.ts askFitsUnbuilt): a key on a rate limit never blocks a question
  // another key can take, one that fits that key is refused by the call's walk at once, the same way, and one no key
  // takes is told "too large" by the early check, never "unavailable" first
  const modelOn = async (): Promise<boolean> => local || (await assistantAskEnabled(askFitsUnbuilt));
  // 2026-11-09: a question that needed the model, and Anthropic can't be asked: no key at all, or every key refused
  // (re-review 3: a rate limit or a down API is the call's walk's to say). Ask answers at once and never calls the model, so no catch
  // sees it; the owner's Logs and Settings › System hear here. A key the owner switched off, or a budget of 0, is on
  // purpose and is not logged. An outage (not a missing key) gets the "unavailable" sentence, which the chat words for
  // this computer's backup; no key gets the hint alone, which says how to add one. Round 8 (review of PR 170): each
  // with the hint true of it (ask-plan.ts HintPath): Ask's model switched off (the switch under Settings › Model key,
  // or a usable key the daily budget refuses, the server's kill switch) is said as off, an outage never asks for a key
  const modelOff = async (hint: (path: HintPath) => string): Promise<Response> => {
    if (local) return appSays(hint("no_key"));
    const a = await askApiAvailability(askFitsUnbuilt);
    if (!a.reason || a.reason === "off") return appSays(hint("off"));
    noteApiFailure(null, { reason: a.reason, status: null, retryAfterMs: null, skipped: true, provider: a.provider });
    noteFailure(a.reason, null, "fallback_message", a.provider);
    return a.reason === "no_key" ? appSays(hint("no_key")) : downReply(hint("down"));
  };
  // the backup's own failure on this person's pending offer (2026-11-09): the Logs entry the offer was waiting for. A
  // Stop while the backup worked is the person's, but the Anthropic failure before it is not, so it is logged too. A
  // report with no pending offer behind it is charged to the hourly quota, as a question is (review of PR 2: it cost a
  // transaction a try, unlimited).
  if (parsed.data.localFailed) {
    const why = local ? await spendLocalOffer(who.email, parsed.data.localFailed.promptHash, undefined, offerScope) : null;
    if (why) {
      noteFailure(why.reason, why.status, "fallback_message", why.provider, why.scope === undefined);
      if (why.scope === offerScope && parsed.data.localFailed.why === "error") noteSchedulingFailure(reviewScope, "browser_error");
    }
    else {
      const q = await consumeAskQuota(who.email);
      if (!q.ok) throw new HttpError(429, `Ask is limited to ${ASK_RATE_PER_HOUR} requests per hour. Try again in ${q.retryAfterSec}s.`);
    }
    return json({ error: null, answer: null, plan: null, source: "rules" });
  }
  // the browser model's answer to this person's pending offer is that same question: not charged twice (issue #106);
  // its Logs entry, waiting since the offer, is written when this request is done (POST, above): "local_backup" when
  // the answer was taken, "fallback_message" when it was refused
  const spent = parsed.data.localAnswer && local ? await spendLocalOffer(who.email, parsed.data.localAnswer.promptHash, undefined, offerScope) : null;
  if (spent) backup.note = (recovered) => noteFailure(spent.reason, spent.status, recovered, spent.provider, spent.scope === undefined);
  const answering = !!spent;
  const quota = answering ? ({ ok: true } as const) : await consumeAskQuota(who.email);
  if (!quota.ok) throw new HttpError(429, `Ask is limited to ${ASK_RATE_PER_HOUR} requests per hour. Try again in ${quota.retryAfterSec}s.`);

  // Navigation is a typed command. A returned browser-model answer never enters this path.
  const requestedShortcut = askShortcutOf(request);
  if (requestedShortcut === "withdrawal_preview" && parsed.data.localAnswer) {
    return appSays("Ask to open the withdrawal preview, then paste the student IDs there.");
  }
  const shortcut = parsed.data.localAnswer ? null : requestedShortcut;
  if (shortcut === "scheduling_flags") {
    if (!who.owner) return appSays("Only the App Owner can open Scheduling review.");
    await assertCurrentMember(who, term.workspaceId);
    if (await defaultWorkspaceId(who, null) !== term.workspaceId) {
      return appSays("Select a term in your Records workspace to open its scheduling flags.");
    }
    return json({ error: null, answer: "Open Scheduling review to see this workspace’s flags.", plan: null, source: "app", shortcut });
  }
  if (shortcut === "staff_review" || shortcut === "withdrawal_preview") {
    const withdrawals = shortcut === "withdrawal_preview";
    const action = withdrawals ? "preview student withdrawals" : "review unmet requirements";
    if (!perms.canEdit) return appSays(`An editor can ${action} on an open draft.`);
    await assertCurrentMember(who, term.workspaceId);
    if (term.status !== "open" || !term.headRunId || term.finalRunId === term.headRunId || parsed.data.runId !== term.headRunId) {
      return appSays(`Open the latest working draft to ${action}.`);
    }
    const run = await getRun(term.id, term.headRunId);
    if (run.status === "final" || run.headVersionId !== parsed.data.versionId || (withdrawals && run.kind === "baseline")) {
      return appSays(`Open the latest working draft to ${action}.`);
    }
    const answer = withdrawals
      ? "Open the withdrawal preview and paste the student IDs there."
      : "Open Needs Attention to review the working draft’s unmet requirements.";
    return json({ error: null, answer, plan: null, source: "app", shortcut });
  }
  if (!perms.canDownload && EXPORT_RE.test(request)) return appSays(DOWNLOAD_REFUSAL);
  if (asksForAccess(request)) return appSays(NO_ACCESS_CHANGES);
  if (asksToContact(request)) return appSays(NO_MESSAGES);
  if (STILL_MANUAL_RE.test(request)) return appSays(STILL_MANUAL);
  // 2026-10-31: "undo", "undo that change", "undo the most recent change": the newest Ask change on the working run still
  // in effect, offered with its Undo button (the same confirm as a plan card's); the words alone undo nothing
  if (UNDO_RE.test(request)) {
    const canUndo = perms.canEdit && term.status === "open";
    if (!canUndo) return appSays(UNDO_READ_ONLY);
    const last = (await listAskHistory(term, true)).find((i) => i.revertible);
    if (!last) return appSays(UNDO_NOTHING);
    return json({ error: null, answer: undoOffer(last.number, last.request, last.rows), plan: null, source: "rules", undo: { versionId: last.id, versionNumber: last.number, rows: last.rows } });
  }
  // 2026-11-05 (the owner's rule: after the first setup a room is added, removed or resized on the Rooms tab OR through
  // Ask, never by re-uploading the workbook): a sentence about a room is read here, before the term words, the student
  // forms, the data answers and the model (ask-rooms.ts). Reads answer from the store for every staff role. A write
  // becomes ONE card (roomPlan) the person applies through the Rooms page's own route (PATCH …/rooms {rooms, via:
  // "ask"}), so the authorization, the validation and the audit entries are the Rooms page's; the card goes only to
  // an admin with edit rights (the Rooms page's own rule; READ_ONLY_ROOMS for everyone else). Room capacities are the
  // workspace's, so the term's status doesn't gate them, as it doesn't on the Rooms page.
  const roomCmd = parseRoomCommand(request);
  if (roomCmd) {
    const w = await roomWorld(term);
    if (!isRoomWrite(roomCmd)) return reply(roomAnswer(roomCmd, w, term.name));
    if (!(hasRole(who.role, "admin") && perms.canEdit)) return appSays(roomReadOnlyAnswer(roomCmd, w, READ_ONLY_ROOMS));
    const r = roomPlanOf(roomCmd, w, true);
    if ("answer" in r) return appSays(r.answer);
    return json({ error: null, answer: r.plan.intro, plan: null, source: "rules", roomPlan: r.plan });
  }

  // the terms the request names, against the terms on file (names only, memoized in store.ts)
  const refs = await listTermRefs(who);
  const current = refOf(term);
  // round 8 (QA A8): with one term on file, no hint or example reaches past it
  const hasOtherTerms = refs.some((r) => r.id !== term.id && r.status !== "deleted");
  const mention = termsInRequest(request, refs, current);
  // issue #120: a term word that fits two terms on file is asked about before anything is read, planned or remembered
  if (mention.ambiguous) return appSays(termChoice(mention.ambiguous.text, mention.ambiguous.terms));
  if (mention.unknown) return reply(termNotOnFile(mention.unknown, refs));
  const others = mention.mentions.filter((m) => m.term.id !== term.id).slice(0, 2);
  // a typed change that names another term is refused before anything is read
  const typedChange = asksForChange(request) || !!parseChangeCommand(request);
  if (others.length && typedChange) return appSays(OTHER_TERM_READ_ONLY(term.name, others[0].term));

  const head = await headState(term);
  const ds = head?.dataset ?? null;
  const assignments = head?.version.assignments ?? [];
  const unplaced = head?.version.unplaced ?? [];
  const scope = ds?.students ?? []; // staff see every program
  people.students = [...scope];
  if (ds) people.catalog = catalogFromDataset(ds);
  const programs = ds ? programsOfDataset(ds) : [];
  // every section of the term (round 8.1; staffTermView is scopedView with { allSections: true }): a section no program
  // lists can share a room with one that is placed in, and the Dashboard counts it, so "full", "who is in" and
  // "sections <course>" must see it too
  const currentView: TermView | null = head && ds ? staffTermView(current, ds, assignments, unplaced, head.run.number) : null;
  // a follow-up on the previous plan (its intents, narrowed or widened by the new words) or a typed group is a change too
  const previous = body.plan && typeof body.plan === "object" ? parseAskIntents((body.plan as { intents?: unknown }).intents) : null;
  const followUp = previous?.length ? refineIntents(previous, request, programs, scope) : null;
  const group = parseGroupCommand(request, programs);
  const wantsChange = typedChange || !!group || !!followUp;
  // round 8 (the owner's review of 039248a): a request about something the schedule does not record (nationality, a
  // GPA, an age, housing, a waitlist: ask-unrecorded.ts), a question or a sentence ("average GPA for BIDA") but never a
  // change, is said so in place of the schedule's own answer, which read only "how many" and a program ("BIDA: 30
  // students this term."), and wherever no model reads it. A request the schedule's own answers leave to the model
  // still goes there when one is on (QUESTIONS.md question 10). Round 9 (review of round 8): a count or a summary is
  // given only when every qualifier of the request is something the schedule records ("how many German students are
  // in BIDA?" names one it does not); any other answer of the schedule's own stays unless it names a kind of thing the
  // schedule does not record, read outside every recorded name ("what time is Health Policy taught?" is a time). Each
  // is read against the views its answer comes from: another term's courses are that term's (Bugbot on 5a40bf5)
  const roomsOf = (d: { sections: readonly { room?: string | null }[] } | null): string[] => (d ? d.sections.flatMap((x) => (x.room ? [x.room] : [])) : []);
  const namesWith = (others: readonly TermView[], datasets: readonly ({ sections: readonly { room?: string | null }[] } | null)[]): MoreNames => ({
    views: others.map((tv) => tv.view),
    terms: refs.map((r) => r.name),
    rooms: [...new Set([ds, ...datasets].flatMap(roomsOf))],
  });
  // where the schedule gave no answer (the hint, "nothing of the term", a term with no schedule): only a word that names
  // no course, so a course the term does not hold ("who is in Program Evaluation?") keeps the hint
  const plainOf = (tv: TermView | null, more: MoreNames): string | null => (wantsChange ? null : notRecordedAnswer(request, tv?.view ?? null, tv ? scopeForTerm(tv) : null, more, true));
  const unrecorded = plainOf(currentView, namesWith([], []));
  /** The schedule's own answer, or the plain one in its place (round 9: ask-unrecorded.ts answerOrPlain). */
  const ownAnswer = (own: { answer: string; unread?: true }, count: boolean, tv: TermView | null, more: MoreNames) =>
    wantsChange ? { answer: own.answer, plain: false } : answerOrPlain(request, own, count, tv?.view ?? null, tv ? scopeForTerm(tv) : null, more);
  const ownReply = (own: ReturnType<typeof ownAnswer>) => own.plain ? appSays(own.answer) : reply(own.answer);
  // the hint said when no model reads the question (no key, or Ask's model switched off): that plain answer first. An
  // outage keeps its words, since the model it waits for is the one that would answer
  const unlessUnrecorded = (said: (path: HintPath) => string, plain: string | null) => (path: HintPath) => (plain && path !== "down" ? plain : said(path));

  // ---------- other terms named: questions only, each term answered from its own stored schedule ----------
  if (others.length) {
    if (wantsChange) return appSays(OTHER_TERM_READ_ONLY(term.name, others[0].term));
    const loaded: Loaded[] = [];
    const missing: string[] = [];
    for (const m of others) {
      const other = await loadOtherTerm(who, m.term);
      if (other) loaded.push(other);
      else missing.push(`${m.term.name} has no schedule yet.`);
    }
    // the other terms' students are tokenised too (their rows go into the prompt)
    people.students = [...scope, ...loaded.flatMap((l) => l.head.dataset.students)];
    people.catalog = {
      sections: [...(people.catalog?.sections ?? []), ...loaded.flatMap((l) => catalogFromDataset(l.head.dataset).sections)],
      programs: [...(people.catalog?.programs ?? []), ...loaded.flatMap((l) => catalogFromDataset(l.head.dataset).programs)],
    };
    // the term on screen takes part when it is named or when one other term is compared against it
    const needsCurrent = mention.current || (mention.comparison && mention.mentions.length < 2);
    if (!currentView && needsCurrent) missing.unshift(`${term.name} has no schedule yet.`);
    // (round 8: a question about something no schedule records is said so first: it holds for every term; round 9: read
    // against every term the request reads, so a course of another term is that term's, Bugbot on 5a40bf5)
    const views = loaded.map((l) => l.tv);
    const otherNames = namesWith(currentView ? views : views.slice(1), loaded.map((l) => l.head.dataset));
    const otherUnrecorded = plainOf(currentView ?? views[0] ?? null, otherNames);
    if (missing.length && (mention.comparison || !loaded.length)) return otherUnrecorded ? appSays(otherUnrecorded) : reply(missing.join(" "));
    const metric = scheduleMetric(request, null, scopeForTerm(currentView ?? views[0]), otherNames);
    if (metric) return appSays(metric.answer);
    const byCount = currentView ? null : courseProgramCount(request, views[0]);
    const data = currentView
      ? answerAcrossTerms(request, currentView, views, mention)
      : (byCount ?? answerFromData(request, views[0].view, scopeForTerm(views[0])));
    // round 8: a question about something no term's schedule records is said so, in place of the answer of the terms.
    // Round 9: a count, a summary or a comparison of terms only when every qualifier is recorded in the terms it reads
    const counted = !!byCount || asksForCount(request) || ("facts" in data && !!data.facts) || (mention.comparison && !!currentView);
    const said = data.handled && !data.refused ? ownAnswer(data, counted, currentView ?? views[0], otherNames) : { answer: otherUnrecorded ?? data.answer, plain: !!otherUnrecorded };
    const dataAnswer = () => ownReply({ ...said, answer: missing.length ? `${said.answer}\n${missing.join(" ")}` : said.answer });
    if (data.handled) return dataAnswer();
    if (asksForCount(request)) return appSays(otherUnrecorded ?? COUNT_HELP);
    if (!(await modelOn())) return modelOff(unlessUnrecorded((path) => noModelQuestionsHint(true, path), otherUnrecorded));
    // The model can discuss questions the selected schedule cannot answer directly.
    const otherAnalysis = asksForAnalysis(request);
    try {
      const context = [...[...(currentView ? [currentView] : []), ...views].map(termContextLines), ...(otherAnalysis ? [ANSWER_IN_WORDS] : [])].join("\n");
      const first = loaded[0];
      const other: OtherTermContext = {
        name: first.tv.term.name,
        status: first.tv.term.status,
        catalog: catalogFromDataset(first.head.dataset),
        unplaced: first.head.version.unplaced,
        assignments: first.head.version.assignments,
      };
      const t = await translateAskIntents(request, ds ? catalogFromDataset(ds) : EMPTY_CATALOG, unplaced, assignments, context, namesInRequest(request, scope), other, askCall);
      if (t.source === "local") backup.used = true;
      noteNotConfigured(t, otherAnalysis && !t.answer && data.handled ? "data_answer" : "fallback_message");
      // an analysis question takes the model's answer, never a change; without one, the data answer (with no error, a
      // model read the request: the hint is the app's, round 7, and round 8 its words are true after a read)
      if (otherAnalysis) return t.answer ? words(t, t.answer) : data.handled ? dataAnswer() : t.error ? errorReply(t, t.error) : appSays(noModelQuestionsHint(true, "read"));
      if (t.error) return errorReply(t, t.error);
      // the model read a change into the words: changes are made on the term on screen alone (the app's refusal of the
      // model's reading, round 7)
      if (t.intents.length) return appSays(OTHER_TERM_READ_ONLY(term.name, others[0].term));
      return t.answer ? words(t, t.answer) : appSays(noModelQuestionsHint(true, "read"));
    } catch (thrown) {
      // the browser's model can answer: the reply below is what the person sees meanwhile (or if it can't)
      const e = await takeOver(thrown);
      if (isAskLocalError(e)) {
        backup.refused = true;
        return appSays(e.message);
      }
      // round 10 (F4): the workspace's daily Ask budget is used up (typed commands still work)
      if (isAskBudgetError(e)) {
        noteAskFailure(e, null);
        return appSays(e.message);
      }
      if (tooBroad(e)) {
        noteAskFailure(e, "fallback_message");
        return appSays(TOO_BROAD);
      }
      noteAskFailure(e, "fallback_message");
      return downReply(noModelQuestionsHint(true, "down"));
    }
  }

  // ---------- the term on screen ----------
  // a change needs edit rights and an open term; a question runs for every staff role on every term
  if (wantsChange) {
    if (!perms.canEdit) return appSays(STAFF_READ_ONLY_ASK);
    if (term.status !== "open") return appSays(finalNoProposals(term.status));
    // round 8: a plan is computed on the working run and applied to the run on screen; they must be the same run
    if (parsed.data.runId && term.headRunId && parsed.data.runId !== term.headRunId) return appSays(NOT_HEAD_RUN);
    if (parsed.data.versionId && head && parsed.data.versionId !== head.version.version.id) return appSays(notLatestVersion(head.version.version.number));
  }
  // where no change could be planned, the no-model hint lists the question forms instead of the change forms; round 8:
  // its last words follow the path it is said on (ask-plan.ts HintPath)
  const hint = (path: HintPath) => noModelHint(!perms.canEdit || term.status !== "open", hasOtherTerms, path);
  if (!head || !ds || !currentView) return reply(`${term.name} has no schedule yet.`);
  // "verify the changes" (2026-10-30): the last Ask change checked row by row against the run's latest version; not
  // when the request names a course, section, student or program (an ordinary question with a checking word in it)
  if (!wantsChange && VERIFY_RE.test(request) && !/\d{2}\s*-?\s*\d{3}/.test(request) && !unknownStudentIds(request, scope).length &&
      !scope.some((s) => new RegExp(`\\b${s.andrewId}\\b`, "i").test(request)) && !programs.some((p) => new RegExp(`\\b${p}\\b`, "i").test(request))) {
    return reply(await askChangeStatus(term, { number: head.version.version.number, assignments, unplaced }));
  }
  const baseVersionId = head.version.version.id;
  // round 2 (2026-10-31): the request read once, before anything is planned (ask-resolve.ts): who it is about and who
  // it leaves out, its courses and sections, where the students go, question or change. The ask-back, the model's
  // names and schema, and the check of every plan below all read this one reading.
  const catalog = catalogFromDataset(ds);
  const resolved = resolveAskRequest(request, { catalog, people: scope, rows: [...assignments, ...unplaced] });
  const plan = (intents: AskIntent[], source: "rules" | "model" | "local" = "rules", notes: string[] = [], who: readonly Student[] = [], before: AskIntent[] | null = null) => {
    const expand = (xs: AskIntent[]) => expandAskIntents(xs, ds, assignments, unplaced, scope, baseVersionId);
    const p: AskPlan = { ...expand(intents), baseVersionNumber: head.version.version.number, ...(notes.length ? { notes } : {}) };
    // every plan, whoever wrote its intents (the typed forms, Claude, the browser's model, a follow-up), must do what
    // the request says before it is shown: never a row for someone it leaves out, another course, or a section it
    // rules out (an explicit Apply is no reason to show a wrong plan). `who`: the typed "who" as the model mapped it.
    // `source`: a model's section the request doesn't name is refused (round 2 integrated review, 2026-10-31).
    // A follow-up (`before`: the previous plan's intents) is checked against what that plan did, narrowed by its words.
    const wrong = before ? followUpViolation(resolved, expand(before), p.rows) : planViolation(withWho(resolved, who), intents, p.rows, courseLabelIn(catalog), source);
    // a model's plan the route refuses is no plan: the refusal is the app's sentence (ask-source.ts "app")
    if (wrong) return appSays(wrong);
    return reply(planIntro(p), p, null, source);
  };
  // students the request names that the working run doesn't have (round 8.1): the reply names the term and the run,
  // and when the run was built before the term's newest upload, says whether that upload has them (one dataset read,
  // only on this path). Plans never read the newest upload: they are versions of the run, checked against its dataset.
  // The term's status picks the words: only an open term is told to build again.
  const where: AskWhere = { term: term.name, run: head.run.number, status: term.status };
  // `source`: "app" when a model's reading of the request is what found no one (round 7, appSays above)
  const notInRun = async (named: string[], source: AskSource = "rules") => {
    const runDataset = await getDataset(term.id, head.run.datasetId).catch(() => null); // read once by headState: cached
    const newerId = newerUploadId(term.latestDatasetId, head.run.datasetId, runDataset);
    const newest = newerId ? ((await getDataset(term.id, newerId).catch(() => null))?.dataset.students ?? null) : null;
    return reply(notInRunReply(named, where, newest), null, null, source);
  };

  // 1. a follow-up on the previous plan
  if (followUp) {
    return plan(followUp, "rules", [], [], previous);
  }

  // 2. the typed forms: a group, a list of IDs, then one student. A typed change whose only trouble is a "who" the term
  //    doesn't know (a nickname, a misspelling) goes to the model first when one is on (round 8, QA A4); without one,
  //    or when the model never read it, the shared reader's student; when neither finds one, or the model finds no
  //    change, the answer is notInRun (NOT_IN_TERM with the term and the run).
  //    Round 8.2 (review §4.2): a list of IDs is one plan wherever it is typed (the ID-list form, with or without the
  //    section the students come from; a group form's "for <ids>"; a one-student form's "who"), one intent per ID. The
  //    whole list waits until every ID is in the run, and the ones that aren't are named one by one, never the list as
  //    one student.
  const listPlan = async (list: IdIntents) => {
    if (list.unknown.length) return notInRun(list.unknown);
    // the version keeps the plan's intents (at most ASK_INTENTS_MAX) so the change can be undone later
    if (list.intents.length > ASK_INTENTS_MAX) return appSays(idListTooLong(list.intents.length));
    return plan(list.intents);
  };
  let unknownWho: string | null = null;
  // the typed form again with the student the shared reader finds for its "who" (round 2): used without a model (or a
  // model that never read it: typedOrNotInRun), so "waive 95-865 for Mateo Rossi, he placed out of it" still plans; with
  // one on, the model goes first (round 8, QA A4)
  // and the backup's reading must be that same student (modelWhoGuess; Claude's may map a nickname)
  let typedFor: ((andrewId: string) => AskIntent | null) | null = null;
  if (group) {
    // round 8.2 fix (review finding 2): "… from 90-713 A to 90-714 A even if it's full" crosses courses, and going over
    // the max is a move within one: said in one sentence before any student is looked up, never "I don't see"
    const across = overMaxAcrossCourses(group);
    if (across) {
      return appSays(across);
    }
    const list = listIntentsOf(group, scope);
    if (list) return listPlan(list);
    const r = resolveIntentStudents(group, scope);
    if (!("unknown" in r)) return plan([r.intent]);
    unknownWho = r.unknown;
    typedFor = (andrewId) => ({ ...group, andrewId }) as AskIntent;
  }
  const ids = unknownWho === null ? (parseIdListCommand(request, scope) ?? idListOfCommand(request, scope)) : null;
  if (ids) return listPlan(ids);
  const cmd = unknownWho === null ? parseChangeCommand(request) : null;
  if (cmd) {
    const r = intentOfCommand(cmd, scope);
    if (!("unknown" in r)) return plan([r.intent]);
    unknownWho = r.unknown;
    typedFor = (andrewId) => {
      const again = intentOfCommand({ ...cmd, who: andrewId }, scope);
      return "intent" in again ? again.intent : null;
    };
  }
  // a model that never read the request (none on, its call refused or failed, the request too large for it): the typed
  // form again with the student the shared reader finds, else notInRun (re-review 3: a typed change on a big course was
  // too large for Groq, and the call's refusal said "not in this run" for a student who is)
  const typedOrNotInRun = async (named: string): Promise<Response> => {
    const w = whoOf(named, scope);
    const again = w.kind === "unique" && typedFor ? typedFor(w.value.andrewId) : null;
    return again ? plan([again]) : notInRun([named]);
  };
  if (unknownWho !== null && !(await modelOn())) return typedOrNotInRun(unknownWho);

  // 3. a question answered from the schedule itself (no model): a course's count per program, then the advisor's data
  //    answers over every program (the staff "full" counts sections sharing a room together, as the Dashboard does)
  const fromSchedule = async (): Promise<Response | null> => {
    const more = namesWith([], []);
    const metric = wantsChange ? null : scheduleMetric(request, currentView.view, scopeForTerm(currentView), more);
    if (metric) return metric.fromSchedule ? reply(metric.answer) : appSays(metric.answer);
    if (unknownWho !== null || asksForChange(request) || !looksLikeQuestion(request)) return null;
    // round 8: a question about something the schedule does not record gets that plain answer, never a count or the
    // summary of something else; a question the answers below leave to the model still goes there (unrecorded, above).
    // Round 9: a count or a summary only when every qualifier is recorded (ownAnswer)
    const count = courseProgramCount(request, currentView);
    if (count) {
      return ownReply(ownAnswer(count, true, currentView, more));
    }
    const askScope: AskScope = { programs, termName: term.name, season: term.season, year: term.year, allPrograms: programs, groupLoads: currentView.groupLoads, staff: true, runNumber: head.run.number };
    const data = answerFromData(request, currentView.view, askScope);
    if (data.handled && !data.refused) {
      return ownReply(ownAnswer(data, asksForCount(request) || !!data.facts, currentView, more));
    }
    // a question about an ID the run doesn't have (round 8.1): the same reply as a change that names it
    const unknownIds = data.refused ? unknownStudentIds(request, scope) : [];
    if (unknownIds.length && data.answer === unknownIdRefusal(unknownIds[0], askScope)) {
      return notInRun(unknownIds);
    }
    return null;
  };
  const answered = await fromSchedule();
  if (answered) return answered;
  if (!wantsChange && asksForCount(request)) return appSays(unrecorded ?? COUNT_HELP);
  const analysis = unknownWho === null && !wantsChange && asksForAnalysis(request) && !unknownStudentIds(request, scope).length;
  // a sentence with nothing of the term in it and none of Ask's words (round 8, QA A9): said so, with three examples.
  // Round 2: a course or a person the request's reader found ("DFP", "Shevchenk") is something of the term
  if (unknownWho === null && !wantsChange && !resolved.courses.length && !resolved.persons.length && recognizesNothing(request, scope, programs)) {
    return appSays(unrecorded ?? notUnderstood(hasOtherTerms));
  }

  // 4. the model, with the same intents
  if (!(await modelOn())) return modelOff(unknownWho === null ? unlessUnrecorded(hint, unrecorded) : hint);
  // a change about a surname several students share, with no full name or ID (2026-10-30): asked back, never guessed by
  // a model; a plain question (the other-term path too) can be answered about all of them (review 2026-10-30). Round 2:
  // the request's reader asks the one question it needs (ask-resolve.ts askBackOf): a shared name or a typo of one,
  // "her" with no one named, a short name two of the students' courses share, a time no section meets at
  const back = analysis || resolved.kind === "question" ? null : askBackOf(resolved, catalog.sections);
  if (back) {
    return appSays(back);
  }
  // 2026-11-20 (the owner's privacy design of 2026-11-19 late): a typed change whose "who" the term doesn't hold never
  // goes to a hosted model. The privacy layer would send the name as "a student", so the call could only cost quota:
  // the shared reader's student, else notInRun (as without a model). This ends the hosted nickname reading of round 8
  // (QA A4). The browser backup is never offered such a question either (an offer is made only after a hosted call
  // fails, and none is made here), so the unknown-"who" branches below stand only behind a localAnswer whose hash
  // matches a prompt no offer gave (review 2026-11-20).
  if (unknownWho !== null && !askCall.local) return typedOrNotInRun(unknownWho);
  try {
    const stats = programs.map((name) => {
      const ids = new Set(ds.students.filter((s) => s.program === name).map((s) => s.andrewId));
      const open = new Set(unplaced.filter((u) => ids.has(u[0])).map((u) => u[0]));
      return { name, students: ids.size, placed: ids.size - open.size, unplaced: unplaced.filter((u) => ids.has(u[0])).length };
    });
    const programOf = new Map(ds.students.map((s) => [s.andrewId, s.program]));
    const summary = askContextLines({
      programs: stats,
      conflicts: hardConflicts(ds, assignments).length,
      unplaced: unplaced.map((u) => ({ course: u[1], reason: u[2], program: programOf.get(u[0]) ?? "other" })),
    });
    const context = analysis ? `${summary}\n${ANSWER_IN_WORDS}` : summary;
    const t = await translateAskIntents(request, catalog, unplaced, assignments, context, namesInRequest(request, scope), null, askCall, unknownWho);
    if (t.source === "local") backup.used = true;
    noteNotConfigured(t, "fallback_message");
    if (analysis) {
      if (t.answer) return words(t, t.answer);
      const answered = await fromSchedule();
      noteNotConfigured(t, answered ? "data_answer" : "fallback_message");
      return answered ?? (t.error ? errorReply(t, t.error) : appSays(hint("read")));
    }
    // round 2 (2026-10-31): a read-only question never becomes an applicable plan, whatever the model read into it
    // ("could the MHI students in Negot B move to Negot C?" came back with intents and a plan); its answer, or what
    // to ask for instead
    if (resolved.kind === "question" && unknownWho === null) {
      if (t.answer) return words(t, t.answer);
      return t.error ? errorReply(t, t.error) : appSays(QUESTION_NOT_A_PLAN);
    }
    // a typed change the model couldn't ground either: the "who" is the trouble, said as such (one too large for every
    // engine was never read: the shared reader's; one no model read is the schedule's, one a model read the app's)
    if (t.error) return unknownWho !== null ? await (t.tooLarge ? typedOrNotInRun(unknownWho) : notInRun([unknownWho], t.unread ? "rules" : "app")) : errorReply(t, t.error);
    if (!t.intents.length) return unknownWho !== null ? await notInRun([unknownWho], "app") : t.answer ? words(t, t.answer) : appSays(hint("read"));
    // 2026-10-30: an unknown "who" the model turned into a group, a program or an ID outside the run is still unknown.
    // The name check (modelWhoGuess) is the backup's: since 2026-11-20 a hosted model never reads an unknown "who" (the
    // privacy layer would send it as "a student"; the early return above), and no backup offer is made for one, so
    // this is a guard only (unknownWhoRefuses's own cases are in ask-repair.test.mjs).
    if (unknownWho !== null && (unknownWhoRefuses(t.intents, scope) || (t.source === "local" && modelWhoGuess(t.intents, unknownWho, scope)))) return await notInRun([unknownWho], "app");
    // the model read a change into free words: the same gates as a typed one, said as the app's refusal of the model's
    // reading (round 7: they said "from the schedule", as the typed one's do)
    if (!perms.canEdit) return appSays(STAFF_READ_ONLY_ASK);
    if (term.status !== "open") return appSays(finalNoProposals(term.status));
    // a plan read from the backup's answer for a run or version no longer on screen is not taken: never "local_backup"
    const stale = (parsed.data.runId && term.headRunId && parsed.data.runId !== term.headRunId) || (parsed.data.versionId && parsed.data.versionId !== head.version.version.id);
    if (stale) backup.refused = true;
    if (parsed.data.runId && term.headRunId && parsed.data.runId !== term.headRunId) return appSays(NOT_HEAD_RUN);
    if (parsed.data.versionId && parsed.data.versionId !== head.version.version.id) return appSays(notLatestVersion(head.version.version.number));
    const mapped = unknownWho !== null ? scope.filter((s) => t.intents.some((it) => "andrewId" in it && it.andrewId === s.andrewId)) : [];
    return plan(t.intents, t.source, t.notes, mapped);
  } catch (thrown) {
    // the browser's model can answer: the reply below is what the person sees meanwhile (or if it can't)
    const e = await takeOver(thrown);
    if (isAskLocalError(e)) {
      backup.refused = true;
      return appSays(e.message);
    }
    // the model couldn't be reached or failed (the key is over its limit): said plainly, never a silent fallback. A typed
    // change gets the shared reader's plan, as without a model; with the backup offered, the reply it answers behind
    // stays notInRun, since its reading must match (modelWhoGuess)
    if (unknownWho !== null) {
      noteAskFailure(e, "data_answer");
      return offer ? notInRun([unknownWho]) : typedOrNotInRun(unknownWho);
    }
    // round 10 (F4): the workspace's daily Ask budget is used up (typed commands still work)
    if (isAskBudgetError(e)) {
      noteAskFailure(e, null);
      return appSays(e.message);
    }
    if (tooBroad(e)) {
      noteAskFailure(e, "fallback_message");
      return appSays(TOO_BROAD);
    }
    noteAskFailure(e, "fallback_message");
    return downReply(hint("down"));
  }
}
