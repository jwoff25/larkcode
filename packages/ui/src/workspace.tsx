import type { HarnessView, SessionView } from "@stepwise/rpc";
import { ActionBar } from "./action-bar.js";
import { DockLayout } from "./dock-layout.js";
import type { ColorScheme } from "./highlight.js";

type Props = {
  view: SessionView;
  harness: HarnessView;
  scheme: ColorScheme;
  isRejecting: boolean;
  setRejecting: (isRejecting: boolean) => void;
  discardEdits: boolean;
  setDiscardEdits: (discardEdits: boolean) => void;
};

/** A set-up project: the header, the actions bar and the dockable panels. */
export function Workspace({ view, harness, scheme, ...actionBar }: Props) {
  const index = harness.plan.chunks.findIndex((chunk) => chunk.id === harness.chunkId);
  return (
    <main className="workspace">
      <header className="header">
        <h1>{view.projectName}</h1>
        <span className="muted" title={view.projectRoot}>
          {view.projectRoot}
        </span>
        {index >= 0 ? (
          <span className="badge">
            Chunk {index + 1} of {harness.plan.chunks.length}
          </span>
        ) : null}
        <span className="badge">{harness.mode}</span>
      </header>
      <ActionBar harness={harness} {...actionBar} />
      <DockLayout scheme={scheme} phase={harness.phase} />
    </main>
  );
}
