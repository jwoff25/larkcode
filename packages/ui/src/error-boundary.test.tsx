import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ErrorBoundary } from "./error-boundary.js";

function Broken(): never {
  throw new Error("Cannot read properties of undefined (reading 'title')");
}

describe("ErrorBoundary", () => {
  afterEach(() => vi.restoreAllMocks());

  it("shows what failed and a way to reload, instead of a blank window", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onReload = vi.fn();
    render(
      <ErrorBoundary onReload={onReload}>
        <Broken />
      </ErrorBoundary>,
    );

    expect(screen.getByRole("alert").textContent).toMatch(/Cannot read properties of undefined \(reading 'title'\)/);
    expect(screen.getByText(/Details for a bug report/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reload window" }));
    expect(onReload).toHaveBeenCalledOnce();
  });

  it("draws its children when nothing fails", () => {
    render(
      <ErrorBoundary>
        <p>All good</p>
      </ErrorBoundary>,
    );
    expect(screen.getByText("All good")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
