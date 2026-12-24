/** The window a project is open in, as far as other windows need it. */
export interface ProjectWindow {
  /** Brings the window to the front. */
  focus(): void;
}

/**
 * The projects open in this app, one window each. Two sessions in the same project would both write LarkCode's state
 * and the project's files, so a project open in one window can't be opened in another: opening it again brings its
 * window to the front instead.
 */
export class OpenProjects {
  /** By real path: the window and the path it was opened as. */
  readonly #open = new Map<string, { window: ProjectWindow; projectRoot: string }>();

  /** `onChange` is told the open projects (as `projectRoots` lists them) whenever one opens or closes. */
  constructor(private readonly onChange: (projectRoots: string[]) => void = () => {}) {}

  /**
   * Claims the project at `realPath` (so the same folder always has the same key, whatever path reached it) for
   * `window`; `projectRoot` is the path it was opened as. Returns a function that gives the claim back, or undefined
   * when the project is already open.
   */
  claim(realPath: string, projectRoot: string, window: ProjectWindow): (() => void) | undefined {
    if (this.#open.has(realPath)) return undefined;
    this.#open.set(realPath, { window, projectRoot });
    this.onChange(this.projectRoots());
    let isReleased = false;
    return () => {
      if (isReleased) return;
      isReleased = true;
      this.#open.delete(realPath);
      this.onChange(this.projectRoots());
    };
  }

  /** The window the project at `realPath` is open in, if any. */
  windowOf(realPath: string): ProjectWindow | undefined {
    return this.#open.get(realPath)?.window;
  }

  /** The open projects, as the paths they were opened as, oldest first. */
  projectRoots(): string[] {
    return [...this.#open.values()].map((open) => open.projectRoot);
  }
}
