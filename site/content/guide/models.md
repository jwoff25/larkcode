# Models and providers

LarkCode uses models in five roles: the **planner** (spec, answer key and plan), the **chunker** (writes each chunk),
the **explainer**, the **reconciler** (reviews your edits and re-plans) and the **quizmaster**. Each role can use a
different model: a strong model for the planner and reconciler, a cheaper or local one for the explainer and quiz.

`stepwise init` (or the app's setup screen) starts every role on one provider's default model:

| Provider    | Default model       |
| ----------- | ------------------- |
| `anthropic` | `claude-sonnet-5-5` |
| `openai`    | `gpt-5.5`           |
| `google`    | `gemini-3.5-flash`  |
| `ollama`    | `qwen3`             |

Switch every role at once with `stepwise models <provider> [--model <id>]` (or **Use for every role** in the app's
**Settings…**). To mix models, set each role with `stepwise config set models.<role> <provider>:<model>`, in
**Settings…**, or under `models` in `.harness/config.json`. Every role needs one (the same model may appear several
times).

```json
"models": {
  "planner": { "provider": "anthropic", "model": "claude-sonnet-4-5" },
  "chunker": { "provider": "openai", "model": "gpt-4.1" },
  "reconciler": { "provider": "google", "model": "gemini-2.5-pro" },
  "explainer": { "provider": "ollama", "model": "qwen3" },
  "quizmaster": { "provider": "openai-compatible", "model": "llama3.1", "baseUrl": "http://localhost:1234/v1" }
}
```

Then run `stepwise check-models` (or **Test saved models** in **Settings…**) to send each model a small planner-style
prompt and check its reply.

## Provider capabilities

<!-- Kept in step with the code by site/capability-table.test.ts. -->

| Provider            | API key variable               | Default context | Structured output | Endpoint                                   |
| ------------------- | ------------------------------ | --------------- | ----------------- | ------------------------------------------ |
| `anthropic`         | `ANTHROPIC_API_KEY`            | 200,000         | native            | Anthropic API (or `baseUrl`)               |
| `openai`            | `OPENAI_API_KEY`               | 128,000         | native            | OpenAI Chat Completions (or `baseUrl`)     |
| `google`            | `GOOGLE_GENERATIVE_AI_API_KEY` | 1,000,000       | json-mode         | Gemini API (or `baseUrl`)                  |
| `ollama`            | none                           | 8,192           | json-mode         | `http://localhost:11434/v1` (or `baseUrl`) |
| `openai-compatible` | none                           | 8,192           | json-mode         | `baseUrl` (required)                       |

- **Structured output.** _native_ sends the output's JSON Schema to the API; _json-mode_ asks for JSON and puts the
  schema in the prompt. Either way LarkCode validates every reply and, when it doesn't fit, tells the model what was
  wrong and asks again (up to 3 attempts). Weaker models fail loudly instead of drifting quietly.
- **Gemini** uses JSON mode because its response schemas accept only part of JSON Schema.
- **Ollama** uses its OpenAI-style endpoint. Its own default context window is small: raise the model's `num_ctx` and
  set `maxContext` to match for bigger projects.
- **`openai-compatible`** covers LM Studio, vLLM, OpenRouter and similar servers.

## Model entry fields

| Field             | Meaning                                                                                        |
| ----------------- | ---------------------------------------------------------------------------------------------- |
| `provider`        | One of the providers above                                                                     |
| `model`           | The model's id at that provider                                                                |
| `baseUrl`         | Another endpoint, such as a proxy; must not contain a username or password                     |
| `apiKeyEnv`       | Read the key from this variable instead of the default (local servers: adds a key)             |
| `maxContext`      | The model's context window, in tokens                                                          |
| `maxOutputTokens` | The reply limit; set it for Claude models newer than LarkCode knows, which otherwise get 4,096 |

API keys come from environment variables or, in the desktop app, from keys saved under **API keys…**. They are never
written to `.harness/`, which you may commit.

A `baseUrl` that would receive an API key is checked before the first request: LarkCode asks whether to allow that key
and endpoint, and remembers a yes in `trusted-endpoints.json` in your config folder (`~/.config/larkcode` on macOS and
Linux, `%APPDATA%\LarkCode` on Windows, or `$LARKCODE_CONFIG_DIR`). A cloned project can't allow its own endpoint.
Run `stepwise trust` to allow a project's endpoints ahead of time, for example before running LarkCode from a script.

## Which models work for which role

The plan is to publish a table of which models pass LarkCode's evaluation scenarios in each role, produced by the
eval suite. Until then, as a rule of thumb: the planner and reconciler need a strong model with a large context window;
the explainer and quizmaster run well on small and local models. `stepwise check-models` tells you whether a model can
produce valid output at all.
