"""Which locked rows a room past its seats keeps (the owner, 2026-11-20). TS twin: src/lib/room-keep.ts.

Past a room's seats a build keeps ONLY two kinds of locked row:

* the Master sheet's own placements: locked at the section the dataset's stored Master seed names (`master_seed`);
* a row a person saved with that room confirmed: locked at the section the version's `roomConfirmedAt` marker names
  for that student and course (`room_confirmed`; store.ts writes the marker on a save whose room confirm covered the
  row, and carries it while the row stays locked there).

Every other locked row in a room past its seats goes to the fire limit (engine.py, step 7). A row is protected only
while the base has it LOCKED at the very section the seed or the marker names: unlocked, at another section or not in
the base, it is not. The engine (keep_past_room) and the server's build gate (store.ts createRun) read the same rule,
and tests/fixtures/room_keep_vectors.json holds the cases both must agree on.
"""

from __future__ import annotations

from collections.abc import Iterable

from .limits import MAX_ITEMS
from .models import Schedule

# the longest Andrew ID, course and section key a wire row may carry (store.ts checkMasterSeed's own bounds)
_MAX_LEN = (40, 40, 60)


def parse_rows(raw, name: str) -> list[tuple[str, str, str]]:
    """A wire list of [andrew_id, course, section_key] rows (`master_seed`, `room_confirmed`). Missing or null: [].
    Raises ValueError with a plain message on any other shape (webapi turns it into a PayloadError)."""
    if raw is None:
        return []
    if not isinstance(raw, list):
        raise ValueError(f"'{name}' must be a list of [andrew_id, course, section_key] rows")
    if len(raw) > MAX_ITEMS:
        raise ValueError(f"'{name}' has more than {MAX_ITEMS:,} rows")
    out = []
    for i, r in enumerate(raw):
        if (not isinstance(r, (list, tuple)) or len(r) != 3
                or not all(isinstance(x, str) and 0 < len(x) <= n for x, n in zip(r, _MAX_LEN))):
            raise ValueError(f"'{name}' row {i + 1} must be [andrew_id, course, section_key], three short texts")
        out.append((r[0], r[1], r[2]))
    return out


def protected_pairs(base: Schedule | None, master_seed: Iterable[Iterable[str]],
                    room_confirmed: Iterable[Iterable[str]]) -> frozenset[tuple[str, str]]:
    """The (andrew_id, course) pairs of `base` a room past its seats keeps: locked in `base`, at the section a
    `master_seed` row or a `room_confirmed` row names for that pair. Duplicate rows are fine."""
    if base is None:
        return frozenset()
    named: dict[tuple[str, str], set[str]] = {}
    for rows in (master_seed, room_confirmed):
        for aid, course, key in rows:
            named.setdefault((aid, course), set()).add(key)
    return frozenset(pair for pair in base.locked
                     if pair in base.assignments and base.assignments[pair] in named.get(pair, ()))
