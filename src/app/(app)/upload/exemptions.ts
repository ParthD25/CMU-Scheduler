import { parseCsv, toCsv } from "./csv";

/** A capitalised word of letters only ("Lovelace", "Ada"): a name, never read as an Andrew ID (2026-11-05: a pasted list
 *  of names used to become the IDs "ada" and "lovelace"). Andrew IDs are lower case, often with digits. */
const NAME_WORD = /^[A-Z][a-z][A-Za-z.'-]*$/;

/** Andrew IDs pulled out of a messy office paste (bare IDs, "Last, First - id", "First Last - id", commas, tabs,
 *  semicolons, new lines), plus the words skipped as names so the page can say so. */
export function extractAndrewIdsDetailed(pasted: string): { ids: string[]; names: string[] } {
  const text = pasted.replace(/\u00a0/g, " ").trim();
  const ids: string[] = [];
  const names: string[] = [];
  if (!text) return { ids, names };
  const seen = new Set<string>();
  const take = (raw: string) => {
    if (NAME_WORD.test(raw)) {
      if (!names.includes(raw)) names.push(raw);
      return;
    }
    const id = raw.toLowerCase();
    if (/^[a-z][a-z0-9]{1,15}$/.test(id) && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  };
  // "First Last - andrewid" / "Last, First – andrewid" (en dash) / "… — andrewid": the ID after a spaced dash ends the
  // entry, and the words before it are the name (a hyphenated name such as "Mary-Jane" has no space before its dash).
  // Entries are split on commas, semicolons, pipes and slashes first (PR #131 review: "Ada Lovelace - al12, Grace
  // Hopper - gh12" on one line is two entries, both IDs kept); "Last, First - id" then reads as a name word plus an
  // entry, which gives the same ID.
  const dashId = /\s[-–—]\s*([A-Za-z][A-Za-z0-9]{1,15})\s*$/;
  const nameWords = (s: string) => {
    for (const w of s.split(/[\s\t]+/).filter(Boolean)) {
      const word = w.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9.'-]+$/g, "");
      if (word && !names.includes(word)) names.push(word);
    }
  };
  const bare = (entry: string) => {
    for (const tok of entry.split(/[\s\t]+/).filter(Boolean)) {
      const raw = tok.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "");
      if (raw) take(raw);
    }
  };
  // A token with a digit is an Andrew ID wherever it sits (no surname has one); a surname has none.
  const hasDigit = (entry: string) => /^[A-Za-z][A-Za-z0-9]{1,15}$/.test(entry) && /\d/.test(entry);
  for (const line of text.split(/\r?\n/)) {
    // Semicolons, pipes and slashes separate independent entries ("ab1; Grace Hopper - gh12" keeps ab1). Within an
    // entry, a comma before a "… - id" part is a surname continuation ("DE LA CRUZ, Maria - mc12": the surname is
    // never an ID, whatever its case), unless the part is an ID with a digit; parts after the last dashed one are
    // bare IDs ("Lovelace, Ada - al12, ab9" keeps ab9). PR #131 reviews.
    for (const entry of line.split(/[;|/]+/).map((e) => e.trim()).filter(Boolean)) {
      let pending: string[] = [];
      for (const part of entry.split(/,+/).map((e) => e.trim()).filter(Boolean)) {
        const m = dashId.exec(` ${part}`);
        if (m) {
          for (const p of pending) (hasDigit(p) ? bare : nameWords)(p); // in paste order: an ID before the entry first
          pending = [];
          const id = m[1].toLowerCase();
          if (!seen.has(id)) {
            seen.add(id);
            ids.push(id);
          }
          nameWords(` ${part}`.slice(0, m.index));
          continue;
        }
        pending.push(part);
      }
      for (const p of pending) bare(p);
    }
  }
  return { ids, names };
}

/** Pull Andrew IDs out of messy office pastes: bare IDs, "Last, First - id", "First Last - id", commas, tabs. */
export function extractAndrewIds(pasted: string): string[] {
  return extractAndrewIdsDetailed(pasted).ids;
}

/** The course box: one or more course numbers ("95-703", "95703, 95-796", "95-703 95-796"), or one exact course name. */
export function exemptionCourses(courseInput: string, sections: readonly { course: string; title: string }[]): string[] {
  const input = courseInput.trim();
  const tokens = input.split(/[\s,;/]+/).filter(Boolean);
  if (tokens.length && tokens.every((t) => /^\d{2}-?\d{3}$/.test(t))) {
    return [...new Set(tokens.map((t) => t.replace(/^(\d{2})-?(\d{3})$/, "$1-$2")))];
  }
  const matches = [...new Set(sections.filter((s) => s.title.trim().toLowerCase() === input.toLowerCase()).map((s) => s.course))];
  if (matches.length !== 1) throw new Error("Enter one or more course numbers (95-703, 95-796), or an exact course name from the checked sections.");
  return matches;
}

/** A pasted list of Andrew IDs, each exempt from every course in the course box; identity is always the ID, never the
 *  name. `names` are the pasted words skipped as names (shown, never guessed into an ID). */
export function exemptionList(courseInput: string, pasted: string, sections: readonly { course: string; title: string }[], previous = "") {
  const courses = exemptionCourses(courseInput, sections);
  const { ids, names } = extractAndrewIdsDetailed(pasted);
  if (!ids.length) {
    throw new Error(
      names.length
        ? `These look like names, not Andrew IDs: ${names.slice(0, 4).join(", ")}${names.length > 4 ? "…" : ""}. Paste Andrew IDs (bare, or lines like First Last - abc12).`
        : "Paste at least one Andrew ID (bare IDs, or lines like First Last - abc12).",
    );
  }
  if (ids.length > 50000) throw new Error("Paste at most 50,000 IDs at a time.");
  const rows = previous ? parseCsv(previous) : [["andrew_id", "course"]];
  if (rows[0]?.join(",") !== "andrew_id,course")
    throw new Error("To add to an existing file, use a CSV with andrew_id,course headers. Your existing file has been kept.");
  const seen = new Set(rows.slice(1).map((row) => row.join("\u0000")));
  let added = 0;
  for (const course of courses) {
    for (const id of ids) {
      if (!seen.has(`${id}\u0000${course}`)) {
        seen.add(`${id}\u0000${course}`);
        rows.push([id, course]);
        added++;
      }
    }
  }
  return { csv: toCsv(rows), course: courses.join(", "), courses, count: ids.length, added, names, entries: rows.slice(1) };
}
