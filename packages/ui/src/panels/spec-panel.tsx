import { t } from "@larkcode/i18n";
import { Markdown } from "../chat/markdown.js";
import { HelpTip, HLD_HELP } from "../help-tip.js";
import { useHarness } from "../session-context.js";

/** Whether the spec already quotes the request (the planner's spec does), so the panel needn't show it twice. */
export function specQuotesRequest(spec: string | null): boolean {
  return spec?.includes("> **Request**") ?? false;
}

/** The request and the spec with its decisions log. Changes to the spec are asked for in the chat. */
export function SpecPanel() {
  const { harness } = useHarness();
  const { phase, request, spec } = harness;
  if (phase === "SPEC" && !request) {
    return (
      <div className="panel spec">
        <p className="panel-empty">{t`No HLD yet. Describe what you want in the chat: small changes get a short High Level Design automatically, and bigger ones get a full one here for you to review.`}</p>
      </div>
    );
  }
  return (
    <div className="panel spec">
      {phase === "SPEC_REVIEW" ? (
        <p className="panel-callout">{t`Review the High Level Design, then approve it, or tell LarkCode what to change in the chat.`}</p>
      ) : null}
      {request && !specQuotesRequest(spec) ? (
        <>
          <h3>{t`Request`}</h3>
          <div className="markdown">
            <Markdown text={request} />
          </div>
        </>
      ) : null}
      {spec ? (
        <>
          <h3>
            {t`High Level Design`} <HelpTip label={t`What is the High Level Design?`} text={HLD_HELP} />
          </h3>
          <div className="markdown">
            <Markdown text={spec} />
          </div>
        </>
      ) : null}
    </div>
  );
}
