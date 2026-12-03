import { BirdLogo } from "./bird-logo.js";
import { useSessionContext } from "./session-context.js";

/** The project picker: open a folder, or one of the recent projects. */
export function StartScreen({ onOpenApiKeys }: { onOpenApiKeys: () => void }) {
  const { state, controls } = useSessionContext();
  const isBusy = state.busy !== undefined;
  return (
    <main className="start">
      <div className="brand">
        <BirdLogo size={72} />
        <h1>LarkCode</h1>
      </div>
      <p className="muted">Build software with an AI that teaches, about 50 lines at a time.</p>
      <button type="button" className="primary" disabled={isBusy} onClick={() => void controls.chooseProject()}>
        Open a project folder…
      </button>
      <button type="button" onClick={onOpenApiKeys}>
        API keys…
      </button>
      {state.recentProjects.length > 0 ? (
        <section aria-labelledby="recent-heading">
          <h2 id="recent-heading">Recent projects</h2>
          <ul className="recent">
            {state.recentProjects.map((project) => (
              <li key={project.path}>
                <button type="button" disabled={isBusy} onClick={() => void controls.openProject(project.path)}>
                  <strong>{project.name}</strong>
                  <span className="muted">{project.path}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </main>
  );
}
