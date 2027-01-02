import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { t } from "@larkcode/i18n";
import type { MessageImage, ModelProvider } from "@larkcode/providers";
import { type Command, PICTURES_FOLDER_VARIABLE } from "@larkcode/schema";
import { narrate, narrateOpen, trackActivity } from "./activity.js";
import { checkResultText } from "./checks.js";
import { mocksOf, splitDesignCode } from "./design-code.js";
import {
  type ChunkDesignReview,
  type DesignReviewContext,
  designReviewPrompt,
  directionFor,
  MAX_REVIEW_REFERENCES,
  type ReviewedChunk,
  renderedMocks,
  thoroughDesignReviewPrompt,
  viewportsFor,
} from "./design-review.js";
import { LarkCodeError } from "./errors.js";
import { type FixReviewer, fixReviewPrompt, problemsOf, type ReviewedFix } from "./fix-review.js";
import { bothSettled, eitherSignal } from "./review-limit.js";
import { runRole } from "./roles.js";

// A program that draws its own window has no page to open. It draws each of its screens to a PNG file instead
// (`checks.pictures`), and the planner looks at those next to the HLD's mocks. Three drawing faults in the first
// project built this way (letters stretched twice, a pond with no bank) had passed every test and review of the code.

/** Most pictures a review looks at; a thorough one goes through each part by part. */
export const MAX_PICTURES = 4;

/** Most mocks shown next to them. */
const MAX_MOCKS_SHOWN = 4;

/** The largest picture sent to a model. */
const MAX_PICTURE_BYTES = 4_000_000;

/** Most of the pictures nobody looked at whose names the user hears. */
const MAX_NAMED_PICTURES = 5;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Where a PNG says how wide and high it is. */
const PNG_WIDTH_AT = 16;
const PNG_HEIGHT_AT = 20;

/** One of the program's screens, as the program drew it. */
export interface Picture {
  /** The file's name without its extension, which names the screen. */
  name: string;
  width: number;
  height: number;
  image: MessageImage;
}

/** `DesignReviewContext` for a program that draws pictures of its screens. */
export type PictureReviewContext = DesignReviewContext & { reviewer: ModelProvider; pictures: Command };

/** Whether the design of `context`'s chunk is judged from pictures the program draws. */
export function drawsPictures(context: DesignReviewContext): context is PictureReviewContext {
  return context.pictures !== undefined && context.reviewer !== undefined;
}

/**
 * Draws the pictures as they were before a chunk while it is still being written: a program with many screens takes
 * longer to draw them twice than the review may take. None when the command doesn't exist yet.
 */
export function drawEarlierPictures(context: PictureReviewContext, sha: string): Promise<readonly Picture[]> {
  return inOwnWorktree(context, (own) => drawnBefore(own, sha));
}

/** What `draw` returns with a worktree of its own, so that it can run while the other one is in use. */
async function inOwnWorktree<T>(
  context: PictureReviewContext,
  draw: (own: PictureReviewContext) => Promise<T>,
): Promise<T> {
  const worktree = context.worktree.another();
  try {
    return await draw({ ...context, worktree });
  } finally {
    await worktree.dispose();
  }
}

/** Before the first screen was drawn the command may not exist yet: then there are none, and every picture is new. */
async function drawnBefore(context: PictureReviewContext, sha: string): Promise<readonly Picture[]> {
  try {
    return await drawPictures(context, sha);
  } catch (err) {
    if (context.signal?.aborted) throw err;
    return [];
  }
}

/**
 * Has the reviewer look at the pictures a chunk changed, next to the mocks, and returns what the chunker should fix.
 * Pictures that are the same as before the chunk aren't looked at, so a chunk that changes nothing on screen costs no
 * model call. A command that fails, or a model that can't read images, leaves a note: this never stops a chunk.
 */
export async function reviewChunkPictures(
  context: PictureReviewContext,
  reviewed: ReviewedChunk,
): Promise<ChunkDesignReview> {
  const nothing = { issues: [], remaining: async () => [], spoiled: async () => [] };
  const drawn = await picturesOrNote(context, reviewed.sha);
  if (drawn.length === 0) return nothing;
  const before = await (context.earlierPictures ?? drawnBefore(context, reviewed.before.sha));
  const shown = changedPictures(before, drawn);
  if (shown.length === 0) return nothing;
  const issues = await lookAtPictures(context, reviewed, { shown, before });
  if (context.depth !== "thorough" || issues.length === 0) return { ...nothing, issues };
  const lookAgain = async (sha: string) => {
    const again = await picturesOrNote(context, sha);
    const names = new Set(shown.map(({ name }) => name));
    const pictures = again.filter((picture) => names.has(picture.name));
    return pictures.length === 0
      ? []
      : lookAtPictures(context, reviewed, { shown: pictures, before, sentBack: issues });
  };
  return { ...nothing, issues, remaining: lookAgain };
}

