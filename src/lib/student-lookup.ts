// Find a student by the ID or name Erin typed. With the term secret, the typed Andrew ID is hashed
// in the browser (same HMAC as Upload) and matched to the stored s + 7 hex. The original
// stays in this browser only.

export type StudentLookup = { andrewId: string; name?: string };

export function formatStudent(id: string, name?: string | null): string {
  const n = name?.trim();
  return n ? `${id} · ${n}` : id;
}

export function studentNameOf(students: readonly StudentLookup[] | undefined, id: string): string {
  return students?.find((s) => s.andrewId === id)?.name?.trim() || "";
}

function lookupRows(ids: readonly string[] | readonly StudentLookup[]): StudentLookup[] {
  if (!ids.length) return [];
  return typeof ids[0] === "string"
    ? (ids as readonly string[]).map((andrewId) => ({ andrewId }))
    : [...(ids as readonly StudentLookup[])];
}

export function resolveStudentId(
  query: string,
  ids: readonly string[] | readonly StudentLookup[],
  hashed: string | null = null,
): string | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const rows = lookupRows(ids);
  const exact = rows.find((s) => s.andrewId.toLowerCase() === q);
  if (exact) return exact.andrewId;
  if (hashed) {
    const hit = rows.find((s) => s.andrewId.toLowerCase() === hashed.trim().toLowerCase());
    if (hit) return hit.andrewId;
  }
  const exactName = rows.filter((s) => (s.name ?? "").trim().toLowerCase() === q);
  if (exactName.length === 1) return exactName[0].andrewId;
  const partial = rows.filter(
    (s) =>
      s.andrewId.toLowerCase().includes(q) || (s.name ?? "").toLowerCase().includes(q),
  );
  return partial.length === 1 ? partial[0].andrewId : null;
}

export function resolveProgramFilter(stored: string | null | undefined, names: readonly string[]): string {
  if (stored === "") return "";
  if (stored && names.includes(stored)) return stored;
  return "";
}

/** Replace typed original IDs with stored hashes. Program codes and unknown tokens stay as typed. */
export async function redactStudentIds(
  text: string,
  hash: (id: string) => Promise<string>,
  knownHashed: ReadonlySet<string>,
): Promise<string> {
  const parts = text.split(/([^a-zA-Z0-9._-]+)/);
  const out: string[] = [];
  for (const part of parts) {
    if (!/^[a-zA-Z][a-zA-Z0-9._-]{1,20}$/.test(part)) {
      out.push(part);
      continue;
    }
    const hashed = await hash(part);
    if (knownHashed.has(hashed)) out.push(hashed);
    else if (knownHashed.has(part) || knownHashed.has(part.toLowerCase())) out.push(part);
    else out.push(part);
  }
  return out.join("");
}

export function groupStudentsByProgram<T extends { program: string; andrewId: string }>(
  students: readonly T[],
  program: string,
): { program: string; students: T[] }[] {
  const filtered = students
    .filter((s) => !program || s.program === program)
    .slice()
    .sort((a, b) => a.program.localeCompare(b.program) || a.andrewId.localeCompare(b.andrewId));
  const groups = new Map<string, T[]>();
  for (const s of filtered) {
    groups.set(s.program, [...(groups.get(s.program) ?? []), s]);
  }
  return [...groups.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([name, rows]) => ({ program: name, students: rows }));
}
