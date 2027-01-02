/** Japanese for the command line. Keys are the English texts; see `Catalogue`. */
export const CLI: Readonly<Record<string, string>> = {
  LarkCode: "LarkCode",
  "plans everything, then": "まずすべてを計画し、",
  "teaches you the code": "コードを教えながら届けます",
  "small changes in a few chunks, a full plan for bigger work":
    "小さな変更は数個のチャンクで、大きな作業は本格的な計画で行います",
  "every change starts with a High Level Design (HLD), then a Low Level Design (LLD) with the chunks":
    "どの変更も、まず HLD（基本設計）、次にチャンクに分けた LLD（詳細設計）から始めます",
  "read-only: LarkCode only explains, and nothing in the project changes":
    "読み取り専用：LarkCode は説明だけを行い、プロジェクトは何も変更しません",
  "chat-mode takes {0}, not {1}": "chat-mode に指定できるのは {0} です（指定された値：{1}）",
  "Chat mode: {0} ({1}).": "チャットモード：{0}（{1}）。",
  "chatgpt {0} takes nothing after it": "chatgpt {0} の後には何も指定できません",
  "--new-account goes with chatgpt signin": "--new-account は chatgpt signin と一緒に使います",
  "Unknown chatgpt action: {0}. Use signin, signout or models.":
    "不明な chatgpt の操作：{0}。signin、signout、models のどれかを使ってください。",
  "Finish signing in to ChatGPT in your browser. If it didn't open, go to:":
    "ブラウザーで ChatGPT へのサインインを完了してください。開かない場合は、次のアドレスを開いてください：",
  "Signed in to ChatGPT{0}.": "ChatGPT にサインインしました{0}。",
  " as {0}": "（{0}）",
  "Models you run on it count toward your ChatGPT plan's limits. Manage usage: {0}":
    "実行したモデルは ChatGPT プランの上限に含まれます。使用状況の管理：{0}",
  'Put a project on it with "larkcode models chatgpt".':
    'プロジェクトで使うには "larkcode models chatgpt" を実行してください。',
  "ChatGPT: signed in{0}. Manage usage: {1}": "ChatGPT：サインイン済み{0}。使用状況の管理：{1}",
  'ChatGPT: not signed in. Run "larkcode chatgpt signin" to use your Plus or Pro plan.':
    'ChatGPT：サインインしていません。Plus か Pro プランを使うには "larkcode chatgpt signin" を実行してください。',
  "Signed out of ChatGPT.": "ChatGPT からサインアウトしました。",
  "ChatGPT couldn't be told. To be sure, disconnect LarkCode in ChatGPT under Settings > Security and login.":
    "ChatGPT に通知できませんでした。念のため、ChatGPT の「設定」>「セキュリティとログイン」で LarkCode の接続を解除してください。",
  'Use one with "larkcode models chatgpt --model <id>".':
    '使うには "larkcode models chatgpt --model <id>" を実行してください。',
  "Your approval is saved.": "承認は保存されています。",
  "larkcode: {0}": "larkcode: {0}",
  '{0} Run "larkcode next" to try again.': '{0} もう一度試すには "larkcode next" を実行してください。',
  '"{0}" is already the chunk on show.': "「{0}」はすでに表示中のチャンクです。",
  "Took 1 later chunk out of your files, and kept it for when you come forward again.":
    "後のチャンク 1 個をファイルから取り除きました。また先に進むときのために保存してあります。",
  "Took {0} later chunks out of your files, and kept them for when you come forward again.":
    "後のチャンク {0} 個をファイルから取り除きました。また先に進むときのために保存してあります。",
  "Everything as it was is saved in the checkpoint {0}.": "以前の状態はすべてチェックポイント {0} に保存されています。",
  "Left the review of your edits; your files are as they were.":
    "編集のレビューを終了しました。ファイルはそのままです。",
  'Took "{0}" out of your files ({1}).': "「{0}」をファイルから取り除きました（{1}）。",
  "Back at the LLD, before the first chunk.": "最初のチャンクの前の LLD に戻りました。",
  "Next: {0}": "次：{0}",
  'Say where to start over from: "larkcode restart plan", "restart spec" or "restart fresh".':
    'どこからやり直すかを指定してください："larkcode restart plan"、"restart spec"、"restart fresh"。',
  "The session is already at {0}; nothing changed.": "セッションはすでに {0} の段階です。何も変更していません。",
  "Took {0} chunk{1} out of your files.": "チャンク {0} 個をファイルから取り除きました。",
  "Write the next chunk": "次のチャンクを書く",
  "Every remaining chunk was already in your code: the whole plan is built.":
    "残りのチャンクはすべてあなたのコードにすでに入っていました。計画はすべて完成です。",
  "Fixing {0}...": "{0} を修正しています...",
  "  Fixing the chunk (attempt {0})...": "  チャンクを修正しています（{0} 回目）...",
  "  Building...": "  ビルドしています...",
  "Explaining it...": "説明を書いています...",
  'Skipping "{0}": your code already does it.': "「{0}」をスキップします。あなたのコードにすでに入っています。",
  "Preparing {0}...": "{0} を準備しています...",
  "Writing {0}...": "{0} を書いています...",
  "Preparing {0}. The project has changed since the plan was made, so the chunk is being rewritten to fit...":
    "{0} を準備しています。計画の作成後にプロジェクトが変わったため、チャンクを合うように書き直しています...",
  "Writing a different approach to {0}...": "{0} を別の方法で書いています...",
  '"{0}" is the chunk on show again. You approved it, so it stays approved.':
    "「{0}」をもう一度表示しています。承認済みなので、そのまま承認済みです。",
  'Next: "larkcode approve" moves on, and the chunks after it come back as you left them. If you change this chunk first, the approved chunks after it are written again and need approving again.':
    '次："larkcode approve" で先に進みます。後のチャンクは前回の状態のまま戻ってきます。先にこのチャンクを変更すると、後に続く承認済みのチャンクは書き直され、もう一度承認が必要になります。',
  '"{0}" is waiting for your decision again.': "「{0}」はもう一度あなたの判断を待っています。",
  "{0} ({1} of {2})": "{0}（{1}/{2}）",
  "(Rewritten to fit your changes to the project.)": "（プロジェクトへのあなたの変更に合わせて書き直しました。）",
  "(Fixed as you asked.)": "（依頼に沿って修正しました。）",
  "(A different approach, since you rejected the last one.)": "（前回の案が却下されたため、別の方法にしました。）",
  "About {0}: {1}": "{0} について：{1}",
  "Verify: {0}": "確認方法：{0}",
  "After this: {0}. {1} (connects via {2})": "この後：{0}。{1}（{2} でつながります）",
  "This is the last chunk.": "これが最後のチャンクです。",
  "Notes:": "注釈：",
  "Why:": "理由：",
  "  - {0}, not {1}: {2}": "  - {0}（{1} ではなく）：{2}",
  "Unknown command: {0}\n\n{1}": "不明なコマンド：{0}\n\n{1}",
  "larkcode: cancelled": "larkcode: キャンセルしました",
  "check-models takes at most one path": "check-models に指定できるパスは 1 つまでです",
  "check-models takes either a path or --provider and --model, not both":
    "check-models には、パスか、--provider と --model のどちらか一方を指定してください",
  "Checking {0} model{1} with a sample planner prompt...":
    "計画担当のサンプルプロンプトで {0} 個のモデルを確認しています...",
  "{0} of {1} model{2} failed the check.": "{1} 個のモデルのうち {0} 個が確認に失敗しました。",
  'LarkCode isn\'t set up in {0}. Run "larkcode init" first, or pass --provider and --model.':
    '{0} では LarkCode がセットアップされていません。先に "larkcode init" を実行するか、--provider と --model を指定してください。',
  'No models are set in {0}. Add one under "models", or pass --provider and --model.':
    '{0} にモデルが設定されていません。"models" に追加するか、--provider と --model を指定してください。',
  "--provider and --model are both required to check a single model":
    "1 つのモデルを確認するには、--provider と --model の両方が必要です",
  "Invalid model flags:\n{0}": "モデルのフラグが無効です：\n{0}",
  "FAIL {0}: {1}": "失敗 {0}：{1}",
  "pass {0}: valid output on attempt {1} ({2} steps, {3})": "成功 {0}：{1} 回目で有効な出力（{2} ステップ、{3}）",
  "     warning: {0}": "     警告：{0}",
  "{0} tokens in / {1} out": "入力 {0} / 出力 {1} トークン",
  "{0} takes at most one path": "{0} に指定できるパスは 1 つまでです",
  'LarkCode isn\'t set up in {0}. Run "larkcode init" there first.':
    '{0} では LarkCode がセットアップされていません。先にそこで "larkcode init" を実行してください。',
  "{0} Allow it? (y/N)": "{0} 許可しますか？ (y/N)",
  "{0}\n(Type your answer, or press Enter to let the planner decide.)":
    "{0}\n（回答を入力してください。Enter だけを押すと計画担当が決めます。）",
  "(Type {0} to pick, or type your own answer. Press Enter to let the planner decide.)":
    "（{0} を入力して選ぶか、自分の回答を入力してください。Enter だけを押すと計画担当が決めます。）",
  'config set takes a key and a value, such as "config set depth brief"':
    'config set にはキーと値を指定してください。例："config set depth brief"',
  "config unset takes one key and at most one path": "config unset に指定できるのは、キー 1 つとパス 1 つまでです",
  "Unknown config action: {0}. Use set or unset.": "不明な config の操作：{0}。set か unset を使ってください。",
  'Change one with "larkcode config set <key> <value>", such as "larkcode config set depth brief".':
    '変更するには "larkcode config set <key> <value>" を実行してください。例："larkcode config set depth brief"',
  "Nothing changed.": "変更はありません。",
  '{0}: an OpenAI-compatible model needs its server\'s base URL; set both in one command, such as "larkcode config set models.{1} openai-compatible:qwen3 models.{2}.baseUrl http://localhost:1234/v1"':
    '{0}：OpenAI 互換モデルにはサーバーのベース URL が必要です。1 つのコマンドで両方を設定してください。例："larkcode config set models.{1} openai-compatible:qwen3 models.{2}.baseUrl http://localhost:1234/v1"',
  "Not saved. {0}.": "保存していません。{0}。",
  "same as LarkCode": "LarkCode と同じ",
  "not set": "未設定",
  "{0} can't be unset; set it to another value instead.":
    "{0} は未設定にできません。代わりに別の値を設定してください。",
  "a role name or all": "担当の名前か all",
  '{0} takes on or off, not "{1}".': '{0} に指定できるのは on か off です（指定された値："{1}"）。',
  'The {0} role has no model yet. Set one first, such as "larkcode config set models.{1} anthropic:claude-sonnet-5-5".':
    '担当 {0} のモデルがまだありません。先に設定してください。例："larkcode config set models.{1} anthropic:claude-sonnet-5-5"',
  "{0} can't be unset; unset models.{1} to remove the model.":
    "{0} は未設定にできません。モデルを外すには models.{1} を unset してください。",
  "{0} takes provider:model, such as anthropic:claude-sonnet-5-5.":
    "{0} は provider:model の形式で指定してください。例：anthropic:claude-sonnet-5-5",
  "an environment variable name, such as WORK_ANTHROPIC_KEY": "環境変数の名前（例：WORK_ANTHROPIC_KEY）",
  '{0}: {1} Quote the whole command, such as "npm run build".':
    '{0}：{1} コマンド全体を引用符で囲んでください。例："npm run build"',
  "{0} takes a whole number above 0.": "{0} には 0 より大きい整数を指定してください。",
  "{0} takes a number from 0 to 1, or a percentage such as 80%.":
    "{0} には 0 から 1 までの数値か、80% のようなパーセンテージを指定してください。",
  "one of {0}": "{0} のどれか",
  '{0} takes {1}, not "{2}".': '{0} に指定できるのは{1}です（指定された値："{2}"）。',
  "There is no setting called {0}. The settings are: {1} (<role> is {2} or all).":
    "{0} という設定はありません。設定の一覧：{1}（<role> は {2} か all）。",
  "     fix: {0}": "     対処：{0}",
  "LarkCode is ready.": "LarkCode を使う準備ができています。",
  "{0} problem{1} to fix first.": "先に直す問題が {0} 件あります。",
  "Node {0}": "Node {0}",
  "Node {0} is too old; LarkCode needs {1} or newer": "Node {0} は古すぎます。LarkCode には {1} 以降が必要です",
  'install Node {0} from https://nodejs.org (or "nvm install {1}")':
    'https://nodejs.org から Node {0} をインストールしてください（または "nvm install {1}"）',
  "git isn't installed (LarkCode keeps its checkpoints in git)":
    "git がインストールされていません（LarkCode はチェックポイントを git に保存します）",
  'on a Mac run "xcode-select --install"; elsewhere install git from https://git-scm.com':
    'Mac では "xcode-select --install" を実行し、それ以外では https://git-scm.com から git をインストールしてください',
  "git identity: {0} <{1}>": "git の名前とメール：{0} <{1}>",
  "git has no name or email set, so checkpoints don't say who made them":
    "git に名前かメールが設定されていないため、チェックポイントに作成者が記録されません",
  'git config --global user.name "Your Name" && git config --global user.email you@example.com':
    'git config --global user.name "Your Name" && git config --global user.email you@example.com',
  "larkcode is on your PATH ({0})": "larkcode は PATH にあります（{0}）",
  "larkcode isn't on your PATH, so the Claude Code plugin can't run it":
    "larkcode が PATH にないため、Claude Code プラグインから実行できません",
  'choose Install Command Line Tool… in the LarkCode app, or run "node scripts/install.mjs" in a LarkCode clone':
    'LarkCode アプリで「コマンドラインツールをインストール…」を選ぶか、LarkCode のクローンで "node scripts/install.mjs" を実行してください',
  'delete {0}, then "larkcode keys set"': '{0} を削除してから "larkcode keys set" を実行してください',
  "no API key found for any model provider (fine if you only use Ollama)":
    "どのモデルプロバイダーの API キーも見つかりません（Ollama だけを使う場合は問題ありません）",
  "larkcode keys set anthropic   (or {0})": "larkcode keys set anthropic   （または {0}）",
  environment: "環境変数",
  saved: "保存済み",
  "chatgpt (signed in)": "chatgpt（サインイン済み）",
  "API keys: {0}": "API キー：{0}",
  'no LarkCode project in {0} (run "larkcode init" in a project folder)':
    '{0} に LarkCode のプロジェクトがありません（プロジェクトフォルダーで "larkcode init" を実行してください）',
  "LarkCode's {0} {1}": "LarkCode のファイル {0}：{1}",
  "larkcode recover   (shows the ways to repair, restore or start fresh)":
    "larkcode recover   （修復、復元、やり直しの方法を表示します）",
  "no model is set for: {0}": "モデルが設定されていない担当：{0}",
  "larkcode models anthropic   (or {0}; or the desktop app's Settings)":
    "larkcode models anthropic   （または {0}、またはデスクトップアプリの「設定」）",
  "the project's models use your ChatGPT plan, and you aren't signed in":
    "プロジェクトのモデルは ChatGPT プランを使いますが、サインインしていません",
  "larkcode chatgpt signin": "larkcode chatgpt signin",
  "the project's models need {0}, which isn't set": "プロジェクトのモデルに必要な {0} が設定されていません",
  "larkcode keys set {0}": "larkcode keys set {0}",
  'project models: {0} (run "larkcode check-models" to try them)':
    'プロジェクトのモデル：{0}（試すには "larkcode check-models" を実行）',
  "pnpm isn't on your PATH (only needed to build LarkCode from a clone)":
    "pnpm が PATH にありません（クローンから LarkCode をビルドする場合だけ必要です）",
  "corepack enable pnpm   (with sudo if it says permission denied)":
    "corepack enable pnpm   （permission denied と表示されたら sudo を付けてください）",
  "Claude Code not found (only needed for the LarkCode plugin)":
    "Claude Code が見つかりません（LarkCode プラグインを使う場合だけ必要です）",
  "the LarkCode plugin is installed in Claude Code": "Claude Code に LarkCode プラグインがインストールされています",
  "Claude Code is installed ({0}), but the LarkCode plugin isn't":
    "Claude Code はインストール済みですが（{0}）、LarkCode プラグインがありません",
  'in Claude Code, run "/plugin marketplace add jwoff25/larkcode" then "/plugin install larkcode@larkcode" (or run "node scripts/install.mjs --plugin" in a LarkCode clone)':
    'Claude Code で "/plugin marketplace add jwoff25/larkcode"、続けて "/plugin install larkcode@larkcode" を実行してください（または LarkCode のクローンで "node scripts/install.mjs --plugin"）',
  "Usage: larkcode github [access off|ask|allow] [--global] [--project <path>]":
    "使い方：larkcode github [access off|ask|allow] [--global] [--project <path>]",
  "github access takes off, ask or allow. {0}": "github access に指定できるのは off、ask、allow です。{0}",
  '"larkcode github access" only turns writing on in a terminal, so an agent or a script can\'t give itself more access.':
    '"larkcode github access" で書き込みをオンにできるのはターミナルからだけです。エージェントやスクリプトが自分の権限を広げることはできません。',
  "every project": "すべてのプロジェクト",
  "Writing to GitHub for {0}: {1}": "{0}での GitHub への書き込み：{1}",
  "from the environment": "環境変数から取得",
  "saved with larkcode keys": "larkcode keys で保存",
  "GitHub: no token. Public repositories can still be read, with GitHub's lower limits.":
    "GitHub：トークンはありません。公開リポジトリは読み取れますが、GitHub の利用上限が低くなります。",
  'Make a fine-grained personal access token on GitHub, then run "larkcode keys set github".':
    'GitHub で fine-grained 個人用アクセストークンを作成してから、"larkcode keys set github" を実行してください。',
  "See https://github.com/settings/personal-access-tokens/new and the LarkCode guide's GitHub page.":
    "https://github.com/settings/personal-access-tokens/new と、LarkCode ガイドの GitHub のページを参照してください。",
  "GitHub: connected as {0} (token {1}).": "GitHub：{0} として接続中（トークン：{1}）。",
  "Classic token scopes: {0}": "classic トークンのスコープ：{0}",
  "GitHub: the token ({0}) didn't work: {1}": "GitHub：トークン（{0}）を使えませんでした：{1}",
  "Writing to GitHub: {0}": "GitHub への書き込み：{0}",
  "  (this folder's own setting; every project: {0})": "  （このフォルダー専用の設定。すべてのプロジェクト：{0}）",
  "Attached repositories: {0}": "添付されたリポジトリ：{0}",
  "ask each time": "毎回確認",
  "allowed without asking": "確認せずに許可",
  "off (the chat only reads)": "オフ（チャットは読み取るだけ）",
  "Instructions: none. Add an AGENTS.md or CLAUDE.md to the project for the models to follow.":
    "指示：なし。モデルに従わせるには、プロジェクトに AGENTS.md か CLAUDE.md を追加してください。",
  "Instructions the models follow:": "モデルが従う指示：",
  "for {0}/": "{0}/ 用",
  "imported by {0}": "{0} から読み込み",
  "Skills: none. Add one as .larkcode/skills/<name>/SKILL.md, or ask LarkCode to write one.":
    "スキル：なし。.larkcode/skills/<name>/SKILL.md として追加するか、LarkCode に書くよう頼んでください。",
  "Skills:": "スキル：",
  " [in use]": "［使用中］",
  "Language guides [in use]: {0}": "言語ガイド［使用中］：{0}",
  "Left out:": "除外：",
  "No chunks are committed on this branch yet. Each chunk you approve becomes a commit.":
    "このブランチにコミットされたチャンクはまだありません。承認したチャンクはそれぞれコミットになります。",
  "{0} chunk commit{1} on this branch, newest first:": "このブランチのチャンクのコミット {0} 件（新しい順）：",
  " [reverted]": "［取り消し済み］",
  " [partly reverted]": "［一部取り消し済み］",
  'Undo one with "larkcode revert <commit>", or only some files with "larkcode revert <commit> <file>...".':
    '取り消すには "larkcode revert <commit>"、一部のファイルだけなら "larkcode revert <commit> <file>..." を実行してください。',
  'revert needs a chunk commit, such as "larkcode revert 1a2b3c4". See them with "larkcode history".':
    'revert にはチャンクのコミットを指定してください。例："larkcode revert 1a2b3c4"。一覧は "larkcode history" で確認できます。',
  "Reverted {0} with a new commit {1}.": "{0} を新しいコミット {1} で取り消しました。",
  "learn: deep explanations, and a quiz to pass before each next chunk":
    "learn：詳しい説明と、次のチャンクに進む前に合格するクイズ",
  "pro: short why-notes and fast approvals": "pro：理由の短いメモと素早い承認",
  'custom: neutral defaults you tune in Settings or with "larkcode config"':
    'custom：標準的な既定値。「設定」か "larkcode config" で調整します',
  "Anthropic (Claude)": "Anthropic（Claude）",
  OpenAI: "OpenAI",
  "ChatGPT plan (sign in with Plus or Pro, no key)": "ChatGPT プラン（Plus か Pro でサインイン、キー不要）",
  "Google (Gemini)": "Google（Gemini）",
  DeepSeek: "DeepSeek",
  "Qwen (Alibaba Cloud Model Studio)": "Qwen（Alibaba Cloud Model Studio）",
  "Alibaba Cloud Token Plan (subscription: Qwen, DeepSeek, GLM)":
    "Alibaba Cloud Token Plan（サブスクリプション：Qwen、DeepSeek、GLM）",
  "Kimi (Moonshot AI)": "Kimi（Moonshot AI）",
  "GLM (Z.ai / Zhipu)": "GLM（Z.ai / Zhipu）",
  MiniMax: "MiniMax",
  "Ollama (local models, no key)": "Ollama（ローカルモデル、キー不要）",
  "init takes at most one path": "init に指定できるパスは 1 つまでです",
  "LarkCode is already set up in {0}. Use --force to start over.":
    "{0} では LarkCode がすでにセットアップされています。最初からやり直すには --force を使ってください。",
  "Initialized a git repository in {0}": "{0} に git リポジトリを作成しました",
  "Set LarkCode up in {0} (mode: {1})": "{0} に LarkCode をセットアップしました（モード：{1}）",
  "Its files are kept outside the project, in {0}": "LarkCode のファイルはプロジェクトの外の {0} に保存されます",
  "Initial checkpoint {0} at {1}": "最初のチェックポイント {0}（{1}）",
  'Models: {0} (change them with "larkcode models", or in the desktop app\'s Settings)':
    'モデル：{0}（"larkcode models" かデスクトップアプリの「設定」で変更できます）',
  'No API key or ChatGPT sign-in was found, so no models are set yet. Save a key with "larkcode keys set anthropic" (or another provider, such as openai, google, deepseek or qwen), then run "larkcode models anthropic". To use a ChatGPT Plus or Pro plan, run "larkcode chatgpt signin", then "larkcode models chatgpt". For local models on Ollama, run "larkcode models ollama".':
    'API キーも ChatGPT のサインインも見つからなかったため、モデルはまだ設定されていません。"larkcode keys set anthropic"（または openai、google、deepseek、qwen などのプロバイダー）でキーを保存してから、"larkcode models anthropic" を実行してください。ChatGPT Plus か Pro プランを使うには、"larkcode chatgpt signin"、続けて "larkcode models chatgpt" を実行してください。Ollama のローカルモデルを使うには "larkcode models ollama" を実行してください。',
  'Next: larkcode spec "what you want to build"': '次：larkcode spec "作りたいもの"',
  "Created AGENTS.md with instructions for AI coding agents":
    "AI コーディングエージェント向けの指示を書いた AGENTS.md を作成しました",
  "Added LarkCode's instructions for AI coding agents to AGENTS.md":
    "AGENTS.md に AI コーディングエージェント向けの LarkCode の指示を追加しました",
  "AGENTS.md already has LarkCode's instructions for AI coding agents":
    "AGENTS.md には AI コーディングエージェント向けの LarkCode の指示がすでにあります",
  "models takes a provider and at most one path": "models に指定できるのは、プロバイダーとパス 1 つまでです",
  "--search goes with --list": "--search は --list と一緒に使います",
  "models --list takes a provider, and --search or --region, and nothing else":
    "models --list に指定できるのは、プロバイダーと --search、--region だけです",
  'Set them all with "larkcode models anthropic" (or {0}).':
    'すべてを設定するには "larkcode models anthropic"（または {0}）を実行してください。',
  "Models unchanged: {0}": "モデルの変更はありません：{0}",
  "Models: {0}": "モデル：{0}",
  "Listing models.dev's models instead; your account may not have them all.":
    "代わりに models.dev のモデルを表示します。あなたのアカウントでは使えないモデルが含まれている可能性があります。",
  'None of {0}\'s {1} models match "{2}".': "{0} の {1} 個のモデルに「{2}」と一致するものはありません。",
  'Use one with "larkcode models {0} --model <id>".':
    '使うには "larkcode models {0} --model <id>" を実行してください。',
  "{0}:{1} for every role": "すべての担当に {0}:{1}",
  none: "なし",
  "Paste your {0} to save it for every project (input is hidden), or press Enter to skip:":
    "すべてのプロジェクトで使うために保存する {0} を貼り付けてください（入力は表示されません）。Enter だけを押すとスキップします：",
  "Saved {0} in {1}": "{0} を {1} に保存しました",
  '{0} isn\'t set yet. Save it with "larkcode keys set {1}" before you start.':
    '{0} がまだ設定されていません。始める前に "larkcode keys set {1}" で保存してください。',
  "Sign in to ChatGPT in your browser now? [Y/n]": "今すぐブラウザーで ChatGPT にサインインしますか？ [Y/n]",
  'You aren\'t signed in to ChatGPT yet. Run "larkcode chatgpt signin" before you start.':
    'ChatGPT にまだサインインしていません。始める前に "larkcode chatgpt signin" を実行してください。',
  "How should LarkCode explain things?": "LarkCode にどのように説明してほしいですか？",
  ", signed in": "、サインイン済み",
  ", key found": "、キーあり",
  "Which models should LarkCode use? (you can change them later)":
    "LarkCode でどのモデルを使いますか？（後で変更できます）",
  "Global (international platform)": "グローバル（国際プラットフォーム）",
  "Mainland China ({0})": "中国本土（{0}）",
  "its China endpoint": "中国向けのエンドポイント",
  "Where is your {0} account?": "{0} のアカウントはどこのものですか？",
  "{0}\n{1}\nNumber [1]:": "{0}\n{1}\n番号 [1]：",
  'The provider must be one of {0}. For an OpenAI-compatible server, set it up in Settings or with "larkcode config set models.all openai-compatible:<model>".':
    'プロバイダーは {0} のどれかにしてください。OpenAI 互換サーバーは、「設定」か "larkcode config set models.all openai-compatible:<model>" で設定してください。',
  "--model can't be empty": "--model を空にすることはできません",
  "{0} isn't a provider. ": "{0} はプロバイダーではありません。",
  "{0}Name a provider first: {1} (--model picks one of its models, --region china its mainland-China endpoint).":
    "{0}先にプロバイダーを指定してください：{1}（--model でモデル、--region china で中国本土用のエンドポイントを選べます）。",
  "--region must be one of {0}": "--region は {0} のどれかにしてください",
  "{0} has one endpoint for everyone. --region china works with {1}.":
    "{0} のエンドポイントは全員共通です。--region china は {1} で使えます。",
  "--mode must be one of {0}": "--mode は {0} のどれかにしてください",
  "Unknown keys action: {0}. Use list, set or remove.":
    "不明な keys の操作：{0}。list、set、remove のどれかを使ってください。",
  'Saved keys live in {0}. Add one with "larkcode keys set anthropic" (or openai, google, github, or a variable name).':
    '保存したキーは {0} にあります。追加するには "larkcode keys set anthropic"（または openai、google、github、変数名）を実行してください。',
  "saved (the environment's is used instead)": "保存済み（環境変数の値を優先）",
  "keys set takes one name: a provider (anthropic, openai, google) or a variable such as MY_API_KEY. The key is asked for, or read from stdin, so it never appears in your shell history.":
    "keys set には名前を 1 つ指定してください。プロバイダー（anthropic、openai、google）か、MY_API_KEY のような変数名です。キーは入力を求めるか標準入力から読み取るので、シェルの履歴には残りません。",
  "Note: {0} is also set in this environment, and that value is used while it is set.":
    "注意：{0} はこの環境でも設定されています。設定されている間はその値が使われます。",
  "Paste your {0} (input is hidden):": "{0} を貼り付けてください（入力は表示されません）：",
  'Run "larkcode keys set {0}" in a terminal, or pipe the key to it.':
    'ターミナルで "larkcode keys set {0}" を実行するか、パイプでキーを渡してください。',
  "keys remove takes one name": "keys remove には名前を 1 つ指定してください",
  "Removed the saved {0}": "保存済みの {0} を削除しました",
  "No {0} is saved": "{0} は保存されていません",
  "language takes one of {0}": "language に指定できるのは {0} のどれか 1 つです",
  "Language: {0} (this computer's)": "言語：{0}（このコンピューターの言語）",
  "Language: {0}": "言語：{0}",
  'Change it with "larkcode language <{0}>".': '変更するには "larkcode language <{0}>" を実行してください。',
  'A project\'s models answer and write in the same language, unless you set another with "larkcode config set language <{0}>".':
    'プロジェクトのモデルも同じ言語で回答や文章を書きます。別の言語にするには "larkcode config set language <{0}>" を実行してください。',
  "language takes one of {0}, not {1}": "language に指定できるのは {0} のどれかです（指定された値：{1}）",
  "LarkCode now speaks {0}.": "LarkCode の言語を{0}に変更しました。",
  "{0}: LarkCode isn't set up here, so there is nothing to move.":
    "{0}：ここでは LarkCode がセットアップされていないため、移動するものがありません。",
  "  Nothing to move: LarkCode's files are in {0}.":
    "  移動するものはありません。LarkCode のファイルは {0} にあります。",
  '  {0} of its files need repair, as they did before: run "larkcode recover {1}".':
    '  {0} 個のファイルは、以前と同じく修復が必要です。"larkcode recover {1}" を実行してください。',
  "{0}: couldn't be moved: {1}": "{0}：移動できませんでした：{1}",
  "permissions {0} needs at least one entry. {1}": "permissions {0} には 1 つ以上の項目が必要です。{1}",
  "allow a rule": "ルールを許可する",
  "Added to {0} for {1}: {2}": "{1}の {0} に追加しました：{2}",
  "add a folder": "フォルダーを追加する",
  "The chat may now read in these folders for {0}: {1}":
    "{0}で、チャットが次のフォルダーを読み取れるようになりました：{1}",
  "attach a repository": "リポジトリを添付する",
  "The chat may now read these GitHub repositories for {0}: {1}":
    "{0}で、チャットが次の GitHub リポジトリを読み取れるようになりました：{1}",
  "remove a rule": "ルールを削除する",
  "Removed {0} from {1}.": "{1} から {0} を削除しました。",
  "{0} isn't in the rules for {1}.": "{0} は{1}のルールにありません。",
  "Unknown permissions action: {0}. {1}": "不明な permissions の操作：{0}。{1}",
  "Permissions file: {0}": "権限ファイル：{0}",
  "Every project:": "すべてのプロジェクト：",
  "This project ({0}):": "このプロジェクト（{0}）：",
  "extra folders": "追加フォルダー",
  "GitHub repositories": "GitHub リポジトリ",
  "writing to GitHub": "GitHub への書き込み",
  "{0} isn't a rule. {1}.": "{0} はルールではありません。{1}。",
  '"larkcode permissions" only lets you {0} in a terminal, so an agent or a script can\'t give itself more access.':
    '"larkcode permissions" で次の操作ができるのはターミナルからだけです：{0}。エージェントやスクリプトが自分の権限を広げることはできません。',
  'quiz takes no arguments (start or show the quiz), "answer <answer>..." with one answer per question, or "skip"':
    'quiz に指定できるのは、引数なし（クイズの開始または表示）、質問ごとに 1 つずつ回答する "answer <answer>..."、または "skip" です',
  "Answer with: larkcode quiz answer {0}": "回答するには：larkcode quiz answer {0}",
  "Answer {0} (A-{1}): ": "回答 {0}（A-{1}）：",
  "Skipped the quiz.": "クイズをスキップしました。",
  'You passed the quiz on "{0}".': "「{0}」のクイズに合格しました。",
  'Not passed yet: {0}, and {1} passes. Run "larkcode quiz" for new questions, with what you missed explained another way.':
    'まだ合格していません（{0}、合格は {1}）。"larkcode quiz" を実行すると、間違えたところの別の言い方での説明と新しい問題が表示されます。',
  "Explaining the chunk again, another way...": "チャンクを別の言い方でもう一度説明しています...",
  "Writing the quiz...": "クイズを作成しています...",
  "Writing new questions...": "新しい問題を作成しています...",
  "What you missed, explained another way:": "間違えたところを別の言い方で説明します：",
  'Quiz on "{0}"{1}:': "「{0}」のクイズ{1}：",
  " (round {0})": "（{0} 回目）",
  "Score: {0}": "得点：{0}",
  "   Your answer: {0}{1}": "   あなたの回答：{0}{1}",
  Right: "正解",
  "Not quite": "惜しい",
  'Say how to recover: "larkcode recover repair", "recover restore" or "recover reset".':
    '復旧方法を指定してください："larkcode recover repair"、"recover restore"、"recover reset"。',
  "LarkCode's files are fine; nothing to recover.": "LarkCode のファイルは正常です。復旧は必要ありません。",
  "  larkcode recover repair    Fix what can be fixed in place":
    "  larkcode recover repair    直せるものをその場で修復する",
  "  larkcode recover restore   Restore LarkCode's files from the checkpoint {0}":
    "  larkcode recover restore   チェックポイント {0} から LarkCode のファイルを復元する",
  "  larkcode recover reset     Remove LarkCode's files and set the project up again":
    "  larkcode recover reset     LarkCode のファイルを削除してプロジェクトをセットアップし直す",
  "Each one saves the old files first and leaves your code as it is.":
    "どの方法でも、先に古いファイルを保存し、コードはそのまま残します。",
  "Why are you rejecting this chunk? (for example: too complex, wrong library; press Enter to skip) ":
    "このチャンクを却下する理由は何ですか？（例：複雑すぎる、ライブラリが違う。Enter だけを押すとスキップします）",
  "What is wrong with this chunk? ": "このチャンクの問題点は何ですか？",
  "reject takes at most one path": "reject に指定できるパスは 1 つまでです",
  "Kept the old LLD. Later chunks will be rewritten to fit your code as they come.":
    "元の LLD を残しました。後のチャンクは、順番が来たときにあなたのコードに合わせて書き直されます。",
  "Your decision is saved.": "判断は保存されています。",
  'Rejected "{0}" and took it out of your files ({1}).': "「{0}」を却下し、ファイルから取り除きました（{1}）。",
  'LarkCode will remember why ("{0}") and won\'t offer that approach again.':
    "LarkCode は理由（「{0}」）を記憶し、同じ方法をもう提案しません。",
  "LarkCode won't offer that approach again.": "LarkCode は同じ方法をもう提案しません。",
  "Your rejection is saved.": "却下は保存されています。",
  'change needs to know what to change, for example: larkcode change "make the title bigger"':
    'change には変更内容を指定してください。例：larkcode change "タイトルを大きくして"',
  "A small change starts once the current task is finished, and {0} {1}":
    "小さな変更は今のタスクが終わってから始めます。{0} {1}",
  "Doing it in one chunk: {0}": "1 つのチャンクで行います：{0}",
  "Your request is saved.": "依頼は保存されています。",
  'fix takes at most one path; quote the problem: --problem "..."':
    'fix に指定できるパスは 1 つまでです。問題は引用符で囲んでください：--problem "..."',
  'Sent "{0}" back to be fixed. It stays in your files until the fix is ready.':
    "「{0}」を修正に回しました。修正ができるまでファイルに残ります。",
  "What you want fixed is saved.": "修正の依頼は保存されています。",
  "replan takes at most one path": "replan に指定できるパスは 1 つまでです",
  'The re-plan has no proposal yet. Run "larkcode replan --feedback <changes>".':
    '計画の変更案がまだありません。"larkcode replan --feedback <変更内容>" を実行してください。',
  'Your approval is saved. Run "larkcode replan" to try again.':
    '承認は保存されています。もう一度試すには "larkcode replan" を実行してください。',
  "You changed direction, so LarkCode is updating the rest of the LLD...":
    "方針が変わったため、LarkCode が LLD の残りを更新しています...",
  "Revising the re-plan...": "計画の変更案を修正しています...",
  "No later chunk depends on the change, so the LLD stays as it is.":
    "この変更に依存する後のチャンクはないので、LLD はそのままです。",
  'Re-plan after "{0}". What changed:': "「{0}」の後の計画の変更案。変更点：",
  "Affected chunks: {0}. Every other chunk stays as it was.":
    "影響を受けるチャンク：{0}。ほかのチャンクはそのままです。",
  'New plan after "{0}":': "「{0}」の後の新しい計画：",
  "  - {0} ({1} lines: {2})": "  - {0}（{1} 行：{2}）",
  "Drift: {0} modified, {1} added, {2} removed; {3} answer-key line{4} changed.":
    "差異：変更 {0}、追加 {1}、削除 {2}。解答コードの変更は {3} 行。",
  "regenerated, no change": "作り直し、変更なし",
  "  Re-planning (attempt {0})...": "  計画し直しています（{0} 回目）...",
  '  Building after "{0}"...': "  「{0}」の後をビルドしています...",
  "review takes no arguments (show the review), accept <n>, reject <n>, or answer <n> <kind or your own words>, where kind is one of {0}":
    "review に指定できるのは、引数なし（レビューの表示）、accept <n>、reject <n>、answer <n> <種類か自分の言葉> です。種類は {0} のどれかです",
  fix: "修正",
  completion: "補完",
  "There is no review open: the session is at {0}. {1}":
    "開いているレビューはありません。セッションは {0} の段階です。{1}",
  "Applied item {0} to your files.": "項目 {0} をファイルに適用しました。",
  "Kept your code for item {0}.": "項目 {0} はあなたのコードを残しました。",
  "Item {0} is {1}.": "項目 {0} は{1}です。",
  "Recorded your answer for item {0}.": "項目 {0} への回答を記録しました。",
  'LarkCode reviewed your edits to "{0}":': "LarkCode が「{0}」へのあなたの編集を確認しました：",
  "Nothing in the review needs you.": "レビューに対応が必要なものはありません。",
  'Nothing in the review needs you. Run "larkcode approve" to approve the chunk.':
    'レビューに対応が必要なものはありません。チャンクを承認するには "larkcode approve" を実行してください。',
  "{0} item{1} you before the chunk can be approved.": "チャンクを承認する前に、{0} 件の対応が必要です。",
  " needs": "が必要",
  "s need": "が必要",
  "   Style preference. Added to the project's conventions.md on approval: {0}":
    "   書き方の好み。承認時にプロジェクトの conventions.md に追加されます：{0}",
  "   Change of direction. Added to the HLD's decisions log on approval: {0}":
    "   方針の変更。承認時に HLD の決定事項に追加されます：{0}",
  "   After approval, LarkCode re-plans the later chunks that depend on it.":
    "   承認後、これに依存する後のチャンクを LarkCode が計画し直します。",
  '   Work from "{0}", done in full: that chunk will be skipped.':
    "   「{0}」の作業がすべて完了しているため、そのチャンクはスキップされます。",
  '   Part of "{0}", done early: that chunk will be rewritten to build on it.':
    "   「{0}」の一部が先に完了しているため、そのチャンクはこれを土台に書き直されます。",
  "   Possible bug: {0}": "   不具合の可能性：{0}",
  "   Unfinished: {0}": "   未完成：{0}",
  "   Question: {0}": "   質問：{0}",
  "   Answer with: larkcode review answer {0} <{1}|your own words>":
    "   回答するには：larkcode review answer {0} <{1}|自分の言葉>",
  "   You {0} the {1}.": "   {1}を{0}。",
  accepted: "採用しました",
  rejected: "却下しました",
  "   No {0} to offer: {1}": "   提案できる{0}はありません：{1}",
  "none was written.": "作成されませんでした。",
  "   Fix it yourself if you like, then: larkcode review reject {0}":
    "   必要なら自分で直し、その後に実行してください：larkcode review reject {0}",
  "   Proposed {0} (builds; not applied unless you accept it):":
    "   {0}の案（ビルドできることを確認済み。採用するまで適用されません）：",
  "   larkcode review accept {0}   or   larkcode review reject {1} (keep your code)":
    "   larkcode review accept {0}   または   larkcode review reject {1}（自分のコードを残す）",
  "You edited the chunk. Reviewing your edits ({0} change{1})...":
    "チャンクが編集されています。編集を確認しています（{0} 件の変更）...",
  "  Building the proposed fix for item {0}...": "  項目 {0} の修正案をビルドしています...",
  "  Writing a completion for item {0}...": "  項目 {0} の補完を書いています...",
  "  Rewriting (attempt {0})...": "  書き直しています（{0} 回目）...",
  "spec takes either a request or --feedback, not both": "spec には依頼か --feedback のどちらか一方を指定してください",
  'spec needs a request, for example: larkcode spec "a CLI that counts words in a file"':
    'spec には依頼を指定してください。例：larkcode spec "ファイルの単語数を数える CLI"',
  "Asking the planner about your request...": "計画担当に依頼の内容を伝えています...",
  "Revising the HLD...": "HLD を修正しています...",
  "Wrote the High Level Design ({0}): {1}": "HLD（基本設計）を作成しました（{0}）：{1}",
  "Proposed checks: {0}": "提案されたチェック：{0}",
  "Approved the HLD. Checkpoint {0} at {1}": "HLD を承認しました。チェックポイント {0}（{1}）",
  '"larkcode lld" will write the Low Level Design and the chunks. Each chunk must pass these commands, run in a temporary copy of the project, before you see it: {0}':
    '"larkcode lld" で LLD（詳細設計）とチャンクを作成します。各チャンクは、表示される前にプロジェクトの一時コピーで次のコマンドに合格する必要があります：{0}',
  '"larkcode lld" will write the Low Level Design and the chunks. No check commands are set, so chunks will not be built or tested.':
    '"larkcode lld" で LLD（詳細設計）とチャンクを作成します。チェック用コマンドが設定されていないため、チャンクのビルドやテストは行いません。',
  '"larkcode lld" will write a hidden answer key and run these commands on it in a temporary copy of the project: {0}':
    '"larkcode lld" で非公開の解答コードを作成し、プロジェクトの一時コピーで次のコマンドを実行します：{0}',
  '"larkcode lld" will write a hidden answer key. No check commands are set, so nothing will be built or tested.':
    '"larkcode lld" で非公開の解答コードを作成します。チェック用コマンドが設定されていないため、ビルドやテストは行いません。',
  "Approved the LLD ({0} chunks).": "LLD を承認しました（チャンク {0} 個）。",
  'Moving on from "{0}", which you\'d already approved.': "承認済みの「{0}」から先に進みます。",
  'Approved "{0}". Checkpoint {1} at {2}': "「{0}」を承認しました。チェックポイント {1}（{2}）",
  'Committed it to your branch as {0}. Undo it any time with "larkcode revert".':
    'ブランチに {0} としてコミットしました。"larkcode revert" でいつでも取り消せます。',
  "Your own changes are kept in the checkpoint, and later chunks build on them.":
    "あなたの変更はチェックポイントに残り、後のチャンクはそれを土台にします。",
  '"{0}" will be skipped: you\'ve already written it.': "「{0}」はスキップされます。あなたがすでに書いています。",
  "That was the last chunk: the whole plan is built.": "これが最後のチャンクでした。計画はすべて完成です。",
  "Updated the LLD.": "LLD を更新しました。",
  "The re-plan left no chunks to do: the whole plan is built.":
    "計画し直した結果、残りのチャンクはありません。計画はすべて完成です。",
  "lld takes at most one path": "lld に指定できるパスは 1 つまでです",
  "Phase: {0}": "段階：{0}",
  'Chat mode: explain (read-only: nothing may change; "larkcode chat-mode code" leaves it)':
    'チャットモード：explain（読み取り専用：何も変更しません。"larkcode chat-mode code" で終了）',
  ', at "{0}"': "、現在「{0}」",
  ", {0} skipped (you wrote them)": "、スキップ {0} 個（あなたが書いたもの）",
  "Plan: {0} chunks, {1} approved{2}{3}": "計画：チャンク {0} 個、承認済み {1} 個{2}{3}",
  "This chunk changes {0} (line budget {1}).": "このチャンクは {0} を変更します（上限 {1} 行）。",
  "LarkCode's files for this project: {0}": "このプロジェクトの LarkCode のファイル：{0}",
  "Writing the answer key (hidden)...": "解答コード（非公開）を書いています...",
  "Fixing the answer key (attempt {0})...": "解答コードを修正しています（{0} 回目）...",
  "Answer key ready: {0} file{1}, build {2}, tests {3}.":
    "解答コードができました：ファイル {0} 個、ビルド {2}、テスト {3}。",
  "Planning the chunks...": "チャンクを計画しています...",
  "Re-planning (attempt {0})...": "計画し直しています（{0} 回目）...",
  "Warning: {0}": "警告：{0}",
  "about ": "約 ",
  "Low Level Design: {0} (file structure, diagrams, schemas)": "LLD（詳細設計）：{0}（ファイル構成、図、スキーマ）",
  "Plan: {0} chunks, {1}{2} changed lines": "計画：チャンク {0} 個、変更行数 {1}{2}",
  " [boilerplate]": " ［定型コード］",
  "  {0}. {1}{2} ({3} lines: {4})": "  {0}. {1}{2}（{3} 行：{4}）",
  "Each chunk is written when you reach it, and shown only once the project builds with it.":
    "各チャンクは順番が来たときに書かれ、それを加えてプロジェクトがビルドできてから表示されます。",
  'The project builds up to "{0}", which failed its build check; later chunks are unchecked.':
    "プロジェクトは「{0}」の前まではビルドできますが、「{0}」でビルドチェックに失敗しました。それ以降のチャンクは未確認です。",
  "The project builds after every chunk, applied in order.":
    "チャンクを順番に適用し、どのチャンクの後でもプロジェクトがビルドできることを確認しました。",
  "No build command is set, so the chunks weren't build-checked.":
    "ビルドコマンドが設定されていないため、チャンクのビルドは確認していません。",
  "No model of this project sends an API key to a custom endpoint, so there is nothing to allow.":
    "このプロジェクトには、独自のエンドポイントに API キーを送るモデルがないため、許可するものがありません。",
  "Already allowed: {0}": "すでに許可済み：{0}",
  '"larkcode trust" asks before allowing an endpoint, so run it in a terminal.':
    '"larkcode trust" はエンドポイントを許可する前に確認するため、ターミナルで実行してください。',
  "Allowed: {0}": "許可しました：{0}",
  "Not allowed: {0}": "許可していません：{0}",
  "No model calls are logged for this project yet.": "このプロジェクトのモデル呼び出しの記録はまだありません。",
  "Tokens used since {0}:": "{0} 以降のトークン使用量：",
  "Context window, latest request of each role:": "コンテキストウィンドウ（各担当の最新のリクエスト）：",
  "  {0} {1}{2} of {3} ({4}%), {5}": "  {0} {3} 中 {1}{2}（{4}%）、{5}",
  "Chat: the oldest {0} of {1} exchanges are sent as a summary.":
    "チャット：{1} 回のやり取りのうち、古い {0} 回は要約して送信されます。",
  " ({0}% cached)": "（{0}% はキャッシュ）",
  "{0} call{1}, {2} in{3}, {4} out": "呼び出し {0} 回、入力 {2}{3}、出力 {4}",
  'verify takes no arguments (get or show the manual tests), "check <n>..." or "uncheck <n>..." with test numbers, or "skip"':
    'verify に指定できるのは、引数なし（手動テストの作成または表示）、テスト番号を付けた "check <n>..." か "uncheck <n>..."、または "skip" です',
  "Writing manual tests for the chunk...": "チャンクの手動テストを作成しています...",
  "Skipped the manual tests.": "手動テストをスキップしました。",
  "Did test {0} ({1}) work? [y/N] ": "テスト {0}（{1}）はうまくいきましたか？ [y/N] ",
  'Nothing to test by hand in this chunk. Next: run "larkcode approve".':
    'このチャンクには手作業で試すものがありません。次は "larkcode approve" を実行してください。',
  'Every manual test is checked off. Next: run "larkcode approve".':
    'すべての手動テストにチェックが付きました。次は "larkcode approve" を実行してください。',
  'Still to check off: {0}. When a test works, run "larkcode verify check <n>...". If one fails, fix the code yourself (LarkCode reviews your edits when you approve) or "larkcode reject --reason <what failed>".':
    'チェックが残っているテスト：{0}。うまくいったら "larkcode verify check <n>..." を実行してください。失敗した場合は、自分でコードを直すか（承認時に LarkCode が編集を確認します）、"larkcode reject --reason <うまくいかなかった内容>" を実行してください。',
  'Manual tests for "{0}":': "「{0}」の手動テスト：",
  "Prerequisites (do these once, before the tests):": "事前準備（テストの前に一度だけ行ってください）：",
  "  LarkCode made these files for the tests and deletes them when you're done with the tests:":
    "  これらのファイルは LarkCode がテスト用に作成したもので、テストが終わると削除されます：",
  "Test cases:": "テストケース：",
  "      Expect: {0}": "      期待する結果：{0}",
  '"{0}" isn\'t a test number. {1}.': '"{0}" はテスト番号ではありません。{1}。',
  "Usage: larkcode permissions [allow|ask|deny <rule>... | add-dir <folder>... | add-repo <owner/repo>... | remove <rule|folder|repo>... | commands <ask|read-only|all>] [--global] [--project <path>]":
    "使い方：larkcode permissions [allow|ask|deny <rule>... | add-dir <folder>... | add-repo <owner/repo>... | remove <rule|folder|repo>... | commands <ask|read-only|all>] [--global] [--project <path>]",
  "permissions commands takes ask, read-only or all. {0}":
    "permissions commands に指定できるのは ask、read-only、all です。{0}",
  "run more commands without asking": "確認なしで実行するコマンドを増やす",
  "Commands run without asking for {0}: {1}": "{0}で確認なしに実行するコマンド：{1}",
  "only simple ones that read (ask)": "読み取るだけの単純なもの（ask）",
  "every one that only reads (read-only)": "読み取るだけのものすべて（read-only）",
  "every one, even those that delete (all)": "削除するものも含めてすべて（all）",
  'With no rule, the chat reads the project and the extra folders and runs read-only commands there (ls, cat, head, tail, wc, grep, ...) without asking, and reads the attached GitHub repositories. Anything else asks first; "larkcode permissions commands read-only" (or all) asks less. Writing to GitHub is off unless you turn it on ("larkcode github access ask").':
    'ルールがない場合、チャットはプロジェクトと追加フォルダーを読み取り、そこで読み取り専用のコマンド（ls、cat、head、tail、wc、grep など）を確認なしで実行します。添付された GitHub リポジトリも読み取ります。それ以外は先に確認します。確認を減らすには "larkcode permissions commands read-only"（または all）を実行してください。GitHub への書き込みは、"larkcode github access ask" でオンにしない限りオフです。',
  "commands without asking": "確認なしのコマンド",
};
