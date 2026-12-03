"use client";
// Either-or courses. 2026-11-20 (the owner): a cell that lists several courses takes the FIRST course by default, with
// no asking (no "which default" question), so this panel never blocks a build. It stays as an OPTIONAL override: Erin
// may pick a different course for a program, or "either: fill by seats", or mark one neither (no sections this term).
// Every option shows its seats left and how many students a pick affects; a pick that needs more seats than are left
// asks first. Picks are stored per term, audited and can be undone.
// 2026-11-21 (the owner, "Stop applying them"): a pick saved under the retired blocking "which default" question
// (ChoiceState.retired) is shown on its choice as no longer applied, the choice takes its first course (one found on
// the Conflict Sheets only: what its program's curriculum lists, said on the choice), and Erin can pick an override
// again (it then applies) or clear the old picks.
// Review (2026-11-21, round 4): the title and the first paragraph said every choice takes its first course. A choice
// found on the Conflict Sheets only does not unless the program's curriculum lists two of its courses (a build gives
// it no course, or leaves the one listed course as it is), so the title counts only the choices that do, and each of
// the others says on its own line what its students take with no pick (choices.ts choiceDefault, noDefaultWords).
import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "@/lib/api";
import {
  availableOptions,
  choiceDefault,
  choiceImpact,
  decisionFor,
  describeSource,
  FILL_BY_SEATS,
  groupImpact,
  groupSameChoice,
  NEITHER,
  noDefaultWords,
  noStudentsLine,
  notOfferedTitle,
  originLine,
  overSeatsWarning,
  pendingCounts,
  pendingHeadline,
  pendingItems,
  pickLabel,
  reopenedItems,
  reopenReason,
  retiredItems,
  retiredLine,
  retiredReason,
  seatsLabel,
  splitByStudents,
  type ChoiceDatasetView,
  type ChoiceItem,
  type ChoiceOrigin,
  type ChoiceState,
} from "@/lib/choices";
import { errorText, when, who } from "@/lib/files";
import s from "./ChoicesPanel.module.css";
import { useConfirm } from "./ConfirmDialog";
import { Button, Chip, cx, Notice, Panel } from "./ui";

const EMPTY: ChoiceState = { items: [], decisions: [] };

/** The term's choices from the server. `replace` is called after Convert with what it found. */
export function useChoices(termId: string) {
  const [state, setState] = useState<ChoiceState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setState(await api.getChoices(termId));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, [termId]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- async: state changes only after the fetch
    void load();
  }, [load]);
  const replace = useCallback(
    async (items: ChoiceItem[], origin?: ChoiceOrigin | null) => {
      const next = await api.syncChoices(termId, items, origin);
      setState(next);
      return next;
    },
    [termId],
  );
  const current = state ?? EMPTY;
  return { state: current, loaded: state !== null, error, pending: pendingItems(current.items, current.decisions), replace, setState };
}

const label = (o: { course: string; title: string }) => (o.title ? `${o.course} ${o.title}` : o.course);
const students = (n: number | null | undefined) => (n === null || n === undefined ? "" : ` · ${n} student${n === 1 ? "" : "s"} affected`);
const NEITHER_LABEL = "Neither: no sections this term";

