"use client";
// The advisor's binder: the same dark spine as the staff app, with only Home, their terms and Sign out. Without downloads
// (round 5), the page is wrapped in the screenshot deterrence. No Upload,
// Run, Review, Export, History, Files, Access, Assistant or Settings: an advisor can't reach those (the server refuses
// every staff route), so they are not offered. Round 9 (QA S1): the same idle sign-out as the staff pages (IDLE_MS, 60 minutes,
// a warning at 13), through this provider's signOut: advisors see student data too. Round 10 (A10): in the platform
// operator's preview, a "read only" banner with End preview, and the operator's own address on the watermark.
import { CalendarDays, Eye, House, LogOut, Menu } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";
import { IdleSignOut } from "@/components/IdleSignOut";
import { ProtectedData } from "@/components/ProtectedData";
import { Toasts } from "@/components/Toasts";
import { Button, cx, Notice } from "@/components/ui";
import { UNCONFIRMED_BANNER } from "@/lib/access-state";
import { previewBanner } from "@/lib/advisor-preview";
import { PROTECTION_HELP } from "@/lib/protect";
import { useAdvisor } from "./AdvisorProvider";

function NavItem({ href, active, icon: Icon, children }: { href: string; active: boolean; icon: typeof House; children: ReactNode }) {
  return (
    <Link href={href} prefetch={false} className={cx("nav-item", active && "is-active")} aria-current={active ? "page" : undefined}>
      <span className="nav-mark" aria-hidden>
        <Icon size={15} />
      </span>
      <span className="nav-label">{children}</span>
    </Link>
  );
}

export function AdvisorShell({ children }: { children: ReactNode }) {
  const { me, home, signOut, accessUnconfirmed, clientIp, preview, endPreview, user } = useAdvisor();
  const path = usePathname();
  const email = me.email;
  // round 10 (A10): a preview's watermark names who is looking (the operator), not the advisor being previewed
  const watermark = preview ? (user.email ?? email) : email;
  const initials = (email.split("@")[0].replace(/[^a-z]/gi, "").slice(0, 2) || "?").toUpperCase();
  const [menuAt, setMenuAt] = useState<string | null>(null);
  const menuOpen = menuAt === path;

  return (
    <div className="app">
      <Toasts />
      <IdleSignOut signOut={signOut} />
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <aside className="spine">
        <div className="spine-inner">
          <div className="spine-brand">
            <p className="spine-eyebrow">Carnegie Mellon University</p>
            <p className="spine-college">Heinz College</p>
            <p className="spine-product">Program Scheduler · Advisor</p>
          </div>
          <div className="term-picker">
            <p className="spine-label">Your programs</p>
            <p className="term-sub">{home.programs.join(" + ") || "none"}</p>
            <button
              type="button"
              className="spine-toggle"
              aria-expanded={menuOpen}
              aria-controls="spine-menu"
              onClick={() => setMenuAt(menuOpen ? null : path)}
            >
              <Menu size={15} aria-hidden />
              Menu
            </button>
          </div>
          <div id="spine-menu" className={cx("spine-menu", menuOpen && "is-open")}>
            <nav className="nav" aria-label="Advisor">
              <ul>
                <li>
                  <NavItem href="/advisor" active={path === "/advisor"} icon={House}>
                    Home
                  </NavItem>
                </li>
              </ul>
              <p className="nav-section" id="nav-terms">
                Your terms
              </p>
              <ul aria-labelledby="nav-terms">
                {home.terms.map((t) => (
                  <li key={t.id}>
                    <NavItem href={`/advisor/${t.id}`} active={path === `/advisor/${t.id}`} icon={CalendarDays}>
                      {t.name}
                      {t.final || t.revising ? " · final" : ""}
                    </NavItem>
                  </li>
                ))}
                {!home.terms.length && <li className="nav-section">No term yet</li>}
              </ul>
            </nav>
            <div className="spine-foot">
              <div className="user-chip">
                <span className="avatar" aria-hidden>
                  {initials}
                </span>
                <div className="user-text">
                  <p className="user-email" title={email}>
                    {email}
                  </p>
                  <p className="user-role">{preview ? "Preview · platform operator" : "Advisor"}</p>
                </div>
                <button type="button" className="spine-signout" onClick={() => void signOut()}>
                  <LogOut size={15} aria-hidden />
                  Sign out
                </button>
              </div>
            </div>
          </div>
        </div>
      </aside>
      <main id="main" className="main" tabIndex={-1}>
        {preview && (
          <div className="shell-banner" role="status">
            <Notice
              tone="info"
              actions={
                <Button size="sm" icon={Eye} onClick={endPreview}>
                  End preview
                </Button>
              }
            >
              {previewBanner(preview)}
            </Notice>
          </div>
        )}
        {/* Round 6 §7: the access check got no answer twice in a row; changes and downloads pause until one succeeds. */}
        {accessUnconfirmed && (
          <div className="shell-banner" role="status">
            <Notice tone="warn">{UNCONFIRMED_BANNER}</Notice>
          </div>
        )}
        {!me.canDownload && <p className="small muted protect-help">{PROTECTION_HELP}</p>}
        {/* The one wrapper around the advisor's student data (round 5 §5): on while their access has no downloads; round
            6: the watermark carries the address the server saw, and the data blanks while the access can't be confirmed. */}
        <ProtectedData
          email={watermark}
          ip={clientIp}
          active={!me.canDownload}
          unconfirmed={accessUnconfirmed}
          label="Your students' schedules (downloads are off for your access)"
        >
          <div className="content">{children}</div>
        </ProtectedData>
      </main>
    </div>
  );
}
