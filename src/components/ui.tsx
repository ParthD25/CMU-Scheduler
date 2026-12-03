// "Ledger & Timetable" primitives (styles in ./components.css). Server-safe: no state, no context.
// Exports: cx, Stamp, DataModeStamp, Panel, LedgerFigure, LedgerFigures, Notice, Checklist, Button, ButtonLink, Chip,
// Field, SeatBar, Progress, RunSteps, StepRail.
// CSS-only classes for pages: .kv .tile .option(--ok|--warn|--blocked|--selected) .toggle(--locked) .segmented
// .dropzone .roster-pre .diff-box .legend/.swatch .tag .avatar .file-card(--selected) .input .muted .faint .mono ...
import {
  Check,
  Circle,
  CircleCheck,
  CircleX,
  Info,
  LoaderCircle,
  TriangleAlert,
  X,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import {
  cloneElement,
  useId,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from "react";
import { DATA_MODE_SCREEN, dataModeOf, type DataMode } from "@/lib/types";

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

type Tone = "ok" | "warn" | "bad";
const TONE_ICON: Record<Tone | "info" | "pending", LucideIcon> = {
  ok: CircleCheck,
  warn: TriangleAlert,
  bad: CircleX,
  info: Info,
  pending: Circle,
};
const TONE_WORD: Record<Tone | "info" | "pending", string> = {
  ok: "OK",
  warn: "Warning",
  bad: "Problem",
  info: "Note",
  pending: "Pending",
};

// ---------- stamps ----------

/** Rubber-stamp status mark: DRAFT, FINAL, PRACTICE, PENDING APPROVAL, DEFERRED · OPTIONAL, … */
export function Stamp({ tone = "red", children }: { tone?: "red" | "ink"; children: ReactNode }) {
  return <span className={cx("stamp", tone === "ink" && "stamp--ink")}>{children}</span>;
}

/** The page mark for a term that isn't real student data (TEST DATA, DEMO DATA); nothing for the real class, and
 *  nothing for a mode this build doesn't know (round 9, QA D4: never an empty box). */
export function DataModeStamp({ mode }: { mode: DataMode }) {
  const text = DATA_MODE_SCREEN[dataModeOf(mode)];
  return text ? <Stamp tone="red">{text}</Stamp> : null;
}

// ---------- surfaces ----------

export function Panel({
  title,
  eyebrow,
  actions,
  flush,
  accent,
  id,
  className,
  children,
}: {
  title?: ReactNode;
  eyebrow?: ReactNode;
  actions?: ReactNode;
  /** no body padding (tables run edge to edge) */
  flush?: boolean;
  /** red top rule: the panel that needs action now */
  accent?: boolean;
  id?: string;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <section id={id} className={cx("panel", accent && "panel--accent", className)}>
      {(title || actions || eyebrow) && (
        <header className="panel-head">
          <div className="panel-titles">
            {eyebrow && <p className="eyebrow">{eyebrow}</p>}
            {title && <h2 className="panel-title">{title}</h2>}
          </div>
          {actions && <div className="panel-actions">{actions}</div>}
        </header>
      )}
      <div className={cx("panel-body", flush && "panel-body--flush")}>{children}</div>
    </section>
  );
}

/** One ledger figure: big numeral, thin rule, mono caption. Put several in <LedgerFigures>. */
export function LedgerFigure({
  label,
  value,
  sub,
  tone,
}: {
  label: ReactNode;
  value: ReactNode;
  sub?: ReactNode;
  tone?: Tone;
}) {
  const Icon = tone === "ok" ? Check : tone === "warn" ? TriangleAlert : tone === "bad" ? X : null;
  return (
    <div className={cx("figure", tone && `figure--${tone}`)}>
      <p className="figure-label">
        {Icon && <Icon size={12} aria-hidden />}
        {tone && tone !== "ok" && <span className="sr-only">{TONE_WORD[tone]}: </span>}
        {label}
      </p>
      <p className="figure-value">{value}</p>
      {sub && <p className="figure-sub">{sub}</p>}
    </div>
  );
}

export function LedgerFigures({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <div className="figures" role="group" aria-label={label}>
      {children}
    </div>
  );
}

export function Notice({
  tone = "info",
  title,
  actions,
  children,
}: {
  tone?: "info" | Tone;
  title?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  const Icon = TONE_ICON[tone];
  return (
    <div className={cx("notice", `notice--${tone}`)}>
      <Icon size={16} aria-hidden className="notice-icon" />
      <div className="notice-body">
        {title && <p className="notice-title">{title}</p>}
        {children}
      </div>
      {actions && <div className="notice-actions">{actions}</div>}
    </div>
  );
}

export interface ChecklistItem {
  id?: string;
  /** "info": worth saying, not a problem (2026-11-09: a section past its max, the planning target) */
  status: Tone | "info" | "pending";
  title: ReactNode;
  detail?: ReactNode;
  action?: ReactNode;
}

export function Checklist({ items }: { items: ChecklistItem[] }) {
  return (
    <ul className="checklist">
      {items.map((it, i) => {
        const Icon = TONE_ICON[it.status];
        return (
          <li key={it.id ?? i} className={`checklist-item checklist-item--${it.status}`}>
            <Icon size={16} aria-hidden className="checklist-icon" />
            <div className="checklist-text">
              <div className="checklist-title">
                <span className="sr-only">{TONE_WORD[it.status]}: </span>
                {it.title}
              </div>
              {it.detail && <div className="checklist-detail">{it.detail}</div>}
            </div>
            {it.action && <div className="checklist-action">{it.action}</div>}
          </li>
        );
      })}
    </ul>
  );
}

// ---------- controls ----------

type Variant = "primary" | "secondary" | "ghost" | "dark" | "danger";
interface ButtonLook {
  variant?: Variant;
  size?: "sm";
  icon?: LucideIcon;
}
const btnClass = (variant: Variant, size: "sm" | undefined, className?: string) =>
  cx("btn", `btn--${variant}`, size === "sm" && "btn--sm", className);

export function Button({
  variant = "secondary",
  size,
  icon: Icon,
  className,
  children,
  type = "button",
  ...rest
}: ButtonLook & ComponentProps<"button">) {
  return (
    <button type={type} className={btnClass(variant, size, className)} {...rest}>
      {Icon && <Icon size={size ? 14 : 16} aria-hidden />}
      {children}
    </button>
  );
}

/** A link that looks like a button (navigation, downloads by URL). */
export function ButtonLink({
  variant = "secondary",
  size,
  icon: Icon,
  className,
  children,
  ...rest
}: ButtonLook & ComponentProps<typeof Link>) {
  return (
    <Link className={btnClass(variant, size, className)} {...rest}>
      {Icon && <Icon size={size ? 14 : 16} aria-hidden />}
      {children}
    </Link>
  );
}

export type ChipTone = "ok" | "warn" | "bad" | "info" | "red" | "outline" | "neutral" | "m1" | "m2" | "full";
/** Small status label. m1/m2/full carry their pattern swatch, so colour is never the only cue. */
export function Chip({ tone = "neutral", children }: { tone?: ChipTone; children: ReactNode }) {
  return <span className={`chip chip--${tone}`}>{children}</span>;
}

type ControlProps = { id?: string; className?: string; "aria-describedby"?: string; "aria-invalid"?: boolean };
/** Label + one native control (input/select/textarea) passed as the only child; wires id, hint and error. */
export function Field({
  label,
  hint,
  error,
  className,
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  className?: string;
  children: ReactElement<ControlProps>;
}) {
  const auto = useId();
  const id = children.props.id ?? auto;
  const descId = hint || error ? `${id}-desc` : undefined;
  return (
    <div className={cx("field", className)}>
      <label htmlFor={id} className="field-label">
        {label}
      </label>
      {cloneElement(children, {
        id,
        className: cx("input", children.props.className),
        "aria-describedby": descId,
        "aria-invalid": error ? true : undefined,
      })}
      {descId && (
        <p id={descId} className={error ? "field-error" : "field-hint"}>
          {error ?? hint}
        </p>
      )}
    </div>
  );
}

// ---------- data visuals ----------

/**
 * One section's seats: grey = held by other schools, ink = this run (red when over), black tick = room cap.
 * `scale` = seats at full width; pass the same value for every section of a course so bars compare.
 */
export function SeatBar({
  label,
  assigned,
  others = 0,
  capacity,
  scale,
}: {
  label: string;
  assigned: number;
  others?: number;
  capacity?: number | null; // 0 / null = unknown
  scale?: number;
}) {
  const total = assigned + others;
  const cap = capacity || null;
  const over = cap !== null && total > cap;
  const full = scale || Math.max(total, cap ?? 0) * 1.1 || 1;
  const pct = (n: number) => `${Math.min(100, (n / full) * 100)}%`;
  const spoken = `${label}: ${total} of ${cap ?? "unknown"} seats${others ? `, ${others} held by other schools` : ""}${
    over ? `, ${total - cap} over capacity` : ""
  }`;
  return (
    <div className={cx("seatbar", over && "seatbar--over")}>
      <span className="seatbar-label mono">{label}</span>
      <span className="seatbar-track" role="img" aria-label={spoken}>
        <span className="seatbar-others" style={{ width: pct(others) }} />
        <span className="seatbar-run" style={{ width: pct(assigned) }} />
        {cap !== null && <span className="seatbar-cap" style={{ left: pct(cap) }} />}
      </span>
      <span className="seatbar-count mono" aria-hidden>
        {total}/{cap ?? "—"}
      </span>
    </div>
  );
}

export function Progress({
  value,
  max,
  label,
  valueText,
}: {
  value: number;
  max: number;
  label: string;
  valueText?: string;
}) {
  return (
    <div className="progress">
      <div className="progress-head">
        <span>{label}</span>
        {valueText && <span className="mono">{valueText}</span>}
      </div>
      <div
        className="progress-track"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={valueText}
      >
        <span className="progress-fill" style={{ width: `${Math.min(100, (value / max) * 100)}%` }} />
      </div>
    </div>
  );
}

export interface RunStep {
  label: ReactNode;
  detail?: ReactNode;
  status: "done" | "current" | "pending" | "error";
  time?: string;
}
/** Vertical run progress: check inputs, place, repair, rebalance, verify, save. */
export function RunSteps({ steps }: { steps: RunStep[] }) {
  return (
    <ol className="run-steps">
      {steps.map((s, i) => (
        <li
          key={i}
          className={`run-step run-step--${s.status}`}
          aria-current={s.status === "current" ? "step" : undefined}
        >
          <span className="run-step-mark" aria-hidden>
            {s.status === "done" ? (
              <Check size={12} />
            ) : s.status === "current" ? (
              <LoaderCircle size={14} className="spin" />
            ) : s.status === "error" ? (
              <X size={12} />
            ) : null}
          </span>
          <div className="run-step-text">
            <p className="run-step-label">
              <span className="sr-only">
                {{ done: "Done", current: "In progress", pending: "Not started", error: "Failed" }[s.status]}:{" "}
              </span>
              {s.label}
            </p>
            {s.detail && <p className="run-step-detail">{s.detail}</p>}
          </div>
          {s.time && <span className="run-step-time mono">{s.time}</span>}
        </li>
      ))}
    </ol>
  );
}

const FLOW = [
  { label: "Upload", href: "/upload" },
  { label: "Build", href: "/run" },
  { label: "Review", href: "/results" },
  { label: "Export", href: "/exports" },
];
/** The four-step workflow drawn as a timetable rail. `current` is 1-based (an array marks several).
 *  Full-bleed under a page header by default; `flush` drops the bleed, band and rule for use inside a Panel. */
export function StepRail({ current, flush }: { current: number | number[]; flush?: boolean }) {
  const cur = Array.isArray(current) ? current : [current];
  const first = Math.min(...cur);
  return (
    <nav className={cx("step-rail", flush && "step-rail--flush")} aria-label="Core workflow">
      <ol>
        {FLOW.map((s, i) => {
          const n = i + 1;
          const state = cur.includes(n) ? "current" : n < first ? "done" : "todo";
          return (
            <li key={s.href} className={`step step--${state}`}>
              {/* with several current steps only the first is marked current for assistive tech */}
              <Link href={s.href} aria-current={state === "current" && n === first ? "step" : undefined}>
                <span className="step-mark" aria-hidden>
                  {state === "done" && <Check size={10} />}
                </span>
                <span className="step-num mono">{String(n).padStart(2, "0")}</span>
                <span className="step-label">{s.label}</span>
                {state === "done" && <span className="sr-only"> (done)</span>}
              </Link>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