/** A reviewer of tries at one fix that compares the program's pictures before and after it (see `fixReviewer`). */
export function pictureFixReviewer(
  context: PictureReviewContext,
  { request, chunk, shownSha, isChange = false }: ReviewedFix,
): FixReviewer {
  const { reviewer } = context;
  const work = isChange ? "change" : "fix";
  const workShown = isChange ? t`change` : t`fix`;
  let asSeen: readonly Picture[] | undefined;
  return async (sha, _files, limit) => {
    const signal = eitherSignal(context.signal, limit);
    try {
      const stopped = { ...context, signal };
      const [before, after] = await bothSettled(
        asSeen ? Promise.resolve(asSeen) : inOwnWorktree(stopped, (own) => drawPictures(own, shownSha)),
        drawPictures(stopped, sha),
      );
      asSeen = before;
      const changed = changedPictures(before, after);
      // Unchanged pictures say little: what the user means may be a sound, a key or a screen no picture shows.
      if (changed.length === 0) {
        narrate(t`The ${workShown} alters none of the pictures the program draws of its screens, so try it yourself.`);
        return [];
      }
      const earlier = sameScreens(before, changed);
      const { value } = await trackActivity(t`Comparing the screen before and after the ${workShown}`, () =>
        runRole(
          reviewer,
          fixReviewPrompt,
          {
            isChange,
            request,
            chunk,
            images: [
              ...earlier.map(
                (picture) => `${isChange ? `Before the change` : `As the user saw it`}: ${titleOf(picture)}`,
              ),
              ...changed.map((picture) => `After the ${work}: ${titleOf(picture)}`),
            ],
            isSame: false,
            isOwnPage: false,
          },
          { signal, images: [...earlier, ...changed].map(({ image }) => image) },
        ),
      );
      return problemsOf(value);
    } catch (err) {
      if (signal?.aborted) throw err;
      narrate(
        t`I couldn't compare the screen before and after this ${workShown}, so only its tests ran: ${firstLine(err)}`,
      );
      return [];
    }
  };
}

async function lookAtPictures(
  context: PictureReviewContext,
  { chunk, laterChunks }: ReviewedChunk,
  { shown, before, sentBack }: { shown: readonly Picture[]; before: readonly Picture[]; sentBack?: readonly string[] },
): Promise<string[]> {
  const earlier = sameScreens(before, shown);
  const mocks = await mocksFor(context, chunk);
  const references = context.referenceImages.slice(-MAX_REVIEW_REFERENCES);
  const isThorough = context.depth === "thorough";
  try {
    const { value } = await trackActivity(t`Reviewing the design`, () =>
      runRole(
        context.reviewer,
        isThorough ? thoroughDesignReviewPrompt : designReviewPrompt,
        {
          direction: directionFor(context),
          chunk,
          laterChunks,
          images: [
            ...shown.map((picture) => `${titleOf(picture)}, as the program draws it, without its window`),
            ...earlier.map((picture) => `The same screen before this chunk: ${titleOf(picture)}`),
            ...mocks.map((mock) => `The approved mock “${mock.screen}”`),
            ...references.map(() => `A design reference the user gave`),
          ],
          automatic: [],
          sentBack,
        },
        {
          signal: context.signal,
          images: [...[...shown, ...earlier, ...mocks].map(({ image }) => image), ...references],
        },
      ),
    );
    narrate(t`Design review: ${value.summary}`);
    const sendsMinor = isThorough && sentBack === undefined;
    return value.problems
      .filter((p) => sendsMinor || p.severity === "major")
      .map((p) => t`Design review, ${p.where}: ${p.problem} Fix: ${p.fix}`);
  } catch (err) {
    if (context.signal?.aborted || !(err instanceof LarkCodeError)) throw err;
    narrateOpen(
      t`The design reviewer couldn't look at the pictures of the program's screens (${firstLine(err)}). Choose a planner model that reads images to have them checked.`,
    );
    return [];
  }
}

