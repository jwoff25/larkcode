import type { HarnessView, SessionView } from "@larkcode/rpc";
import { ActionBar } from "./action-bar.js";
import { BirdLogo } from "./bird-logo.js";
import { DockLayout, useDockController } from "./dock-layout.js";
import type { ColorScheme } from "./highlight.js";
import { LayoutMenu } from "./layout-menu.js";
import { useSessionContext } from "./session-context.js";

type Props = {
  view: SessionView;
  harness: HarnessView;
  scheme: ColorScheme;
  isRejecting: boolean;
  setRejecting: (isRejecting: boolean) => void;
  discardEdits: boolean;
  setDiscardEdits: (discardEdits: boolean) => void;
  onOpenApiKeys: () => void;
  onOpenSettings: () => void;
};

/** A set-up project: the header, the actions bar and the dockable panels. */
export function Workspace({ view, harness, scheme, onOpenApiKeys, onOpenSettings, ...actionBar }: Props) {
  const { controls } = useSessionContext();
  const dock = useDockController(harness.layout, view.projectRoot, harness.phase, controls.showNotice);
  const index = harness.plan.chunks.findIndex((chunk) => chunk.id === harness.chunkId);
  return (
    <main className="workspace">
      <header className="header">
        <BirdLogo size={24} className="header-logo" />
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
        <LayoutMenu view={view} harness={harness} dock={dock} />
        <button type="button" onClick={onOpenSettings}>
          Settings…
        </button>
        <button type="button" onClick={onOpenApiKeys}>
          API keys…
        </button>
      </header>
      <ActionBar harness={harness} {...actionBar} />
      <DockLayout scheme={scheme} phase={harness.phase} dock={dock} />
    </main>
  );
}
