"use client";
// Step 4: per-program files first, then the rosters for the Student Services Suite (S3), the whole schedule, and the checks before marking the run
// final. Contract §7 "Export". Every file the user takes away is recorded with POST …/audit.
import { IfCanDownload, IfCanEdit } from "@/components/Allowed";
import { Copy, Download } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useApp, useRoomCapsState, useRunData, type VersionWithData } from "@/components/AppProvider";
import { FinalRunActions } from "@/components/FinalRunActions";
import { PageHeader } from "@/components/PageHeader";
import { RunDetails } from "@/components/RunDetails";
import { RuledTable } from "@/components/RuledTable";
import {
  Button,
  ButtonLink,
  Checklist,
  Chip,
  cx,
  Field,
  Notice,
  Panel,
  Stamp,
  type ChecklistItem,
} from "@/components/ui";
import * as api from "@/lib/api";
import { managesWorkspace, MARK_FINAL_BY_ADMIN, MARK_FINAL_NOT_MANAGED, publishesToAdvisors } from "@/lib/advisor-publish";
import { uploadRecordId } from "@/lib/dataset-source";
import { hasRole } from "@/lib/roles";
import { distinctTimes, fmtMinutes } from "@/lib/timetable";
import {
  DATA_MODE_FILE_PREFIX,
  dataModeOf,
  sectionKey,
  type AuditEvent,
  type Dataset,
  type ExportFile,
  type PostAuditBody,
  type Preflight,
  type Run,
  type RunStatus,
  type TermWithHead,
} from "@/lib/types";
import { errorText, fromBase64, saveBase64, saveZip, slug, when, who } from "@/lib/files";
import gate from "../results/shared.module.css";
import { latestOf, StaleVersionNotice } from "../results/shared";
import s from "./page.module.css";
import { highlightByDefault, masterDownloadType, sanitizeSchoolMasterForArchive, schoolMasterExport, type SchoolMasterGap } from "@/lib/school-master";
import { programFilesZipName } from "@/lib/archive-naming";
import { overMaxCount, overMaxCountWords, overMaxEvents, roomAcceptKey, roomAcceptLine, roomOverSentence, type RoomOverEvent } from "@/lib/over-max";
import {
  acknowledgeLegacySecret,
  adoptedLegacySecret,
  adoptLegacyCopies,
  lockedSecretStatus,
  readTermSecret,
  rememberTermSecret,
  secretMatchesVerifier,
  type LegacyAdoption,
} from "@/lib/term-secret";
import { TermSecretField } from "@/components/TermSecretField";
import { LegacyCopiesNotice } from "@/components/LegacyCopiesNotice";
import { MIN_SECRET } from "../upload/csv";
import { pendingSheet } from "@/lib/sheet-questions";
import { exemptCourses, finalCheck, finalRefusal, secondAlternativePairs } from "@/lib/final-check";
import { secondAlternativeFinalQuestion } from "@/lib/validator";
import { acksFromEvents, groupProblems, ofKind, roomGroups, type ProblemKind } from "@/lib/problems";
import { runSeats, storedSeatsOf } from "@/lib/rooms";
import { roomSeatsCheck, seatsWait, type SeatsStatus, type ShownCheck } from "@/lib/seats-now";
import { useConfirm } from "@/components/ConfirmDialog";
import { b64, pseudonymizer } from "../upload/csv";
import { ProgramMessage } from "./ProgramMessage";
import { latestEventBy, programFileStatus, startingRecipients } from "@/lib/program-message";
import { keepNewer } from "@/lib/run-events";
import { runEvents } from "@/lib/run-events-tab";

const MAX_UPLOAD = 3_000_000; // engine limit for one file (contract §0)
const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
/** The closing words of the pre-flight's "Room seats" detail while a room is over (scheduler/webapi.py _preflight). */
const ROOMS_ASKED = " Mark final asks you to accept each room.";
/** "x00000005: 90-707 and 90-711", one student of Mark final's second_alternative `pushed` ("aid|90-707+90-711"). */
const pairLine = (key: string) => {
  const [aid, courses = ""] = key.split("|");
  return `${aid}: ${courses.split("+").join(" and ")}`;
};
const MINI_CHIP = { "1": ["m1", "Mini 1"], "2": ["m2", "Mini 2"], F: ["full", "Full semester"] } as const;
/** One address per line, never broken inside (the hyphen in "bida-advisor@…" is a line-break opportunity); `empty`
 *  says why there is none. */
const emails = (list: string, empty: ReactNode) =>
  list ? (
    list.split(/[,;\s]+/).filter(Boolean).map((e, i) => (
      <span key={`${i}-${e}`} className="nowrap" style={{ display: "block" }}>
        {e}
      </span>
    ))
  ) : (
    <span className="small muted">{empty}</span>
  );

export default function ExportsPage() {
  const { term } = useApp();
  const { run, version, dataset, storedDataset, seatsKey, seats, loading, error, refresh } = useRunData();
  // PR 4a.1 review (MAJOR 1): while the Rooms page's seats are read (or can't be), the page shows the run with its own
  // seats for what needs none, says "Room seats: checking" / "unknown", and holds Mark final and its files until they
  // are known (seats-now.ts); once read it is the dataset with them, keyed by them so the checks run again
  const shown = dataset ?? storedDataset;
  return (
    <>
      <PageHeader title="Export" flowStep={4}>
        Download the files the office sends out: one workbook per program for its advisors, and the rosters you paste
        into the Student Services Suite. When the checks pass, mark the run final. Every download is recorded in
        History.
      </PageHeader>
      {error ? (
        <Notice tone="bad" title="Couldn't load this run" actions={<Button onClick={refresh}>Try again</Button>}>
          {error}
        </Notice>
      ) : term && run && version && shown ? (
        // PR 4a.1: keyed by the seats too, so the checks run again once the Rooms page's seats arrive (or change)
        <Exports key={`${term.id}/${version.id}/${seatsKey}`} {...{ term, run, version, dataset: shown, seats, refresh }} />
      ) : loading ? (
        <div className={gate.loading} role="status" aria-label="Loading the run">
          <div className={gate.skelBlock} />
          <div className={gate.skelBlock} />
          <div className={gate.skelWide} />
          <p className="muted">Loading the run…</p>
        </div>
      ) : (
        <div className={cx("texture-timetable", s.empty)}>
          <p className="strong">Nothing to export yet</p>
          <p className="muted small">
            {term?.past
              ? "This past year has no stored schedule yet. On Upload, Convert its workbooks and press Store this year's schedule."
              : term?.latestDatasetId
                ? "This term's files are checked but no schedule has been built. Press Build schedule on Upload first."
                : "This term has no schedule yet. Upload the school files and build one first."}
          </p>
          <ButtonLink href="/upload" variant="primary">
            Go to Upload
          </ButtonLink>
        </div>
      )}
    </>
  );
}

type Loaded = { run: Run; version: VersionWithData; dataset: Dataset };

/** The term's FINAL run when it is not the one on screen (a newer draft is open): program files and the message to paste come
 *  from it (B1.5). null when there is none or the FINAL run is the current one. */
