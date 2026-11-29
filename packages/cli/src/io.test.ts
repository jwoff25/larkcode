import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { lineWriter } from "./io.js";

describe("lineWriter", () => {
  it("writes lines, then goes quiet instead of crashing once the reader has gone", () => {
    const stream = new PassThrough();
    const written: string[] = [];
    stream.on("data", (chunk: Buffer) => written.push(chunk.toString()));
    const out = lineWriter(stream);

    out("one");
    stream.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
    out("two");

    expect(written).toEqual(["one\n"]);
  });

  it("still fails loudly on other stream errors", () => {
    const stream = new PassThrough();
    lineWriter(stream);
    expect(() => stream.emit("error", Object.assign(new Error("boom"), { code: "EIO" }))).toThrow("boom");
  });
});
