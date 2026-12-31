import type { MessageImage } from "@larkcode/providers";
import { type DesignSystem, hexToRgb, MIN_LARGE_TEXT_CONTRAST, MIN_TEXT_CONTRAST } from "@larkcode/schema";
import { z } from "zod";

/** A window size a page is captured at. */
export interface Viewport {
  name: "desktop" | "tablet" | "mobile";
  width: number;
  height: number;
}

/** A laptop-sized window. */
export const DESKTOP_VIEWPORT: Viewport = { name: "desktop", width: 1280, height: 800 };
/** A tablet held upright. */
export const TABLET_VIEWPORT: Viewport = { name: "tablet", width: 820, height: 1180 };
/** A phone-sized window (an iPhone's CSS width). */
export const MOBILE_VIEWPORT: Viewport = { name: "mobile", width: 390, height: 844 };

/** Every window size a page can be checked at, widest first. */
export const VIEWPORTS: readonly Viewport[] = [DESKTOP_VIEWPORT, TABLET_VIEWPORT, MOBILE_VIEWPORT];

/** How far out of proportion a picture may be shown before it looks wrong. */
const MAX_STRETCH = 1.4;

/** The fewest shapes that make an SVG a drawing of something, rather than a divider or a background shape. */
const MIN_DRAWING_SHAPES = 5;

/** The smallest a tap target may be, in CSS px (WCAG 2.2 AA, 2.5.8 Target Size (Minimum)). */
export const MIN_TARGET_PX = 24;

/** The most elements whose place an audit records, for the same. */
const MAX_AUDIT_PLACES = 1_500;

/** The most texts whose style an audit records, for comparing a page with its mock. */
const MAX_AUDIT_TEXTS = 400;

/** A longer animation, such as a countdown, is part of the page. */
const MAX_ENTRANCE_MS = 3_000;

/**
 * Brings short animations to their end, as JavaScript for the page: a dialog that is still fading in would be measured,
 * and pictured, half see-through.
 */
export const END_SHORT_ANIMATIONS = `for (const animation of document.getAnimations?.() ?? []) {
    const { endTime } = animation.effect?.getComputedTiming() ?? {};
    if (typeof endTime === "number" && endTime <= ${MAX_ENTRANCE_MS} && animation.playState !== "idle") animation.finish();
  }`;

/**
 * Measures a rendered page: text whose contrast is too low, tap targets that are too small, images without alt
 * text, how wide the page is, and which colours, fonts, sizes, radii and spacings it uses, how each text is styled, and
 * where texts, form fields, pictures and drawn shapes are. First it brings short animations to their end. Runs inside the page (as
 * plain browser JavaScript, so any renderer can evaluate it) and returns JSON that `PageAuditSchema` parses.
 */
