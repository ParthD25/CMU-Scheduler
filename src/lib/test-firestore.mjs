// Test helper (node:test only; not a *.test.mjs file, so the test glob never runs it on its own). A small in-memory
// Firestore with the parts the app's server code uses (docs, subcollections, equality / range filters, orderBy, limit,
// startAfter, count, transactions, batches, getAll, serverTimestamp, increment, arrayUnion / arrayRemove) plus a token checker and the Auth calls that revoke a
// person's sessions, installed through the NODE_ENV=test seam in firebaseAdmin.ts. Lets tests call the real Next route
// handlers and prove what the server refuses.
//   const env = installTestFirestore();         // before importing anything that uses firebaseAdmin
//   env.seed("access/ann@school.edu", {...});   env.token("ann@school.edu") → "Bearer …" header value
import { FieldValue, Timestamp } from "firebase-admin/firestore";

let autoN = 0;
/** 20 alphanumeric characters, like Firestore's auto ids (checkId accepts them). */
const autoId = () => `T${String(++autoN).padStart(19, "0")}`;

const isPlain = (v) => v !== null && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype;
const SERVER_TS = FieldValue.serverTimestamp();

const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Like the Admin SDK without ignoreUndefinedProperties (the app never sets it): an undefined value anywhere in a
 *  write, top level or nested, is an error naming the field, so a test fails where production would. `cur` is the
 *  value already stored at the same place, for the transforms (increment, arrayUnion, arrayRemove). */
function resolveValue(v, field = "(value)", cur = undefined) {
  if (v instanceof FieldValue) {
    if (v.isEqual(SERVER_TS)) return Timestamp.now();
    if (typeof v.operand === "number") return (typeof cur === "number" ? cur : 0) + v.operand; // increment
    if (Array.isArray(v.elements) && v.constructor.name === "ArrayUnionTransform") {
      const out = Array.isArray(cur) ? clone(cur) : [];
      for (const e of v.elements) if (!out.some((x) => sameValue(x, e))) out.push(e);
      return out;
    }
    if (Array.isArray(v.elements) && v.constructor.name === "ArrayRemoveTransform") {
      return (Array.isArray(cur) ? clone(cur) : []).filter((x) => !v.elements.some((e) => sameValue(x, e)));
    }
    throw new Error("test-firestore: unsupported FieldValue");
  }
  if (Array.isArray(v)) return v.map((x, i) => resolveValue(x, `${field}[${i}]`));
  if (isPlain(v)) {
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [k, resolveValue(x, field === "(value)" ? k : `${field}.${k}`, isPlain(cur) ? cur[k] : undefined)]),
    );
  }
  if (v === undefined) throw new Error(`test-firestore: Cannot use "undefined" as a Firestore value (found in field "${field}")`);
  return v;
}
const clone = (v) => {
  if (Array.isArray(v)) return v.map(clone);
  if (isPlain(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)]));
  return v; // Timestamp, Buffer, primitives
};
function deepMerge(base, patch) {
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) out[k] = isPlain(v) && isPlain(out[k]) ? deepMerge(out[k], v) : v;
  return out;
}
const getPath = (data, path) => path.split(".").reduce((o, k) => (o && typeof o === "object" ? o[k] : undefined), data);
const cmpVal = (a, b) => {
  const x = a instanceof Timestamp ? a.toMillis() : a;
  const y = b instanceof Timestamp ? b.toMillis() : b;
  if (x === y) return 0;
  if (x === undefined || x === null) return -1;
  if (y === undefined || y === null) return 1;
  return x < y ? -1 : 1;
};

class Snap {
  constructor(ref, data) {
    this.ref = ref;
    this.id = ref.id;
    this._data = data === undefined ? undefined : clone(data);
    this.exists = data !== undefined;
    this.createTime = this.updateTime = this.readTime = Timestamp.now();
  }
  data() {
    return this._data === undefined ? undefined : clone(this._data);
  }
  get(field) {
    if (field === "__name__" || (field && typeof field === "object" && field.formattedName === "__name__")) return this.id; // orderBy the doc id
    return this._data === undefined ? undefined : clone(getPath(this._data, field));
  }
}

