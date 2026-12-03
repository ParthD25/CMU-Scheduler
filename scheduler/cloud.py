"""Sign-in checks for the engine (api/engine.py): Firebase ID token + the same roles as the Next.js routes.

Who may call the engine (any staff role may; the engine has no role-specific ops), checked in this order:
  access/{email}                 Firestore doc: "superadmin" (must be .edu) or "admin" | "editor" | "viewer" (must be
                                 .edu). "viewer" is read-only staff: the engine changes no app data, so it is let in
                                 like an editor. "advisor" rows are refused: advisors never call the engine.
                                 A workspace invite alone is never enough. Listed staff who are workspace members
                                 can load runs, review, and export because they have an access doc.
                                 "No access" is remembered per process for a few seconds. Found roles are not cached so a
                                 removal is visible on the next request. Any Firestore error denies the request
                                 (fail closed) and is never cached.
  system/owner                   round 6: the App owner, one server-only doc with no access row. Read only when there
                                 is no qualifying row; the caller is the owner only when the token's uid AND email match
                                 the doc (the Next.js routes also check the Google sub). The owner is a super admin with
                                 downloads. No address is pinned in code or env any more.
  operator                       round 10 (F2): the platform operator, a personal Google account named only in the env
                                 (PLATFORM_OPERATOR_EMAIL; a .edu value is ignored). Checked after the owner, only for
                                 an address with no row: verified email equal to it, Google as the provider, the uid
                                 pin (PLATFORM_OPERATOR_UID, else the system/operator doc the Next.js /api/me captured:
                                 1 read, only for this address) and the Google sub when pinned. A super admin with
                                 downloads whose chain entries say `operator` (audit_chain.actor_of). The engine never
                                 captures the pin: until /api/me has, the address is refused here too. The owner's
                                 address from another uid is never the operator (round 10 review).
  download                       the staff row's "download" flag. When it is false, `export` with a file and
                                 `school_bundle` answer 403 (download_refusal), because both hand back files. A row
                                 written before the flag existed has no field and keeps downloads on. Super admins (the
                                 owner, or a stored superadmin row) always have downloads.
The token must not be revoked or belong to a disabled user; the email must be verified and is matched exactly
(lower-cased).

Configuration comes only from the environment (Vercel / .env.local, never committed):
  FIREBASE_AUTH_EMULATOR_HOST    local Auth emulator (then FIREBASE_PROJECT_ID must match the web app's project)
  FIRESTORE_EMULATOR_HOST        local Firestore emulator (the access lookup needs no credential then)
  FIREBASE_SERVICE_ACCOUNT       service-account JSON (raw or base64); otherwise Application Default Credentials
  FIREBASE_PROJECT_ID            project id for the emulator / ADC branches
The engine writes nothing but the audit chain (round 6, scheduler/audit_chain.py: one data.export entry, and the
chain's head system/audit_head, in one transaction before each file it builds and hands back); otherwise it only
reads access/{email}, system/owner and (round 10, for the operator's address only) system/operator. Everything else
in Firestore belongs to the Next.js routes.
The Auth emulator is refused without the Firestore emulator (unsigned test tokens must never reach real data), and in
emulator mode only requests addressed to 127.0.0.1 / localhost are answered (check_host).
"""
from __future__ import annotations

import base64
import functools
import json
import os
import re
import sys
import threading
import time
from typing import NamedTuple

class AuthError(Exception):
    def __init__(self, message: str, status: int = 401):
        super().__init__(message)
        self.status = status


def _service_account() -> dict:
    raw = os.environ["FIREBASE_SERVICE_ACCOUNT"].strip()
    if not raw.startswith("{"):
        raw = base64.b64decode(raw).decode()
    return json.loads(raw)


_app_lock = threading.Lock()


def _app():
    """Firebase app: emulator (no credential) -> service account -> Application Default Credentials."""
    import firebase_admin
    from firebase_admin import credentials

    auth_emulator = os.environ.get("FIREBASE_AUTH_EMULATOR_HOST")
    firestore_emulator = os.environ.get("FIRESTORE_EMULATOR_HOST")
    if os.environ.get("VERCEL") and (auth_emulator or firestore_emulator):
        raise RuntimeError("emulator settings are set on Vercel")  # they turn off token signature checks
    if auth_emulator and not firestore_emulator:
        raise RuntimeError("the Auth emulator is set without the Firestore emulator")  # test tokens + real data
    try:
        return firebase_admin.get_app()
    except ValueError:
        pass
    with _app_lock:
        try:
            return firebase_admin.get_app()
        except ValueError:
            pass
        project = os.environ.get("FIREBASE_PROJECT_ID", "").strip()
        options = {"projectId": project} if project else None
        if firestore_emulator:
            return firebase_admin.initialize_app(options=options)
        if os.environ.get("FIREBASE_SERVICE_ACCOUNT", "").strip():
            return firebase_admin.initialize_app(credentials.Certificate(_service_account()), options)
        return firebase_admin.initialize_app(options=options)


