import type { ColorScheme } from "../highlight.js";

/**
 * Draws Mermaid source as a self-contained SVG document. Mermaid is loaded on first use, so the app only pays for it
 * when a diagram is shown. Its strict security level escapes any HTML in labels and ignores click handlers, and labels
 * are drawn as SVG text rather than embedded HTML, so the result is safe to show as an image.
 * @throws Error with Mermaid's message when the source isn't a diagram Mermaid can draw.
 */
export async function renderMermaidSvg(source: string, scheme: ColorScheme): Promise<string> {
  // Mermaid keeps global state (its config and a scratch element), so diagrams are drawn one at a time.
  const result = queue.then(() => draw(source, scheme));
  queue = result.catch(() => undefined);
  return result;
}

let queue: Promise<unknown> = Promise.resolve();
let counter = 0;

async function draw(source: string, scheme: ColorScheme): Promise<string> {
  const { default: mermaid } = await import("mermaid");
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme: scheme === "dark" ? "dark" : "default",
    // Without this, a diagram Mermaid can't parse is drawn as a bomb picture appended to the page body and left there.
    suppressErrorRendering: true,
    htmlLabels: false,
    flowchart: { htmlLabels: false },
    fontFamily: "system-ui, -apple-system, 'Segoe UI', sans-serif",
  });
  counter += 1;
  const id = `larkcode-diagram-${counter}`;
  try {
    const { svg } = await mermaid.render(id, source);
    return sizedSvg(svg);
  } finally {
    removeScratch(id);
  }
}

/**
 * Mermaid draws into a scratch element it adds to the page body (`d<id>`, holding the `<id>` SVG). It removes that on
 * success, but some failures leave it behind, where it shows under the whole app. Removes whatever is left.
 */
export function removeScratch(id: string): void {
  for (const leftover of [`d${id}`, `i${id}`, id]) document.getElementById(leftover)?.remove();
}

/**
 * Mermaid sizes its SVG to its container (`width="100%"` and a max-width style), which an image has none of. Gives
 * the root explicit width and height from its viewBox so it shows at its natural size, scaled down to fit by CSS.
 */
export function sizedSvg(svg: string): string {
  const parsed = new DOMParser().parseFromString(svg, "image/svg+xml");
  const root = parsed.documentElement;
  if (root.nodeName !== "svg" || parsed.getElementsByTagName("parsererror").length > 0) return svg;
  const box = (root.getAttribute("viewBox") ?? "")
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const [, , width, height] = box;
  if (box.length === 4 && width !== undefined && height !== undefined && width > 0 && height > 0) {
    root.setAttribute("width", String(Math.ceil(width)));
    root.setAttribute("height", String(Math.ceil(height)));
    root.removeAttribute("style");
  }
  if (!root.getAttribute("xmlns")) root.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  return new XMLSerializer().serializeToString(parsed);
}

/** The SVG as a `data:` URL for an `<img>`, which the app's content security policy allows. */
export function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
