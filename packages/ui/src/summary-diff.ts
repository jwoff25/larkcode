/** A run of a file summary's words, and whether the chunk changed them. */
export interface SummaryPart {
  text: string;
  isChanged: boolean;
}

/** Unchanged runs this short between two changed ones are highlighted too: a lone "the" left plain reads as noise. */
const MAX_BRIDGED_WORDS = 2;

/**
 * `summary` split into the words that are the same as in `before` and those that are new or different. Punctuation
 * and case at a sentence's edge don't count as a change. The parts joined give `summary` with single spaces.
 */
export function summaryParts(before: string, summary: string): SummaryPart[] {
  const words = summary.split(/\s+/).filter(Boolean);
  const isChanged = bridged(changedWords(before.split(/\s+/).filter(Boolean), words));
  const parts: SummaryPart[] = [];
  words.forEach((word, i) => {
    const last = parts.at(-1);
    if (last && last.isChanged === isChanged[i]) last.text += ` ${word}`;
    else {
      // The space goes with the unchanged run, so the highlight starts and ends at a word.
      if (last && !last.isChanged) last.text += " ";
      parts.push({ text: last?.isChanged ? ` ${word}` : word, isChanged: isChanged[i] ?? false });
    }
  });
  return parts;
}

/** For each of `after`'s words, whether it is outside the longest run of words, in order, it shares with `before`. */
function changedWords(before: readonly string[], after: readonly string[]): boolean[] {
  const a = before.map(comparable);
  const b = after.map(comparable);
  // common[i][j]: how many words a[i..] and b[j..] share, in order.
  const common = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  const at = (i: number, j: number) => common[i]?.[j] ?? 0;
  for (let i = a.length - 1; i >= 0; i--) {
    const row = common[i];
    if (!row) continue;
    for (let j = b.length - 1; j >= 0; j--) {
      row[j] = a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const changed = b.map(() => true);
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      changed[j] = false;
      i++;
      j++;
    } else if (at(i + 1, j) >= at(i, j + 1)) i++;
    else j++;
  }
  return changed;
}

function comparable(word: string): string {
  return word.toLowerCase().replace(/^[("'“‘]+|[)"'”’.,;:!?]+$/g, "") || word;
}

function bridged(changed: readonly boolean[]): boolean[] {
  const result = [...changed];
  let lastChanged = -1;
  changed.forEach((isChanged, i) => {
    if (!isChanged) return;
    if (lastChanged >= 0 && i - lastChanged - 1 <= MAX_BRIDGED_WORDS) result.fill(true, lastChanged, i);
    lastChanged = i;
  });
  return result;
}