class QSnap {
  constructor(docs) {
    this.docs = docs;
    this.size = docs.length;
    this.empty = docs.length === 0;
  }
  forEach(fn) {
    this.docs.forEach(fn);
  }
}

class Query {
  constructor(db, path, filters = [], orders = [], lim = null, after = null) {
    Object.assign(this, { db, path, filters, orders, lim, after });
  }
  _with(patch) {
    return Object.assign(new Query(this.db, this.path, this.filters, this.orders, this.lim, this.after), patch);
  }
  where(field, op, value) {
    return this._with({ filters: [...this.filters, { field, op, value }] });
  }
  orderBy(field, dir = "asc") {
    return this._with({ orders: [...this.orders, { field, dir }] });
  }
  limit(n) {
    return this._with({ lim: n });
  }
  select() {
    return this;
  }
  startAfter(snap) {
    return this._with({ after: snap });
  }
  _run() {
    // Firestore's base order is the document id (orderBy fields sort on top of it, ties by id), not insertion order
    let docs = this.db
      ._children(this.path)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([id, data]) => new Snap(new DocRef(this.db, `${this.path}/${id}`), data));
    for (const f of this.filters) {
      docs = docs.filter((d) => {
        const v = d.get(f.field);
        switch (f.op) {
          case "==":
            return cmpVal(v, f.value) === 0 && v !== undefined;
          case "!=":
            return v !== undefined && cmpVal(v, f.value) !== 0;
          case ">":
            return v !== undefined && cmpVal(v, f.value) > 0;
          case ">=":
            return v !== undefined && cmpVal(v, f.value) >= 0;
          case "<":
            return v !== undefined && cmpVal(v, f.value) < 0;
          case "<=":
            return v !== undefined && cmpVal(v, f.value) <= 0;
          case "in":
            return f.value.some((x) => cmpVal(v, x) === 0);
          case "array-contains":
            return Array.isArray(v) && v.some((x) => cmpVal(x, f.value) === 0);
          default:
            throw new Error(`test-firestore: unsupported operator ${f.op}`);
        }
      });
    }
    for (const o of [...this.orders].reverse()) {
      docs = docs.filter((d) => d.get(o.field) !== undefined); // Firestore drops docs without the orderBy field
      docs.sort((a, b) => (o.dir === "desc" ? -1 : 1) * cmpVal(a.get(o.field), b.get(o.field)));
    }
    if (this.after) {
      if (typeof this.after === "string") docs = docs.filter((d) => d.id > this.after); // a doc id cursor (orderBy __name__)
      else {
        const i = docs.findIndex((d) => d.id === this.after.id);
        docs = i >= 0 ? docs.slice(i + 1) : docs;
      }
    }
    if (this.lim !== null) docs = docs.slice(0, this.lim);
    return new QSnap(docs);
  }
  async get() {
    const snap = this._run();
    this.db.reads += Math.max(1, snap.size); // billed like Firestore: one read per document returned, at least one
    return snap;
  }
  /** An aggregation count (`query.count().get()` → `.data().count`), billed like Firestore: one read per 1,000 index
   *  entries counted, at least one (security T1.7: the backup's read estimate). */
  count() {
    return {
      get: async () => {
        const n = this._run().size;
        this.db.reads += Math.max(1, Math.ceil(n / 1000));
        return { data: () => ({ count: n }) };
      },
    };
  }
}

class CollRef extends Query {
  constructor(db, path) {
    super(db, path);
    this.id = path.split("/").pop();
  }
  doc(id) {
    return new DocRef(this.db, `${this.path}/${id ?? autoId()}`);
  }
  async add(data) {
    const ref = this.doc();
    await ref.set(data);
    return ref;
  }
  async listDocuments() {
    // like Firestore's, it also names a missing doc that only has subcollections (round 9 review: workspaces/{ws} of
    // advisor_activity)
    const depth = this.path.split("/").length;
    const ids = new Set();
    for (const path of this.db.docs.keys()) {
      const parts = path.split("/");
      if (path.startsWith(`${this.path}/`) && parts.length > depth) ids.add(parts[depth]);
    }
    return [...ids].sort().map((id) => this.doc(id));
  }
}