export function ChoicesPanel({
  termId,
  state,
  onChange,
  editable,
  dataset,
  onSaving,
}: {
  termId: string;
  state: ChoiceState;
  onChange: (next: ChoiceState) => void;
  editable: boolean;
  /** The checked dataset (seats left per option, students a pick affects); null before the files are checked. */
  dataset?: ChoiceDatasetView | null;
  /** Told when the first pick starts saving and when the last one lands: the page holds Build until then, so a press
   *  right after a pick never meets the server's "choices need you" refusal (round 8, found by the Ask verifier). */
  onSaving?: (saving: boolean) => void;
}) {
  // Busy per item (round 8, U06): a pick saving for one program never greys the others' buttons; the picked item
  // moves to "decided" at once (an optimistic pick), so the list does not jump a second time when the server answers.
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(0);
  const { confirm, dialog } = useConfirm();
  const { items, decisions } = state;
  const ds = dataset ?? null;
  const pending = pendingItems(items, decisions);
  const reopened = new Set(reopenedItems(items, decisions).map((i) => i.id));
  // round 4: how many of the choices with no pick take a first course, and how many a build gives none (choiceDefault)
  const counts = pendingCounts(ds, pending);
  // 2026-11-21: the choices whose pick was saved under the old "which default" question (each takes its first course,
  // or, found on the Conflict Sheets only, what its program's curriculum lists: choiceDefault)
  const old = retiredItems(items, state.retired, decisions);
  const oldPick = (id: string) => (old.some((i) => i.id === id) ? decisionFor(state.retired ?? [], id) : undefined);
  const oldFirst = old.every((i) => choiceDefault(ds, i).kind === "first");
  const decided = items.filter((i) => !pending.includes(i));
  // round 9, QA U12: picks that reach no student fold into one line under the others
  const decidedSplit = splitByStudents(ds, decided);
  if (!items.length) return null;

  const itemBusy = (id: string) => busy.has(id);
  const groupBusy = (g: { key: string; items: ChoiceItem[] }) => busy.has(g.key) || g.items.some((i) => busy.has(i.id));
  const saving = (id: string, pick: string) => busy.has(id) && busy.has(`${id}:${pick}`);

  async function run(keys: string[], fn: () => Promise<ChoiceState>, optimistic?: (prev: ChoiceState) => ChoiceState) {
    const before = state;
    setBusy((b) => new Set([...b, ...keys]));
    setError(null);
    if (++inFlight.current === 1) onSaving?.(true);
    if (optimistic) onChange(optimistic(before));
    try {
      onChange(await fn());
    } catch (e) {
      if (optimistic) onChange(before);
      setError(errorText(e));
    } finally {
      setBusy((b) => new Set([...b].filter((k) => !keys.includes(k))));
      if (--inFlight.current === 0) onSaving?.(false);
    }
  }
  /** The pick as the server will record it (an override, 2026-11-21), shown while the save is in flight. It replaces
   *  the item's stored pick, one saved under the old question included. */
  const provisional = (picked: ChoiceItem[], pick: string, scope: "item" | "same") => (prev: ChoiceState): ChoiceState => {
    const ids = new Set(picked.map((i) => i.id));
    const now = new Date().toISOString();
    return {
      ...prev,
      decisions: [
        ...prev.decisions.filter((d) => !ids.has(d.itemId)),
        ...picked.map((i) => ({ itemId: i.id, program: i.program, courses: i.courses, pick, decidedBy: "you", decidedAt: now, scope, override: true as const })),
      ],
      ...(prev.retired ? { retired: prev.retired.filter((d) => !ids.has(d.itemId)) } : {}),
    };
  };
  /** 2026-11-21: clear the picks saved under the old question (they never apply; the choices keep their first course).
   *  Old picks only: an override a colleague made on one of these since the page loaded stays. */
  const clearOld = () =>
    void run(
      ["retired:clear", ...old.map((i) => i.id)],
      () => api.undoChoices(termId, old.map((i) => i.id), { retiredOnly: true }),
    );
  const confirmSeats = async (pick: string, affected: number | null | undefined, left: number | null | undefined) => {
    const warning = overSeatsWarning(pick, affected, left);
    return !warning || confirm({ title: `${pick} would go over its max`, body: warning, confirmLabel: "Go ahead anyway", cancelLabel: "Keep choosing" });
  };
  const pickOne = async (item: ChoiceItem, pick: string) => {
    const impact = choiceImpact(ds, item);
    if (!(await confirmSeats(pick, impact?.affected, impact?.options.find((o) => o.course === pick)?.seatsLeft))) return;
    void run(
      [item.id, `${item.id}:${pick}`],
      () => api.setChoices(termId, [{ itemId: item.id, pick }], "item"),
      provisional([item], pick, "item"),
    );
  };
  const pickAll = async (group: { key: string; items: ChoiceItem[] }, pick: string) => {
    const affected = groupImpact(ds, group.items)?.affected;
    const left = ds && group.items[0] ? choiceImpact(ds, group.items[0])?.options.find((o) => o.course === pick)?.seatsLeft : undefined;
    if (!(await confirmSeats(pick, affected, left))) return;
    void run(
      [group.key, `${group.key}:${pick}`, ...group.items.map((i) => i.id)],
      () => api.setChoices(termId, group.items.map((i) => ({ itemId: i.id, pick })), "same"),
      provisional(group.items, pick, "same"),
    );
  };
  /** One decided pick: what was picked, by whom and when, and its Undo. */
  const decidedRow = (item: ChoiceItem) => {
    const d = decisionFor(decisions, item.id)!;
    return (
      <li key={item.id} className={s.item}>
        <strong>{item.program}</strong>
        <span className="small">
          <span className="mono">{item.courses.join(" or ")}</span> → <strong className="mono">{pickLabel(d.pick)}</strong>
          {ds ? <span className="tiny muted">{students(choiceImpact(ds, item)?.affected)}</span> : null}
          <span className="tiny muted" title={d.decidedBy}>
            {" "}
            · {who(d.decidedBy)} · {when(d.decidedAt)}
            {d.scope === "same" ? " · applied to everyone with this choice" : ""}
          </span>
        </span>
        <Button
          size="sm"
          variant="ghost"
          disabled={!editable || itemBusy(item.id)}
          aria-label={`Undo the ${item.program} pick`}
          onClick={() => void run([item.id, `${item.id}:undo`], () => api.undoChoices(termId, [item.id]))}
        >
          {saving(item.id, "undo") ? "Undoing…" : "Undo"}
        </Button>
      </li>
    );
  };
  // 2026-11-21: a sync made before the picks saved under the old question stopped applying counted them as kept, so
  // its counts are not shown (one made since carries `retired`)
  const sync = typeof state.lastSync?.retired === "number" ? state.lastSync : null;
  const origin = originLine(items.length, state.origin);

  return (
    <Panel
      title={pending.length ? pendingHeadline(counts.first, counts.noDefault, counts.unknown) : "Every course choice is made"}
      eyebrow="Either-or courses · optional override"
    >
      <div className="stack-sm">
        {pending.length > 0 && (
          <p className="small muted">
            The files list a choice between courses.{" "}
            {counts.noDefault + counts.unknown === 0 ? (
              <>
                Each takes the <strong>first course</strong> by default, so Build schedule runs without a pick.
              </>
            ) : (
              <>
                A choice the program&apos;s curriculum lists takes the <strong>first course</strong> by default. Each of
                the others says below what its students take. Build schedule runs without a pick.
              </>
            )}{" "}
            You can override one here: a pick applies to students in that program who have
            no exam placement or exemption for it. <strong>Either: fill by seats</strong> lets the build put each
            student in whichever option has seats. <strong>Neither</strong> applies only when no option has sections
            this term (the gap is then listed under Needs attention).
          </p>
        )}
        {origin && (
          <p className="small muted" data-testid="choice-origin">
            {origin}
          </p>
        )}
        {!ds && items.length > 0 && (
          <p className="tiny muted" role="status">
            Seats left and students affected appear once the term&apos;s checked data is loaded.
          </p>
        )}
        {sync && (sync.dropped > 0 || sync.reopened > 0 || sync.kept > 0) && (
          <p className="small muted" role="status">
            Since the last upload: kept {sync.kept} earlier pick{sync.kept === 1 ? "" : "s"}
            {sync.dropped ? `, dropped ${sync.dropped} that no longer apply` : ""}
            {sync.reopened ? `, ${sync.reopened} no longer appl${sync.reopened === 1 ? "ies" : "y"} (${sync.reopened === 1 ? "it is" : "each is"} built as if nothing was picked, unless you pick again)` : ""}.
          </p>
        )}
        {old.length > 0 && (
          <Notice
            tone="warn"
            title="Picks from the old question are no longer applied"
            actions={
              editable ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy.has("retired:clear") || old.some((i) => itemBusy(i.id))}
                  aria-label={`Clear the ${old.length} old pick${old.length === 1 ? "" : "s"}`}
                  onClick={clearOld}
                >
                  {busy.has("retired:clear") ? "Clearing…" : `Clear the old pick${old.length === 1 ? "" : "s"}`}
                </Button>
              ) : undefined
            }
          >
            <p className="small" data-testid="choice-retired">
              {retiredLine(old.length, oldFirst)}
            </p>
          </Notice>
        )}
        {error && <Notice tone="bad">{error}</Notice>}
        {groupSameChoice(pending).map((g) => {
          const all = groupImpact(ds, g.items);
          const first = g.items[0] ? choiceImpact(ds, g.items[0]) : null;
          return (
            <section key={g.key} className={s.group} aria-label={g.options.map((o) => o.course).join(" or ")}>
              <div className={s.groupHead}>
                <p className="strong">
                  {g.options.map((o, i) => (
                    <span key={o.course}>
                      {i > 0 && <span className={s.vs}> or </span>}
                      <span className="mono">{label(o)}</span>
                    </span>
                  ))}
                </p>
                {g.items.length > 1 && (
                  <div className={s.options}>
                    <span className="small muted">
                      Same choice in {g.items.length} programs{students(all?.affected)}:
                    </span>
                    {g.options.map((o) => (
                      <Button
                        key={o.course}
                        size="sm"
                        variant="secondary"
                        disabled={!editable || groupBusy(g) || o.available === false}
                        aria-label={`Use ${o.course} for all ${g.items.length} programs`}
                        title={
                          o.available === false
                            ? notOfferedTitle(o.course)
                            : seatsLabel(first?.options.find((x) => x.course === o.course)?.seatsLeft, true, !!ds)
                        }
                        onClick={() => void pickAll(g, o.course)}
                      >
                        {saving(g.key, o.course) ? "Saving…" : `Use ${o.course} for all ${g.items.length}`}
                      </Button>
                    ))}
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={!editable || groupBusy(g) || !g.items.some((i) => availableOptions(i).length)}
                      aria-label={`Either, fill by seats, for all ${g.items.length} programs`}
                      onClick={() => void pickAll(g, FILL_BY_SEATS)}
                    >
                      {saving(g.key, FILL_BY_SEATS) ? "Saving…" : `Either, fill by seats, for all ${g.items.length}`}
                    </Button>
                  </div>
                )}
              </div>
              <ul className={s.items}>
                {g.items.map((item) => {
                  const impact = choiceImpact(ds, item);
                  const offered = availableOptions(item);
                  const earlier = decisionFor(decisions, item.id);
                  const before = oldPick(item.id);
                  const now = choiceDefault(ds, item);
                  const reopen = reopened.has(item.id) && earlier ? earlier : undefined;
                  // round 4: with no earlier pick to speak of, a choice that takes no first course says so itself
                  const plain = !reopen && !before ? noDefaultWords(item, now) : "";
                  return (
                    <li key={item.id} className={s.item}>
                      <strong>
                        {item.program}
                        {impact ? <span className="tiny muted">{students(impact.affected)}</span> : null}
                      </strong>
                      <div className={s.options}>
                        {item.options.map((o, i) => {
                          const left = impact?.options.find((x) => x.course === o.course);
                          const offer = o.available !== false && (left ? left.sections > 0 || o.available === true : true);
                          return (
                            <span key={o.course} className={s.options}>
                              {i > 0 && <span className={s.vs}>vs</span>}
                              <Button
                                size="sm"
                                variant="primary"
                                disabled={!editable || itemBusy(item.id) || !offer}
                                title={offer ? undefined : notOfferedTitle(o.course)}
                                aria-label={`${item.program}: use ${label(o)}`}
                                onClick={() => void pickOne(item, o.course)}
                              >
                                {saving(item.id, o.course) ? "Saving…" : label(o)}
                              </Button>
                              <span className="tiny muted">{seatsLabel(left?.seatsLeft, offer, !!ds)}</span>
                            </span>
                          );
                        })}
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={!editable || itemBusy(item.id) || offered.length === 0}
                          title={offered.length === 0 ? "No option has sections this term" : undefined}
                          aria-label={`${item.program}: either, fill by seats`}
                          onClick={() => void pickOne(item, FILL_BY_SEATS)}
                        >
                          {saving(item.id, FILL_BY_SEATS) ? "Saving…" : "Either: fill by seats"}
                        </Button>
                        <Button
                          size="sm"
                          variant={offered.length === 0 ? "secondary" : "ghost"}
                          disabled={!editable || itemBusy(item.id) || offered.length > 0}
                          title={
                            offered.length > 0
                              ? `${offered.join(" / ")} has sections this term, so Neither doesn't apply: pick one option or Either.`
                              : "No option has sections this term: the build goes on and the gap is listed under Needs attention."
                          }
                          aria-label={`${item.program}: neither, no sections this term`}
                          onClick={() => void pickOne(item, NEITHER)}
                        >
                          {saving(item.id, NEITHER) ? "Saving…" : NEITHER_LABEL}
                        </Button>
                      </div>
                      <span />
                      <p className={cx("tiny muted", s.where)}>
                        {reopen && <Chip tone="warn">{reopenReason(item, reopen, now)}</Chip>}
                        {before && <Chip tone="warn">{retiredReason(before, item, now)}</Chip>}
                        {plain && <Chip tone="warn">{plain}</Chip>}{" "}
                        From {item.sources.length ? item.sources.map(describeSource).join(" and ") : "the converted files"}
                      </p>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
        {decided.length > 0 && (
          <details open={pending.length === 0}>
            <summary>
              {decided.length} decided <Chip tone="ok">Saved per term</Chip>
            </summary>
            <ul className={s.items}>{decidedSplit.some.map(decidedRow)}</ul>
            {decidedSplit.none.length > 0 && (
              <details>
                <summary className="small">{noStudentsLine(decidedSplit.none.length)}</summary>
                <ul className={s.items}>{decidedSplit.none.map(decidedRow)}</ul>
              </details>
            )}
          </details>
        )}
        {dialog}
      </div>
    </Panel>
  );
}
