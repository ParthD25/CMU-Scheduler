"use client";
// Rooms (round 9): every room this term's sections use, with the room sheet's seats, the capacity edited in the app,
// the sections in it and their limits as the next build works them out (the smaller of each section's typed max and
// the room's seats, src/lib/rooms.ts). Capacities are kept once per workspace, so every term uses them, at Upload's
// convert and at every build. Admins and above edit, each row saving itself (useAutosave); everyone else reads.
// Round 10 (K4): Sections lists every section of the term's files with its max as uploaded, the max set here (the
// term's own, kept across re-uploads, applied before the room's seats at every build), the room's seats and the limit;
// a max set for a section the files no longer have is listed so it can be cleared. Admins edit while the term is open.
// Round 11: the room list also carries the room sheet's rows (Dataset.rooms), so a room no section uses is listed and
// the list follows every re-upload; an admin adds a room the sheet lacks (a saved capacity: "Added here") and removes
// one nothing uses; a section is moved to another known room from a <select> (the term's own, applied first at every
// build); Sections opens on "Needs a look" (a saved value that differs, a room problem), with "All sections" by course.
import { useEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { useApp } from "@/components/AppProvider";
import { PageHeader } from "@/components/PageHeader";
import { RuledTable, type Column } from "@/components/RuledTable";
import { SaveStatus } from "@/components/SaveStatus";
import { Button, Field, Notice, Panel } from "@/components/ui";
import * as api from "@/lib/api";
import { errorText, who } from "@/lib/files";
import { hasRole } from "@/lib/roles";
import {
  flaggedSectionRows,
  normalizeRoom,
  READ_ONLY_ROOMS,
  READ_ONLY_SECTIONS,
  ROOM_SEATS_ERROR,
  roomDiffers,
  roomOptions,
  roomRows,
  roomsOnFileDataset,
  SECTION_MAX_ERROR,
  SECTION_MAX_LIMIT,
  sectionProblem,
  sectionRows,
  sectionsByCourse,
  seatsToSave,
  validSeats,
  validSectionMax,
  withSavedSectionMax,
  type RoomRow,
  type SectionRow,
} from "@/lib/rooms";
import { useAutosave } from "@/lib/useAutosave";
import type { Dataset, RoomCap, RoomSheet, ScheduleRow, SectionMax, SectionRoom } from "@/lib/types";
import { programCourses } from "@/lib/program-use";
import { ShowEveryClass, useShowEveryClass } from "@/components/ShowEveryClass";
import s from "./page.module.css";

export default function RoomsPage() {
  const { term, role, canEdit } = useApp();
  const termId = term?.id ?? null;
  const datasetId = term?.latestDatasetId ?? null;
  const editable = hasRole(role, "admin") && canEdit;
  // round 10 (K4): a section's max is the term's own and changes only while the term is open
  const sectionsEditable = editable && term?.status === "open";
  return (
    <>
      <PageHeader title="Rooms">
        Seats per room. A section&apos;s limit is the smaller of its Maximum Enrollment and its room&apos;s seats. A
        capacity typed here wins over the room sheet&apos;s, for every term of this workspace (a term of another
        workspace keeps its own): at the next Convert on Upload and at every build. Clear it to go back to the room
        sheet&apos;s number. A max typed under Sections is this term&apos;s own: it wins over the uploaded Maximum
        Enrollment at every build and stays when the files are uploaded again. Add a room here when the room sheet does
        not have it; remove one that nothing uses. A section is moved under Sections. The Room capacity workbook is
        uploaded once: its rooms stay on file for every later term of this workspace, so a new term needs no new file
        unless rooms changed.
      </PageHeader>
      {/* keyed by term and file: another term starts empty (loading, no editors) instead of showing the last term's
          rooms and capacities, editable and saving to the new term; an old error goes too, and a save that ends after
          the switch can't put the old term's capacities back on screen (round 9 review) */}
      <RoomCapacities key={`${termId ?? ""}/${datasetId ?? ""}`} termId={termId} datasetId={datasetId} editable={editable} sectionsEditable={sectionsEditable} />
    </>
  );
}

/** The tables for one term and its latest file (remounted when either changes). Three saved maps are kept apart
 *  (caps, maxes, rooms): a save's answer carries all three, but only the one saved is taken from it, and only for the
 *  row saved (withSavedSectionMax), so answers arriving out of order never overwrite another row's or map's value. */
function RoomCapacities({
  termId,
  datasetId,
  editable,
  sectionsEditable,
}: {
  termId: string | null;
  datasetId: string | null;
  editable: boolean;
  sectionsEditable: boolean;
}) {
  const [caps, setCaps] = useState<RoomCap[] | null>(null);
  // 2026-11-05 (the owner's upload lifecycle rule): the workspace's rooms on file (the Room capacity workbook as last
  // uploaded in any term); listed here before this term has files, and removable one by one without a new workbook
  const [sheet, setSheet] = useState<RoomSheet | null>(null);
  // 2026-11-19 (review of #153, LOW 5): the term's seats (GET /rooms termSheet), for a room its files name without any
  const [termSheet, setTermSheet] = useState<Pick<RoomSheet, "rooms"> | null>(null);
  const [maxes, setMaxes] = useState<Record<string, SectionMax>>({});
  const [rooms, setRooms] = useState<Record<string, SectionRoom>>({});
  const [dataset, setDataset] = useState<Dataset | null>(null);
  // 2026-11-20: the dataset's Master seed rows, so a class a Master row holds counts as one the programs use
  const [masterSeed, setMasterSeed] = useState<ScheduleRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!termId) return;
    let live = true;
    api.getRoomCaps(termId).then(
      (r) => {
        if (!live) return;
        setCaps(r.roomCaps);
        setSheet(r.roomSheet ?? null);
        setTermSheet(r.termSheet ?? null);
        setMaxes(r.sectionMax ?? {});
        setRooms(r.sectionRoom ?? {});
      },
      (e) => live && setError(errorText(e)),
    );
    if (datasetId)
      api.getDataset(termId, datasetId).then(
        (r) => {
          if (!live) return;
          setDataset(r.dataset);
          setMasterSeed(r.masterSeed ?? []);
        },
        (e) => live && setError(errorText(e)),
      );
    return () => {
      live = false;
    };
  }, [termId, datasetId]);

  // the term's own files when it has them (its builds read those); before its first upload, the rooms on file, so a
  // new term's Rooms page shows what its first convert will use
  const ds = useMemo<Dataset | null>(() => {
    if (datasetId) return dataset;
    if (!sheet) return null;
    return roomsOnFileDataset(sheet);
  }, [datasetId, dataset, sheet]);
  const rows = useMemo(() => (caps ? roomRows(ds, caps, maxes, rooms, termSheet) : []), [caps, ds, maxes, rooms, termSheet]);
  const sections = useMemo(() => (caps ? sectionRows(ds, caps, maxes, rooms, termSheet) : []), [caps, ds, maxes, rooms, termSheet]);
  // 2026-11-20 (the owner: Erin does not need notes about classes no program uses): the term's own files only; before
  // its first upload every class shows
  const use = useMemo(() => (datasetId && dataset ? programCourses(dataset, masterSeed) : null), [datasetId, dataset, masterSeed]);
  const loading = !!termId && (caps === null || (!!datasetId && dataset === null)) && !error;
  const onFileKeys = useMemo(() => new Set((sheet?.rooms ?? []).map((r) => normalizeRoom(r.room))), [sheet]);

  return (
    <>
      {error && <Notice tone="bad">{error}</Notice>}
      {!editable && <Notice tone="info">{READ_ONLY_ROOMS}</Notice>}
      {termId && !datasetId && (
        <Notice tone="info" title="No files for this term yet">
          {sheet
            ? "This term has no files yet; the rooms on file for the workspace are listed below, and its first convert on Upload uses them."
            : "The rooms this term uses show here once its files are uploaded. Rooms edited for the workspace are listed below."}
        </Notice>
      )}
      <Panel flush title="Room capacities">
        {loading ? (
          <p className="muted" role="status">
            Loading the rooms…
          </p>
        ) : (
          <>
            <p className="small muted" style={{ padding: "8px 16px 0" }}>
              {sheet
                ? `Rooms on file for this workspace: ${sheet.rooms.length} room${sheet.rooms.length === 1 ? "" : "s"} from ${sheet.filename || "the Room capacity workbook"}${sheet.termName ? `, uploaded with ${sheet.termName}` : ""}${sheet.uploadedBy ? ` by ${who(sheet.uploadedBy)}` : ""}. Every later term converts and builds with them; drop a Room capacity workbook on Upload only when rooms changed, or edit a room here.`
                : "No rooms on file for this workspace yet: the first upload of a Room capacity workbook keeps its rooms here for every later term."}
            </p>
            <RoomsTable termId={termId} rows={rows} editable={editable} onSaved={setCaps} onFile={onFileKeys} onRemoved={(r) => { setCaps(r.roomCaps); setSheet(r.roomSheet ?? null); }} />
            {termId && editable && <AddRoomForm termId={termId} rows={rows} onSaved={setCaps} />}
          </>
        )}
      </Panel>
      {!sectionsEditable && <Notice tone="info">{READ_ONLY_SECTIONS}</Notice>}
      <Panel flush title="Sections">
        {loading ? (
          <p className="muted" role="status">
            Loading the sections…
          </p>
        ) : (
          <SectionsPanel termId={termId} rows={sections} options={roomOptions(rows)} editable={sectionsEditable} setMaxes={setMaxes} setRooms={setRooms} use={use} />
        )}
      </Panel>
    </>
  );
}