class DocRef {
  constructor(db, path) {
    this.db = db;
    this.path = path;
    this.id = path.split("/").pop();
  }
  collection(name) {
    return new CollRef(this.db, `${this.path}/${name}`);
  }
  get parent() {
    return new CollRef(this.db, this.path.split("/").slice(0, -1).join("/"));
  }
  async get() {
    this.db.reads += 1;
    return new Snap(this, this.db.docs.get(this.path));
  }
  async set(data, opts) {
    this.db._write(this.path, "set", data, opts);
  }
  async update(data) {
    this.db._write(this.path, "update", data);
  }
  async create(data) {
    this.db._write(this.path, "create", data);
  }
  async delete() {
    this.db._write(this.path, "delete");
  }
}

class Writer {
  constructor(db) {
    this.db = db;
    this.ops = [];
  }
  set(ref, data, opts) {
    this.ops.push([ref.path, "set", data, opts]);
    return this;
  }
  update(ref, data) {
    this.ops.push([ref.path, "update", data]);
    return this;
  }
  create(ref, data) {
    this.ops.push([ref.path, "create", data]);
    return this;
  }
  delete(ref) {
    this.ops.push([ref.path, "delete"]);
    return this;
  }
  _commit() {
    // all or nothing: check every create/update first
    for (const [path, op] of this.ops) {
      if (op === "create" && this.db.docs.has(path)) throw Object.assign(new Error("ALREADY_EXISTS"), { code: 6 });
      if (op === "update" && !this.db.docs.has(path) && !this.ops.some(([p, o]) => p === path && (o === "set" || o === "create"))) {
        throw Object.assign(new Error("NOT_FOUND"), { code: 5 });
      }
    }
    // ...and, as Firestore commits, nothing lands when any write of the commit fails (a test's _write hook that throws
    // for one path, like the chain's head, leaves the other docs of that transaction or batch untouched; round 6 §3.9)
    const before = new Map(this.db.docs);
    const writes = this.db.writes;
    try {
      for (const [path, op, data, opts] of this.ops) this.db._write(path, op, data, opts);
    } catch (err) {
      this.db.docs = before;
      this.db.writes = writes;
      throw err;
    }
  }
}

class Batch extends Writer {
  async commit() {
    this._commit();
    return [];
  }
}

const READ_AFTER_WRITE = "Firestore transactions require all reads to be executed before all writes.";
const TX_ATTEMPTS = 5;

/** Like Firestore's optimistic concurrency: a transaction remembers the version of every document it read (a missing
 *  one included); if another write lands on any of them before the commit, the commit is refused and the callback runs
 *  again on a fresh Tx (up to 5 attempts, then ABORTED, code 10). So two requests racing on the same documents
 *  (Promise.all in a test) end as they would in production: one commits, the other re-reads what it committed. */
class Tx extends Writer {
  constructor(db) {
    super(db);
    this.readVersions = new Map(); // path -> the write version seen
  }
  _saw(snap) {
    this.readVersions.set(snap.ref.path, this.db.versions.get(snap.ref.path) ?? 0);
  }
  async get(refOrQuery) {
    if (this.ops.length) throw new Error(`test-firestore: ${READ_AFTER_WRITE}`);
    const snap = await refOrQuery.get();
    if (snap instanceof Snap) this._saw(snap);
    else snap.docs.forEach((d) => this._saw(d));
    return snap;
  }
  async getAll(...refs) {
    if (this.ops.length) throw new Error(`test-firestore: ${READ_AFTER_WRITE}`);
    return Promise.all(refs.map((r) => this.get(r)));
  }
  _conflicted() {
    for (const [path, v] of this.readVersions) if ((this.db.versions.get(path) ?? 0) !== v) return path;
    return null;
  }
}

