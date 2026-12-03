"use client";
// Settings › Model key (round 6 §4.1, App owner only): the key Ask uses for open questions and messy pastes, and
// an On/Off switch. Write-only: after a save only the fingerprint and who saved it when come
// back. Saving and removing confirm it's you with Google first. Replaces round 5's per-browser key panel (one way in).
// 2026-11-14: an Anthropic key (sk-ant-…) or a Groq key (gsk_…); the key's shape picks the provider, and the saved
// key's provider is shown. The same day the app's one shared key moved to the server's environment (a Groq key): a
// paste here takes over from it, the no-deploy fix for an expired one, and the On/Off switch works with no key saved
// here too, so the server's key can always be switched off from the app (the server keeps the switch alone).
import { useState, type FormEvent } from "react";
import { useApp } from "@/components/AppProvider";
import { useConfirm } from "@/components/ConfirmDialog";
import { Button, Field, Notice, Panel } from "@/components/ui";
import * as api from "@/lib/api";
import { errorText } from "@/lib/files";
import { ASK_PROVIDERS } from "@/lib/ask-providers";
import { savedLine, settingsKeyMissing } from "@/lib/owner-text";
import type { SecretsStatus } from "@/lib/types";
import s from "./page.module.css";

/** The server's key, by its provider and fingerprint (secrets.secretsStatus `server`). */
const serverKeyWords = (status: SecretsStatus): string =>
  status.server ? `the ${ASK_PROVIDERS[status.server.provider].name} key set on the server (${status.server.fp})` : "the key set on the server";
/** What Ask uses right now, by the server's answer (secrets.modelKeySource). */
function sourceWords(status: SecretsStatus): string {
  return {
    stored: "Ask is using the key saved here.",
    server: `Ask is using ${serverKeyWords(status)}. A key saved here takes over.`,
    off: "Switched off: Ask answers typed commands only, and the server's keys are not used.",
    none: "No key anywhere: Ask answers typed commands only.",
  }[status.modelSource];
}

/** The page reads the secrets status once and passes it in (2026-10-31: the SendingAccount panel that shared it went with the app's email). */
export function ModelKey({ status, onStatus, loadError }: { status: SecretsStatus | null; onStatus: (s: SecretsStatus) => void; loadError: string | null }) {
  const { refreshMe } = useApp();
  const setStatus = onStatus;
  const [key, setKey] = useState("");
  // with no key saved here, the switch is the server's (Off: the switch alone is kept, secrets.ts)
  const [enabled, setEnabled] = useState(status?.model ? status.model.enabled : status?.modelSource !== "off");
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(loadError);
  const { confirm, dialog } = useConfirm();

  async function run(name: string, fn: () => Promise<string>) {
    setBusy(name);
    setError(null);
    setNote(null);
    try {
      setNote(await fn());
      await refreshMe().catch(() => undefined); // Ask's model switch reaches the menus (/api/me answers it)
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  const saved = status?.model ?? null;
  // no key saved here, but the server's is in use or switched off: the switch alone may be saved, and since it seals
  // nothing it works without SETTINGS_KEY
  const switchOnly = !saved && (status?.modelSource === "server" || status?.modelSource === "off");
  const save = (e: FormEvent) => {
    e.preventDefault();
    void run("save", async () => {
      const body = key.trim() ? ({ kind: "model", key: key.trim(), enabled } as const) : ({ kind: "model", enabled } as const);
      const r = await api.withFreshSignIn(() => api.saveSecret(body), { confirmFirst: true });
      setStatus(r.status);
      setKey(""); // write-only
      return r.note || (enabled ? "Model key saved; Ask can use it." : "Model key saved and switched off.");
    });
  };
  const remove = async () => {
    const ok = await confirm({
      title: "Remove the model key?",
      body: !saved?.enabled
        ? "The switch stays Off: Ask answers typed commands only until it is switched on again."
        : status?.server
          ? `Ask then uses ${serverKeyWords(status)}.`
          : "Ask keeps answering typed commands without a model; open questions and messy pastes stop until a key is saved again.",
      confirmLabel: "Remove",
      danger: true,
    });
    if (!ok) return;
    void run("remove", async () => {
      const r = await api.withFreshSignIn(() => api.saveSecret({ kind: "model", action: "remove" }), { confirmFirst: true });
      setStatus(r.status);
      setKey("");
      return r.note || "Model key removed.";
    });
  };

  const changed = !!key.trim() || (saved ? saved.enabled !== enabled : switchOnly && (status?.modelSource !== "off") !== enabled);
  // a key typed is sealed with SETTINGS_KEY, and a saved key is switched On only with it; the switch alone, and a saved
  // key switched Off (2026-11-14), open and seal nothing, so Ask can always be switched off
  const needsSettingsKey = !!key.trim() || (!!saved && enabled);
  return (
    <Panel title="Model key" eyebrow="Ask · App owner and co-owners">
      <div className="stack-sm">
        <p className="small muted">
          Ask works without a model for typed commands (move, put, swap, fix a conflict). With a key, it also answers
          open questions: an Anthropic key (it starts with {ASK_PROVIDERS.anthropic.prefix}) asks {ASK_PROVIDERS.anthropic.model}, a Groq key
          (it starts with {ASK_PROVIDERS.groq.prefix}) asks {ASK_PROVIDERS.groq.model}. It is one key for the whole app, never one per person. A
          key saved here is stored encrypted, never shown again, and takes over from the key set on the server; when none is
          saved, Ask uses the server&apos;s key, if there is one. The switch below turns Ask&apos;s model off for both.
        </p>
        {status && !status.keyConfigured && <Notice tone="warn">{settingsKeyMissing("a model key", status.modelSource === "server" ? "Ask uses the key set on the server" : "the model stays off")}</Notice>}
        {saved ? (
          <p className="small">
            {saved.provider ? `${ASK_PROVIDERS[saved.provider].name} key · ` : ""}
            {savedLine(saved)} · {saved.enabled ? "On" : "Off"}
          </p>
        ) : (
          status && <p className="small muted">No model key saved here.</p>
        )}
        {status && <p className="small">{sourceWords(status)}</p>}
        <div aria-live="polite" className="stack-sm">
          {error && <Notice tone="bad">{error}</Notice>}
          {note && <Notice tone="ok">{note}</Notice>}
        </div>
        <form className={s.form} onSubmit={save} aria-label="Model key">
          <Field
            label={saved || switchOnly ? "New key (optional)" : "Key"}
            hint={saved ? "Leave empty to keep the saved key and only switch it on or off." : switchOnly ? "Leave empty to only switch the server's key on or off." : undefined}
          >
            <input type="password" autoComplete="new-password" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} disabled={!status?.keyConfigured} />
          </Field>
          <label className={s.actions}>
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} disabled={!status || (!status.keyConfigured && !switchOnly && !saved?.enabled)} />
            <span className="small">On: Ask may use the model</span>
          </label>
          <div className={s.actions}>
            <Button type="submit" variant="primary" disabled={!!busy || !status || !changed || (!saved && !key.trim() && !switchOnly) || (needsSettingsKey && !status.keyConfigured)}>
              {busy === "save" ? "Saving…" : "Save"}
            </Button>
            <Button type="button" variant="ghost" disabled={!!busy || !saved} onClick={() => void remove()}>
              {busy === "remove" ? "Removing…" : "Remove"}
            </Button>
          </div>
          <p className="tiny muted">Save and Remove open Google sign-in again, to confirm it&apos;s you.</p>
        </form>
      </div>
      {dialog}
    </Panel>
  );
}
