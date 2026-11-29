import { describe, expect, it } from "vitest";
import { OpenProjects } from "./open-projects.js";

describe("OpenProjects", () => {
  it("lets a project be claimed once until the claim is given back", () => {
    const open = new OpenProjects();

    const release = open.claim("/work/a");
    expect(release).toBeTypeOf("function");
    expect(open.claim("/work/a")).toBeUndefined();
    expect(open.claim("/work/b")).toBeTypeOf("function");

    release?.();
    expect(open.claim("/work/a")).toBeTypeOf("function");
  });

  it("ignores giving a claim back twice, so it can't free another window's claim", () => {
    const open = new OpenProjects();
    const first = open.claim("/work/a");
    first?.();
    const second = open.claim("/work/a");

    first?.();

    expect(second).toBeTypeOf("function");
    expect(open.claim("/work/a")).toBeUndefined();
  });
});
