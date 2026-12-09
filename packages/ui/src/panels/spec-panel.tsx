import { useHarness } from "../session-context.js";

/** The request and the spec with its decisions log. Changes to the spec are asked for in the chat. */
export function SpecPanel() {
  const { harness } = useHarness();
  const { phase, request, spec } = harness;
  if (phase === "SPEC" && !request) {
    return (
      <div className="panel spec">
        <p className="panel-empty">
          No spec yet. Describe what you want in the chat: small changes get a short spec automatically, and bigger ones
          get a full spec here for you to review.
        </p>
      </div>
    );
  }
  return (
    <div className="panel spec">
      {phase === "SPEC_REVIEW" ? (
        <p className="panel-callout">Review the spec, then approve it, or tell LarkCode what to change in the chat.</p>
      ) : null}
      {request ? (
        <>
          <h3>Request</h3>
          <pre className="prose">{request}</pre>
        </>
      ) : null}
      {spec ? (
        <>
          <h3>Spec</h3>
          <pre className="prose">{spec}</pre>
        </>
      ) : null}
    </div>
  );
}