@functools.cache
def _firestore():
    from firebase_admin import firestore

    app = _app()  # keeps the guards against emulator settings
    if os.environ.get("FIRESTORE_EMULATOR_HOST"):
        return firestore.Client(project=app.project_id)  # anonymous credentials: the emulator needs none
    return firestore.client(app=app)


def _read_workspace_ids(_email: str):
    """Unused. Kept so older tests can patch the name. A workspace invite no longer grants engine access."""
    return []


def _read_access_doc(email: str) -> dict | None:
    """The whole access/{email} doc (role and download both live on it), or None when there is no doc. Raises on any
    Firestore error.

    `timeout` bounds one attempt; the Retry deadline bounds the whole call (the client's default retries for 300 s,
    past Vercel's 60 s limit), so an outage answers 403 in ~13 s instead of a 504."""
    from google.api_core import retry as gretry

    doc = _firestore().collection("access").document(email).get(retry=gretry.Retry(timeout=8), timeout=5)
    return doc.to_dict()  # None for a missing doc


def _read_owner_doc() -> dict | None:
    """system/owner (round 6), or None when there is no owner yet. Raises on any Firestore error. Never cached: a
    former owner must be refused on the request after the transfer completed."""
    from google.api_core import retry as gretry

    doc = _firestore().document("system/owner").get(retry=gretry.Retry(timeout=8), timeout=5)
    return doc.to_dict()


OWNER_MISMATCH = "owner_mismatch"


def _owner_access(email: str, uid: str | None) -> Access | str | None:
    """The App owner: no row, system/owner matched by uid AND email (the Next.js routes also check the Google sub).
    An owner address signing in from another uid (a re-created Google account) is not the owner: OWNER_MISMATCH, so
    the caller never asks the operator setting about it either (round 10 review; verifyUser's twin)."""
    if not uid:
        return None
    owner = _read_owner_doc()
    if not isinstance(owner, dict):
        return None
    if str(owner.get("email", "")).lower() != email:
        return None
    return OwnerAccess("superadmin", True) if owner.get("uid") == uid else OWNER_MISMATCH


def _read_operator_doc() -> dict | None:
    """system/operator (round 10, F2): the platform operator's uid pin, captured by the Next.js /api/me; None when not
    captured yet. Raises on any Firestore error. Read only for the configured operator's address."""
    from google.api_core import retry as gretry

    doc = _firestore().document("system/operator").get(retry=gretry.Retry(timeout=8), timeout=5)
    return doc.to_dict()


_ADDRESS = re.compile(r"^[a-z0-9._%+'-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$")


def operator_email(env=None) -> str | None:
    """PLATFORM_OPERATOR_EMAIL lower-cased, one exact address and not .edu (operator.ts operatorEmail); else None."""
    raw = (env if env is not None else os.environ).get("PLATFORM_OPERATOR_EMAIL") or ""
    email = raw.strip().lower()
    if len(email) > 254 or not _ADDRESS.match(email) or _is_edu(email):
        return None
    return email


def _pin(env, name: str) -> str | None:
    value = (env.get(name) or "").strip()
    return value or None


def _google_sub(claims: dict) -> str | None:
    ids = ((claims.get("firebase") or {}).get("identities") or {}).get("google.com")
    return ids[0] if isinstance(ids, list) and ids and isinstance(ids[0], str) else None


def _operator_access(email: str, claims: dict | None, env=None) -> Access | None:
    """The platform operator (round 10, F2; the twin of operator.ts operatorVerdict): the configured address, verified,
    signed in with Google, the uid pin (env, else the captured doc: 1 read, only for this address) and the Google sub
    when pinned (env, else the captured one). Not captured yet, or any mismatch: None (no access)."""
    env = env if env is not None else os.environ
    configured = operator_email(env)
    if not configured or email != configured or not isinstance(claims, dict):
        return None
    if claims.get("email_verified") is not True or (claims.get("firebase") or {}).get("sign_in_provider") != "google.com":
        return None
    uid, sub = claims.get("uid"), _google_sub(claims)
    env_uid, env_sub = _pin(env, "PLATFORM_OPERATOR_UID"), _pin(env, "PLATFORM_OPERATOR_GOOGLE_SUB")
    if env_uid:
        pin_uid, pin_sub = env_uid, env_sub
    else:
        doc = _read_operator_doc()
        if not isinstance(doc, dict) or str(doc.get("email", "")).lower() != configured or not doc.get("uid"):
            return None  # not captured yet (only the full /api/me captures): fail closed
        pin_uid, pin_sub = doc.get("uid"), env_sub or (doc.get("googleSub") or None)
    if uid != pin_uid or (pin_sub and sub != pin_sub):
        return None
    return OperatorAccess("superadmin", True)


