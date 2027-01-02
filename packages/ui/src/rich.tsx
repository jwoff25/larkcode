import { type TextValue, translatedParts } from "@larkcode/i18n";
import { Fragment, type ReactNode } from "react";

const TAG = /<(strong|code|em|kbd)>(.*?)<\/\1>/s;

/** Marks where value `index` goes while the translated text is split at its tags. Private use, so never in text. */
const marker = (index: number): string => `\uE000${index}\uE001`;
const MARKER = /\uE000(\d+)\uE001/;

/**
 * Like `t`, for text with elements in it: rich`Press <strong>Save</strong> in ${link}`. `<strong>`, `<code>`, `<em>`
 * and `<kbd>` become elements. Values may be elements too, and are never read as tags.
 */
export function rich(strings: TemplateStringsArray, ...values: (TextValue | ReactNode)[]): ReactNode {
  const template = translatedParts(strings)
    .map((part) => (typeof part === "string" ? part : marker(part)))
    .join("");
  return withTags(template, values);
}

function withTags(template: string, values: readonly ReactNode[]): ReactNode {
  const match = TAG.exec(template);
  if (!match) return withValues(template, values);
  const [whole, Tag, inner = ""] = match;
  const end = match.index + whole.length;
  return (
    <>
      {withValues(template.slice(0, match.index), values)}
      {Tag === "strong" ? <strong>{withValues(inner, values)}</strong> : null}
      {Tag === "code" ? <code>{withValues(inner, values)}</code> : null}
      {Tag === "em" ? <em>{withValues(inner, values)}</em> : null}
      {Tag === "kbd" ? <kbd>{withValues(inner, values)}</kbd> : null}
      {withTags(template.slice(end), values)}
    </>
  );
}

function withValues(template: string, values: readonly ReactNode[]): ReactNode {
  return template.split(MARKER).map((part, i) =>
    // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one text never move
    i % 2 === 0 ? part : <Fragment key={i}>{values[Number(part)]}</Fragment>,
  );
}