export const PAGE_AUDIT_SCRIPT = String.raw`(() => {
  ${END_SHORT_ANIMATIONS}
  const MAX_ELEMENTS = 4000;
  const MAX_USES = 500;
  const parse = (value) => {
    const m = /rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/.exec(value || "");
    if (!m) return null;
    let alpha = m[4] === undefined ? 1 : m[4].endsWith("%") ? Number(m[4].slice(0, -1)) / 100 : Number(m[4]);
    return { r: Math.round(+m[1]), g: Math.round(+m[2]), b: Math.round(+m[3]), a: alpha };
  };
  const hex = (c) => "#" + [c.r, c.g, c.b].map((v) => v.toString(16).padStart(2, "0")).join("");
  const blend = (top, bottom) => ({
    r: Math.round(top.r * top.a + bottom.r * (1 - top.a)),
    g: Math.round(top.g * top.a + bottom.g * (1 - top.a)),
    b: Math.round(top.b * top.a + bottom.b * (1 - top.a)),
    a: 1,
  });
  const lum = (c) => {
    const f = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const describe = (el) => {
    let name = el.tagName.toLowerCase();
    if (el.id) name += "#" + el.id;
    const cls = typeof el.className === "string" ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2) : [];
    if (cls.length) name += "." + cls.join(".");
    return name;
  };
  const ownText = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(" ").replace(/\s+/g, " ").trim();
  /** The colour behind an element: its own and its ancestors' backgrounds blended, or null over an image. */
  const backgroundOf = (el) => {
    const layers = [];
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.backgroundImage && style.backgroundImage !== "none") return null;
      const c = parse(style.backgroundColor);
      if (c && c.a > 0) { layers.push(c); if (c.a >= 1) break; }
    }
    let color = { r: 255, g: 255, b: 255, a: 1 };
    for (const layer of layers.reverse()) color = blend(layer, color);
    return color;
  };
  const visible = (el, style, rect) =>
    style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0.1 && rect.width > 0 && rect.height > 0;
  const tally = (map, key) => { map[key] = (map[key] || 0) + 1; };
  const result = {
    width: window.innerWidth,
    scrollWidth: Math.max(document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0),
    textLength: document.body ? document.body.innerText.trim().length : 0,
    mediaCount: document.querySelectorAll("img, svg, canvas, video").length,
    lowContrast: [],
    smallTargets: [],
    imagesWithoutAlt: 0,
    stretched: [],
    covered: [],
    overlapping: [],
    colors: {},
    fonts: {},
    fontSizes: {},
    radii: {},
    spacings: {},
    texts: [],
    places: [],
  };
  const round = (value) => Math.round((parseFloat(value) || 0) * 100) / 100;
  /** How many times wider or taller than drawn a picture is shown; 1 for anything else, and for simple shapes. */
  const stretchOf = (el, style, rect) => {
    let drawn;
    if (el.tagName === "IMG" && style.objectFit === "fill") drawn = [el.naturalWidth, el.naturalHeight];
    const box = el.tagName.toLowerCase() === "svg" && el.viewBox.baseVal;
    const isLoose = box && /^\s*none/.test(el.getAttribute("preserveAspectRatio") || "");
    // A divider or a wave of a few shapes is often meant to stretch.
    if (isLoose && el.querySelectorAll(SHAPES.join(",")).length >= ${MIN_DRAWING_SHAPES}) drawn = [box.width, box.height];
    if (!drawn || !(drawn[0] > 0 && drawn[1] > 0 && rect.width > 0 && rect.height > 0)) return 1;
    const times = rect.width / drawn[0] / (rect.height / drawn[1]);
    return Math.max(times, 1 / times);
  };
  /** The nearest box a text sits in (a button, chip or card): the first of it and its parents with an edge or a fill. */
  const boxOf = (el) => {
    for (let node = el, depth = 0; node && node !== document.body && depth < 5; node = node.parentElement, depth++) {
      const style = getComputedStyle(node);
      const fill = parse(style.backgroundColor);
      const border = round(style.borderTopWidth);
      const hasShadow = style.boxShadow !== "none";
      if (!(fill && fill.a > 0) && style.backgroundImage === "none" && border === 0 && !hasShadow) continue;
      const rect = node.getBoundingClientRect();
      const edge = parse(style.borderTopColor);
      return {
        radius: round(style.borderTopLeftRadius),
        isRound: round(style.borderTopLeftRadius) >= Math.min(rect.width, rect.height) / 2,
        borderWidth: border,
        borderColor: edge ? hex(edge.a < 1 ? blend(edge, backgroundOf(node) || edge) : edge) : null,
        hasShadow,
        padding: node === el ? ["Top", "Right", "Bottom", "Left"].map((side) => round(style["padding" + side])) : null,
      };
    }
    return null;
  };
  const SHAPES = ["path", "rect", "circle", "ellipse", "polygon", "polyline", "line"];
  const GEOMETRY = ["d", "points", "width", "height", "r", "rx", "ry"];
  /** Records where an element is. The same key in a page and its mock means the same thing drawn or written. */
  const place = (key, label, rect, isSized) => {
    if (result.places.length >= ${MAX_AUDIT_PLACES}) return;
    result.places.push({
      key: key.slice(0, 200),
      label: label.slice(0, 60),
      x: Math.round(rect.left + window.scrollX),
      y: Math.round(rect.top + window.scrollY),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      isSized,
    });
  };
  const placeElement = (el, style, rect, text) => {
    const tag = el.tagName.toLowerCase();
    if (SHAPES.includes(tag)) {
      const geometry = GEOMETRY.map((name) => (el.getAttribute(name) || "").replace(/[\s,]+/g, " ").replace(/ ?([a-z]) ?/gi, "$1").trim());
      // A gradient's id may differ between the two.
      const fill = style.fill.startsWith("url(") ? "url" : style.fill;
      return place([tag, fill, ...geometry].join("|"), "", rect, true);
    }
    if (el.matches("input:not([type=hidden]), textarea, select")) {
      const name = el.getAttribute("placeholder") || el.getAttribute("aria-label") || "";
      if (name) place("field|" + name.toLowerCase(), name, rect, true);
      return;
    }
    if (tag === "img" && el.alt) return place("img|" + el.alt.toLowerCase(), el.alt, rect, true);
    if (!text) return;
    // Where the words are, not the block they are in, which may be as wide as the page.
    const range = document.createRange();
    range.selectNodeContents(el);
    place("text|" + text.toLowerCase(), text, range.getBoundingClientRect(), false);
  };
  /** A faint shape, such as a beam of light, is still drawn. A straight line has no width or no height. */
  const drawn = (style, rect) =>
    style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0 && rect.width + rect.height > 0;
  /** What a <use> draws can't be measured, so this puts a copy of it in the same place. */
  const copyOfUse = (use) => {
    const id = (use.getAttribute("href") || use.getAttribute("xlink:href") || "").replace(/^#/, "");
    const source = id && document.getElementById(id);
    if (!source || source.contains(use)) return null;
    const make = (name) => document.createElementNS("http://www.w3.org/2000/svg", name);
    const copy = make("g");
    for (const { name, value } of [...use.attributes]) {
      if (!["id", "href", "xlink:href", "x", "y", "width", "height"].includes(name)) copy.setAttribute(name, value);
    }
    const at = ["x", "y"].map((name) => use.getAttribute(name) || "0");
    const isSymbol = source.tagName.toLowerCase() === "symbol";
    const inner = make(isSymbol ? "svg" : "g");
    if (isSymbol) {
      for (const name of ["viewBox", "preserveAspectRatio"]) {
        if (source.hasAttribute(name)) inner.setAttribute(name, source.getAttribute(name));
      }
      inner.setAttribute("x", at[0]);
      inner.setAttribute("y", at[1]);
      inner.setAttribute("width", use.getAttribute("width") || "100%");
      inner.setAttribute("height", use.getAttribute("height") || "100%");
      for (const child of source.children) inner.append(child.cloneNode(true));
    } else {
      inner.setAttribute("transform", "translate(" + at.map((value) => parseFloat(value) || 0).join(" ") + ")");
      inner.append(source.cloneNode(true));
    }
    copy.append(inner);
    use.after(copy);
    return copy;
  };
  /** Records the shapes every <use> draws, also those in what another <use> draws. The page is left as it was. */
  const placeUses = () => {
    const copies = [];
    try {
      const uses = [...document.querySelectorAll("body use")].filter((use) => !use.closest("defs, symbol"));
      for (let i = 0; i < uses.length && i < MAX_USES; i++) {
        const copy = copyOfUse(uses[i]);
        if (!copy) continue;
        copies.push(copy);
        uses.push(...copy.querySelectorAll("use"));
      }
      for (const el of new Set(copies.flatMap((copy) => [...copy.querySelectorAll(SHAPES.join(","))]))) {
        const style = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        if (drawn(style, rect)) placeElement(el, style, rect, "");
      }
    } finally {
      for (const copy of copies) copy.remove();
    }
  };
  /** Whether a layer hides what is behind it. A gradient does when none of its colours let anything through. */
  const isOpaque = (style) => {
    if (Number(style.opacity) < 0.9 || style.mixBlendMode !== "normal") return false;
    const color = parse(style.backgroundColor);
    const image = style.backgroundImage;
    return (color && color.a >= 0.9) || (image.includes("gradient(") && !/rgba\(|url\(/.test(image));
  };
  /** What a layer over a text is called when it hides it; null when the text shows through, or it opens over the page. */
  const coverName = (layer, el) => {
    if (layer.closest("dialog, [role=dialog], [role=alertdialog], [popover]")) return null;
    for (let node = layer; node; node = node.parentElement) {
      if (getComputedStyle(node).position === "fixed") return null;
    }
    // An element can only be in front of what is inside it with something drawn before or after its content.
    if (layer.contains(el)) {
      for (const side of ["::before", "::after"]) {
        const style = getComputedStyle(layer, side);
        if (style.content !== "none" && style.position !== "static" && isOpaque(style)) return describe(layer) + side;
      }
      return null;
    }
    const style = getComputedStyle(layer);
    const fill = SHAPES.includes(layer.tagName.toLowerCase()) && Number(style.fillOpacity) >= 0.9 && parse(style.fill);
    const isPicture = ["IMG", "VIDEO", "CANVAS"].includes(layer.tagName) && Number(style.opacity) >= 0.9;
    return isPicture || isOpaque(style) || (fill && fill.a >= 0.9 && Number(style.opacity) >= 0.9) ? describe(layer) : null;
  };
  /** Which entries of the result are about each element's text. */
  const recorded = new Map();
  /** Whether a drawing or picture is right behind a text, so that the CSS backgrounds say nothing about what it is on. */
  const isOnDrawing = (behind) => {
    for (const layer of behind) {
      if (SHAPES.includes(layer.tagName.toLowerCase()) || ["IMG", "VIDEO", "CANVAS"].includes(layer.tagName)) return true;
      const fill = parse(getComputedStyle(layer).backgroundColor);
      if (fill && fill.a >= 0.9) return false;
    }
    return false;
  };
  /**
   * Records the texts that are on the page but behind something else, most of them, and forgets the background and
   * contrast of those on a drawing.
   */
  const lookBehindTexts = (elements) => {
    const scroll = [window.scrollX, window.scrollY];
    // Layers that let clicks through are otherwise left out of what is at a point.
    const sheet = document.createElement("style");
    sheet.textContent = "*, *::before, *::after { pointer-events: auto !important; }";
    document.head.append(sheet);
    try {
      for (const el of elements) {
        if (result.covered.length >= 20) return;
        const text = ownText(el);
        if (!text || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
        const range = document.createRange();
        range.selectNodeContents(el);
        let rect = range.getBoundingClientRect();
        if (rect.width < 4 || rect.height < 4) continue;
        if (rect.top < 0 || rect.bottom > window.innerHeight) {
          window.scrollTo({ left: scroll[0], top: rect.top + window.scrollY - window.innerHeight / 2, behavior: "instant" });
          rect = range.getBoundingClientRect();
        }
        const behind = document.elementsFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        const own = behind.indexOf(el);
        if (own !== -1 && isOnDrawing(behind.slice(own))) {
          const entry = recorded.get(el);
          if (entry && entry.style) entry.style.background = null;
          if (entry && entry.contrast) result.lowContrast = result.lowContrast.filter((item) => item !== entry.contrast);
        }
        const covers = [0.2, 0.5, 0.8].map((part) => {
          const stack = document.elementsFromPoint(rect.left + rect.width * part, rect.top + rect.height / 2);
          const at = stack.findIndex((node) => node === el || el.contains(node));
          return at === -1 ? null : stack.slice(0, at).map((layer) => coverName(layer, el)).find(Boolean);
        }).filter(Boolean);
        if (covers.length >= 2) result.covered.push({ element: describe(el), text: text.slice(0, 40), by: covers[0] });
      }
    } finally {
      sheet.remove();
      window.scrollTo({ left: scroll[0], top: scroll[1], behavior: "instant" });
    }
  };
  /** Records texts drawn right on top of each other, so that neither can be read. */
  const findOverlaps = (elements) => {
    const hidden = new Set(result.covered.map((item) => item.text));
    const lines = [];
    for (const el of elements) {
      const text = ownText(el);
      if (!text || hidden.has(text.slice(0, 40)) || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      // What opens over the page is meant to be on top of it.
      if (el.closest("dialog, [role=dialog], [role=alertdialog], [popover]")) continue;
      for (let node = el; node; node = node.parentElement) {
        if (["fixed", "sticky"].includes(getComputedStyle(node).position)) { node = null; break; }
        if (node === document.body) { lines.push(...linesOf(el, text)); break; }
      }
      if (lines.length > 600) break;
    }
    for (let i = 0; i < lines.length && result.overlapping.length < 20; i++) {
      for (let j = i + 1; j < lines.length; j++) {
        const [a, b] = [lines[i], lines[j]];
        if (a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el)) continue;
        const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (width < 6 || height < 0.35 * Math.min(a.bottom - a.top, b.bottom - b.top)) continue;
        if (result.overlapping.some((item) => item.text === a.text && item.over === b.text)) continue;
        result.overlapping.push({ element: describe(a.el), text: a.text, over: b.text });
      }
    }
  };
  /** Where the letters of each line of an element's own text are: its box without the room above and below them. */
  const linesOf = (el, text) => {
    const size = parseFloat(getComputedStyle(el).fontSize) || 16;
    const clip = { left: -Infinity, right: Infinity, top: -Infinity, bottom: Infinity };
    for (let node = el; node && node !== document.body; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.overflowX === "visible" && style.overflowY === "visible" && style.clipPath === "none" && style.clip === "auto") continue;
      const box = node.getBoundingClientRect();
      for (const side of ["left", "top"]) clip[side] = Math.max(clip[side], box[side]);
      for (const side of ["right", "bottom"]) clip[side] = Math.min(clip[side], box[side]);
    }
    const found = [];
    for (const node of el.childNodes) {
      if (node.nodeType !== 3 || !node.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        if (rect.width < 4 || rect.height < 4) continue;
        const middle = rect.top + rect.height / 2;
        const half = Math.min(rect.height, size * 0.8) / 2;
        const line = {
          left: Math.max(rect.left, clip.left),
          right: Math.min(rect.right, clip.right),
          top: Math.max(middle - half, clip.top),
          bottom: Math.min(middle + half, clip.bottom),
        };
        if (line.right - line.left > 4 && line.bottom - line.top > 4) found.push({ el, text: text.slice(0, 40), ...line });
      }
    }
    return found;
  };
  const elements = [...document.querySelectorAll("body *")].slice(0, MAX_ELEMENTS);
  for (const el of elements) {
    if (["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "META", "LINK", "BR"].includes(el.tagName)) continue;
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    if (SHAPES.includes(el.tagName.toLowerCase())) {
      if (drawn(style, rect)) placeElement(el, style, rect, "");
      continue;
    }
    if (!visible(el, style, rect)) continue;
    const times = stretchOf(el, style, rect);
    if (times > ${MAX_STRETCH}) result.stretched.push({ element: describe(el), times: round(times) });
    const bg = parse(style.backgroundColor);
    if (bg && bg.a >= 1) tally(result.colors, hex(bg));
    for (const side of ["Top", "Right", "Bottom", "Left"]) {
      for (const kind of ["margin", "padding"]) {
        const px = Math.round(parseFloat(style[kind + side]) || 0);
        if (px > 0) tally(result.spacings, String(px));
      }
    }
    const gap = Math.round(parseFloat(style.rowGap) || 0);
    if (gap > 0 && /flex|grid/.test(style.display)) tally(result.spacings, String(gap));
    const radius = Math.round(parseFloat(style.borderTopLeftRadius) || 0);
    if (radius > 0) tally(result.radii, String(radius));
    if (el.tagName === "IMG" && !el.hasAttribute("alt")) result.imagesWithoutAlt += 1;
    const interactive = el.matches("a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=link], [role=checkbox], [role=tab]");
    if (interactive && (rect.width < ${MIN_TARGET_PX} || rect.height < ${MIN_TARGET_PX}) && style.display !== "inline") {
      result.smallTargets.push({ element: describe(el), text: (el.innerText || el.getAttribute("aria-label") || "").trim().slice(0, 40), width: Math.round(rect.width), height: Math.round(rect.height) });
    }
    const text = ownText(el);
    placeElement(el, style, rect, text);
    if (!text) continue;
    const fg = parse(style.color);
    if (!fg) continue;
    const size = parseFloat(style.fontSize) || 16;
    tally(result.fontSizes, String(Math.round(size)));
    tally(result.fonts, style.fontFamily.split(",")[0].replace(/["']/g, "").trim());
    const back = backgroundOf(el);
    const entry = {};
    recorded.set(el, entry);
    if (result.texts.length < ${MAX_AUDIT_TEXTS}) {
      result.texts.push({
        text: text.slice(0, 120),
        element: describe(el),
        family: style.fontFamily.split(",")[0].replace(/["']/g, "").trim(),
        size: round(style.fontSize),
        weight: Number(style.fontWeight) || 400,
        lineHeight: style.lineHeight === "normal" ? null : round(style.lineHeight),
        letterSpacing: round(style.letterSpacing),
        transform: style.textTransform,
        color: fg.a < 1 ? (back ? hex(blend(fg, back)) : null) : hex(fg),
        background: back ? hex(back) : null,
        box: boxOf(el),
      });
      entry.style = result.texts[result.texts.length - 1];
    }
    if (!back) continue;
    const color = fg.a < 1 ? blend(fg, back) : fg;
    tally(result.colors, hex(color));
    const bold = Number(style.fontWeight) >= 700;
    const large = size >= 24 || (bold && size >= 18.5);
    const needed = large ? ${MIN_LARGE_TEXT_CONTRAST} : ${MIN_TEXT_CONTRAST};
    const r = ratio(color, back);
    // What a drawing's text sits on is another shape, not this background.
    if (r < needed && !el.ownerSVGElement) {
      entry.contrast = { element: describe(el), text: text.slice(0, 40), color: hex(color), background: hex(back), ratio: Math.round(r * 100) / 100, needed };
      result.lowContrast.push(entry.contrast);
    }
  }
  placeUses();
  lookBehindTexts(elements);
  findOverlaps(elements);
  result.lowContrast = result.lowContrast.slice(0, 20);
  result.smallTargets = result.smallTargets.slice(0, 20);
  return JSON.stringify(result);
})()`;