def _is_edu(email: str) -> bool:
    domain = email.rsplit("@", 1)[-1] if "@" in email else ""
    return domain == "edu" or domain.endswith(".edu")


ACCESS_CACHE_SECONDS = 0  # found roles are not cached: a Remove must reject the next request
NO_ACCESS_SECONDS = 3
_access_cache: dict[str, tuple[float, str]] = {}  # unused; kept so older tests can still patch the name
_no_access: dict[str, float] = {}  # email -> expires at; a signed-in outsider costs one read per few seconds


class Access(NamedTuple):
    """Who the caller is to the engine: the staff role and whether they may take files away."""
    role: str
    download: bool
    owner = False  # a class attribute, not a field: Access("superadmin", True) == OwnerAccess("superadmin", True)
    operator = False  # likewise (round 10): OperatorAccess("superadmin", True) compares equal too


class OwnerAccess(Access):
    """The App owner's Access (round 6): a super admin with downloads that also says it is the owner, so the chain's
    entries carry `owner: true` and the owner's daily cap (audit_chain.py)."""
    __slots__ = ()
    owner = True


class OperatorAccess(Access):
    """The platform operator's Access (round 10, F2): a super admin with downloads that also says it is the operator,
    so the chain's entries carry role "operator" and `operator: true` (audit_chain.actor_of)."""
    __slots__ = ()
    operator = True


STAFF_ROLES = ("admin", "editor", "viewer")  # "advisor" is not here: advisors never call the engine


def _stored_role(email: str, uid: str | None = None, claims: dict | None = None) -> Access | None:
    """The role and download flag on access/{email}; with no row at all, the owner doc (round 6), then the platform
    operator (round 10); else None."""
    now = time.monotonic()
    if _no_access.get(email, 0) > now:
        return None
    row = None if "/" in email else _read_access_doc(email)  # "/" can't be in a document id
    missing = not isinstance(row, dict)
    row = row if isinstance(row, dict) else {}
    role = row.get("role")
    if role == "superadmin" and _is_edu(email):
        return Access(role, True)  # the super admin manages everyone's downloads, so never loses their own
    if role in STAFF_ROLES and _is_edu(email):
        # Only an explicit false turns downloads off: a row written before the flag existed keeps today's behaviour.
        return Access(role, row.get("download") is not False)
    if missing:
        owner = _owner_access(email, uid)  # one more read, only for an address with no row
        if isinstance(owner, Access):
            return owner
        # the owner always wins; a read only for the operator's address; and the owner's address from another uid is
        # never the operator (round 10 review)
        operator = _operator_access(email, claims) if owner != OWNER_MISMATCH else None
        if operator:
            return operator
    if email == operator_email():
        return None  # the operator's address is never remembered as "no access": a pin set in env counts at once
    if len(_no_access) >= 10_000:  # ponytail: crude memory bound; an LRU if it ever matters
        _no_access.clear()
    _no_access[email] = now + NO_ACCESS_SECONDS  # someone just added on the Access page waits a few seconds
    return None


QUOTA_MESSAGE = "Daily database limit reached; resets at midnight Pacific. Try again after the reset."


def is_quota_error(exc: BaseException) -> bool:
    """Firestore's daily (Spark) quota: google.api_core ResourceExhausted / gRPC code 8. An outage, not a bug."""
    if type(exc).__name__ == "ResourceExhausted" or getattr(exc, "code", None) == 8:
        return True
    text = str(exc)
    return "RESOURCE_EXHAUSTED" in text or "Quota exceeded" in text


