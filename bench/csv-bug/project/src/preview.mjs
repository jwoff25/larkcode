/** Most contacts the preview shows. */
const PREVIEW_ROWS = 3;

/**
 * What the import dialog shows before the user confirms.
 * @param {string} text the CSV file's text
 * @returns {{ count: number, columns: string[], names: string[] }} how many contacts the file has, its columns, and the
 *   first column of the first few contacts
 */
export function previewImport(text) {
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  const cells = (line) => line.split(",").map((field) => field.replace(/^"|"$/g, ""));
  const [header, ...rows] = lines;
  return {
    count: rows.length,
    columns: header ? cells(header) : [],
    names: rows.slice(0, PREVIEW_ROWS).map((row) => cells(row)[0] ?? ""),
  };
}
