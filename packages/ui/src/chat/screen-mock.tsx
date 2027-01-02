import { t } from "@larkcode/i18n";
import type { MockViewport } from "@larkcode/schema";
import { useMemo, useState } from "react";
import { type MockPicture, mockPicture, mockViews } from "./mock-render.js";

/** How wide a mock's narrower views are drawn until clicked: about the size of the device held up to the screen. */
const FIT_WIDTH: Partial<Record<MockViewport, number>> = { mobile: 300, tablet: 480 };

/**
 * A ```mock block from the High Level Design: a styled HTML page drawn as a picture of the screen it mocks up, once in
 * each view it is laid out for, so the user sees the intended look before anything is built. They are images, so
 * nothing in the model-written page can run or style the app. Clicking one toggles between fitting the panel and full
 * size; the HTML stays one click away.
 */
export function ScreenMock({ source, meta }: { source: string; meta?: string }) {
  const pictures = useMemo(() => {
    try {
      return mockViews(meta).map((view) => ({ view, picture: mockPicture(source, view) }));
    } catch {
      return [];
    }
  }, [source, meta]);
  const [hasFailed, setFailed] = useState(false);
  const isBroken = hasFailed || pictures.length === 0;
  return (
    <figure className="md-mock">
      {isBroken ? (
        <p className="md-diagram-error">{t`This mock couldn't be drawn, so its HTML is shown below.`}</p>
      ) : (
        <div className="md-mock-views">
          {pictures.map(({ view, picture }) => (
            <MockView key={view} view={view} picture={picture} onBroken={() => setFailed(true)} />
          ))}
        </div>
      )}
      <details className="md-diagram-source" open={isBroken}>
        <summary>{t`Mock HTML`}</summary>
        <pre className="md-code">{source}</pre>
      </details>
    </figure>
  );
}

/** The picture of a mock in one view. */
function MockView(props: { view: MockViewport; picture: MockPicture; onBroken: () => void }) {
  const { view, picture, onBroken } = props;
  const { url, width, height } = picture;
  const [isFullSize, setFullSize] = useState(false);
  const label = t`${view.charAt(0).toUpperCase()}${view.slice(1)} mock of the screen`;
  return (
    <div className="md-mock-scroll">
      <button
        type="button"
        className={`md-mock-frame${isFullSize ? " is-full-size" : ""}`}
        style={isFullSize ? undefined : { maxWidth: FIT_WIDTH[view] ?? width }}
        onClick={() => setFullSize((full) => !full)}
        aria-pressed={isFullSize}
        title={isFullSize ? t`Fit to the panel` : t`Show at full size`}
      >
        {/* Inside an SVG, so that the page keeps its own window size however small it is drawn: as a plain image, its
            media queries would go by the size on screen, and a desktop mock in a narrow panel would show a phone's. */}
        <svg
          className="md-mock-image"
          viewBox={`0 0 ${width} ${height}`}
          width={width}
          height={height}
          role="img"
          aria-label={label}
        >
          <image href={url} width={width} height={height} onError={onBroken} />
        </svg>
      </button>
    </div>
  );
}