const CountsSchema = z.record(z.string(), z.number());

/** How one text on a page is styled, in CSS px and `#rrggbb`; null for what can't be measured. */
export const TextStyleSchema = z.object({
  text: z.string(),
  /** The element, such as `button.primary`. */
  element: z.string(),
  family: z.string(),
  size: z.number(),
  weight: z.number(),
  lineHeight: z.number().nullable(),
  letterSpacing: z.number(),
  transform: z.string(),
  color: z.string().nullable(),
  background: z.string().nullable(),
  /** The nearest box with an edge or a fill that the text sits in; `padding` only when it is the element itself. */
  box: z
    .object({
      radius: z.number(),
      /** Whether the corners meet, as in a pill or a circle, where a larger radius looks the same. */
      isRound: z.boolean(),
      borderWidth: z.number(),
      borderColor: z.string().nullable(),
      hasShadow: z.boolean(),
      padding: z.array(z.number()).nullable(),
    })
    .nullable(),
});
export type TextStyle = z.infer<typeof TextStyleSchema>;

/** Where one text, form field, picture or drawn shape is on a page, in CSS px from the page's top left. */
export const PlaceSchema = z.object({
  /** What it is: the same in a page and a mock for the same words or the same drawing. */
  key: z.string(),
  /** Its words, or "" for a drawn shape. */
  label: z.string(),
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
  /** Whether its size says something of its own: a text's follows from its font. */
  isSized: z.boolean(),
});
export type Place = z.infer<typeof PlaceSchema>;

