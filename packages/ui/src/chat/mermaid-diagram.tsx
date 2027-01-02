import { t } from "@larkcode/i18n";
import { useEffect, useState } from "react";
import { useColorScheme } from "../color-scheme.js";
import { rich } from "../rich.js";
import { renderMermaidSvg, svgDataUrl } from "./mermaid-render.js";

type DiagramState = { status: "drawing" } | { status: "drawn"; url: string } | { status: "failed"; message: string };

/** The first line of a diagram's source that isn't blank or a comment, such as `sequenceDiagram`. */
function diagramType(source: string): string {
  const line = source.split("\n").find((l) => l.trim() !== "" && !l.trim().startsWith("%%"));
  return line?.trim().split(/\s+/)[0] ?? "diagram";
}

/** The headline of Mermaid's error ("Parse error on line 3"); the lines after it point at columns of the source. */
function firstLine(message: string): string {
  const line = message.split("\n")[0]?.trim().replace(/:$/, "") ?? "";
  return line === "" ? "" : `${line}.`;
}

/**
 * A ```mermaid block drawn as a diagram. It is shown as an image, so nothing in the model-written source can run or
 * style the app. When Mermaid can't draw it, the source is shown instead with the reason, so nothing is lost.
 */
export function MermaidDiagram({ source }: { source: string }) {
  const scheme = useColorScheme();
  const [state, setState] = useState<DiagramState>({ status: "drawing" });

  useEffect(() => {
    let current = true;
    setState({ status: "drawing" });
    renderMermaidSvg(source, scheme).then(
      (svg) => current && setState({ status: "drawn", url: svgDataUrl(svg) }),
      (err: unknown) =>
        current && setState({ status: "failed", message: firstLine(err instanceof Error ? err.message : String(err)) }),
    );
    return () => {
      current = false;
    };
  }, [source, scheme]);

  const label = t`${diagramType(source)} diagram`;
  if (state.status === "failed") {
    return (
      <div className="md-diagram md-diagram-failed">
        <p className="md-diagram-error">{rich`This diagram couldn't be drawn, so its source is shown. ${state.message}`}</p>
        <pre className="md-code">{source}</pre>
      </div>
    );
  }
  return (
    <figure className="md-diagram">
      {state.status === "drawn" ? (
        <div className="md-diagram-scroll">
          <img className="md-diagram-image" src={state.url} alt={label} />
        </div>
      ) : (
        <p className="md-diagram-drawing">{rich`Drawing the ${label}…`}</p>
      )}
      <details className="md-diagram-source">
        <summary>{t`Diagram source`}</summary>
        <pre className="md-code">{source}</pre>
      </details>
    </figure>
  );
}
