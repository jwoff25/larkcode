# Getting started

LarkCode needs **git** and a model to talk to: an API key for Anthropic, OpenAI or Google, or a local
[Ollama](https://ollama.com) server.

## Install the desktop app

Download the installer for your system from the project's GitHub Releases page:

| System  | File                                                                     | Updates                                      |
| ------- | ------------------------------------------------------------------------ | -------------------------------------------- |
| macOS   | `LarkCode-<version>-mac-arm64.dmg` (Apple silicon) or `-x64.dmg` (Intel) | automatic                                    |
| Windows | `LarkCode-<version>-win-x64.exe` (or `-arm64.exe`)                       | automatic                                    |
| Linux   | `LarkCode-<version>-linux-x86_64.AppImage`                               | automatic                                    |
| Linux   | `LarkCode-<version>-linux-amd64.deb`                                     | install the new `.deb` from the next release |

The app checks for updates when it starts and downloads them in the background; it asks before restarting. Use
**Check for Updates…** (the LarkCode menu on macOS, Help elsewhere) to check now. Set `LARKCODE_DISABLE_UPDATES=1` to
switch automatic updates off.

## Install the command line tool

Until the packages are on npm, build it from source (Node 22 or later):

```bash
git clone <the LarkCode repository> larkcode && cd larkcode
corepack enable && pnpm install && pnpm build
mkdir -p ~/.local/bin
printf '#!/bin/sh\nexec node "%s/packages/cli/dist/index.js" "$@"\n' "$PWD" > ~/.local/bin/stepwise
chmod +x ~/.local/bin/stepwise   # make sure ~/.local/bin is on your PATH
```

## Your first session

1. Open the app and choose **Open a project folder…** (any git repository; make an empty one with `git init`).
2. Choose a mode: **Learn** explains everything and gates each chunk on a quiz, **Pro** is terse, **Custom** starts
   from neutral settings.
3. Choose your models in **Settings…** (or in `.harness/config.json`, see [Models and providers](./models)) and add
   your API key under **API keys…**.
4. Describe what you want to build in the Spec panel. Answer the planner's questions, read the spec, edit it if you
   like, and approve it.
5. LarkCode writes a hidden reference solution and a plan of small chunks. Approve the plan, then work through the
   chunks: read each one, run it, change it if you want, and approve it.

The same steps from a terminal:

```bash
stepwise init --mode learn
stepwise spec "a CLI that counts the words in a file"
stepwise approve        # the spec
stepwise plan
stepwise approve        # the plan; chunk 001 is written into your files
stepwise approve        # each chunk in turn
```
