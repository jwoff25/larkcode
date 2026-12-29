import { parseCsv } from "./csv.mjs";

/**
 * Reads contacts from a CSV file's text. The first row names the columns; blank lines are skipped.
 * @param {string} text
 * @returns {Record<string, string>[]} one object per contact, by column name
 */
export function importContacts(text) {
  const [header, ...rows] = parseCsv(text);
  if (!header) return [];
  return rows.map((row) => Object.fromEntries(header.map((name, i) => [name, row[i] ?? ""])));
}
