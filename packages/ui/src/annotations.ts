import { t } from "@larkcode/i18n";
import type { Annotation, UnitTest } from "@larkcode/schema";

/** A note shown beside the code: the explainer's annotations, plus the links between unit tests and the code. */
export interface CodeNote extends Omit<Annotation, "kind"> {
  /** `test` marks a unit test; `tested` marks the code a unit test checks. */
  kind: Annotation["kind"] | "test" | "tested";
}

/** A note with its index in the chunk's list, which identifies it for hover and pinning. */
export interface IndexedAnnotation {
  index: number;
  annotation: CodeNote;
}

/** Where a note's link goes: the other end of a unit test. */
export interface NoteLink {
  file: string;
  line: number;
  label: string;
}

/**
 * Two notes per unit test, each linking to the other end: one on the test, saying what it checks, and one on the
 * tested code, when its lines are known, naming the test.
 */
export function unitTestNotes(unitTests: readonly UnitTest[]): { note: CodeNote; link: NoteLink | undefined }[] {
  return unitTests.flatMap(({ file, range, name, covers }) => {
    const where = covers.range ? `, ${describeRange(covers.range)}` : "";
    const onTest = {
      note: {
        file,
        range,
        kind: "test" as const,
        text: t`**${name}** checks \`${covers.name}\` in \`${covers.file}\`${where}.`,
      },
      link: covers.range
        ? { file: covers.file, line: covers.range.startLine, label: t`Go to ${covers.name}` }
        : undefined,
    };
    if (!covers.range) return [onTest];
    const onCode = {
      note: { file: covers.file, range: covers.range, kind: "tested" as const, text: t`Checked by **${name}**.` },
      link: { file, line: range.startLine, label: t`Go to the test` },
    };
    return [onTest, onCode];
  });
}

/** The chunk's notes on `file`, in order, with their indexes in the full list. */
export function annotationsForFile(annotations: readonly CodeNote[], file: string): IndexedAnnotation[] {
  return annotations.flatMap((annotation, index) => (annotation.file === file ? [{ index, annotation }] : []));
}

/** The annotations whose range covers `line`, narrowest first, so a line note wins over the block around it. */
export function annotationsAtLine(annotations: readonly IndexedAnnotation[], line: number): IndexedAnnotation[] {
  return annotations
    .filter(({ annotation: { range } }) => range.startLine <= line && line <= range.endLine)
    .sort((a, b) => span(a) - span(b) || a.index - b.index);
}

/** "line 4" or "lines 4–9". */
export function describeRange({ startLine, endLine }: CodeNote["range"]): string {
  return startLine === endLine ? t`line ${startLine}` : t`lines ${startLine}–${endLine}`;
}

function span({ annotation: { range } }: IndexedAnnotation): number {
  return range.endLine - range.startLine;
}
