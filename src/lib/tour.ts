// Round 11: the first-time walkthrough for staff. Seven steps in a native <dialog> (src/components/TourDialog.tsx) that
// opens once per person (user_prefs/{email}.tourDoneVersion, read by the full GET /api/me, written by POST /api/me/tour on
// any close) and again from Help › "Take the tour" on every staff page. Pure: the step texts, the "done" test and a
// tiny in-memory store (like help-toggle.ts) so PageHeader's button can open the one dialog AppShell renders. Nothing
// here touches storage or window, so node:test drives it and the server imports it too.

/** Bump to show a rewritten tour once more to everyone, at their next page load (not for a typo fix). */
export const TOUR_VERSION = 1;

export interface TourStep {
  id: string;
  title: string;
  body: string;
  /** A real page under src/app/(app); the button's label comes from LINK_LABEL. */
  href?: "/" | "/upload" | "/results" | "/advisors";
}

export const LINK_LABEL: Record<NonNullable<TourStep["href"]>, string> = {
  "/": "Open the Dashboard",
  "/upload": "Open Upload",
  "/results": "Open Review",
  "/advisors": "Open Advisors",
};

/** The seven steps for this person: one set of texts, with a read-only sentence for viewers and the Advisors tab for
 *  admins and above (who also get its link; editors and viewers read about advisors but can't manage them). */
export function tourSteps({ canEdit, canSeeAdvisors }: { canEdit: boolean; canSeeAdvisors: boolean }): TourStep[] {
  return [
    {
      id: "what",
      title: "What this app does",
      body:
        "The scheduler builds first-semester core schedules for every incoming student in minutes. It never creates a time conflict, fills each course's sections in proportion to their seats, and gives you the files for advisors and the Student Services Suite. Nothing is written back to S3, Slate or HCIS.",
    },
    {
      id: "order",
      title: "The order of work",
      body:
        "Every term goes left to right: Upload the school files, Build the schedule, Review what came out, Export the files. The rail under each page title shows where you are; the numbered tabs in the sidebar are the same four steps." +
        (canEdit ? "" : " Your access is read only: Upload and Build are for editors."),
    },
    {
      id: "term",
      title: "Starting a term",
      body:
        "An admin starts each term from the Dashboard or History with Start a new term. The form picks the coming term and copies programs and settings from the newest term, then opens Upload. Once a term exists, everyone picks it in the Term box at the top left.",
      href: "/",
    },
    {
      id: "files",
      title: "The four school files",
      body:
        "Upload takes the four school workbooks: Conflict Sheets, Curriculum map, Room capacity and Master sheet. Build schedule converts them and builds in one go; Convert only shows what the files say first, so you can check the term, the programs found and the warnings before building.",
      href: canEdit ? "/upload" : undefined,
    },
    {
      id: "problems",
      title: "Where problems show up",
      body:
        "After a build the Dashboard's figures say what needs a look: Time conflicts, Needs attention, Sections over the max, Below unit target. Press a figure to open the table, grouped by pattern. For each row choose Override, that's OK to accept it for this run, or Let me fix to open that student on Review. The before-you-export checklist uses the same tables.",
      href: "/",
    },
    {
      id: "advisors",
      title: "Advisors",
      body:
        "Program advisors sign in to their own view and see only their programs, until an end date. What they see follows their grant: the current schedule of the terms they were given, or each term once it is marked final. Read-only advisors ask for changes, which wait on the Dashboard for an admin; can-edit advisors change sections themselves. Every change is in History." +
        (canSeeAdvisors ? " You manage them on the Advisors tab." : ""),
      href: canSeeAdvisors ? "/advisors" : undefined,
    },
    {
      id: "help",
      title: "Where to get help",
      body:
        "Every page has a Help button beside its title with a line or two about that page and Take the tour, which opens this walkthrough again. The client guide walks through every page in more detail; ask an admin for the newest copy.",
    },
  ];
}

/** Done when the stored version is at least the current one; a missing doc or field is not done. */
export const tourDoneOf = (stored: { tourDoneVersion?: unknown } | null | undefined): boolean =>
  typeof stored?.tourDoneVersion === "number" && stored.tourDoneVersion >= TOUR_VERSION;

export interface TourStore {
  isOpen(): boolean;
  open(): void;
  close(): void;
  /** Called after every open or close. */
  subscribe(onChange: () => void): () => void;
  /** true once this tab auto-opened the tour, so a later full /api/me (a re-check) never shows it twice. */
  autoShown(): boolean;
  markAutoShown(): void;
  /** Sign-out: closed and not shown, so a colleague signing in on the same tab gets their own auto-open. */
  reset(): void;
}

export function tourStore(): TourStore {
  let open = false;
  let shown = false;
  const listeners = new Set<() => void>();
  const set = (next: boolean) => {
    if (open === next) return;
    open = next;
    for (const l of listeners) l();
  };
  return {
    isOpen: () => open,
    open: () => set(true),
    close: () => set(false),
    subscribe(onChange) {
      listeners.add(onChange);
      return () => void listeners.delete(onChange);
    },
    autoShown: () => shown,
    markAutoShown: () => void (shown = true),
    reset() {
      shown = false;
      set(false);
    },
  };
}

let shared: TourStore | null = null;
/** The tab's one store (no storage behind it; safe on the server, where nothing opens it). */
export function browserTour(): TourStore {
  shared ??= tourStore();
  return shared;
}
