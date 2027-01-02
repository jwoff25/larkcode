import { t } from "@larkcode/i18n";
import {
  type ChatAttachment,
  type ChatAttachmentUpload,
  formatBytes,
  MAX_CHAT_ATTACHMENTS,
  MAX_TEXT_ATTACHMENTS_TOTAL_BYTES,
  maxAttachmentBytes,
  oversizedAttachmentMessage,
  sniffAttachment,
  unsupportedAttachmentMessage,
} from "@larkcode/schema";
import { useEffect, useState } from "react";
import { Close, FileIcon } from "../icons.js";
import { useSessionContext } from "../session-context.js";
import type { SessionControls } from "../use-session.js";

/** A file in the chat box, read and checked, waiting to go with the next message. */
export interface PendingAttachment {
  /** Unique in the chat box, for React and for removing it. */
  key: string;
  name: string;
  kind: "image" | "text";
  bytes: number;
  /** What `session.chat` is sent: the bytes of a new file, or the attachment an earlier message saved. */
  source: ChatAttachmentUpload | ChatAttachment;
  /** The image as a `data:` URL, for its thumbnail. Unset for text files, and for images an earlier message saved. */
  previewUrl?: string;
}

let nextKey = 0;
function newKey(): string {
  nextKey += 1;
  return `a${nextKey}`;
}

/** Base64 of `bytes`, in slices so a large image doesn't overflow the call stack. */
export function toBase64(bytes: Uint8Array): string {
  const SLICE = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += SLICE) {
    binary += String.fromCharCode(...bytes.subarray(i, i + SLICE));
  }
  return btoa(binary);
}

/** The name a pasted file without one gets, from its kind. */
function fallbackName(kind: "image" | "text", mediaType: string | undefined): string {
  if (kind === "text") return "pasted-text.txt";
  return `pasted-image.${mediaType?.split("/")[1]?.replace("jpeg", "jpg") ?? "png"}`;
}

/**
 * Reads a file the user attached, dropped or pasted, and checks it the way core will: an image (PNG, JPEG, GIF or
 * WebP) or a UTF-8 text file, within the size limit for its kind.
 */
export async function readAttachmentFile(
  file: File,
): Promise<{ ok: true; attachment: PendingAttachment } | { ok: false; error: string }> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const sniffed = sniffAttachment(bytes);
  if (sniffed.kind === "unsupported") return { ok: false, error: unsupportedAttachmentMessage(file.name || "file") };
  const name = file.name || fallbackName(sniffed.kind, sniffed.kind === "image" ? sniffed.mediaType : undefined);
  if (bytes.length > maxAttachmentBytes(sniffed.kind)) {
    return { ok: false, error: oversizedAttachmentMessage(name, sniffed.kind, bytes.length) };
  }
  const data = toBase64(bytes);
  return {
    ok: true,
    attachment: {
      key: newKey(),
      name,
      kind: sniffed.kind,
      bytes: bytes.length,
      source: { name, data },
      ...(sniffed.kind === "image" ? { previewUrl: `data:${sniffed.mediaType};base64,${data}` } : {}),
    },
  };
}

/** An attachment an earlier message saved, back in the chat box (a queued message taken back, or a resume). */
export function pendingFromSaved(saved: ChatAttachment): PendingAttachment {
  return { key: newKey(), name: saved.name, kind: saved.kind, bytes: saved.bytes, source: saved };
}

/**
 * `current` with `incoming` added, as far as the limits allow: at most `MAX_CHAT_ATTACHMENTS` files, and text files
 * adding up to at most `MAX_TEXT_ATTACHMENTS_TOTAL_BYTES`. Files that don't fit are left out, with the reason.
 */
export function addAttachments(
  current: readonly PendingAttachment[],
  incoming: readonly PendingAttachment[],
): { attachments: PendingAttachment[]; error: string | undefined } {
  const attachments = [...current];
  let textBytes = 0;
  for (const a of current) if (a.kind === "text") textBytes += a.bytes;
  let error: string | undefined;
  for (const attachment of incoming) {
    if (attachments.length >= MAX_CHAT_ATTACHMENTS) {
      error = t`A message can carry at most ${MAX_CHAT_ATTACHMENTS} files.`;
      break;
    }
    if (attachment.kind === "text" && textBytes + attachment.bytes > MAX_TEXT_ATTACHMENTS_TOTAL_BYTES) {
      error = t`Can't attach \`${attachment.name}\`: a message's text files can add up to at most ${formatBytes(MAX_TEXT_ATTACHMENTS_TOTAL_BYTES)}.`;
      continue;
    }
    if (attachment.kind === "text") textBytes += attachment.bytes;
    attachments.push(attachment);
  }
  return { attachments, error };
}

