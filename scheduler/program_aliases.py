"""Single editable map of program names across Erin’s four workbooks.

Conflict-sheet tabs, curriculum banners, and Master track codes all use different
strings for the same cohort. Every parser goes through ``alias_program`` so a
new alias is one line here — not a special case in three files.

Canonical keys (curriculum / scheduler):
  MSPPM, MS-DA, HCA, MISM, BIDA, ARMY, AIM, AIM-16, MSISPM, MAM, MEIM, MPM

AIM and AIM-16 have identical first-semester requirements; they stay distinct
because MSAISM vs MSAISM16 are distinct track codes. Shared conflict-sheet
sections apply to both.
"""
from __future__ import annotations

import re

# Guess hints only — not a closed allowlist. Unknown codes stay visible for Erin
# to map; they are never dropped or invented. New codes are derived from the file.
ALIASES: dict[str, str] = {
    # --- Master Degree Program Track Code ---------------------------------
    "MISMBI": "BIDA",  # BIDA track — not MISM
    "MISM16": "MISM",
    "MISM ESANAMP": "MISM",
    "MISMBI - ARMY": "ARMY",
    "MSAISM": "AIM",
    "MSAISM16": "AIM-16",
    "MSAISM16 VINAMP": "AIM-16",
    "MSHCAIT": "HCA",
    "MS": "MSPPM",
    "MS3": "MSPPM",
    "MS-DC": "MSPPM",
    "MSDC": "MSPPM",
    "MS-DA": "MS-DA",
    "MEIM": "MEIM",
    "MAM": "MAM",
    "MAM ALAMP": "MAM",
    "MSISPM": "MSISPM",
    "MSISPM JD": "MSISPM",
    "MPM": "MPM",
    "MPM PT": "MPM",
    "BIDA": "BIDA",
    # --- Conflict Sheets tab titles ---------------------------------------
    "HCAIT": "HCA",
    "MS,MS3,MS-DC": "MSPPM",
    "DA": "MS-DA",
    "AIM": "AIM",
    "AIM-16": "AIM-16",
    "ARMY": "ARMY",
    "MISM": "MISM",
    # --- Curriculum banners (leading token / full label) ------------------
    "MSPPM": "MSPPM",
    "HCA": "HCA",
    # MSISPM: listed with the Students tab names above (round 2: was a duplicate key here, same value)
}

# Short / ambiguous Master codes — show as "guessed, please confirm".
GUESSED_ALIASES = frozenset({"MS", "MS3", "MS-DC", "MSDC"})


def is_guessed_alias(raw: str) -> bool:
    return collapse_ws(raw).upper() in {a.upper() for a in GUESSED_ALIASES}


# Programs that share offerings / cores even when named apart.
RELATED: dict[str, tuple[str, ...]] = {
    "AIM": ("AIM", "AIM-16"),
    "AIM-16": ("AIM", "AIM-16"),
}

_WS = re.compile(r"[\s\xa0]+")


def collapse_ws(text: str) -> str:
    return _WS.sub(" ", str(text or "").replace("\xa0", " ")).strip()


def prefix_match(key: str, alias: str) -> bool:
    """Exact match, or ``alias`` plus a whitespace qualifier (``MISM ESANAMP``).

    Short aliases like ``MS`` must not swallow ``MSFOO`` / ``MS-NEW``. Hyphens
    are part of codes (``MS-DA``), so they are not treated as a qualifier.
    """
    k, a = collapse_ws(key).upper(), collapse_ws(alias).upper()
    if not k or not a:
        return False
    if k == a:
        return True
    if len(a) < 3 or not k.startswith(a):
        return False
    rest = k[len(a) :]
    return bool(rest) and rest[0].isspace()


def alias_program(raw: str) -> str:
    """One string → one canonical program. Unknown values are returned as-is (collapsed)."""
    key = collapse_ws(raw)
    if not key:
        return ""
    if key in ALIASES:
        return ALIASES[key]
    upper = {k.upper(): v for k, v in ALIASES.items()}
    if key.upper() in upper:
        return upper[key.upper()]
    # Longest alias first so "MISMBI - ARMY" / "MSISPM JD" beat shorter keys.
    for alias, prog in sorted(ALIASES.items(), key=lambda kv: -len(kv[0])):
        if prefix_match(key, alias):
            return prog
    # Curriculum: "MSPPM (MS, MS3, MSDC 1st year)" → leading token
    m = re.match(r"^([A-Za-z][A-Za-z0-9-]{1,20})", key)
    if m and m.group(1).upper() in upper:
        return upper[m.group(1).upper()]
    return key