function useOtherFinalRun(term: TermWithHead, current: Loaded): Loaded | null {
  const finalId = term.finalRunId ?? (term.headRun?.status === "final" ? term.headRun.id : null);
  const wanted = finalId && finalId !== current.run.id ? finalId : null;
  const [other, setOther] = useState<{ id: string; data: Loaded | null } | null>(null);
  const currentDatasetId = current.run.datasetId;
  // 2026-11-19 (review of #143): the dataset as stored with the run, not the copy with the seats now. Each read of the
  // seats (a focus, a colleague's save) makes a new copy, and this effect then fetched the FINAL run again each time;
  // the seats now are applied below (runSeats starts from the stored one either way)
  const currentDataset = storedSeatsOf(current.dataset);
  const { caps, sheet } = useRoomCapsState();
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    (async () => {
      const { run } = await api.getRun(term.id, wanted);
      if (run.status !== "final") return null;
      const v = await api.getVersion(term.id, wanted, run.headVersionId);
      const dataset = run.datasetId === currentDatasetId ? currentDataset : (await api.getDataset(term.id, run.datasetId)).dataset;
      return { run, version: { ...v.version, assignments: v.assignments, unplaced: v.unplaced }, dataset };
    })().then(
      (loaded) => live && setOther({ id: wanted, data: loaded }),
      () => live && setOther({ id: wanted, data: null }),
    );
    return () => {
      live = false;
    };
  }, [term.id, wanted, currentDatasetId, currentDataset]);
  const got = wanted && other?.id === wanted ? other.data : null;
  // PR 4a review finding 2: the FINAL run's rooms read with the seats saved now too, as the run on screen's (useRunData)
  return useMemo(() => (got ? { ...got, dataset: runSeats(got.dataset, caps, sheet).dataset ?? got.dataset } : null), [got, caps, sheet]);
}

