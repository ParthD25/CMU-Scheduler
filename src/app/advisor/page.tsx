"use client";
// Advisor home: what was granted (programs, terms, until when) and a way into each term. Round 5 live retest §12.1: the
// stamp and the sentence under the title follow the live permission (Can edit / Read only), like the term page.
import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { PageHeader } from "@/components/PageHeader";
import { Chip, Notice, Panel, Stamp } from "@/components/ui";
import { advisorStamp } from "@/lib/access-state";
import { ADVISOR_EXPIRING_SOON_DAYS, calendarDaysUntil, endsInText, longDate, scopeLabel } from "@/lib/advisors";
import { useAdvisor } from "./AdvisorProvider";
import s from "./advisor.module.css";

export default function AdvisorHomePage() {
  // `me` is the provider's live answer: a permission change re-renders this page with the new stamp
  const { home, me } = useAdvisor();
  const { stamp, blurb } = advisorStamp(me.canEdit);
  // counted now, in the browser: a tab left open past midnight (New York) doesn't keep yesterday's count
  const days = calendarDaysUntil(Date.parse(home.expiresAt));
  const soon = days <= ADVISOR_EXPIRING_SOON_DAYS;
  return (
    <>
      <PageHeader title="Your students" eyebrow={`Advisor view · ${home.programs.join(" + ")}`} stamps={<Stamp tone="ink">{stamp}</Stamp>}>
        You can see {scopeLabel(home.programs, home.terms.map((t) => t.name))}. {blurb}
      </PageHeader>
      {soon && (
        <Notice tone="warn" title={`Your access ends ${longDate(home.expiresAt)}`}>
          That is {endsInText(days)}. Ask the program office to extend it if you still need it.
        </Notice>
      )}
      <Panel title="What you can see">
        <dl className="kv">
          <dt>Programs</dt>
          <dd>{home.programs.join(", ") || "—"}</dd>
          <dt>Terms</dt>
          <dd>
            {home.newestTermOnly ? `The newest term only (now ${home.terms[0]?.name ?? "none"})` : home.terms.map((t) => t.name).join(", ") || "—"}
            {/* round 10 (A6): the grant also covers each term once a run in it is marked final */}
            {home.autoPublished && <span className="small muted"> · and each term once it&apos;s marked final</span>}
          </dd>
          <dt>Access ends</dt>
          <dd>{longDate(home.expiresAt)}</dd>
          {home.note && (
            <>
              <dt>Note from the program office</dt>
              <dd>{home.note}</dd>
            </>
          )}
        </dl>
      </Panel>
      <Panel title="Terms" flush>
        {home.terms.length ? (
          <ul className={s.termList}>
            {home.terms.map((t) => {
              const missing = home.programs.filter((p) => !t.programs.includes(p));
              return (
                <li key={t.id}>
                  <Link href={`/advisor/${t.id}`} className={s.termRow}>
                    <span className={s.termName}>
                      {/* round 10 (A7): while staff revise a draft from FINAL, the advisor still sees the FINAL schedule */}
                      {t.name}{" "}
                      {t.final || t.revising ? <Chip tone="red">FINAL</Chip> : t.headRunNumber ? <Chip tone="outline">Draft</Chip> : <Chip tone="outline">No schedule yet</Chip>}
                      {t.revising && <Chip tone="outline">Staff revising</Chip>}
                    </span>
                    <span className="small muted">
                      {t.programs.length ? t.programs.join(" + ") : "Your programs are not in this term's files yet"}
                      {missing.length > 0 && t.programs.length > 0 && ` · ${missing.join(", ")} not in this term's files`}
                    </span>
                    <ArrowRight size={16} aria-hidden />
                  </Link>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className={s.empty}>None of the terms you were given is open right now (a term that was deleted drops out). Ask the program office.</p>
        )}
      </Panel>
    </>
  );
}
