import type { Metadata } from "next";
import Link from "next/link";
import { ArrowDown, ArrowUpRight, GitBranch, LockKeyhole, SlidersHorizontal } from "lucide-react";
import { SceneArt } from "./SceneArt";
import { WeekScene } from "./WeekScene";
import { FIGURES_SOURCE, FIGURE_ROWS, SHEETS, STAGES } from "./scene-data";
import s from "./page.module.css";

export const metadata: Metadata = {
  title: "Program Scheduler · Parth Dave",
  description:
    "Four school workbooks in; a first-semester schedule out, with no Monday–Thursday conflicts and every placement open to review. A Heinz College team project.",
};

const GLOSSARY = [
  ["Section letter", "which section of a course a student takes"],
  ["Either/or group", "one course from a set"],
  ["Core", "a course the program requires"],
  ["Mini 2", "the second half of the semester"],
  ["TBA", "no meeting time yet"],
  ["Sibling section", "another section of the same course"],
] as const;

export default function Showcase() {
  return (
    <main className={s.page}>
      <header className={s.header}>
        <Link href="https://parthdave.me" className={s.wordmark}>
          Parth Dave <span>/ Selected work</span>
        </Link>
        <Link href="/signin" className={s.nav}>
          Staff sign-in <ArrowUpRight size={14} />
        </Link>
      </header>

      <WeekScene
        copy={
          <>
            <p className={s.kicker}>Heinz College · Program Scheduler</p>
            <span className={s.bar} aria-hidden />
            <h1 className={s.title}>A term, taken apart and put back together.</h1>
            <p className={s.lede}>
              Four school workbooks in. A first-semester schedule out, with no Monday–Thursday conflicts and every
              placement open to review.
            </p>
            <div className={s.actions}>
              <Link href="/signin" className={s.primary}>
                Staff sign-in <ArrowUpRight size={15} />
              </Link>
              <a href="#in-words" className={s.secondary}>
                Read it in words <ArrowDown size={15} />
              </a>
            </div>
          </>
        }
      >
        <SceneArt />
      </WeekScene>

      <section className={s.words} id="in-words" aria-labelledby="in-words-title">
        <div>
          <p className={s.kicker}>The same term, in words</p>
          <h2 id="in-words-title">What the scheduling office hands over, and what comes back.</h2>
          <ul className={s.inputs}>
            {SHEETS.map((sheet) => (
              <li key={sheet.n}>
                <span className={s.number}>{sheet.n}</span> <strong>{sheet.name}</strong> — {sheet.spec}
              </li>
            ))}
          </ul>
        </div>
        <ol className={s.stages}>
          {STAGES.map((text, i) => (
            <li key={i}>
              <span className={s.number}>{String(i + 1).padStart(2, "0")}</span>
              <p>{text}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className={s.figures} aria-labelledby="figures-title">
        <h2 id="figures-title" className={s.kicker}>
          One term, checked
        </h2>
        <dl>
          {FIGURE_ROWS.map((f) => (
            <div key={f.label}>
              <dt>{f.label}</dt>
              <dd className={s.figure}>{f.value.toLocaleString("en-US")}</dd>
              {f.note && <dd className={s.note}>{f.note}</dd>}
            </div>
          ))}
        </dl>
        <p className={s.source}>{FIGURES_SOURCE}. No real student records are used anywhere on this page.</p>
      </section>

      <section className={s.engineering}>
        <div>
          <p className={s.kicker}>Under the surface</p>
          <h2>Built around trust and reversibility.</h2>
          <p>A Next.js workspace, a Python scheduling engine, and Firebase Authentication and Firestore.</p>
          <dl className={s.glossary}>
            {GLOSSARY.map(([term, meaning]) => (
              <div key={term}>
                <dt>{term}</dt>
                <dd>{meaning}</dd>
              </div>
            ))}
          </dl>
        </div>
        <div className={s.details}>
          <article>
            <GitBranch size={20} aria-hidden />
            <div>
              <h3>A history you can return to</h3>
              <p>Versioned runs and edits, restore operations, and transactions that reject stale concurrent updates.</p>
            </div>
          </article>
          <article>
            <SlidersHorizontal size={20} aria-hidden />
            <div>
              <h3>Automation with a review step</h3>
              <p>Conflict checks, manual overrides and export preflight. Staff remain responsible for registration in S3.</p>
            </div>
          </article>
          <article>
            <LockKeyhole size={20} aria-hidden />
            <div>
              <h3>Private by design</h3>
              <p>Individual account approval, role checks and browser-side removal of personal columns. Development uses synthetic data.</p>
            </div>
          </article>
        </div>
      </section>

      <section className={s.status}>
        <span className={s.statusDot} aria-hidden />
        <div>
          <h3>Working prototype · ongoing team project</h3>
          <p>
            Checked against the F26 Set B fixture: four synthetic school workbooks and {FIGURE_ROWS[0].value.toLocaleString("en-US")} course
            requests, with an end-to-end browser workflow. The week on this page is illustrative and synthetic.
          </p>
        </div>
      </section>

      <footer className={s.footer}>
        <p>Parth Dave · Team 10 · Carnegie Mellon University</p>
        <div>
          <a href="https://parthdave.me">
            Portfolio <ArrowUpRight size={14} />
          </a>
          <Link href="/signin">
            Staff sign-in <ArrowUpRight size={14} />
          </Link>
        </div>
      </footer>
    </main>
  );
}
