// PR 4a.1 review (MAJOR 1, 2026-11-10): what a page knows of the Rooms page's seats now, so every page agrees with the
// Dashboard. A room figure is worked out only from the seats saved now (rooms.ts runSeats), never from the run's own
// seats while they are being read or can't be read: the run's own can be higher than the room's now, and a page would
// then call a room fine that the Dashboard, the saves and Mark final hold past its seats.
//   * "loading": not read yet for this term. Results, Review (its #fix-room view included) and the Grid wait; Exports'
//     "Room seats" check says "checking", and Mark final and the files made there wait; the Dashboard shows "—".
//     Once read, "Room seats" is a warning (2026-11-19, build plan 8.2): Mark final names each room and asks.
//   * "failed": the read failed (the daily database limit, say) and nothing was read before. The pages say why
//     (seatsUnreadable) and wait the same way; Exports' check says "unknown".
//   * "ready": read. A re-read that fails keeps the seats read before (AppProvider), as the Dashboard does.
// Pure: no React, no Firebase (AppProvider useRunData, Results' RunGate, Exports, the Dashboard, node:test).
import { quotaReached } from "./quota-text";
import { runSeats } from "./rooms";
import type { Dataset, PreflightCheck, RoomCap, RoomSheet } from "./types";

export type SeatsStatus = "ready" | "loading" | "failed";

/** The provider's `{caps, error}` for the term on screen as a status: read, still being read, or unreadable. */
export const seatsStatusOf = (caps: readonly RoomCap[] | null, error: unknown): SeatsStatus => (caps ? "ready" : error ? "failed" : "loading");

/** Why the seats are unknown, one clause (no full stop): the daily database limit said as the Dashboard says it. */
export function seatsUnreadable(error: unknown): string {
  if (quotaReached(error)) return "The daily database limit was reached, so the rooms' seats can't be read until midnight Pacific";
  const why = error instanceof Error && error.message ? error.message : "request failed";
  return `The rooms' seats could not be read (${why})`;
}

/** What useRunData answers for one run: `dataset` with each room's seats as every save reads them, and null until the
 *  seats are read (a page that shows a room figure waits instead of reading the run's own); `storedDataset` as stored
 *  with the run (what needs no room seat: the cached run data, Exports' other checks); `seatsKey` (runSeats); `status`. */
export function runDataSeats(
  stored: Dataset | null,
  caps: readonly RoomCap[] | null,
  error: unknown,
  sheet?: Pick<RoomSheet, "rooms"> | null,
): { dataset: Dataset | null; storedDataset: Dataset | null; seatsKey: string; status: SeatsStatus } {
  const status = seatsStatusOf(caps, error);
  const seats = runSeats(stored, caps, sheet);
  return { dataset: status === "ready" ? seats.dataset : null, storedDataset: stored, seatsKey: seats.key, status };
}

/** Exports' check as shown: the engine's own, or "pending" while a check waits on something it needs. */
export type ShownCheck = Omit<PreflightCheck, "status"> & { status: PreflightCheck["status"] | "pending" };

/** Exports' "Room seats" check while the seats are not read: "checking", or "unknown" with why (a problem on a built
 *  run, a warning on a stored schedule, which records its rooms as they were). Once they are read, the engine's own:
 *  it ran on the dataset with the seats saved now (the page is keyed by them, so it runs again when they arrive), and
 *  a room past its seats is then a warning the person accepts (2026-11-19). */
export function roomSeatsCheck(check: PreflightCheck, status: SeatsStatus, error: unknown, stored = false): ShownCheck {
  if (check.id !== "over_room" || status === "ready") return check;
  if (status === "loading") {
    return { ...check, status: "pending", title: "Room seats: checking", detail: "Reading the rooms' seats saved on the Rooms page…" };
  }
  return {
    ...check,
    status: stored ? "warn" : "bad",
    title: "Room seats: unknown",
    detail: `${seatsUnreadable(error)}. Whether a room is past its seats is checked once they can be read.`,
  };
}

/** Why Mark final ("final") or a file made on Exports ("files") waits for the seats; null once they are read. A stored
 *  schedule is marked final as it was (the server reads no seats for it), so its Mark final never waits. */
export function seatsWait(what: "final" | "files", status: SeatsStatus, error: unknown, stored = false): string | null {
  if (status === "ready" || (what === "final" && stored)) return null;
  if (what === "final") {
    return status === "loading"
      ? "Checking the rooms' seats first, so Mark final can name any room past its seats."
      : `${seatsUnreadable(error)}, so whether a room is past its seats is unknown. Mark this run final once they can be read.`;
  }
  return status === "loading"
    ? "The rooms' seats are still being read. Try again in a moment, so the file shows each room as it is now."
    : `${seatsUnreadable(error)}, so no file is made from the run's own seats (a room lowered since would show as fine). Try again once they can be read.`;
}
