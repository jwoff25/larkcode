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

  /** @returns {Note[]} every note, in the order they were added */
  all() {
    return [...this.#notes.values()];
  }
}
