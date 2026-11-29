import type { Annotation } from "@stepwise/schema";

/** An annotation with its index in the chunk's list, which identifies it for hover and pinning. */
export interface IndexedAnnotation {
  index: number;
  annotation: Annotation;
}

/** The chunk's annotations on `file`, in order, with their indexes in the full list. */
export function annotationsForFile(annotations: readonly Annotation[], file: string): IndexedAnnotation[] {
  return annotations.flatMap((annotation, index) => (annotation.file === file ? [{ index, annotation }] : []));
}

/** The annotations whose range covers `line`, narrowest first, so a line note wins over the block around it. */
export function annotationsAtLine(annotations: readonly IndexedAnnotation[], line: number): IndexedAnnotation[] {
  return annotations
    .filter(({ annotation: { range } }) => range.startLine <= line && line <= range.endLine)
    .sort((a, b) => span(a) - span(b) || a.index - b.index);
}

/** "line 4" or "lines 4–9". */
export function describeRange({ startLine, endLine }: Annotation["range"]): string {
  return startLine === endLine ? `line ${startLine}` : `lines ${startLine}–${endLine}`;
}

function span({ annotation: { range } }: IndexedAnnotation): number {
  return range.endLine - range.startLine;
}
