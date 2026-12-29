import { createServer } from "node:http";

/**
 * The notes API over `store`, not yet listening.
 * @param {import("./store.mjs").NoteStore} store
 */
export function createNotesServer(store) {
  return createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (request.method === "GET" && url.pathname === "/notes") {
      return send(response, 200, { notes: store.all() });
    }
    if (request.method === "POST" && url.pathname === "/notes") return addNote(store, request, response);
    const id = /^\/notes\/(\d+)$/.exec(url.pathname)?.[1];
    if (request.method === "DELETE" && id !== undefined) {
      return store.remove(Number(id)) ? send(response, 204) : sendError(response, 404, "No such note.");
    }
    return sendError(response, 404, "Not found.");
  });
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
