import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { t } from "@larkcode/i18n";
import type { MessageImage } from "@larkcode/providers";
import { type DesignReference, MAX_DESIGN_REFERENCES } from "@larkcode/schema";
import { narrate } from "./activity.js";
import { errorMessage } from "./errors.js";
import { DESKTOP_VIEWPORT, measuredStyleText, PAGE_AUDIT_SCRIPT, type PageRenderer } from "./page-audit.js";
import { DESIGN_DIR, type HarnessStore } from "./store.js";

/** Most linked pages one message's references are taken from: each is a page load and a screenshot. */
export const MAX_LINKED_REFERENCES = 3;

/** The file extension each image type is saved with. */
const EXTENSIONS: Readonly<Record<DesignReference["mediaType"], string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

/** The http(s) links in `text`, without trailing punctuation, each once. */
export function linksIn(text: string): string[] {
  const links = (text.match(/https?:\/\/[^\s<>"'`)\]]+/g) ?? []).map((link) => link.replace(/[.,;:!?]+$/, ""));
  return [...new Set(links)].filter((link) => URL.canParse(link));
}

/** What `collectDesignReferences` needs. */
export interface CollectReferencesInput {
  store: HarnessStore;
  /** The references the task already has; empty for a new request. */
  existing: readonly DesignReference[];
  /** Pictures the user attached to this message. */
  images: readonly MessageImage[];
  /** The message's text, whose links are opened, screenshotted and measured. */
  text: string;
  renderPage: PageRenderer | undefined;
  signal?: AbortSignal;
}

/** The task's design references after a message, and what the planner gets of them. */
export interface CollectedReferences {
  references: DesignReference[];
  /** Screenshots of the linked pages: the attached pictures already go with the message. */
  screenshots: MessageImage[];
  /** What the planner is told about the references; "" when there are none. */
  note: string;
}

/**
 * Keeps the design references of a task with a user interface: saves the pictures the user attached in
 * `design/`, and opens each linked page (with the page renderer, when there is one), screenshots it and
 * measures its colours, fonts and sizes. The newest `MAX_DESIGN_REFERENCES` are kept. A page that can't be opened is
 * left out with a note.
 */
export async function collectDesignReferences(input: CollectReferencesInput): Promise<CollectedReferences> {
  const { store, existing, images, text, renderPage, signal } = input;
  const attached = await Promise.all(
    images.flatMap((image) =>
      isReferenceType(image.mediaType) ? [saveReference(store, image, { source: "attachment" })] : [],
    ),
  );
  const linked: { reference: DesignReference; screenshot: MessageImage }[] = [];
  const links = linksIn(text).slice(0, MAX_LINKED_REFERENCES);
  if (renderPage) {
    for (const url of links) {
      try {
        const [capture] = await renderPage.capture(url, {
          viewports: [DESKTOP_VIEWPORT],
          script: PAGE_AUDIT_SCRIPT,
          signal,
        });
        if (!capture) continue;
        const measured = measuredStyleText(capture.audit);
        const reference = await saveReference(store, capture.screenshot, { source: url, measured });
        linked.push({ reference, screenshot: capture.screenshot });
      } catch (err) {
        if (signal?.aborted) throw err;
        narrate(t`I couldn't open ${url} to take its design (${errorMessage(err)}), so the HLD doesn't use it.`);
      }
    }
  } else if (links.length > 0) {
    narrate(
      t`Linked pages are only screenshotted as design references in the desktop app; attach a screenshot instead.`,
    );
  }
  const added = [...attached, ...linked.map((l) => l.reference)];
  const references = keepNewest([...existing, ...added]);
  return { references, screenshots: linked.map((l) => l.screenshot), note: referencesNote(references, added) };
}

/** The images of a task's references, to show a model, at most `max` (the newest). */
export async function loadReferenceImages(
  store: HarnessStore,
  references: readonly DesignReference[],
  max: number,
): Promise<MessageImage[]> {
  return Promise.all(
    references.slice(-max).map(async (reference) => ({
      mediaType: reference.mediaType,
      data: (await readFile(store.path(reference.file))).toString("base64"),
    })),
  );
}

/** What the planner is told about the references: which are new with this message, and what was measured. */
function referencesNote(references: readonly DesignReference[], added: readonly DesignReference[]): string {
  if (references.length === 0) return "";
  const lines = references.map((reference) => {
    const what =
      reference.source === "attachment"
        ? "a picture the user attached"
        : `a screenshot of ${reference.source}${reference.measured ? `, which measured:\n${indent(reference.measured)}` : ""}`;
    return `- ${what}${added.includes(reference) ? " (attached to this message)" : ""}`;
  });
  return `Design references (the look the user wants):\n${lines.join("\n")}`;
}

function indent(text: string): string {
  return text
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n");
}

function isReferenceType(type: string): type is DesignReference["mediaType"] {
  return type in EXTENSIONS;
}

async function saveReference(
  store: HarnessStore,
  image: MessageImage,
  from: Pick<DesignReference, "source" | "measured">,
): Promise<DesignReference> {
  const mediaType = isReferenceType(image.mediaType) ? image.mediaType : "image/png";
  const bytes = Buffer.from(image.data, "base64");
  const name = `ref-${createHash("sha256").update(bytes).digest("hex").slice(0, 16)}.${EXTENSIONS[mediaType]}`;
  await mkdir(store.path(DESIGN_DIR), { recursive: true });
  await writeFile(store.path(`${DESIGN_DIR}/${name}`), bytes);
  return { file: `${DESIGN_DIR}/${name}`, mediaType, ...from };
}

/** The newest references, each file once (a picture attached twice is one reference). */
function keepNewest(references: readonly DesignReference[]): DesignReference[] {
  const byFile = new Map<string, DesignReference>();
  for (const reference of references) {
    byFile.delete(reference.file);
    byFile.set(reference.file, reference);
  }
  return [...byFile.values()].slice(-MAX_DESIGN_REFERENCES);
}
