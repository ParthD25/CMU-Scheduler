"use client";
// Ruled ledger table: sticky small-caps header, paper-2 zebra, optional mono/numeric columns and row selection.
// Selection is keyboard reachable (Tab to a row, Enter/Space selects); the selected row has aria-current="true".
// A box that scrolls (maxHeight, or wider than the screen) is a focusable named region, so keys can scroll it.
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cx } from "./ui";

export interface Column<R> {
  key: string;
  header: ReactNode;
  /** default: row[key] */
  render?: (row: R, index: number) => ReactNode;
  /** Andrew IDs, course numbers, section keys, times */
  mono?: boolean;
  /** right-aligned tabular figures */
  num?: boolean;
  width?: number | string;
  className?: string;
}

export function RuledTable<R>({
  columns,
  rows,
  rowKey,
  caption,
  zebra = true,
  stickyHeader = true,
  maxHeight,
  tight,
  selectedKey,
  onSelect,
  rowClassName,
  empty = "Nothing to show.",
}: {
  columns: Column<R>[];
  rows: R[];
  rowKey: (row: R, index: number) => string;
  /** accessible name (rendered visually hidden) */
  caption?: string;
  zebra?: boolean;
  stickyHeader?: boolean;
  /** scroll inside the table box (header sticks to the box; the box is a focusable region named by `caption`).
   *  Without it the box only scrolls sideways, so a sticky header has nothing to stick to. */
  maxHeight?: number | string;
  tight?: boolean;
  selectedKey?: string | null;
  onSelect?: (row: R, index: number) => void;
  rowClassName?: (row: R, index: number) => string | undefined;
  empty?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const next = el.scrollWidth > el.clientWidth + 1;
      setScrolls((prev) => (prev === next ? prev : next));
    };
    const ro = new ResizeObserver(() => {
      if (frame) return;
      frame = requestAnimationFrame(update);
    });
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    update();
    return () => {
      if (frame) cancelAnimationFrame(frame);
      ro.disconnect();
    };
  }, []);
  const keyDown = (e: KeyboardEvent, row: R, i: number) => {
    if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    onSelect?.(row, i);
  };
  return (
    <div
      ref={ref}
      className={cx("ruled-wrap", maxHeight !== undefined && "ruled-wrap--scroll")}
      style={{ maxHeight }}
      {...((maxHeight !== undefined || scrolls) && { tabIndex: 0, role: "region", "aria-label": caption })}
    >
      <table className={cx("ruled", zebra && "ruled--zebra", stickyHeader && "ruled--sticky", tight && "ruled--tight")}>
        {caption && <caption className="sr-only">{caption}</caption>}
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col" className={cx(c.num && "num", c.className)} style={{ width: c.width }}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr className="ruled-empty">
              <td colSpan={columns.length}>{empty}</td>
            </tr>
          )}
          {rows.map((row, i) => {
            const key = rowKey(row, i);
            return (
              <tr
                key={key}
                className={cx(onSelect && "is-selectable", rowClassName?.(row, i))}
                aria-current={onSelect && key === selectedKey ? "true" : undefined}
                tabIndex={onSelect ? 0 : undefined}
                onClick={onSelect && (() => onSelect(row, i))}
                onKeyDown={onSelect && ((e) => keyDown(e, row, i))}
              >
                {columns.map((c) => (
                  <td key={c.key} className={cx(c.mono && "mono", c.num && "num", c.className)}>
                    {c.render ? c.render(row, i) : ((row as Record<string, ReactNode>)[c.key] ?? "")}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