export class TestFirestore {
  constructor() {
    this.docs = new Map();
    this.versions = new Map(); // path -> how many writes have landed on it (the transaction conflict check)
    this.reads = 0;
    this.writes = 0;
    /** Transaction attempts refused because a document they read changed under them (then re-run). */
    this.aborts = 0;
  }
  collection(name) {
    return new CollRef(this, name);
  }
  doc(path) {
    return new DocRef(this, path);
  }
  batch() {
    return new Batch(this);
  }
  /** `_abortTimes(n)` (round 8): the next n runTransaction calls end the way the Admin SDK's do when a transaction
   *  loses to other writers past its own five attempts: the callback runs once, its writes are dropped, and ABORTED
   *  (code 10) escapes. Only the outer retry in firebaseAdmin (installContentionRetry, which adminDb puts on this
   *  class) makes the call after that commit, so a test can prove that a filing and an edit racing on the chain head
   *  both land, and that the round after the last one still answers "busy". */
  _abortTimes(n) {
    this._abortsLeft = n;
  }
  /** `_abortOnce` (a test sets it): the next transaction's first attempt runs and its writes are dropped, the hook
   *  runs (another request committing in between), then the callback runs again, as Firestore does after an aborted
   *  commit. So a callback that keeps state from an earlier attempt is caught. Without it, a commit is still refused
   *  and the callback re-run when a document the attempt read was written by someone else in the meantime (two
   *  requests racing through Promise.all), as Firestore's optimistic concurrency does. */
  async runTransaction(fn) {
    if (this._abortsLeft > 0) {
      this._abortsLeft -= 1;
      await fn(new Tx(this)); // lost past the SDK's attempts: never committed
      this.aborts += 1;
      throw Object.assign(new Error("10 ABORTED: Too much contention on these documents. Please try again."), { code: 10 });
    }
    const between = this._abortOnce;
    this._abortOnce = null;
    if (between) {
      await fn(new Tx(this)); // aborted: never committed
      await between();
    }
    for (let attempt = 1; ; attempt++) {
      const tx = new Tx(this);
      const out = await fn(tx);
      const changed = tx._conflicted();
      if (changed === null) {
        tx._commit();
        return out;
      }
      this.aborts += 1;
      if (attempt >= TX_ATTEMPTS) throw Object.assign(new Error(`ABORTED: too much contention on ${changed}`), { code: 10 });
    }
  }
  async getAll(...refs) {
    return Promise.all(refs.map((r) => r.get()));
  }
  _children(collPath) {
    const depth = collPath.split("/").length + 1;
    const out = [];
    for (const [path, data] of this.docs) {
      if (path.startsWith(`${collPath}/`) && path.split("/").length === depth) out.push([path.split("/").pop(), data]);
    }
    return out;
  }
  _write(path, op, data, opts) {
    this.writes += 1;
    this.versions.set(path, (this.versions.get(path) ?? 0) + 1);
    const cur = this.docs.get(path);
    if (op === "delete") {
      this.docs.delete(path);
      return;
    }
    // transforms see what is stored: the whole doc for update and set-merge, nothing for create and a plain set
    const value = resolveValue(data, "(value)", op === "update" || opts?.merge ? cur : undefined);
    if (op === "create") {
      if (cur !== undefined) throw Object.assign(new Error("ALREADY_EXISTS"), { code: 6 });
      this.docs.set(path, value);
    } else if (op === "update") {
      if (cur === undefined) throw Object.assign(new Error("NOT_FOUND"), { code: 5 });
      this.docs.set(path, { ...cur, ...value });
    } else {
      this.docs.set(path, opts?.merge && cur ? deepMerge(cur, value) : value);
    }
  }
  /** Put a doc in place ("access/ann@school.edu"), timestamps and Buffers as given. Counts as a write for the
   *  transaction conflict check (a console edit under a running transaction), never for `writes`. */
  seed(path, data) {
    this.versions.set(path, (this.versions.get(path) ?? 0) + 1);
    this.docs.set(path, resolveValue(data));
    globalThis.__schedulerForgetAuth?.(path); // PR Q: firebaseAdmin's per-instance auth cache answers from the seed
  }
  /** Remove a doc as a console edit would (no transaction, not counted in `writes`). */
  unseed(path) {
    this.versions.set(path, (this.versions.get(path) ?? 0) + 1);
    this.docs.delete(path);
    globalThis.__schedulerForgetAuth?.(path);
  }
  read(path) {
    return clone(this.docs.get(path));
  }
  list(collPath) {
    return this._children(collPath).map(([id, data]) => ({ id, ...clone(data) }));
  }
}

