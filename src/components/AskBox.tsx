"use client";
// Ask, the chat behind the header Ask button on every staff page (AskLauncher). In plans mode a sentence becomes ONE plan
// of concrete changes against the schedule on screen, checked on the server (src/lib/ask-plan.ts): each row shows the
// student, the move, seats before → after and a note; drops and placements over the max come back red. Untick rows
// you don't want, press Apply once: one version (one Undo). Questions get an answer from the schedule, about this term
// or an earlier one on file (src/lib/ask-terms.ts); typed commands need no model; free words use the model only when a
// key is set up. A follow-up ("only the MISM ones") refines the last plan. In questions mode (a viewer, a closed term,
// no run on screen) the same box asks and answers; the server never sends a plan there.
// Round 8: the chat lives in a module store per run (ask-turns.ts), so an Apply, a live update or closing the drawer
// keeps it; a plan made for a version the schedule has left can't be applied (ask again); an applied plan is undone
// from its card, or later by typing "undo" (2026-10-31: Ask offers the newest Ask change with its Undo button; no
// history list), rows changed since named and left; every answer says whether it came from the rules or the model.
// Round 10 (L3): while a question is out, Stop takes the place of Ask: it aborts the request (the route passes the
// request's signal on to the model call, ask-model.ts), the chat says it stopped, and the question goes back in the box.
import { Check, CircleStop, CornerDownLeft, Paperclip } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ASK_OUTRO, ASK_SHORTCUTS, WITHDRAWAL_PREVIEW_COMMAND, askExampleChips, askIntro, askPlaceholder, askShortcutOf, canOpenAskShortcut, type AskLauncherMode } from "@/lib/ask-launcher";
import type { AskPlan, AskPlanRow } from "@/lib/ask-plan";
import { assistantAsk, assistantAskStatus, CONFIRM_TITLE, createVersion, stopped, withCitations, withConfirms, type StaffAskWrite } from "@/lib/api";
import { askDownText } from "@/lib/ask-backup-text";
import { cutWhole } from "@/lib/choices";
import { errorText } from "@/lib/files";
import { markChanged } from "@/lib/live-text";
import { hasRole } from "@/lib/roles";
import { sharedSuffix } from "@/lib/over-max";
import type { AskUndoResult, CreateVersionBody } from "@/lib/types";
import { ASK_SOURCE_LABEL, askSourceOf, type AskSource } from "@/lib/ask-source";
import { askTurnsFor, askTurnsKey, saveAskTurns, type AskTurn } from "./ask-turns";
import { AskUndoButton, undoneLine } from "./AskUndoButton";
import { useApp } from "./AppProvider";
import type { RoomChangeRow } from "@/lib/ask-rooms";
import { roomSheetFile, RoomPlanCard, RoomSheetCard } from "./AskRoomSheet";
import { useConfirm } from "./ConfirmDialog";
import { Button, ButtonLink, Chip, Notice, Panel } from "./ui";
import s from "./AskBox.module.css";

type Turn = AskTurn;

const seats = (x: { key: string; before: number; after: number; capacity: number; sharedWith?: string[] }) =>
  `${x.key} ${x.before}${x.capacity ? `/${x.capacity}` : ""} → ${x.after}${x.capacity ? `/${x.capacity}` : ""}${sharedSuffix(x.sharedWith)}`;
const letter = (key: string | null, course: string) => (key ? (key.startsWith(`${course} `) ? key.slice(course.length + 1) : key) : "—");

/** The busy line while the backup on this computer loads for a question just asked (the person's own wait): a neutral
 *  wait affordance, never a model name, a download or a percent (the owner's quiet-UX rule, 2026-11-05). */
export const ASK_PREPARING = "Preparing the assistant…";
/** A card whose version the schedule has left (QA A2): Apply is off; a fresh plan is one question away. */
export const staleCardText =(n: number | undefined) => `Made for ${n ? `version ${n}` : "an earlier version"}; the schedule has moved on. Ask again for a fresh plan.`;

/** The staff Ask's reply as the route sends it (api.assistantAsk types the three fields; `source` is round 8's). */
type AskReply = Awaited<ReturnType<typeof assistantAsk>> & { source?: AskSource };
/** Round 10 (L3): what the chat says after Stop. Nothing was changed: a question never changes the schedule by itself. */
export const ASK_STOPPED_TEXT = "Stopped. Nothing was changed; your question is back in the box.";

