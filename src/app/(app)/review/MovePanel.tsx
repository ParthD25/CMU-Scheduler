"use client";
// Manual placement: move, place, add, swap or drop. Every section is previewed for conflict and capacity.
// 2026-11-09 (the owner's rules): a student is never placed into a course they are exempt from (the old "override
// exemption" is gone: the exemption is removed on Upload first). 2026-11-20 (build plan 8.2 and 10): a section whose
// room has no seat left at a moment it meets ("Room full") can be picked. The panel shows the room and its numbers
// before the save, with its own tick, apart from the section-max tick, and the placement stays locked so the next
// build keeps it. 2026-11-05 (the owner's rule): a section that would put the student into a Monday-to-
// Thursday overlap is never saved and there is no "Save anyway"; the panel names the clash and offers the real
// alternates (the course's other sections that fit the week, with how each differs: alternates.ts), or the clashing
// course's own move. A swap ("Also drop") is checked on the week after the drop, so a course swapped for an overlapping
// alternative saves in one step (PR #131 review, Codex). A pick over its max still needs the explicit confirmation
// (policy G). Manual placements lock by default so a re-run keeps them. 2026-11-20 (the build plan 3.6: one of, never
// two): adding a course while the student holds another course of the same either-or set is a switch. "Also drop" starts
// on the held course, and with it changed the save stays off and the refusal shows.
import { CircleCheck, CircleX, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button, Chip, Field, Notice, Panel, cx } from "@/components/ui";
import { alternateWords, alternatesFor, alternatesLine, courseOfKey, fitsNote } from "@/lib/alternates";
import { ApiError, engine } from "@/lib/api";
import { clash } from "@/lib/final-check";
import { sharedSuffix } from "@/lib/over-max";
import { meets } from "@/lib/timetable";
import { heldAlternative, movePushes, roomPushKey, roomPushSentence, secondAlternativeMessage } from "@/lib/validator";
import type { CreateVersionBody, PreviewMoveResult, ReportResult, Section, SuggestedAlternate } from "@/lib/types";
import { errorText, type Loaded } from "../results/shared";
import styles from "./page.module.css";

