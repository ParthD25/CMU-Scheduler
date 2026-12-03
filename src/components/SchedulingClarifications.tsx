"use client";

import { useState, type FormEvent } from "react";
import { buildCheck, saveSchedulingClarification, saveSectionClarification } from "@/lib/api";
import { errorText } from "@/lib/files";
import type { SchedulingClarification, SchedulingClarificationAction, SchedulingReviewSnapshot, SectionClarification, SectionClarificationAction } from "@/lib/types";
import { useApp } from "./AppProvider";
import { Button, Field, Notice } from "./ui";
import s from "./CheckPanel.module.css";

export function StaffRequirementReview({ termId, runId, versionId }: { termId: string; runId: string; versionId: string }) {
  const { user } = useApp();
  const [review, setReview] = useState<SchedulingReviewSnapshot>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);

  async function load() {
    setLoading(true);
    setError("");
    setReview(undefined);
    setLoaded(false);
    try {
      const result = await buildCheck(termId, { runId, versionId, reviewOnly: true }, { accountUid: user.uid });
      setReview(result.review);
      setLoaded(true);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div id="staff-requirements" className={s.staffReview}>
      {review?.recorded && review.unmetCourses.length > 0 && !review.clarificationsUnavailable && !loading && (
        <SchedulingClarifications termId={termId} runId={runId} review={review} />
      )}
      {error && <Notice tone="warn">{error}</Notice>}
      {review && !review.recorded && <Notice tone="warn">Some flags could not be recorded. Reload to retry.</Notice>}
      {review?.clarificationsUnavailable && <Notice tone="warn">Saved answers could not be loaded. Reload to retry.</Notice>}
      {loaded && !review?.unmetCourses.length && !loading && <p role="status">This draft has no unmet requirements to clarify.</p>}
      <div className={s.row}>
        <Button size="sm" disabled={loading} onClick={() => void load()}>
          {loading ? "Loading staff review…" : loaded ? "Reload staff review" : "Review unmet requirements"}
        </Button>
      </div>
    </div>
  );
}

type ClarificationAction = SchedulingClarificationAction | SectionClarificationAction;
const answerLabel: Record<ClarificationAction, string> = {
  keep_unplaced: "Keep unplaced for this version",
  intentional: "Change was intentional",
  correct_upload: "Correct the current upload",
  other: "Other",
};

export function SchedulingClarifications({
  termId, runId, review, sectionOfferings = false,
}: {
  termId: string;
  runId: string;
  review: SchedulingReviewSnapshot;
  sectionOfferings?: boolean;
}) {
  const { user } = useApp();
  const [answers, setAnswers] = useState<(SchedulingClarification | SectionClarification)[]>((sectionOfferings ? review.sectionClarifications : review.clarifications) ?? []);
  const [selectedCourse, setCourse] = useState("");
  const [action, setAction] = useState<ClarificationAction | "">("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const [message, setMessage] = useState("");
  const courseList = sectionOfferings ? review.sectionChanges?.courses.map(({ course }) => course) ?? [] : review.unmetCourses;
  const open = courseList.filter((course) => !answers.some((answer) => answer.course === course));
  const course = open.includes(selectedCourse) ? selectedCourse : open[0];
  const options: ClarificationAction[] = sectionOfferings ? ["intentional", "correct_upload", "other"] : ["keep_unplaced", "other"];
  const title = sectionOfferings ? "Clarify changes in section offerings" : "Clarify unmet requirements";

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !course || !action || (action === "other" && !note.trim())) return;
    setSaving(true);
    setProblem("");
    setMessage("");
    try {
      const body = { runId, versionId: review.versionId, course, ...(action === "other" ? { note } : {}) };
      const account = { accountUid: user.uid };
      const answer = action === "intentional" || action === "correct_upload" || (action === "other" && sectionOfferings)
        ? await saveSectionClarification(termId, { ...body, action }, account)
        : await saveSchedulingClarification(termId, { ...body, action }, account);
      setAnswers((current) => [...current, answer]);
      setAction("");
      setNote("");
      setMessage(`Saved the answer for ${answer.course}.`);
    } catch (error) {
      setProblem(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-label={title} className={s.clarifications}>
      <p className={s.lead}><strong>{title}</strong></p>
      <p className={s.lead}>
        Each answer applies to your account and this draft version. Use Other to leave yourself a private note.
      </p>
      {answers.length > 0 && (
        <ul className={s.list} aria-label="Saved staff answers">
          {answers.map((answer) => (
            <li key={answer.course} className={s.item}>
              <p className={s.text}>{answer.course} · {answerLabel[answer.action]}</p>
              {answer.note && <p className={s.note}>{answer.note}</p>}
            </li>
          ))}
        </ul>
      )}
      {open.length > 0 && (
        <form onSubmit={(event) => void save(event)} className={s.clarifications}>
          <div className={s.row}>
            <Field label="Course">
              <select value={course} disabled={saving} onChange={(event) => {
                setCourse(event.target.value);
                setAction("");
                setNote("");
                setProblem("");
              }}>
                {open.map((value) => <option key={value}>{value}</option>)}
              </select>
            </Field>
            <Field label="Staff answer">
              <select value={action} disabled={saving} onChange={(event) => {
                setAction(options.find((value) => value === event.target.value) ?? "");
              }}>
                <option value="">Choose an answer</option>
                {options.map((value) => <option key={value} value={value}>{answerLabel[value]}</option>)}
              </select>
            </Field>
          </div>
          {action === "other" && (
            <Field label="What needs clarification?" hint="This note is visible only to you in staff review.">
              <textarea rows={3} maxLength={500} required disabled={saving} value={note} onChange={(event) => setNote(event.target.value)} />
            </Field>
          )}
          <div className={s.row}>
            <Button variant="primary" size="sm" type="submit" disabled={saving || !action || (action === "other" && !note.trim())}>
              {saving ? "Saving…" : "Save answer"}
            </Button>
          </div>
        </form>
      )}
      {problem && <Notice tone="warn">{problem}</Notice>}
      {message && <p className={s.fixes} role="status">{message}</p>}
    </section>
  );
}
