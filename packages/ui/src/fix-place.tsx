import { type Message, msg, t, textOf } from "@larkcode/i18n";
import type { WaitingFixView } from "@larkcode/rpc";
import type { FixPlace } from "@larkcode/schema";
import { InlineMarkdown } from "./chat/markdown.js";
import { Question } from "./icons.js";
import { rich } from "./rich.js";
import { useHarness, useSessionContext } from "./session-context.js";

const PLACES: readonly { place: FixPlace; label: Message }[] = [
  { place: "next", label: msg("Next chunk") },
  { place: "last", label: msg("Last chunk") },
];

/**
 * Asks where a fix goes that isn't part of the chunk on show. It stays usable while a step runs, and nothing waits for
 * the answer: the user can approve the chunk first.
 */
export function FixPlaceCard({ fix }: { fix: WaitingFixView }) {
  const { controls } = useSessionContext();
  const { harness } = useHarness();
  return (
    <section className="chat-question" aria-label={t`Where should this fix go: ${fix.title}`}>
      <div className="chat-question-label">
        <Question size={12} /> {t`Where should this fix go?`}
      </div>
      <p>{rich`${<InlineMarkdown text={fix.title} />} gets a chunk of its own.`}</p>
      <ol className="question-options">
        {PLACES.map(({ place, label }, i) => (
          <li key={place}>
            <button
              type="button"
              className="question-option"
              disabled={harness.chatMode === "explain"}
              onClick={() => void controls.placeFix(fix.id, place)}
            >
              <span className="question-option-key" aria-hidden="true">
                {i + 1}
              </span>
              <span>{textOf(label)}</span>
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}
