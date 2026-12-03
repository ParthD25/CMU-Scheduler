// Round 10 (O3): the Monitor's words (the browser's; pure, so a test pins each). Plain words, no dots or underscores
// from the wire where a person reads them; times in Eastern time like the rest of the app.
import { formatEt } from "./countdown";
import type { MonitorEvent, MonitorPlatform, MonitorSummary } from "./types";

/** The event-type filter on the Monitor (an area of the activity record, or every type). */
export const EVENT_FILTERS: readonly { value: string; label: string }[] = [
  { value: "", label: "Every type" },
  { value: "auth", label: "Sign-ins" },
  { value: "access", label: "Access changes" },
  { value: "owner", label: "App ownership" },
  { value: "operator,monitor", label: "Platform operator" },
  { value: "data", label: "Exports and imports" },
  { value: "settings", label: "Settings" },
  { value: "schedule", label: "Schedule changes" },
];

const n = (v: number) => v.toLocaleString("en-US");

/** A figure against its limit: "12,345 of 50,000 (25%)", or the value alone, or "—" when it couldn't be read. */
export function metricValue(m: MonitorPlatform["metrics"][number]): string {
  if (m.value === null || m.value === undefined) return "—";
  if (typeof m.value === "string") return m.value;
  if (typeof m.limit === "number" && m.limit > 0) return `${n(m.value)} of ${n(m.limit)} (${Math.round((m.value / m.limit) * 100)}%)`;
  return n(m.value);
}

/** A platform part's status line: off (with what to set), or when it was read, plus any note. */
export function platformLine(p: MonitorPlatform): string {
  if (!p.configured) return p.note ?? "Off.";
  return `Read ${p.fetchedAt ? formatEt(p.fetchedAt) : "just now"} (kept 5 minutes).${p.note ? ` ${p.note}` : ""}`;
}

/** An entry's target in short words: the ids and the person or file it is about. */
/** The page's cost, said once in its header: monitor.ts MONITOR_PAGE_READS_MAX (a test keeps the two equal). */
export const MONITOR_PAGE_READS_SAID = 550;
export const MONITOR_REFRESH_COST = `Refresh by hand: each load reads up to about ${MONITOR_PAGE_READS_SAID} documents from the same daily database quota as the app, and adds five entries to the activity record. Within a minute the same server answers from what it kept (entries may be up to a minute old); changing the type filter then reads nothing and adds one entry.`;

export function targetWords(t: MonitorEvent["target"]): string {
  return [t.email, t.termId && `term ${t.termId}`, t.runId && `run ${t.runId}`, t.versionId && `version ${t.versionId}`, t.workspaceId && `workspace ${t.workspaceId}`].filter(Boolean).join(" · ") || "—";
}

/** An entry's whitelisted details as "key: value" pairs. */
export function detailWords(d: MonitorEvent["details"]): string {
  const parts = Object.entries(d).map(([k, v]) => `${k.replace(/([A-Z])/g, " $1").toLowerCase()}: ${v === null ? "none" : String(v)}`);
  return parts.length ? parts.join(" · ") : "—";
}

/** Who did it: the address and the role the record names ("operator" for the platform operator). */
export function actorWords(a: MonitorEvent["actor"]): string {
  if (a.kind === "system") return "System";
  if (a.kind === "script") return `${a.email || "a script"} (script)`;
  return `${a.email || "someone signed in"}${a.role ? ` (${a.role === "superadmin" ? "super admin" : a.role})` : ""}`;
}

export const STOPPED_WORDS: Record<string, string> = { place: "stopped while placing", second_pass: "stopped in the second pass", improve: "stopped while improving", balance: "stopped while balancing" };

/** A run's build time and how it ended: "12.3 s", "40.0 s · stopped while placing", or "—". */
export function runTimeWords(r: { timingMs: number | null; stoppedEarly: string | null }): string {
  const t = typeof r.timingMs === "number" ? `${(r.timingMs / 1000).toFixed(1)} s` : "—";
  return r.stoppedEarly ? `${t} · ${STOPPED_WORDS[r.stoppedEarly] ?? r.stoppedEarly}` : t;
}

/** People by role in one line: "1 App owner · 1 platform operator · 2 super admins · …". */
export function peopleLine(byRole: MonitorSummary["people"]["byRole"]): string {
  const words: [keyof typeof byRole, string, string][] = [
    ["owner", "App owner", "App owners"],
    ["operator", "platform operator", "platform operators"],
    ["superadmin", "super admin", "super admins"],
    ["admin", "admin", "admins"],
    ["editor", "editor", "editors"],
    ["viewer", "viewer", "viewers"],
    ["advisor", "advisor row", "advisor rows"],
  ];
  return words.map(([k, one, many]) => `${n(byRole[k] ?? 0)} ${(byRole[k] ?? 0) === 1 ? one : many}`).join(" · ");
}

