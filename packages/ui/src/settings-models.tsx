import type { MethodParams, ModelCheckView, ModelListView } from "@larkcode/rpc";
import {
  DEFAULT_SETUP_MODELS,
  PROVIDER_ENDPOINTS,
  type ProviderKind,
  ProviderKindSchema,
  providerRegions,
  type Region,
  type Role,
  RoleSchema,
  type SetupProvider,
  SetupProviderSchema,
  ThinkingEffortSchema,
} from "@larkcode/schema";
import { useRef, useState } from "react";
import { SelectField, TextField } from "./form-fields.js";
import { ModelField } from "./model-field.js";
import { useSessionContext } from "./session-context.js";
import {
  type FieldErrors,
  isProviderChoice,
  type ModelFields,
  modelsForEveryRole,
  withProvider,
} from "./settings-form.js";

const ROLE_HINTS: Readonly<Record<Role, string>> = {
  planner: "Writes the High Level Design (HLD). Use your strongest model.",
  chunker: "Writes the Low Level Design (LLD) and each chunk's code. Use a strong coding model.",
  explainer: "Explains each chunk and suggests manual tests.",
  reconciler: "Reviews your own edits.",
  quizmaster: "Writes and grades quizzes.",
};

const PROVIDER_LABELS: Readonly<Record<ModelFields["provider"], string>> = {
  "": "Not set",
  anthropic: "Anthropic",
  openai: "OpenAI",
  chatgpt: "ChatGPT plan",
  google: "Google",
  deepseek: "DeepSeek",
  qwen: "Qwen (Alibaba Cloud)",
  "alibaba-token-plan": "Alibaba Token Plan",
  kimi: "Kimi (Moonshot AI)",
  glm: "GLM (Z.ai / Zhipu)",
  minimax: "MiniMax",
  ollama: "Ollama (local)",
  "openai-compatible": "OpenAI-compatible",
};

type Props = {
  models: Record<Role, ModelFields>;
  errors: FieldErrors;
  /** True when the models in the form differ from the saved ones, so a test would not test what is shown. */
  hasUnsavedModels: boolean;
  onChange: (models: Record<Role, ModelFields>) => void;
  /** The model name typed for every role, not used until the user applies it. */
  everyRoleModel: string;
  onEveryRoleModelChange: (model: string) => void;
};

/**
 * The Models part of the Settings dialog: a quick way to put every role on one provider's model (as `larkcode models`
 * does), each role's model, and a test of the saved models (as `larkcode check-models` does).
 */
export function ModelsSection(props: Props) {
  const { models, errors, hasUnsavedModels, onChange, everyRoleModel, onEveryRoleModelChange } = props;
  const update = (role: Role, fields: ModelFields) => onChange({ ...models, [role]: fields });
  const copyToEveryRole = (role: Role) => onChange(sameForEveryRole(models[role]));
  const loadModels = useModelLists();
  return (
    <fieldset>
      <legend>Models</legend>
      <p className="muted">
        API keys and your ChatGPT sign-in are set in API keys…, never here. A custom base URL asks for your OK before it
        receives a key.
      </p>
      <EveryRoleRow
        loadModels={loadModels}
        model={everyRoleModel}
        onModelChange={onEveryRoleModelChange}
        onApply={(provider, model, region) => onChange(modelsForEveryRole(provider, model, region))}
      />
      {RoleSchema.options.map((role) => (
        <ModelRow
          key={role}
          role={role}
          fields={models[role]}
          loadModels={loadModels}
          errors={errors}
          onChange={(fields) => update(role, fields)}
          onUseForEveryRole={() => copyToEveryRole(role)}
        />
      ))}
      <ModelTest hasUnsavedModels={hasUnsavedModels} />
    </fieldset>
  );
}

/** Whose models to list: a model entry as typed, without the model. */
type ModelSource = MethodParams<"session.listModels">;

function toModelSource(provider: ProviderKind, baseUrl = "", apiKeyEnv = ""): ModelSource {
  return {
    provider,
    ...(baseUrl.trim() === "" ? {} : { baseUrl: baseUrl.trim() }),
    ...(apiKeyEnv.trim() === "" ? {} : { apiKeyEnv: apiKeyEnv.trim() }),
  };
}

