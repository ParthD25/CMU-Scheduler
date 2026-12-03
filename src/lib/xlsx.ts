// In-browser .xlsx/.xlsm editing with no dependency, so Upload and the re-import can drop PII columns and pseudonymize
// Andrew IDs before a spreadsheet leaves the browser (as they do for a CSV). Reads the zip (methods 0 and 8), edits one
// worksheet's cells as text and re-zips; every other part keeps its exact bytes, except that a write marks the workbook
// for recalculation on open (xl/workbook.xml), when asked sets or removes the document description (docProps/core.xml),
// only when cells are highlighted (highlightCells), adds one fill and the cell styles that use it (xl/styles.xml), and,
// when asked (setNoticeSheet, round 8.2), removes an earlier notice tab and adds a new last one that the workbook opens
// on: the tab's part, its relationship, content type and <sheet> entry, the open tab in xl/workbook.xml, and
// tabSelected in the other sheets. docProps/app.xml (Excel's list of tab names) is left as it was: Excel rebuilds it.
// The XML is handled with small regexes rather than DOMParser so the same code runs in Node for xlsx.test.mjs.
// No imports, so `node --test src/lib/xlsx.test.mjs` can load this file directly.

type Bytes = Uint8Array<ArrayBuffer>;
const MAX_ENTRIES = 200;
const MAX_ENTRY_BYTES = 30_000_000; // scheduler/ingest.py MAX_UNZIPPED_BYTES

export const isXlsx = (name: string) => /\.xls[xm]$/i.test(name);
/** 0 -> "A", 27 -> "AB" */
export const colLetter = (i: number): string =>
  (i >= 26 ? colLetter(Math.floor(i / 26) - 1) : "") + String.fromCharCode(65 + (i % 26));
const colIndex = (l: string) => [...l.toUpperCase()].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

// ---------- XML: el() matches one element as [prefix, attributes, content]; these elements never nest ----------
const el = (tag: string, flags = "g") =>
  new RegExp(`<(\\w+:)?${tag}\\b([^>]*?)(?:\\/>|>([\\s\\S]*?)<\\/\\1${tag}>)`, flags);
