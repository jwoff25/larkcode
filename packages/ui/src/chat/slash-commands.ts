import type { HarnessView, MenuCommand } from "@larkcode/rpc";
import type { ChatMode } from "@larkcode/schema";
import { chunkDecision, guideFor, isActionBlocked, offeredActions, type SessionActionId } from "../phase-actions.js";
import { type StartOverTarget, startOverTargets } from "../start-over.js";

/** What running a slash command does. */
export type SlashEffect =
  | { type: "chat"; command: "compact" | "clear" }
  | { type: "context" }
  | { type: "mode"; mode: ChatMode }
  | { type: "action"; id: SessionActionId }
  | { type: "start-over"; target: StartOverTarget }
  | { type: "open"; command: MenuCommand }
  | { type: "stop" }
  | { type: "help" };

/** A command the user can type in the chat box, such as `/compact`. */
export interface SlashCommand {
  /** What is typed after the slash. */
  name: string;
  /** Other names it goes by. */
  aliases: readonly string[];
  description: string;
  /** What may be typed after the name, if anything; without it, a message that goes on is an ordinary message. */
  argument?: string;
  effect: SlashEffect;
}

/** What the text in the chat box asks for, when it is a command: one to run, or why it can't run. */
export type SlashInput = { command: SlashCommand; argument: string } | { problem: string };

const command = (
  name: string,
  description: string,
  effect: SlashEffect,
  { aliases = [], argument }: { aliases?: readonly string[]; argument?: string } = {},
): SlashCommand => ({ name, aliases, description, effect, ...(argument ? { argument } : {}) });

/** Every command, in the order the menu lists them. */
const COMMANDS: readonly SlashCommand[] = [
  command(
    "compact",
    "Summarize the conversation to free up context",
    { type: "chat", command: "compact" },
    { argument: "what to keep" },
  ),
  command("clear", "Start a fresh conversation and keep the task", { type: "chat", command: "clear" }),
  command("context", "Show how full the context window is", { type: "context" }),
  command("code", "Switch to Code mode", { type: "mode", mode: "code" }, { argument: "message" }),
  command("plan", "Switch to Plan mode", { type: "mode", mode: "plan" }, { argument: "message" }),
  command("explain", "Switch to Explain mode (read-only)", { type: "mode", mode: "explain" }, { argument: "message" }),
  command("approve", "Approve what is waiting for you", { type: "action", id: "approve" }),
  command("reject", "Reject it", { type: "action", id: "reject" }, { argument: "reason" }),
  command("next", "Go on to the next chunk", { type: "action", id: "next" }),
  command("back", "Go back a step", { type: "action", id: "back" }),
  command(
    "reexplain",
    "Explain the chunk again, another way",
    { type: "action", id: "reexplain" },
    { argument: "what to focus on" },
  ),
  command("quiz", "Take the quiz on this chunk", { type: "action", id: "startQuiz" }),
  command("skip-quiz", "Skip the quiz", { type: "action", id: "skipQuiz" }),
  command("tests", "Get manual tests for this chunk", { type: "action", id: "startManualTests" }),
  command("skip-tests", "Skip the manual tests", { type: "action", id: "skipManualTests" }),
  command("write-lld", "Write the LLD", { type: "action", id: "plan" }, { aliases: ["lld"] }),
  command("update-lld", "Update the rest of the LLD", { type: "action", id: "replan" }),
  command("new", "Start a new task (asks first)", { type: "start-over", target: "fresh" }, { aliases: ["restart"] }),
  command("restart-hld", "Start fresh from the HLD (asks first)", { type: "start-over", target: "spec" }),
  command("restart-lld", "Start fresh from the LLD (asks first)", { type: "start-over", target: "plan" }),
  command("stop", "Stop what LarkCode is doing", { type: "stop" }, { aliases: ["cancel"] }),
  command(
    "settings",
    "Open Settings: models, checks and token use",
    { type: "open", command: "settings" },
    { aliases: ["model", "models", "config", "usage"] },
  ),
  command("keys", "Open API keys", { type: "open", command: "apiKeys" }, { aliases: ["login"] }),
  command("github", "Connect GitHub", { type: "open", command: "github" }),
  command("terminal", "Show or hide the terminal", { type: "open", command: "toggleTerminal" }),
  command("help", "List the commands", { type: "help" }),
];