/** The Room sheet cell of a room the files give no seats: the term's seats (GET /rooms termSheet) the next build
 *  seats its sections with, marked so it is not read as the files' number; a dash when the term has none either. */
const termSeatsCell = (r: RoomRow) =>
  r.termSeats === undefined ? (
    <span className="muted">—</span>
  ) : (
    <span title="This term's files give this room no seats. The number is from the rooms on file, and the next build uses it.">
      {r.termSeats}
      <span className="small muted"> · rooms on file</span>
    </span>
  );

/** Room capacities: the sheet's rooms, the rooms sections name and the ones added here, each with its capacity editor.
 *  Round 11: a room added here that nothing uses can be removed (its saved capacity goes with it). 2026-11-05 (the
 *  owner's upload lifecycle rule): so can a room on file for the workspace that no section of this term uses: it
 *  leaves the rooms on file (and its saved capacity), so later terms stop getting it, without a new workbook; this
 *  term's own files keep it until its next upload. A room this term's sections use is moved first. */
function RoomsTable({
  termId,
  rows,
  editable,
  onSaved,
  onFile,
  onRemoved,
}: {
  termId: string | null;
  rows: RoomRow[];
  editable: boolean;
  onSaved: (caps: RoomCap[]) => void;
  /** Normalized names of the rooms on file for the workspace. */
  onFile: ReadonlySet<string>;
  onRemoved: (answer: { roomCaps: RoomCap[]; roomSheet?: RoomSheet | null }) => void;
}) {
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const remove = async (r: RoomRow) => {
    if (!termId) return;
    setRemoving(r.key);
    setError(null);
    try {
      if (onFile.has(r.key)) onRemoved(await api.removeRoom(termId, r.room));
      else onSaved((await api.setRoomCap(termId, { room: r.room, seats: null })).roomCaps);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setRemoving(null);
    }
  };
  const columns: Column<RoomRow>[] = [
    {
      key: "room",
      header: "Room",
      render: (r) => (
        <span className="nowrap">
          <strong>{r.room}</strong>
          {r.source === "added" && <span className="small muted"> · Added here</span>}
        </span>
      ),
    },
    { key: "sheet", header: "Room sheet", num: true, mono: true, render: (r) => r.sheetSeats ?? termSeatsCell(r) },
    {
      key: "yours",
      header: "Your capacity",
      render: (r) =>
        termId && editable ? (
          <SeatsEditor termId={termId} row={r} onSaved={onSaved} />
        ) : r.edited ? (
          <span className="mono" title={`${who(r.edited.updatedBy)} · ${r.edited.updatedAt}`}>
            {r.edited.seats}
          </span>
        ) : (
          <span className="muted">—</span>
        ),
    },
    {
      key: "sections",
      header: "Sections in this room",
      render: (r) => (r.sections.length ? r.sections.map((x) => x.key).join(", ") : <span className="muted">None this term</span>),
    },
    {
      key: "limits",
      header: "Section limits",
      render: (r) =>
        r.sections.map((x) => (
          <span key={x.key} className={`${s.limits} small`}>
            {x.key}: {x.limit || "no max"}
            {x.maxEnrollment ? <span className="muted"> (max {x.maxEnrollment})</span> : null}
          </span>
        )),
    },
  ];
  if (termId && editable) {
    columns.push({
      key: "actions",
      header: "Actions",
      render: (r) =>
        r.sections.length ? (
          <span className="small muted">{r.source === "files" && !onFile.has(r.key) ? "From this term's files" : `Move its ${r.sections.length === 1 ? "section" : `${r.sections.length} sections`} first`}</span>
        ) : r.source === "files" && !onFile.has(r.key) ? (
          <span className="small muted">From this term&apos;s files</span>
        ) : (
          <>
            <Button size="sm" variant="ghost" disabled={removing === r.key} onClick={() => remove(r)}>
              Remove
            </Button>
            <span className="small muted">
              {onFile.has(r.key)
                ? " Takes the room off the rooms on file for every later term (its saved capacity too); this term's files keep it until their next upload."
                : " Removes the room added here; its saved capacity goes with it."}
            </span>
          </>
        ),
    });
  }
  return (
    <>
      {error && <Notice tone="bad">{error}</Notice>}
      <RuledTable caption="Room capacities" rows={rows} rowKey={(r) => r.key} empty="No section of this term names a room, and no room capacity has been edited." columns={columns} />
    </>
  );
}

