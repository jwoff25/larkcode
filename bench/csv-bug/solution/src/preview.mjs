import { parseCsv } from "./csv.mjs";

/** Most contacts the preview shows. */
const PREVIEW_ROWS = 3;

/**
 * What the import dialog shows before the user confirms.
 * @param {string} text the CSV file's text
 * @returns {{ count: number, columns: string[], names: string[] }} how many contacts the file has, its columns, and the
 *   first column of the first few contacts
 */
export function previewImport(text) {
  const [columns = [], ...rows] = parseCsv(text);
  return { count: rows.length, columns, names: rows.slice(0, PREVIEW_ROWS).map((row) => row[0] ?? "") };
}
