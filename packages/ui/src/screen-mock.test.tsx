import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Markdown } from "./chat/markdown.js";
import { mockPicture, mockViewport } from "./chat/mock-render.js";

const PAGE =
  "<!doctype html><html><head><style>body{background:#0E3B43}</style></head>" +
  '<body><h1 onclick="alert(1)">Tides</h1><script>alert(2)</script><img src="https://example.com/a.png"></body></html>';

/** The SVG inside a picture's data: URL. */
function svgOf(url: string): string {
  return decodeURIComponent(url.replace(/^data:image\/svg\+xml;charset=utf-8,/, ""));
}

describe("mockPicture", () => {
  it("draws the page as XHTML in an SVG of the viewport's size", () => {
    const picture = mockPicture(PAGE, "desktop");
    expect(picture).toMatchObject({ width: 1280, height: 800 });
    const svg = svgOf(picture.url);
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="1280" height="800"/);
    expect(svg).toContain(
      '<foreignObject x="0" y="0" width="1280" height="800"><html xmlns="http://www.w3.org/1999/xhtml">',
    );
    expect(svg).toContain("<h1>Tides</h1>");
    // The frame comes first, so the page's own CSS wins.
    expect(svg.indexOf("html{width:1280px;height:800px")).toBeLessThan(svg.indexOf("body{background:#0E3B43}"));
  });

  it("removes scripts and event handlers, and is phone-sized for a mobile mock", () => {
    const picture = mockPicture(PAGE, "mobile");
    const svg = svgOf(picture.url);
    expect(picture).toMatchObject({ width: 390, height: 844 });
    expect(svg).not.toContain("alert");
    expect(svg).not.toContain("onclick");
  });

  it("turns markup that isn't well-formed into XHTML", () => {
    const svg = svgOf(mockPicture("<p>One<br>two &amp; <b>three</p>", "desktop").url);
    expect(svg).toContain("<p>One<br />two &amp; <b>three</b></p>");
  });
});

describe("mockViewport", () => {
  it("reads the viewport after the fence's language, desktop by default", () => {
    expect(mockViewport("mobile")).toBe("mobile");
    expect(mockViewport(" Mobile extra")).toBe("mobile");
    expect(mockViewport("desktop")).toBe("desktop");
    expect(mockViewport(undefined)).toBe("desktop");
    expect(mockViewport("terminal")).toBe("terminal");
    expect(mockViewport("tablet")).toBe("desktop");
  });
});

describe("Screen mocks", () => {
  it("draw a ```mock block as a picture that toggles to full size, with its HTML one click away", () => {
    render(<Markdown text={"### Mock 1: Tides\n\n```mock mobile\n<h1>Tides</h1>\n```\n\n_Mobile mock._ The tides."} />);

    const image = screen.getByRole("img", { name: "Mobile mock of the screen" });
    expect(image.getAttribute("src")).toMatch(/^data:image\/svg\+xml/);
    expect(image.getAttribute("width")).toBe("390");
    const toggle = screen.getByRole("button", { name: "Mobile mock of the screen" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Mock HTML")).toBeTruthy();
  });

  it("show the HTML instead when the picture can't be drawn", () => {
    render(<Markdown text={"```mock desktop\n<h1>Tides</h1>\n```"} />);

    fireEvent.error(screen.getByRole("img"));

    expect(screen.getByText(/This mock couldn't be drawn/)).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
  });
});