/** Pictures of the mocks `chunk` builds; none without a page renderer, as the design direction has their code anyway. */
async function mocksFor(
  context: PictureReviewContext,
  chunk: ReviewedChunk["chunk"],
): Promise<{ screen: string; image: MessageImage }[]> {
  const { renderPage, spec } = context;
  if (!renderPage) return [];
  const { neededMocks } = splitDesignCode(spec, chunk);
  const mocks = mocksOf(spec).filter((_, i) => neededMocks === undefined || neededMocks.includes(i + 1));
  const captures = await renderedMocks({ ...context, mocks: mocks.slice(0, MAX_MOCKS_SHOWN) }, renderPage);
  // One width of each: the program draws its screen at one size.
  const [first] = viewportsFor(spec);
  return captures
    .filter(({ capture }) => capture.viewport.name === first?.name)
    .map(({ mock, capture }) => ({ screen: mock.screen, image: capture.screenshot }));
}

async function picturesOrNote(context: PictureReviewContext, sha: string): Promise<Picture[]> {
  try {
    return await drawPictures(context, sha);
  } catch (err) {
    if (context.signal?.aborted) throw err;
    narrateOpen(t`I have no pictures of the program's screens, so nobody checked how they look: ${firstLine(err)}`);
    return [];
  }
}

/**
 * Runs the pictures command at `sha` and reads what it drew, in the order of the files' names.
 * @throws LarkCodeError when it fails or draws nothing that can be read.
 */
async function drawPictures({ worktree, pictures, signal }: PictureReviewContext, sha: string): Promise<Picture[]> {
  const folder = await mkdtemp(join(tmpdir(), "larkcode-pictures-"));
  try {
    const result = await worktree.runCheckCommandAt(sha, pictures, {
      env: { [PICTURES_FOLDER_VARIABLE]: folder },
      signal,
    });
    const shown = `\`${pictures.join(" ")}\``;
    if (result.exitCode !== 0) {
      const why = result.failureLines?.[0] ?? result.output.trim().split("\n").at(-1) ?? "";
      throw new LarkCodeError(`${shown} ${checkResultText(result)}${why === "" ? "" : ` (${why.trim()})`}.`);
    }
    const names = (await readdir(folder)).filter((name) => /\.png$/i.test(name)).sort();
    const read = await Promise.all(names.map(async (name) => pictureFrom(name, await readFile(join(folder, name)))));
    const drawn = read.filter((picture) => picture !== undefined);
    if (drawn.length === 0) {
      throw new LarkCodeError(t`${shown} wrote no PNG files to the folder in ${PICTURES_FOLDER_VARIABLE}.`);
    }
    return drawn;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** Undefined for a file that isn't a PNG or is too large to send. */
function pictureFrom(file: string, bytes: Buffer): Picture | undefined {
  const isPng = bytes.length >= PNG_HEIGHT_AT + 4 && bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE);
  if (!isPng || bytes.length > MAX_PICTURE_BYTES) return undefined;
  return {
    name: file.replace(/\.png$/i, ""),
    width: bytes.readUInt32BE(PNG_WIDTH_AT),
    height: bytes.readUInt32BE(PNG_HEIGHT_AT),
    image: { mediaType: "image/png", data: bytes.toString("base64") },
  };
}

/**
 * The pictures of `after` that are new or differ from `before`, up to `MAX_PICTURES`; tells the user about the rest.
 * A screen comes before its variants, whose names start with its own ("Reader" before "Reader compact").
 */
function changedPictures(before: readonly Picture[], after: readonly Picture[]): Picture[] {
  const dataBefore = new Map(before.map(({ name, image }) => [name, image.data]));
  const differing = after.filter(({ name, image }) => dataBefore.get(name) !== image.data);
  const isVariant = ({ name }: Picture) => differing.some((other) => name.startsWith(`${other.name} `));
  const changed = [...differing.filter((p) => !isVariant(p)), ...differing.filter(isVariant)];
  const left = changed.slice(MAX_PICTURES);
  if (left.length > 0) {
    const names = left.slice(0, MAX_NAMED_PICTURES).map((p) => p.name);
    const more = left.length > names.length ? t` and ${left.length - names.length} more` : "";
    narrateOpen(t`I looked at ${MAX_PICTURES} of the screens that changed, not at ${names.join(", ")}${more}.`);
  }
  return changed.slice(0, MAX_PICTURES);
}

function sameScreens(pictures: readonly Picture[], as: readonly Picture[]): Picture[] {
  const names = new Set(as.map(({ name }) => name));
  return pictures.filter(({ name }) => names.has(name));
}

function titleOf({ name, width, height }: Picture): string {
  return `the screen “${name}” (${width}x${height}px)`;
}

function firstLine(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).split("\n")[0] ?? "";
}
