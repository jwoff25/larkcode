import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { hasRole, requireRole, roleOf } from "./access.mjs";
import { LibraryError } from "./library.mjs";

const LINK_ROLES = ["viewer", "editor"];
const TOKEN_BYTES = 32;
const SALT_BYTES = 16;
const PASSWORD_HASH_BYTES = 32;

/** Someone who opened a link: `Documents` takes one in place of a user id. */
export class Visitor {
  #currentLink;

  /** @param {() => { itemId: string, role: import("./library.mjs").Role } | undefined} currentLink */
  constructor(currentLink) {
    this.#currentLink = currentLink;
  }

  /** What the link gives right now; undefined once it doesn't work any more. */
  get link() {
    return this.#currentLink();
  }
}

/** Links that let anyone who has them work with an item. */
export class Links {
  #library;
  #now;
  #links = new Map();

  /**
   * @param {import("./library.mjs").Library} library
   * @param {() => number} [now] the clock, in milliseconds
   */
  constructor(library, now = Date.now) {
    this.#library = library;
    this.#now = now;
  }

  /**
   * Makes a link to an item. Its token can't be read again later.
   * @param {string} userId
   * @param {string} itemId
   * @param {{ role?: "viewer" | "editor", expiresAt?: number, password?: string }} [options]
   * @returns {{ id: string, token: string }}
   * @throws {LibraryError} 404, 403 or 400
   */
  create(userId, itemId, { role = "viewer", expiresAt, password } = {}) {
    this.#requireManager(userId, itemId);
    if (!LINK_ROLES.includes(role)) throw new LibraryError(400, "A link's role is viewer or editor.");
    if (expiresAt !== undefined && !(Number.isFinite(expiresAt) && expiresAt > this.#now())) {
      throw new LibraryError(400, "A link ends at a time in the future.");
    }
    if (password !== undefined && (typeof password !== "string" || password === "")) {
      throw new LibraryError(400, "A password can't be empty.");
    }
    const token = randomBytes(TOKEN_BYTES).toString("base64url");
    const id = randomUUID();
    const passwordHash = password === undefined ? undefined : hashPassword(password, randomBytes(SALT_BYTES));
    const tokenHash = hashToken(token);
    this.#links.set(id, { id, itemId, role, expiresAt, createdBy: userId, tokenHash, passwordHash });
    return { id, token };
  }

  /** The item's own links that still work, the oldest first. */
  list(userId, itemId) {
    this.#requireManager(userId, itemId);
    return [...this.#links.values()]
      .filter((link) => link.itemId === itemId && this.#works(link))
      .map(({ id, role, expiresAt = null, passwordHash, createdBy }) => ({
        id,
        role,
        expiresAt,
        hasPassword: passwordHash !== undefined,
        createdBy,
      }));
  }

  /** Stops a link for good. */
  revoke(userId, linkId) {
    const link = this.#links.get(linkId);
    if (!link) throw new LibraryError(404, "Not found.");
    requireRole(this.#library, userId, link.itemId, link.createdBy === userId ? "viewer" : "owner");
    this.#links.delete(linkId);
  }

  /**
   * Opens a link.
   * @param {string} token
   * @param {{ password?: string }} [options]
   * @returns {Visitor}
   * @throws {LibraryError} 404 when the link doesn't work, 401 when its password is missing or wrong
   */
  open(token, { password } = {}) {
    const tokenHash = hashToken(token);
    const link = [...this.#links.values()].find((each) => each.tokenHash === tokenHash);
    if (!link || !this.#works(link)) throw new LibraryError(404, "Not found.");
    if (link.passwordHash && !isPassword(password, link.passwordHash)) {
      throw new LibraryError(401, "This link needs its password.");
    }
    return new Visitor(() => (this.#links.has(link.id) && this.#works(link) ? link : undefined));
  }

  #works({ itemId, role, expiresAt, createdBy }) {
    const isOver = expiresAt !== undefined && this.#now() >= expiresAt;
    return !isOver && hasRole(roleOf(this.#library, createdBy, itemId), role);
  }

  #requireManager(userId, itemId) {
    requireRole(this.#library, userId, itemId, "editor");
    if (userId instanceof Visitor) throw new LibraryError(403, "Visitors can't manage links.");
  }
}

function hashToken(token) {
  return createHash("sha256").update(String(token)).digest("hex");
}

function hashPassword(password, salt) {
  return { salt, hash: scryptSync(password, salt, PASSWORD_HASH_BYTES) };
}

function isPassword(password, { salt, hash }) {
  return typeof password === "string" && timingSafeEqual(hashPassword(password, salt).hash, hash);
}
