"use client";
// Settings › Ownership (round 6 §2.6), shown only to the App owner and to the recipient of a pending transfer.
//   Owner: "You're the App owner." and [Transfer ownership…]: pick an eligible recipient (a .edu Admin or Super admin who
//   has signed in: the server's list, and the server re-checks everything), type the address again, optionally tick
//   other addresses of your own to remove at the same time (D3), read the plain paragraph, then confirm with Google
//   sign-in. While pending: where and when ownership moves, a live countdown (server time) and [Cancel transfer];
//   [Transfer ownership…] is disabled. A transfer the system cancelled says why.
//   Recipient: read-only (the same banner shows on every page); nothing to accept or decline (D2).
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useApp } from "@/components/AppProvider";
import { useConfirm } from "@/components/ConfirmDialog";
import { Countdown } from "@/components/Countdown";
import { Button, Field, Notice, Panel } from "@/components/ui";
import * as api from "@/lib/api";
import { errorText } from "@/lib/files";
import {
  ownershipMoves,
  recipientBanner,
  systemCancelledText,
  transferExplainer,
  transferScheduled,
  YOU_ARE_OWNER,
} from "@/lib/owner-text";
import type { OwnerTransferAnswer, StaffPerson, TransferCandidate } from "@/lib/types";
import dlg from "../results/shared.module.css";
import s from "./page.module.css";

const ROLE_WORD = { superadmin: "Super admin", admin: "Admin" } as const;
const fold = (v: string) => v.trim().toLowerCase();

