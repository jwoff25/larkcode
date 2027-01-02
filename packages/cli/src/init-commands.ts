import { homedir } from "node:os";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  defaultKeysFile,
  gitignoreMessage,
  HarnessStore,
  hasProviderKey,
  initHarness,
  isChatGptSignedIn,
  LarkCodeError,
  listModels,
  providerKeyName,
  providersWithKeys,
  saveSettings,
  showPath,
  UserKeyStore,
} from "@larkcode/core";
import { type Message, msg, t, textOf } from "@larkcode/i18n";
import {
  DEFAULT_SETUP_MODELS,
  type Mode,
  type Models,
  ModeSchema,
  modelsForProvider,
  PROVIDER_ENDPOINTS,
  projectSettings,
  providerRegions,
  type Region,
  RegionSchema,
  RoleSchema,
  type SetupProvider,
  SetupProviderSchema,
} from "@larkcode/schema";
import { printBanner } from "./banner.js";
import { signInToChatGpt } from "./chatgpt-commands.js";
import { cliEndpointTrust, openStore, prepareState } from "./command-utils.js";
import type { Io } from "./io.js";

const MODE_CHOICES: Readonly<Record<Mode, Message>> = {
  learn: msg("learn: deep explanations, and a quiz to pass before each next chunk"),
  pro: msg("pro: short why-notes and fast approvals"),
  custom: msg('custom: neutral defaults you tune in Settings or with "larkcode config"'),
};

const PROVIDER_LABELS: Readonly<Record<SetupProvider, Message>> = {
  anthropic: msg("Anthropic (Claude)"),
  openai: msg("OpenAI"),
  chatgpt: msg("ChatGPT plan (sign in with Plus or Pro, no key)"),
  google: msg("Google (Gemini)"),
  deepseek: msg("DeepSeek"),
  qwen: msg("Qwen (Alibaba Cloud Model Studio)"),
  "alibaba-token-plan": msg("Alibaba Cloud Token Plan (subscription: Qwen, DeepSeek, GLM)"),
  kimi: msg("Kimi (Moonshot AI)"),
  glm: msg("GLM (Z.ai / Zhipu)"),
  minimax: msg("MiniMax"),
  ollama: msg("Ollama (local models, no key)"),
};

/**
 * `larkcode init [path]`: creates the project's state and sets every role to one provider's default model, so a session
 * can start without editing `config.json`. On a terminal it asks for the mode and the provider (offering the ones with
 * a key), and offers to save a missing key; elsewhere it uses the flags, or the first provider whose key is set.
 */
