import { describe, expect, it } from "vitest";
import { wrapIndent } from "./wrap-indent.js";

describe("wrapIndent", () => {
  it("lines wrapped rows up with the line's own indentation", () => {
    expect(wrapIndent("    return total;")).toEqual({ "--wrap-indent": "4ch" });
  });

  it("counts a tab up to its next stop", () => {
    expect(wrapIndent("\t\tx")).toEqual({ "--wrap-indent": "8ch" });
    expect(wrapIndent("  \tx")).toEqual({ "--wrap-indent": "4ch" });
  });

  it("stops at a cap, so deep code keeps room for its text", () => {
    expect(wrapIndent(`${" ".repeat(60)}x`)).toEqual({ "--wrap-indent": "24ch" });
  });

  it("sets nothing for a line with no indentation", () => {
    expect(wrapIndent("const a = 1;  ")).toBeUndefined();
    expect(wrapIndent("")).toBeUndefined();
  });
});
