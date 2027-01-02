import { currentLanguage, LANGUAGES, type Language, type Message, msg, textOf } from "@larkcode/i18n";
import type { Config } from "@larkcode/schema";

/**
 * The language the models of a project answer in, and write its plans, notes and code comments in: the project's own,
 * or the one LarkCode itself is shown in when the project doesn't set one.
 */
export function conversationLanguage(config: Pick<Config, "language">): Language {
  return config.language ?? currentLanguage();
}

/**
 * Every form a heading or label that LarkCode writes into a project's documents can have. A document keeps the
 * language it was written in, so what looks for a part of it has to know them all.
 */
export function everyForm(message: Message): readonly string[] {
  return LANGUAGES.map((language) => textOf(message, language));
}

/** Whether `line` is the heading `message`, in any language. */
export function isHeading(line: string, message: Message): boolean {
  return everyForm(message).includes(line.trim());
}

/** Where LarkCode logs decisions made while chunks are delivered; it stays the HLD's last section. */
export const DECISIONS_LOG_HEADING = msg("## Decisions log");

/** Where the decisions log starts in `document`, or undefined when it has none. */
export function decisionsLogAt(document: string): number | undefined {
  const starts = everyForm(DECISIONS_LOG_HEADING).flatMap(
    (heading) => new RegExp(`^${heading}\\s*$`, "m").exec(document)?.index ?? [],
  );
  return starts.length === 0 ? undefined : Math.min(...starts);
}
