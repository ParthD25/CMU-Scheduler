"use client";
// Round 2 H (2026-10-31): the copies an older build left on this device, for terms the signed-in account can open,
// that could not be verified against their term (legacy-copies.ts). They are never used; the person copies each
// somewhere safe or discards it. Copies this tab adopted are left out: Export's own note asks to confirm those were
// saved. Copies of terms not in the account's list are never shown (round 2 H review).
import { Copy, Trash2 } from "lucide-react";
import { useState } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import { Button, Notice } from "@/components/ui";
import { discardLegacyCopy, legacyCopies, type LegacyCopy } from "@/lib/legacy-copies";
import { adoptedLegacySecret } from "@/lib/term-secret";

/** `terms`: the account's own term list (the terms the server let it open). */
export function LegacyCopiesNotice({ terms }: { terms: readonly { id: string; name: string }[] }) {
  const { confirm, dialog } = useConfirm();
  const [, setTick] = useState(0);
  const [copied, setCopied] = useState<string | null>(null);
  const items = legacyCopies(terms.map((t) => t.id)).filter((c) => !adoptedLegacySecret(c.termId));
  if (!items.length) return dialog;
  const name = (termId: string) => terms.find((t) => t.id === termId)?.name ?? termId;
  const label = (c: LegacyCopy) => `${c.kind === "secret" ? "Term secret" : "Original Andrew ID list"} for ${name(c.termId)}`;
  const keyOf = (c: LegacyCopy) => `${c.shared ? "shared" : "mine"}:${c.kind}:${c.termId}`;
  const discard = async (c: LegacyCopy) => {
    const ok = await confirm({
      title: "Discard this copy?",
      body: `${label(c)} is removed from this device. If it is the only copy, pseudonymised IDs from that term can no longer be matched. Copy it first if you may need it.`,
      confirmLabel: "Discard",
      danger: true,
    });
    if (!ok) return;
    discardLegacyCopy(c);
    setTick((n) => n + 1);
  };
  return (
    <>
      {dialog}
      <Notice tone="warn" title="Copies from an older version">
        This browser kept these from an older version, for terms you can open. They don&apos;t match their term&apos;s
        secret check (or the term has none), so they aren&apos;t used. Copy each one somewhere safe, or discard it.
        <ul className="stack-sm">
          {items.map((c) => (
            <li key={keyOf(c)} className="cluster">
              <span className="small">{label(c)}</span>
              <Button
                type="button"
                size="sm"
                icon={Copy}
                onClick={() =>
                  void navigator.clipboard.writeText(c.value).then(() => setCopied(keyOf(c)))
                }
              >
                {copied === keyOf(c) ? "Copied" : "Copy"}
              </Button>
              <Button type="button" size="sm" variant="ghost" icon={Trash2} onClick={() => void discard(c)}>
                Discard
              </Button>
            </li>
          ))}
        </ul>
      </Notice>
    </>
  );
}
