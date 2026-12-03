"""Helpers to keep personal data out of shared files."""
from __future__ import annotations

import hashlib
import hmac
import os
import re

import pandas as pd

PII_COLUMNS = ("name", "first", "last", "surname", "given_name", "first_name", "last_name", "full_name", "preferred_name", "email", "phone", "address", "dob",
               "date_of_birth", "citizenship", "ssn", "student_number", "gender", "sex")
# Header words that mark a personal column in the per-person files (students, exemptions): student_name, birth_date…
PII_TOKENS = ("name", "email", "mail", "birth", "dob", "phone", "address", "ssn", "citizenship", "gender", "sex")
# Student display names stay on the students file; other personal columns (gender, email, …) are still dropped.
NAME_COLUMNS = frozenset({
    "name", "first", "last", "surname", "given_name", "first_name", "last_name",
    "full_name", "preferred_name", "student_name", "legal_name", "family_name",
})
NAME_KEEP_TOKENS = ("name", "first", "last", "surname", "given")
ID_ALIASES = ("andrew_id", "andrewid", "andrew", "id", "student_id", "user_id", "email", "andrew_email")
MIN_SECRET = 16  # a short term secret lets anyone with the data and a list of IDs brute-force the pseudonyms


def is_pii(header: str) -> bool:
    """A normalised header (lower_snake) that looks personal: an exact PII column or a PII word in it."""
    return header in PII_COLUMNS or any(t in header.split("_") or header.startswith(t) for t in PII_TOKENS)


def is_name_header(header: str) -> bool:
    """A normalised header that is a student name (kept on students files)."""
    return header in NAME_COLUMNS or any(t in header.split("_") or header.startswith(t) for t in NAME_KEEP_TOKENS)


def pseudonym(value: str, secret: str, prefix: str = "s") -> str:
    """Stable pseudonym (same input + secret -> same output); cannot be reversed without the secret."""
    digest = hmac.new(secret.encode(), str(value).strip().lower().encode(), hashlib.sha256).hexdigest()
    return f"{prefix}{digest[:7]}"


def anonymize_frame(df: pd.DataFrame, id_column: str = "andrew_id", secret: str | None = None,
                    drop_pii: bool = True) -> pd.DataFrame:
    """Replace the ID column with pseudonyms and drop obvious PII columns.

    Pass the same ``secret`` (or set SCHEDULER_ANON_SECRET) for every file of a term so
    pseudonyms line up across students / exemptions / exports.
    """
    secret = secret or os.environ.get("SCHEDULER_ANON_SECRET")
    if not secret or len(secret) < MIN_SECRET:
        raise ValueError(f"provide a secret of at least {MIN_SECRET} characters (or set SCHEDULER_ANON_SECRET) so "
                         "pseudonyms are consistent and can't be guessed")
    def normalize(c):
        return re.sub(r"[^a-z0-9]+", "_", str(c).strip().lower()).strip("_")

    selected = [c for c in df.columns if normalize(c) == normalize(id_column)]
    if len(selected) != 1:
        raise ValueError("ID column must match exactly one header; select it with --id-column")
    out = df.copy()
    real = selected[0]
    out[real] = out[real].map(lambda v: pseudonym(v, secret) if str(v).strip() else v)
    # Alternate identifiers must never survive anonymization, even with --keep-pii.
    out = out.drop(columns=[c for c in out.columns if c != real and
                            (normalize(c) in ID_ALIASES or (drop_pii and is_pii(normalize(c))))])
    return out


def check_password(entered: str) -> bool:
    """Optional UI gate: True when SCHEDULER_PASSWORD is unset or matches."""
    expected = os.environ.get("SCHEDULER_PASSWORD")
    if not expected:
        return True
    return hmac.compare_digest(entered.encode(), expected.encode())