/** Round 11: a room the room sheet lacks, as a saved capacity (then it is offered when a section is moved). A room
 *  already listed just gets this capacity. */
function AddRoomForm({ termId, rows, onSaved }: { termId: string; rows: RoomRow[]; onSaved: (caps: RoomCap[]) => void }) {
  const [name, setName] = useState("");
  const [seats, setSeats] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const add = async () => {
    const room = name.trim();
    const n = Number(seats.trim());
    setNote(null);
    if (!normalizeRoom(room)) return setError("Name the room with its building and number, e.g. HBH 1006.");
    if (!validSeats(n)) return setError(ROOM_SEATS_ERROR);
    setError(null);
    setBusy(true);
    try {
      const listed = rows.find((r) => r.key === normalizeRoom(room));
      onSaved((await api.setRoomCap(termId, { room, seats: n })).roomCaps);
      setNote(listed ? `${listed.room} is already listed; its capacity is now ${n}.` : `Added ${room} with ${n} seats.`);
      setName("");
      setSeats("");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className={s.addRoom}
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
    >
      <strong className="small">Add a room</strong>
      <Field label="Room">
        <input type="text" value={name} maxLength={80} placeholder="HBH 1006" onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="Seats">
        <input type="number" inputMode="numeric" min={1} max={2000} step={1} value={seats} placeholder="seats" onChange={(e) => setSeats(e.target.value)} />
      </Field>
      <Button type="submit" size="sm" disabled={busy}>
        Add room
      </Button>
      {error && (
        <span className="small bad" role="alert">
          {error}
        </span>
      )}
      {note && (
        <span className="small muted" role="status">
          {note}
        </span>
      )}
    </form>
  );
}

type View = "flagged" | "all";
const VIEW_KEY = "rooms.sectionsView";
/** The remembered view: a per-viewer convenience only, so storage that fails is just the default. */
function readView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === "all" ? "all" : "flagged";
  } catch {
    return "flagged";
  }
}

