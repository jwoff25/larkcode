/** A field, quoted or not, and what ends it: a comma, a line break or the end of the text. */
const FIELD = /(?:"((?:[^"]|"")*)"|([^,\r\n]*))(,|\r\n|\n|\r|$)/y;

/**
 * The rows of a CSV file's text, without its blank lines.
 * @param {string} text
 * @returns {string[][]}
 */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  const field = new RegExp(FIELD);
  field.lastIndex = text.startsWith("\uFEFF") ? 1 : 0;
  while (field.lastIndex < text.length || row.length > 0) {
    const start = field.lastIndex;
    const match = field.exec(text) ?? unevenQuote(text, start, field);
    const [, quoted, plain, end] = match;
    row.push(quoted === undefined ? plain : quoted.replaceAll('""', '"'));
    if (end === ",") continue;
    if (row.length > 1 || quoted !== undefined || plain.trim() !== "") rows.push(row);
    row = [];
  }
  return rows;
}

/** Takes a field whose quotes don't pair up as it is, up to the next comma or line break. */
function unevenQuote(text, start, field) {
  const [plain] = /^[^,\r\n]*/.exec(text.slice(start));
  const [end] = /^(?:,|\r\n|\n|\r|$)/.exec(text.slice(start + plain.length));
  field.lastIndex = start + plain.length + end.length;
  return [plain, undefined, plain.replace(/^"|"$/g, ""), end];
}