/** What `PAGE_AUDIT_SCRIPT` returns. */
export const PageAuditSchema = z.object({
  width: z.number(),
  scrollWidth: z.number(),
  textLength: z.number(),
  mediaCount: z.number(),
  lowContrast: z.array(
    z.object({
      element: z.string(),
      text: z.string(),
      color: z.string(),
      background: z.string(),
      ratio: z.number(),
      needed: z.number(),
    }),
  ),
  smallTargets: z.array(z.object({ element: z.string(), text: z.string(), width: z.number(), height: z.number() })),
  imagesWithoutAlt: z.number(),
  /** Pictures shown out of proportion. Unset in an audit without them. */
  stretched: z.array(z.object({ element: z.string(), times: z.number() })).optional(),
  /** Texts behind something else, and what hides them. Unset in an audit without them. */
  covered: z.array(z.object({ element: z.string(), text: z.string(), by: z.string() })).optional(),
  /** Texts drawn on top of each other. Unset in an audit without them. */
  overlapping: z.array(z.object({ element: z.string(), text: z.string(), over: z.string() })).optional(),
  colors: CountsSchema,
  fonts: CountsSchema,
  fontSizes: CountsSchema,
  radii: CountsSchema,
  spacings: CountsSchema,
  texts: z.array(TextStyleSchema),
  /** Where things are on the page, in document order. Unset in an audit without them. */
  places: z.array(PlaceSchema).optional(),
});
export type PageAudit = z.infer<typeof PageAuditSchema>;

