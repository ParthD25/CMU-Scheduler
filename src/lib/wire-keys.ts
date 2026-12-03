// Engine wire format: snake_case on the wire (contract §0 "Casing"), camelCase in the browser. Pure: safe for
// node:test. Keys that are DATA, not field names, are copied verbatim on both legs: file names, column mappings,
// Andrew IDs (exemptions, placements, preferences), placement-group ids (placements), program codes (students_by_program,
// program_map). Camel-casing a placement-group id ("ppm_stats" -> "ppmStats") made the browser's choice logic blind
// to the Master's exam placements while placementGroups[].id kept the snake_case id.
const VERBATIM = new Set(["files", "mapping", "exemptions", "placements", "preferences", "exempt_rules", "exemptRules", "students_by_program", "studentsByProgram", "program_map", "programMap"]);
const toCamel = (k: string) => (/^[a-z][a-z0-9_]*$/.test(k) ? k.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase()) : k);
const toSnake = (k: string) => (/^[a-z][a-zA-Z0-9]*$/.test(k) ? k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`) : k);

export function mapKeys(value: unknown, key: (k: string) => string): unknown {
  if (Array.isArray(value)) return value.map((v) => mapKeys(v, key));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [key(k), VERBATIM.has(k) ? v : mapKeys(v, key)]));
}
export const camelKeys = (v: unknown) => mapKeys(v, toCamel);
export const snakeKeys = (v: unknown) => mapKeys(v, toSnake);
/** The camelCase form an older stored dataset may carry for a snake_case placement-group id. */
export const camelOf = toCamel;