export async function initCommand(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      mode: { type: "string" },
      provider: { type: "string" },
      model: { type: "string" },
      region: { type: "string" },
      force: { type: "boolean", default: false },
      "agent-notes": { type: "boolean", default: false },
    },
  });
  if (positionals.length > 1) throw new LarkCodeError(t`init takes at most one path`);
  const root = resolve(io.cwd, positionals[0] ?? ".");
  let provider = parseProvider(values.provider, values.model);
  let region = parseRegion(values.region, provider);
  const mode = parseMode(values.mode);
  // Refuse before asking anything, rather than after the user has answered every question.
  await prepareState(root, io);
  if (!values.force && (await new HarnessStore(root).exists())) {
    throw new LarkCodeError(t`LarkCode is already set up in ${root}. Use --force to start over.`);
  }

  printBanner(io);
  const isSignedIn = await isChatGptSignedIn(io.env);
  const ask = io.ask;
  const chosenMode = mode ?? (ask ? await askMode(ask) : undefined);
  if (!provider && ask) {
    provider = await askProvider(ask, io.env, isSignedIn);
    if (provider && providerRegions(provider).includes("china")) region = await askRegion(ask, provider);
  }
  provider ??= readyProviders(io.env, isSignedIn)[0];
  const models = provider ? modelsForProvider(provider, values.model, region) : undefined;

  const result = await initHarness(root, {
    mode: chosenMode,
    models,
    force: values.force,
    agentNotes: values["agent-notes"],
  });
  if (result.createdRepo) io.out(t`Initialized a git repository in ${root}`);
  const gitignoreNote = gitignoreMessage(result.gitignore);
  if (gitignoreNote) io.out(gitignoreNote);
  io.out(t`Set LarkCode up in ${root} (mode: ${result.config.mode})`);
  io.out(t`Its files are kept outside the project, in ${showPath(result.harnessDir, io.home ?? homedir())}`);
  if (result.agentNotes) io.out(textOf(AGENT_NOTES_MESSAGES[result.agentNotes]));
  io.out(t`Initial checkpoint ${result.checkpoint.sha.slice(0, 12)} at ${result.checkpoint.ref}`);
  if (provider && models) {
    io.out(t`Models: ${describeModels(models)} (change them with "larkcode models", or in the desktop app's Settings)`);
    await offerMissingKey(provider, io);
  } else {
    io.out(
      t`No API key or ChatGPT sign-in was found, so no models are set yet. Save a key with "larkcode keys set anthropic" (or another provider, such as openai, google, deepseek or qwen), then run "larkcode models anthropic". To use a ChatGPT Plus or Pro plan, run "larkcode chatgpt signin", then "larkcode models chatgpt". For local models on Ollama, run "larkcode models ollama".`,
    );
  }
  io.out(t`Next: larkcode spec "what you want to build"`);
  return 0;
}

const AGENT_NOTES_MESSAGES = {
  created: msg("Created AGENTS.md with instructions for AI coding agents"),
  updated: msg("Added LarkCode's instructions for AI coding agents to AGENTS.md"),
  unchanged: msg("AGENTS.md already has LarkCode's instructions for AI coding agents"),
} as const;

/**
 * `larkcode models [provider] [path]`: shows the model each role uses, or puts every role on one provider's model
 * (its default, or `--model`). Other settings in `config.json` are kept. With `--list` it changes nothing and lists the
 * provider's models, those with every word of `--search` if given.
 */
export async function modelsCommand(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      model: { type: "string" },
      region: { type: "string" },
      list: { type: "boolean", default: false },
      search: { type: "string" },
    },
  });
  if (positionals.length > 2) throw new LarkCodeError(t`models takes a provider and at most one path`);
  const [first, second] = positionals;
  const isProvider = first !== undefined && SetupProviderSchema.safeParse(first).success;
  const provider = isProvider ? parseProvider(first, values.model) : undefined;
  if (values.search !== undefined && !values.list) throw new LarkCodeError(t`--search goes with --list`);
  if (values.list) {
    if (!provider) throw new LarkCodeError(providerRequiredMessage(first));
    if (values.model !== undefined || second !== undefined) {
      throw new LarkCodeError(t`models --list takes a provider, and --search or --region, and nothing else`);
    }
    return listProviderModels(provider, parseRegion(values.region, provider), values.search ?? "", io);
  }
  if (!isProvider && (values.model !== undefined || values.region !== undefined)) {
    throw new LarkCodeError(providerRequiredMessage());
  }
  if (!isProvider && second !== undefined) throw new LarkCodeError(providerRequiredMessage(first));
  const root = resolve(io.cwd, (isProvider ? second : first) ?? ".");
  const store = await openStore(root, io);
  const config = await store.readConfig();

  if (!provider) {
    for (const role of RoleSchema.options) {
      const ref = config.models[role];
      io.out(`${role.padEnd(11)} ${ref ? `${ref.provider}:${ref.model}` : t`not set`}`);
    }
    if (RoleSchema.options.some((role) => !config.models[role])) {
      io.out(t`Set them all with "larkcode models anthropic" (or ${otherSetupProviders()}).`);
    }
    return 0;
  }
  const models = modelsForProvider(provider, values.model, parseRegion(values.region, provider));
  const { changes } = await saveSettings(root, { ...projectSettings(config), models });
  io.out(changes.length === 0 ? t`Models unchanged: ${describeModels(models)}` : t`Models: ${describeModels(models)}`);
  await offerMissingKey(provider, io);
  return 0;
}