/** A page as a renderer captured it at one viewport. */
export interface PageCapture {
  viewport: Viewport;
  /** The state of the chunk's screens it shows, when it is one of a `StatePreview`'s pages. */
  state?: string;
  screenshot: MessageImage;
  /** The JSON `PAGE_AUDIT_SCRIPT` returned, not yet parsed. */
  audit: unknown;
  /** Errors the page logged or threw while it loaded. */
  consoleErrors: readonly string[];
}

/**
 * Opens web pages in a browser, screenshots them and runs `PAGE_AUDIT_SCRIPT` in them. Core stays headless: the
 * desktop app passes one in (an offscreen Electron window); without one, the design review uses the source checks
 * only.
 */
export interface PageRenderer {
  /**
   * Loads `url` at each viewport, waits for it to settle, runs `script` and screenshots the window. A page opened from a
   * file may load files from `folder` only, by default the one it is in.
   * @throws Error when the page can't be loaded.
   */
  capture(
    url: string,
    options: { viewports: readonly Viewport[]; script: string; folder?: string; signal?: AbortSignal },
  ): Promise<PageCapture[]>;
}

/** Most problems of one kind an audit reports, so a broken page doesn't flood the chunker. */
const MAX_LISTED = 5;

/**
 * What the automatic checks found wrong with a captured page, as instructions the chunker can act on: a blank page,
 * errors in the console, text hidden behind something else or on top of other text, text below WCAG AA contrast, a page wider than a phone, tap targets under 24 px, images
 * without alt text, and (with a design system) fonts, sizes and colours that aren't in it.
 */