function Exports({
  term,
  run,
  version,
  dataset,
  seats,
  refresh,
}: {
  term: TermWithHead;
  run: Run;
  version: VersionWithData;
  dataset: Dataset;
  /** whether the Rooms page's seats are read (useRunData): until they are, "Room seats" says "checking" / "unknown" */
  seats: { status: SeatsStatus; error: unknown };
  refresh: () => void;
}) {
  const { refreshTerms, user, role, workspaces, operator, terms } = useApp();
  const { confirm, dialog } = useConfirm();
  const otherFinal = useOtherFinalRun(term, { run, version, dataset });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [preflight, setPreflight] = useState<Preflight | null>(null);
  // 2026-11-05 (Set B QA): the checks' engine call failed (the engine down, a time limit): its words, with a Try again,
  // instead of "Checking this run…" standing as the Mark-final reason for ever
  const [preflightError, setPreflightError] = useState<string | null>(null);
  const [preflightTry, setPreflightTry] = useState(0);
  const [events, setEvents] = useState<AuditEvent[] | null>(null);
  /** Settings › Advisor addresses (the same answer the message panel reads); null until loaded. */
  const [emailInfo, setEmailInfo] = useState<Awaited<ReturnType<typeof api.getProgramRecipients>> | null>(null);
  const [masterTemplate, setMasterTemplate] = useState<File | null>(null);
  const [masterReason, setMasterReason] = useState<string | null>(null);
  const [masterGap, setMasterGap] = useState<SchoolMasterGap | null>(null);
  // "Highlight what this run changed" (round 8.2): the box starts as highlightByDefault says for the status the master
  // is built with (ticked for a draft or test run, unticked for the FINAL master, so the copy the office sends is
  // plain). A tick or untick holds only for the status it was made under: Mark final and Undo final change run.status
  // in place (this component is keyed by term/version, so it is not remounted), and the box then starts over.
  const [highlightPick, setHighlightPick] = useState<{ status: RunStatus; on: boolean } | null>(null);
  /** The Master sheet filed at Upload for this run's dataset (its students input's sourceFileId), or null. */
  const [filedMasterId, setFiledMasterId] = useState<string | null>(null);
  const masterSeq = useRef(0); // a newer choice of workbook drops an older preview's answer
  const [picked, setPicked] = useState<string | null>(null);
  // legacy anonymized term: the secret that hashes IDs in the filed master lives in this tab only (term-secret.ts)
  const pseudonymised = term.dataMode === "anonymized";
  const [secret, setSecret] = useState(() => (pseudonymised ? readTermSecret(term.id) : ""));
  // the verifier check is async; its answer is kept with the secret it was for, so a retype never shows a stale verdict
  const [checked, setChecked] = useState<{ secret: string; ok: boolean } | null>(null);
  const secretMatch = checked?.secret === secret ? checked.ok : null;
  useEffect(() => {
    if (!pseudonymised || !term.secretVerifier || secret.trim().length < MIN_SECRET) return;
    let live = true;
    void secretMatchesVerifier(secret, term.secretVerifier).then((ok) => live && setChecked({ secret, ok }));
    return () => {
      live = false;
    };
  }, [pseudonymised, secret, term.secretVerifier]);
  // round 2 H: an older build's copy of this term's secret (now in this account's own record, legacy-copies.ts) is
  // used only once it matches the term's verifier; this term comes from the account's own term list
  const [legacy, setLegacy] = useState<LegacyAdoption | null>(null);
  useEffect(() => {
    if (!pseudonymised) return;
    let live = true;
    void adoptLegacyCopies({ id: term.id, secretVerifier: term.secretVerifier }).then((r) => {
      if (!live) return;
      setLegacy(r);
      if (r === "adopted") setSecret((cur) => cur || readTermSecret(term.id));
    });
    return () => {
      live = false;
    };
  }, [pseudonymised, term.id, term.secretVerifier]);
  const secretStatus = pseudonymised ? lockedSecretStatus(secret, secretMatch, MIN_SECRET) : null;
  // no secret, or the wrong one: a filed copy would carry unhashed IDs for a pseudonymised term; while the verifier
  // check is still running the button waits too, or a click in that moment files a copy hashed with a wrong secret
  // (a legacy term with no verifier has nothing to check and is never held)
  const secretReason = secretStatus === "enter" || secretStatus === "mismatch"
    ? "Enter this term's secret above to export the school master."
    : secretStatus === "checking" && term.secretVerifier
      ? "Checking this term's secret…"
      : null;

  const ref = { runId: run.id, versionId: version.id };
  const state = {
    dataset,
    assignments: version.assignments,
    unplaced: version.unplaced,
    settings: run.settings,
    programs: run.programs, // the checks cover the run's programs only
  };
  const latestId = latestOf(term, run).headVersionId;
  // round 10 (V2): an older version opened from History is read only, and every file here is built from it
  const viewingOlder = version.id !== latestId;
  const meta = {
    term: term.name,
    number: run.number,
    version: version.number, // round 10 (F5): every file says "Run #3 v5"
    // an older version of a final run is not the final schedule: keep its DRAFT stamp
    status: run.status === "final" && version.id !== latestId ? ("draft" as const) : run.status,
    practice: run.practice,
    dataMode: term.dataMode,
  };
  // the box as shown and as built (preview and download alike): the pick made under this status, else its default
  const highlight = highlightPick?.status === meta.status ? highlightPick.on : highlightByDefault(meta.status);
  const open = term.status === "open";
  // Program files and the message come from the FINAL run when one exists, else from the run on screen (B1.5); an older
  // version opened read only builds its own (round 10, V2) with no message panel
  const files = useMemo(() => (viewingOlder ? null : otherFinal) ?? { run, version, dataset }, [viewingOlder, otherFinal, run, version, dataset]);
  const filesMeta = {
    term: term.name,
    number: files.run.number,
    version: files.version.number, // round 10 (F5)
    // against the real head (the terms list's head run when it has seen more edits than the cached run), as meta is
    status: files.run.status === "final" && files.version.id !== latestOf(term, files.run).headVersionId ? ("draft" as const) : files.run.status,
    practice: files.run.practice,
    dataMode: term.dataMode,
  };
  const filesState = {
    dataset: files.dataset,
    assignments: files.version.assignments,
    unplaced: files.version.unplaced,
    settings: files.run.settings,
    programs: files.run.programs,
  };
  const filesRef = { runId: files.run.id, versionId: files.version.id };

  // ---- loads: the checks (the engine's pre-flight; Try again re-runs it), this term's audit events ----
  useEffect(() => {
    let live = true;
    api.engine("export", { ...state, run: meta }).then(
      (r) => live && setPreflight(r.preflight),
      (e) => live && setPreflightError(errorText(e)),
    );
    return () => {
      live = false;
    };
    // the component is keyed by term/version; preflightTry re-runs the checks after a failure
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preflightTry]);
  const retryPreflight = () => {
    setPreflightError(null);
    setPreflight(null);
    setPreflightTry((n) => n + 1);
  };
  // PR Q: the claims of the run on screen and of the run the program files come from (acknowledgements, exports, marks
  // as sent), held in the tab: a new version or a page change asks only for what was recorded since (run-events.ts).
  // Again when the files run turns out to be the FINAL run (useOtherFinalRun answers after the first render).
  const filesRunId = files.run.id;
  useEffect(() => {
    let live = true;
    // merged, not replaced: a claim recorded while the read was on its way stays (review of eb7414b)
    runEvents.load(term.id, [run.id, filesRunId]).then(
      (es) => live && setEvents((held) => keepNewer(held ?? [], es, [run.id, filesRunId])),
      (e) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [term.id, run.id, filesRunId]);
  useEffect(() => {
    let live = true;
    // To / CC on the Program files table; without it the table shows what the files carry (round 10 review: the
    // operator owns no workspace, so it names this term's)
    api.getProgramRecipients(operator ? term.workspaceId : undefined).then(
      (r) => live && setEmailInfo(r),
      () => undefined,
    );
    // the Master sheet filed at Upload (AppProvider keeps only the dataset body, not its inputs): only its id here; the
    // bytes are fetched when the button is pressed, since every fetch of a filed document is recorded as an export
    // (a run built after the course picks uses a derived dataset with no inputs: the record is on its base upload)
    api
      .getDataset(term.id, run.datasetId)
      .then((r) => (r.inputs.students?.sourceFileId || uploadRecordId(r) === r.id ? r : api.getDataset(term.id, uploadRecordId(r))))
      .then(
        (r) => live && setFiledMasterId(r.inputs.students?.sourceFileId ?? null),
        () => undefined,
      );
    return () => {
      live = false;
    };
    // the component is keyed by term/version, so this runs once per version
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /** After the message panel zipped or remembered addresses: the addresses and the audit events again, so Status is current. */
  const reloadStatus = () => {
    api.getProgramRecipients(operator ? term.workspaceId : undefined).then(setEmailInfo, () => undefined);
    // the message panel recorded its zip and marks itself: the two runs' claims read again (scoped, never the whole log)
    runEvents.load(term.id, [run.id, files.run.id], { fresh: true }).then((es) => setEvents((held) => keepNewer(held ?? [], es, [run.id, files.run.id])), () => undefined);
  };

  // ---- derived ----
  const rosters = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const [id, , key] of version.assignments) m.set(key, [...(m.get(key) ?? []), id]);
    for (const ids of m.values()) ids.sort();
    return m;
  }, [version.assignments]);
  const sections = useMemo(() => dataset.sections.filter((x) => rosters.has(sectionKey(x))), [dataset, rosters]);
  const selKey = picked ?? (sections[0] ? sectionKey(sections[0]) : null);
  const sel = sections.find((x) => sectionKey(x) === selKey) ?? null;
  const selIds = (selKey && rosters.get(selKey)) || [];

  // Programs with students in the run the files come from; programs with none get no file and no email (B1.1).
  const advisorEmails = term.advisorEmails;
  const termRecipients = term.programRecipients; // round 9 (C4): this term's own To/CC, saved from the email panel
  const { programs, emptyPrograms } = useMemo(() => {
    const count = new Set<string>();
    for (const [aid] of files.version.assignments) count.add(aid);
    const placed = new Map<string, number>();
    for (const st of files.dataset.students) if (count.has(st.andrewId)) placed.set(st.program, (placed.get(st.program) ?? 0) + 1);
    const withStudents = files.dataset.programs
      .filter((p) => placed.has(p.name))
      .map((p) => ({ ...p, termAdvisorEmails: advisorEmails?.[p.name] ?? "", termRecipients: termRecipients?.[p.name] ?? null, count: placed.get(p.name)! }));
    return {
      programs: withStudents,
      emptyPrograms: files.dataset.programs.map((p) => p.name).filter((name) => !placed.has(name)),
    };
  }, [files, advisorEmails, termRecipients]);

  // "I've seen this" belongs to the run and version on screen (the draft when a FINAL run also exists: it is what gets
  // marked final); "sent" belongs to the run the program files come from (the FINAL run then), as the message panel does
  const acks = latestEventBy(events ?? [], "acknowledge", "item", { runId: run.id, versionId: version.id });
  // a check whose every pattern was accepted on a problem table ("Override, that's OK", by run) is seen too
  const problems = useMemo(
    () =>
      groupProblems({
        dataset,
        assignments: version.assignments,
        unplaced: version.unplaced,
        acks: acksFromEvents(events ?? [], run.id),
        runNumber: run.number,
        locks: { masterLocked: run.masterLocked, origins: version.lockOrigins },
        placeTba: run.settings?.placeTba !== false, // the run's TBA answer
      }),
    [dataset, version.assignments, version.unplaced, events, run.id, run.number, run.masterLocked, version.lockOrigins, run.settings?.placeTba],
  );
  const PROBLEM_KIND: Partial<Record<string, ProblemKind>> = { conflicts: "conflict", unplaced: "unplaced", over_capacity: "over_max" };
  /** The patterns a check covers: "Section max" (over_capacity) is the sections past their max only. A room past its
   *  seats is its own check ("Room seats", over_room): a section's override never covers it. 2026-11-19 (build plan
   *  8.2): a room is accepted on its own row (`roomAccepted`), and stays counted. */
  const checkGroups = (checkId: string) => {
    const kind = PROBLEM_KIND[checkId];
    return kind ? ofKind(problems, kind).filter((g) => !g.room) : [];
  };
  // each room past its seats, with its fix (the moves on Review, or the Rooms page), linked from the check
  const roomsOver = roomGroups(problems);
  /** The newest "Override, that's OK" of the check's kind, when every pattern of it is accepted for this run. For
   *  "Room seats": every room accepted on its own row. */
  const problemAck = (checkId: string) => {
    if (checkId === "over_room") {
      if (!roomsOver.length || !roomsOver.every((g) => g.roomAccepted)) return null;
      return roomsOver.map((g) => g.roomAccepted!).sort((a, b) => b.at.localeCompare(a.at))[0];
    }
    const groups = checkGroups(checkId);
    if (!groups.length || !groups.every((g) => g.acknowledged)) return null;
    return groups.map((g) => g.acknowledged!).sort((a, b) => b.at.localeCompare(a.at))[0];
  };
  // a Test term fills in no recipient (the message panel's rule): every address there is typed per message
  const testTerm = term.dataMode === "test";
  const noAddress = testTerm ? (
    "Not filled on a Test term"
  ) : (
    <>
      No address yet · add under <Link href="/settings">Settings › Advisor addresses</Link>
    </>
  );
  // the helper and inputs the message panel starts its rows from, so the table names who the message goes to
  const starting = startingRecipients(programs, emailInfo?.programRecipients ?? null, { testTerm });
  const recipientsOf = (p: (typeof programs)[number]) => starting[p.name] ?? { to: "", cc: "" };

  // A stored schedule (kind baseline: a past year's Master sheet) is a record of what happened. Its time conflicts are
  // listed to be seen, not a blocker (the server marks it final with them), so the engine's "bad" becomes a warning.
  const stored = run.kind === "baseline";
  // 2026-11-20 (the build plan 3.6): students in two courses of one requirement; an amber line here, confirmed at Mark
  // final, never a block. Rules hooks run before any return, so this is worked out whatever the run's kind.
  const inTwo = useMemo(() => secondAlternativePairs(dataset, version.assignments), [dataset, version.assignments]);
  /** "3 of 59 accepted on the problem table" when some, not all, of a check's patterns were overridden there. */
  const partlyAccepted = (checkId: string): string | null => {
    const groups = checkId === "over_room" ? roomsOver : checkGroups(checkId);
    if (!groups.length) return null;
    const accepted = groups.filter((g) => (g.room ? g.roomAccepted : g.acknowledged)).length;
    return accepted && accepted < groups.length ? ` ${accepted} of ${groups.length} accepted on the problem table.` : null;
  };
  // PR 4a.1 review (MAJOR 1): the seats are read before a room is called within them (seats-now.ts): until then the
  // "Room seats" check says "checking" or "unknown", Mark final waits, and so does every file made here
  const filesWait = seatsWait("files", seats.status, seats.error);
  const checks = (preflight?.checks ?? []).map((c): ShownCheck => {
    if (c.id === "over_room" && seats.status !== "ready") return roomSeatsCheck(c, seats.status, seats.error, stored);
    // 2026-11-19 (build plan 8.2): "Room seats" is a warning on every run, also when the engine host still answers the
    // old "bad": Mark final asks about each room (the server checks them by key). A stored schedule lists its
    // conflicts the same way (not a blocker).
    const shown = c.status === "bad" && (c.id === "over_room" || (stored && c.id === "conflicts")) ? { ...c, status: "warn" as const } : c;
    // Mark final asks only on a built run that is not final yet: a stored schedule is recorded as it was, and a FINAL
    // run was asked already, so neither is told it will be asked
    const check = c.id === "over_room" && (stored || run.status === "final") ? { ...shown, detail: shown.detail.replace(ROOMS_ASKED, stored ? " Recorded as it was." : "") } : shown;
    const note = check.status === "warn" ? partlyAccepted(check.id) : null;
    return note ? { ...check, detail: `${check.detail}${note}` } : check;
  });
  const warns = checks.filter((c) => c.status === "warn");
  /** Who saw the check: "I've seen this" on this version, or every pattern of it accepted on a problem table. */
  const seenBy = (c: { id: string }) => {
    const ack = acks.get(c.id);
    if (ack) return { actor: ack.actor, ts: ack.ts };
    const accepted = problemAck(c.id);
    return accepted ? { actor: accepted.by, ts: accepted.at } : undefined;
  };
  // a built run clears "Room seats" like any warning ("I've seen this", or every room accepted on the problem table);
  // a stored schedule records its rooms as they were, so nobody has to clear it there
  const unacked = warns.filter((c) => !(stored && c.id === "over_room") && !seenBy(c));
  const bad = checks.filter((c) => c.status === "bad");
  const lastAck = warns.filter((c) => !(stored && c.id === "over_room")).map(seenBy).sort((a, b) => (b?.ts ?? "").localeCompare(a?.ts ?? ""))[0];

  // ---- actions ----
  async function act(name: string, fn: () => Promise<string | void>) {
    setBusy(name);
    setError(null);
    setNote(null);
    try {
      const msg = await fn();
      if (msg) setNote(msg);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }
  const record = async (body: PostAuditBody) => {
    const { event } = await api.postAudit(term.id, body); // a repeat returns the first event
    runEvents.remember(term.id, event);
    setEvents((ev) => [event, ...(ev ?? []).filter((e) => e.id !== event.id)]);
  };
  /** `section` (round 9): section_roster.xlsx names the section it is for. */
  const download = async (file: ExportFile, fromFiles = false, section?: string) => {
    if (filesWait) throw new Error(filesWait);
    const src = fromFiles ? { state: filesState, meta: filesMeta, ref: filesRef } : { state, meta, ref };
    const r = await api.engine("export", { ...src.state, file, run: src.meta, ...(section ? { section } : {}) });
    if (!r.file) throw new Error("The engine returned no file.");
    saveBase64(r.file.name, r.file.contentType, r.file.data);
    if (!fromFiles) setPreflight(r.preflight);
    await record({ ...src.ref, action: "export", file });
    // the zip of every roster is not filed (like the zip of program files); one section's roster is, under All programs
    if (file !== "section_rosters.zip")
      void import("@/lib/auto-archive").then(({ archiveExportedFile }) =>
        archiveExportedFile({
          term,
          final: src.meta.status === "final",
          runId: src.ref.runId,
          runNumber: src.meta.number,
          versionId: src.ref.versionId,
          versionNumber: src.meta.version,
          file,
          name: r.file!.name,
          contentType: r.file!.contentType,
          data: r.file!.data,
          ...(section ? { section } : {}),
        }).catch(() => undefined),
      );
    return r.file.name;
  };
  const get = (file: ExportFile, fromFiles = false) => act(file, async () => `Downloaded ${await download(file, fromFiles)}.`);
  /** Round 9: the picked section's roster for its professor (Andrew ID, name, CMU email, program, meetings, room,
   *  mini and units), and every section's in one zip. */
  const getRoster = (key: string) => act("section_roster.xlsx", async () => `Downloaded ${await download("section_roster.xlsx", false, key)}.`);
  const getAllRosters = () =>
    act("section_rosters.zip", async () => `Downloaded ${await download("section_rosters.zip")}: one roster per section.`);

  const downloadAll = () =>
    act("all", async () => {
      if (filesWait) throw new Error(filesWait);
      try {
        const zipped: { name: string; data: Uint8Array }[] = [];
        const limit = 3;
        let i = 0;
        const workers = Array.from({ length: Math.min(limit, programs.length) }, async () => {
          while (i < programs.length) {
            const p = programs[i++];
            const file = `advisor_${p.name}.xlsx` as ExportFile;
            const r = await api.engine("export", { ...filesState, file, run: filesMeta });
            if (!r.file) throw new Error(`No workbook for ${p.name}.`);
            await record({ ...filesRef, action: "export", file });
            zipped.push({ name: r.file.name, data: fromBase64(r.file.data) });
            void import("@/lib/auto-archive").then(({ archiveExportedFile }) =>
              archiveExportedFile({
                term,
                final: filesMeta.status === "final",
                runId: files.run.id,
                runNumber: files.run.number,
                versionId: files.version.id,
                versionNumber: files.version.number,
                file,
                program: p.name,
                name: r.file!.name,
                contentType: r.file!.contentType,
                data: r.file!.data,
              }).catch(() => undefined),
            );
          }
        });
        await Promise.all(workers);
        const zipName = programFilesZipName(term, filesMeta.status === "final", files.run.number);
        // round 6 §3.1: the browser builds the zip, so its claim is recorded first (no record, no zip)
        await api.claimThenBuild(() => record({ ...filesRef, action: "export", file: "advisors.zip" }), () => saveZip(zipName, zipped));
        return `Downloaded ${zipped.length} program files in one zip.`;
      } catch (e) {
        if (e instanceof api.ApiError && e.status >= 500) {
          throw new Error(
            "The export service was still starting or timed out. Wait a moment and click Download all program files again — a retry usually works after a cold start.",
          );
        }
        throw e;
      }
    });

  const previewMaster = async (file: File) => {
    const saved = await api.getDataset(term.id, run.datasetId);
    const original = saved.sourceUploadId ? await api.getDataset(term.id, saved.sourceUploadId) : null;
    const currentIds = new Set(dataset.students.map(({ andrewId }) => andrewId));
    const withdrawnStudentIds = original?.dataset.students
      .map(({ andrewId }) => andrewId).filter((id) => !currentIds.has(id));
    return schoolMasterExport(new Uint8Array(await file.arrayBuffer()), version.assignments, undefined, {
      unplaced: version.unplaced,
      runPrograms: run.programs,
      studentPrograms: Object.fromEntries(dataset.students.map((st) => [st.andrewId, st.program])),
      withdrawnStudentIds,
      placementGroups: dataset.placementGroups,
      // the dataset's exemptions (Erin's Upload answers written in): an exempt cell she answered "takes" is written over
      exemptCourses: Object.fromEntries(dataset.students.map((st) => [st.andrewId, [...exemptCourses(dataset, st.andrewId)]])),
      // the workbook's document description says TEST DATA and DRAFT (the parts that apply); a real FINAL master has none
      mark: { dataMode: term.dataMode, status: meta.status, runNumber: run.number, versionNumber: version.number },
      // new, changed and cleared cells get a light-yellow fill when the box is ticked (by default not for a FINAL master)
      highlight,
    });
  };

  /** A workbook chosen (or taken from Files): checked at once with the same path the download uses. */
  const chooseMaster = async (file: File | null) => {
    const seq = ++masterSeq.current;
    setMasterTemplate(file);
    setMasterReason(file ? null : "Choose the original master workbook first.");
    setMasterGap(null);
    if (!file) return;
    try {
      const out = await previewMaster(file);
      if (seq !== masterSeq.current) return;
      setMasterReason(null);
      setMasterGap(out.gap);
    } catch (err) {
      if (seq !== masterSeq.current) return;
      setMasterReason(errorText(err));
      setMasterGap(null);
    }
  };
  /** "Use the Master sheet filed at Upload": its bytes, fetched on the click, become the chosen workbook. */
  const takeFiledMaster = () =>
    act("filed-master", async () => {
      if (!filedMasterId) return;
      const got = await api.fetchAuthenticatedBytes(api.fileDownloadUrl(filedMasterId), "master_sheet.xlsx");
      await chooseMaster(new File([got.bytes], got.name, { type: got.contentType || XLSX_TYPE }));
      return `Using ${got.name}, the Master sheet filed at Upload.`;
    });
  // why "Download in school Excel format" is off, under the button (null: it is on)
  const masterWhy = !masterTemplate
    ? filedMasterId
      ? "Choose the original master workbook above, or press Use the Master sheet filed at Upload."
      : "Choose the original master workbook above first."
    : masterReason
      ? "This workbook can't be used yet: see the message under it."
      : secretReason
      ? secretReason
      : busy
        ? "Wait for the download that is running to finish."
        : null;

  const copyIds = () =>
    act("copy", async () => {
      if (!selKey) return;
      // round 6 §3.1: the copy is recorded first; when the record can't be written, nothing is copied
      await api.copyAfterClaim(() => record({ ...ref, action: "copy_ids", sectionKey: selKey }), () => selIds.join("\n"));
      return `Copied ${selIds.length} IDs for ${selKey}.`;
    });

  const finalize = () =>
    act("final", async () => {
      // The same check the server runs (src/lib/final-check.ts), so the dialog's counts are the server's counts.
      const check = finalCheck(dataset, run.programs, version.assignments, version.unplaced, version.confirmedRequirementDrops);
      // A stored schedule (kind baseline) is marked final as it was: the server skips the open-choice, conflict and
      // missing-course refusals for it, so this page does too; a built run still has to pass them.
      if (!stored) {
        // 2026-11-20 (the owner): an either-or cell with no office pick takes the first course by default, so an
        // undecided choice no longer blocks Mark final (no "which default" question). Every question about the
        // exemptions sheet must still be answered (the server's sentence).
        const choices = await api.getChoices(term.id);
        const asked = pendingSheet(choices.sheet?.questions ?? [], choices.sheet?.answers ?? []).length;
        if (asked) {
          throw new Error(`${asked} question${asked === 1 ? "" : "s"} about the exemptions sheet still need${asked === 1 ? "s" : ""} an answer on the Upload page; mark final after a build with every question answered.`);
        }
        const refusal = finalRefusal(check);
        if (refusal) throw new Error(refusal);
      }
      // the one over-the-max figure every page shares (Builder's decision 4, 2026-11-05: a section past its own max, or a
      // room past its seats, each counted once)
      const overMax = overMaxCount(dataset.sections, version.assignments, dataset.recordsMax);
      // 2026-11-19 (build plan 8.2): each room past its seats is named with how far over, and its label with the
      // numbers shown is sent as the confirm (roomAcceptKey). The dataset on screen has the seats saved now (Mark final waits for them). A stored schedule is
      // marked final as it was: nothing is asked and nothing is sent.
      const rooms = stored ? [] : overMaxEvents(dataset.sections, version.assignments, dataset.recordsMax).filter((e): e is RoomOverEvent => e.kind === "room");
      const roomLines = rooms.length
        ? `\n\nRooms past their seats:\n${rooms.map(roomOverSentence).join("\n")}\nMarking final accepts these rooms as they are. The files still say OVER ROOM.`
        : "";
      // 2026-11-20 (the build plan 3.6): students already in two courses of one requirement are listed and confirmed
      // with the rest; never a block. A stored schedule is marked final as it was: nothing is asked or sent.
      const two = stored ? [] : check.secondAlternative;
      const twoLines = two.length ? `\n\n${secondAlternativeFinalQuestion(two)}` : "";
      // round 9 (production label rule): the run and version numbers are in the panel's Details, not in the question
      const replaces = otherFinal ? `\n\nThe run that is FINAL today becomes a draft, and this one becomes the only FINAL run of ${term.name}.` : "";
      const courses = stored
        ? `${check.missing} required course(s) have no row in the sheet; recorded as it was.`
        : "every required course is placed or listed.";
      // round 10 (integration): a term publishes (real or anonymized, not past) to the advisors who see every final term;
      // the app sends no email about it (owner decision, 2026-10-29): the advisors see it when they sign in
      const publishes = publishesToAdvisors(term);
      const ok = await confirm({
        title: "Mark this run as FINAL?",
        body: `${check.unplaced} unplaced request(s) · ${overMaxCountWords(overMax)} · ${check.conflicts} time conflict(s) · ${courses}${roomLines}${twoLines}${replaces}\n\nIts files are re-filed as FINAL and the message to paste says FINAL.${publishes ? ` Advisors who see every final term can now see ${term.name} when they sign in.` : ""}`,
        confirmLabel: "Mark final",
        cancelLabel: "Not yet",
      });
      if (!ok) return;
      const send = (keys: string[], pairs: string[]) =>
        api.patchRun(term.id, run.id, { status: "final", baseVersionId: version.id, ...(keys.length ? { confirmOverRoom: keys } : {}), ...(pairs.length ? { confirmSecondAlternative: pairs } : {}) });
      let keys = stored ? [] : rooms.map(roomAcceptKey);
      let pairs = two.map((p) => p.key);
      // at most one more question of each kind; a second refusal of the same kind is an error
      const asked = new Set<string>();
      for (;;) {
        try {
          await send(keys, pairs);
          break;
        } catch (e) {
          if (!(e instanceof api.ApiError && e.pushed?.length && (e.code === "over_room" || e.code === "second_alternative")) || asked.has(e.code!)) throw e;
          asked.add(e.code!);
          // over_room: the server read the seats at its commit and its rooms or their numbers differ from the page's (a
          // room lowered since): `pushed` names every room with the server's numbers. Ask once more, naming every one
          // of them (the server's message lists five), and send exactly those.
          // second_alternative (2026-11-20): the server's list of students in two courses of one requirement differs
          // from the page's. Ask once, naming every one it sent, and send exactly those keys.
          const again =
            e.code === "over_room"
              ? await confirm({
                  title: "Go past the room's seats?",
                  body: `The rooms changed while you were looking. Rooms past their seats now:\n${e.pushed.map(roomAcceptLine).join("\n")}\nMark final anyway? The files still say OVER ROOM.`,
                  confirmLabel: "Mark final",
                  cancelLabel: "Not yet",
                })
              : await confirm({
                  title: "Students in two courses of one requirement",
                  body: `The schedule changed while you were looking. Students in two courses of one requirement now:\n${e.pushed.map(pairLine).join("\n")}\nA student should take one of them. You can fix this in Review, or mark final anyway.`,
                  confirmLabel: "Mark final anyway",
                  cancelLabel: "Cancel",
                });
          if (!again) return;
          if (e.code === "over_room") keys = e.pushed;
          else pairs = e.pushed;
        }
      }
      // file this run's outputs again as FINAL (Files labels them FINAL; the draft copies stay as older versions). PR
      // 4a.1 review (MAJOR 2): `dataset` is the one on screen, already read with the seats saved now; the filing works
      // the seats out again from the run's stored dataset (rooms.ts runSeats), so the copy's identity is the one "File
      // this run's outputs now" gives the same output
      void import("@/lib/auto-archive").then(({ archiveRunInBackground }) =>
        archiveRunInBackground({
          term,
          dataset,
          runId: run.id,
          versionId: version.id,
          assignments: version.assignments,
          unplaced: version.unplaced,
          settings: run.settings,
          programs: run.programs,
          datasetId: run.datasetId,
          runMeta: { ...meta, status: "final" },
        }),
      );
      await refreshTerms();
      refresh();
    });

  // ---- the checklist + finalize gate ----
  const items: ChecklistItem[] = preflight
    ? [
        ...(stored
          ? [
              {
                id: "stored",
                status: "ok" as const,
                title: "Stored schedule",
                detail: "Recorded as it was: conflicts and missing courses are listed, not blockers.",
              },
            ]
          : []),
        ...checks.map((c): ChecklistItem => {
          const ack = acks.get(c.id);
          const accepted = problemAck(c.id);
          return {
            id: c.id,
            status: c.status,
            title: c.title,
            detail: c.detail,
            action:
              c.id === "over_room" ? (
                c.status === "ok" || seats.status !== "ready" ? undefined : (
                  <span className="cluster">
                    {roomsOver.map((g) => (
                      <Link key={g.id} className="small" href={g.fixHref}>
                        Fix {g.title}
                      </Link>
                    ))}
                    {stored ? null : ack ? (
                      <span className="tiny muted" title={ack.actor}>
                        Seen · {who(ack.actor)}
                      </span>
                    ) : accepted ? (
                      <span className="tiny muted" title={accepted.by}>
                        Seen · {who(accepted.by)}
                      </span>
                    ) : (
                      <IfCanEdit>
                        <Button
                          size="sm"
                          disabled={!!busy}
                          aria-label={`I've seen this: ${c.title}`}
                          onClick={() => act(`ack-${c.id}`, () => record({ ...ref, action: "acknowledge", item: c.id }))}
                        >
                          I&apos;ve seen this
                        </Button>
                      </IfCanEdit>
                    )}
                  </span>
                )
              ) : c.status !== "warn" ? undefined : ack ? (
                <span className="tiny muted" title={ack.actor}>
                  Seen · {who(ack.actor)}
                </span>
              ) : accepted ? (
                <span className="tiny muted" title={accepted.by}>
                  Seen · {who(accepted.by)}
                </span>
              ) : (
                <IfCanEdit>
                  <Button
                    size="sm"
                    disabled={!!busy}
                    aria-label={`I've seen this: ${c.title}`}
                    onClick={() => act(`ack-${c.id}`, () => record({ ...ref, action: "acknowledge", item: c.id }))}
                  >
                    I&apos;ve seen this
                  </Button>
                </IfCanEdit>
              ),
          };
        }),
        ...(!stored && inTwo.length
          ? [
              {
                id: "second_alternative",
                status: "warn" as const,
                title: `${inTwo.length} student${inTwo.length === 1 ? " is" : "s are"} in two courses of one requirement`,
                detail: `${inTwo
                  .slice(0, 5)
                  .map((p) => `${p.andrewId} (${p.keys.join(" and ")})`)
                  .join(", ")}${inTwo.length > 5 ? `, and ${inTwo.length - 5} more` : ""}. Mark final will ask you to confirm.`,
              },
            ]
          : []),
        warns.length === 0
          ? { id: "reviewed", status: "ok", title: "Nothing to review", detail: "No warnings on this version." }
          : unacked.length === 0 && lastAck
            ? {
                id: "reviewed",
                status: "ok",
                title: `Reviewed by ${who(lastAck.actor)}`,
                detail: when(lastAck.ts),
              }
            : {
                id: "reviewed",
                status: "pending",
                title: "Not reviewed yet",
                detail: `Confirm you've seen the ${unacked.length} warning${unacked.length === 1 ? "" : "s"} to sign off this version.`,
              },
      ]
    : [];

  const isFinal = run.status === "final";
  const finalWait = seatsWait("final", seats.status, seats.error, stored);
  const finalBlock = isFinal
    ? null
    : !open
      ? `This term is ${term.status}; nothing in it can change.`
      : !hasRole(role, "admin")
        ? MARK_FINAL_BY_ADMIN // round 10 (A5): marking final shows the term to advisors, so it is an admin's
        : !managesWorkspace(role, workspaces, term.workspaceId)
        ? MARK_FINAL_NOT_MANAGED // round 10 (integration): an admin of this term's workspace's (or its owner's)
        : run.practice && !stored
        ? "No exemptions file was uploaded, so this run can't be marked final."
        : run.status === "test"
          ? "Test runs can't be marked final."
          : version.id !== latestId
            ? "You're looking at an older version of this run; open the latest one to mark it final."
            : !preflight
              ? preflightError
                ? `The checks could not run: ${preflightError} Use Try again above.`
                : "Checking this run…"
              : finalWait
                ? finalWait
              : bad.length
                ? "Fix the problems above before marking this run final."
                : unacked.length
                  ? `Confirm you've seen the ${unacked.length} warning${unacked.length === 1 ? "" : "s"} first.`
                  : null;

  return (
    <>
      <StaleVersionNotice term={term} run={run} version={version} />
      <div aria-live="polite" className="stack-sm">
        {error && <Notice tone="bad">{error}</Notice>}
        {note && <Notice tone="ok">{note}</Notice>}
      </div>

      {otherFinal && !viewingOlder && (
        <Notice tone="info" title="Program files and the message come from the FINAL run">
          You are looking at a newer draft. The FINAL run keeps priority until this draft is marked final in its place;
          the rosters and the checks below are for the draft.
        </Notice>
      )}
      {/* ---------------- per-program files: Erin opens these first ---------------- */}
      <Panel
        flush
        title={
          <>
            Program files{" "}
            <Chip tone="outline">One per program · open these first</Chip>
            {filesMeta.status === "final" && <Chip tone="red">FINAL</Chip>}
          </>
        }
        actions={
          <IfCanDownload>
            <Button size="sm" icon={Download} disabled={!!busy || !programs.length} onClick={downloadAll}>
              {busy === "all" ? "Preparing zip…" : "Download all program files (zip)"}
            </Button>
          </IfCanDownload>
        }
      >
        <RuledTable
          caption="Program files"
          rows={programs}
          rowKey={(p) => p.name}
          empty="No program has students in this run."
          columns={[
            {
              key: "name",
              header: "Program",
              render: (p) => (
                <span className="nowrap">
                  <strong>{p.name}</strong> <span className="mono faint">{p.count}</span>
                </span>
              ),
            },
            { key: "to", header: "To (advisors)", className: s.emails, render: (p) => emails(recipientsOf(p).to, noAddress) },
            { key: "cc", header: "CC (directors)", className: s.emails, render: (p) => emails(recipientsOf(p).cc, noAddress) },
            {
              key: "status",
              header: "Status",
              render: (p) => {
                // marked as sent > downloaded, not sent > not sent yet; for the files' run and version
                const st = programFileStatus(p.name, files.run.id, events ?? [], files.version.id);
                const done = st.state === "marked_sent";
                const warn = st.state === "downloaded";
                return (
                  <span className={s.sent}>
                    <Chip tone={done ? "ok" : warn ? "warn" : "outline"}>{st.label}</Chip>
                    {st.detail && (
                      // round 9: which other version went out is in the tooltip, not on the line
                      <span className="tiny muted" title={st.actor ?? undefined}>
                        {st.detail}
                      </span>
                    )}
                    {!done && (
                      <IfCanEdit>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={!!busy}
                          aria-label={`Mark as sent: ${p.name} workbook`}
                          onClick={() =>
                            act(`sent-${p.name}`, async () => {
                              // recorded against the run the files come from (the FINAL run when a draft is open)
                              await record({ ...filesRef, action: "mark_sent", program: p.name });
                              return `Marked the ${p.name} workbook as sent.`;
                            })
                          }
                        >
                          Mark as sent
                        </Button>
                      </IfCanEdit>
                    )}
                  </span>
                );
              },
            },
            {
              key: "file",
              header: "File",
              render: (p) => (
                <IfCanDownload>
                <Button
                  size="sm"
                  icon={Download}
                  disabled={busy === `advisor_${p.name}.xlsx`}
                  aria-label={`${p.name} advisor workbook`}
                  onClick={() => get(`advisor_${p.name}.xlsx`, true)}
                >
                  {busy === `advisor_${p.name}.xlsx` ? "Downloading…" : "Workbook (Excel)"}
                </Button>
                </IfCanDownload>
              ),
            },
          ]}
        />
        <p className={cx("small muted", s.foot)}>
          Each program&apos;s workbook (advisor_PROGRAM.xlsx) has a sheet per student plus “Needs attention”, “Over max” and
          “Units &amp; flags”. Every build files them under Files › Year › Program for you. Download them and the message to
          paste below, send them from your own email, then mark them as sent; the status is kept per run.
          {emptyPrograms.length > 0 && ` No file for ${emptyPrograms.join(", ")}: 0 students in this run.`}
        </p>
      </Panel>
      {/* the message panel downloads the files: edit and download both (round 5); round 10 (V2): never from an older
          version opened read only */}
      {!viewingOlder && (
        <IfCanEdit>
          <IfCanDownload>
            <ProgramMessage
              key={`${files.run.id}/${files.version.id}`}
              term={term}
              source={{ run: files.run, version: files.version, dataset: files.dataset, meta: filesMeta }}
              hold={filesWait}
              programs={programs}
              emptyPrograms={emptyPrograms}
              sender={user.email ?? ""}
              onChanged={reloadStatus}
            />
          </IfCanDownload>
        </IfCanEdit>
      )}
      <IfCanDownload>
      <Panel title="School master workbook" eyebrow="Original Excel layout">
        <p>Choose the original master workbook to update its Students schedule cells. Names, other sheets, columns and formatting stay in the downloaded copy. The workbook you choose is not uploaded. Files keeps a copy of the Students tab with only Andrew IDs, programs and course cells.</p>
        <p className="small muted">Use a complete run with matching student IDs and course columns. Existing template formulas are preserved; review the workbook before sharing.</p>
        <Field label="Original master workbook" error={masterReason}>
          <input type="file" accept=".xlsx,.xlsm" onChange={(e) => void chooseMaster(e.target.files?.[0] ?? null)} />
        </Field>
        {filedMasterId && (
          <div className="cluster">
            <Button size="sm" disabled={!!busy} onClick={takeFiledMaster}>
              {busy === "filed-master" ? "Getting the filed Master sheet…" : "Use the Master sheet filed at Upload"}
            </Button>
            <span className="small muted">The Master sheet this run&apos;s files were read from, as filed under Files.</span>
          </div>
        )}
        {masterTemplate && (
          <p className="small muted">
            Workbook: <span className="mono">{masterTemplate.name}</span>
          </p>
        )}
        <label className="small" style={{ display: "flex", gap: 8, alignItems: "baseline" }}>
          <input type="checkbox" checked={highlight} onChange={(e) => setHighlightPick({ status: meta.status, on: e.target.checked })} />
          <span>
            Highlight what this run changed
            <span className="tiny muted" style={{ display: "block" }}>
              Cells this run fills, changes or clears get a light-yellow fill, so they are easy to check. On by default
              for a draft or test run; off by default for the FINAL master, so the copy you send is plain. Tick or
              untick it for this download.
            </span>
          </span>
        </label>
        {pseudonymised && (
          <TermSecretField
            value={secret}
            onChange={(v) => {
              setSecret(v);
              rememberTermSecret(term.id, v);
            }}
            error={secretStatus === "mismatch" ? "That secret doesn't match this term." : undefined}
            hint="This term's IDs were pseudonymised with a secret your team holds. It stays in this tab and is forgotten when you sign out or close the tab; it never goes to the server."
          />
        )}
        {pseudonymised && legacy && adoptedLegacySecret(term.id) && (
          <Notice tone="warn" title="Secret from an older version">
            This browser kept this term&apos;s secret from an older version, for your account only; it matches this
            term and is used in this tab. Use Copy above to keep it somewhere safe, then confirm, and it is removed
            from this device.{" "}
            <Button
              type="button"
              size="sm"
              onClick={() => void acknowledgeLegacySecret({ id: term.id, secretVerifier: term.secretVerifier }).then((ok) => ok && setLegacy("removed"))}
            >
              I&apos;ve saved it: remove it from this device
            </Button>
          </Notice>
        )}
        <LegacyCopiesNotice terms={terms} />
        {masterGap && !masterReason && (
          <Notice
            tone={masterGap.partial || masterGap.clearedCells ? "warn" : "info"}
            title={masterGap.partial ? "Partial master" : "Prefilled cells changed"}
          >
            {masterGap.message}{" "}
            <Link href={masterGap.href}>{masterGap.hrefLabel}</Link>.
          </Notice>
        )}
        <Button icon={Download} disabled={!masterTemplate || !!busy || !!masterReason || !!secretReason} aria-describedby="master-why" onClick={() => void act("school-master", async () => {
          if (!masterTemplate || masterTemplate.size > MAX_UPLOAD) throw new Error("Choose a master workbook under 3 MB.");
          // round 6 §3.1: the claim is recorded before the workbook is built (no record, no file)
          const out = await api.claimThenBuild(() => record({ ...ref, action: "export", file: "school_master.xlsx" }), () => previewMaster(masterTemplate));
          const base = `${DATA_MODE_FILE_PREFIX[dataModeOf(term.dataMode)]}${meta.status === "final" ? "FINAL" : "DRAFT"}_school_master_${slug(term.name)}_v${version.number}`;
          // a macro-enabled master (an .xlsm, as Upload files it) downloads as .xlsm: Excel refuses it named .xlsx
          const type = masterDownloadType(out.macroEnabled);
          saveBase64(`${base}${type.extension}`, type.contentType, b64(out.bytes));
          void (async () => {
            try {
              // the filed copy is the Students tab alone (IDs, programs, course cells; names and every other column
              // blank, no other tab or document properties), with hashed IDs when this term pseudonymises them; the
              // download above is the original workbook with the run's cells
              const filed = await sanitizeSchoolMasterForArchive(out.bytes, pseudonymised ? await pseudonymizer(secret) : async (id) => id);
              const { archiveExportedFile } = await import("@/lib/auto-archive");
              await archiveExportedFile({
                term,
                final: meta.status === "final",
                runId: run.id,
                runNumber: run.number,
                versionId: version.id,
                versionNumber: version.number,
                file: "school_master.xlsx",
                // rebuilt as a plain workbook above, so the filed copy is an .xlsx even when the download is an .xlsm
                name: `${base}.xlsx`,
                contentType: XLSX_TYPE,
                data: b64(filed.bytes),
              });
            } catch {
              /* filing is best-effort; the download already succeeded */
            }
          })();
          // round 8.2: a master that is not the real FINAL opens on its red mark tab (or the note says why it has none)
          const opens = out.markTab ? ` It opens on its “${out.markTab}” tab.` : out.markSkipped ? ` ${out.markSkipped}` : "";
          setMasterGap(out.gap);
          // round 8.2: the note says so when the box is off too, so a plain copy (the FINAL default) reads as meant
          const lit = !highlight
            ? " No cells highlighted."
            : out.highlightSkipped
              ? ` ${out.highlightSkipped}`
              : ` ${out.highlighted} changed cell${out.highlighted === 1 ? "" : "s"} highlighted in light yellow.`;
          return out.gap
            ? `${out.placements} placements downloaded. ${out.gap.message}${lit}${opens}`
            : `${out.placements} placements downloaded in the school master layout.${lit}${opens}`;
        })}>{busy === "school-master" ? "Downloading…" : "Download in school Excel format"}</Button>
        <p id="master-why" className="small muted">
          {masterWhy ?? `Downloads ${masterTemplate?.name ?? "the workbook"} with this run's cells filled in.`}
        </p>
      </Panel>
      <Panel title="Conflict Sheets" eyebrow="Color tabs by program · overlaps share a fill">
        <p>
          Office-style conflict workbook: one sheet per program, course rows with day/time and review columns.
          Sections that overlap get the same fill color so time clashes are visible at a glance.
        </p>
        <Button size="sm" icon={Download} disabled={!!busy} onClick={() => get("conflict_sheets.xlsx")}>
          Conflict sheets (Excel)
        </Button>
      </Panel>
      <Panel title="Section capacity" eyebrow="Enrolled / max for every section">
        <p>
          Every section with enrolled and max seats, over-max and near-max first, over-max rows in red. The same list is
          on Review › Section capacity. Every build files a copy under Files › All programs.
        </p>
        <Button size="sm" icon={Download} disabled={!!busy} onClick={() => get("section_capacity.xlsx")}>
          Section capacity (Excel)
        </Button>
      </Panel>
      </IfCanDownload>
      <div className={s.columns}>
        <div className="stack">
          {/* ---------------- Student Services Suite rosters (round 9, QA U7: its name, not "S3") ---------------- */}
          <Panel
            title={
              <>
                Rosters for the Student Services Suite{" "}
                <Chip tone="outline">Andrew IDs per course-section</Chip>
              </>
            }
            actions={
              <IfCanDownload>
                <Button size="sm" icon={Download} disabled={!!busy} onClick={() => get("s3_rosters.xlsx")}>
                  Rosters for Student Services Suite (Excel)
                </Button>
                <Button
                  size="sm"
                  icon={Download}
                  disabled={!!busy || !sections.length}
                  aria-label="Download every section's roster for professors (zip)"
                  onClick={getAllRosters}
                >
                  {busy === "section_rosters.zip" ? "Preparing zip…" : "All sections (zip)"}
                </Button>
              </IfCanDownload>
            }
          >
            <div className={s.roster}>
              <div>
                <RuledTable
                  caption="Sections with students in this run"
                  tight
                  maxHeight={440}
                  rows={sections}
                  rowKey={sectionKey}
                  selectedKey={selKey}
                  onSelect={(x) => setPicked(sectionKey(x))}
                  empty="No student is placed in any section."
                  columns={[
                    { key: "course", header: "Course", mono: true, render: (x) => <strong>{x.course}</strong> },
                    { key: "section", header: "Sec", mono: true },
                    {
                      key: "ids",
                      header: "IDs",
                      num: true,
                      mono: true,
                      render: (x) => rosters.get(sectionKey(x))?.length,
                    },
                  ]}
                />
                <p className="tiny muted mono">
                  {sections.length} sections · {version.assignments.length} placements
                </p>
              </div>
              {sel && selKey ? (
                <div className="stack-sm">
                  <div className={s.rosterHead}>
                    <h3 className={cx("mono", s.secKey)}>{selKey}</h3>
                    <Chip tone={MINI_CHIP[sel.mini][0]}>{MINI_CHIP[sel.mini][1]}</Chip>
                    <span className="small muted mono">
                      {distinctTimes(sel.meetings).map((m) => `${m.days} ${fmtMinutes(m.start)}–${fmtMinutes(m.end)}`).join("; ") ||
                        "No meeting time"}
                    </span>
                    <span className="small">
                      <span className={s.numeral}>{selIds.length}</span> students
                    </span>
                    <IfCanDownload>
                      <Button
                        variant="primary"
                        size="sm"
                        icon={Copy}
                        className="push"
                        disabled={!!busy}
                        onClick={copyIds}
                      >
                        Copy {selIds.length} IDs
                      </Button>
                      <Button
                        size="sm"
                        icon={Download}
                        disabled={!!busy}
                        aria-label={`Download the roster of ${selKey} (Excel)`}
                        onClick={() => getRoster(selKey)}
                      >
                        {busy === "section_roster.xlsx" ? "Downloading…" : "Download roster (Excel)"}
                      </Button>
                    </IfCanDownload>
                  </div>
                  <pre
                    className="roster-pre"
                    role="region"
                    tabIndex={0}
                    aria-label={`Andrew IDs in ${selKey}, one per line`}
                  >
                    {selIds.join("\n")}
                  </pre>
                  <p className="small muted">One ID per line, sorted, ready to paste into the Student Services Suite&apos;s bulk-enroll box.</p>
                  <p className="small muted">
                    Download roster gives the professor this section&apos;s list: Andrew ID, name, CMU email, program,
                    meetings, room, mini and units. All sections (zip) has one such file per section.
                  </p>
                </div>
              ) : (
                <p className="muted">Pick a section to see its roster.</p>
              )}
            </div>
          </Panel>
        </div>

        <div className="stack">
          {/* ---------------- the checks, then final ---------------- */}
          <Panel
            title="Before you mark this run final"
            actions={
              <>
                {unacked.length > 0 && <Chip tone="warn">{unacked.length} to confirm</Chip>}
                {/* round 9 (production label rule): the page's one "Draft", next to Mark final; numbers under Details */}
                <Stamp tone={run.status === "test" ? "ink" : "red"}>
                  {isFinal ? "FINAL" : run.status === "test" ? "TEST" : "DRAFT"}
                </Stamp>
                {/* round 9, QA U12: plain words on the page; the files' Cover sheet still carries the PRACTICE stamp */}
                {run.practice && (
                  <span title="No exemptions file: its files are stamped PRACTICE until a build with exemptions">
                    <Chip tone="warn">No exemptions</Chip>
                  </span>
                )}
              </>
            }
          >
            {preflight ? (
              <Checklist items={items} />
            ) : preflightError ? (
              <Notice
                tone="bad"
                title="The checks could not run"
                actions={
                  <Button size="sm" variant="secondary" onClick={retryPreflight}>
                    Try again
                  </Button>
                }
              >
                {preflightError}
              </Notice>
            ) : (
              <p className="muted" role="status">
                Checking this version…
              </p>
            )}
            <div className={s.final}>
              {isFinal ? (
                <FinalRunActions
                  run={run}
                  onChanged={() => {
                    refresh();
                  }}
                />
              ) : (
                <IfCanEdit>
                  <Button
                    variant="dark"
                    className={s.wide}
                    disabled={!!busy || !!finalBlock}
                    aria-describedby="final-why"
                    onClick={finalize}
                  >
                    {busy === "final" ? "Marking final…" : "Mark this run as final"}
                  </Button>
                  <p id="final-why" className="small muted">
                    {finalBlock ?? "Draft exports carry a DRAFT header until marked final."}
                  </p>
                </IfCanEdit>
              )}
              <RunDetails>
                Run #{run.number} · v{version.number}
                {otherFinal ? ` · program files and message from FINAL Run #${otherFinal.run.number} v${otherFinal.version.number}` : ""}
                {` · ${version.assignments.length} placements`}
              </RunDetails>
            </div>
          </Panel>

          {/* ---------------- the whole schedule as one workbook ---------------- */}
          <IfCanDownload>
            <Panel title="Whole schedule (Excel)">
              <p className="small muted">
                One row per student and course, with the section and whether it is locked. For your own records or a
                look in Excel; the per-program files above are what advisors get.
              </p>
              <span className="cluster">
                <Button
                  size="sm"
                  icon={Download}
                  disabled={!!busy}
                  aria-label="Download the full schedule as Excel"
                  onClick={() => get("schedule.xlsx")}
                >
                  Full schedule (Excel)
                </Button>
                <Button
                  size="sm"
                  icon={Download}
                  disabled={!!busy}
                  aria-label="Download assignments as Excel"
                  onClick={() => get("assignments.xlsx")}
                >
                  Assignments (Excel)
                </Button>
              </span>
            </Panel>
          </IfCanDownload>
        </div>
      </div>
      {dialog}
    </>
  );
}