async function listProviderModels(
  provider: SetupProvider,
  region: Region | undefined,
  search: string,
  io: Io,
): Promise<number> {
  const baseUrl = modelsForProvider(provider, undefined, region).planner?.baseUrl;
  const { models, from, problem } = await listModels(
    { provider, ...(baseUrl === undefined ? {} : { baseUrl }) },
    { env: io.env, fetch: io.fetch, signal: io.signal, trust: cliEndpointTrust(io) },
  );
  if (problem !== undefined) io.err(problem);
  if (models.length === 0) return 1;
  if (from === "catalog") io.err(t`Listing models.dev's models instead; your account may not have them all.`);
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = models.filter(({ id, name }) => words.every((word) => `${id} ${name}`.toLowerCase().includes(word)));
  const width = Math.max(0, ...matches.map((model) => model.id.length));
  for (const { id, name } of matches) io.out(name === id ? id : `${id.padEnd(width)}  ${name}`);
  if (matches.length === 0) io.out(t`None of ${provider}'s ${models.length} models match "${search}".`);
  else io.out(t`Use one with "larkcode models ${provider} --model <id>".`);
  return 0;
}

/** "openai, google, …, ollama": every setup provider but Anthropic, for messages that name one as an example. */
export function otherSetupProviders(): string {
  return SetupProviderSchema.options.filter((p) => p !== "anthropic").join(", ");
}

/** "anthropic:claude-sonnet-5-5 for every role". */
function describeModels(models: Models): string {
  const ref = models.planner;
  return ref ? t`${ref.provider}:${ref.model} for every role` : t`none`;
}

/** Says how to add `provider`'s key when it's missing, and on a terminal offers to save it now. */
async function offerMissingKey(provider: SetupProvider, io: Io): Promise<void> {
  if (provider === "chatgpt") return offerChatGptSignIn(io);
  const name = providerKeyName(provider);
  if (name === undefined || hasProviderKey(provider, io.env)) return;
  const askSecret = io.askSecret;
  if (askSecret) {
    const key = await askSecret(
      t`Paste your ${name} to save it for every project (input is hidden), or press Enter to skip:`,
    );
    if (key.trim() !== "") {
      const store = new UserKeyStore(defaultKeysFile(io.env));
      await store.save(name, key);
      io.out(t`Saved ${name} in ${store.path}`);
      return;
    }
  }
  io.out(t`${name} isn't set yet. Save it with "larkcode keys set ${name}" before you start.`);
}

/** Says how to sign in to ChatGPT when no account is, and on a terminal offers to do it now. */
async function offerChatGptSignIn(io: Io): Promise<void> {
  if (await isChatGptSignedIn(io.env)) return;
  const answer = io.ask ? await io.ask(t`Sign in to ChatGPT in your browser now? [Y/n]`) : "n";
  if (/^(y(es)?)?$/i.test(answer.trim())) return signInToChatGpt(io, {});
  io.out(t`You aren't signed in to ChatGPT yet. Run "larkcode chatgpt signin" before you start.`);
}

/** The providers that can run now, in setup order: those with a key, and `chatgpt` when an account is signed in. */
function readyProviders(env: Io["env"], isSignedIn: boolean): SetupProvider[] {
  const withKeys = providersWithKeys(env);
  return SetupProviderSchema.options.filter((p) => withKeys.includes(p) || (p === "chatgpt" && isSignedIn));
}

async function askMode(ask: (question: string) => Promise<string>): Promise<Mode> {
  const options = ModeSchema.options;
  const answer = await askChoice(
    ask,
    t`How should LarkCode explain things?`,
    options.map((mode) => textOf(MODE_CHOICES[mode])),
  );
  return options[answer] ?? "learn";
}

