import { Component, type ErrorInfo, type ReactNode } from "react";

type Props = {
  children: ReactNode;
  /** Starts the window again from scratch. The session keeps running in the host, so nothing is lost. */
  onReload?: () => void;
};

type State = { error: Error | undefined; componentStack: string };

/**
 * Catches an error thrown while drawing the UI, which React would otherwise answer by removing the whole page and
 * leaving a blank window. Shows what failed instead, with a way to reload the window and the details to report.
 */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: undefined, componentStack: "" };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    this.setState({ componentStack: info.componentStack ?? "" });
    // The host keeps the renderer's console errors in its log (see the desktop app's renderer log).
    console.error("LarkCode: the window failed to draw", error, info.componentStack);
  }

  override render(): ReactNode {
    const { error, componentStack } = this.state;
    if (!error) return this.props.children;
    const details = `${error.stack ?? `${error.name}: ${error.message}`}${componentStack ? `\n\nIn:${componentStack}` : ""}`;
    const reload = this.props.onReload ?? (() => window.location.reload());
    return (
      <main className="start crash-screen" role="alert">
        <h1>This window hit a bug</h1>
        <p>
          LarkCode couldn't draw this window. Your project and anything LarkCode was doing are safe: the work goes on in
          the background, and reloading the window picks it up where it is.
        </p>
        <p className="crash-message">
          <code>{error.message || error.name}</code>
        </p>
        <div className="crash-actions">
          <button type="button" className="primary" onClick={reload}>
            Reload window
          </button>
          <button type="button" onClick={() => void navigator.clipboard?.writeText(details)}>
            Copy details
          </button>
        </div>
        <details className="crash-details">
          <summary>Details for a bug report</summary>
          <pre>{details}</pre>
        </details>
      </main>
    );
  }
}
