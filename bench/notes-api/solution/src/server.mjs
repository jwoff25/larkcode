import { createServer } from "node:http";

/**
 * The notes API over `store`, not yet listening.
 * @param {import("./store.mjs").NoteStore} store
 */
export function createNotesServer(store) {
  return createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (request.method === "GET" && url.pathname === "/notes") {
      return listNotes(store, url.searchParams, response);
    }
    if (request.method === "POST" && url.pathname === "/notes") return addNote(store, request, response);
    const id = /^\/notes\/(\d+)$/.exec(url.pathname)?.[1];
    if (request.method === "DELETE" && id !== undefined) {
      return store.remove(Number(id)) ? send(response, 204) : sendError(response, 404, "No such note.");
    }
    return sendError(response, 404, "Not found.");
  });
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

function listNotes(store, query, response) {
  const limit = query.has("limit") ? parseLimit(query.get("limit")) : DEFAULT_LIMIT;
  if (limit === undefined) return sendError(response, 400, `limit is a whole number from 1 to ${MAX_LIMIT}.`);
  const after = query.has("cursor") ? parseCursor(query.get("cursor")) : undefined;
  if (query.has("cursor") && after === undefined) return sendError(response, 400, "cursor isn't one from this API.");
  const { notes, hasMore } = store.page({ limit, after, tag: query.get("tag") ?? undefined });
  return send(response, 200, { notes, nextCursor: hasMore ? cursorAfter(notes.at(-1)) : null });
}

function parseLimit(text) {
  const limit = /^\d+$/.test(text) ? Number(text) : 0;
  return limit >= 1 && limit <= MAX_LIMIT ? limit : undefined;
}

function cursorAfter({ createdAt, id }) {
  return Buffer.from(`${createdAt}:${id}`).toString("base64url");
}

function parseCursor(text) {
  const match = /^(\d+):(\d+)$/.exec(Buffer.from(text, "base64url").toString("utf8"));
  return match ? { createdAt: Number(match[1]), id: Number(match[2]) } : undefined;
}

async function addNote(store, request, response) {
  let body;
  try {
    body = JSON.parse(await readBody(request));
  } catch {
    return sendError(response, 400, "The body isn't JSON.");
  }
  if (typeof body?.text !== "string" || body.text.trim() === "") return sendError(response, 400, "A note needs text.");
  if (body.tag != null && typeof body.tag !== "string") return sendError(response, 400, "A tag is text.");
  return send(response, 201, store.add({ text: body.text, tag: body.tag ?? null }));
}

async function readBody(request) {
  const parts = [];
  for await (const part of request) parts.push(part);
  return Buffer.concat(parts).toString("utf8");
}

function sendError(response, status, error) {
  send(response, status, { error });
}

function send(response, status, body) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(body === undefined ? undefined : JSON.stringify(body));
}
