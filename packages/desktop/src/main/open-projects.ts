/**
 * The projects open in this app, one window each. Two sessions in the same project would both write `.harness/` and
 * the project's files, so a second window can't open a project that is already open.
 */
export class OpenProjects {
  readonly #open = new Set<string>();

  /**
   * Claims `projectRoot` (a real path, so the same folder always has the same key). Returns a function that gives the
   * claim back, or undefined when the project is already open.
   */
  claim(projectRoot: string): (() => void) | undefined {
    if (this.#open.has(projectRoot)) return undefined;
    this.#open.add(projectRoot);
    let isReleased = false;
    return () => {
      if (isReleased) return;
      isReleased = true;
      this.#open.delete(projectRoot);
    };
  }
}
