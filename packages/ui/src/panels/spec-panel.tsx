import { useHarness, useSessionContext } from "../session-context.js";
import { TextForm } from "../text-form.js";

/** The request, the spec with its decisions log, and the forms to ask for a spec or changes to it. */
export function SpecPanel() {
  const { harness, isBusy } = useHarness();
  const { controls } = useSessionContext();
  const { phase, request, spec } = harness;
  return (
    <div className="panel spec">
      {phase === "SPEC" ? (
        <TextForm
          label="What do you want to build?"
          submitLabel="Write the spec"
          placeholder="For example: a CLI that counts the words in a file"
          disabled={isBusy}
          onSubmit={(text) => void controls.run("Writing the spec", "session.writeSpec", { request: text })}
        />
      ) : null}
      {phase === "SPEC_REVIEW" ? (
        <TextForm
          label="Ask for changes to the spec"
          submitLabel="Revise the spec"
          disabled={isBusy}
          onSubmit={(feedback) => void controls.run("Revising the spec", "session.writeSpec", { feedback })}
        />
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
      {phase === "SPEC_REVIEW" ? (
        <TextForm
          label="Or start over with a new request"
          submitLabel="Write a new spec"
          disabled={isBusy}
          onSubmit={(text) => void controls.run("Writing the spec", "session.writeSpec", { request: text })}
        />
      ) : null}
    </div>
  );
}
