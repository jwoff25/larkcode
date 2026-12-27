import { MOCK_VIEWPORTS, type MockViewport } from "@larkcode/schema";

/** A screen mock drawn as an SVG picture: its `data:` URL and its size in CSS pixels. */
export interface MockPicture {
  url: string;
  width: number;
  height: number;
}

/** Elements that could run code, load something or change how the page is read; a mock is only a picture. */
const STRIPPED = "script, noscript, iframe, frame, object, embed, link, base, meta, template";

/**
 * Lays the page out at exactly the mock's viewport, as a browser window would: the page fills the window, its own
 * background reaches the edges, and a first child's margin doesn't pull the page down. The mock's own CSS comes
 * after, so it can override any of this.
 */
function frameStyle(width: number, height: number): string {
  return (
    `html{width:${width}px;height:${height}px;overflow:hidden}` +
    "body{margin:0;min-height:100%;display:flow-root;box-sizing:border-box}"
  );
}

/** The viewport a ```mock fence names after its language (```mock mobile); desktop when it names none or another. */
export function mockViewport(meta: string | undefined): MockViewport {
  const word = meta?.trim().split(/\s+/)[0]?.toLowerCase();
  return word === "mobile" || word === "terminal" ? word : "desktop";
}

/**
 * Draws a model-written HTML page as an SVG picture (a `foreignObject` holding the page as XHTML). Browsers draw an
 * SVG shown in an `<img>` without running scripts or loading anything outside it, so the page can't touch the app;
 * scripts, event handlers and links to outside files are removed as well.
 */
export function mockPicture(html: string, viewport: MockViewport): MockPicture {
  const { width, height } = MOCK_VIEWPORTS[viewport];
  const doc = new DOMParser().parseFromString(html, "text/html");
  for (const element of Array.from(doc.querySelectorAll(STRIPPED))) element.remove();
  for (const element of Array.from(doc.querySelectorAll("*"))) {
    for (const { name } of Array.from(element.attributes)) {
      if (/^on/i.test(name)) element.removeAttribute(name);
    }
  }
  const frame = doc.createElement("style");
  frame.textContent = frameStyle(width, height);
  doc.head.prepend(frame);
  const page = new XMLSerializer().serializeToString(doc.documentElement);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<foreignObject x="0" y="0" width="${width}" height="${height}">${page}</foreignObject></svg>`;
  return { url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, width, height };
}