export function auditIssues(capture: PageCapture, system: DesignSystem | null): string[] {
  const parsed = PageAuditSchema.safeParse(capture.audit);
  const at = `at the ${capture.viewport.name} width (${capture.viewport.width}px)`;
  const issues: string[] = [];
  if (capture.consoleErrors.length > 0) {
    issues.push(
      `The page logged errors while loading ${at}:\n${capture.consoleErrors
        .slice(0, MAX_LISTED)
        .map((e) => `  ${e.slice(0, 300)}`)
        .join("\n")}`,
    );
  }
  if (!parsed.success) return issues;
  const audit = parsed.data;
  if (audit.textLength === 0 && audit.mediaCount === 0) {
    issues.push(`The page renders blank ${at}: nothing visible is on it. Check that the UI is mounted.`);
    return issues;
  }
  if (audit.lowContrast.length > 0) {
    const listed = uniqueBy(audit.lowContrast, (item) => `${item.color}/${item.background}`).slice(0, MAX_LISTED);
    issues.push(
      `Text is too faint to read ${at} (WCAG AA needs 4.5:1, or 3:1 for large text):\n${listed
        .map(
          (item) =>
            `  ${item.element} "${item.text}": ${item.color} on ${item.background} is ${item.ratio}:1, needs ${item.needed}:1`,
        )
        .join("\n")}`,
    );
  }
  if (capture.viewport.name !== "desktop" && audit.scrollWidth > audit.width + 1) {
    issues.push(
      `The page is ${audit.scrollWidth}px wide on a ${audit.width}px ${capture.viewport.name === "tablet" ? "tablet" : "phone"} screen, so it scrolls sideways. ` +
        "Let the layout wrap or stack at narrow widths.",
    );
  }
  if (capture.viewport.name !== "desktop" && audit.smallTargets.length > 0) {
    issues.push(
      `Some controls are smaller than ${MIN_TARGET_PX}x${MIN_TARGET_PX}px, too small to tap ${at}:\n${audit.smallTargets
        .slice(0, MAX_LISTED)
        .map((t) => `  ${t.element}${t.text ? ` "${t.text}"` : ""}: ${t.width}x${t.height}px`)
        .join("\n")}`,
    );
  }
  const { stretched = [] } = audit;
  if (stretched.length > 0) {
    issues.push(
      `Pictures are stretched out of proportion ${at}, so what they show is distorted or no longer meets the parts ` +
        `around it:\n${stretched
          .slice(0, MAX_LISTED)
          .map((item) => `  ${item.element}: ${item.times} times`)
          .join("\n")}\nKeep their proportions, and give this width its own size, crop or position for them.`,
    );
  }
  const { covered = [] } = audit;
  if (covered.length > 0) {
    issues.push(
      `Text is on the page but hidden behind something else ${at}:\n${covered
        .slice(0, MAX_LISTED)
        .map((item) => `  ${item.element} "${item.text}" is behind ${item.by}`)
        .join("\n")}\nPut it where it belongs, or bring it to the front; if it shouldn't show here, don't render it.`,
    );
  }
  const { overlapping = [] } = audit;
  if (overlapping.length > 0) {
    issues.push(
      `Texts are on top of each other ${at}, so they can't be read:\n${overlapping
        .slice(0, MAX_LISTED)
        .map((item) => `  ${item.element} "${item.text}" and "${item.over}"`)
        .join("\n")}\nGive each its own place.`,
    );
  }
  if (audit.imagesWithoutAlt > 0) {
    issues.push(
      `${audit.imagesWithoutAlt} image${audit.imagesWithoutAlt === 1 ? " has" : "s have"} no alt text. ` +
        'Describe each image in alt, or use alt="" for a decorative one.',
    );
  }
  return [...issues, ...designSystemIssues(audit, system, at)];
}