type LoadModels = (source: ModelSource) => Promise<ModelListView>;

/**
 * Lists a provider's models, asking for each list once while the dialog is open: the roles mostly share a provider.
 * Lists that couldn't be read are asked for again, since the user may have started the server or added the key.
 */
function useModelLists(): LoadModels {
  const { controls } = useSessionContext();
  const lists = useRef(new Map<string, Promise<ModelListView>>());
  return (source) => {
    const key = JSON.stringify(source);
    const known = lists.current.get(key);
    if (known) return known;
    const loading = controls.read("session.listModels", source);
    lists.current.set(key, loading);
    const forget = () => lists.current.delete(key);
    loading.then((list) => list.problem !== null && forget(), forget);
    return loading;
  };
}

function sameForEveryRole(fields: ModelFields): Record<Role, ModelFields> {
  return { planner: fields, chunker: fields, explainer: fields, reconciler: fields, quizmaster: fields };
}

const REGION_LABELS: Readonly<Record<Region, string>> = {
  global: "Global (international)",
  china: "Mainland China",
};

/**
 * Puts every role on one setup provider's model: its default unless the user types another. Providers with a
 * mainland-China service also ask which region the account is in.
 */
function EveryRoleRow({
  loadModels,
  model,
  onModelChange,
  onApply,
}: {
  loadModels: LoadModels;
  model: string;
  onModelChange: (model: string) => void;
  onApply: (provider: SetupProvider, model: string, region: Region) => void;
}) {
  const [provider, setProvider] = useState<SetupProvider>("anthropic");
  const [region, setRegion] = useState<Region>("global");
  const regions = providerRegions(provider);
  const chosenRegion = regions.includes(region) ? region : "global";
  const source = toModelSource(provider, chosenRegion === "global" ? "" : PROVIDER_ENDPOINTS[provider]?.[chosenRegion]);
  return (
    <section className="model-row" aria-label="every role">
      <h3>
        Every role <span className="muted">Start every role on one provider's model, then fine-tune below.</span>
      </h3>
      <div className="settings-grid">
        <SelectField
          label="Provider for every role"
          value={provider}
          options={SetupProviderSchema.options}
          labels={PROVIDER_LABELS}
          onChange={(value) => {
            const parsed = SetupProviderSchema.safeParse(value);
            if (parsed.success) setProvider(parsed.data);
          }}
        />
        <ModelField
          label="Model for every role"
          value={model}
          placeholder={DEFAULT_SETUP_MODELS[provider]}
          source={JSON.stringify(source)}
          loadModels={() => loadModels(source)}
          onChange={onModelChange}
        />
        {regions.length > 1 ? (
          <SelectField
            label="Region"
            value={region}
            options={regions}
            labels={REGION_LABELS}
            onChange={(value) => {
              const parsed = regions.find((r) => r === value);
              if (parsed) setRegion(parsed);
            }}
          />
        ) : null}
      </div>
      <button type="button" className="link-button" onClick={() => onApply(provider, model, chosenRegion)}>
        Use for every role
      </button>
    </section>
  );
}

const EFFORT_LABELS: Readonly<Record<string, string>> = {
  "": "automatic",
  low: "low: quick and cheap",
  medium: "medium",
  high: "high: slower, more careful",
  max: "max: slowest, costs most",
};

type ModelRowProps = {
  role: Role;
  fields: ModelFields;
  loadModels: LoadModels;
  errors: FieldErrors;
  onChange: (fields: ModelFields) => void;
  onUseForEveryRole: () => void;
};

