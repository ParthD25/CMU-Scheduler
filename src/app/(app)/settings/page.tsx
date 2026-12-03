"use client";
// Settings: the advisor addresses Export's message uses; round 6 adds, for the App owner only, Ownership (handing the
// app over), the model key for Ask, and System (server settings by name, the activity record's integrity). A pending
// recipient sees the Ownership card read-only; everyone else sees none of the owner sections.
// Round 9: co-owners (ownerPowers) see the model key and System too; Ownership stays the owner's.
// Round 10 (O2): so does the platform operator (ownerPowers, never `owner`); the header says which.
// The Bring-your-own-key panel is gone: the model key is the owner's, stored encrypted on the server (one way).
// Round 9 (C5): the Advisor addresses form (AdvisorEmails.tsx) saves as you type; the model key keeps its explicit Save
// and stays write-only. The app sends no email (owner decision, 2026-10-29): the sending account and the email settings
// panels are gone.

import { useEffect, useState } from "react";
import { useApp } from "@/components/AppProvider";
import { BackupModelCard } from "@/components/BackupModel";
import { PageHeader } from "@/components/PageHeader";
import { Notice, Panel } from "@/components/ui";
import * as api from "@/lib/api";
import { errorText } from "@/lib/files";
import type { SecretsStatus } from "@/lib/types";
import { AdvisorEmailsForm } from "./AdvisorEmails";
import { ModelKey } from "./ModelKey";
import { OwnershipCard } from "./OwnershipCard";
import { SystemPanel } from "./SystemPanel";

export default function SettingsPage() {
  const { term, role, owner, operator, ownerPowers, ownerTransfer } = useApp();
  const canEdit = role === "admin" || role === "superadmin";
  const programs = term?.programs ?? [];
  // the owner's model key panel reads the secrets status once (fingerprints only)
  const [secrets, setSecrets] = useState<SecretsStatus | null>(null);
  const [secretsError, setSecretsError] = useState<string | null>(null);
  useEffect(() => {
    if (!ownerPowers) return;
    let live = true;
    api.getSecrets().then(
      (r) => live && setSecrets(r),
      (e) => live && setSecretsError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [ownerPowers]);
  const loaded = secrets || secretsError ? "loaded" : "loading"; // the panels start over once the status is in

  return (
    <>
      <PageHeader title="Settings" eyebrow={ownerPowers ? "Office settings · App owner settings" : "Office settings"}>
        The advisor addresses Export puts in the message you paste
        {owner
          ? ", and the App owner's tools: ownership, the Ask model key and the system checks."
          : operator
            ? ", and the App owner's tools the platform operator shares: the Ask model key and the system checks."
            : ownerPowers
              ? ", and the App owner's tools a co-owner shares: the Ask model key and the system checks."
              : "."}
      </PageHeader>
      {(owner || ownerTransfer) && <OwnershipCard />}
      <Panel title="Advisor addresses" eyebrow="Used by Export · remembered for every term">
        <p className="small">
          One row per program: the advisors (To) and program directors (CC) who get that program&apos;s workbook. Export
          puts them in the ready-to-paste message you send from your own email; the app sends none. The school files carry
          no addresses, so this is where they live. Saved once for the whole workspace and used by every term; you can
          still change them per message on Export.
        </p>
        {!term ? (
          <Notice tone="info">Create or open a term first.</Notice>
        ) : !programs.length ? (
          <Notice tone="info">Upload this term&apos;s files so programs appear here, then add advisor addresses.</Notice>
        ) : (
          <AdvisorEmailsForm key={term.id} term={term} canEdit={canEdit} />
        )}
      </Panel>
      {/* every staff member: the backup model lives on each person's own computer (issue #106) */}
      <div id="backup-model" className="stack">
        <BackupModelCard />
      </div>
      {ownerPowers && (
        <div id="ask" className="stack">
          <ModelKey key={loaded} status={secrets} onStatus={setSecrets} loadError={secretsError} />
        </div>
      )}
      {ownerPowers && (
        <div id="system" className="stack">
          <SystemPanel />
        </div>
      )}
    </>
  );
}