/** Asks which provider to use, listing first those whose key is already set; Enter picks the first. */
async function askProvider(
  ask: (question: string) => Promise<string>,
  env: Io["env"],
  isSignedIn: boolean,
): Promise<SetupProvider | undefined> {
  const readyNow = readyProviders(env, isSignedIn);
  const ordered = [...readyNow, ...SetupProviderSchema.options.filter((p) => !readyNow.includes(p))];
  const labels = ordered.map((p) => {
    const ready = !readyNow.includes(p) ? "" : p === "chatgpt" ? t`, signed in` : t`, key found`;
    return `${textOf(PROVIDER_LABELS[p])}: ${DEFAULT_SETUP_MODELS[p]}${ready}`;
  });
  return ordered[await askChoice(ask, t`Which models should LarkCode use? (you can change them later)`, labels)];
}

/** Asks whether the account is on `provider`'s global or mainland-China platform; Enter picks global. */
async function askRegion(ask: (question: string) => Promise<string>, provider: SetupProvider): Promise<Region> {
  const labels = [
    t`Global (international platform)`,
    t`Mainland China (${PROVIDER_ENDPOINTS[provider]?.china ?? t`its China endpoint`})`,
  ];
  const answer = await askChoice(ask, t`Where is your ${textOf(PROVIDER_LABELS[provider])} account?`, labels);
  return answer === 1 ? "china" : "global";
}

/** Asks for one of `labels` by number and returns its index; Enter (or anything unrecognised) picks the first. */
async function askChoice(
  ask: (question: string) => Promise<string>,
  question: string,
  labels: readonly string[],
): Promise<number> {
  const listed = labels.map((label, i) => `  ${i + 1}) ${label}`).join("\n");
  const answer = Number.parseInt(await ask(t`${question}\n${listed}\nNumber [1]:`), 10);
  return Number.isInteger(answer) && answer >= 1 && answer <= labels.length ? answer - 1 : 0;
}

function parseProvider(value: string | undefined, model: string | undefined): SetupProvider | undefined {
  if (value === undefined) {
    if (model !== undefined) throw new LarkCodeError(providerRequiredMessage());
    return undefined;
  }
  const parsed = SetupProviderSchema.safeParse(value);
  if (!parsed.success) {
    throw new LarkCodeError(
      t`The provider must be one of ${SetupProviderSchema.options.join(", ")}. For an OpenAI-compatible server, set it up in Settings or with "larkcode config set models.all openai-compatible:<model>".`,
    );
  }
  if (model !== undefined && model.trim() === "") throw new LarkCodeError(t`--model can't be empty`);
  return parsed.data;
}

function providerRequiredMessage(got?: string): string {
  const prefix = got === undefined ? "" : t`${got} isn't a provider. `;
  return t`${prefix}Name a provider first: ${SetupProviderSchema.options.join(", ")} (--model picks one of its models, --region china its mainland-China endpoint).`;
}

/** `--region`: `global` (the default) or `china`, for a provider that has a mainland-China endpoint. */
function parseRegion(value: string | undefined, provider: SetupProvider | undefined): Region | undefined {
  if (value === undefined) return undefined;
  const parsed = RegionSchema.safeParse(value);
  if (!parsed.success) throw new LarkCodeError(t`--region must be one of ${RegionSchema.options.join(", ")}`);
  if (!provider) throw new LarkCodeError(providerRequiredMessage());
  const regions = providerRegions(provider);
  if (parsed.data === "china" && !regions.includes("china")) {
    const withChina = SetupProviderSchema.options.filter((p) => providerRegions(p).includes("china"));
    throw new LarkCodeError(
      t`${provider} has one endpoint for everyone. --region china works with ${withChina.join(", ")}.`,
    );
  }
  return parsed.data;
}

function parseMode(value: string | undefined): Mode | undefined {
  if (value === undefined) return undefined;
  const parsed = ModeSchema.safeParse(value);
  if (!parsed.success) throw new LarkCodeError(t`--mode must be one of ${ModeSchema.options.join(", ")}`);
  return parsed.data;
}
