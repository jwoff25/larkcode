import type { ModelListView } from "@larkcode/rpc";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelField } from "./model-field.js";

afterEach(() => cleanup());

const LIST: ModelListView = {
  models: [
    { id: "gpt-6.2", name: "GPT-6.2", contextWindow: 400_000 },
    { id: "gpt-5.5", name: "gpt-5.5", contextWindow: null },
    { id: "o9", name: "o9", contextWindow: null },
  ],
  from: "account",
  problem: null,
};

type FormProps = { load: () => Promise<ModelListView>; onEscape: () => void };

function Form({ load, onEscape }: FormProps) {
  const [value, setValue] = useState("gpt-5.5");
  const [source, setSource] = useState("openai");
  return (
    <div role="dialog" tabIndex={-1} onKeyDown={(event) => event.key === "Escape" && onEscape()}>
      <ModelField label="Model name" value={value} source={source} loadModels={load} onChange={setValue} />
      <button type="button" onClick={() => setSource("google")}>
        Change provider
      </button>
    </div>
  );
}

function setup(loadModels: () => Promise<ModelListView> = async () => LIST) {
  const load = vi.fn(loadModels);
  const onEscape = vi.fn();
  render(<Form load={load} onEscape={onEscape} />);
  return { load, onEscape, input: screen.getByRole("combobox", { name: "Model name" }) };
}

const optionIds = () => screen.queryAllByRole("option").map((option) => option.querySelector(".model-id")?.textContent);

describe("ModelField", () => {
  it("lists the provider's models when opened, and picks one", async () => {
    const { load, input } = setup();
    expect(load).not.toHaveBeenCalled();

    fireEvent.click(input);

    expect(await screen.findByRole("option", { name: /GPT-6.2 · 400k context/ })).toBeTruthy();
    expect(optionIds()).toEqual(["gpt-6.2", "gpt-5.5", "o9"]);
    fireEvent.click(screen.getByRole("option", { name: /^gpt-6.2/ }));
    expect(input).toHaveProperty("value", "gpt-6.2");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("searches as the user types, and picks with the keyboard", async () => {
    const { input } = setup();
    fireEvent.click(input);
    await screen.findAllByRole("option");

    fireEvent.change(input, { target: { value: "gpt" } });
    expect(optionIds()).toEqual(["gpt-6.2", "gpt-5.5"]);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(input).toHaveProperty("value", "gpt-5.5");
  });

  it("keeps a name that isn't listed, and says so", async () => {
    const { input } = setup();
    fireEvent.click(input);
    await screen.findAllByRole("option");

    fireEvent.change(input, { target: { value: "my-tuned-model" } });
    expect(screen.getByRole("status").textContent).toMatch(/No model matches "my-tuned-model"/);
    fireEvent.keyDown(input, { key: "Enter" });

    expect(input).toHaveProperty("value", "my-tuned-model");
    expect(screen.getByText("Not in the list of models. It's used as typed.")).toBeTruthy();
  });

  it("closes only the list on Escape", async () => {
    const { input, onEscape } = setup();
    fireEvent.click(input);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(onEscape).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onEscape).toHaveBeenCalledOnce();
  });

  it("closes when the focus moves on", () => {
    const { input } = setup();
    fireEvent.click(input);
    fireEvent.blur(input);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("says where a stand-in list came from, and why", async () => {
    const { input } = setup(async () => ({ ...LIST, from: "catalog", problem: "OPENAI_API_KEY is not set." }));
    fireEvent.click(input);
    expect(await screen.findByText(/From models.dev.*OPENAI_API_KEY is not set\./)).toBeTruthy();
  });

  it("shows a failure in place", async () => {
    const { input } = setup(async () => Promise.reject(new Error("No answer.")));
    fireEvent.click(input);
    expect(await screen.findByText("Couldn't get the models. No answer.")).toBeTruthy();
  });

  it("drops a list that arrives after the provider changed", async () => {
    let answer: (list: ModelListView) => void = () => {};
    const { input } = setup(() => new Promise((resolve) => (answer = resolve)));
    fireEvent.click(input);
    fireEvent.click(screen.getByRole("button", { name: "Change provider" }));
    answer(LIST);
    await Promise.resolve();
    expect(optionIds()).toEqual([]);
  });
});
