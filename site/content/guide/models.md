# Models and providers

LarkCode uses models in five roles: the **planner** (spec, answer key and plan), the **chunker** (writes each chunk),
the **explainer**, the **reconciler** (reviews your edits and re-plans) and the **quizmaster**. Each role can use a
different model: strong models for the planner, chunker and reconciler, a cheaper or local one for the explainer and quiz.

`larkcode init` (or the app's setup screen) starts every role on one provider's default model:

| Provider             | Default model       |
| -------------------- | ------------------- |
| `anthropic`          | `claude-sonnet-5-5` |
| `openai`             | `gpt-5.5`           |
| `chatgpt`            | `gpt-6.2-sol`       |
| `google`             | `gemini-3.5-flash`  |
| `deepseek`           | `deepseek-v4-pro`   |
| `qwen`               | `qwen3.8-max`       |
| `alibaba-token-plan` | `qwen3.8-max`       |
| `kimi`               | `kimi-k3.1-pro`     |
| `glm`                | `glm-5.4`           |
| `minimax`            | `MiniMax-M3`        |
| `ollama`             | `qwen3`             |

Switch every role at once with `larkcode models <provider> [--model <id>]` (or **Use for every role** in the app's
**Settings…**). To mix models, set each role with `larkcode config set models.<role> <provider>:<model>`, in
**Settings…**, or under `models` in `config.json`. Every role needs one (the same model may appear several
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

In **Settings…**, click a model name to choose from the provider's current models, and type to search them.
`larkcode models <provider> --list [--search <text>]` prints the same list. It is the provider's own list for your key
or sign-in (for Ollama and OpenAI-compatible servers, the models the server has). When that can't be read, such as
before you add a key, LarkCode shows the provider's models from the public [models.dev](https://models.dev) database,
which your account may not all have; your key is never sent there. A model that isn't listed can still be typed.

Then run `larkcode check-models` (or **Test saved models** in **Settings…**) to send each model a small planner-style
prompt and check its reply.

## Provider capabilities

<!-- Kept in step with the code by site/capability-table.test.ts. -->

| Provider             | API key variable               | Default context | Structured output | Endpoint                                   |
| -------------------- | ------------------------------ | --------------- | ----------------- | ------------------------------------------ |
| `anthropic`          | `ANTHROPIC_API_KEY`            | 200,000         | native            | Anthropic API (or `baseUrl`)               |
| `openai`             | `OPENAI_API_KEY`               | 128,000         | native            | OpenAI Chat Completions (or `baseUrl`)     |
| `chatgpt`            | none                           | 272,000         | native            | OpenAI Responses API, on your ChatGPT plan |
| `google`             | `GOOGLE_GENERATIVE_AI_API_KEY` | 1,000,000       | json-mode         | Gemini API (or `baseUrl`)                  |
| `deepseek`           | `DEEPSEEK_API_KEY`             | 1,000,000       | json-mode         | DeepSeek API (or `baseUrl`)                |
| `qwen`               | `DASHSCOPE_API_KEY`            | 128,000         | json-mode         | Model Studio, global or China region       |
| `alibaba-token-plan` | `ALIBABA_TOKEN_PLAN_API_KEY`   | 128,000         | json-mode         | Model Studio Token Plan (Singapore)        |
| `kimi`               | `MOONSHOT_API_KEY`             | 256,000         | json-mode         | Moonshot AI, global or China region        |
| `glm`                | `ZAI_API_KEY`                  | 200,000         | json-mode         | Z.ai (global) or BigModel (China)          |
| `minimax`            | `MINIMAX_API_KEY`              | 200,000         | prompt            | MiniMax, global or China region            |
| `ollama`             | none                           | 8,192           | json-mode         | `http://localhost:11434/v1` (or `baseUrl`) |
| `openai-compatible`  | none                           | 8,192           | json-mode         | `baseUrl` (required)                       |

- **Structured output.** _native_ sends the output's JSON Schema to the API; _json-mode_ asks for JSON and puts the
  schema in the prompt. Either way LarkCode validates every reply and, when it doesn't fit, tells the model what was
  wrong and asks again (up to 3 attempts). Weaker models fail loudly instead of drifting quietly.
  _prompt_ asks for JSON in the prompt only, for an API that documents no JSON setting.
- **ChatGPT plan.** `chatgpt` runs OpenAI's models on your ChatGPT Plus or Pro plan, the one Codex uses, instead of
  an API key. See [Use your ChatGPT plan](#use-your-chatgpt-plan).
- **Gemini** uses JSON mode because its response schemas accept only part of JSON Schema.
- **Chinese model makers.** DeepSeek, Qwen (Alibaba Cloud Model Studio, formerly DashScope), Kimi (Moonshot AI), GLM
  (Z.ai, and Zhipu's BigModel in China) and MiniMax each have their own provider: pick one in `larkcode init`, the
  setup screen or **Settings…**, and save its key with `larkcode keys set deepseek` (or `qwen`, `kimi`, `glm`,
  `minimax`). Their thinking models reason before they answer, so a reply can take minutes. LarkCode streams every reply and
  only gives up after 180 seconds with nothing received (or 30 minutes in all). Qwen models (including the Token
  Plan) get an 8,192-token thinking budget (set `thinkingBudget` on a role to change it) and, unless
  `maxOutputTokens` is set, a 32,768-token reply limit, so a long or looping chain of thought can't run on.
- **Models that think too long.** LarkCode counts how much a model thinks and stops one that goes far past what its
  `effort` allows, then asks it to answer from what it thought so far: with thinking off where the model can do that,
  and at its lowest effort otherwise. This covers DeepSeek, Qwen, Kimi, GLM, MiniMax, Ollama and OpenAI-compatible
  servers. Claude, OpenAI and Gemini models pace themselves, so they are never stopped, on OpenRouter either.
- **Alibaba Token Plan.** Model Studio's Token Plan subscription (Personal edition, `sk-sp-…` keys) is its own
  provider, `alibaba-token-plan`, because its keys work only on its own endpoint
  (`https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1`) and pay-as-you-go keys don't work there.
  Save the key with `larkcode keys set alibaba-token-plan` and pick it in `larkcode init`, `larkcode models
  alibaba-token-plan` or **Settings…**. The plan serves Qwen, DeepSeek (`deepseek-v4-pro`) and GLM (`glm-5.3`)
  models; set any of them with `--model`. Alibaba allows it only for interactive use in coding tools such as
  LarkCode, not for scripts or app backends. The Team edition (Beijing) shows its endpoint in the Model Studio
  console: set it as `baseUrl` and LarkCode asks once before sending it your key.
- **Mainland-China accounts.** Qwen, Kimi, GLM and MiniMax run a separate platform in mainland China, with its own
  accounts and keys (a key from one region fails on the other). Use `--region china` with `larkcode init` or
  `larkcode models`, or pick **Region: Mainland China** under **Every role** in **Settings…**. That sets `baseUrl` to
  the provider's China endpoint, which needs no trust prompt:

  | Provider  | Global endpoint (default)                                | China endpoint                                      |
  | --------- | -------------------------------------------------------- | --------------------------------------------------- |
  | `qwen`    | `https://dashscope-intl.aliyuncs.com/compatible-mode/v1` | `https://dashscope.aliyuncs.com/compatible-mode/v1` |
  | `kimi`    | `https://api.moonshot.ai/v1`                             | `https://api.moonshot.cn/v1`                        |
  | `glm`     | `https://api.z.ai/api/paas/v4`                           | `https://open.bigmodel.cn/api/paas/v4`              |
  | `minimax` | `https://api.minimax.io/v1`                              | `https://api.minimax.cn/v1`                         |

  Alibaba also serves Model Studio from per-workspace hosts (US, Germany, Japan and others); set one as `baseUrl` and
  LarkCode asks once before sending it your key. A BigModel key in another variable works too: set `apiKeyEnv`.
- **Ollama** uses its OpenAI-style endpoint. Its own default context window is small: raise the model's `num_ctx` and
  set `maxContext` to match for bigger projects.
- **`openai-compatible`** covers LM Studio, vLLM, OpenRouter and similar servers.

## Use your ChatGPT plan

If you pay for ChatGPT Plus or Pro, LarkCode can use that plan through OpenAI's
[Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source) for open-source apps:

1. Under **API keys…**, choose **Continue with ChatGPT** (or run `larkcode chatgpt signin`). Your browser opens
   OpenAI's sign-in page. Sign in, and allow LarkCode to use your plan.
2. Put a project on it: pick **ChatGPT plan** in the setup screen or in **Settings…**, or run
   `larkcode models chatgpt`.

The sign-in works in the app and on the command line. `larkcode chatgpt models` lists the models your plan has, and
**Settings…** suggests them; choose one with `larkcode models chatgpt --model <id>`.

- **Limits.** What LarkCode uses counts toward the same limits as Codex. See it, and cap what LarkCode may use, under
  [Usage in ChatGPT's settings](https://chatgpt.com/settings/usage). At the limit LarkCode stops with a message; try
  again later or choose another provider.
- **If the sign-in is refused.** ChatGPT sometimes refuses the first try (`invalid_grant`). LarkCode then sends you
  through its page once more by itself, so allow it again. If that fails too, check that your plan is Plus or Pro, then
  sign out of chatgpt.com in your browser and start over.
- **Separate from the Codex CLI.** LarkCode makes its own connection and never reads or changes the Codex CLI's login.
- **Where it is kept.** The sign-in is in `chatgpt.json` in your config folder, readable only by you, outside every
  project. It goes only to OpenAI, so a `chatgpt` model takes no `baseUrl`, `apiKeyEnv` or `maxOutputTokens`.
- **Signing out.** Choose **Sign out** (or run `larkcode chatgpt signout`). To remove the connection altogether,
  disconnect LarkCode in ChatGPT under **Settings › Security and login**.

**Claude needs an API key.** Anthropic doesn't let other apps
[offer Claude.ai login or run on Pro and Max plans](https://code.claude.com/docs/en/legal-and-compliance).

## Model entry fields

| Field             | Meaning                                                                                        |
| ----------------- | ---------------------------------------------------------------------------------------------- |
| `provider`        | One of the providers above                                                                     |
| `model`           | The model's id at that provider                                                                |
| `baseUrl`         | Another endpoint, such as a proxy; must not contain a username or password                     |
| `apiKeyEnv`       | Read the key from this variable instead of the default (local servers: adds a key)             |
| `maxContext`      | The model's context window, in tokens; leave it out to use what the provider lists             |
| `maxOutputTokens` | The reply limit; set it for Claude models newer than LarkCode knows, which otherwise get 4,096 |
| `effort`          | How hard the model thinks: `low`, `medium`, `high` or `max` (see below)                        |
| `thinkingBudget`  | Qwen and Token Plan only: the most tokens the model may think per reply (default 8,192)        |
| `thinking`        | Not for Claude, OpenAI, ChatGPT and Gemini: `false` thinks as little as possible (see below)   |

`effort` can be set for each role, so the planner can think hard while the explainer answers quickly. LarkCode sends it
the way each provider expects, at the nearest level the model has. Left out, the model decides. On
models that don't pace themselves it also sets how much thinking LarkCode counts on per reply: 2,048 tokens for `low`,
8,192 for `medium`, 16,384 for `high` and 32,768 for `max`. Left out, that is `medium` for DeepSeek, Alibaba and Ollama
and `high` for Kimi, GLM, MiniMax and OpenAI-compatible servers. LarkCode stops a model somewhat past that, later the
longer the prompt. Models without a
thinking setting ignore it, and a local or OpenAI-compatible server that doesn't know it may refuse the request: leave
it out there.

On every model that doesn't pace itself, the explainer and quizmaster roles think only if their entry sets `thinking: true`,
an `effort` or, on Qwen, a `thinkingBudget`: they write prose and questions about code that is already written, and their thinking was most of
their output tokens.

## Models that can use tools

A chunker model that can call tools works on each chunk step by step: it searches and reads the project, makes its
changes on a copy, builds and tests them, and fixes what fails until it is done. All of LarkCode's providers support
this, for the models that do. A model that doesn't, or that gets nowhere this way, writes the chunk in one answer
instead, and LarkCode runs the checks and sends back what fails; the chat says when that happens. Models with a context
window under 32,000 tokens always work that way. Turn it off with `larkcode config set chunks.loop off`.

Every step sends the conversation so far again, which is cheap while the provider's prompt cache serves the repeated
part. When a chunk has used 500,000 input tokens at full price, LarkCode says so and has the model finish in one go
instead. Models on your own computer have no such limit.

## Context windows

The ring beside the chat box shows how much of the model's context window your last message took. Open it for the
numbers of every role; `larkcode usage` prints them too. LarkCode compares each request with the model's `maxContext`
and makes it fit:

- **Conversation.** Once the task's chat takes more than its share (15% of the room, at most 24,000 tokens, and up to 60,000 on a model with a larger window), the
  model writes a summary of the older messages, which goes out in their place. The messages stay in the chat for you.
  `/compact` in the chat box does it right away (`/compact keep the API names` says what matters most), and `/clear`
  has the model forget the conversation without touching the task.
- **Project files.** A small project (up to about 12,000 tokens) is sent whole. From a larger one, LarkCode sends the
  list of files and the contents of only those that matter to your request: the ones you or the chunk name, the ones that
  share its words, and the files those load or are loaded by, up to about 30,000 tokens. The model looks up any other
  file when it needs it. Above a 128,000-token window these limits grow with it, up to four times on a window of
  512,000 or more.
- **Designs.** An HLD or LLD that still doesn't fit is summarized for that request. The design itself doesn't change.

- **Screen mocks.** The mocks a chunk builds always go in whole, because the design is followed from their code. The
  project's files give way to them first. Only mocks the chunk doesn't build can be left out, and the chat says so.

LarkCode takes each model's window from its provider's list of models, or from the public models.dev list when the
provider doesn't say, and remembers it for a week in `model-windows.json` in your LarkCode folder. A `maxContext` you
set always wins. Ollama isn't asked, since its window depends on how you run it.

If a request is too long even then, LarkCode sends it and says so in the chat. If you set `maxContext`, make it what the model
really takes: too low and LarkCode leaves out more than it has to, too high and a local server may cut the prompt
without telling anyone. For Ollama, set it to the model's `num_ctx`.

Sizes are estimates until the provider reports the real count.

## Tokens and prompt caching

Every model call is logged with its tokens in `log.jsonl`. **Settings…** shows them under **Token use**, and
`larkcode usage` prints them: the calls, input, cached input and output of each role.

A step sends the same request several times (looking at files first, then answering; a chunk that failed its checks
goes back with the problems), so LarkCode keeps the start of each request the same and puts what changes per call at
the end. Providers that cache repeated prompts on their own (OpenAI, DeepSeek, Qwen) then charge the repeated part at
their cached rate. For Claude models LarkCode marks the cache points itself; cached reads cost a tenth of the input
price.

API keys come from environment variables or, in the desktop app, from keys saved under **API keys…**. They are never
written to the state folder.

A `baseUrl` that would receive an API key is checked before the first request: LarkCode asks whether to allow that key
and endpoint, and remembers a yes in `trusted-endpoints.json` in your config folder (`~/.config/larkcode` on macOS and
Linux, `%APPDATA%\LarkCode` on Windows, or `$LARKCODE_CONFIG_DIR`). A cloned project can't allow its own endpoint.
Run `larkcode trust` to allow a project's endpoints ahead of time, for example before running LarkCode from a script.

## Which models work for which role

The plan is to publish a table of which models pass LarkCode's evaluation scenarios in each role, produced by the
eval suite. Until then, as a rule of thumb: the planner and reconciler need a strong model with a large context window;
the explainer and quizmaster run well on small and local models. `larkcode check-models` tells you whether a model can
produce valid output at all.
