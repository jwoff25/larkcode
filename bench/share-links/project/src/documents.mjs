import { requireRole } from "./access.mjs";
import { LibraryError } from "./library.mjs";

/** What users do with documents and folders. Each function checks that the user may. */
export class Documents {
  #library;

  /** @param {import("./library.mjs").Library} library */
  constructor(library) {
    this.#library = library;
  }

  /** A document's name and text. */
  read(userId, documentId) {
    requireRole(this.#library, userId, documentId, "viewer");
    const { name, text } = this.#document(documentId);
    return { name, text };
  }

  /** Replaces a document's text. */
  write(userId, documentId, text) {
    requireRole(this.#library, userId, documentId, "editor");
    this.#document(documentId).text = text;
  }

  /** The names and ids of what is in a folder. */
  list(userId, folderId) {
    requireRole(this.#library, userId, folderId, "viewer");
    return this.#library.childrenOf(folderId).map(({ id, name }) => ({ id, name }));
  }

  #document(id) {
    const item = this.#library.get(id);
    if (item.text === undefined) throw new LibraryError(400, "That's a folder.");
    return item;
  }
}