/** Reads `files` and checks each; resolves with those that can be attached and the first problem, if any. */
export async function readAttachmentFiles(
  files: readonly File[],
): Promise<{ readable: PendingAttachment[]; error: string | undefined }> {
  const read = await Promise.all(files.map(readAttachmentFile));
  const readable = read.flatMap((result) => (result.ok ? [result.attachment] : []));
  const error = read.flatMap((result) => (result.ok ? [] : [result.error]))[0];
  return { readable, error };
}

/** One attached file as a chip: a thumbnail for an image, an icon for a text file, its name and size. */
export function AttachmentChip({
  name,
  kind,
  bytes,
  previewUrl,
  onRemove,
}: {
  name: string;
  kind: "image" | "text";
  bytes: number;
  previewUrl: string | undefined;
  onRemove?: () => void;
}) {
  return (
    <li className={`attachment-chip is-${kind}`} title={`${name} (${formatBytes(bytes)})`}>
      {previewUrl ? (
        <img className="attachment-thumb" src={previewUrl} alt={name} />
      ) : (
        <span className="attachment-icon">
          <FileIcon size={14} />
        </span>
      )}
      <span className="attachment-name">{name}</span>
      <span className="attachment-size">{formatBytes(bytes)}</span>
      {onRemove ? (
        <button
          type="button"
          className="ghost attachment-remove"
          aria-label={t`Remove ${name}`}
          title={t`Remove`}
          onClick={onRemove}
        >
          <Close size={11} />
        </button>
      ) : null}
    </li>
  );
}

/** The files waiting in the chat box (or a queued message), each removable when `onRemove` is set. */
export function PendingAttachments({
  attachments,
  onRemove,
}: {
  attachments: readonly PendingAttachment[];
  onRemove?: (key: string) => void;
}) {
  if (attachments.length === 0) return null;
  return (
    <ul className="attachment-list" aria-label={t`Attached files`}>
      {attachments.map((a) =>
        a.previewUrl === undefined && "id" in a.source ? (
          <SavedAttachmentChip
            key={a.key}
            attachment={a.source}
            onRemove={onRemove ? () => onRemove(a.key) : undefined}
          />
        ) : (
          <AttachmentChip
            key={a.key}
            name={a.name}
            kind={a.kind}
            bytes={a.bytes}
            previewUrl={a.previewUrl}
            onRemove={onRemove ? () => onRemove(a.key) : undefined}
          />
        ),
      )}
    </ul>
  );
}

/**
 * Thumbnails fetched or being fetched, by attachment id (the file's hash, so an id always means the same image). A
 * failed fetch is forgotten, so the chip tries again next time it is shown.
 */
const thumbnails = new Map<string, Promise<string>>();

function loadThumbnail(read: SessionControls["read"], attachment: ChatAttachment): Promise<string> {
  const cached = thumbnails.get(attachment.id);
  if (cached) return cached;
  const loading = read("session.readAttachment", { attachment }).then(
    ({ mediaType, data }) => `data:${mediaType};base64,${data}`,
  );
  thumbnails.set(attachment.id, loading);
  loading.catch(() => thumbnails.delete(attachment.id));
  return loading;
}

/** A saved attachment as a chip, fetching an image's thumbnail from the project. */
function SavedAttachmentChip({ attachment, onRemove }: { attachment: ChatAttachment; onRemove?: () => void }) {
  const { controls } = useSessionContext();
  const [previewUrl, setPreviewUrl] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (attachment.kind !== "image") return;
    let isCurrent = true;
    loadThumbnail(controls.read, attachment).then(
      (url) => {
        if (isCurrent) setPreviewUrl(url);
      },
      // A missing file just shows as a chip without a thumbnail; sending it again says what is wrong.
      () => undefined,
    );
    return () => {
      isCurrent = false;
    };
  }, [attachment, controls.read]);
  return (
    <AttachmentChip
      name={attachment.name}
      kind={attachment.kind}
      bytes={attachment.bytes}
      previewUrl={previewUrl}
      onRemove={onRemove}
    />
  );
}

/** The files a sent message carried. */
export function SavedAttachments({ attachments }: { attachments: readonly ChatAttachment[] }) {
  return (
    <ul className="attachment-list" aria-label={t`Attached files`}>
      {attachments.map((a) => (
        <SavedAttachmentChip key={a.id} attachment={a} />
      ))}
    </ul>
  );
}
