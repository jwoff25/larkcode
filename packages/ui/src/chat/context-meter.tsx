import { t } from "@larkcode/i18n";
import type { ContextUsageView, HarnessView } from "@larkcode/rpc";
import { useEffect, useId, useRef, useState } from "react";
import { rich } from "../rich.js";
import { useSessionContext } from "../session-context.js";
import { formatTokens } from "../settings-usage.js";

type ContextUse = NonNullable<ContextUsageView["chat"]>;

/** From this share of the context window the meter turns to a warning, and from `FULL_PERCENT` to an alert. */
const HIGH_PERCENT = 75;
const FULL_PERCENT = 90;

/** The ring's radius in its 16-unit box, and its length around. */
const RING_RADIUS = 6;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;

type Props = {
  harness: HarnessView;
  isOpen: boolean;
  setOpen: (isOpen: boolean) => void;
};

/**
 * How full the chat model's context window was with the latest message: a small ring beside the chat box, with the
 * numbers, the other roles' latest prompts and what became of the older messages when it is opened. Shows nothing
 * before the first message, unless opened with `/context`.
 */
export function ContextMeter({ harness, isOpen, setOpen }: Props) {
  const { state, controls } = useSessionContext();
  const read = useRef(controls.read);
  read.current = controls.read;
  const [usage, setUsage] = useState<ContextUsageView | undefined>(undefined);
  const root = useRef<HTMLDivElement>(null);
  const popoverId = useId();
  const isBusy = state.busy !== undefined;

  // biome-ignore lint/correctness/useExhaustiveDependencies: every step of the session (a new view) may have called a model.
  useEffect(() => {
    let isCurrent = true;
    read.current("session.contextUsage", {}).then(
      (next) => {
        if (isCurrent) setUsage(next);
      },
      // The meter is a convenience: a log it can't read shows as an error under Token use in Settings, not here.
      () => {
        if (isCurrent) setUsage(undefined);
      },
    );
    return () => {
      isCurrent = false;
    };
  }, [harness, isBusy]);

  useEffect(() => {
    if (!isOpen) return;
    const close = (event: MouseEvent) => {
      if (!(event.target instanceof Node && root.current?.contains(event.target))) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [isOpen, setOpen]);

  if (!usage?.chat) {
    return isOpen ? (
      <div className="context-meter" ref={root}>
        <section className="mode-popover context-popover" id={popoverId} aria-label={t`Context window`}>
          <h3>{t`Context window`}</h3>
          <p>{t`Nothing has been sent to the model yet. The numbers appear after your first message.`}</p>
        </section>
      </div>
    ) : null;
  }
  const percent = percentOf(usage.chat);
  const { summarizedTurns, recentTurns } = usage.conversation;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape closes the popover from anywhere in it.
    <div
      className="context-meter"
      ref={root}
      onKeyDown={(event) => {
        if (event.key === "Escape") setOpen(false);
      }}
    >
      <button
        type="button"
        className={`context-meter-button ${levelOf(percent)}`}
        aria-label={t`Context window ${percent}% full`}
        aria-expanded={isOpen}
        aria-controls={isOpen ? popoverId : undefined}
        title={t`How full the model's context window was with your last message`}
        onClick={() => setOpen(!isOpen)}
      >
        <svg viewBox="0 0 16 16" width={14} height={14} aria-hidden="true">
          <circle className="context-ring-track" cx={8} cy={8} r={RING_RADIUS} />
          <circle
            className="context-ring-fill"
            cx={8}
            cy={8}
            r={RING_RADIUS}
            strokeDasharray={`${(Math.min(percent, 100) / 100) * RING_LENGTH} ${RING_LENGTH}`}
            transform="rotate(-90 8 8)"
          />
        </svg>
        <span>{percent}%</span>
      </button>
      {isOpen ? (
        <section className="mode-popover context-popover" id={popoverId} aria-label={t`Context window`}>
          <h3>{t`Context window`}</h3>
          <p>{rich`<strong>This chat: ${percent}% full.</strong> Your last message sent ${describeUse(usage.chat)} to ${modelName(usage.chat.model)}: the project, the conversation and LarkCode's instructions.`}</p>
          <p className="muted">
            {summarizedTurns > 0
              ? t`The oldest ${summarizedTurns} of this task's ${summarizedTurns + recentTurns} exchanges are sent as a summary. They stay in the chat for you.`
              : t`When the conversation gets long, LarkCode summarizes the older messages to make room.`}
          </p>
          <table>
            <caption>{rich`<strong>Each role's latest request</strong>Every request has a window of its own, so these don't add up to the chat's ${percent}%.`}</caption>
            <tbody>
              {usage.byRole.map((use) => (
                <tr key={use.role}>
                  <th scope="row">{use.role}</th>
                  <td>{rich`${formatTokens(use.promptTokens)} of ${formatTokens(use.maxContext)}`}</td>
                  <td className={levelOf(percentOf(use))}>{percentOf(use)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted">{t`Set each model's context size in Settings.`}</p>
        </section>
      ) : null}
    </div>
  );
}

function percentOf({ promptTokens, maxContext }: ContextUse): number {
  return Math.round((promptTokens / maxContext) * 100);
}

function levelOf(percent: number): string {
  if (percent >= FULL_PERCENT) return "is-full";
  return percent >= HIGH_PERCENT ? "is-high" : "";
}

function describeUse({ promptTokens, maxContext, isEstimate }: ContextUse): string {
  return t`${isEstimate ? t`about ` : ""}${formatTokens(promptTokens)} of ${formatTokens(maxContext)} tokens`;
}

/** The model's own name, from an id such as `anthropic:claude-sonnet-5-6`. */
function modelName(id: string): string {
  return id.slice(id.indexOf(":") + 1) || id;
}
