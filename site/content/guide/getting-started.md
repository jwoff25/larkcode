# Getting started

LarkCode needs **git** and a model to talk to: an API key for Anthropic, OpenAI, Google, DeepSeek, Qwen, Kimi, GLM
or MiniMax, a [ChatGPT Plus or Pro plan](models.md#use-your-chatgpt-plan), or a local [Ollama](https://ollama.com) server.

## Install the desktop app

Download the newest version for your system, or see [every download](https://github.com/jwoff25/larkcode/releases/latest):

| System                | Download                                                                                                                                                                                               | Updates                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------- |
| macOS, Apple silicon  | [LarkCode-mac-arm64.dmg](https://github.com/jwoff25/larkcode/releases/latest/download/LarkCode-mac-arm64.dmg)                                                                                          | automatic in signed releases                 |
| macOS, Intel          | [LarkCode-mac-x64.dmg](https://github.com/jwoff25/larkcode/releases/latest/download/LarkCode-mac-x64.dmg)                                                                                              | automatic in signed releases                 |
| Windows               | [LarkCode-win-x64.exe](https://github.com/jwoff25/larkcode/releases/latest/download/LarkCode-win-x64.exe) ([Arm](https://github.com/jwoff25/larkcode/releases/latest/download/LarkCode-win-arm64.exe)) | automatic                                    |
| Linux                 | [LarkCode-linux-x86_64.AppImage](https://github.com/jwoff25/larkcode/releases/latest/download/LarkCode-linux-x86_64.AppImage)                                                                          | automatic                                    |
| Linux (Debian/Ubuntu) | [LarkCode-linux-amd64.deb](https://github.com/jwoff25/larkcode/releases/latest/download/LarkCode-linux-amd64.deb)                                                                                      | install the new `.deb` from the next release |

If a release isn't signed yet, your system warns you the first time. On macOS, open LarkCode once, then choose **Open
Anyway** in System Settings, Privacy & Security. On Windows, choose **More info**, then **Run anyway**.

The app checks for updates when it starts and downloads them in the background; it asks before restarting. Use
**Check for Updates…** (the LarkCode menu on macOS, Help elsewhere) to check now. Set `LARKCODE_DISABLE_UPDATES=1` to
switch automatic updates off.

## Install the command line tool

**From the app:** choose **Install Command Line Tool…** (the LarkCode menu on macOS, Help elsewhere). It installs
`larkcode` in `~/.local/bin` (`%LOCALAPPDATA%\LarkCode\bin` on Windows), run by the app itself, and offers to add that
folder to your PATH. No separate Node is needed.

**From source** (Node 22 or later):

```bash
git clone https://github.com/jwoff25/larkcode.git && cd larkcode
node scripts/install.mjs
```

The installer checks Node and git, builds LarkCode, puts `larkcode` on your PATH (asking before it edits your shell's
start-up file) and, if Claude Code is installed, offers to add the LarkCode plugin. It also runs `corepack enable pnpm`
when pnpm isn't on your PATH, because the build (Turborepo) looks pnpm up by name. Run it again after pulling new
commits. `node scripts/install.mjs --help` lists its options.

If you build by hand instead (`pnpm install && pnpm build`), run `corepack enable pnpm` first (with `sudo` if it says
permission denied). Without it the build stops with `Unable to find package manager binary`.

Then save your API key once, for every project and the app:

```bash
larkcode keys set anthropic     # or openai, google; the key is asked for and not shown
larkcode doctor                 # checks the setup and says how to fix anything missing
```

## Your first session

1. Open the app and choose **Open a project folder…** (any folder: LarkCode runs `git init` when it isn't a git repository yet, and adds `.env` files and `node_modules/` to its `.gitignore`).
2. Choose a mode: **Learn** explains everything and gates each chunk on a quiz, **Pro** is terse, **Custom** starts
   from neutral settings. Choose a provider: every role starts on its default model (change them later in
   **Settings…**, see [Models and providers](./models)).
3. If the screen says your key is missing, add it under **API keys…**.
4. Ask a question or describe what you want in the chat. In **Code** mode (the default) LarkCode answers questions,
   does small changes (about 200 lines or fewer) in one chunk for you to review, asks how to split ones it can't size, and offers a full plan for anything bigger. In
   **Plan** mode (the menu beside the chat box, or Shift+Tab) every change starts with a spec: answer the planner's
   questions, read the spec, edit it if you like, and approve it. **Explain** mode is read-only: ask about the spec,
   the plan or the code, and nothing changes until you switch back. You can keep typing while LarkCode works: a message
   sent then is queued above the chat box and goes, in order, once LarkCode is free (edit or remove it until then).
   When a chunk, a quiz or manual tests are ready while you are in another app, LarkCode sends a notification; click it
   to go to the project.
5. For a full plan, LarkCode writes a hidden reference solution and a plan of small chunks. Approve the plan, then work
   through the chunks: read each one, run it, change it if you want, and approve it. Each turn's reasoning and steps
   sit collapsed in the chat; open them to see what LarkCode thought and did. Approved chunks' explanations stay
   beside the code in the **Code** panel as margin notes.

The same steps from a terminal:

```bash
larkcode init                # asks for the mode and the provider, and picks the models
larkcode spec "a CLI that counts the words in a file"
larkcode approve        # the spec
larkcode plan
larkcode approve        # the plan; chunk 001 is written into your files
larkcode approve        # each chunk in turn
```