export function AskBox({
  mode = "plans",
  termId,
  runId,
  versionId,
  hasOtherTerms = true,
  owner = null,
  onApplied,
  bare = false,
  onBusyChange,
  onShortcut,
}: {
  /** "plans": a sentence can come back as a plan to apply (an editor, an open term, a run on screen); "questions": answers alone. */
  mode?: AskLauncherMode;
  termId: string;
  /** The run and version on screen, when the page has them; a question needs neither. */
  runId: string | null;
  versionId: string | null;
  /** Another term is on file (round 8, QA A8): the words and examples reach past this term only then. */
  hasOtherTerms?: boolean;
  /** The signed-in account: the remembered chat belongs to it (ask-turns.ts). */
  owner?: string | null;
  /** A plan (or its undo) was saved: the page moves to that version. Plans mode only. */
  onApplied?: (r: StaffAskWrite) => void | Promise<void>;
  /** true inside the Ask drawer, which draws its own heading: no Panel frame around the contents. */
  bare?: boolean;
  /** Told when a request, an Apply or an Undo starts and ends: the drawer keeps the box mounted until it lands, so a
   *  result that arrives after the drawer was closed is kept in the chat (round 8 code review). */
  onBusyChange?: (busy: boolean) => void;
  onShortcut?: () => void;
}) {
  const storeKey = askTurnsKey(termId, runId);
  // the remembered chat for this run, read once when the box mounts (the drawer opening, or a new run on screen)
  const [stored] = useState(() => askTurnsFor(storeKey, owner));
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<"ask" | number | null>(null);
  const [turns, setTurns] = useState<Turn[]>(() => stored.turns);
  /** The newest plan not yet applied: a follow-up refines it. */
  const [lastPlan, setLastPlan] = useState<AskPlan | null>(() => stored.lastPlan);
  /** Unticked rows, by plan id. */
  const [off, setOff] = useState<Record<string, Set<string>>>(() => stored.off);
  const nextId = useRef(stored.nextId);
  // round 10 (L3): the question in flight, so Stop can abort it
  const stopRef = useRef<AbortController | null>(null);
  /** Issue #106: the backup model on this computer (downloaded in the background, BackupModel.tsx), used when Ask's
   *  own model is off or fails; null until it is here. */
  const [localId, setLocalId] = useState<string | null>(null);
  const usedLocal = useRef(false);
  /** The backup failed in this drawer: it isn't offered as ready again until the drawer is reopened. */
  const backupFailed = useRef(false);
  /** What the busy line says while the backup on this computer works: "Preparing the assistant…" while it loads,
   *  "Thinking…" while it answers. Never a model name or a percent (the owner's quiet-UX rule, 2026-11-05): the person
   *  asked a question and is waiting on it; which engine answers is not their business. */
  const [busyNote, setBusyNote] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void (async () => {
      const lm = await import("@/lib/local-model");
      const id = lm.chosenModel();
      if (!id || !(await lm.isDownloaded(id)) || !live) return;
      setLocalId(id);
      // Ask's own model is off right now: warm the backup model while the person types, so the answer has no load wait
      const status = await assistantAskStatus().catch(() => null);
      if (live && status && !status.enabled && status.local) {
        usedLocal.current = true;
        void lm.load(id, () => undefined).catch((err) => console.warn("Ask's backup model did not load:", err));
      }
    })();
    return () => {
      live = false;
    };
  }, []);
  // the model holds GPU memory while loaded: freed when the drawer closes (its files stay in the browser's cache)
  useEffect(
    () => () => {
      stopRef.current?.abort(); // a load or an answer still going stops first
      // kept loaded a few minutes after the drawer closes, so reopening it answers without loading again
      if (usedLocal.current) void import("@/lib/local-model").then((lm) => lm.releaseSoon());
    },
    [],
  );
  const end = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const { confirm, dialog } = useConfirm();
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [turns.length, busy]);
  // the chat survives an Apply, a live update and the drawer closing (round 8, QA A1)
  useEffect(() => {
    saveAskTurns(storeKey, owner, { turns, lastPlan, off, nextId: nextId.current });
  }, [storeKey, owner, turns, lastPlan, off]);
  // the drawer keeps this box mounted while anything is in flight (closing it mid-Apply used to drop the result)
  useEffect(() => {
    onBusyChange?.(busy !== null);
  }, [busy, onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);

  // the id is taken here, not in the updater: an updater can run late (or twice in development), and a caller that
  // patches the turn it just added needs its id now (issue #106 review)
  // a Room capacity workbook attached in plans mode (2026-10-30): previewed in the chat, saved only with Apply (admins)
  const { term: openTerm, role, canEdit: termEditable, owner: isAppOwner, currentWorkspaceId, accessUnconfirmed, runId: currentRunId, versionId: currentVersionId, currentRun } = useApp();
  const latestDatasetId = openTerm?.id === termId ? (openTerm.latestDatasetId ?? null) : null;
  const canChangeRooms = hasRole(role, "admin") && termEditable;
  const latestRun = openTerm?.headRun && (!currentRun || openTerm.headRun.versionCounter > currentRun.versionCounter) ? openTerm.headRun : currentRun;
  const shortcutScope = openTerm && !accessUnconfirmed ? {
    termId: openTerm.id,
    workspaceId: openTerm.workspaceId,
    runId: currentRunId,
    versionId: currentVersionId,
    canOpenRecords: isAppOwner && currentWorkspaceId === openTerm.workspaceId,
    isBaseline: latestRun?.kind === "baseline",
    canReviewDraft: termEditable && openTerm.status === "open" && !!latestRun && latestRun.status !== "final" &&
      openTerm.headRunId === currentRunId && latestRun.id === currentRunId && latestRun.headVersionId === currentVersionId,
  } : null;
  const fileInput = useRef<HTMLInputElement>(null);
  async function attach(file: File | null) {
    if (fileInput.current) fileInput.current.value = "";
    if (!file) return;
    if (file.size > 3 * 1024 * 1024) {
      add({ role: "ask", text: "That file is over 3 MB; a Room capacity workbook is much smaller.", error: true });
      return;
    }
    const note = text.trim();
    setText("");
    add({ role: "you", text: `Attached ${file.name}${note ? ` · ${note}` : ""}` });
    try {
      add({ role: "ask", text: "", roomSheet: { ...(await roomSheetFile(file)), outcome: {} } });
    } catch (err) {
      add({ role: "ask", text: errorText(err), error: true });
    }
  }
  const add = (t: Omit<Turn, "id">): number => {
    const id = nextId.current++;
    setTurns((all) => [...all, { ...t, id }]);
    return id;
  };
  const patch = (id: number, p: Partial<Turn>) => setTurns((all) => all.map((t) => (t.id === id ? { ...t, ...p } : t)));
  const applied = useCallback(
    async (r: { runId: string; versionId: string; versionNumber: number; parentVersionId: string | null }) => {
      await onApplied?.({ runId: r.runId, versionId: r.versionId, versionNumber: r.versionNumber, parentVersionId: r.parentVersionId, change: null });
    },
    [onApplied],
  );

  async function send(request: string) {
    const requestedShortcut = askShortcutOf(request);
    const withdrawalPreview = requestedShortcut === "withdrawal_preview";
    // The preview takes roster IDs directly. A list pasted after the command never enters Ask's chat or request.
    const q = withdrawalPreview ? WITHDRAWAL_PREVIEW_COMMAND : request.trim();
    if (!q || busy) return;
    setText("");
    add({ role: "you", text: q });
    setBusy("ask");
    const stop = new AbortController();
    stopRef.current = stop;
    try {
      const body = {
        request: q,
        termId,
        ...(runId ? { runId } : {}),
        ...(versionId ? { versionId } : {}),
        ...(lastPlan && !withdrawalPreview ? { plan: { id: lastPlan.id, intents: lastPlan.intents } } : {}),
        ...(localId && !withdrawalPreview ? { localModel: true } : {}),
      };
      const res: AskReply = await assistantAsk(body, { signal: stop.signal });
      // where the answer came from, said under it (round 8, QA A7; ask-source.ts). The backup model (issue #106) has the
      // same lines: plumbing, not a chat of its own. Review of PR 170 (2026-11-22): the model's own words say they were
      // not checked against the schedule; only a plan made from its reading is
      const sourceOf = (r: AskReply): AskSource => askSourceOf(r.source);
      const shortcut = res.source === "app" && res.shortcut === requestedShortcut && openTerm?.id === termId && res.shortcut
        ? { kind: res.shortcut, termId, workspaceId: openTerm.workspaceId, runId, versionId }
        : undefined;
      const first = res.error
        ? add({ role: "ask", text: res.error, error: true, source: sourceOf(res) })
        : add({
            role: "ask",
            text: res.answer ?? "",
            plan: res.plan ?? undefined,
            request: q,
            source: sourceOf(res),
            ...(shortcut ? { shortcut } : {}),
            ...(res.undo ? { undoOffer: res.undo } : {}),
            // 2026-11-05: a typed room edit comes back as its own card (Apply through the Rooms page's route, via "ask")
            ...(res.roomPlan ? { roomPlan: { plan: res.roomPlan, outcome: {} } } : {}),
          });
      if (res.plan) setLastPlan(res.plan.rows.length ? res.plan : null);
      // 2026-11-09: Ask's model is unavailable and the backup can't take this question here: the sentence says why for
      // this computer (it can't run the backup, the backup is downloading and how far, or the question is too big)
      const down = res.askDown;
      if (down && !withdrawalPreview && !(res.localModel && localId)) {
        const lm = await import("@/lib/local-model");
        let state = down.why === "too_large" ? ({ kind: "too_large" } as const) : await lm.backupState();
        // review of PR 2: "ready, ask again" has to be true. The backup arrived after this drawer opened: the next
        // question offers it (localId was read only when the drawer opened). It failed in this drawer: said as such
        if (state.kind === "ready") {
          if (backupFailed.current) state = { kind: "error" };
          else setLocalId(lm.chosenModel() ?? lm.LOCAL_MODELS[0].id);
        }
        if (state.kind !== "none") patch(first, { text: askDownText(state, down.hint) });
      }
      // 2026-10-31 (owner's final decision): Ask's own model failed or couldn't be reached, so the backup model may now
      // download in the background (the top bar's BackupModelStatus looks again)
      if (res.modelTrouble) void import("@/lib/local-model").then((m) => m.noteApiTrouble());
      // issue #106: Ask's own model is off or failed and this browser has one: the answer above stands while the
      // browser's model answers the same prompt; its answer goes back to the server and replaces this line
      // issue #106: Ask's own model is off or failed and this computer has the backup model: the answer above is the
      // schedule's own meanwhile; the backup model answers the same prompt, its answer goes back to the server to be
      // checked and then takes that answer's place. One answer per question; on any failure the answer above stands.
      if (res.localModel && localId && !withdrawalPreview) {
        usedLocal.current = true;
        setBusyNote(ASK_PREPARING);
        try {
          const lm = await import("@/lib/local-model");
          // the load's progress is not narrated: one plain wait line until it answers
          await lm.load(localId, () => undefined, stop.signal);
          setBusyNote(null);
          const text = await lm.answer(res.localModel, stop.signal);
          // 2026-11-09: the prompt didn't fit after all (the server checks first): said so, and the owner's Logs hear
          if (text === null) {
            if (down) patch(first, { text: askDownText({ kind: "too_large" }, down.hint) });
            void assistantAsk({ ...body, localModel: true, localFailed: { promptHash: res.localModel.promptHash, why: "too_large" } }).catch(() => undefined);
          }
          if (text !== null) {
            const back: AskReply = await assistantAsk({ ...body, localModel: true, localAnswer: { text, promptHash: res.localModel.promptHash } }, { signal: stop.signal });
            const turn: Omit<Turn, "id"> = back.error
              ? { role: "ask", text: back.error, error: true, source: sourceOf(back) }
              : { role: "ask", text: back.answer ?? "", plan: back.plan ?? undefined, request: q, source: sourceOf(back) };
            const spare = nextId.current++;
            // in place while it is still the newest turn; after it otherwise
            setTurns((all) => (all.at(-1)?.id === first ? [...all.slice(0, -1), { ...turn, id: first }] : [...all, { ...turn, id: spare }]));
            if (back.plan) setLastPlan(back.plan.rows.length ? back.plan : null);
          }
        } catch (err) {
          if (stopped(err) || stop.signal.aborted) {
            // review of PR 2: the person's Stop is theirs, but Anthropic's failure before it is not: the Logs entry the
            // offer waits for is written (sent without the stopped signal; a closed tab still loses it)
            void assistantAsk({ ...body, localModel: true, localFailed: { promptHash: res.localModel.promptHash, why: "stopped" } }).catch(() => undefined);
          } else {
            setLocalId(null); // a backup model that can't run here is not tried again in this drawer
            backupFailed.current = true;
            console.warn("Ask's backup model could not answer:", err);
            // 2026-11-09: said in the chat too (it was the console only), and the owner's Logs hear of it
            if (down) patch(first, { text: askDownText({ kind: "error" }, down.hint) });
            void assistantAsk({ ...body, localModel: true, localFailed: { promptHash: res.localModel.promptHash, why: "error" } }).catch(() => undefined);
          }
        } finally {
          setBusyNote(null);
        }
      }
    } catch (err) {
      if (stopped(err)) {
        // round 10 (L3): stopped by its Stop: said in words, and the question is back to edit or send again
        add({ role: "ask", text: ASK_STOPPED_TEXT });
        setText((now) => now || q);
      } else add({ role: "ask", text: errorText(err), error: true });
    } finally {
      stopRef.current = null;
      setBusy(null);
    }
  }
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void send(text);
  };

  const isOn = (plan: AskPlan, row: AskPlanRow) => !off[plan.id]?.has(row.id);
  const toggle = (plan: AskPlan, row: AskPlanRow) =>
    setOff((o) => {
      const set = new Set(o[plan.id] ?? []);
      if (set.has(row.id)) set.delete(row.id);
      else set.add(row.id);
      return { ...o, [plan.id]: set };
    });
  /** A plan made on a version the schedule has left (QA A2): the server would refuse it as stale; say so here. */
  const stale = (plan: AskPlan) => !!versionId && plan.baseVersionId !== versionId;

  async function apply(turn: Turn) {
    const plan = turn.plan!;
    const rows = plan.rows.filter((r) => isOn(plan, r));
    if (!rows.length || !runId || stale(plan)) return; // a plan is applied on the run on screen alone
    // round 2 review (2026-10-31, policy G): the rows that drop a requirement are confirmed here; going over a max is
    // confirmed from the server's own refusal below, which names each section the TICKED rows push past its max (the
    // plan's red flags assume every row is applied, so they go stale once a row is unticked)
    const drops = rows.filter((r) => r.red && r.kind === "drop").length;
    if (drops) {
      const ok = await confirm({
        title: "Apply the rows in red too?",
        body: `${drops} student${drops === 1 ? "" : "s"} lose${drops === 1 ? "s" : ""} the course requirement.\nUntick them first if you don't mean that.`,
        confirmLabel: `Apply ${rows.length}`,
        danger: true,
      });
      if (!ok) return;
    }
    setBusy(turn.id);
    try {
      const body = {
        kind: "batch",
        baseVersionId: plan.baseVersionId,
        // round 8: cut before a character, never inside an emoji (store.ts withoutCutHalf keeps an older tab's cut)
        reason: cutWhole(`Ask: ${turn.request ?? ""}`, 300),
        actions: rows.flatMap((r) => r.actions),
        ...(drops ? { confirmRequirementDrops: true } : {}),
        // round 8: the version records that Ask applied this plan (its id, the request, the intents): undo later
        via: "ask",
        plan: { id: plan.id, request: cutWhole(turn.request ?? "", 300), intents: plan.intents },
        // round 6 §3.1: the rows the plan was computed from go with the change to the activity record
        ...withCitations({ citations: rows.flatMap((r) => r.citations) }),
      } satisfies CreateVersionBody;
      // 2026-11-09: a Master-sheet placement the plan moves is confirmed the same way, from the server's own answer
      // ("master_lock", naming each student and section). 2026-11-20: so is a room the ticked rows fill past its
      // seats ("over_room", naming the room and its numbers), under its own title
      const res = await withConfirms(
        (confirms) => createVersion(termId, runId, { ...body, ...confirms }),
        (code, message) => confirm({ title: CONFIRM_TITLE[code], body: message, confirmLabel: `Apply ${rows.length}`, danger: true }),
      );
      if (!res) return; // the person said no: nothing was saved
      // the Class calendar and the Students page light the sections this plan moved out of and into
      markChanged(rows.map((r) => ({ student: r.student, course: r.course, toCourse: r.kind === "switch" ? (r.to?.split(" ")[0] ?? null) : null, from: r.from, to: r.to })));
      patch(turn.id, { applied: { versionId: res.version.id, versionNumber: res.version.number, rows: res.version.changes?.length || rows.length }, undone: undefined });
      if (lastPlan?.id === plan.id) setLastPlan(null);
      await applied({ runId: res.run.id, versionId: res.version.id, versionNumber: res.version.number, parentVersionId: res.version.parentVersionId });
      add({ role: "ask", text: `Applied ${rows.length} change${rows.length === 1 ? "" : "s"} as version ${res.version.number}. Undo takes them all back.` });
    } catch (err) {
      add({ role: "ask", text: errorText(err), error: true });
    } finally {
      setBusy(null);
    }
  }

  /** A typed room edit's Apply (2026-11-05): the same confirm the plan card uses for its rows in red, here for a room
   *  removed from the list or seats set below what a section in it already holds; nothing is saved on No. A plain
   *  resize needs only the card's Apply, as a plan's plain rows do. */
  const confirmRoomApply = async (rows: RoomChangeRow[]): Promise<boolean> => {
    const removal = rows.find((r) => r.after === null);
    const red = rows.filter((r) => r.red);
    if (!removal && !red.length) return true;
    return confirm({
      title: removal ? `Remove ${removal.room}?` : "Seats below the current count?",
      body: removal
        ? removal.onFile
          ? `${removal.room} comes off the rooms on file for every later term, its saved capacity with it; this can't be undone from here (add the room again to bring it back).`
          : `${removal.room} leaves the room list and its saved capacity goes with it. Undo puts it back.`
        : `${red.map((r) => `${r.room} would have ${r.after} seats`).join("; ")}, below what a section in it already holds. The next Build reports those students as over the max.`,
      confirmLabel: removal ? "Remove" : "Apply anyway",
      danger: true,
    });
  };

  /** An undo saved (from a card or from a typed "undo" offer): the page moves on, the chat says what came back. */
  const undone = async (res: AskUndoResult, rows: number, turnId: number | null, undoneVersionId: string | null = null) => {
    // from a typed "undo" offer (no card id) the card of that plan, if it is on screen, is marked too, so its Undo goes away
    const target = turnId ?? (undoneVersionId ? turns.find((t) => t.applied?.versionId === undoneVersionId)?.id : undefined) ?? null;
    if (target !== null) patch(target, { undone: { versionNumber: res.versionNumber, reverted: res.reverted, left: res.left } });
    await applied(res);
    add({ role: "ask", text: undoneLine(res, rows), left: res.left });
  };

  const frame = (children: ReactNode) =>
    bare ? (
      <div className={`${s.box} ${s.boxBare}`}>{children}</div>
    ) : (
      <Panel title="Ask" eyebrow={mode === "plans" ? "Say what should change; apply it once" : "Ask about this term or an earlier one"}>
        <div className={s.box}>{children}</div>
      </Panel>
    );

  return frame(
    <>
      <div className={s.log} role="log" aria-live="polite" aria-label="Ask conversation">
        {/* round 9 (QA U9): one short line, 3 or 4 example chips that fill the box (never sent on their own), one line */}
        {!turns.length && (
          <div className="stack-sm">
            <p className="small muted">{askIntro(mode, hasOtherTerms)}</p>
            <div className="cluster" aria-label="Examples">
              {askExampleChips(mode, hasOtherTerms).map((ex) => (
                <Button
                  key={ex}
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setText(ex);
                    input.current?.focus();
                  }}
                >
                  {ex}
                </Button>
              ))}
            </div>
            <p className="tiny muted">{ASK_OUTRO[mode]}</p>
          </div>
        )}
        {turns.map((t) => (
          <div key={t.id} className={t.role === "you" ? s.you : s.ask}>
            {t.role === "you" ? (
              <p className={s.youText}>{t.text}</p>
            ) : (
              <>
                {t.text && (
                  <Notice tone={t.error ? "bad" : t.plan?.rows.length || t.roomPlan ? "info" : "warn"}>
                    <span className={s.answer}>{t.text}</span>
                  </Notice>
                )}
                {t.shortcut && shortcutScope && canOpenAskShortcut(t.shortcut, shortcutScope) && (
                  <ButtonLink size="sm" href={ASK_SHORTCUTS[t.shortcut.kind].href} onNavigate={() => {
                    if (t.shortcut?.kind === "withdrawal_preview") {
                      const panel = document.getElementById("withdrawals");
                      if (panel instanceof HTMLDetailsElement) panel.open = true;
                    }
                    onShortcut?.();
                  }}>
                    {ASK_SHORTCUTS[t.shortcut.kind].label}
                  </ButtonLink>
                )}
                {t.undoOffer && !t.undoOffer.done && mode === "plans" && (
                  <div className={s.undoOffer}>
                    <AskUndoButton
                      termId={termId}
                      versionId={t.undoOffer.versionId}
                      versionNumber={t.undoOffer.versionNumber}
                      rows={t.undoOffer.rows}
                      disabled={busy !== null}
                      onBusy={(b) => setBusy(b ? t.id : null)}
                      onDone={(res) => {
                        patch(t.id, { undoOffer: { ...t.undoOffer!, done: true } });
                        void undone(res, t.undoOffer!.rows, null, t.undoOffer!.versionId);
                      }}
                      onError={(text) => add({ role: "ask", text, error: true })}
                    />
                  </div>
                )}
                {t.roomSheet && (
                  <RoomSheetCard
                    termId={termId}
                    datasetId={latestDatasetId}
                    sheet={t.roomSheet}
                    canApply={canChangeRooms}
                    outcome={t.roomSheet.outcome}
                    onOutcome={(outcome) => patch(t.id, { roomSheet: { ...t.roomSheet!, outcome } })}
                  />
                )}
                {t.roomPlan && (
                  <RoomPlanCard
                    termId={termId}
                    plan={t.roomPlan.plan}
                    canApply={canChangeRooms}
                    outcome={t.roomPlan.outcome}
                    onOutcome={(outcome) => patch(t.id, { roomPlan: { ...t.roomPlan!, outcome } })}
                    confirmApply={confirmRoomApply}
                  />
                )}
                {t.left && t.left.length > 0 && (
                  <ul className={`small ${s.left}`} aria-label="Rows left as they are">
                    {t.left.map((l) => (
                      <li key={`${l.student}-${l.course}`}>
                        <span className="mono">{l.student}</span> · <span className="mono">{l.course}</span>: {l.reason}
                      </li>
                    ))}
                  </ul>
                )}
                {t.source && !t.error && (t.text || t.plan) && <p className={`tiny muted ${s.source}`}>{ASK_SOURCE_LABEL[t.source]}</p>}
                {t.plan && (
                  <PlanCard
                    plan={t.plan}
                    isOn={(r) => isOn(t.plan!, r)}
                    toggle={(r) => toggle(t.plan!, r)}
                    applied={t.applied}
                    undone={t.undone}
                    stale={stale(t.plan)}
                    busy={busy === t.id}
                    anyBusy={busy !== null}
                    readOnly={mode !== "plans"}
                    onApply={() => void apply(t)}
                    undoButton={
                      mode === "plans" && t.applied && !t.undone ? (
                        <AskUndoButton
                          termId={termId}
                          versionId={t.applied.versionId}
                          versionNumber={t.applied.versionNumber}
                          rows={t.applied.rows}
                          disabled={busy !== null}
                          citations={t.plan.rows.flatMap((r) => r.citations)}
                          onBusy={(b) => setBusy(b ? t.id : null)}
                          onDone={(res) => undone(res, t.applied!.rows, t.id)}
                          onError={(text) => add({ role: "ask", text, error: true })}
                        />
                      ) : null
                    }
                  />
                )}
              </>
            )}
          </div>
        ))}
        {busy === "ask" && (
          <p className="small muted" role="status">
            {busyNote ?? "Thinking…"}
          </p>
        )}
        <div ref={end} />
      </div>
      <form className={s.composer} onSubmit={submit}>
        {mode === "plans" && (
          <>
            {/* a Room capacity workbook: Ask previews the new seats and the sections they change (2026-10-30) */}
            <input ref={fileInput} type="file" accept=".xlsx" hidden onChange={(e) => void attach(e.target.files?.[0] ?? null)} aria-hidden tabIndex={-1} />
            <Button type="button" variant="ghost" icon={Paperclip} aria-label="Attach a Room capacity workbook" title="Attach a Room capacity workbook" disabled={busy !== null} onClick={() => fileInput.current?.click()} />
          </>
        )}
        <textarea
          ref={input}
          className="input"
          rows={2}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send(text);
            }
          }}
          maxLength={2000}
          placeholder={lastPlan ? "Refine it (only the MISM ones · not x00000003), or ask something new" : askPlaceholder(mode, hasOtherTerms)}
          aria-label={mode === "plans" ? "Ask for a schedule change or a question" : "Ask a question"}
          disabled={busy === "ask"}
        />
        {busy === "ask" ? (
          // round 10 (L3): while the question is out, Stop takes Ask's place
          // round 10 (integration): its own element (key) and no default action: the abort settles before the click's
          // default runs, and React used to turn this very element into the submit Ask, so the click sent the question
          // straight back out
          <Button
            key="stop"
            type="button"
            icon={CircleStop}
            onClick={(e) => {
              e.preventDefault();
              stopRef.current?.abort();
            }}
          >
            Stop
          </Button>
        ) : (
          <Button key="ask" type="submit" variant="primary" icon={CornerDownLeft} disabled={!!busy || !text.trim()}>
            Ask
          </Button>
        )}
      </form>
      {dialog}
    </>,
  );
}