const unescape = (s: string) =>
  s.replace(/&(?:(amp)|(lt)|(gt)|(quot)|(apos)|#x([0-9a-f]+)|#(\d+));/gi, (_, a, l, g, q, p, x, d) =>
    a ? "&" : l ? "<" : g ? ">" : q ? '"' : p ? "'" : String.fromCodePoint(parseInt(x ?? d, x ? 16 : 10)),
  );
const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (s: string) => escape(s).replace(/"/g, "&quot;");
const attr = (attrs: string, name: string) =>
  unescape(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(["'])(.*?)\\1`).exec(attrs)?.[2] ?? "");
/** `attrs` with `name="value"`: the existing attribute's value replaced, else the attribute appended. */
const withAttr = (attrs: string, name: string, value: string) => {
  const re = new RegExp(`(\\s${name}\\s*=\\s*)(["'])[^"']*\\2`);
  return re.test(attrs) ? attrs.replace(re, (_, pre: string) => `${pre}"${value}"`) : `${attrs.replace(/\s+$/, "")} ${name}="${value}"`;
};
/** Text of a shared or inline string: its <t> runs, without phonetic runs. */
const text = (xml: string) =>
  [...xml.replace(el("rPh"), "").matchAll(el("t"))].map((m) => unescape(m[3] ?? "")).join("");

interface Cell {
  col: number;
  header: boolean;
  xml: string;
  p: string;
  attrs: string;
  inner: string;
}
/** Rewrites each cell of a worksheet; fn returns the cell's new XML ("" removes it). */
function editCells(xml: string, fn: (c: Cell) => string): string {
  let first = true;
  let rowCount = 0;
  return xml.replace(el("row"), (row, _prefix, rowAttrs: string) => {
    const rowRef = attr(rowAttrs, "r");
    if (++rowCount > 50_001 || (rowRef && (!/^\d+$/.test(rowRef) || Number(rowRef) < 1 || Number(rowRef) > 50_001)))
      throw new Error("spreadsheet exceeds 50000 data rows or has an invalid row coordinate");
    const header = first;
    first = false;
    let col = -1;
    return row.replace(el("c"), (cell, p = "", attrs: string, inner = "") => {
      const coordinate = attr(attrs, "r");
      const ref = /^([A-Z]+)(\d+)$/i.exec(coordinate);
      if (coordinate && (!ref || Number(ref[2]) < 1 || Number(ref[2]) > 50_001))
        throw new Error("invalid spreadsheet cell coordinate");
      col = ref ? colIndex(ref[1]) : col + 1; // a cell may omit r: then it is the next column
      if (!Number.isSafeInteger(col) || col < 0 || col >= 200)
        throw new Error("spreadsheet exceeds 200 columns");
      return fn({ col, header, xml: cell, p, attrs, inner });
    });
  });
}
const sharedIndex = (c: { attrs: string; inner: string }) =>
  attr(c.attrs, "t") === "s" ? Number(unescape(el("v", "").exec(c.inner)?.[3] ?? "")) : null;

// ---------- zip ----------
interface Entry {
  name: string;
  nameBytes: Bytes;
  flags: number;
  method: number;
  time: number;
  date: number;
  crc: number;
  usize: number;
  raw: Bytes; // the data as stored (compressed)
}

/** The first 8 bytes of an OLE compound file: a password-protected workbook (Excel wraps the encrypted package in
 *  one) or a legacy .xls. Neither is a zip, so neither can be read here; the message says what to do. */
const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
export const OLE_FILE_MESSAGE = "This file is password-protected or an old .xls. Remove the password or save it as .xlsx.";

function readZip(bytes: Bytes): Entry[] {
  if (!bytes || bytes.length === 0) throw new Error("This file is empty");
  if (bytes.length >= 8 && OLE_MAGIC.every((b, i) => bytes[i] === b)) throw new Error(OLE_FILE_MESSAGE);
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new Error("This isn't a real Excel file — save it as .xlsx and try again");
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("This isn't a real Excel file — save it as .xlsx and try again");
  const count = dv.getUint16(eocd + 10, true);
  let at = dv.getUint32(eocd + 16, true);
  if (count === 0xffff || at === 0xffffffff || (eocd >= 20 && dv.getUint32(eocd - 20, true) === 0x07064b50))
    throw new Error("the file is a zip64 archive, which is not supported; save it again from Excel");
  if (count > MAX_ENTRIES) throw new Error(`the file has more than ${MAX_ENTRIES} parts`);
  const entries: Entry[] = [];
  for (let n = 0; n < count; n++) {
    if (at + 46 > bytes.length || dv.getUint32(at, true) !== 0x02014b50) throw new Error("the file is damaged");
    const [flags, method, time, date] = [8, 10, 12, 14].map((o) => dv.getUint16(at + o, true));
    const [crc, csize, usize] = [16, 20, 24].map((o) => dv.getUint32(at + o, true));
    const [nlen, xlen, clen] = [28, 30, 32].map((o) => dv.getUint16(at + o, true));
    const local = dv.getUint32(at + 42, true);
    const nameBytes = bytes.subarray(at + 46, at + 46 + nlen);
    const name = new TextDecoder().decode(nameBytes);
    if (csize === 0xffffffff || usize === 0xffffffff || local === 0xffffffff)
      throw new Error("the file is a zip64 archive, which is not supported; save it again from Excel");
    if (flags & 1) throw new Error("the file is password-protected");
    if (usize > MAX_ENTRY_BYTES) throw new Error(`${name} is over 30 MB unzipped`);
    if (local + 30 > bytes.length || dv.getUint32(local, true) !== 0x04034b50) throw new Error("the file is damaged");
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    if (start + csize > bytes.length) throw new Error("the file is damaged");
    entries.push({ name, nameBytes, flags, method, time, date, crc, usize, raw: bytes.subarray(start, start + csize) });
    at += 46 + nlen + xlen + clen;
  }
  return entries;
}

async function inflate(e: Entry): Promise<Bytes> {
  if (e.method === 0) return e.raw;
  if (e.method !== 8) throw new Error(`${e.name} uses an unsupported compression method`);
  const reader = new Blob([e.raw]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const parts: Bytes[] = [];
  let size = 0;
  for (let r = await reader.read(); !r.done; r = await reader.read()) {
    size += r.value.length;
    if (size > MAX_ENTRY_BYTES) {
      await reader.cancel();
      throw new Error(`${e.name} is over 30 MB unzipped`);
    }
    parts.push(r.value);
  }
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}

const CRC = new Uint32Array(256).map((_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});
export function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Little-endian fields: [value, 2 | 4 bytes]. */
function le(...fields: [number, number][]): Bytes {
  const b = new Uint8Array(fields.reduce((n, [, s]) => n + s, 0));
  const dv = new DataView(b.buffer);
  let o = 0;
  for (const [v, s] of fields) {
    if (s === 2) dv.setUint16(o, v, true);
    else dv.setUint32(o, v, true);
    o += s;
  }
  return b;
}

/** An Excel tab name: no []:*?/\, at most 31 characters ("" when nothing is left). */
const safeSheetName = (name: string) => name.replace(/[\[\]:*?/\\]/g, "-").slice(0, 31);

/** A tab name no other tab has, compared ignoring case as Excel does: on a clash " (2)", then " (3)" and so on, the
 *  name shortened so the whole stays within 31 characters. Excel also refuses a name that starts or ends with '. */
const uniqueSheetName = (wanted: string, taken: string[]) => {
  const base = safeSheetName(wanted).replace(/^'+|'+$/g, "").trim() || "Notice";
  const used = new Set(taken.map((n) => n.toLowerCase()));
  let name = base;
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base.slice(0, 31 - ` (${n})`.length).trimEnd()} (${n})`;
  return name;
};

/** Build a small .xlsx from named sheets of rows (first row = headers). Formula-looking text is prefixed with '. */
export async function writeSimpleXlsx(sheets: { name: string; rows: (string | number | boolean | null | undefined)[][] }[]): Promise<Bytes> {
  if (!sheets.length) throw new Error("A workbook needs at least one sheet.");
  const ns = "http://schemas.openxmlformats.org";
  const cell = (v: string | number | boolean | null | undefined, at: string) => {
    if (v === null || v === undefined || v === "") return "";
    if (typeof v === "number" && Number.isFinite(v)) return `<c r="${at}"><v>${v}</v></c>`;
    if (typeof v === "boolean") return `<c r="${at}" t="b"><v>${v ? 1 : 0}</v></c>`;
    let s = String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `<c r="${at}" t="inlineStr"><is><t xml:space="preserve">${escape(s)}</t></is></c>`;
  };
  const sheetXml = (rows: (string | number | boolean | null | undefined)[][]) => {
    if (rows.length > 50_001) throw new Error("spreadsheet exceeds 50000 data rows");
    const body = rows
      .map((row, i) => {
        if (row.length > 200) throw new Error("spreadsheet exceeds 200 columns");
        const cells = row.map((v, c) => cell(v, `${colLetter(c)}${i + 1}`)).join("");
        return `<row r="${i + 1}">${cells}</row>`;
      })
      .join("");
    return `<worksheet xmlns="${ns}/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`;
  };
  const names = sheets.map((s, i) => safeSheetName(s.name) || `Sheet${i + 1}`);
  const overrides = names
    .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
    .join("");
  const sheetTags = names
    .map((n, i) => `<sheet name="${escapeAttr(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join("");
  const rels = names
    .map((_, i) => `<Relationship Id="rId${i + 1}" Type="${ns}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
    .join("");
  const parts: Record<string, string> = {
    "[Content_Types].xml": `<Types xmlns="${ns}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${overrides}</Types>`,
    "_rels/.rels": `<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${ns}/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook xmlns="${ns}/spreadsheetml/2006/main" xmlns:r="${ns}/officeDocument/2006/relationships"><sheets>${sheetTags}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${ns}/package/2006/relationships">${rels}</Relationships>`,
  };
  names.forEach((_, i) => {
    parts[`xl/worksheets/sheet${i + 1}.xml`] = sheetXml(sheets[i].rows);
  });
  const enc = new TextEncoder();
  return writeZip(
    await Promise.all(
      Object.entries(parts).map(async ([name, content]) => {
        const data = enc.encode(content);
        const raw = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer());
        return { name, nameBytes: enc.encode(name), flags: 0, method: 8, time: 0, date: 0, crc: crc32(data), usize: data.length, raw };
      }),
    ),
  );
}

async function writeZip(entries: Entry[]): Promise<Bytes> {
  const parts: Bytes[] = [];
  const central: Bytes[] = [];
  let offset = 0;
  for (const e of entries) {
    // sizes go in the headers, so no data descriptor (flag bit 3); extra fields and comments are dropped
    const common: [number, number][] = [[20, 2], [e.flags & ~8, 2], [e.method, 2], [e.time, 2], [e.date, 2]];
    common.push([e.crc, 4], [e.raw.length, 4], [e.usize, 4], [e.nameBytes.length, 2], [0, 2]);
    const local = le([0x04034b50, 4], ...common);
    parts.push(local, e.nameBytes, e.raw);
    central.push(le([0x02014b50, 4], [20, 2], ...common, [0, 2], [0, 2], [0, 2], [0, 4], [offset, 4]), e.nameBytes);
    offset += local.length + e.nameBytes.length + e.raw.length;
  }
  const cdSize = central.reduce((n, b) => n + b.length, 0);
  const n = entries.length;
  const eocd = le([0x06054b50, 4], [0, 2], [0, 2], [n, 2], [n, 2], [cdSize, 4], [offset, 4], [0, 2]);
  return new Uint8Array(await new Blob([...parts, ...central, eocd]).arrayBuffer());
}

/** Named entries from a zip built by `writeZipOfFiles` (or an .xlsx). */
export async function unzipNamedFiles(bytes: Uint8Array): Promise<{ name: string; data: Uint8Array }[]> {
  const entries = readZip(bytes as Bytes);
  return Promise.all(entries.map(async (e) => ({ name: e.name, data: await inflate(e) })));
}

/** Zip entry names made unique, case-insensitively: a repeat gets " (2)", " (3)"… before its extension. */
export function uniqueEntryNames(names: readonly string[]): string[] {
  const seen = new Set<string>();
  return names.map((name) => {
    let out = name;
    for (let n = 2; seen.has(out.toLowerCase()); n++) {
      const dot = name.lastIndexOf(".");
      const slash = name.lastIndexOf("/");
      out = dot > slash ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
    }
    seen.add(out.toLowerCase());
    return out;
  });
}

/** Zip named files (e.g. one advisor workbook per program) for a single download. */
export async function writeZipOfFiles(files: { name: string; data: Uint8Array }[]): Promise<Uint8Array> {
  if (!files.length) throw new Error("A zip needs at least one file.");
  const enc = new TextEncoder();
  // 2026-11-02 (SEC-001 review): two names can clean to the same entry ("a/b.xlsx" and "a-b.xlsx"); each keeps its own
  const names = uniqueEntryNames(files.map((f) => f.name));
  return writeZip(
    await Promise.all(
      files.map((f, i) => ({ ...f, name: names[i] })).map(async (f) => {
        const data = f.data;
        const raw = new Uint8Array(
          await new Response(new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer(),
        );
        return {
          name: f.name,
          nameBytes: enc.encode(f.name),
          flags: 0,
          method: 8,
          time: 0,
          date: 0,
          crc: crc32(data),
          usize: data.length,
          raw,
        };
      }),
    ),
  );
}

// ---------- created cells, recalculation, document description ----------
/** Where a new cell of a column takes its style from: the first data cell of the column with a value (a prefilled
 *  cell), else the first data cell of the column that has a style at all. Columns without either get no style. A cell
 *  whose value `sample` rejects (an EXEMPT cell, often greyed or struck through) is never the sample. */
function columnStyles(xml: string, sample?: (c: Cell) => boolean): Map<number, string> {
  const filled = new Map<number, string>();
  const any = new Map<number, string>();
  editCells(xml, (c) => {
    const s = attr(c.attrs, "s");
    if (s && !c.header) {
      const hasValue = /<(?:\w+:)?(?:v|is|f)\b/.test(c.inner);
      if (hasValue && sample && !sample(c)) return c.xml;
      if (!any.has(c.col)) any.set(c.col, s);
      if (!filled.has(c.col) && hasValue) filled.set(c.col, s);
    }
    return c.xml;
  });
  return new Map([...any, ...filled]);
}

/** setCells' `restyleBlanks`: the most common style (`s`, "0" when absent) of the data cells that hold a value `sample`
 *  accepts, per column of `columns` and across those columns together. Ties go to the style seen first. */
function placementStyles(
  xml: string,
  columns: ReadonlySet<number>,
  value: (c: Cell) => string,
  sample?: (value: string) => boolean,
): { byColumn: Map<number, string>; overall: string | undefined } {
  const perColumn = new Map<number, Map<string, number>>();
  const all = new Map<string, number>();
  editCells(xml, (c) => {
    if (c.header || !columns.has(c.col)) return c.xml;
    const v = value(c);
    if (!v.trim() || (sample && !sample(v))) return c.xml;
    const s = attr(c.attrs, "s") || "0";
    const counts = perColumn.get(c.col) ?? new Map<string, number>();
    counts.set(s, (counts.get(s) ?? 0) + 1);
    perColumn.set(c.col, counts);
    all.set(s, (all.get(s) ?? 0) + 1);
    return c.xml;
  });
  const top = (counts: Map<string, number>) => {
    let best: string | undefined;
    let most = 0;
    for (const [s, n] of counts) if (n > most) [best, most] = [s, n];
    return best;
  };
  return { byColumn: new Map([...perColumn].map(([col, counts]) => [col, top(counts)!])), overall: top(all) };
}

/** The light-yellow fill highlightCells gives a changed cell. */
export const HIGHLIGHT_RGB = "FFFFF2CC";
export const NO_STYLES_PART = "This workbook has no styles part, so the changed cells were not highlighted.";
export const NO_CELL_STYLES = "This workbook's styles part has no list of cell styles, so the changed cells were not highlighted.";

/** A <fill>'s content is highlightCells' own fill: a solid pattern whose foreground is HIGHLIGHT_RGB. */
const isHighlightFill = (fill: string) => {
  const pattern = el("patternFill", "").exec(fill);
  if (!pattern || attr(pattern[2], "patternType") !== "solid") return false;
  return attr(el("fgColor", "").exec(pattern[3] ?? "")?.[2] ?? "", "rgb").toUpperCase() === HIGHLIGHT_RGB;
};

/** The cell styles highlightCells added, in this workbook or in the earlier download it is a copy of (a DRAFT school
 *  master reused for the FINAL one), each mapped to the style it copied. A copy is a <cellXfs> entry whose fill is the
 *  solid HIGHLIGHT_RGB fill and whose previous entry is identical apart from fillId and applyFill (withHighlightStyles
 *  writes the base's look right before each copy, since two styles can differ by their fill alone); it maps to the
 *  first entry identical to that previous one in every way. A yellow entry without that pair is the workbook's own. */
export function highlightBases(stylesXml: string): Map<number, number> {
  const out = new Map<number, number>();
  const fills = [...(el("fills", "").exec(stylesXml)?.[3] ?? "").matchAll(el("fill"))];
  const yellow = new Set(fills.flatMap((m, i) => (isHighlightFill(m[3] ?? "") ? [String(i)] : [])));
  if (!yellow.size) return out;
  const xfs = [...(el("cellXfs", "").exec(stylesXml)?.[3] ?? "").matchAll(el("xf"))];
  // an entry's attributes in name order (the fill ones left out when asked) and its children
  const look = (m: RegExpMatchArray, withFill: boolean) => {
    const attrs = [...m[2].matchAll(/([\w:]+)\s*=\s*(["'])(.*?)\2/g)]
      .filter(([, name]) => withFill || (name !== "fillId" && name !== "applyFill"))
      .map(([, name, , v]) => `${name}=${v}`)
      .sort();
    return `${attrs.join(" ")}\u0000${m[3] ?? ""}`;
  };
  const apartFromFill = xfs.map((m) => look(m, false));
  const exact = xfs.map((m) => look(m, true));
  const lit = (i: number) => yellow.has(attr(xfs[i][2], "fillId"));
  for (let i = 1; i < xfs.length; i++) {
    if (!lit(i) || lit(i - 1) || apartFromFill[i] !== apartFromFill[i - 1]) continue;
    out.set(i, exact.indexOf(exact[i - 1]));
  }
  return out;
}

/** xl/styles.xml with one solid light-yellow fill appended to <fills> (its index is the number of fills already there)
 *  and, per base cell style, two <cellXfs> entries: the base again, then its copy using the new fill (applyFill="1"),
 *  so highlightBases can tell later which style a copy came from. Both counts are set to the real number of children.
 *  `styleFor` maps each base style to its copy's index. A part without <fills> (every styleSheet child is optional)
 *  first gets one with the two reserved fills, none and gray125, in schema order. null when the part has no <cellXfs>
 *  to extend. Namespace prefixes are kept. */
export function withHighlightStyles(stylesXml: string, bases: Iterable<number>): { xml: string; styleFor: Map<number, number> } | null {
  if (!el("cellXfs", "").test(stylesXml)) return null;
  let xml = stylesXml;
  let fills = el("fills", "").exec(xml);
  if (!fills) {
    // <fills> comes before <borders>, <cellStyleXfs> and <cellXfs>: placed before whichever of them is first
    const next = ["borders", "cellStyleXfs", "cellXfs"]
      .map((tag) => el(tag, "").exec(xml))
      .filter((m): m is RegExpExecArray => !!m)
      .sort((a, b) => a.index - b.index)[0];
    const p = next[1] ?? "";
    const reserved = `<${p}fills count="2"><${p}fill><${p}patternFill patternType="none"/></${p}fill><${p}fill><${p}patternFill patternType="gray125"/></${p}fill></${p}fills>`;
    xml = `${xml.slice(0, next.index)}${reserved}${xml.slice(next.index)}`;
    fills = el("fills", "").exec(xml)!;
  }
  const fp = fills[1] ?? "";
  const fillId = [...(fills[3] ?? "").matchAll(el("fill"))].length;
  const fill = `<${fp}fill><${fp}patternFill patternType="solid"><${fp}fgColor rgb="${HIGHLIGHT_RGB}"/><${fp}bgColor indexed="64"/></${fp}patternFill></${fp}fill>`;
  const found = fills;
  xml = xml.replace(found[0], () => `<${fp}fills${withAttr(found[2], "count", String(fillId + 1))}>${found[3] ?? ""}${fill}</${fp}fills>`);
  const xfs = el("cellXfs", "").exec(xml)!;
  const xp = xfs[1] ?? "";
  const list = [...(xfs[3] ?? "").matchAll(el("xf"))];
  const styleFor = new Map<number, number>();
  let added = "";
  for (const base of bases) {
    if (styleFor.has(base)) continue;
    const src = list[base] ?? list[0];
    const p = src?.[1] ?? xp;
    const own = src?.[2] ?? ' numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"';
    const xf = (attrs: string) => (src?.[3] === undefined ? `<${p}xf${attrs}/>` : `<${p}xf${attrs}>${src[3]}</${p}xf>`);
    added += xf(own) + xf(withAttr(withAttr(own, "fillId", String(fillId)), "applyFill", "1"));
    styleFor.set(base, list.length + 2 * styleFor.size + 1);
  }
  xml = xml.replace(xfs[0], () => `<${xp}cellXfs${withAttr(xfs[2], "count", String(list.length + 2 * styleFor.size))}>${xfs[3] ?? ""}${added}</${xp}cellXfs>`);
  return { xml, styleFor };
}

/** A new cell: an inline string, or a value-less styled cell when `value` is null. */
const newCell = (p: string, ref: string, style: string | undefined, value: string | null) =>
  value === null
    ? `<${p}c r="${ref}"${style ? ` s="${style}"` : ""}/>`
    : `<${p}c r="${ref}"${style ? ` s="${style}"` : ""} t="inlineStr"><${p}is><${p}t>${escape(value)}</${p}t></${p}is></${p}c>`;

/** Splices `adds` (each with its order number) into `inner` before the first existing child whose number is larger,
 *  else at the end; other content (extensions and the like) stays where it was. */
function spliceOrdered(inner: string, kids: { at: number; n: number }[], adds: { n: number; xml: string }[]): string {
  let out = "";
  let from = 0;
  for (const a of [...adds].sort((x, y) => x.n - y.n)) {
    const next = kids.find((k) => k.n > a.n && k.at >= from);
    const at = next ? next.at : inner.length;
    out += inner.slice(from, at) + a.xml;
    from = at;
  }
  return out + inner.slice(from);
}

/** Adds cells the sheet lacks (ref → full cell XML) in row and column order, creating a missing row where needed. */
function insertCells(xml: string, cells: Map<string, string>): string {
  const byRow = new Map<number, { n: number; xml: string }[]>();
  for (const [ref, cellXml] of cells) {
    const m = /^([A-Z]+)(\d+)$/i.exec(ref);
    const row = m ? Number(m[2]) : 0;
    const col = m ? colIndex(m[1]) : -1;
    if (!m || row < 1 || row > 50_001 || col < 0 || col >= 200) throw new Error("invalid spreadsheet cell coordinate");
    byRow.set(row, [...(byRow.get(row) ?? []), { n: col, xml: cellXml }]);
  }
  let rowCount = 0;
  xml = xml.replace(el("row"), (row, rp = "", rowAttrs: string, inner?: string) => {
    rowCount++;
    const r = Number(attr(rowAttrs, "r") || rowCount);
    const adds = byRow.get(r);
    if (!adds) return row;
    byRow.delete(r);
    let col = -1;
    const kids = [...(inner ?? "").matchAll(el("c"))].map((m) => {
      const ref = /^([A-Z]+)\d+$/i.exec(attr(m[2], "r"))?.[1];
      col = ref ? colIndex(ref) : col + 1;
      return { at: m.index, n: col };
    });
    return `<${rp}row${rowAttrs}>${spliceOrdered(inner ?? "", kids, adds)}</${rp}row>`;
  });
  if (byRow.size) {
    const sd = el("sheetData", "").exec(xml);
    if (!sd) throw new Error("The worksheet has no sheetData element.");
    const [whole, sp = "", sdAttrs, inner = ""] = sd;
    const kids = [...inner.matchAll(el("row"))].map((m, i) => ({ at: m.index, n: Number(attr(m[2], "r") || i + 1) }));
    const adds = [...byRow].map(([r, list]) => ({
      n: r,
      xml: `<${sp}row r="${r}">${list.sort((a, b) => a.n - b.n).map((a) => a.xml).join("")}</${sp}row>`,
    }));
    xml = xml.replace(whole, () => `<${sp}sheetData${sdAttrs}>${spliceOrdered(inner, kids, adds)}</${sp}sheetData>`);
  }
  return xml;
}

/** A formula's relative references moved by (rows, cols), as Excel reads a shared formula in a cell away from its
 *  master: cell, column-range and row-range parts without `$` move. Strings, quoted sheet names, sheet prefixes and
 *  function names (LOG10) stay. A reference moved off the sheet becomes #REF!. */
export function shiftFormula(formula: string, rows: number, cols: number): string {
  if (!rows && !cols) return formula;
  const col = (abs: string, letters: string) => colIndex(letters) + (abs ? 0 : cols);
  const row = (abs: string, digits: string) => Number(digits) + (abs ? 0 : rows);
  const okCol = (n: number) => n >= 0 && n <= 16383;
  const okRow = (n: number) => n >= 1 && n <= 1048576;
  const ref =
    /("(?:[^"]|"")*"|'(?:[^']|'')*')|(?<![A-Za-z0-9_.$])(?:(\$?)([A-Z]{1,3})(\$?)(\d+)|(\$?)([A-Z]{1,3}):(\$?)([A-Z]{1,3})|(\$?)(\d+):(\$?)(\d+))(?![A-Za-z0-9_(!])/g;
  return formula.replace(ref, (m, quoted, ca, cl, ra, rd, c1a, c1, c2a, c2, r1a, r1, r2a, r2) => {
    if (quoted) return m;
    if (cl !== undefined) {
      const [c, r] = [col(ca, cl), row(ra, rd)];
      return okCol(c) && okRow(r) ? `${ca}${colLetter(c)}${ra}${r}` : "#REF!";
    }
    if (c1 !== undefined) {
      const [a, b] = [col(c1a, c1), col(c2a, c2)];
      return okCol(a) && okCol(b) ? `${c1a}${colLetter(a)}:${c2a}${colLetter(b)}` : "#REF!";
    }
    const [a, b] = [row(r1a, r1), row(r2a, r2)];
    return okRow(a) && okRow(b) ? `${r1a}${a}:${r2a}${b}` : "#REF!";
  });
}

/** xl/workbook.xml with `<calcPr fullCalcOnLoad="1"/>`: the attribute set on an existing calcPr, else the element
 *  inserted in schema order (after definedNames, externalReferences, functionGroups or sheets, whichever is last). */
export function withRecalcOnLoad(workbookXml: string): string {
  const calc = el("calcPr", "").exec(workbookXml);
  if (calc) {
    if (/^(1|true)$/i.test(attr(calc[2], "fullCalcOnLoad"))) return workbookXml;
    const attrs = calc[2].replace(/\s+fullCalcOnLoad\s*=\s*(["'])[^"']*\1/, "").replace(/\s+$/, "");
    return workbookXml.replace(calc[0], () => `<${calc[1] ?? ""}calcPr${attrs} fullCalcOnLoad="1"/>`);
  }
  let at = -1;
  let p = "";
  for (const tag of ["sheets", "functionGroups", "externalReferences", "definedNames"]) {
    const m = el(tag, "").exec(workbookXml);
    if (m && m.index + m[0].length > at) {
      at = m.index + m[0].length;
      p = m[1] ?? "";
    }
  }
  if (at < 0) return workbookXml;
  return `${workbookXml.slice(0, at)}<${p}calcPr fullCalcOnLoad="1"/>${workbookXml.slice(at)}`;
}

const CORE_PROPERTIES_EMPTY =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"></cp:coreProperties>';

/** docProps/core.xml with its dc:description set (replaced when present, else added; the namespace declared). An
 *  empty description removes the element, so a template's old description does not carry over. */
export function withDocDescription(coreXml: string, description: string): string {
  const root = /<(\w+:)?coreProperties\b([^>]*?)(\/?)>/.exec(coreXml);
  if (!root) return coreXml;
  const [tag, cp = "", attrs, selfClosing] = root;
  let dc = /xmlns:(\w+)=(["'])http:\/\/purl\.org\/dc\/elements\/1\.1\/\2/.exec(attrs)?.[1];
  if (!description) {
    if (selfClosing || !dc) return coreXml;
    return coreXml.replace(new RegExp(`<${dc}:description\\b[^>]*?(?:\\/>|>[\\s\\S]*?<\\/${dc}:description>)`), "");
  }
  let xml = coreXml;
  const open = `<${cp}coreProperties${attrs}${dc ? "" : ' xmlns:dc="http://purl.org/dc/elements/1.1/"'}>`;
  dc ??= "dc";
  const element = `<${dc}:description>${escape(description)}</${dc}:description>`;
  if (selfClosing) return xml.replace(tag, () => `${open}${element}</${cp}coreProperties>`);
  xml = xml.replace(tag, () => open);
  const existing = new RegExp(`<${dc}:description\\b[^>]*?(?:\\/>|>[\\s\\S]*?<\\/${dc}:description>)`).exec(xml);
  if (existing) return xml.replace(existing[0], () => element);
  return xml.replace(new RegExp(`<\\/${cp}coreProperties>`), () => `${element}</${cp}coreProperties>`);
}

// ---------- the notice tab (round 8.2) ----------
/** A tab setNoticeSheet adds: its name, a bold red title in A1 and one plain line per row below it. */
export interface NoticeSheet {
  name: string;
  title: string;
  lines: string[];
}
/** The red of the notice tab's colour and of its title. */
export const NOTICE_RGB = "FFC00000";
export const NOTICE_TOO_MANY_PARTS = `This workbook has too many parts to add a tab (${MAX_ENTRIES} at most), so the mark tab was not added.`;
export const NOTICE_NO_PART_LIST = "This workbook has no list of its parts, so the mark tab was not added.";

/** The notice tab's part, its children in schema order (sheetPr, dimension, sheetViews, cols, sheetData). The text is
 *  inline (a rich run for the title: bold, 20 pt, red), so xl/styles.xml and the shared strings stay as they are. It is
 *  the selected tab, its tab red, column A wide enough for a sentence. `ns` is the main namespace of xl/workbook.xml
 *  (Transitional or Strict). */
export function noticeSheetXml(ns: string, notice: NoticeSheet): string {
  const line = (text: string, r: number) => `<row r="${r}"><c r="A${r}" t="inlineStr"><is><t>${escape(text)}</t></is></c></row>`;
  const title =
    `<row r="1" ht="27" customHeight="1"><c r="A1" t="inlineStr"><is><r><rPr><b/><sz val="20"/><color rgb="${NOTICE_RGB}"/></rPr>` +
    `<t>${escape(notice.title)}</t></r></is></c></row>`;
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="${escapeAttr(ns)}">` +
    `<sheetPr><tabColor rgb="${NOTICE_RGB}"/></sheetPr><dimension ref="A1:A${notice.lines.length + 1}"/>` +
    `<sheetViews><sheetView tabSelected="1" workbookViewId="0"/></sheetViews>` +
    `<cols><col min="1" max="1" width="100" customWidth="1"/></cols>` +
    `<sheetData>${title}${notice.lines.map((l, i) => line(l, i + 2)).join("")}</sheetData></worksheet>`
  );
}

/** A sheet part with tabSelected taken off its sheet views (unchanged when none is selected): two selected tabs open
 *  Excel in grouped mode, where typing in one tab types in both. */
export function withoutTabSelected(sheetXml: string): string {
  return sheetXml.replace(el("sheetView"), (m, p = "", attrs: string) => {
    if (!/^(1|true)$/i.test(attr(attrs, "tabSelected"))) return m;
    const open = `<${p}sheetView${attrs}`;
    return `<${p}sheetView${attrs.replace(/\s+tabSelected\s*=\s*(["'])[^"']*\1/, "")}${m.slice(open.length)}`;
  });
}

/** A worksheet part whose first sheet view is the selected one. A part without <sheetViews> gets one in schema order
 *  (after sheetPr and dimension, before sheetFormatPr, cols or sheetData). */
export function withTabSelected(sheetXml: string): string {
  const view = el("sheetView", "").exec(sheetXml);
  if (view) {
    if (/^(1|true)$/i.test(attr(view[2], "tabSelected"))) return sheetXml;
    const open = `<${view[1] ?? ""}sheetView${view[2]}`;
    return sheetXml.replace(view[0], () => `<${view[1] ?? ""}sheetView${withAttr(view[2], "tabSelected", "1")}${view[0].slice(open.length)}`);
  }
  const next = ["sheetFormatPr", "cols", "sheetData"]
    .map((tag) => el(tag, "").exec(sheetXml))
    .filter((m): m is RegExpExecArray => !!m)
    .sort((a, b) => a.index - b.index)[0];
  if (!next) return sheetXml;
  const p = next[1] ?? "";
  return `${sheetXml.slice(0, next.index)}<${p}sheetViews><${p}sheetView tabSelected="1" workbookViewId="0"/></${p}sheetViews>${sheetXml.slice(next.index)}`;
}

/** The text of a worksheet's A1 when it is a shared string (`shared`) or an inline string, else null. Only the first
 *  row is read, so a long sheet costs one match. */
function a1Text(sheetXml: string, shared: string[]): string | null {
  const row = el("row", "").exec(sheetXml);
  if (!row || (attr(row[2], "r") || "1") !== "1") return null;
  const c = el("c", "").exec(row[3] ?? "");
  if (!c || (attr(c[2], "r") || "A1").toUpperCase() !== "A1") return null;
  const i = sharedIndex({ attrs: c[2], inner: c[3] ?? "" });
  if (i !== null) return shared[i] ?? null;
  return attr(c[2], "t") === "inlineStr" ? text(c[3] ?? "") : null;
}

/** A relationship target as a part name: absolute ("/xl/x.xml"), or relative to the folder of the part it is from. */
const resolvePart = (from: string, target: string) => {
  if (target.startsWith("/")) return target.slice(1);
  const out = from.split("/").slice(0, -1);
  for (const seg of target.split("/")) {
    if (seg === "..") out.pop();
    else if (seg && seg !== ".") out.push(seg);
  }
  return out.join("/");
};
/** "xl/worksheets/sheet2.xml" -> "xl/worksheets/_rels/sheet2.xml.rels" */
const relsPartOf = (part: string) => `${part.replace(/[^/]*$/, "")}_rels/${part.replace(/^.*\//, "")}.rels`;
/** The part a relationships part belongs to ("" for the package's own _rels/.rels). */
const relsSource = (relsPart: string) => (relsPart === "_rels/.rels" ? "" : relsPart.replace(/_rels\/([^/]+)\.rels$/, "$1"));
/** The internal targets of a relationships part, as part names. */
const relTargets = (from: string, relsText: string) =>
  [...relsText.matchAll(el("Relationship"))]
    .filter((m) => attr(m[2], "TargetMode") !== "External")
    .map((m) => resolvePart(from, attr(m[2], "Target")));

// ---------- workbook ----------
export interface Xlsx {
  table(): { row: number; cells: string[] }[];
  /** Each cell becomes an inline string. A cell the sheet lacks is created in row and column order with the column's
   *  sample style (the first prefilled data cell of that column), so a template with a blank cell still takes a value.
   *  `options.sample` says which prefilled values may lend their style (the school master skips EXEMPT cells).
   *  `options.restyleBlanks` (the school master): a cell without a value that gets one (a styled blank, or a cell the
   *  sheet lacks) takes the most common style of its column's cells with a value `sample` accepts, else the most common
   *  such style across the columns being written; a cell that already had a value keeps its own style. Off by default,
   *  so Upload's edits never restyle anything. */
  setCells(values: Map<string, string>, options?: { sample?: (value: string) => boolean; restyleBlanks?: boolean }): void;
  /** Each cell becomes a value-less `<c r s/>`: its style stays, its value (and any shared-string reference) goes, so
   *  Excel shows a blank formatted cell. A cell the sheet lacks is created empty when its column has a sample style.
   *  When this (or setCells) replaces the master cell of a shared formula, write() gives each other cell of that
   *  formula its own copy, moved to its place. */
  clearCells(refs: Iterable<string>): void;
  /** Gives these cells a light-yellow fill (HIGHLIGHT_RGB) on top of their current style: one solid fill is added to
   *  xl/styles.xml and, per distinct current style, that style again and a copy of it that uses the fill
   *  (withHighlightStyles); write() then includes the styles part. Call it after setCells and clearCells. A ref the
   *  sheet lacks is skipped. Without a styles part, or without a list of cell styles in it, nothing changes and
   *  `skipped` says which. */
  highlightCells(refs: Iterable<string>): { highlighted: number; skipped: string | null };
  /** Cells on a cell style an earlier highlightCells added (highlightBases: the workbook is an earlier highlighted
   *  download) go back to the style it copied, so no old highlight stays or lends its look to a filled cell. Call it
   *  before setCells. Returns how many cells moved. */
  clearHighlights(): number;
  /** The workbook part is macro-enabled (an .xlsm package). write() keeps every other part as it was, so its output is
   *  macro-enabled too and has to be saved as .xlsm (Excel refuses such a package named .xlsx). */
  readonly macroEnabled: boolean;
  /** The package's document description (File › Info › Properties in Excel): written to docProps/core.xml on write();
   *  "" removes an existing one. */
  setDocDescription(text: string): void;
  /** (round 8.2) A mark anyone opening the workbook sees. First every worksheet other than the edited one (the sheet
   *  openXlsx opened) whose A1, a shared or an inline string, `isNotice` accepts goes: found by that text, not by its
   *  part or tab name, which Excel (sheetN.xml on save) or the office may change. Its <sheet> entry, relationship,
   *  content type, part, the part's relationships and the parts only it used go; its shared strings are blanked unless
   *  another sheet uses them; a defined name local to it goes and higher localSheetIds move down; activeTab and
   *  firstSheet follow their tab down, and an open tab that went becomes the edited sheet, then the one selected tab.
   *  Then, with `notice`, a new last tab is added (noticeSheetXml): the smallest free xl/worksheets/sheetN.xml, the
   *  edited sheet's content type, a relationship of the edited sheet's type (so a Strict package stays Strict), the
   *  next sheetId, a name no tab has (uniqueSheetName); every workbook view opens on it (<bookViews> is added before
   *  <sheets> when missing) and no other tab stays selected. Appended last, it moves no localSheetId. `added` is its
   *  name; `skipped` says why it was not added (the package would pass the 200 parts openXlsx reads back). Call it
   *  once per opened workbook. */
  setNoticeSheet(notice: NoticeSheet | null, isNotice: (a1: string) => boolean): Promise<{ added: string | null; skipped: string | null }>;
  /** First-row header names; index i is column colLetter(i) ("" for an empty header cell). */
  headers(): string[];
  /** Removes these columns' cells from every row (header included). Other cells keep their place: the gap stays. */
  dropColumns(letters: string[]): void;
  /** Each data cell of the column (not the header) becomes fn(value) as an inline string; unchanged values stay. */
  mapColumn(letter: string, fn: (value: string) => string | Promise<string>): Promise<void>;
  /** The package with the edited sheet, shared strings only removed cells (or a removed notice tab) used blanked, and
   *  `<calcPr fullCalcOnLoad="1"/>` in xl/workbook.xml so a formula that reads an edited cell shows a fresh value when
   *  the file is opened (its cached result would be stale); setNoticeSheet's parts added, dropped or rewritten, every
   *  other part byte for byte; the input if unchanged. */
  write(): Promise<Bytes>;
  /** Upload only the selected sheet's cell values and safe date/time formats, never ancillary workbook parts. */
  writeUpload(): Promise<Bytes>;
}

/** Worksheet names from xl/workbook.xml only — no cell data. Used to route school workbooks. */
export async function listSheetNames(bytes: Bytes): Promise<string[]> {
  const entries = readZip(bytes);
  const wb = entries.find((e) => e.name === "xl/workbook.xml");
  if (!wb) return [];
  const xml = new TextDecoder().decode(await inflate(wb));
  return [...xml.matchAll(el("sheet"))].map((m) => attr(m[2], "name")).filter(Boolean);
}

export interface OpenXlsxOptions {
  /** The tab name writeUpload() gives the rebuilt single sheet: `true` keeps the opened sheet's own name, a string
   *  sets that name. Default: "Assignments" for that sheet, else "Data". */
  sheetTitle?: string | boolean;
}

/** Opens one worksheet: the one named `sheet`, else the first worksheet (what the engine reads). */
export async function openXlsx(bytes: Bytes, sheet?: string, options: OpenXlsxOptions = {}): Promise<Xlsx> {
  const entries = readZip(bytes);
  const byName = new Map(entries.map((e) => [e.name, e]));
  const read = async (name: string) => {
    const e = byName.get(name);
    return e ? new TextDecoder().decode(await inflate(e)) : null;
  };
  const workbook = await read("xl/workbook.xml");
  const relsXml = await read("xl/_rels/workbook.xml.rels");
  if (workbook === null || relsXml === null) throw new Error("not an Excel workbook (no xl/workbook.xml)");
  const part = (target: string) => (target.startsWith("/") ? target.slice(1) : `xl/${target}`);
  const rels = [...relsXml.matchAll(el("Relationship"))].map((m) => ({
    id: attr(m[2], "Id"),
    type: attr(m[2], "Type"),
    part: part(attr(m[2], "Target")),
  }));
  const sheets = [...workbook.matchAll(el("sheet"))].map((m) => {
    const rel = rels.find((r) => r.id === attr(m[2], "(?:\\w+:)?id"));
    return { name: attr(m[2], "name"), part: rel?.part ?? "", worksheet: !!rel?.type.endsWith("/worksheet") };
  });
  const target = sheet === undefined ? sheets.find((s) => s.worksheet) : sheets.find((s) => s.name === sheet);
  const sheetPart = target?.part ?? "";
  if (!byName.has(sheetPart)) {
    throw new Error(sheet === undefined ? "the workbook has no worksheet" : `it has no sheet named "${sheet}"`);
  }
  let xml = (await read(sheetPart)) ?? "";
  const sstPart = rels.find((r) => r.type.endsWith("/sharedStrings"))?.part ?? "";
  const sstXml = (await read(sstPart)) ?? "";
  const shared = [...sstXml.matchAll(el("si"))].map((m) => text(m[3] ?? ""));
  const stylesPart = rels.find((r) => r.type.endsWith("/styles"))?.part ?? "xl/styles.xml";
  const stylesXml = (await read(stylesPart)) ?? "";
  let styles = stylesXml; // highlightCells adds a fill and cell styles here; written only when it did
  // the workbook part's content type, as Excel writes it for an .xlsm
  const typesXml = (await read("[Content_Types].xml")) ?? "";
  const workbookType = [...typesXml.matchAll(el("Override"))].find((m) => attr(m[2], "PartName").toLowerCase() === "/xl/workbook.xml");
  const macroEnabled = attr(workbookType?.[2] ?? "", "ContentType").toLowerCase() === "application/vnd.ms-excel.sheet.macroenabled.main+xml";
  const formats = new Map([...stylesXml.matchAll(el("numFmt"))].map((m) => [Number(attr(m[2], "numFmtId")), attr(m[2], "formatCode")]));
  const cellStyles = [...(el("cellXfs", "").exec(stylesXml)?.[3] ?? "").matchAll(el("xf"))].map((m) => {
    const id = Number(attr(m[2], "numFmtId"));
    if (id >= 14 && id <= 17) return 1; // date
    if ((id >= 18 && id <= 21) || id === 45 || id === 47) return 2; // time
    if (id === 22) return 3; // datetime
    if (id === 46) return 4; // elapsed time
    const code = (formats.get(id) ?? "").replace(/"[^"]*"|\\.|\[[^\]]*\]/g, "").toLowerCase();
    const date = /[yd]/.test(code);
    const time = /[hs]/.test(code);
    return date && time ? 3 : date ? 1 : time ? 2 : 0;
  });
  const value = (c: Cell) => {
    const i = sharedIndex(c);
    if (i !== null) return shared[i] ?? "";
    return attr(c.attrs, "t") === "inlineStr" ? text(c.inner) : unescape(el("v", "").exec(c.inner)?.[3] ?? "");
  };
  const orphans = new Set<number>(); // shared strings that removed or replaced cells used
  /** Shared formulas whose master cell an edit replaced (si → its text and place): their other cells need it. */
  const lostMasters = new Map<string, { text: string; row: number; col: number }>();
  let changed = false;
  let stylesChanged = false;
  let description: string | null = null;
  // setNoticeSheet (round 8.2): the package parts it rewrites, the parts it drops and the part it adds
  let workbookNow = workbook;
  let relsNow = relsXml;
  let typesNow = typesXml;
  const sheetEdits = new Map<string, string>(); // other sheets whose tabSelected went
  const dropped = new Set<string>();
  const addedParts = new Map<string, string>();
  let noticeSet = false;
  const gone = (c: Cell) => {
    const i = sharedIndex(c);
    if (i !== null) orphans.add(i);
    const f = el("f", "").exec(c.inner);
    const row = Number(/\d+$/.exec(attr(c.attrs, "r"))?.[0]);
    if (f && attr(f[2], "t") === "shared" && attr(f[2], "ref") && (f[3] ?? "").trim() && row) {
      lostMasters.set(attr(f[2], "si"), { text: unescape(f[3] ?? ""), row, col: c.col });
    }
    changed = true;
  };
  /** Each remaining cell of a shared formula whose master is gone gets the formula itself, moved to its own place
   *  (Excel reports a dependent with no master as a damaged file). */
  const expandLostMasters = () => {
    if (!lostMasters.size) return;
    xml = editCells(xml, (c) => {
      const f = el("f", "").exec(c.inner);
      if (!f || attr(f[2], "t") !== "shared" || (f[3] ?? "").trim()) return c.xml;
      const m = lostMasters.get(attr(f[2], "si"));
      const row = Number(/\d+$/.exec(attr(c.attrs, "r"))?.[0]);
      if (!m || !row) return c.xml;
      const p = f[1] ?? "";
      return c.xml.replace(f[0], () => `<${p}f>${escape(shiftFormula(m.text, row - m.row, c.col - m.col))}</${p}f>`);
    });
    lostMasters.clear();
  };
  // the namespace prefix the sheet's cells use ("" almost always), so created cells match the existing ones
  const cellPrefix = el("c", "").exec(xml)?.[1] ?? "";
  const colOf = (ref: string) => colIndex(/^[A-Z]+/i.exec(ref)?.[0] ?? "");
  const deflate = async (data: Bytes) =>
    new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer());
  /** setNoticeSheet: the parts reachable from `starts` through their relationships (the starts included), only among
   *  `within` when given. */
  const reachable = async (starts: string[], within?: Set<string>) => {
    const seen = new Set<string>();
    for (const queue = [...starts]; queue.length; ) {
      const p = queue.pop()!;
      if (seen.has(p) || !byName.has(p) || (within && !within.has(p))) continue;
      seen.add(p);
      queue.push(...relTargets(p, (await read(relsPartOf(p))) ?? ""));
    }
    return seen;
  };

  return {
    async writeUpload() {
      // Rebuild an allowlisted package. Keeping the original ZIP would also send hidden sheets, comments,
      // names in properties, external links, cached pivot data and macros even after selected cells were removed.
      let rowCount = 0;
      const rows = [...xml.matchAll(el("row"))].map((row) => {
        if (++rowCount > 50_001) throw new Error("spreadsheet exceeds 50000 data rows");
        const r = Number(attr(row[2], "r") || rowCount);
        if (!Number.isInteger(r) || r < 1 || r > 50_001) throw new Error("spreadsheet row is out of range");
        let col = -1;
        const cells = [...(row[3] ?? "").matchAll(el("c"))].map((m) => {
          const ref = /^([A-Z]+)\d+$/i.exec(attr(m[2], "r"))?.[1];
          col = ref ? colIndex(ref) : col + 1;
          if (col < 0 || col >= 200) throw new Error("spreadsheet exceeds 200 columns");
          const c: Cell = { col, header: rowCount === 1, xml: m[0], p: m[1] ?? "", attrs: m[2], inner: m[3] ?? "" };
          const type = attr(c.attrs, "t");
          const v = value(c);
          const at = `${colLetter(col)}${r}`;
          // Formula text, cell extensions and hyperlinks are omitted; only their cached values can be uploaded.
          if ((type === "n" || !type) && v !== "" && Number.isFinite(Number(v))) {
            const style = cellStyles[Number(attr(c.attrs, "s") || 0)] ?? 0;
            return `<c r="${at}" s="${style}"><v>${Number(v)}</v></c>`;
          }
          if (type === "b") return `<c r="${at}" t="b"><v>${v === "1" ? 1 : 0}</v></c>`;
          if (type === "d" && /^\d{4}-\d\d-\d\dT[\d:.]+Z?$/.test(v)) return `<c r="${at}" t="d"><v>${v}</v></c>`;
          return `<c r="${at}" t="inlineStr"><is><t xml:space="preserve">${escape(v)}</t></is></c>`;
        }).join("");
        return `<row r="${r}">${cells}</row>`;
      }).join("");
      const ns = "http://schemas.openxmlformats.org";
      const wanted = options.sheetTitle === true ? target?.name ?? "" : typeof options.sheetTitle === "string" ? options.sheetTitle : "";
      const sheetName = safeSheetName(wanted) || (sheet === "Assignments" ? "Assignments" : "Data");
      const date1904 = /^(?:1|true)$/i.test(attr(el("workbookPr", "").exec(workbook)?.[2] ?? "", "date1904"));
      const parts: Record<string, string> = {
        "[Content_Types].xml": `<Types xmlns="${ns}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
        "_rels/.rels": `<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${ns}/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
        "xl/workbook.xml": `<workbook xmlns="${ns}/spreadsheetml/2006/main" xmlns:r="${ns}/officeDocument/2006/relationships"><workbookPr date1904="${date1904 ? 1 : 0}"/><sheets><sheet name="${escapeAttr(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
        "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${ns}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${ns}/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
        "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ns}/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`,
        "xl/styles.xml": `<styleSheet xmlns="${ns}/spreadsheetml/2006/main"><fonts count="1"><font/></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5">${[0, 14, 20, 22, 46].map((id) => `<xf numFmtId="${id}" fontId="0" fillId="0" borderId="0" xfId="0"/>`).join("")}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
      };
      const enc = new TextEncoder();
      return writeZip(await Promise.all(Object.entries(parts).map(async ([name, content]) => {
        const data = enc.encode(content);
        const raw = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer());
        return { name, nameBytes: enc.encode(name), flags: 0, method: 8, time: 0, date: 0, crc: crc32(data), usize: data.length, raw };
      })));
    },
    table() {
      const rows = new Map<number, string[]>();
      editCells(xml, (c) => {
        const row = Number(/\d+$/.exec(attr(c.attrs, "r"))?.[0]);
        if (!row) throw new Error("The workbook needs explicit cell coordinates.");
        const cells = rows.get(row) ?? [];
        cells[c.col] = value(c);
        rows.set(row, cells);
        return c.xml;
      });
      return [...rows].map(([row, cells]) => ({row, cells}));
    },
    setCells(values, options = {}) {
      const { sample, restyleBlanks } = options;
      const remaining = new Map(values);
      // restyleBlanks: the look a newly filled cell takes, read before anything is written
      const placed = restyleBlanks ? placementStyles(xml, new Set([...values.keys()].map(colOf)), value, sample) : null;
      const placedStyle = (col: number) => (placed ? placed.byColumn.get(col) ?? placed.overall : undefined);
      xml = editCells(xml, (c) => {
        const ref = attr(c.attrs, "r");
        if (!remaining.has(ref)) return c.xml;
        const v = remaining.get(ref)!;
        remaining.delete(ref);
        const before = value(c);
        if (v === before) return c.xml;
        gone(c);
        let attrs = c.attrs.replace(/\s+t\s*=\s*(["'])[^"']*\1/, "");
        const restyle = before.trim() ? undefined : placedStyle(c.col);
        if (restyle !== undefined) attrs = withAttr(attrs, "s", restyle);
        return `<${c.p}c${attrs} t="inlineStr"><${c.p}is><${c.p}t>${escape(v)}</${c.p}t></${c.p}is></${c.p}c>`;
      });
      if (remaining.size) {
        // a cell the template never had (Excel writes no <c> for an empty unstyled cell): create it in place
        const columnLook = columnStyles(xml, sample ? (c) => sample(value(c)) : undefined);
        const adds = new Map<string, string>();
        for (const [ref, v] of remaining) adds.set(ref, newCell(cellPrefix, ref, placedStyle(colOf(ref)) ?? columnLook.get(colOf(ref)), v));
        xml = insertCells(xml, adds);
        changed = true;
      }
    },
    clearCells(refs) {
      const remaining = new Set(refs);
      if (!remaining.size) return;
      xml = editCells(xml, (c) => {
        const ref = attr(c.attrs, "r");
        if (!remaining.has(ref)) return c.xml;
        remaining.delete(ref);
        if (!c.inner && !attr(c.attrs, "t")) return c.xml; // already a blank cell
        gone(c);
        const attrs = c.attrs.replace(/\s+t\s*=\s*(["'])[^"']*\1/, "").replace(/\s+$/, "");
        return `<${c.p}c${attrs}/>`;
      });
      if (remaining.size) {
        const styles = columnStyles(xml);
        const adds = new Map<string, string>();
        for (const ref of remaining) {
          const style = styles.get(colOf(ref));
          if (style) adds.set(ref, newCell(cellPrefix, ref, style, null));
        }
        if (adds.size) {
          xml = insertCells(xml, adds);
          changed = true;
        }
      }
    },
    highlightCells(refs) {
      const want = new Set(refs);
      if (!want.size) return { highlighted: 0, skipped: null };
      if (!styles) return { highlighted: 0, skipped: NO_STYLES_PART };
      const bases = new Map<string, number>(); // ref -> its current style
      editCells(xml, (c) => {
        const ref = attr(c.attrs, "r");
        if (want.has(ref)) bases.set(ref, Number(attr(c.attrs, "s") || 0));
        return c.xml;
      });
      if (!bases.size) return { highlighted: 0, skipped: null };
      const next = withHighlightStyles(styles, bases.values());
      if (!next) return { highlighted: 0, skipped: NO_CELL_STYLES };
      styles = next.xml;
      stylesChanged = true;
      xml = editCells(xml, (c) => {
        const base = bases.get(attr(c.attrs, "r"));
        if (base === undefined) return c.xml;
        const open = `<${c.p}c${c.attrs}`;
        return `<${c.p}c${withAttr(c.attrs, "s", String(next.styleFor.get(base)))}${c.xml.slice(open.length)}`;
      });
      changed = true;
      return { highlighted: bases.size, skipped: null };
    },
    clearHighlights() {
      const bases = highlightBases(styles);
      if (!bases.size) return 0;
      let moved = 0;
      xml = editCells(xml, (c) => {
        const s = attr(c.attrs, "s");
        const base = s ? bases.get(Number(s)) : undefined;
        if (base === undefined) return c.xml;
        moved++;
        const open = `<${c.p}c${c.attrs}`;
        return `<${c.p}c${withAttr(c.attrs, "s", String(base))}${c.xml.slice(open.length)}`;
      });
      if (moved) changed = true;
      return moved;
    },
    macroEnabled,
    setDocDescription(text) {
      description = text;
      changed = true;
    },
    async setNoticeSheet(notice, isNotice) {
      if (noticeSet) throw new Error("setNoticeSheet runs once per opened workbook");
      noticeSet = true;
      const tabs = [...workbookNow.matchAll(el("sheet"))].map((m) => {
        const relId = attr(m[2], "(?:\\w+:)?id");
        const rel = rels.find((r) => r.id === relId);
        const sheetId = Number(attr(m[2], "sheetId")) || 0;
        return { prefix: m[1] ?? "", attrs: m[2], name: attr(m[2], "name"), sheetId, relId, part: rel?.part ?? "", worksheet: !!rel?.type.endsWith("/worksheet") };
      });
      const edited = tabs.findIndex((t) => t.part === sheetPart);
      // an earlier notice: a worksheet other than the one being edited whose A1 says so
      const removed = new Set<number>();
      for (const [i, t] of tabs.entries()) {
        if (!t.worksheet || i === edited || !byName.has(t.part)) continue;
        const a1 = a1Text((await read(t.part)) ?? "", shared);
        if (a1 !== null && isNotice(a1.trim())) removed.add(i);
      }
      const below = (k: number) => [...removed].filter((r) => r < k).length;
      const left = tabs.length - removed.size; // the tabs that stay; a new notice goes at this index
      const editedAt = edited - below(edited);
      let selectEdited = false;
      if (removed.size) {
        const relIds = new Set([...removed].map((i) => tabs[i].relId));
        relsNow = relsNow.replace(el("Relationship"), (m, _p, attrs: string) => (relIds.has(attr(attrs, "Id")) ? "" : m));
        // the removed tabs' parts and what only they use: a part a staying relationship still names is kept
        const candidates = await reachable([...removed].map((i) => tabs[i].part));
        const keptRoots: string[] = [];
        for (const e of entries) {
          if (!e.name.endsWith(".rels") || candidates.has(relsSource(e.name))) continue;
          const relsText = e.name === "xl/_rels/workbook.xml.rels" ? relsNow : await read(e.name);
          keptRoots.push(...relTargets(relsSource(e.name), relsText ?? "").filter((p) => candidates.has(p)));
        }
        const kept = await reachable(keptRoots, candidates);
        for (const p of candidates) {
          if (kept.has(p)) continue;
          dropped.add(p);
          if (byName.has(relsPartOf(p))) dropped.add(relsPartOf(p));
        }
        // their shared strings are blanked on write() unless a sheet that stays uses them, so the old mark's text
        // does not survive in xl/sharedStrings.xml
        if (sstPart) {
          for (const i of removed) {
            for (const m of ((await read(tabs[i].part)) ?? "").matchAll(el("c"))) {
              const s = sharedIndex({ attrs: m[2], inner: m[3] ?? "" });
              if (s !== null) orphans.add(s);
            }
          }
        }
        const droppedLower = new Set([...dropped].map((p) => p.toLowerCase())); // part names ignore case
        typesNow = typesNow.replace(el("Override"), (m, _p, attrs: string) =>
          droppedLower.has(attr(attrs, "PartName").replace(/^\//, "").toLowerCase()) ? "" : m,
        );
        let n = 0;
        workbookNow = workbookNow.replace(el("sheet"), (m) => (removed.has(n++) ? "" : m));
        // a name local to a removed tab goes; one local to a later tab follows it down
        let namesGone = 0;
        workbookNow = workbookNow.replace(el("definedName"), (m, p = "", attrs: string) => {
          const local = attr(attrs, "localSheetId");
          if (!/^\d+$/.test(local)) return m;
          const k = Number(local);
          if (removed.has(k)) {
            namesGone++;
            return "";
          }
          if (!below(k)) return m;
          return `<${p}definedName${withAttr(attrs, "localSheetId", String(k - below(k)))}${m.slice(`<${p}definedName${attrs}`.length)}`;
        });
        // a <definedNames> this emptied goes too (one the workbook already had empty stays as it was)
        const names = el("definedNames", "").exec(workbookNow);
        if (namesGone && names && !(names[3] ?? "").trim()) workbookNow = workbookNow.replace(names[0], "");
        // the open tab and the first tab shown follow their sheet down; an open tab that went becomes the edited one
        workbookNow = workbookNow.replace(el("workbookView"), (m, p = "", attrs: string) => {
          let next = attrs;
          const active = Number(attr(attrs, "activeTab")) || 0;
          const activeTo = removed.has(active) ? Math.max(0, editedAt) : Math.max(0, Math.min(active - below(active), left - 1));
          if (removed.has(active)) selectEdited = true;
          if (activeTo !== active) next = withAttr(next, "activeTab", String(activeTo));
          const first = Number(attr(attrs, "firstSheet")) || 0;
          const firstTo = Math.max(0, Math.min(first - below(first), left - 1));
          if (firstTo !== first) next = withAttr(next, "firstSheet", String(firstTo));
          return next === attrs ? m : `<${p}workbookView${next}${m.slice(`<${p}workbookView${attrs}`.length)}`;
        });
        changed = true;
      }
      // the other tabs lose tabSelected (the edited sheet's in memory), so only the opened tab is selected
      const selectOnly = async (editedToo: boolean) => {
        for (const [i, t] of tabs.entries()) {
          if (removed.has(i) || i === edited || !byName.has(t.part)) continue;
          const before = (await read(t.part)) ?? "";
          const after = withoutTabSelected(before);
          if (after !== before) sheetEdits.set(t.part, after);
        }
        xml = editedToo ? withTabSelected(withoutTabSelected(xml)) : withoutTabSelected(xml);
      };
      let added: string | null = null;
      let skipped: string | null = null;
      if (notice) {
        // the zip's entries once written: the parts left, the new tab, and docProps/core.xml when it may be added
        const parts = entries.filter((e) => !dropped.has(e.name)).length + 1 + (byName.has("docProps/core.xml") ? 0 : 1);
        const own = rels.find((r) => r.part === sheetPart);
        if (!typesNow) skipped = NOTICE_NO_PART_LIST;
        else if (parts > MAX_ENTRIES) skipped = NOTICE_TOO_MANY_PARTS;
        else if (own && edited >= 0) {
          const droppedLower = new Set([...dropped].map((p) => p.toLowerCase()));
          const overrides = [...typesNow.matchAll(el("Override"))];
          const taken = new Set(
            [...entries.map((e) => e.name), ...overrides.map((m) => attr(m[2], "PartName").replace(/^\//, ""))]
              .map((name) => name.toLowerCase())
              .filter((name) => !droppedLower.has(name)),
          );
          let k = 1;
          while (taken.has(`xl/worksheets/sheet${k}.xml`) || taken.has(`xl/worksheets/_rels/sheet${k}.xml.rels`)) k++;
          const part = `xl/worksheets/sheet${k}.xml`;
          // [Content_Types].xml: the edited sheet's worksheet type (the workbook's own .xlsm type is left alone)
          const ownType = overrides.find((m) => attr(m[2], "PartName").replace(/^\//, "").toLowerCase() === sheetPart.toLowerCase());
          const contentType = attr(ownType?.[2] ?? "", "ContentType") || "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml";
          const op = ownType?.[1] ?? overrides[0]?.[1] ?? "";
          typesNow = typesNow.replace(/<\/(\w+:)?Types>/, (end) => `<${op}Override PartName="/${part}" ContentType="${escapeAttr(contentType)}"/>${end}`);
          // xl/_rels/workbook.xml.rels: rId<max + 1>, of the edited sheet's relationship type
          const relEls = [...relsNow.matchAll(el("Relationship"))];
          const ids = new Set(relEls.map((m) => attr(m[2], "Id")));
          let rid = Math.max(0, ...[...ids].map((id) => Number(/^rId(\d+)$/.exec(id)?.[1] ?? 0))) + 1;
          while (ids.has(`rId${rid}`)) rid++;
          const rp = relEls[0]?.[1] ?? "";
          relsNow = relsNow.replace(/<\/(\w+:)?Relationships>/, (end) => `<${rp}Relationship Id="rId${rid}" Type="${escapeAttr(own.type)}" Target="worksheets/sheet${k}.xml"/>${end}`);
          // xl/workbook.xml: the <sheet> entry last, with the prefixes the edited sheet's entry uses
          const name = uniqueSheetName(notice.name, tabs.filter((_, i) => !removed.has(i)).map((t) => t.name));
          const sheetId = Math.max(0, ...tabs.map((t) => t.sheetId)) + 1;
          const idAttr = /\s(\w+:id)\s*=/.exec(tabs[edited].attrs)?.[1] ?? "r:id";
          const sp = tabs[edited].prefix;
          workbookNow = workbookNow.replace(/<\/(\w+:)?sheets>/, (end) => `<${sp}sheet name="${escapeAttr(name)}" sheetId="${sheetId}" ${idAttr}="rId${rid}"/>${end}`);
          // every workbook view opens on it; <bookViews> comes right before <sheets> (after workbookProtection)
          if (el("workbookView", "").test(workbookNow)) {
            workbookNow = workbookNow.replace(el("workbookView"), (m, p = "", attrs: string) =>
              `<${p}workbookView${withAttr(attrs, "activeTab", String(left))}${m.slice(`<${p}workbookView${attrs}`.length)}`,
            );
          } else {
            const view = `<${sp}workbookView activeTab="${left}"/>`;
            const views = el("bookViews", "").exec(workbookNow);
            const sheetsAt = el("sheets", "").exec(workbookNow)?.index ?? -1;
            if (views) workbookNow = workbookNow.replace(views[0], () => `<${views[1] ?? ""}bookViews${views[2]}>${views[3] ?? ""}${view}</${views[1] ?? ""}bookViews>`);
            else if (sheetsAt >= 0) workbookNow = `${workbookNow.slice(0, sheetsAt)}<${sp}bookViews>${view}</${sp}bookViews>${workbookNow.slice(sheetsAt)}`;
          }
          const root = /<(\w+:)?workbook\b([^>]*)>/.exec(workbook);
          const prefix = (root?.[1] ?? "").replace(/:$/, "");
          const ns = attr(root?.[2] ?? "", prefix ? `xmlns:${prefix}` : "xmlns") || "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
          addedParts.set(part, noticeSheetXml(ns, notice));
          await selectOnly(false);
          added = name;
          changed = true;
        }
      }
      if (selectEdited && !added) await selectOnly(true);
      return { added, skipped };
    },
    headers() {
      const out: string[] = [];
      editCells(xml, (c) => {
        if (c.header) out[c.col] = value(c);
        return c.xml;
      });
      return Array.from(out, (h) => h ?? "");
    },
    dropColumns(letters) {
      const drop = new Set(letters.map(colIndex));
      xml = editCells(xml, (c) => {
        if (!drop.has(c.col)) return c.xml;
        gone(c);
        return "";
      });
    },
    async mapColumn(letter, fn) {
      const col = colIndex(letter);
      const values = new Set<string>();
      editCells(xml, (c) => {
        if (!c.header && c.col === col) values.add(value(c));
        return c.xml;
      });
      const to = new Map(await Promise.all([...values].map(async (v) => [v, await fn(v)] as const)));
      xml = editCells(xml, (c) => {
        const v = c.header || c.col !== col ? undefined : to.get(value(c));
        if (v === undefined || v === value(c)) return c.xml;
        gone(c);
        const { p } = c;
        const attrs = c.attrs.replace(/\s+t\s*=\s*(["'])[^"']*\1/, "");
        return `<${p}c${attrs} t="inlineStr"><${p}is><${p}t>${escape(v)}</${p}t></${p}is></${p}c>`;
      });
    },
    async write() {
      if (!changed) return bytes;
      expandLostMasters();
      const enc = new TextEncoder();
      const edits = new Map([[sheetPart, enc.encode(xml)]]);
      for (const [name, text] of sheetEdits) edits.set(name, enc.encode(text));
      if (orphans.size && sstPart) {
        // keep a string any cell of any sheet still uses; blank the rest (indexes stay, so nothing else moves). A
        // notice tab setNoticeSheet removed is not read: its strings go with it.
        for (const s of sheets) {
          if (dropped.has(s.part)) continue;
          const other = s.part === sheetPart ? xml : await read(s.part);
          for (const m of (other ?? "").matchAll(el("c"))) {
            orphans.delete(sharedIndex({ attrs: m[2], inner: m[3] ?? "" }) ?? -1);
          }
        }
        let i = 0;
        const sst = sstXml.replace(el("si"), (si, p = "") => (orphans.has(i++) ? `<${p}si><${p}t/></${p}si>` : si));
        edits.set(sstPart, enc.encode(sst));
      }
      // edited cells may feed formulas elsewhere: Excel recalculates on open instead of showing cached results
      const wb = withRecalcOnLoad(workbookNow);
      if (wb !== workbook) edits.set("xl/workbook.xml", enc.encode(wb));
      // setNoticeSheet: the workbook's relationships without an old notice tab, with the new one
      if (relsNow !== relsXml) edits.set("xl/_rels/workbook.xml.rels", enc.encode(relsNow));
      // highlightCells: the added fill and cell styles (read above, never written before this)
      if (stylesChanged && styles !== stylesXml) edits.set(stylesPart, enc.encode(styles));
      const added: Entry[] = [];
      const newEntry = async (name: string, data: Bytes): Promise<Entry> =>
        ({ name, nameBytes: enc.encode(name), flags: 0, method: 8, time: 0, date: 0, crc: crc32(data), usize: data.length, raw: await deflate(data) });
      let types = typesNow; // setNoticeSheet's content types, then core.xml's when it is added below
      if (description !== null) {
        const core = await read("docProps/core.xml");
        const rels = await read("_rels/.rels");
        if (core !== null) {
          const next = withDocDescription(core, description);
          if (next !== core) edits.set("docProps/core.xml", enc.encode(next));
        } else if (description && types && rels !== null) {
          // no core properties part (some converters leave it out): add one, with its content type and relationship
          const override = '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>';
          const rel = '<Relationship Id="rIdCoreProps" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>';
          types = types.replace(/<\/(\w+:)?Types>/, (m) => `${override}${m}`);
          edits.set("_rels/.rels", enc.encode(rels.replace(/<\/(\w+:)?Relationships>/, (m) => `${rel}${m}`)));
          added.push(await newEntry("docProps/core.xml", enc.encode(withDocDescription(CORE_PROPERTIES_EMPTY, description))));
        }
      }
      if (types !== typesXml) edits.set("[Content_Types].xml", enc.encode(types));
      for (const [name, text] of addedParts) added.push(await newEntry(name, enc.encode(text)));
      const out: Entry[] = [];
      for (const e of entries) {
        if (dropped.has(e.name)) continue; // an old notice tab's parts
        const data = edits.get(e.name);
        if (!data) out.push(e);
        else out.push({ ...e, method: 8, crc: crc32(data), usize: data.length, raw: await deflate(data) });
      }
      return writeZip([...out, ...added]);
    },
  };
}