/** Install the in-memory Firestore, a token checker and the Auth calls revokeSessions makes. env.token(email) signs the
 *  address in: it now has a Firebase account, and every call is a new ID token ("Bearer test:<email>:t<n>", n counting
 *  up like auth_time). Revoking a uid refuses every token issued up to then with auth/id-token-revoked, as
 *  verifyIdToken(token, true) does; a hand-written "test:<email>" or "test:<email>:unverified" counts as issued first.
 *  env.auth is the live object, so a test can replace one of its calls to make it fail. */
export function installTestFirestore() {
  process.env.NODE_ENV = "test";
  delete process.env.SUPER_ADMIN_EMAILS;
  delete process.env.BOOTSTRAP_OWNER_EMAIL;
  delete process.env.FIRESTORE_EMULATOR_HOST;
  delete process.env.FIREBASE_AUTH_EMULATOR_HOST;
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.GROQ_API_KEY; // 2026-11-14: a developer's own server keys never reach a test
  delete process.env.SMTP_URL;
  delete process.env.RESEND_API_KEY;
  delete process.env.VERCEL;
  process.env.SIGNIN_AUDIT_KEY = "test-only-key"; // denied sign-ins are recorded (audit_signin), as in production
  // the chain's signing key (round 6 §3.3) and the device cookie key (§3.2): any value, test only
  process.env.AUDIT_HMAC_KEYS = "t1:" + "ab".repeat(32);
  process.env.DEVICE_KEY = "test-only-device-key";
  process.env.SETTINGS_KEY = "cd".repeat(32);
  const db = new TestFirestore();
  let issued = 0; // ID tokens handed out so far
  const signIns = new Map(); // address -> auth_time (seconds) of its current sign-in
  const accounts = new Map(); // address -> the Firebase Auth user as getUserByEmail answers (signed in at least once)
  const revokedUpTo = new Map(); // uid -> the last token number revoked (the Admin SDK's tokensValidAfterTime)
  const uidOverride = new Map(); // address -> a uid other than the default (an account deleted and re-created)
  const uidOf = (email) => uidOverride.get(email) ?? `uid-${email}`;
  let clockMs = null; // the fake server clock (null: the real one)
  const nowMs = () => clockMs ?? Date.now();
  // round 10 (F3): what a route left for after its answer (next/server after(), which needs a Next request: the error
  // log's write), held until the test runs it with env.runAfter()
  const afterTasks = [];
  const auth = {
    async getUserByEmail(email) {
      const user = accounts.get(email);
      if (!user) throw Object.assign(new Error("no user"), { code: "auth/user-not-found" });
      return { ...user, uid: uidOf(email) };
    },
    async revokeRefreshTokens(uid) {
      revokedUpTo.set(uid, issued);
    },
  };
  const defaultUser = (email) => ({
    uid: uidOf(email),
    email,
    emailVerified: true,
    providerData: [{ providerId: "google.com", uid: `sub-${email}` }],
    metadata: { lastSignInTime: new Date(nowMs()).toUTCString(), creationTime: new Date(nowMs()).toUTCString() },
  });
  globalThis.__schedulerTestHooks = {
    db,
    auth,
    now: nowMs,
    // 2026-11-14: where ask-model.ts sends Groq calls in a test: a local port nothing listens on, unless a test points
    // it at its stand-in, so no test can reach Groq with a gsk_ key
    groqBaseUrl: "http://127.0.0.1:9/openai/v1",
    after: (task) => void afterTasks.push(task),
    async verifyIdToken(token) {
      // "test:<email>[:unverified][:t<n>][:a<auth_time seconds>][:p<provider>]"
      const m = /^test:([^:]+)(:unverified)?(?::t(\d+))?(?::a(\d+))?(?::p([a-z.]+))?$/.exec(token);
      if (!m) throw Object.assign(new Error("bad token"), { code: "auth/argument-error" });
      const email = m[1];
      const uid = uidOf(email);
      if (Number(m[3] ?? 0) <= (revokedUpTo.get(uid) ?? -1)) {
        throw Object.assign(new Error("revoked"), { code: "auth/id-token-revoked" });
      }
      const provider = m[5] ?? "google.com";
      const authTime = m[4] !== undefined ? Number(m[4]) : Math.floor(nowMs() / 1000);
      return {
        uid,
        sub: uid,
        email,
        email_verified: !m[2],
        auth_time: authTime,
        iat: authTime,
        firebase: { sign_in_provider: provider, identities: provider === "google.com" ? { "google.com": [`sub-${email}`] } : {} },
      };
    },
  };
  return {
    db,
    auth,
    seed: (path, data) => db.seed(path, data),
    /** A fresh ID token for the address (it now has a Firebase account). auth_time is the address's sign-in: the moment
     *  of its first token, until env.signInAgain or a move of env.clock starts a new one (a refreshed token keeps its
     *  sign-in's auth_time, as Firebase does; PR Q's auth cache compares them), or `opts.authTime`. */
    token: (email, opts = {}) => {
      if (!accounts.has(email)) accounts.set(email, defaultUser(email));
      if (!signIns.has(email)) signIns.set(email, Math.floor(nowMs() / 1000));
      const parts = [`test:${email}`];
      if (opts.unverified) parts.push("unverified");
      parts.push(`t${++issued}`);
      parts.push(`a${opts.authTime ?? signIns.get(email)}`);
      if (opts.provider) parts.push(`p${opts.provider}`);
      return `Bearer ${parts.join(":")}`;
    },
    /** Shape the Firebase Auth user getUserByEmail answers for an address (eligibility tests): fields override the
     *  defaults; `null` removes the account. */
    authUser: (email, fields) => {
      if (fields === null) accounts.delete(email);
      else accounts.set(email, { ...(accounts.get(email) ?? defaultUser(email)), ...fields });
    },
    /** A Google account deleted and re-created: the same address now carries a new uid (and Google sub). */
    recreateAccount: (email) => {
      uidOverride.set(email, `uid2-${email}-${randomSuffix()}`);
      accounts.set(email, defaultUser(email));
    },
    uidOf,
    /** The address signs in again (auth_time = `atS` seconds, now by default): later tokens carry it. */
    signInAgain: (email, atS = Math.floor(nowMs() / 1000)) => void signIns.set(email, atS),
    /** Round 10 (F3): run what the routes left for after their answers (the error log's writes), in order, those they
     *  leave meanwhile included; the number run. */
    runAfter: async () => {
      let n = 0;
      while (afterTasks.length) {
        await afterTasks.shift()();
        n += 1;
      }
      return n;
    },
    /** The fake server clock: set it, move it, or null to use the real one. Moving it stands for time passing between
     *  sessions: everyone's next token is a new sign-in at the new time (a fresh auth_time). */
    clock: {
      set: (ms) => {
        clockMs = ms;
        signIns.clear();
      },
      advance: (ms) => {
        clockMs = nowMs() + ms;
        signIns.clear();
      },
      now: nowMs,
    },
  };
}

let suffix = 0;
const randomSuffix = () => String(++suffix);
