"""Room names and section limits (round 9). The browser has the same two rules in src/lib/rooms.ts (normalizeRoom,
sectionLimit); src/lib/rooms.test.mjs runs both and compares them.

The owner's rule (26 Oct): a section's limit is the SMALLER of its typed Maximum Enrollment and its room's seats. The
room's seats are the capacity edited in the app (the Rooms page) when one is saved for that room, else the room sheet's.
When only one of the two is known, that one is the limit; 0 means unknown (and to the engine, no max).
"""
from __future__ import annotations

import re

ROOM_NAME_MAX = 80  # characters in a room name sent with an edited capacity
ROOM_SEATS_MAX = 2000  # seats in one edited room capacity
ROOM_OVERRIDES_MAX = 1000  # edited room capacities sent with one convert
MAX_ENROLLMENT_MAX = 100_000  # a typed max above this is read as none (src/lib/store.ts MAX_ENROLLMENT_MAX)
DATASET_ROOMS_MAX = 2000  # room sheet rows one dataset carries (src/lib/store.ts DATASET_ROOMS_MAX)


def normalize_room(name) -> str:
    """``"HBH 1002"``, ``"hbh-1002"`` and ``"HBH 1002"`` are one room: upper case, letters and digits only."""
    return re.sub(r"[^A-Z0-9]", "", str(name).upper().replace("\xa0", ""))


def section_limit(max_enrollment: int, seats: int) -> int:
    """The smaller of the typed max and the room's seats; the one that is known when the other is not; 0 when neither
    is (round 9)."""
    m = max_enrollment if max_enrollment and max_enrollment > 0 else 0
    r = seats if seats and seats > 0 else 0
    if m and r:
        return min(m, r)
    return m or r


def room_overrides_from(raw) -> dict[str, tuple[str, int]]:
    """The edited room capacities a convert sends (``[{room, seats}]``) by normalized room name: ``key -> (room as
    typed, seats)``. Raises ValueError with a plain message for anything else (the op answers 400 with it)."""
    if raw is None:
        return {}
    if not isinstance(raw, list):
        raise ValueError("'room_overrides' must be a list of {room, seats}")
    if len(raw) > ROOM_OVERRIDES_MAX:
        raise ValueError(f"'room_overrides' has more than {ROOM_OVERRIDES_MAX} rooms")
    out: dict[str, tuple[str, int]] = {}
    for item in raw:
        room = item.get("room") if isinstance(item, dict) else None
        seats = item.get("seats") if isinstance(item, dict) else None
        if not isinstance(room, str) or not room.strip() or len(room) > ROOM_NAME_MAX:
            raise ValueError(f"each room override needs a room name of 1 to {ROOM_NAME_MAX} characters")
        if isinstance(seats, bool) or not isinstance(seats, int) or not 1 <= seats <= ROOM_SEATS_MAX:
            raise ValueError(f"room {room.strip()!r}: seats must be a whole number from 1 to {ROOM_SEATS_MAX}")
        key = normalize_room(room)
        if not key:
            raise ValueError(f"room {room.strip()!r} has no letters or digits")
        out[key] = (room.strip(), seats)
    return out


def duplicate_room_warnings(seen: dict[str, tuple[str, set[int], int]]) -> list[str]:
    """The import warnings for rooms a Room capacity sheet lists more than once with different seats: ``seen`` maps a
    normalized room to (its first spelling, every seat count listed, the seats kept: the smallest). One warning per room,
    with the number actually kept; a room listed twice with the same seats is no warning (PR #154 review)."""
    return [f"room capacity: {room} is listed with {', '.join(str(n) for n in sorted(counts, reverse=True))} seats; "
            f"kept the smallest, {kept}"
            for room, counts, kept in seen.values() if len(counts) > 1]


def room_sheet_from(raw) -> list[tuple[str, int]]:
    """The rooms on file for the workspace a convert sends when no Room capacity workbook is in the slot
    (``room_sheet: [{room, seats}]``, the app's ``workspaces/{id}.roomSheet.rooms``, 2026-11-05): ``[(room, seats)]``
    in the order sent, bounded as Dataset.rooms is (DATASET_ROOMS_MAX rows, a name of 1 to ROOM_NAME_MAX characters,
    whole seats from 1 to MAX_ENROLLMENT_MAX). Raises ValueError with a plain message for anything else (the op
    answers 400 with it). A later row for a room already listed keeps the smaller seats, as filesSeatsByRoom
    and roomSheetRooms read the files."""
    if raw is None:
        return []
    if not isinstance(raw, list):
        raise ValueError("'room_sheet' must be a list of {room, seats}")
    if len(raw) > DATASET_ROOMS_MAX:
        raise ValueError(f"'room_sheet' has more than {DATASET_ROOMS_MAX} rooms")
    out: list[tuple[str, int]] = []
    index: dict[str, int] = {}
    for item in raw:
        room = item.get("room") if isinstance(item, dict) else None
        seats = item.get("seats") if isinstance(item, dict) else None
        if not isinstance(room, str) or not room.strip() or len(room) > ROOM_NAME_MAX:
            raise ValueError(f"each room on file needs a room name of 1 to {ROOM_NAME_MAX} characters")
        if isinstance(seats, bool) or not isinstance(seats, int) or not 1 <= seats <= MAX_ENROLLMENT_MAX:
            raise ValueError(f"room {room.strip()!r}: seats on file must be a whole number from 1 to {MAX_ENROLLMENT_MAX}")
        key = normalize_room(room)
        if not key:
            raise ValueError(f"room {room.strip()!r} has no letters or digits")
        at = index.get(key)
        if at is not None:
            if seats < out[at][1]:
                out[at] = (out[at][0], seats)
            continue
        index[key] = len(out)
        out.append((room.strip(), seats))
    return out
