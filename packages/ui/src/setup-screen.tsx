import { type Message, msg, t, textOf } from "@larkcode/i18n";
import type { ApiKeysView, ChatGptStatusView } from "@larkcode/rpc";
import {
  DEFAULT_API_KEY_ENV,
  DEFAULT_SETUP_MODELS,
  type Mode,
  ModeSchema,
  providerRegions,
  type SetupProvider,
  SetupProviderSchema,
} from "@larkcode/schema";
import { useEffect, useState } from "react";
import { rich } from "./rich.js";
import { useSessionContext } from "./session-context.js";

const MODE_DESCRIPTIONS: Readonly<Record<Mode, Message>> = {
  learn: msg("Learn: deep explanations of every chunk."),
  pro: msg("Pro: short why-notes and fast approvals."),
  custom: msg("Custom: start from the defaults and tune them in Settings."),
};

const PROVIDER_NAMES: Readonly<Record<SetupProvider, Message>> = {
  anthropic: msg("Anthropic (Claude)"),
  openai: msg("OpenAI"),
  chatgpt: msg("ChatGPT plan (sign in, no key)"),
  google: msg("Google (Gemini)"),
  deepseek: msg("DeepSeek"),
  qwen: msg("Qwen (Alibaba Cloud)"),
  "alibaba-token-plan": msg("Alibaba Token Plan (subscription)"),
  kimi: msg("Kimi (Moonshot AI)"),
  glm: msg("GLM (Z.ai / Zhipu)"),
  minimax: msg("MiniMax"),
  ollama: msg("Ollama (local models)"),
};

/** Whether `provider` can run with the keys and the ChatGPT sign-in the app knows about. */
export function hasKeyFor(
  provider: SetupProvider,
  keys: ApiKeysView | undefined,
  chatGpt: ChatGptStatusView | undefined,
): boolean {
  if (provider === "chatgpt") return chatGpt?.isSignedIn === true;
  const name = DEFAULT_API_KEY_ENV[provider];
  if (name === undefined) return true;
  const status = keys?.keys.find((key) => key.name === name);
  return status !== undefined && (status.saved || status.inEnvironment || status.inKeysFile);
}

type Props = {
  projectName: string;
  onOpenApiKeys: () => void;
  /** Changes when the API keys dialog closes, so the key list is read again. */
  keysVersion: number;
};

/** Shown for a folder without LarkCode's state: set LarkCode up in it (mode and models), or pick another folder. */
export function SetupScreen({ projectName, onOpenApiKeys, keysVersion }: Props) {
  const { state, controls } = useSessionContext();
  const [mode, setMode] = useState<Mode>("learn");
  const [pickedProvider, setPickedProvider] = useState<SetupProvider | undefined>(undefined);
  const [keys, setKeys] = useState<ApiKeysView | undefined>(undefined);
  const [chatGpt, setChatGpt] = useState<ChatGptStatusView | undefined>(undefined);
  const [isChina, setIsChina] = useState(false);
  const isBusy = state.busy !== undefined;

  // Read which keys and sign-in exist when the screen opens and after the API keys dialog closes (`controls` changes every render).
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => {
    let isCurrent = true;
    void controls.request("app.listApiKeys", {}).then((loaded) => {
      if (isCurrent && loaded) setKeys(loaded);
    });
    void controls.request("app.chatGptStatus", {}).then((loaded) => {
      if (isCurrent && loaded) setChatGpt(loaded);
    });
    return () => {
      isCurrent = false;
    };
  }, [keysVersion]);

  const keyed = SetupProviderSchema.options.filter((p) => p !== "ollama" && hasKeyFor(p, keys, chatGpt));
  const provider = pickedProvider ?? keyed[0] ?? "anthropic";
  const missingKey = hasKeyFor(provider, keys, chatGpt) ? undefined : DEFAULT_API_KEY_ENV[provider];
  const hasChinaRegion = providerRegions(provider).includes("china");
  const region = hasChinaRegion && isChina ? "china" : undefined;

  return (
    <main className="start">
      <h1>{projectName}</h1>
      <p>{t`LarkCode isn't set up in this folder yet. Setting it up creates a git repository if there isn't one, and .gitignore rules that keep .env files and node_modules/ out of your commits. LarkCode's own files stay outside your project.`}</p>
      <fieldset>
        <legend>{t`How should LarkCode explain things?`}</legend>
        {ModeSchema.options.map((option) => (
          <label key={option} className="radio">
            <input type="radio" name="mode" value={option} checked={mode === option} onChange={() => setMode(option)} />
            {textOf(MODE_DESCRIPTIONS[option])}
          </label>
        ))}
      </fieldset>
      <fieldset>
        <legend>{t`Which models should it use?`}</legend>
        {SetupProviderSchema.options.map((option) => (
          <label key={option} className="radio">
            <input
              type="radio"
              name="provider"
              value={option}
              checked={provider === option}
              onChange={() => setPickedProvider(option)}
            />
            {textOf(PROVIDER_NAMES[option])}: {DEFAULT_SETUP_MODELS[option]}
            {keyed.includes(option) ? (
              <span className="muted"> ({option === "chatgpt" ? t`signed in` : t`key found`})</span>
            ) : null}
          </label>
        ))}
        {hasChinaRegion ? (
          <label className="radio">
            <input type="checkbox" checked={isChina} onChange={(event) => setIsChina(event.target.checked)} />
            {t`My ${textOf(PROVIDER_NAMES[provider])} account is on the mainland-China platform`}
          </label>
        ) : null}
        <p className="muted">{t`Every role starts on this model; change any of them later in Settings.`}</p>
      </fieldset>
      {missingKey ? (
        <p role="note">{rich`Add your ${missingKey} before you ask for an HLD. ${<button type="button" onClick={onOpenApiKeys}>{t`API keys…`}</button>}`}</p>
      ) : null}
      {provider === "chatgpt" && chatGpt?.isSignedIn === false ? (
        <p role="note">{rich`Sign in to ChatGPT (Plus or Pro) before you ask for an HLD. ${<button type="button" onClick={onOpenApiKeys}>{t`Sign in…`}</button>}`}</p>
      ) : null}
      <div className="actions">
        <button
          type="button"
          className="primary"
          disabled={isBusy}
          onClick={() =>
            void controls.run(t`Setting up LarkCode`, "session.init", { mode, provider, ...(region ? { region } : {}) })
          }
        >{t`Set up LarkCode here`}</button>
        <button
          type="button"
          disabled={isBusy}
          onClick={() => void controls.chooseProject({ inThisWindow: true })}
        >{t`Open a different folder…`}</button>
      </div>
    </main>
  );
}