def alias_programs(raw: str) -> list[str]:
    """A banner may name two programs ('AIM and AIM-16')."""
    key = collapse_ws(raw)
    if not key:
        return []
    found: list[str] = []
    # Explicit "A and B" / "A / B" pairs of known aliases.
    parts = re.split(r"\s+(?:and|&|/)\s+", key, maxsplit=1)
    if len(parts) == 2:
        a, b = alias_program(parts[0]), alias_program(re.split(r"\s*\(", parts[1], maxsplit=1)[0])
        if a:
            found.append(a)
        if b and b != a:
            found.append(b)
        if found:
            return found
    one = alias_program(key)
    return [one] if one else []


def related_programs(name: str) -> tuple[str, ...]:
    return RELATED.get(name, (name,))


def map_track_to_program(track: str) -> str:
    return alias_program(track)


def known_alias(raw: str) -> bool:
    """True when ``raw`` matches an alias key (exact or whitespace qualifier)."""
    key = collapse_ws(raw)
    if not key:
        return False
    if key in ALIASES:
        return True
    upper = {k.upper() for k in ALIASES}
    if key.upper() in upper:
        return True
    for alias in sorted(ALIASES, key=len, reverse=True):
        if prefix_match(key, alias):
            return True
    return False


CONFIDENCE_EXACT, CONFIDENCE_GUESSED, CONFIDENCE_UNKNOWN = "exact", "guessed", "unknown"


def guess_program_map_detailed(tracks: list[str], known_programs: list[str] | None = None) -> dict[str, tuple[str, str]]:
    """Raw track code -> (program or "", confidence).

    ``exact``: the code is an alias key as written (``MISMBI``, ``MISM ESANAMP``) or is itself a program named in the
    files. ``guessed``: one of the short fixed aliases (``MS``, ``MS3``, ``MS-DC``, ``MSDC``), an alias plus a
    qualifier (``MSISPM PT``), a leading token, or a prefix match against the programs in the files; the browser
    shows these for confirmation. ``unknown``: nothing matched; the program stays "" and is never invented.
    Whitespace is collapsed so ``MPM  PT`` matches ``MPM PT``. The alias table is a hint list, not a closed allowlist.
    """
    known = [collapse_ws(p) for p in (known_programs or []) if collapse_ws(p)]
    known_upper = {p.upper(): p for p in known}
    alias_upper = {k.upper() for k in ALIASES}
    out: dict[str, tuple[str, str]] = {}
    for raw in tracks:
        key = collapse_ws(raw)
        if not key or key in out:
            continue
        aliased = alias_program(key)
        in_file = known_upper.get(aliased.upper(), "") if aliased else ""
        if is_guessed_alias(key):
            out[key] = (in_file or aliased, CONFIDENCE_GUESSED)
            continue
        if key.upper() in alias_upper or key.upper() in known_upper:
            out[key] = (in_file or aliased, CONFIDENCE_EXACT)
            continue
        if in_file:  # an alias reached through a qualifier or a leading token, and that program is in the files
            out[key] = (in_file, CONFIDENCE_GUESSED)
            continue
        if known_alias(key) and aliased:
            out[key] = (aliased, CONFIDENCE_GUESSED)
            continue
        hits = [p for p in known if prefix_match(key, p) or prefix_match(p, key)]
        if len(hits) == 1:
            out[key] = (hits[0], CONFIDENCE_GUESSED)
            continue
        out[key] = ("", CONFIDENCE_UNKNOWN)
    return out


def guess_program_map(tracks: list[str], known_programs: list[str] | None = None) -> tuple[dict[str, str], list[str]]:
    """Best-guess map of raw track codes → programs found in the file, and the codes left unmapped ("" in the map).
    See ``guess_program_map_detailed`` for the rules and the confidence per code."""
    detailed = guess_program_map_detailed(tracks, known_programs)
    mapping = {key: program for key, (program, _confidence) in detailed.items()}
    unmapped = [key for key, (program, _confidence) in detailed.items() if not program]
    return mapping, unmapped