function PlanCard({
  plan,
  isOn,
  toggle,
  applied,
  undone,
  stale,
  busy,
  anyBusy,
  readOnly = false,
  onApply,
  undoButton,
}: {
  plan: AskPlan;
  isOn: (r: AskPlanRow) => boolean;
  toggle: (r: AskPlanRow) => void;
  applied?: { versionId: string; versionNumber: number; rows: number };
  undone?: { versionNumber: number; reverted: number; left: AskUndoResult["left"] };
  /** The plan was made for a version the schedule has left: Apply is off (ask again). */
  stale: boolean;
  busy: boolean;
  /** Anything in the box is working: every Apply waits. */
  anyBusy: boolean;
  /** Questions mode (a final term, a viewer): a remembered card is shown, never applied from here. */
  readOnly?: boolean;
  onApply: () => void;
  undoButton: ReactNode;
}) {
  const on = plan.rows.filter(isOn).length;
  const settled = !!applied;
  return (
    <div className={s.plan} aria-label="Proposed changes">
      {/* 2026-10-30: what Ask changed in the browser model's reading (a wider selection included), said before the rows */}
      {plan.notes?.map((n) => (
        <p key={n} className="small" role="note">
          {n}
        </p>
      ))}
      {plan.rows.length > 0 && (
        <ul className={s.rows}>
          {plan.rows.map((r) => {
            const to = r.kind === "switch" ? r.to : letter(r.to, r.course);
            return (
              <li key={r.id} className={r.red ? s.rowRed : s.row}>
                <label className={s.rowLabel}>
                  {!settled && <input type="checkbox" checked={isOn(r)} onChange={() => toggle(r)} aria-label={`Include ${r.student} ${r.course}`} />}
                  <span className={s.rowMain}>
                    <strong className="mono">{r.student}</strong>
                    {r.name ? ` · ${r.name}` : ""} · {r.program}:{" "}
                    <span className="mono">
                      {r.course} {letter(r.from, r.course)} → {r.kind === "drop" ? "dropped" : r.kind === "add" && !r.to ? "needs a section" : to}
                    </span>
                    {r.kind === "override" && <Chip tone="red">over the max</Chip>}
                    {r.kind === "drop" && <Chip tone="red">drop</Chip>}
                    {r.kind === "add" && <Chip tone="info">added back</Chip>}
                  </span>
                </label>
                <p className={`tiny muted mono ${s.rowNote}`}>
                  {[r.seatsFrom ? seats(r.seatsFrom) : "", r.seatsTo ? seats(r.seatsTo) : "", r.note].filter(Boolean).join(" · ")}
                </p>
              </li>
            );
          })}
        </ul>
      )}
      {plan.skipped.length > 0 && <SkippedList skipped={plan.skipped} />}
      {plan.rows.length > 0 && (
        <div className={`cluster ${s.actions}`}>
          {settled ? (
            <>
              <Chip tone="ok">
                <Check size={12} aria-hidden /> Applied as version {applied!.versionNumber}
              </Chip>
              {/* round 9 (QA D10): the undo is a version of its own, said in words */}
              {undone ? <Chip tone="outline">Undone, saved as version {undone.versionNumber}{undone.left.length ? ` (${undone.left.length} left)` : ""}</Chip> : undoButton}
            </>
          ) : readOnly ? (
            <span className="tiny muted">Not applied. {ASK_OUTRO.questions}</span>
          ) : (
            <>
              <Button size="sm" variant="primary" disabled={anyBusy || !on || stale} onClick={onApply}>
                {busy ? "Applying…" : `Apply ${on} change${on === 1 ? "" : "s"}`}
              </Button>
              <span className="tiny muted">{stale ? staleCardText(plan.baseVersionNumber) : `One version, one Undo. ${plan.summary}`}</span>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * "190 skipped (why)": one line per reason, with the students it covers ("190 students: 95-896 A is full …"), so a mass
 * request reads in a few lines (2026-10-30). The rows are rendered only while the list is open: a closed <details>
 * copies as its rows' empty markup, which pasted as dozens of blank bullets.
 */
function SkippedList({ skipped }: { skipped: AskPlan["skipped"] }) {
  const [open, setOpen] = useState(false);
  const groups = new Map<string, AskPlan["skipped"]>();
  for (const k of skipped) groups.set(k.reason, [...(groups.get(k.reason) ?? []), k]);
  const shown = [...groups.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 50);
  const who = (k: AskPlan["skipped"][number]) => [k.student, k.course].filter(Boolean).join(" · ");
  return (
    <details className={s.skipped} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="small">{skipped.length} skipped (why)</summary>
      {open && (
        <ul className="small">
          {shown.map(([reason, ks]) =>
            ks.length === 1 ? (
              <li key={reason}>
                {who(ks[0]) ? <span className="mono">{who(ks[0])}</span> : null}
                {who(ks[0]) ? ": " : ""}
                {reason}
              </li>
            ) : (
              <li key={reason}>
                {ks.length} rows: {reason}{" "}
                <span className="mono tiny muted">
                  ({ks.slice(0, 8).map(who).filter(Boolean).join(", ")}
                  {ks.length > 8 ? `, and ${ks.length - 8} more` : ""})
                </span>
              </li>
            ),
          )}
          {groups.size > 50 && <li>…and {groups.size - 50} more reasons</li>}
        </ul>
      )}
    </details>
  );
}
