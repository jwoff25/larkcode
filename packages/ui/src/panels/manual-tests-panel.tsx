import type { ManualTestsView } from "@larkcode/rpc";
import { useId } from "react";
import { InlineMarkdown, Markdown } from "../chat/markdown.js";
import { useHarness, useSessionContext } from "../session-context.js";

/**
 * The manual tests on the presented chunk: get them suggested, try each one and check it off. Where they are gated,
 * the chunk can be approved once every test is checked off.
 */
export function ManualTestsPanel() {
  const { harness, isBusy } = useHarness();
  const { controls } = useSessionContext();
  const { manualTests, presented, phase } = harness;
  if (!manualTests || !presented) {
    return (
      <div className="panel">
        <p className="muted">When a chunk is presented, its manual tests appear here.</p>
      </div>
    );
  }
  const isVerifying = phase === "VERIFY";
  const start = () => void controls.run("Writing manual tests", "session.startManualTests", {});

  return (
    <div className="panel manual-tests">
      <h2>Manual tests for chunk {presented.chunk.id}</h2>
      {manualTests.isWritten ? (
        <Checklist manualTests={manualTests} canCheck={isVerifying && !isBusy} />
      ) : isVerifying ? (
        <>
          <p>
            LarkCode suggests a few things to try by hand to see the chunk working
            {manualTests.mode === "gated" ? "; check each one off before you approve it." : ". You can skip them."}
          </p>
          <button type="button" disabled={isBusy} onClick={start}>
            Get manual tests
          </button>
        </>
      ) : (
        <p className="muted">
          {manualTests.mode === "off"
            ? 'Manual tests are off for this project. Turn them on with "manualTests": { "mode": "optional" } (or "gated") in .harness/config.json.'
            : "No manual tests were written for this chunk."}
        </p>
      )}
    </div>
  );
}

function Checklist({ manualTests, canCheck }: { manualTests: ManualTestsView; canCheck: boolean }) {
  const { controls } = useSessionContext();
  const baseId = useId();
  const total = manualTests.tests.length;
  const done = manualTests.tests.filter((test) => test.checked).length;
  const setChecked = (number: number, checked: boolean) =>
    void controls.run(checked ? "Checking off" : "Unchecking", "session.checkManualTests", {
      numbers: [number],
      checked,
    });

  return (
    <>
      {manualTests.note ? (
        <div className="markdown">
          <Markdown text={manualTests.note} />
        </div>
      ) : null}
      {total === 0 ? (
        <p className="muted">Nothing to test by hand in this chunk.</p>
      ) : (
        <>
          <p>
            <strong>
              {done} of {total} checked off
            </strong>
            {done === total ? " – approve the chunk when you're ready." : null}
          </p>
          <ol className="manual-test-list">
            {manualTests.tests.map((test, i) => {
              const id = `${baseId}-${i}`;
              return (
                <li key={test.title} className={test.checked ? "checked" : undefined}>
                  <div className="manual-test-title">
                    <input
                      id={id}
                      type="checkbox"
                      checked={test.checked}
                      disabled={!canCheck}
                      onChange={(event) => setChecked(i + 1, event.target.checked)}
                    />
                    <label htmlFor={id}>
                      <InlineMarkdown text={test.title} />
                    </label>
                  </div>
                  <ol className="manual-test-steps">
                    {keyedSteps(test.steps).map(({ key, step }) => (
                      <li key={key} className="prose">
                        <InlineMarkdown text={step} />
                      </li>
                    ))}
                  </ol>
                  <p className="prose">
                    <strong>Expect:</strong> <InlineMarkdown text={test.expected} />
                  </p>
                </li>
              );
            })}
          </ol>
          {done < total ? (
            <p className="muted">
              A test doesn't work? Fix the code in your editor (LarkCode reviews your edits when you approve) or reject
              the chunk with what failed.
            </p>
          ) : null}
        </>
      )}
    </>
  );
}

/** A test's steps with keys that stay unique when the same step comes twice (such as "Press Enter"). */
function keyedSteps(steps: readonly string[]): Array<{ key: string; step: string }> {
  const seen = new Map<string, number>();
  return steps.map((step) => {
    const count = (seen.get(step) ?? 0) + 1;
    seen.set(step, count);
    return { key: `${step}#${count}`, step };
  });
}
