// Round 10 (A10): the platform operator's read-only preview of one advisor's view, browser side. The Advisors tab's
// "Preview view" keeps the advisor's address in this tab's sessionStorage (never the URL, so it is in no link, history
// entry or log) and opens /advisor; AdvisorProvider then asks GET /api/advisor and GET /api/advisor/terms/{t} with the
// x-preview-advisor header (api.previewAdvisor), shows a "read only" banner and hides every control. The server decides
// (advisor-store.requireAdvisorView): the operator only, GETs only, logged. Pure apart from sessionStorage, which may
// be missing or refuse (a private window): then there is simply no preview.

export const PREVIEW_STORAGE_KEY = "scheduler.previewAdvisor";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const store = (): Store | null => {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
};

/** The advisor this tab previews, or null. */
export function previewAdvisorOf(s: Store | null = store()): string | null {
  try {
    const v = s?.getItem(PREVIEW_STORAGE_KEY) ?? null;
    return v && /^[^\s@]+@[^\s@]+$/.test(v) ? v : null;
  } catch {
    return null;
  }
}

/** Start (an address) or end (null) this tab's preview; false when the browser refused. */
export function setPreviewAdvisor(email: string | null, s: Store | null = store()): boolean {
  try {
    if (!s) return false;
    if (email) s.setItem(PREVIEW_STORAGE_KEY, email);
    else s.removeItem(PREVIEW_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

/** The banner over a preview. */
export const previewBanner = (email: string) =>
  `Preview of ${email}'s advisor view · read only. Nothing can be changed or downloaded here, and your look is recorded.`;