export function MovePanel({
  loaded: { run, version, dataset },
  aid,
  course,
  title,
  current,
  exempt,
  preview,
  previewError,
  pick,
  onPick,
  editable,
  dropOptions,
  swapCandidates,
  commit,
  onClose,
  onOpenCourse,
}: {
  loaded: Loaded;
  aid: string;
  course: string;
  title: string;
  current: string | null;
  exempt: boolean;
  preview: PreviewMoveResult | null;
  previewError: string | null;
  pick: string | null;
  onPick: (sectionKey: string) => void;
  editable: boolean;
  dropOptions: { course: string; key: string }[];
  swapCandidates: { andrewId: string; name?: string; section: string }[];
  commit: (body: CreateVersionBody, report?: ReportResult) => Promise<void>;
  onClose: () => void;
  /** Open another course's move for this student (a clashing course, when no section of this one fits). */
  onOpenCourse?: (course: string) => void;
}) {
  const [reason, setReason] = useState("");
  const [lock, setLock] = useState(true);
  const [busy, setBusy] = useState(false);
  const [dropping, setDropping] = useState(false);
  // 2026-11-20: the other course of an either-or set this student already holds (an add of this course is a switch)
  const held = current ? null : heldAlternative(dataset, version.assignments, aid, course);
  const [alsoDrop, setAlsoDrop] = useState(held?.course ?? "");
  // a save the server refused as a second course of one requirement: the held course the "Switch instead" button drops
  const [switchOffer, setSwitchOffer] = useState<string | null>(null);
  const [swapWith, setSwapWith] = useState("");
  const [overOk, setOverOk] = useState(false);
  const [roomOk, setRoomOk] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const reasonRef = useRef<HTMLInputElement>(null);
  const dropRef = useRef<HTMLButtonElement>(null);
  useEffect(() => formRef.current?.focus(), []);

  const sectionOf = (key: string | null) => (key ? dataset.sections.find((x) => `${x.course} ${x.section}` === key) : undefined);
  const fmt = (key: string | null) => {
    const s = sectionOf(key);
    return s ? meets(s).join(", ") : "";
  };
  const chosen = preview?.candidates.find((c) => c.sectionKey === pick && !c.isCurrent);
  const letter = chosen?.sectionKey.split(" ")[1];
  // the clash check reads the week after the chosen "Also drop" (PR #131 review, Codex): the preview was taken on
  // the unchanged week, so a clash with the course being dropped is no clash once it is gone; the engine's apply_move
  // drops first and checks the same way. A clash with any course the student keeps still blocks.
  const afterDrop = (conflicts: readonly string[]) => (alsoDrop ? conflicts.filter((k) => courseOfKey(k) !== alsoDrop) : [...conflicts]);
  const chosenConflicts = chosen ? afterDrop(chosen.conflicts) : [];
  const exemptBlocked = exempt && !current && !dropping && !swapWith;
  // one of, never two: with the held course kept, the add is refused (the same sentence as the server's)
  const secondBlocked = !!held && !dropping && !swapWith && alsoDrop !== held.course;
  const switching = !!held && !dropping && !swapWith && alsoDrop === held.course;
  const blocked = chosenConflicts.length > 0;
  // 2026-11-20: the rooms this pick would fill past their seats, by the save gate's own rule on the rows as they would
  // be saved ("Also drop" applied). The engine's preview marks the same target "Room full"; either one asks.
  const pickedKey = !dropping && !swapWith && chosen ? chosen.sectionKey : null;
  const roomPushed = pickedKey ? movePushes(dataset, version.assignments, aid, course, pickedKey, alsoDrop || null) : [];
  const roomFull = !dropping && !swapWith && !!chosen && !blocked && !exemptBlocked && (!!chosen.roomFull || roomPushed.length > 0);
  const overCap = !!chosen?.notes.some((n) => n.startsWith("Over capacity"));
  // the over-max confirmation (policy G) is its own tick, and never shown for a room: the room has its own
  const risky = !dropping && !!chosen && overCap && !blocked && !roomFull;
  // a placement saved past a room's seats stays locked, so the next build keeps it where the person put it
  const lockOn = lock || (roomFull && roomOk);
  // the real alternates for this student and course: the engine's list, or the same rule run here on an older engine
  const alternates: SuggestedAlternate[] = preview ? (preview.alternates ?? alternatesFor(dataset, version.assignments, aid, course)) : [];
  const fitting = alternates.filter((a) => a.fits || !afterDrop(a.conflicts).length);
  // a swap with another student is checked here as the server checks it: neither week may gain a Monday-to-Thursday
  // overlap (the refusal names this student's real alternates instead)
  const swapClash = (() => {
    if (!swapWith || !current) return null;
    const theirKey = version.assignments.find((a) => a[0] === swapWith && a[1] === course)?.[2];
    const theirs = sectionOf(theirKey ?? null);
    const mine = sectionOf(current);
    if (!theirs || !mine) return null;
    const week = (who: string) =>
      version.assignments
        .filter((a) => a[0] === who && a[1] !== course)
        .map((a) => sectionOf(a[2]))
        .filter((s): s is Section => !!s);
    const myClash = week(aid).filter((s) => clash(s, theirs)).map((s) => `${s.course} ${s.section}`);
    const theirClash = week(swapWith).filter((s) => clash(s, mine)).map((s) => `${s.course} ${s.section}`);
    if (!myClash.length && !theirClash.length) return null;
    return myClash.length
      ? `${theirKey} conflicts with ${myClash.join(", ")} in ${aid}'s week.`
      : `${current} conflicts with ${theirClash.join(", ")} in ${swapWith}'s week.`;
  })();
  const kind = dropping ? "drop" : alsoDrop ? "swap" : current ? "move" : "add";
  const verb = kind === "drop" ? "Drop" : swapWith || kind === "swap" ? "Swap" : current ? "Move" : "Place";

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    await save(alsoDrop);
  };

  const save = async (alsoDrop: string) => {
    if ((!dropping && !swapWith && !chosen) || !reason.trim()) return;
    if (!dropping && !swapWith && (blocked || exemptBlocked)) return; // never saved: no override exists
    if (held && !dropping && !swapWith && alsoDrop !== held.course) return; // a second course of one requirement
    if (swapClash) return;
    if (risky && !overOk) return;
    if (roomFull && !roomOk) return;
    setBusy(true);
    setError(null);
    setSwitchOffer(null);
    try {
      if (swapWith) {
        await commit({
          kind: "batch",
          baseVersionId: version.id,
          reason: reason.trim(),
          actions: [{ kind: "swap", andrewId: aid, otherAndrewId: swapWith, course }],
        });
        onClose();
        return;
      }
      const res = await engine("apply_move", {
        dataset,
        assignments: version.assignments,
        unplaced: version.unplaced,
        settings: run.settings,
        programs: run.programs,
        andrewId: aid,
        course,
        to: dropping ? null : chosen!.sectionKey,
        lock: dropping ? false : lockOn,
        confirmOverCapacity: !dropping && overCap && overOk,
        // the room's own confirmation: the section-max flag above never covers a room
        confirmOverRoom: roomFull && roomOk,
        alsoDrop: !dropping && alsoDrop ? alsoDrop : null,
      });
      await commit(
        {
          kind: dropping ? "drop" : alsoDrop ? "swap" : current ? "move" : "add",
          baseVersionId: version.id,
          reason: reason.trim(),
          // round 2 review (2026-10-31, policy G): the section the preview showed over its max (or its room's seats)
          ...(!dropping && overCap && overOk ? { confirmOverCapacity: [chosen!.sectionKey] } : {}),
          // 2026-11-20: the rooms shown above with their numbers, each by its own key; if the server counts another
          // number at the commit it asks again (the page's dialog), so only what was shown is accepted
          ...(roomFull && roomOk && roomPushed.length ? { confirmOverRoom: roomPushed.map(roomPushKey) } : {}),
          assignments: res.assignments,
          unplaced: res.unplaced,
          summary: res.summary,
          change: {
            student: aid,
            course,
            from: res.from,
            to: res.to,
            ...(alsoDrop && !dropping ? { alsoDrop, alsoFrom: res.alsoFrom ?? null } : {}),
          },
        },
        { ...res, practice: run.practice },
      );
      onClose();
    } catch (err) {
      setError(errorText(err));
      // 2026-11-20: the save gate refused a second course of one requirement ("aid|course|held key"): offer the switch
      const pushed = err instanceof ApiError && err.code === "second_alternative" ? (err.pushed ?? []) : [];
      const heldKey = pushed.map((k) => k.split("|")).find((p) => p[0] === aid && p[1] === course)?.[2];
      const heldCourse = heldKey ? courseOfKey(heldKey) : null;
      if (heldCourse && heldCourse !== alsoDrop && dropOptions.some((d) => d.course === heldCourse)) setSwitchOffer(heldCourse);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel
      accent
      title={
        <>
          {verb} <span className="mono">{course}</span> {title}
          {current && ` from section ${current.split(" ")[1]}`}
        </>
      }
      actions={<span className="small muted">Live check: this student&apos;s week + section loads</span>}
    >
      <form
        ref={formRef}
        tabIndex={-1}
        className="stack-sm"
        onSubmit={submit}
        aria-label={`${verb} ${course} for ${aid}`}
      >
        <p className="small muted">
          {current ? `Now ${fmt(current)}` : exempt ? "Exempt from this course" : "Not placed yet"}
          {preview &&
            (preview.targets && Object.keys(preview.targets).length
              ? ` · share by seats: ${Object.entries(preview.targets)
                  .map(([k, v]) => `${k.split(" ").pop()} ${v}`)
                  .join(", ")}`
              : ` · target load ${preview.target} per section`)}
        </p>
        {previewError && <Notice tone="bad">{previewError}</Notice>}
        {!preview && !previewError && (
          <p className="muted" role="status">
            Checking every section of {course}…
          </p>
        )}
        {preview && (
          <fieldset className={styles.options}>
            <legend className="sr-only">Sections of {course}</legend>
            {preview.candidates.map((c) => {
              const conflicts = afterDrop(c.conflicts);
              const isBlocked = conflicts.length > 0;
              const best = c.sectionKey === preview.best;
              const notes = c.notes.filter((n) => n !== "Best fit" && !n.startsWith("Time conflict") && !n.startsWith("Fits instead") && !n.startsWith("No other section"));
              const instead = c.notes.find((n) => n.startsWith("Fits instead") || n.startsWith("No other section")) ?? fitsNote(course, alternates);
              // a section the drop frees of its only clash shows as the engine would rate it with that course gone
              const verdict = isBlocked ? "blocked" : c.verdict === "blocked" ? (notes.length ? "warn" : "ok") : c.verdict;
              const Icon = isBlocked ? CircleX : verdict === "warn" ? TriangleAlert : CircleCheck;
              return (
                <label
                  key={c.sectionKey}
                  className={cx("option", `option--${verdict}`, c.isCurrent && styles.currentOption, styles.option)}
                >
                  <input
                    type="radio"
                    name="move-to"
                    value={c.sectionKey}
                    checked={pick === c.sectionKey && !c.isCurrent}
                    disabled={c.isCurrent || !editable}
                    onChange={() => {
                      setOverOk(false);
                      setRoomOk(false);
                      onPick(c.sectionKey);
                    }}
                  />
                  <div className={styles.optGrid}>
                    <div>
                      <p className="strong">
                        Section {c.sectionKey.split(" ")[1]} {c.isCurrent && <Chip tone="outline">Current</Chip>}
                      </p>
                      <p className="small muted">{fmt(c.sectionKey)}</p>
                    </div>
                    <div className={cx(styles.verdict, styles[`v_${verdict}`])}>
                      <Icon size={16} aria-hidden />
                      <div>
                        <p className="strong">
                          {isBlocked
                            ? `Time conflict with ${conflicts.join(", ")}`
                            : notes.length
                              ? notes.join(" · ")
                              : "No conflict"}
                          {!isBlocked && best && " · best fit"}
                        </p>
                        {isBlocked && <p className="small">Can&apos;t be saved: a Monday-to-Thursday overlap. {instead}</p>}
                      </div>
                    </div>
                    <div>
                      <p className="tiny muted">Section load</p>
                      <p className="small mono">
                        {`${c.isCurrent ? c.loadBefore : `${c.loadBefore} → ${c.loadAfter}`}${c.capacity ? ` / ${c.capacity}` : ""}${sharedSuffix(c.sharedWith)}`}
                      </p>
                    </div>
                    <div>
                      <p className="tiny muted">Day span</p>
                      <p className="small">{c.daySpan}</p>
                    </div>
                  </div>
                </label>
              );
            })}
          </fieldset>
        )}
        {!dropping && swapCandidates.length > 0 && (
          <Field label="Swap with…">
            <select
              className="input"
              value={swapWith}
              onChange={(e) => {
                setSwapWith(e.target.value);
                setAlsoDrop("");
                setRoomOk(false);
              }}
              disabled={!editable}
            >
              <option value="">Keep this student&apos;s section</option>
              {swapCandidates.map((c) => (
                <option key={c.andrewId} value={c.andrewId}>
                  {c.name ? `${c.andrewId} · ${c.name}` : c.andrewId} (section {c.section})
                </option>
              ))}
            </select>
          </Field>
        )}
        {!dropping && dropOptions.length > 0 && !swapWith && (
          <Field label="Also drop (optional, for a swap)">
            <select
              className="input"
              value={alsoDrop}
              onChange={(e) => {
                setAlsoDrop(e.target.value);
                setRoomOk(false); // the room's numbers may differ with that course gone: asked again
              }}
              disabled={!editable}
            >
              <option value="">Keep the student&apos;s other courses</option>
              {dropOptions.map((d) => (
                <option key={d.course} value={d.course}>
                  Drop {d.course} (section {d.key.split(" ")[1]})
                </option>
              ))}
            </select>
          </Field>
        )}
        {dropping && current && (
          <Notice tone="warn" title={`Drop ${course} section ${current.split(" ")[1]} for ${aid}?`}>
            The placement is removed and {course} shows as unplaced for this student until someone places it again.
            The drop is a new version, so it can be undone.
          </Notice>
        )}
        {!dropping && !swapWith && blocked && chosen && (
          <Notice tone="bad" title={`${chosen.sectionKey} conflicts with ${chosenConflicts.join(", ")}`}>
            A Monday-to-Thursday overlap is never saved. {alternatesLine(course, alternates)}
            {fitting.length > 0 && (
              <ul className={styles.alternates} aria-label={`Sections of ${course} that fit`}>
                {fitting.map((a) => (
                  <li key={a.key}>
                    <Button size="sm" variant="secondary" disabled={!editable} onClick={() => onPick(a.key)}>
                      {alternateWords(a)}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            {!fitting.length && onOpenCourse && (
              <ul className={styles.alternates} aria-label="Clashing courses to move instead">
                {[...new Set(chosenConflicts.map(courseOfKey))].map((c) => (
                  <li key={c}>
                    <Button size="sm" variant="secondary" disabled={!editable} onClick={() => onOpenCourse(c)}>
                      Move {c} instead
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </Notice>
        )}
        {switching && held && (
          <Notice tone="info" title="Switch">
            {`Switch: this drops ${held.key} and adds ${course}. A student takes one of ${held.courses.length === 1 ? held.courses[0] : `${held.courses.slice(0, -1).join(", ")} and ${held.courses[held.courses.length - 1]}`}.`}
          </Notice>
        )}
        {secondBlocked && held && (
          <Notice tone="bad" title={`${aid} already takes ${held.course}`}>
            {secondAlternativeMessage(aid, course, held.course, held.key, held.courses)}
            <ul className={styles.alternates} aria-label="Switch instead">
              <li>
                <Button size="sm" variant="secondary" disabled={!editable} onClick={() => setAlsoDrop(held.course)}>
                  Switch instead
                </Button>
              </li>
            </ul>
          </Notice>
        )}
        {switchOffer && (
          <Notice tone="bad" title="A student takes one course of one requirement">
            {error}
            <ul className={styles.alternates} aria-label="Switch instead">
              <li>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!editable || busy}
                  onClick={() => {
                    setAlsoDrop(switchOffer);
                    void save(switchOffer);
                  }}
                >
                  Switch instead
                </Button>
              </li>
            </ul>
          </Notice>
        )}
        {exemptBlocked && (
          <Notice tone="bad" title={`${aid} is exempt from ${course}`}>
            {aid} is exempt from {course} this term, so it can&apos;t be placed there. Remove the exemption on Upload first.
          </Notice>
        )}
        {roomFull && chosen && (
          <Notice tone="warn" title="This would put the room past its seats">
            {`${roomPushed.length ? roomPushed.map(roomPushSentence).join(" ") : `${chosen.notes.find((n) => n.startsWith("Room full")) ?? "Room full"}.`} You can still save. The room will show as OVER ROOM, and Mark final will ask about it.`}
            <label className={styles.check} style={{ display: "flex", marginTop: 8 }}>
              <input type="checkbox" checked={roomOk} onChange={(e) => setRoomOk(e.target.checked)} disabled={!editable} />
              Yes, go past this room&apos;s seats
            </label>
            <p className="small" style={{ marginTop: 4 }}>This placement stays locked, so the next build keeps it.</p>
          </Notice>
        )}
        {!dropping && swapWith && swapClash && (
          <Notice tone="bad" title="This swap would add a time conflict">
            {swapClash} A Monday-to-Thursday overlap is never saved. {alternatesLine(course, alternates)}
          </Notice>
        )}
        {risky && chosen && (
          <Notice tone="warn" title="This would put the section over its max">
            {`${chosen.sectionKey} would be ${chosen.loadAfter}${chosen.capacity ? ` / ${chosen.capacity}` : ""}${sharedSuffix(chosen.sharedWith)}. You can still save with a warning.`}
            <label className={styles.check} style={{ display: "flex", marginTop: 8 }}>
              <input type="checkbox" checked={overOk} onChange={(e) => setOverOk(e.target.checked)} disabled={!editable} />
              Yes, put this section over its max
            </label>
          </Notice>
        )}
        <Field label="Reason (required, saved to the audit log)" error={error}>
          <input
            ref={reasonRef}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={500}
            required
            disabled={!editable}
            placeholder="e.g. Free Tue/Thu afternoon for CS recitation"
          />
        </Field>
        {dropping ? (
          <div className={styles.moveFoot}>
            <Button
              variant="secondary"
              className="push"
              onClick={() => {
                setDropping(false);
                setOverOk(false);
                setRoomOk(false);
                requestAnimationFrame(() => dropRef.current?.focus());
              }}
              disabled={busy}
            >
              Back
            </Button>
            <Button type="submit" variant="danger" disabled={!editable || busy || !reason.trim()}>
              {busy ? "Dropping…" : `Drop ${course}`}
            </Button>
          </div>
        ) : (
          <div className={styles.moveFoot}>
            <label className={styles.check}>
              <input type="checkbox" checked={lockOn} onChange={(e) => setLock(e.target.checked)} disabled={!editable || (roomFull && roomOk)} />
              Lock after saving so re-runs keep it
            </label>
            {current && (
              <Button
                ref={dropRef}
                variant="ghost"
                onClick={() => {
                  setDropping(true);
                  setAlsoDrop("");
                  setOverOk(false);
                  setRoomOk(false);
                  requestAnimationFrame(() => reasonRef.current?.focus());
                }}
                disabled={!editable || busy}
              >
                Drop this course…
              </Button>
            )}
            <Button variant="secondary" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={!editable || busy || (!swapWith && !chosen) || !reason.trim() || (!swapWith && (blocked || exemptBlocked || secondBlocked)) || !!swapClash || (risky && !overOk) || (roomFull && !roomOk)}
            >
              {busy
                ? "Saving…"
                : swapWith
                  ? swapClash
                    ? "Can't swap: time conflict"
                    : "Swap sections"
                  : blocked || exemptBlocked || secondBlocked
                    ? exemptBlocked
                      ? "Exempt: can't be placed"
                      : secondBlocked
                        ? `Already takes ${held!.course}`
                        : "Pick a section that fits"
                    : letter
                      ? `${roomFull ? "Save past the room's seats to" : risky ? "Save over the max to" : verb} section ${letter}`
                      : "Pick a section"}
            </Button>
          </div>
        )}
      </form>
    </Panel>
  );
}
