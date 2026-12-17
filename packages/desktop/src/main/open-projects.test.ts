import { describe, expect, it, vi } from "vitest";
import { OpenProjects } from "./open-projects.js";

const someWindow = () => ({ focus: vi.fn() });

describe("OpenProjects", () => {
  it("lets a project be claimed once until the claim is given back", () => {
    const open = new OpenProjects();

    const release = open.claim("/work/a", "/work/a", someWindow());
    expect(release).toBeTypeOf("function");
    expect(open.claim("/work/a", "/work/a", someWindow())).toBeUndefined();
    expect(open.claim("/work/b", "/work/b", someWindow())).toBeTypeOf("function");

    release?.();
    expect(open.claim("/work/a", "/work/a", someWindow())).toBeTypeOf("function");
  });

  it("ignores giving a claim back twice, so it can't free another window's claim", () => {
    const open = new OpenProjects();
    const first = open.claim("/work/a", "/work/a", someWindow());
    first?.();
    const second = open.claim("/work/a", "/work/a", someWindow());

    first?.();

    expect(second).toBeTypeOf("function");
    expect(open.claim("/work/a", "/work/a", someWindow())).toBeUndefined();
  });

  it("knows which window has a project open, by its real path", () => {
    const open = new OpenProjects();
    const window = someWindow();
    const release = open.claim("/real/a", "/link/a", window);

    expect(open.windowOf("/real/a")).toBe(window);
    expect(open.windowOf("/link/a")).toBeUndefined();
    release?.();
    expect(open.windowOf("/real/a")).toBeUndefined();
  });

  it("reports the open projects, as they were opened and oldest first, whenever one opens or closes", () => {
    const onChange = vi.fn();
    const open = new OpenProjects(onChange);

    const releaseA = open.claim("/real/a", "/link/a", someWindow());
    open.claim("/work/b", "/work/b", someWindow());
    open.claim("/work/b", "/work/b", someWindow());
    releaseA?.();
    releaseA?.();

    expect(onChange.mock.calls).toEqual([[["/link/a"]], [["/link/a", "/work/b"]], [["/work/b"]]]);
    expect(open.projectRoots()).toEqual(["/work/b"]);
  });
});