def role_for(email: str | None, email_verified: bool, uid: str | None = None, claims: dict | None = None) -> Access | None:
    """A listed .edu access doc, else (no row at all) the App owner by uid + email, then (round 10) the platform
    operator by the token's claims; None = no access. Gives the row's download flag with the role. Raises AuthError
    (403) when the docs can't be read: fail closed. The exhausted daily quota is a 503 with a plain message."""
    if not email or not email_verified:
        return None
    e = email.lower()
    try:
        stored = _stored_role(e, uid, claims)
    except Exception as exc:
        print(f"cloud: access lookup failed ({type(exc).__name__}); denying", file=sys.stderr)  # type only, no email
        if is_quota_error(exc):
            raise AuthError(QUOTA_MESSAGE, 503) from exc
        raise AuthError("access could not be checked; try again in a minute", 403) from exc
    return stored


def check_email(email: str | None, email_verified: bool, uid: str | None = None,
                claims: dict | None = None) -> tuple[str, Access]:
    """Any staff role may call the engine. Gives the lower-cased email and the caller's Access, so the handler can
    refuse file downloads. Separated out so it can be tested without Firebase. `claims` (the decoded token) is only
    read for the platform operator's address (round 10: the provider and the Google sub)."""
    if not email or not email_verified:
        raise AuthError("a verified Google account is required", 403)
    access = role_for(email, email_verified, uid, claims)
    if not access:
        raise AuthError("this account doesn't have access; ask the person who manages access for this tool to add you",
                        403)
    return email.lower(), access


DOWNLOAD_MESSAGE = "Your access doesn't include downloads. Ask the program office if you need the file."


def download_refusal(op, body, download: bool) -> str | None:
    """The 403 message when this request would hand back a file the caller may not download; None when it may run.

    `school_bundle` always returns files (the CSVs it builds). `export` returns a file only when the body names one:
    an `export` with no `file` is the pre-flight check alone, and stays allowed because staff with downloads off still
    need it for the Mark-final gate."""
    if download is True:
        return None
    if op == "school_bundle":
        return DOWNLOAD_MESSAGE
    if op == "export" and isinstance(body, dict) and body.get("file") not in (None, ""):
        return DOWNLOAD_MESSAGE
    return None


_LOOPBACK = re.compile(r"(127\.0\.0\.1|localhost|\[::1\]):\d+")


def check_host(host: str | None, forwarded_host: str | None = None) -> None:
    """Emulator mode only: answer requests addressed to 127.0.0.1 / localhost, nothing else. Binding to loopback
    keeps other machines out but not a web page that rebinds its DNS name to 127.0.0.1 (its Host header gives it
    away). Through the `next dev` proxy, Host is 127.0.0.1:8000 and the browser's Host is in X-Forwarded-Host."""
    if not (os.environ.get("FIREBASE_AUTH_EMULATOR_HOST") or os.environ.get("FIRESTORE_EMULATOR_HOST")):
        return
    if not (host and _LOOPBACK.fullmatch(host)) or (forwarded_host is not None and not _LOOPBACK.fullmatch(forwarded_host)):
        raise AuthError("emulator mode answers only 127.0.0.1 / localhost", 421)


def verify_request(authorization_header: str | None) -> dict:
    """Verify the Firebase ID token from `Authorization: Bearer <token>` and the caller's role. Returns
    {"uid", "email", "role", "download"}, plus "owner": True for the App owner and (round 10) "operator": True for the
    platform operator (the chain's actor, audit_chain.py)."""
    if not authorization_header or not authorization_header.startswith("Bearer "):
        raise AuthError("sign in first")
    from firebase_admin import auth

    app = _app()  # a misconfigured server (guards above) is a 500, not "sign in again"
    try:
        # check_revoked: a user disabled or signed out everywhere in the Firebase console is refused at once, not
        # when the token expires (up to an hour). In emulator mode it also makes the emulator confirm the user
        # exists, since the emulator verifier checks no signature.
        claims = auth.verify_id_token(authorization_header.removeprefix("Bearer ").strip(), app=app, check_revoked=True)
        exp = claims.get("exp")
        if os.environ.get("FIREBASE_AUTH_EMULATOR_HOST") and not (isinstance(exp, (int, float)) and exp > time.time()):
            raise ValueError("expired emulator token")  # the emulator verifier skips the expiry check
    except Exception as exc:  # expired, revoked, disabled, unknown user, malformed, wrong project
        print(f"cloud: token rejected ({type(exc).__name__})", file=sys.stderr)  # type only: no token, no email
        raise AuthError("your sign-in expired; please sign in again") from exc
    email = claims.get("email")
    email, access = check_email(email if isinstance(email, str) else None, claims.get("email_verified") is True,
                                claims.get("uid"), claims)
    caller = {"uid": claims["uid"], "email": email, "role": access.role, "download": access.download}
    if access.owner:
        caller["owner"] = True
    elif access.operator:
        caller["operator"] = True
    return caller