/** Fonts, font sizes and colours the page uses that the design system doesn't have. */
function designSystemIssues(audit: PageAudit, system: DesignSystem | null, at: string): string[] {
  if (!system) return [];
  const issues: string[] = [];
  const families = [system.fonts.heading, system.fonts.body, system.fonts.mono ?? ""]
    .map((fonts) => (fonts.split(",")[0] ?? "").replace(/["']/g, "").trim())
    .filter((family) => family !== "");
  const known = new Set(families.map((family) => family.toLowerCase()));
  const strayFonts = topKeys(audit.fonts).filter((font) => !known.has(font.toLowerCase()));
  if (strayFonts.length > 0) {
    issues.push(
      `Text ${at} is set in ${strayFonts.slice(0, 3).join(", ")}, which the design system doesn't use ` +
        `(${[...new Set(families)].join(", ")}). Load and apply the design system's fonts.`,
    );
  }
  const straySizes = topKeys(audit.fontSizes).filter(
    (size) => !system.typeScale.some((step) => Math.abs(step - Number(size)) <= 1),
  );
  if (straySizes.length > 2) {
    issues.push(
      `Text ${at} uses font sizes outside the type scale (${system.typeScale.join(", ")} px): ` +
        `${straySizes.slice(0, MAX_LISTED).join(", ")} px. Use the scale's sizes.`,
    );
  }
  const palette = system.colors.map((c) => hexToRgb(c.hex));
  const strayColors = topKeys(audit.colors).filter((color) => !isNearAny(color, palette));
  if (strayColors.length > 0) {
    issues.push(
      `The page ${at} shows colours that aren't in the design system's palette: ` +
        `${strayColors.slice(0, MAX_LISTED).join(", ")}. Use the palette's tokens.`,
    );
  }
  return issues;
}

/**
 * What a page's style measured as, for a planner taking a design from it: its most used colours, fonts, font sizes,
 * corner radii and spacings.
 */
export function measuredStyleText(audit: unknown): string | undefined {
  const parsed = PageAuditSchema.safeParse(audit);
  if (!parsed.success) return undefined;
  const { colors, fonts, fontSizes, radii, spacings } = parsed.data;
  const numbers = (counts: Record<string, number>) =>
    topKeys(counts, 8)
      .map(Number)
      .sort((a, b) => a - b)
      .join(", ");
  return [
    `Colours, most used first: ${topKeys(colors, 8).join(", ") || "none"}`,
    `Fonts: ${topKeys(fonts, 3).join(", ") || "none"}`,
    `Font sizes: ${numbers(fontSizes) || "none"} px`,
    `Corner radii: ${numbers(radii) || "none"} px`,
    `Spacings: ${numbers(spacings) || "none"} px`,
  ].join("\n");
}

/** The keys of `counts`, most counted first, at most `max`. */
function topKeys(counts: Record<string, number>, max = 12): string[] {
  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, max)
    .map(([key]) => key);
}

/** How far apart two colours may be, per channel, and still count as the same token (rounding, blending). */
const COLOR_TOLERANCE = 6;

/** Whether `hex` is a palette colour, or black or white, within `COLOR_TOLERANCE`. */
export function isNearAny(hex: string, palette: readonly (readonly [number, number, number])[]): boolean {
  if (!/^#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?$/.test(hex)) return true;
  const rgb = hexToRgb(hex);
  const allowed = [...palette, [0, 0, 0] as const, [255, 255, 255] as const];
  return allowed.some((other) => rgb.every((channel, i) => Math.abs(channel - (other[i] ?? 0)) <= COLOR_TOLERANCE));
}

function uniqueBy<T>(items: readonly T[], key: (item: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const k = key(item);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
