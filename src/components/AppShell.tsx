"use client";
// The binder: dark ink spine with numbered workflow tabs (active tab = paper tab with a red notch), the term picker,
// pending-policy notices and the user chip; the page itself under a header bar (round 9, .main-bar) with the term's
// data-mode mark (only for a term that isn't real student data) and the fixed Ask button, whose panel docks on the
// right. Must render inside <AppProvider>.
import {
  Activity,
  DoorOpen,
  FolderOpen,
  GraduationCap,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  RotateCcwClock,
  ScrollText,
  Settings,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { UNCONFIRMED_BANNER } from "@/lib/access-state";
import * as api from "@/lib/api";
import { askWidthOnServer, askWidthSnapshot, subscribeAskWidth } from "@/lib/ask-width";
import { ownershipMoves, recipientBanner } from "@/lib/owner-text";
import { PROTECTION_HELP } from "@/lib/protect";
import { hasRole } from "@/lib/roles";
import { browserTour } from "@/lib/tour";
import { useApp } from "./AppProvider";
import { AskHeaderButton, AskLauncher, useAskState } from "./AskLauncher";
import { BackupModelStatus } from "./BackupModel";
import { Countdown } from "./Countdown";
import { IdleSignOut } from "./IdleSignOut";
import { IntegrityBanner } from "./IntegrityBanner";
import { LogsNavCount } from "./LogsNavCount";
import { ProtectedData } from "./ProtectedData";
import { QuotaBanner } from "./QuotaBanner";
import { Toasts } from "./Toasts";
import { TourDialog } from "./TourDialog";
import { cx, Notice } from "./ui";

const subscribeTour = (cb: () => void) => browserTour().subscribe(cb);
const tourClosedOnServer = () => false;

const ROLE_LABEL = { superadmin: "Super admin", admin: "Admin", editor: "Editor", viewer: "Viewer · read only", advisor: "Advisor" } as const;

function NavItem({
  href,
  active,
  num,
  icon: Icon,
  sub,
  children,
}: {
  href: string;
  active: boolean;
  num?: string;
  icon?: typeof LayoutDashboard;
  sub?: boolean;
  children: ReactNode;
}) {
  return (
    <Link
      href={href}
      prefetch={false}
      className={cx("nav-item", active && "is-active", sub && "nav-item--sub")}
      aria-current={active ? "page" : undefined}
    >
      <span className="nav-mark" aria-hidden>
        {num ?? (Icon && <Icon size={15} />)}
      </span>
      <span className="nav-label">{children}</span>
    </Link>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const {
    term,
    terms,
    setTermId,
    user,
    role,
    signOut,
    canEdit,
    canDownload,
    downloadAllowed,
    accessUnconfirmed,
    liveOn,
    owner,
    coOwner,
    operator,
    ownerPowers,
    ownerTransfer,
    serverOffsetMs,
    clientIp,
  } = useApp();
  const path = usePathname();
  const email = user.email ?? "";
  const initials = (email.split("@")[0].replace(/[^a-z]/gi, "").slice(0, 2) || "?").toUpperCase();
  // narrow screens: the nav folds behind a Menu button; it closes on navigation (opened on another path = closed)
  const [menuAt, setMenuAt] = useState<string | null>(null);
  const menuOpen = menuAt === path;
  // round 9: Ask is a header button with a panel docked on the right (no floating button); closing puts focus back
  const ask = useAskState();
  const [askOpen, setAskOpen] = useState(false);
  const askButton = useRef<HTMLButtonElement>(null);
  const closeAsk = useCallback(() => {
    setAskOpen(false);
    askButton.current?.focus();
  }, []);
  // round 9: Ask going away (the access can't be confirmed, the term deleted) closes the panel, so it doesn't come back
  // by itself, taking focus, when Ask is offered again (state adjusted during render, React's pattern for a prop change)
  if (askOpen && !ask) setAskOpen(false);
  const askShown = askOpen && !!ask;
  // 2026-10-30 (round 11): the drawer's width when this browser stored one (AskLauncher's resize handle), else the CSS
  // default; every rule that reads --ask-width (the drawer, the page's room, the toasts) follows it
  const askWidth = useSyncExternalStore(subscribeAskWidth, askWidthSnapshot, askWidthOnServer);
  // round 11: the one walkthrough dialog, opened by AppProvider once per sign-in or by Help › Take the tour on any page;
  // every close (Done, Skip, Esc, a page link) marks it done on the server, once per tab (idempotent anyway), so a
  // dismissed tour never comes back by itself; it stays one click away under Help
  const tourOpen = useSyncExternalStore(subscribeTour, () => browserTour().isOpen(), tourClosedOnServer);
  const tourMarked = useRef(false);
  const closeTour = useCallback(() => {
    browserTour().close();
    if (tourMarked.current) return;
    tourMarked.current = true;
    void api.markTourDone().catch(() => {
      /* it opens once more at the next page load; nothing to tell the person */
    });
  }, []);

  return (
    <div className={cx("app", askShown && "ask-open")} style={askWidth === null ? undefined : ({ "--ask-width": `min(${askWidth}px, 100vw)` } as CSSProperties)}>
      <Toasts />
      <IdleSignOut signOut={signOut} />
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <aside className="spine">
        <div className="spine-inner">
          {/* round 9: the red Heinz College block at the top left (CMU red, white text) */}
          <div className="spine-brand">
            <p className="spine-eyebrow">Carnegie Mellon University</p>
            <p className="spine-college">Heinz College</p>
            <p className="spine-product">Program Scheduler</p>
          </div>

          <div className="term-picker">
            <label htmlFor="term-select" className="spine-label">
              Term
            </label>
            <select
              id="term-select"
              value={term?.id ?? ""}
              onChange={(e) => setTermId(e.target.value)}
              disabled={!terms.length}
            >
              {!terms.length && <option value="">No terms yet</option>}
              {terms.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                  {t.status !== "open" ? ` · ${t.status}` : ""}
                </option>
              ))}
            </select>
            <p className="term-sub">
              {terms.length} {terms.length === 1 ? "term" : "terms"} on file
            </p>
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
            <nav className="nav" aria-label="Main">
              <ul>
                <li>
                  <NavItem href="/" active={path === "/"} icon={LayoutDashboard}>
                    Dashboard
                  </NavItem>
                </li>
              </ul>
              <p className="nav-section" id="nav-core">
                Core workflow
              </p>
              <ul aria-labelledby="nav-core">
                {/* Read only (round 5): no Upload or Run, which only change things */}
                {canEdit && (
                  <li>
                    <NavItem href="/upload" active={path === "/upload"} num="01">
                      Upload
                    </NavItem>
                  </li>
                )}
                {canEdit && (
                  <li>
                    <NavItem href="/run" active={path === "/run"} num="02">
                      Build
                    </NavItem>
                  </li>
                )}
                <li>
                  <NavItem href="/results" active={path === "/results"} num="03">
                    Review
                  </NavItem>
                  <ul>
                    <li>
                      <NavItem href="/review" active={path === "/review"} sub>
                        Students
                      </NavItem>
                    </li>
                    <li>
                      <NavItem href="/grid" active={path === "/grid"} sub>
                        Class calendar
                      </NavItem>
                    </li>
                  </ul>
                </li>
                {(canEdit || canDownload) && (
                  <li>
                    <NavItem href="/exports" active={path === "/exports"} num="04">
                      Export
                    </NavItem>
                  </li>
                )}
              </ul>
              <p className="nav-section" id="nav-records">
                Records
              </p>
              <ul aria-labelledby="nav-records">
                <li>
                  <NavItem href="/history" active={path === "/history"} icon={RotateCcwClock}>
                    History
                  </NavItem>
                </li>
                <li>
                  <NavItem href="/files" active={path === "/files"} icon={FolderOpen}>
                    Files
                  </NavItem>
                </li>
                {/* round 9: room capacities (every staff role reads them; admins and above edit) */}
                <li>
                  <NavItem href="/rooms" active={path === "/rooms"} icon={DoorOpen}>
                    Rooms
                  </NavItem>
                </li>
                <li>
                  <NavItem href="/access" active={path === "/access"} icon={KeyRound}>
                    Access
                  </NavItem>
                </li>
                {/* round 10 (A1): admins and above manage program advisors on their own tab (the server checks again) */}
                {hasRole(role, "admin") && (
                  <li>
                    <NavItem href="/advisors" active={path === "/advisors"} icon={GraduationCap}>
                      Advisors
                    </NavItem>
                  </li>
                )}
                <li>
                  <NavItem href="/settings" active={path === "/settings"} icon={Settings}>
                    Settings
                  </NavItem>
                </li>
                {/* 2026-11-09: the failure log, for the App owner, co-owners and the platform operator (its routes refuse
                    everyone else), with the count of entries left open from the last 7 days */}
                {ownerPowers && (
                  <li>
                    <NavItem href="/logs" active={path === "/logs"} icon={ScrollText}>
                      Logs
                      <LogsNavCount />
                    </NavItem>
                  </li>
                )}
                {owner && (
                  <li>
                    <NavItem href="/scheduling-review" active={path === "/scheduling-review"} icon={ScrollText}>
                      Scheduling review
                    </NavItem>
                  </li>
                )}
                {/* round 10 (O3): the platform operator's Monitor, for the operator only (its routes refuse everyone else) */}
                {operator && (
                  <li>
                    <NavItem href="/monitor" active={path === "/monitor"} icon={Activity}>
                      Monitor
                    </NavItem>
                  </li>
                )}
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
                  {/* round 10 (O2): the platform operator says so (a super admin of every workspace, never the App owner) */}
                  <p className="user-role">{owner ? "App owner · Super admin" : coOwner ? "Co-owner · Super admin" : operator ? "Platform operator · Super admin" : ROLE_LABEL[role]}</p>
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
        <div className="main-bar">
          {ask && <BackupModelStatus askOpen={askShown} />}
          {ask && <AskHeaderButton ask={ask} open={askShown} onToggle={() => (askShown ? closeAsk() : setAskOpen(true))} buttonRef={askButton} />}
        </div>
        {!liveOn && (
          <p className="small muted live-off" role="status">
            Live updates are off; refresh to see others&apos; changes.
          </p>
        )}
        {/* Round 6 §7: the access check got no answer twice in a row; controls are paused until one succeeds. */}
        {accessUnconfirmed && (
          <div className="shell-banner" role="status">
            <Notice tone="warn">{UNCONFIRMED_BANNER}</Notice>
          </div>
        )}
        {/* Round 6 §2.6: a pending ownership transfer, on every page, for the recipient (no buttons: nothing to accept)
            and for the owner (cancel under Settings › Ownership). The countdown is the server's time, display only. */}
        {ownerTransfer && !owner && (
          <div className="shell-banner" role="status">
            <Notice tone="info" title={recipientBanner(ownerTransfer.from, ownerTransfer.effectiveAt)}>
              Time left: <Countdown until={ownerTransfer.effectiveAt} offsetMs={serverOffsetMs} />
            </Notice>
          </div>
        )}
        {ownerTransfer && owner && (
          <div className="shell-banner" role="status">
            <Notice tone="warn" title={ownershipMoves(ownerTransfer.to, ownerTransfer.effectiveAt)}>
              Time left: <Countdown until={ownerTransfer.effectiveAt} offsetMs={serverOffsetMs} />. After that you lose all
              access. To stop it, use Cancel transfer under <Link href="/settings#ownership">Settings › Ownership</Link>.
            </Notice>
          </div>
        )}
        <QuotaBanner />
        {ownerPowers && <IntegrityBanner /> /* security T1.9, round 9: the integrity alert, from the server, for the App owner and the co-owners; nobody else's */}
        {!downloadAllowed && <p className="small muted protect-help">{PROTECTION_HELP}</p>}
        {/* The one wrapper around the pages' student data (round 5 §5): on while this account can't download. Round 6:
            the watermark carries the address the server saw; while the access can't be confirmed the data blanks for
            someone without downloads (someone with downloads keeps what is on screen; the controls still pause). */}
        <ProtectedData
          email={email}
          ip={clientIp}
          active={!downloadAllowed}
          unconfirmed={accessUnconfirmed}
          label="Schedule data (downloads are off for your access)"
        >
          <div className="content">{children}</div>
          {/* the one Ask panel, on every page (src/lib/ask-launcher.ts says when), opened from the header button: inside
              the wrapper, so its student data blanks like the page's; it draws the watermark itself (round 9) */}
          {ask && <AskLauncher ask={ask} open={askShown} onClose={closeAsk} />}
        </ProtectedData>
        {/* no student data inside, so it sits outside the watermark wrapper */}
        <TourDialog open={tourOpen} onClose={closeTour} canEdit={canEdit} canSeeAdvisors={hasRole(role, "admin")} />
      </main>
    </div>
  );
}