function ModelRow({ role, fields, loadModels, errors, onChange, onUseForEveryRole }: ModelRowProps) {
  const key = `models.${role}`;
  const isSet = fields.provider !== "";
  // A ChatGPT plan model has no endpoint, key or output limit to set.
  const isChatGpt = fields.provider === "chatgpt";
  // The field is disabled without a provider, so its list is never asked for.
  const source = toModelSource(fields.provider || "anthropic", fields.baseUrl, fields.apiKeyEnv);
  const change = (changes: Partial<ModelFields>) => onChange({ ...fields, ...changes });
  return (
    <section className="model-row" aria-label={`${role} model`}>
      <h3>
        {role} <span className="muted">{ROLE_HINTS[role]}</span>
      </h3>
      <div className="settings-grid">
        <SelectField
          label="Provider"
          value={fields.provider}
          options={["", ...ProviderKindSchema.options]}
          labels={PROVIDER_LABELS}
          onChange={(value) => {
            if (isProviderChoice(value)) onChange(withProvider(fields, value));
          }}
        />
        <ModelField
          label="Model name"
          value={fields.model}
          disabled={!isSet}
          placeholder="such as claude-sonnet-5-5"
          source={JSON.stringify(source)}
          loadModels={() => loadModels(source)}
          error={errors[`${key}.model`]}
          onChange={(model) => change({ model })}
        />
        {isChatGpt ? null : (
          <TextField
            label="Base URL"
            value={fields.baseUrl}
            disabled={!isSet}
            placeholder={baseUrlPlaceholder(fields.provider)}
            error={errors[`${key}.baseUrl`]}
            onChange={(baseUrl) => change({ baseUrl })}
          />
        )}
      </div>
      {isSet ? (
        <details>
          <summary>More options</summary>
          <div className="settings-grid">
            {isChatGpt ? null : (
              <TextField
                label="API key variable"
                value={fields.apiKeyEnv}
                placeholder="provider's default"
                error={errors[`${key}.apiKeyEnv`]}
                onChange={(apiKeyEnv) => change({ apiKeyEnv })}
              />
            )}
            <TextField
              label="Context window (tokens)"
              value={fields.maxContext}
              inputMode="numeric"
              placeholder="what the provider lists"
              error={errors[`${key}.maxContext`]}
              onChange={(maxContext) => change({ maxContext })}
            />
            {isChatGpt ? null : (
              <TextField
                label="Output limit (tokens)"
                value={fields.maxOutputTokens}
                inputMode="numeric"
                placeholder="provider's default"
                error={errors[`${key}.maxOutputTokens`]}
                onChange={(maxOutputTokens) => change({ maxOutputTokens })}
              />
            )}
            <SelectField
              label="Thinking effort"
              value={fields.effort}
              options={["", ...ThinkingEffortSchema.options]}
              labels={EFFORT_LABELS}
              onChange={(effort) => change({ effort: ThinkingEffortSchema.safeParse(effort).data ?? "" })}
            />
          </div>
        </details>
      ) : null}
      <button type="button" className="link-button" onClick={onUseForEveryRole}>
        Use this model for every role
      </button>
    </section>
  );
}

/** Sends a sample planner prompt to each saved model and lists which ones passed. */
function ModelTest({ hasUnsavedModels }: { hasUnsavedModels: boolean }) {
  const { state, controls } = useSessionContext();
  const [results, setResults] = useState<ModelCheckView[] | undefined>(undefined);
  const [hasFailed, setFailed] = useState(false);
  const test = async () => {
    const tested = await controls.checkModels();
    setResults(tested);
    setFailed(tested === undefined);
  };
  return (
    <section className="model-test" aria-label="model test">
      <button type="button" onClick={() => void test()} disabled={state.busy !== undefined || hasUnsavedModels}>
        Test saved models
      </button>{" "}
      <span className="muted">
        {hasUnsavedModels
          ? "Save first to test the models as changed."
          : "Sends a small sample prompt to each model, using your API keys."}
      </span>
      {hasFailed && state.error ? (
        <p role="alert" className="error-text">
          {state.error}
        </p>
      ) : null}
      {results ? (
        <ul className="model-test-results">
          {results.map((result) => (
            <li key={result.model} className={result.passed ? "passed" : "failed"}>
              <strong>
                {result.passed ? "Passed" : "Failed"}: {result.model}
              </strong>{" "}
              <span className="muted">({result.roles.join(", ")})</span>
              {result.details.map((detail) => (
                <div key={detail}>{detail}</div>
              ))}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** What an empty Base URL means for `provider`: required, its own global endpoint, or simply optional. */
function baseUrlPlaceholder(provider: ModelFields["provider"]): string {
  if (provider === "openai-compatible") return "required";
  const global = provider === "" ? undefined : PROVIDER_ENDPOINTS[provider]?.global;
  return global ? `optional (default ${global})` : "optional";
}
