import type { HarnessView } from "@larkcode/rpc";
import { type KeyboardEvent, useId, useState } from "react";
import { needsFullName, parseSlashCommand, type SlashCommand, suggestSlashCommands } from "./slash-commands.js";

/** What `useSlashMenu` reads from and does to the chat box. */
export interface SlashMenuOptions {
  text: string;
  setText: (text: string) => void;
  harness: HarnessView;
  isBusy: boolean;
  /** False while the box takes an answer, in which a slash is only text. */
  isEnabled: boolean;
  /** Runs a command; the chat box is already empty. */
  onRun: (command: SlashCommand, argument: string) => void;
}

/** The slash commands of a chat box: the menu while a name is typed, and what sending the text does. */
export interface SlashMenuState {
  menuId: string;
  /** The commands to list; empty when the menu is closed. */
  commands: readonly SlashCommand[];
  activeIndex: number;
  setActiveIndex: (index: number) => void;
  /** Why the last command typed didn't run. */
  problem: string | undefined;
  dismissProblem: () => void;
  /** Call when the text changes: the menu opens again and starts from its first command. */
  reset: () => void;
  run: (command: SlashCommand, argument?: string) => void;
  /** Runs the text as a command, or says why it can't; false when it is an ordinary message. */
  submit: () => boolean;
  /** Handles a key while the menu is open; true when it did. */
  onKeyDown: (event: KeyboardEvent) => boolean;
}

/** The state of the slash command menu above a chat box. */
export function useSlashMenu(options: SlashMenuOptions): SlashMenuState {
  const { text, setText, harness, isBusy, isEnabled, onRun } = options;
  const menuId = useId();
  const [activeIndex, setActive] = useState(0);
  // Choosing a command with the arrows or the mouse is deliberate, so Enter then runs it whatever is typed.
  const [hasChosen, setChosen] = useState(false);
  const [isDismissed, setDismissed] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const commands = isEnabled && !isDismissed ? suggestSlashCommands(text, harness, isBusy) : [];
  const active = commands[Math.min(activeIndex, commands.length - 1)];

  const setActiveIndex = (index: number) => {
    setActive(index);
    setChosen(true);
  };
  const reset = () => {
    setActive(0);
    setChosen(false);
    setDismissed(false);
    setProblem(undefined);
  };
  const run = (command: SlashCommand, argument = "") => {
    reset();
    setText("");
    onRun(command, argument);
  };
  const submit = (): boolean => {
    const input = isEnabled ? parseSlashCommand(text, harness, isBusy) : undefined;
    if (!input) return false;
    if ("problem" in input) setProblem(input.problem);
    else run(input.command, input.argument);
    return true;
  };
  const complete = (command: SlashCommand) => {
    reset();
    setText(`/${command.name}${command.argument ? " " : ""}`);
  };

  const pressEnter = (command: SlashCommand) => {
    const typed = parseSlashCommand(text, harness, isBusy);
    if (hasChosen) run(command);
    else if (typed && "command" in typed) run(typed.command);
    // Nothing but the slash names no command yet.
    else if (text === "/" || needsFullName(command)) complete(command);
    else run(command);
  };

  const onKeyDown = (event: KeyboardEvent): boolean => {
    if (!active || event.nativeEvent.isComposing) return false;
    const index = commands.indexOf(active);
    if (event.key === "ArrowDown") setActiveIndex((index + 1) % commands.length);
    else if (event.key === "ArrowUp") setActiveIndex((index - 1 + commands.length) % commands.length);
    else if (event.key === "Escape") setDismissed(true);
    else if (event.key === "Tab" && !event.shiftKey) complete(active);
    else if (event.key === "Enter" && !event.shiftKey) pressEnter(active);
    else return false;
    event.preventDefault();
    return true;
  };

  return {
    menuId,
    commands,
    activeIndex: active ? commands.indexOf(active) : 0,
    setActiveIndex,
    problem,
    dismissProblem: () => setProblem(undefined),
    reset,
    run,
    submit,
    onKeyDown,
  };
}