/** Sections (round 10, K4; round 11): "Needs a look" lists the rows where a saved max or room differs from the
 *  uploaded one, the room is missing, unknown to the files or smaller than the max, or the upload lacks the section;
 *  "All sections" lists every row by course, each course a collapsible group open when a row of it needs a look. */
function SectionsPanel({
  termId,
  rows,
  options,
  editable,
  setMaxes,
  setRooms,
  use,
}: {
  termId: string | null;
  rows: SectionRow[];
  options: string[];
  editable: boolean;
  setMaxes: Dispatch<SetStateAction<Record<string, SectionMax>>>;
  setRooms: Dispatch<SetStateAction<Record<string, SectionRoom>>>;
  /** 2026-11-20: the classes the programs use (program-use.ts); null = every class */
  use: ReadonlySet<string> | null;
}) {
  const [every, setEvery] = useShowEveryClass("rooms");
  const [view, setView] = useState<View>(readView);
  const [find, setFind] = useState("");
  const pick = (v: View) => {
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      // nothing to remember with: the default view next time
    }
  };
  const q = find.trim().toLowerCase();
  const found = q ? rows.filter((r) => r.key.toLowerCase().includes(q) || r.room.toLowerCase().includes(q)) : rows;
  // 2026-11-20: "Needs a look" lists a room problem only for a class the programs use, unless "Show every class" is
  // on; a saved max, a moved room and a row the upload lacks always show. "All sections" is unchanged.
  const flagged = flaggedSectionRows(found, every ? null : use);
  const flaggedEvery = every || use === null ? flagged.length : flaggedSectionRows(found).length;
  const hiddenFlagged = flaggedEvery - flagged.length;
  const flaggedKeys = new Set(flagged.map((r) => r.key));
  const why = (r: SectionRow): ReactNode => {
    const words = [sectionProblem(r), r.edited && r.edited.max !== r.uploadedMax && r.inUpload ? "saved max" : null, roomDiffers(r) && r.inUpload ? "moved" : null].filter(Boolean);
    return words.length ? words.join(" · ") : <span className="muted">—</span>;
  };
  const columns = (withWhy: boolean): Column<SectionRow>[] => [
    {
      key: "section",
      header: "Section",
      render: (r) => (
        <span className="nowrap">
          <strong>{r.key}</strong>
          {!r.inUpload && <span className="small muted"> · not in this upload</span>}
        </span>
      ),
    },
    {
      key: "room",
      header: "Room",
      render: (r) =>
        termId && editable ? (
          <RoomEditor termId={termId} row={r} options={options} onSaved={setRooms} />
        ) : r.editedRoom ? (
          <span title={`${who(r.editedRoom.updatedBy)} · ${r.editedRoom.updatedAt}`}>{r.room || <span className="muted">—</span>}</span>
        ) : (
          r.room || <span className="muted">—</span>
        ),
    },
    { key: "uploaded", header: "Max as uploaded", num: true, mono: true, render: (r) => r.uploadedMax ?? <span className="muted">—</span> },
    {
      key: "max",
      header: "Your max",
      render: (r) =>
        termId && editable ? (
          <MaxEditor termId={termId} row={r} onSaved={setMaxes} />
        ) : r.edited ? (
          <span className="mono" title={`${who(r.edited.updatedBy)} · ${r.edited.updatedAt}`}>
            {r.edited.max}
          </span>
        ) : (
          <span className="muted">—</span>
        ),
    },
    {
      key: "seats",
      header: "Room seats",
      num: true,
      mono: true,
      render: (r) =>
        r.roomSeats ?? (
          <>
            <span className="muted">—</span>
            {roomDiffers(r) && r.inUpload && <span className={`${s.limits} small muted`}>unknown: save a capacity under Room capacities</span>}
          </>
        ),
    },
    {
      key: "limit",
      header: "Limit",
      num: true,
      mono: true,
      render: (r) =>
        r.inUpload ? (
          <>
            {r.limit || "no max"}
            {r.limitNote && <span className={`${s.limits} small muted`}>{r.limitNote}</span>}
          </>
        ) : (
          <span className="muted">—</span>
        ),
    },
    ...(withWhy ? [{ key: "why", header: "Why", render: why } satisfies Column<SectionRow>] : []),
  ];
  const groups = sectionsByCourse(found);
  return (
    <>
      <div className={s.toolbar}>
        <select aria-label="Show" className="input" value={view} onChange={(e) => pick(e.target.value === "all" ? "all" : "flagged")}>
          <option value="flagged">Needs a look ({flagged.length})</option>
          <option value="all">All sections, by course ({found.length})</option>
        </select>
        <input type="search" className="input" aria-label="Find a course or section" placeholder="Find a course or section" value={find} onChange={(e) => setFind(e.target.value)} />
        {view === "flagged" && <ShowEveryClass on={every} onChange={setEvery} hidden={use === null} />}
      </div>
      {view === "flagged" && hiddenFlagged > 0 && (
        <p className="small muted">
          {hiddenFlagged.toLocaleString("en-US")} more {hiddenFlagged === 1 ? "is a class" : "are classes"} no program uses. Turn on Show every class to list them.
        </p>
      )}
      {view === "flagged" ? (
        <RuledTable
          caption="Sections that need a look"
          rows={flagged}
          rowKey={(r) => r.key}
          empty={rows.length ? "Every section has its uploaded max and a known room. Switch to All sections to change one." : "No sections yet: they show here once this term's files are uploaded."}
          columns={columns(true)}
        />
      ) : groups.length ? (
        groups.map(([course, list]) => {
          const needs = list.filter((r) => flaggedKeys.has(r.key)).length;
          return (
            <details key={course} className={s.course} open={needs > 0}>
              <summary>
                <strong>{course}</strong> · {list.length === 1 ? "1 section" : `${list.length} sections`}
                {needs > 0 && <span className="muted"> · {needs === 1 ? "1 needs" : `${needs} need`} a look</span>}
              </summary>
              <RuledTable caption={`Sections of ${course}`} rows={list} rowKey={(r) => r.key} stickyHeader={false} tight columns={columns(false)} />
            </details>
          );
        })
      ) : (
        <p className="muted">No sections yet: they show here once this term&apos;s files are uploaded.</p>
      )}
    </>
  );
}

