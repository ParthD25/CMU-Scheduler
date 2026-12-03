"use client";
// Records › Advisors (round 10, A1): admins and super admins give program advisors a temporary sign-in scoped to their
// program(s) and term(s), change or remove it, and read the advisor log here (it used to sit at the bottom of Access).
// The tools are AdvisorsManager (access/AdvisorsManager.tsx); the server decides again (requireRole admin). Everyone
// else gets one notice and nothing is fetched. Not /advisor (no s): that is the advisors' own view. Round 10 (A4): the
// requests advisors filed in every live term the admin manages wait here first, decided with Approve / Reject.
import { useApp } from "@/components/AppProvider";
import { AdvisorRequestsQueue } from "@/components/ChangeRequestsCard";
import { PageHeader } from "@/components/PageHeader";
import { Notice } from "@/components/ui";
import { ADVISORS_ADMIN_ONLY } from "@/lib/access-text";
import { hasRole } from "@/lib/roles";
import { AdvisorsManager } from "../access/AdvisorsManager";

export default function AdvisorsPage() {
  const { role } = useApp();
  return (
    <>
      <PageHeader title="Advisors" eyebrow="Records · program advisors who can sign in">
        Program advisors see only their own programs in their terms, until an end date you set. Add them, change what
        they can do, sign them out or remove them here, and read what they did in the advisor log.
      </PageHeader>
      {hasRole(role, "admin") ? (
        <>
          {/* round 10 (A4): what advisors asked for, in every live term this admin manages, decided here */}
          <AdvisorRequestsQueue />
          <AdvisorsManager />
        </>
      ) : (
        <Notice tone="info">{ADVISORS_ADMIN_ONLY}</Notice>
      )}
    </>
  );
}
