import { useMemo, useState } from "react";
import { mockPicture, mockViewport } from "./mock-render.js";

/** How wide a phone mock is drawn until it is clicked: about the size of a phone held up to the screen. */
const MOBILE_FIT_WIDTH = 300;

/**
 * A ```mock block from the High Level Design: a styled HTML page drawn as a picture of the screen it mocks up, so
 * the user sees the intended look before anything is built. It is an image, so nothing in the model-written page can
 * run or style the app. Clicking it toggles between fitting the panel and full size; the HTML stays one click away.
 */
export function ScreenMock({ source, meta }: { source: string; meta?: string }) {
  const viewport = mockViewport(meta);
  const picture = useMemo(() => {
    try {
      return mockPicture(source, viewport);
    } catch {
      return undefined;
    }
  }, [source, viewport]);
  const [isFullSize, setFullSize] = useState(false);
  const [isBroken, setBroken] = useState(false);
  const label = `${viewport.charAt(0).toUpperCase()}${viewport.slice(1)} mock of the screen`;

  return (
    <figure className={`md-mock md-mock-${viewport}`}>
      {picture === undefined || isBroken ? (
        <p className="md-diagram-error">This mock couldn't be drawn, so its HTML is shown below.</p>
      ) : (
        <div className="md-mock-scroll">
          <button
            type="button"
            className={`md-mock-frame${isFullSize ? " is-full-size" : ""}`}
            style={isFullSize ? undefined : { maxWidth: viewport === "mobile" ? MOBILE_FIT_WIDTH : picture.width }}
            onClick={() => setFullSize((full) => !full)}
            aria-pressed={isFullSize}
            title={isFullSize ? "Fit to the panel" : "Show at full size"}
          >
            <img
              className="md-mock-image"
              src={picture.url}
              width={picture.width}
              height={picture.height}
              alt={label}
              onError={() => setBroken(true)}
            />
          </button>
        </div>
      )}
      <details className="md-diagram-source" open={picture === undefined || isBroken}>
        <summary>Mock HTML</summary>
        <pre className="md-code">{source}</pre>
      </details>
    </figure>
  );
}
