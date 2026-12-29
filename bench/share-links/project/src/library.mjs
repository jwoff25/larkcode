/**
 * @typedef {"viewer" | "editor" | "owner"} Role
 * @typedef {{ id: string, name: string, parentId: string | null, ownerId: string, grants: Map<string, Role>, text?: string }} Item
 */

/** An error the API shows the user, with its HTTP status. */
export class LibraryError extends Error {
  /**
   * @param {number} status
   * @param {string} message
   */
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Keeps folders and documents. A document has `text`; a folder hasn't. */
export class Library {
  /** @type {Map<string, Item>} */
  #items = new Map();
  #nextId = 1;

  /**
   * Adds a folder or, with `text`, a document.
   * @param {{ name: string, ownerId: string, parentId?: string | null, text?: string }} item
   * @returns {Item}
   */
  add({ name, ownerId, parentId = null, text }) {
    const item = { id: String(this.#nextId++), name, parentId, ownerId, grants: new Map(), text };
    this.#items.set(item.id, item);
    return item;
  }

  /**
   * @param {string} id
   * @throws {LibraryError} 404 when there is no such item
   */
  get(id) {
    const item = this.#items.get(id);
    if (!item) throw new LibraryError(404, "Not found.");
    return item;
  }

  /**
   * An item and the folders it is in, the innermost first.
   * @param {string} id
   * @returns {Item[]}
   */
  withFolders(id) {
    const item = this.get(id);
    return item.parentId === null ? [item] : [item, ...this.withFolders(item.parentId)];
  }

  /**
   * What is directly in a folder.
   * @param {string} folderId
   */
  childrenOf(folderId) {
    return [...this.#items.values()].filter((item) => item.parentId === folderId);
  }
}
