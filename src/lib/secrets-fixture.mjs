// Test helper (node:test only; not a *.test.mjs file). Round 6 §4.3: the model key lives in app_settings/secrets, sealed
// with SETTINGS_KEY (installTestFirestore sets a test key). This puts it in place the way Settings would.
//   seedModelKey(env);                                              // Ask's model switched on
import "./ts-resolve.mjs";

const S = await import("./secrets.ts");

function put(env, field, value) {
  const doc = { ...(env.db.read(S.SECRETS_DOC) ?? {}) };
  if (value === null) delete doc[field];
  else doc[field] = value;
  // an emptied doc goes away again, so a test's before/after snapshot sees the store as it was
  if (Object.keys(doc).length) env.db.seed(S.SECRETS_DOC, doc);
  else env.db.unseed(S.SECRETS_DOC);
  S.forgetSecrets();
}

/** Store a model key as Settings › Ask would; `enabled` false keeps it stored but off. */
export function seedModelKey(env, { key = "sk-ant-test-key-0000000000", enabled = true } = {}) {
  put(env, "model", S.sealForStore("model", { key, enabled }, "owner@example.edu", new Date().toISOString()).data);
}

export const removeModelKey = (env) => put(env, "model", null);