/** Why `effect` can't run now, or undefined when it can. */
function problemWith(effect: SlashEffect, harness: HarnessView, isBusy: boolean): string | undefined {
  const isReadOnly = harness.chatMode === "explain";
  switch (effect.type) {
    case "chat": // Waits in the queue while LarkCode works.
    case "context":
    case "open":
    case "help":
      return undefined;
    case "stop":
      return isBusy ? undefined : "has nothing to stop";
    case "mode":
      return isBusy ? BUSY : undefined;
    case "action":
      if (isBusy) return BUSY;
      if (isReadOnly) return READ_ONLY;
      return offeredActions(harness).some((a) => a.id === effect.id) && !isActionBlocked(harness, effect.id)
        ? undefined
        : NOT_NOW;
    case "start-over":
      if (isBusy) return BUSY;
      if (isReadOnly) return READ_ONLY;
      return startOverTargets(harness).includes(effect.target) ? undefined : NOT_NOW;
  }
}

const BUSY = "has to wait until LarkCode is free";
const READ_ONLY = "can't run in Explain mode, which is read-only. Switch with /code or /plan first";
const NOT_NOW = "doesn't apply at this step";

/**
 * The commands as they stand for `harness`. An approved chunk the user went back to moves on by approving it, which
 * its button calls Next chunk, so there `/next` does that and `/approve` has nothing to approve.
 */
function commandsFor(harness: HarnessView): readonly SlashCommand[] {
  const isRevisiting = harness.phase === "AWAIT_DECISION" && chunkDecision(harness) === "approved";
  const actions = guideFor(harness.phase, chunkDecision(harness)).actions;
  return COMMANDS.flatMap((item): SlashCommand[] => {
    if (item.name === "approve") {
      const label = actions.find((action) => action.id === "approve")?.label;
      return isRevisiting ? [] : [label ? { ...item, description: label } : item];
    }
    if (item.name === "next" && isRevisiting) return [{ ...item, effect: { type: "action", id: "approve" } }];
    return [item];
  });
}

/**
 * The commands to offer while the user types `text`: those that can run now and whose name, or another name they go
 * by, starts with it. Empty unless `text` is a slash and the start of one word.
 */
export function suggestSlashCommands(text: string, harness: HarnessView, isBusy: boolean): SlashCommand[] {
  const typed = /^\/([a-z-]*)$/i.exec(text)?.[1]?.toLowerCase();
  if (typed === undefined) return [];
  const usable = commandsFor(harness).filter((c) => problemWith(c.effect, harness, isBusy) === undefined);
  const byName = usable.filter((c) => c.name.startsWith(typed));
  const byAlias = usable.filter((c) => !byName.includes(c) && c.aliases.some((alias) => alias.startsWith(typed)));
  return [...byName, ...byAlias];
}

/**
 * Reads `text` as a command. Undefined when it is an ordinary message, which includes one that only starts like a
 * command: a path (`/usr/bin/env fails`), or words after a command that takes none (`/settings page is broken`).
 */
export function parseSlashCommand(text: string, harness: HarnessView, isBusy: boolean): SlashInput | undefined {
  const match = /^\/([a-z][a-z-]*)(?:\s+([\s\S]+))?$/i.exec(text.trim());
  if (!match) return undefined;
  const name = (match[1] ?? "").toLowerCase();
  const argument = match[2] ?? "";
  const isNamed = (c: SlashCommand) => c.name === name || c.aliases.includes(name);
  const usable = commandsFor(harness).find(isNamed);
  // `/approve` on a chunk that is approved already is known, but isn't among the commands for it.
  const found = usable ?? COMMANDS.find(isNamed);
  if (!found) return argument === "" ? { problem: `There's no /${name} command. Type / to see them all.` } : undefined;
  if (argument !== "" && found.argument === undefined) return undefined;
  const problem = usable ? problemWith(found.effect, harness, isBusy) : NOT_NOW;
  return problem === undefined ? { command: found, argument } : { problem: `/${found.name} ${problem}.` };
}

/** True for commands that move the session or drop the conversation: a half-typed name must not run one by accident. */
export function needsFullName({ effect }: SlashCommand): boolean {
  return effect.type === "action" || (effect.type === "chat" && effect.command === "clear");
}
