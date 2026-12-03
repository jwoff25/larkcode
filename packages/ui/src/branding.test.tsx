import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "./app.js";
import { BirdLogo } from "./bird-logo.js";
import { BIRD_LOGO_DATA_URL } from "./logo.js";
import { fakeSession, harnessView, sessionView } from "./test-fixtures.js";

describe("the bird logo", () => {
  it("is an inline PNG, which the desktop app's CSP allows (img-src 'self' data:)", () => {
    expect(BIRD_LOGO_DATA_URL).toMatch(/^data:image\/png;base64,iVBORw0KGgo/);
  });

  it("is decorative and sized as asked", () => {
    const { container } = render(<BirdLogo size={24} className="header-logo" />);
    const img = container.querySelector("img");
    expect(img?.getAttribute("alt")).toBe("");
    expect(img?.getAttribute("width")).toBe("24");
    expect(img?.className).toBe("bird-logo header-logo");
  });

  it("shows on the start screen beside the app name", async () => {
    const session = fakeSession({ "app.listRecentProjects": vi.fn(async () => []) });
    const { container } = render(<App client={session.client} />);
    const heading = await screen.findByRole("heading", { name: "LarkCode", level: 1 });
    const logo = container.querySelector(".brand img.bird-logo");
    expect(logo?.parentElement).toBe(heading.parentElement);
    expect(logo?.getAttribute("width")).toBe("72");
  });

  it("shows in the project header", async () => {
    const view = sessionView(harnessView());
    const session = fakeSession({
      "app.listRecentProjects": vi.fn(async () => [
        { path: view.projectRoot, name: view.projectName, openedAt: "2026-11-29T10:00:00.000Z" },
      ]),
      "app.openProject": vi.fn(async () => view),
    });
    const { container } = render(<App client={session.client} />);
    (await screen.findByRole("button", { name: /demo/ })).click();
    await screen.findByRole("heading", { name: view.projectName, level: 1 });
    expect(container.querySelector("header.header img.header-logo")).not.toBeNull();
  });
});
