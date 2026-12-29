/**
 * @typedef {{ id: number, text: string, tag: string | null, createdAt: number }} Note
 */

/** Keeps notes in memory. Ids count up and are never used twice. */
export class NoteStore {
  #notes = new Map();
  #nextId = 1;
  #now;

  /** @param {() => number} now the clock, in milliseconds */
  constructor(now = Date.now) {
    this.#now = now;
  }

  /**
   * Adds a note and returns it.
   * @param {{ text: string, tag?: string | null }} note
   * @returns {Note}
   */
  add({ text, tag = null }) {
    const note = { id: this.#nextId++, text, tag, createdAt: this.#now() };
    this.#notes.set(note.id, note);
    return note;
  }

  /**
   * Removes a note; false when there is none with that id.
   * @param {number} id
   */
  remove(id) {
    return this.#notes.delete(id);
  }

  /**
   * One page of notes, newest first.
   * @param {{ limit: number, after?: { createdAt: number, id: number }, tag?: string }} options `after` is the last
   *   note of the page before, which may be gone by now
   * @returns {{ notes: Note[], hasMore: boolean }}
   */
  page({ limit, after, tag }) {
    const following = this.all()
      .filter((note) => tag === undefined || note.tag === tag)
      .filter((note) => after === undefined || newestFirst(after, note) < 0)
      .sort(newestFirst);
    return { notes: following.slice(0, limit), hasMore: following.length > limit };
  }

  /** @returns {Note[]} every note, in the order they were added */
  all() {
    return [...this.#notes.values()];
  }
}

/** Sorts the newest note first; of notes made in the same millisecond, the one added last. */
function newestFirst(a, b) {
  return b.createdAt - a.createdAt || b.id - a.id;
}