export function OwnershipCard() {
  const { owner, ownerTransfer, serverOffsetMs, refreshMe, staff, user } = useApp();
  const [data, setData] = useState<OwnerTransferAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const { confirm, dialog } = useConfirm();

  // reload when /api/me says the transfer moved (initiated here or in another tab, cancelled, or completed), and after
  // this card's own initiate or cancel
  const [reloads, setReloads] = useState(0);
  const load = useCallback(async () => setReloads((n) => n + 1), []);
  const transferKey = `${owner}|${ownerTransfer?.id ?? ""}|${ownerTransfer?.effectiveAt ?? ""}`;
  useEffect(() => {
    let live = true;
    api.getOwnerTransfer().then(
      (r) => {
        if (!live) return;
        setData(r);
        setError(null);
      },
      (e) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [transferKey, reloads]);

  const t = data?.transfer ?? null;
  const pending = t?.status === "pending" ? t : null;

  if (!owner) {
    // the recipient: read-only; the server answers 403 to anyone else, and the card isn't shown to them at all
    const shown = pending ?? (ownerTransfer ? { from: ownerTransfer.from, effectiveAt: ownerTransfer.effectiveAt } : null);
    if (!shown) return null;
    return (
      <Panel id="ownership" title="Ownership" eyebrow="App ownership is being handed to you">
        <div className="stack-sm">
          <Notice tone="info" title={recipientBanner(shown.from, shown.effectiveAt)}>
            Time left: <Countdown until={shown.effectiveAt} offsetMs={serverOffsetMs} />
          </Notice>
          <p className="small muted">
            There is nothing to accept or decline. When it happens you become the App owner: Settings › System and
            Ownership, permanent deletes, and every workspace and term {shown.from} could open.
          </p>
          {error && <Notice tone="bad">{error}</Notice>}
        </div>
      </Panel>
    );
  }

  const cancel = async () => {
    if (!pending) return;
    const ok = await confirm({
      title: "Cancel the transfer?",
      body: `Ownership stays with you, and ${pending.to} keeps their current access.`,
      confirmLabel: "Cancel transfer",
      cancelLabel: "Keep it",
    });
    if (!ok) return;
    setBusy("cancel");
    setError(null);
    setNote(null);
    try {
      await api.postOwnerTransfer({ action: "cancel", id: pending.id });
      setNote(`The transfer to ${pending.to} is cancelled. You're still the App owner.`);
      await refreshMe();
      await load();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const cancelledText = t ? systemCancelledText(t) : null;
  const candidates = data?.owner ? data.candidates : [];
  return (
    <Panel id="ownership" title="Ownership" eyebrow="App owner · one account holds the app" accent={!!pending}>
      <div className="stack-sm">
        <p>{YOU_ARE_OWNER}</p>
        <p className="small muted">
          The App owner can do everything a super admin can, plus Settings › System, Ownership and permanent deletes.
          Handing the app over moves all of that, and every workspace and term you can open, to one Admin or Super admin
          with a .edu Google account who has signed in here before.
        </p>
        {pending && (
          <Notice
            tone="warn"
            title={ownershipMoves(pending.to, pending.effectiveAt)}
            actions={
              <Button size="sm" variant="danger" disabled={!!busy} onClick={() => void cancel()}>
                {busy === "cancel" ? "Cancelling…" : "Cancel transfer"}
              </Button>
            }
          >
            Time left: <Countdown until={pending.effectiveAt} offsetMs={serverOffsetMs} />. After that you lose all access and
            can&apos;t sign in.
            {pending.alsoRemove.length > 0 && ` These addresses are removed at the same time: ${pending.alsoRemove.join(", ")}.`}
          </Notice>
        )}
        {!pending && cancelledText && <Notice tone="warn">{cancelledText}</Notice>}
        <div aria-live="polite" className="stack-sm">
          {error && <Notice tone="bad">{error}</Notice>}
          {note && <Notice tone="ok">{note}</Notice>}
        </div>
        <div className="cluster">
          <Button
            variant="secondary"
            disabled={!!pending || !!busy || !data}
            title={pending ? "A transfer is already pending. Cancel it first." : undefined}
            onClick={() => setOpen(true)}
          >
            Transfer ownership…
          </Button>
        </div>
      </div>
      <TransferDialog
        open={open}
        candidates={candidates}
        staff={staff}
        ownEmail={user.email ?? ""}
        onClose={() => setOpen(false)}
        onDone={async (effectiveAt) => {
          setOpen(false);
          setNote(transferScheduled(effectiveAt));
          setError(null);
          await refreshMe().catch(() => undefined);
          await load();
        }}
      />
      {dialog}
    </Panel>
  );
}

function TransferDialog({
  open,
  candidates,
  staff,
  ownEmail,
  onClose,
  onDone,
}: {
  open: boolean;
  candidates: TransferCandidate[];
  staff: StaffPerson[];
  ownEmail: string;
  onClose: () => void;
  onDone: (effectiveAt: string) => Promise<void>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (open && d && !d.open) d.showModal();
    if (!open && d?.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className={dlg.dialog} onClose={onClose} aria-labelledby="transfer-title">
      <div className="stack-sm">
        <h2 id="transfer-title" className={dlg.dialogTitle}>
          Transfer ownership
        </h2>
        {open && <TransferForm candidates={candidates} staff={staff} ownEmail={ownEmail} onClose={onClose} onDone={onDone} />}
      </div>
    </dialog>
  );
}

function TransferForm({
  candidates,
  staff,
  ownEmail,
  onClose,
  onDone,
}: {
  candidates: TransferCandidate[];
  staff: StaffPerson[];
  ownEmail: string;
  onClose: () => void;
  onDone: (effectiveAt: string) => Promise<void>;
}) {
  const [to, setTo] = useState("");
  const [again, setAgain] = useState("");
  const [remove, setRemove] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const typedOk = !!to && fold(again) === to;
  // every staff row except the recipient (and the owner, who has no row), unticked (D3)
  const removable = staff.filter((p) => p.email && p.email !== to && p.email !== fold(ownEmail) && p.role !== "advisor");

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!typedOk) return;
    setBusy(true);
    setError(null);
    try {
      const { transfer } = await api.withFreshSignIn(
        () => api.postOwnerTransfer({ action: "initiate", toEmail: to, toEmailConfirm: fold(again), alsoRemove: remove.filter((x) => x !== to) }),
        { confirmFirst: true },
      );
      await onDone(transfer.effectiveAt);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="stack-sm" onSubmit={(e) => void submit(e)} aria-label="Transfer ownership">
      {candidates.length ? (
        <Field label="New App owner" hint="Only .edu Admins and Super admins who have signed in here before can receive ownership.">
          <select
            required
            value={to}
            onChange={(e) => {
              setTo(e.target.value);
              setRemove((cur) => cur.filter((x) => x !== e.target.value));
            }}
            autoFocus
          >
            <option value="">Choose someone…</option>
            {candidates.map((c) => (
              <option key={c.email} value={c.email}>
                {c.name ? `${c.name} (${c.email})` : c.email} · {ROLE_WORD[c.role as keyof typeof ROLE_WORD] ?? c.role}
              </option>
            ))}
          </select>
        </Field>
      ) : (
        <Notice tone="warn">
          Nobody can receive ownership yet. The new App owner must be an Admin or Super admin on the Access page, with a
          .edu Google account, who has signed in to this app at least once.
        </Notice>
      )}
      <Field label="Type the address again to confirm" error={again && to && !typedOk ? "The two addresses don't match." : undefined}>
        <input type="email" autoComplete="off" spellCheck={false} value={again} disabled={!to} onChange={(e) => setAgain(e.target.value)} />
      </Field>
      {removable.length > 0 && (
        <fieldset className={s.fieldset}>
          <legend className="field-label">Also remove these addresses of mine</legend>
          <p className="field-hint">Optional: tick only your own other addresses. They lose access when ownership moves.</p>
          <div className={s.checks}>
            {removable.map((p) => (
              <label key={p.email} className={s.check}>
                <input
                  type="checkbox"
                  checked={remove.includes(p.email)}
                  onChange={(e) => setRemove((cur) => (e.target.checked ? [...cur, p.email] : cur.filter((x) => x !== p.email)))}
                />
                <span className="mono small">{p.email}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <Notice tone="warn">{transferExplainer(to || "the person you choose")}</Notice>
      <p className="small muted">Confirming opens Google sign-in again, to confirm it&apos;s you.</p>
      {error && <Notice tone="bad">{error}</Notice>}
      <div className="cluster">
        <Button type="button" className="push" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" variant="danger" disabled={busy || !typedOk}>
          {busy ? "Waiting for Google…" : "Confirm: sign in again with Google"}
        </Button>
      </div>
    </form>
  );
}
