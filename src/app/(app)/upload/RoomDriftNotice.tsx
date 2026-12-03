"use client";
// Round 10 (K2): after a convert, the rooms whose capacity saved in the app (Rooms page) differs from the files' seats
// (the engine's `room_drift`, only where the two numbers differ). The saved number was kept. An admin can go back to
// the files' number for a room: the saved capacity is cleared for the whole workspace, as "Use the sheet's number" on
// the Rooms page does, and the next build works each limit out again. Editors and viewers read it only.
import { useState } from "react";
import { Button, Notice } from "@/components/ui";
import * as api from "@/lib/api";
import { errorText } from "@/lib/files";
import { driftButton, driftCleared, driftLine, normalizeRoom } from "@/lib/rooms";
import type { RoomDrift } from "@/lib/types";

export function RoomDriftNotice({ termId, drift, canChange }: { termId: string; drift: RoomDrift[]; canChange: boolean }) {
  const [cleared, setCleared] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!drift.length) return null;
  const takeFiles = async (d: RoomDrift) => {
    const key = normalizeRoom(d.room);
    setBusy(key);
    setError(null);
    try {
      await api.setRoomCap(termId, { room: d.room, seats: null });
      setCleared((s) => new Set(s).add(key));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <Notice
      tone="warn"
      title={drift.length === 1 ? "A saved room capacity differs from the files" : `${drift.length} saved room capacities differ from the files`}
    >
      <p className="small">
        A capacity saved on the Rooms page wins over the files&apos; for every term of this workspace.{" "}
        {canChange ? "Use the files' number to clear it." : "An admin can clear it to use the files' number."}
      </p>
      {error && (
        <p className="small bad" role="alert">
          {error}
        </p>
      )}
      <ul className="stack-sm">
        {drift.map((d) => {
          const key = normalizeRoom(d.room);
          const done = cleared.has(key);
          return (
            <li key={key} className="cluster">
              <span className="small">{done ? driftCleared(d) : driftLine(d)}</span>
              {canChange && !done && (
                <Button size="sm" disabled={busy !== null} onClick={() => void takeFiles(d)}>
                  {driftButton(d)}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </Notice>
  );
}