/** Round 11: the room a section meets in for this term, picked from the rooms the files, the room sheet or a saved
 *  capacity know (a new room is added under Room capacities first), saved once per pick; "Use the uploaded room"
 *  shows only while the saved room is another room than the uploaded one (Clear, for a section the files no longer
 *  have). The answer is merged for this row only, as a max is. */
function RoomEditor({ termId, row, options, onSaved }: { termId: string; row: SectionRow; options: string[]; onSaved: Dispatch<SetStateAction<Record<string, SectionRoom>>> }) {
  const saved = row.editedRoom?.room ?? null;
  const [picked, setPicked] = useState<string | null>(saved);
  const autosave = useAutosave<string | null>(
    picked,
    async (room, opts) => {
      const answer = (await api.setSectionRoom(termId, { section: row.key, room }, opts)).sectionRoom;
      onSaved((prev) => withSavedSectionMax(prev, row.key, answer)); // only this row: answers for other rows can arrive out of order
    },
    { key: `${termId}/room/${row.key}`, delayMs: 0 },
  );
  const uploaded = normalizeRoom(row.uploadedRoom);
  // "" is the uploaded room; a saved room equal to it (spelled otherwise) shows as the uploaded one too
  const chosen = picked && normalizeRoom(picked) !== uploaded ? picked : "";
  const others = options.filter((o) => normalizeRoom(o) !== uploaded);
  // the saved room is offered even when the files no longer know it, so the select shows what is saved (spelled as
  // the option is, when the files respelled it)
  const shown = chosen ? (others.find((o) => normalizeRoom(o) === normalizeRoom(chosen)) ?? chosen) : "";
  if (shown && !others.includes(shown)) others.push(shown);
  const differs = roomDiffers(row);
  return (
    <span className={`${s.seats} ${s.room}`}>
      {row.inUpload ? (
        <select aria-label={`Room of ${row.key}`} value={shown} onChange={(e) => setPicked(e.target.value || null)}>
          <option value="">{row.uploadedRoom ? `${row.uploadedRoom} (uploaded)` : "No room (uploaded)"}</option>
          {others.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      ) : (
        <span title={row.editedRoom ? `${who(row.editedRoom.updatedBy)} · ${row.editedRoom.updatedAt}` : undefined}>{saved ?? <span className="muted">—</span>}</span>
      )}
      {(differs || (!row.inUpload && saved)) && (
        <Button size="sm" variant="ghost" onClick={() => setPicked(null)}>
          {row.inUpload ? "Use the uploaded room" : "Clear"}
        </Button>
      )}
      <SaveStatus status={autosave.status} onRetry={autosave.retry} className={`small muted ${s.status}`} />
      {autosave.status === "error" && autosave.error && <span className="small bad">{autosave.error}</span>}
    </span>
  );
}

/** Round 10 (K4): one section's max for this term, saved as it is typed (as a room's capacity is); "Use the uploaded
 *  max" (or Clear, for a section the files no longer have) goes back to the files' Maximum Enrollment, and shows only
 *  while the saved max differs from the uploaded one (round 11): a saved max equal to it is cleared by emptying the
 *  field. */
function MaxEditor({ termId, row, onSaved }: { termId: string; row: SectionRow; onSaved: Dispatch<SetStateAction<Record<string, SectionMax>>> }) {
  const saved = row.edited?.max ?? null;
  const [text, setText] = useState(saved === null ? "" : String(saved));
  const [good, setGood] = useState<number | null>(saved);
  const sent = useRef<number | null>(saved); // as SeatsEditor: an entry that turns invalid goes back to the value sent
  const parsed = text.trim() === "" ? null : Number(text.trim());
  const bad = parsed !== null && !validSectionMax(parsed);
  const autosave = useAutosave<number | null>(
    good,
    async (max, opts) => {
      sent.current = max;
      const answer = (await api.setSectionMax(termId, { section: row.key, max }, opts)).sectionMax;
      onSaved((prev) => withSavedSectionMax(prev, row.key, answer)); // only this row: answers for other rows can arrive out of order
    },
    { key: `${termId}/section/${row.key}` },
  );
  const change = (next: string) => {
    setText(next);
    setGood(seatsToSave(next, sent.current)); // the same whole numbers as a room's seats (rooms.validSectionMax)
  };
  return (
    <span className={s.seats}>
      <input
        type="number"
        inputMode="numeric"
        min={1}
        max={SECTION_MAX_LIMIT}
        step={1}
        value={text}
        placeholder={row.uploadedMax === null ? "max" : String(row.uploadedMax)}
        aria-label={`Max enrollment of ${row.key}`}
        aria-invalid={bad || undefined}
        onChange={(e) => change(e.target.value)}
      />
      {saved !== null && saved !== row.uploadedMax && (
        <Button size="sm" variant="ghost" onClick={() => change("")}>
          {row.inUpload ? "Use the uploaded max" : "Clear"}
        </Button>
      )}
      {bad ? (
        <span className="small bad" role="alert">
          {SECTION_MAX_ERROR}
        </span>
      ) : (
        <SaveStatus status={autosave.status} onRetry={autosave.retry} className={`small muted ${s.status}`} />
      )}
      {!bad && autosave.status === "error" && autosave.error && <span className="small bad">{autosave.error}</span>}
    </span>
  );
}

/** One room's capacity, saved as it is typed (1.2 s after the last key; a number the server can't take is never
 *  sent, nor the valid part typed before it). "Use the sheet's number" clears it. */
function SeatsEditor({ termId, row, onSaved }: { termId: string; row: RoomRow; onSaved: (caps: RoomCap[]) => void }) {
  const saved = row.edited?.seats ?? null;
  const [text, setText] = useState(saved === null ? "" : String(saved));
  const [good, setGood] = useState<number | null>(saved);
  // the value last sent (or loaded): what an entry that turns invalid goes back to, so the autosave drops the valid
  // part typed before it (250 on the way to 2500) and leaves a save already sent alone (round 9 review)
  const sent = useRef<number | null>(saved);
  const parsed = text.trim() === "" ? null : Number(text.trim());
  const bad = parsed !== null && !validSeats(parsed);
  const autosave = useAutosave<number | null>(
    good,
    async (seats, opts) => {
      sent.current = seats;
      onSaved((await api.setRoomCap(termId, { room: row.room, seats }, opts)).roomCaps);
    },
    { key: `${termId}/${row.key}` },
  );
  const change = (next: string) => {
    setText(next);
    setGood(seatsToSave(next, sent.current));
  };
  return (
    <span className={s.seats}>
      <input
        type="number"
        inputMode="numeric"
        min={1}
        max={2000}
        step={1}
        value={text}
        placeholder={String(row.sheetSeats ?? row.termSeats ?? "seats")}
        aria-label={`Capacity of ${row.room}`}
        aria-invalid={bad || undefined}
        onChange={(e) => change(e.target.value)}
      />
      <Button size="sm" variant="ghost" disabled={text === "" && saved === null} onClick={() => change("")}>
        Use the sheet&apos;s number
      </Button>
      {bad ? (
        <span className="small bad" role="alert">
          {ROOM_SEATS_ERROR}
        </span>
      ) : (
        <SaveStatus status={autosave.status} onRetry={autosave.retry} className={`small muted ${s.status}`} />
      )}
      {!bad && autosave.status === "error" && autosave.error && <span className="small bad">{autosave.error}</span>}
    </span>
  );
}
