/**
 * Reads contacts from a CSV file's text. The first row names the columns; blank lines are skipped.
 * @param {string} text
 * @returns {Record<string, string>[]} one object per contact, by column name
 */
export function importContacts(text) {
  const [header, ...rows] = text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => line.split(",").map((field) => field.replace(/^"|"$/g, "")));
  if (!header) return [];
  return rows.map((row) => Object.fromEntries(header.map((name, i) => [name, row[i] ?? ""])));
}
