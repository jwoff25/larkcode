import { LibraryError } from "./library.mjs";

/** What each role may do, from the least to the most. */
const ROLES = ["viewer", "editor", "owner"];

/**
 * The role of a user or a link's visitor on an item: the highest that the item or a folder around it gives them.
 * @param {import("./library.mjs").Library} library
 * @param {string | import("./links.mjs").Visitor} userId
 * @param {string} itemId
 * @returns {import("./library.mjs").Role | undefined}
 */
export function roleOf(library, userId, itemId) {
  const items = library.withFolders(itemId);
  if (typeof userId !== "string") {
    const { link } = userId;
    return items.some((item) => item.id === link?.itemId) ? link.role : undefined;
  }
  const roles = items.map((item) => (item.ownerId === userId ? "owner" : item.grants.get(userId)));
  return ROLES.findLast((role) => roles.includes(role));
}

/** Whether `role` may do what `needed` may. */
export function hasRole(role, needed) {
  return ROLES.indexOf(role) >= ROLES.indexOf(needed);
}

/**
 * Makes sure a user has at least `needed` on an item.
 * @throws {LibraryError} 404 when they can't even see it, so that nobody learns what exists; 403 when they can
 */
export function requireRole(library, userId, itemId, needed) {
  const role = roleOf(library, userId, itemId);
  if (role === undefined) throw new LibraryError(404, "Not found.");
  if (!hasRole(role, needed)) throw new LibraryError(403, `Only an ${needed} can do this.`);
}
