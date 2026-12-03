// 2026-11-20 (the owner, 2026-11-19 late; 2026-11-20 external review): before a build the app asks ONE question, "Place
// students in classes with no set time (TBA)?", yes or no, and remembers the answer for the term
// (term.settingsDefaults.placeTba). Every build path asks through placeTbaFor: the Build page, Upload's Build schedule
// and the Dashboard (build-schedule.ts onTbaQuestion). The question is raised only for a class with no set time an
// in-scope student still needs after exemptions and placements (tbaClassesInBuild). A build that cannot show the dialog
// (no `ask`) leaves TBA classes out: the safe default is to place nobody new in them, keep the office's own rows and
// list each required class left out under Needs attention (the build plan's section 6). A build whose programs need no
// class with no set time has nothing to ask and builds as today. Pure (no React): node --test. The dialog is
// components/TbaQuestionDialog.tsx.
import { tbaClassesInBuild } from "./section-kind";
import type { Dataset, Term } from "./types";

/** What the dialog is told: the sections with no set time this build could place students in (sorted keys). */
export interface TbaQuestion {
  classes: string[];
  /** the term asked about, so the dialog's hook can remember the answer for the page's life */
  termId?: string;
}

/** The term's answer, or undefined while it has not answered (the key missing from its settingsDefaults). */
export const tbaAnswerOf = (term: Pick<Term, "settingsDefaults">): boolean | undefined => {
  const v: unknown = term.settingsDefaults?.placeTba;
  return typeof v === "boolean" ? v : undefined;
};

/** The answer a build runs with. An answered term: its answer, nothing asked. No class with no set time an in-scope
 *  student still needs: true, nothing asked or saved (there is nothing to place, so the answer is moot). No `ask` (a
 *  caller that cannot show the dialog): false, the safe default, so the build leaves TBA classes out; nothing is saved,
 *  so the term stays unanswered and the Build page, Upload and the Dashboard still ask next time. Otherwise the question
 *  is asked once: Back (null) gives "back" and saves nothing; Yes or No is saved to the term first (`save`), then
 *  returned. */
export async function placeTbaFor(args: {
  term: Pick<Term, "settingsDefaults"> & Partial<Pick<Term, "id">>;
  dataset: Pick<Dataset, "sections" | "programs" | "students" | "exemptions"> & Partial<Pick<Dataset, "placementGroups" | "placements" | "exemptRules">>;
  programs: readonly string[];
  ask?: (q: TbaQuestion) => Promise<boolean | null>;
  save: (answer: boolean) => Promise<void>;
}): Promise<boolean | "back"> {
  const answered = tbaAnswerOf(args.term);
  if (answered !== undefined) return answered;
  const classes = tbaClassesInBuild(args.dataset, args.programs);
  if (!classes.length) return true; // nothing a student needs has no set time: nothing to place, nothing to save
  if (!args.ask) return false; // a build that cannot ask leaves TBA classes out (the safe default); the term stays unanswered
  const answer = await args.ask({ classes, ...(args.term.id ? { termId: args.term.id } : {}) });
  if (answer === null) return "back";
  await args.save(answer);
  return answer;
}

/** A term's settings defaults without its TBA answer (placeTba), for a new term copied from it (store.ts createTerm):
 *  the answer is the term's own, so the new term asks again. 2026-11-20 (the build plan 4): also without the
 *  preferences setting (usePreferences), so a new term starts with it off. */
export const withoutTbaAnswer = (v: Readonly<Record<string, unknown>>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(v).filter(([k]) => k !== "placeTba" && k !== "usePreferences"));

/** "93-861 A", "93-861 A and 94-125 A", "93-861 A, 94-125 A and 95-700 B"; past `max`, "and N more". */
export function classList(classes: readonly string[], max = 5): string {
  if (classes.length > max) return `${classes.slice(0, max).join(", ")} and ${classes.length - max} more`;
  if (classes.length <= 1) return classes.join("");
  return `${classes.slice(0, -1).join(", ")} and ${classes[classes.length - 1]}`;
}

/** The dialog's lead: "1 class in this build has no set time this term (TBA): 93-861 A." */
export const tbaLead = (classes: readonly string[]): string =>
  `${classes.length} ${classes.length === 1 ? "class in this build has" : "classes in this build have"} no set time this term (TBA): ${classList(classes)}.`;

export const TBA_TITLE = "Classes with no set time";
export const TBA_QUESTION = "Place students in classes with no set time?";
export const TBA_YES_LINE = "Yes: students are placed in them, as before.";
export const TBA_NO_LINE = "No: nobody is placed in them. Needs attention lists each required class left out, so you can see what is missing.";
export const TBA_KEPT = "Your answer is kept for this term. You can change it on the Build page under 2. Policies.";
export const TBA_YES = "Yes, place students";
export const TBA_NO = "No, leave them out";
export const TBA_BACK = "Back";

/** The Build page's Policies row. */
export const TBA_POLICY_LABEL = "Place students in classes with no set time (TBA)";
export function tbaPolicyWords(answer: boolean | undefined, classes: readonly string[], closed = false): string[] {
  const lines = [
    answer === undefined
      ? "Not answered yet. The next build asks first."
      : answer
        ? "Students can be placed in classes with no set time."
        : "The build leaves classes with no set time out and lists the students under Needs attention.",
    classes.length ? `Classes with no set time this term: ${classList(classes)}.` : "Every class in this build has a set time.",
  ];
  if (closed) lines.push("This term is closed: the answer is not saved.");
  return lines;
}
