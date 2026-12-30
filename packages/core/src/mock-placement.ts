import type { EarlierPages, MockCapture } from "./mock-compare.js";
import { PageAuditSchema, type PageCapture, type Place } from "./page-audit.js";

/** How far, in px, something may be from where its mock has it, or differ in size, before it counts. */
const PLACE_TOLERANCE = 16;

/** How far apart two shifts may be and still have one cause. */
const SAME_SHIFT = 8;

/** The share of the shared elements that has to have moved alike for the whole page to be shifted, and nothing in it. */
const WHOLE_PAGE_SHARE = 0.9;

/** Most groups of moved elements one comparison reports, so the chunker gets a list it can work through. */
const MAX_GROUPS = 8;

/** Most words quoted for one group. */
const MAX_LABELS = 4;

/** The same thing on the page and in the mock. */
interface Pair {
  actual: Place;
  wanted: Place;
}

/** Elements that are off by the same amount, which usually have one cause. */
interface Group {
  dx: number;
  dy: number;
  dw: number;
  dh: number;
  pairs: Pair[];
}

/**
 * Where a captured page has things in another place, or at another size, than its mock, as an instruction for the
 * chunker, or nothing. The styles of texts are `mockDifferences`' part. Texts are paired by their words and drawings by
 * their shape, so parts that aren't built yet are never reported and no model is needed. Neither are elements that the
 * chunk left where they were before it, nor a page that is shifted as a whole.
 */
export function placementDifferences(
  capture: PageCapture,
  shown: MockCapture | undefined,
  { before, isForLater }: Pick<EarlierPages, "before" | "isForLater"> = {},
): string[] {
  if (shown === undefined) return [];
  const wasThere = new Set(placesOf(before).map(placeId));
  const pairs = pairsOf(placesOf(capture), shown.audit.places ?? []);
  const base = wholePageShift(pairs);
  const moved = pairs.filter(({ actual }) => !wasThere.has(placeId(actual)) && !isForLater?.(actual.label));
  const groups = grouped(moved, base);
  if (groups.length === 0) return [];
  const listed = [...groups].sort((a, b) => b.pairs.length - a.pairs.length).slice(0, MAX_GROUPS);
  const more = groups.length - listed.length;
  return [
    `Parts of the page aren't where its approved mock “${shown.mock.screen}” has them at the ` +
      `${capture.viewport.name} width (${capture.viewport.width}px). Measured on both, from the page's top left:\n` +
      listed
        .sort((a, b) => topOf(a) - topOf(b))
        .map((group) => `  ${describeGroup(group)}`)
        .join("\n") +
      (more > 0 ? `\n  and ${more} smaller differences, probably for the same reasons` : "") +
      "\nFind the cause rather than move each one: a part that is too tall, too narrow or missing moves everything " +
      "after it. Things that belong together (a label and its field, a drawing and its shadow) must line up at every " +
      "width. Leave what is only off because a later chunk adds the part before it.",
  ];
}

function placesOf(capture: PageCapture | undefined): readonly Place[] {
  const audit = PageAuditSchema.safeParse(capture?.audit);
  return audit.success ? (audit.data.places ?? []) : [];
}

function placeId({ key, x, y, width, height }: Place): string {
  return [key, x, y, width, height].join("/");
}

/** Pairs what is on both, from left to right where a thing is there more than once; not when the numbers differ. */
function pairsOf(actual: readonly Place[], wanted: readonly Place[]): Pair[] {
  const onPage = byKey(actual);
  return [...byKey(wanted)].flatMap(([key, inMock]) => {
    const same = onPage.get(key) ?? [];
    if (same.length !== inMock.length) return [];
    return same.flatMap((place, i) => {
      const other = inMock[i];
      return other === undefined ? [] : [{ actual: place, wanted: other }];
    });
  });
}

function byKey(places: readonly Place[]): Map<string, Place[]> {
  const groups = new Map<string, Place[]>();
  for (const place of [...places].sort((a, b) => a.x - b.x || a.y - b.y)) {
    groups.set(place.key, [...(groups.get(place.key) ?? []), place]);
  }
  return groups;
}

/** How far the page as a whole is shifted, which says nothing about its parts: 0 unless nearly all moved alike. */
function wholePageShift(pairs: readonly Pair[]): number {
  const shifts = pairs.map(({ actual, wanted }) => centre(actual).y - centre(wanted).y).sort((a, b) => a - b);
  const middle = shifts[Math.floor(shifts.length / 2)] ?? 0;
  const alike = shifts.filter((shift) => Math.abs(shift - middle) <= SAME_SHIFT);
  return alike.length >= shifts.length * WHOLE_PAGE_SHARE ? middle : 0;
}

function grouped(pairs: readonly Pair[], base: number): Group[] {
  const groups: Group[] = [];
  for (const pair of pairs) {
    const { actual, wanted } = pair;
    const sized = actual.isSized && wanted.isSized;
    const off = {
      dx: centre(actual).x - centre(wanted).x,
      dy: centre(actual).y - centre(wanted).y - base,
      dw: sized ? actual.width - wanted.width : 0,
      dh: sized ? actual.height - wanted.height : 0,
    };
    if (Object.values(off).every((by) => Math.abs(by) <= PLACE_TOLERANCE)) continue;
    const same = groups.find((group) => SIDES.every((side) => Math.abs(group[side] - off[side]) <= SAME_SHIFT));
    if (same) same.pairs.push(pair);
    else groups.push({ ...off, pairs: [pair] });
  }
  return groups;
}

const SIDES = ["dx", "dy", "dw", "dh"] as const;

function centre({ x, y, width, height }: Place): { x: number; y: number } {
  return { x: x + width / 2, y: y + height / 2 };
}

function topOf({ pairs }: Group): number {
  return Math.min(...pairs.map(({ wanted }) => wanted.y));
}

function describeGroup({ dx, dy, dw, dh, pairs }: Group): string {
  const labels = [...new Set(pairs.map(({ actual }) => actual.label).filter((label) => label !== ""))];
  const drawn = pairs.filter(({ actual }) => actual.label === "").length;
  const what = [
    ...labels.slice(0, MAX_LABELS).map((label) => `"${label}"`),
    ...(labels.length > MAX_LABELS ? [`${labels.length - MAX_LABELS} more texts`] : []),
    ...(drawn > 0 ? [`${drawn} drawn ${drawn === 1 ? "shape" : "shapes"}`] : []),
  ].join(", ");
  const how = [
    offBy(dy, "too low", "too high"),
    offBy(dx, "too far right", "too far left"),
    offBy(dw, "too wide", "too narrow"),
    offBy(dh, "too tall", "too short"),
  ].filter((text) => text !== "");
  const topmost = [...pairs].sort((a, b) => a.wanted.y - b.wanted.y)[0];
  const example = topmost && ` (the topmost is ${boxText(topmost.actual)}, should be ${boxText(topmost.wanted)})`;
  return `${what}: ${how.join(", ")}${example ?? ""}`;
}

function offBy(by: number, over: string, under: string): string {
  if (Math.abs(by) <= PLACE_TOLERANCE) return "";
  return `${Math.round(Math.abs(by))}px ${by > 0 ? over : under}`;
}

function boxText({ x, y, width, height }: Place): string {
  return `${width}x${height} at ${x}, ${y}`;
}
