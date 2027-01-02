/** Japanese for `larkcode help`. The key is the whole English text, so the two change together. */
export const HELP: Readonly<Record<string, string>> = {
  [`LarkCode: build software with an AI that teaches.

Usage: larkcode <command> [options]

Getting started:
  init [path]    Set LarkCode up in a project (default: the current directory):
                 picks models (on a terminal it asks). LarkCode keeps
                 its files outside the project, in your LarkCode folder
                   --mode <learn|pro|custom>   Starting preset (default: learn)
                   --provider <name>           Use this provider's default model for every role
                                               (default: the first one with a key): anthropic,
                                               openai, chatgpt, google, deepseek,
                                               qwen, alibaba-token-plan, kimi, glm, minimax
                                               or ollama
                   --model <id>                Use this model instead of the provider's default
                   --region <global|china>     For qwen, kimi, glm and minimax: use the
                                               mainland-China endpoint (default: global)
                   --force                     Start over where LarkCode is already set up
                   --agent-notes               Also add LarkCode's instructions for AI coding
                                               agents (Cursor, Codex, ...) to AGENTS.md
  keys           List the API keys LarkCode can use, and where each comes from
    set <provider|VAR>         Save a key for every project (asked for, hidden;
                               or piped on stdin), such as "keys set anthropic",
                               or "keys set github" for a GitHub token
    remove <provider|VAR>      Forget a saved key
  chatgpt        Show the ChatGPT account LarkCode is signed in to. Its Plus or Pro
                 plan (the one Codex uses) then runs the "chatgpt" provider's models
    signin                     Sign in, in your browser
                   --new-account               Not the account used last time
    signout                    Sign out here and in ChatGPT
    models                     List the models your plan can run
  models [provider] [path]
                 Show each role's model, or put every role on a provider's model
                   --model <id>                Instead of the provider's default
                   --region <global|china>     The provider's mainland-China endpoint
                   --list                      List the provider's models; changes nothing
                   --search <text>             With --list: only the models that match
  config [path]  Show every project setting: mode, explanations, quizzes, manual
                 tests, chunk size, each role's model and the check commands (the
                 same settings as the desktop app's Settings)
    set <key> <value>... [path]
                               Change settings, saved together, such as
                               "config set depth brief" or "config set
                               models.all openai-compatible:qwen3
                               models.all.baseUrl http://localhost:1234/v1".
                               Setting mode also applies its preset
    unset <key> [path]         Remove an optional setting, such as a role's
                               model, models.planner.baseUrl or checks.test
  language [en|ja|auto]
                 Show or change the language LarkCode's own text is in, here and
                 in the desktop app (auto: this computer's language)
  doctor [path]  Check that everything LarkCode needs is set up, and say how to
                 fix what isn't

Working on a project:
  hld <request>  Have the planner write the High Level Design (spec.md)
                 for what you want to build, asking clarifying questions first.
                 "spec" does the same
                   --feedback <text>           Revise the current HLD instead
  change <what>  Have a small change (up to about 200 lines) written in one chunk,
                 with no HLD or LLD, once the task before it is finished
  approve [path] Approve whatever is waiting for you: the HLD, the LLD, the
                 current chunk or a re-plan. If you edited the chunk, LarkCode
                 reviews your edits first; if you changed direction, it updates
                 the rest of the plan. Then shows the next chunk
  fix [path]     Have a problem in the current chunk fixed, keeping its approach
                   --problem <text>            What is wrong with it (asked if not given)
                   --discard-edits             Even if you have changed the chunk's files
  reject [path]  Reject the current chunk and get a different approach, or turn
                 down a proposed re-plan (the old plan stays)
                   --reason <why>              Why, such as "too complex" (asked if not given)
                   --discard-edits             Even if you have changed the chunk's files
  review         Show the review of your edits to the current chunk
    accept <n>                 Apply LarkCode's proposed fix or completion
    reject <n>                 Keep your code as it is
    answer <n> <kind>          Say what an edit is: partial, bug, style,
                               early-work or direction-change
  lld [path]     Write the Low Level Design (lld.md) and the chunks; each
                 chunk is written and built when you reach it. Shows the LLD's
                 chunks once written. "plan" does the same
                   --feedback <text>           Rewrite the LLD to address this
  replan [path]  Update the rest of the plan after a change of direction, or show
                 the proposed plan diff
                   --feedback <text>           Revise the proposed re-plan
  quiz           Take the multiple-choice quiz on the current chunk (on a
                 terminal it asks each question, then grades your answers);
                 after a failed round, run it again for new questions
    answer <answer>...         Answer every question at once, in order, each
                               with a choice's letter (A, B...)
    skip                       Skip the quiz, where quizzes are optional
  verify         Get manual tests for the current chunk, to try by hand (on a
                 terminal it asks about each one); check them off, then approve
    check <n>...               Check off the tests that worked
    uncheck <n>...             Put tests back on the list
    skip                       Skip them, where manual tests are optional
  reexplain [path]
                 Explain the current chunk again, another way
                   --focus <what>              What you found unclear
  next [path]    Write the current chunk into your files and show it with its
                 explanation (shows it again if it is already waiting)
  back [path]    Take the current chunk out of your files and reopen the previous one
                   --discard-edits             Even if you have changed its files
                   --to <chunk>                Go back to an earlier chunk (such as 007)
                                               and continue from there; saves a checkpoint
  restart plan|spec|fresh [path]
                 Start the task over from any phase: the LLD's review (every
                 chunk undone), the HLD's review (LLD dropped too), or a blank
                 request; everything is saved in a checkpoint first
  recover [repair|restore|reset] [path]
                 When LarkCode's files for a project are broken: show what is
                 wrong, then fix what can be fixed in place (repair), restore
                 them from the newest sound checkpoint (restore), or remove them
                 to set the project up again (reset). The old files are saved
                 first; your code is never changed
  migrate [path...]
                 Move projects from older versions to the new layout: LarkCode's
                 files go from .harness/ in the project to your LarkCode folder.
                 Any other command, or opening the project in the app, does this
                 for that project too
  skills [path]  List the AGENTS.md / CLAUDE.md instructions and the skills the
                 models are given, the skills the current task uses, and any
                 left out and why
  history [path] List the approved chunks' commits on your branch (each approved
                 chunk is its own commit), with the files each changed
  usage [path]   Show the tokens the project's model calls have used, for each
                 role: input (and how much the prompt cache served) and
                 output, and how full its context window was last time
  revert <commit> [file...]
                 Undo a chunk's commit, or only some of its files, with a new
                 commit; later changes to those files are kept
                   --path <dir>                The project (default: the current directory)
  status [path]  Show where the session is, what to do next, and where LarkCode
                 keeps its files for the project
                   --json                      As JSON, for scripts and agent tools
  chat-mode [code|plan|explain] [path]
                 Show the chat's mode, or switch it. Explain mode is read-only:
                 LarkCode only explains, refuses every command that would change
                 the project or the session, and the Claude Code plugin denies
                 edits and shell commands, until you switch back
  hook <event>   Claude Code plugin hooks; reads the hook's JSON on stdin
    pre-tool-use               Deny Edit/Write calls the session doesn't allow:
                               files outside the current chunk, more lines than
                               its budget, or code before a chunk is open; in
                               explain mode, every edit and shell command
    session-start              Tell Claude about the LarkCode session
  check-models [path]
                 Send a sample planner prompt to each model the project uses
                 and check that the replies pass schema validation
                   --provider <{providers}>
                   --model <id>                Check this model instead of the configured ones
                   --base-url <url>            API endpoint (required for openai-compatible; ollama defaults to localhost)
                   --api-key-env <VAR>         Read the API key from this variable
  trust [path]   Allow the custom endpoints (baseUrl) in the project's config.json to
                 receive your API keys; LarkCode asks before using a new one
  permissions    Show what the chat may read and run without asking, for this
                 project and every project (rules work like Claude Code's)
    allow|ask|deny <rule>...   Add rules such as "Read(~/notes/**)", "Bash(git log:*)"
                               or "Bash(npm test)"; deny wins, then ask, then allow
    add-dir <folder>...        Let the chat read and look around in another folder
    add-repo <owner/repo>...   Attach a GitHub repository the chat reads for context
    remove <rule|folder|repo>...
                               Take a rule, a folder or a repository out again
                   --global                    For every project, not just this one
                   --project <path>            For that project (default: this folder)
  github         Show the GitHub connection (token from "keys set github") and
                 whether the chat may write to GitHub
    access <off|ask|allow>     Let the chat write files to branches, open pull
                               requests and issues, and comment: never, after
                               you approve each write, or without asking
                   --project <path>            For that project only (default: every project)

Options:
  -h, --help     Show this help
  -v, --version  Show the version`]: `LarkCode：教えてくれる AI と一緒にソフトウェアを作るツール。

使い方：larkcode <command> [options]

はじめに：
  init [path]    プロジェクトに LarkCode をセットアップします（既定：現在のディレクトリ）。
                 モデルも選びます（ターミナルでは質問します）。LarkCode のファイルは
                 プロジェクトの外の LarkCode フォルダーに保存されます
                   --mode <learn|pro|custom>   最初のプリセット（既定：learn）
                   --provider <name>           すべての担当にこのプロバイダーの既定のモデルを使う
                                               （既定：キーがある最初のもの）：anthropic、
                                               openai、chatgpt、google、deepseek、
                                               qwen、alibaba-token-plan、kimi、glm、minimax、
                                               ollama
                   --model <id>                プロバイダーの既定ではなくこのモデルを使う
                   --region <global|china>     qwen、kimi、glm、minimax 用：中国本土の
                                               エンドポイントを使う（既定：global）
                   --force                     セットアップ済みの場所で最初からやり直す
                   --agent-notes               AI コーディングエージェント（Cursor、Codex など）
                                               向けの LarkCode の指示を AGENTS.md にも追加する
  keys           LarkCode が使える API キーと、その取得元を一覧表示します
    set <provider|VAR>         すべてのプロジェクト用にキーを保存する（入力は非表示。
                               標準入力からも可）。例："keys set anthropic"。
                               GitHub トークンは "keys set github"
    remove <provider|VAR>      保存したキーを削除する
  chatgpt        LarkCode がサインインしている ChatGPT アカウントを表示します。Plus か Pro
                 プラン（Codex と同じもの）で "chatgpt" プロバイダーのモデルを実行できます
    signin                     ブラウザーでサインインする
                   --new-account               前回とは別のアカウントを使う
    signout                    ここと ChatGPT の両方でサインアウトする
    models                     プランで実行できるモデルを一覧表示する
  models [provider] [path]
                 各担当のモデルを表示するか、すべての担当を 1 つのプロバイダーのモデルにします
                   --model <id>                プロバイダーの既定以外のモデル
                   --region <global|china>     プロバイダーの中国本土用エンドポイント
                   --list                      プロバイダーのモデルを一覧表示する（何も変更しない）
                   --search <text>             --list と併用：一致するモデルだけを表示
  config [path]  プロジェクトの設定をすべて表示します：モード、説明、クイズ、手動テスト、
                 チャンクサイズ、各担当のモデル、チェック用コマンド（デスクトップアプリの
                 「設定」と同じ内容）
    set <key> <value>... [path]
                               設定をまとめて変更する。例：
                               "config set depth brief"、"config set
                               models.all openai-compatible:qwen3
                               models.all.baseUrl http://localhost:1234/v1"。
                               mode を設定するとプリセットも適用されます
    unset <key> [path]         任意の設定を外す。例：担当のモデル、
                               models.planner.baseUrl、checks.test
  language [en|ja|auto]
                 LarkCode 自体の言語を表示または変更します。デスクトップアプリと共通です
                 （auto：このコンピューターの言語）
  doctor [path]  LarkCode に必要なものが揃っているかを確認し、足りないものの直し方を
                 表示します

プロジェクトでの作業：
  hld <request>  作りたいものの HLD（基本設計、spec.md）を計画担当が作成します。先に
                 確認の質問をします。"spec" も同じです
                   --feedback <text>           今の HLD を修正する
  change <what>  小さな変更（約 200 行まで）を、HLD や LLD なしで 1 つのチャンクに書きます。
                 前のタスクが終わってから使えます
  approve [path] 確認待ちのもの（HLD、LLD、今のチャンク、計画の変更案）を承認します。
                 チャンクを編集した場合は、先に LarkCode が編集を確認します。方針を
                 変えた場合は、計画の残りも更新します。その後、次のチャンクを表示します
  fix [path]     今のチャンクの方法は変えずに、問題を直します
                   --problem <text>            問題の内容（省略すると質問します）
                   --discard-edits             チャンクのファイルを変更していても実行する
  reject [path]  今のチャンクを却下して別の方法を求めるか、計画の変更案を却下します
                 （元の計画が残ります）
                   --reason <why>              理由。例："複雑すぎる"（省略すると質問します）
                   --discard-edits             チャンクのファイルを変更していても実行する
  review         今のチャンクへのあなたの編集のレビューを表示します
    accept <n>                 LarkCode の修正案や補完案を適用する
    reject <n>                 自分のコードをそのまま残す
    answer <n> <kind>          編集の種類を伝える：partial、bug、style、
                               early-work、direction-change
  lld [path]     LLD（詳細設計、lld.md）とチャンクを作成します。各チャンクは順番が来たときに
                 書かれ、ビルドされます。作成後はチャンクの一覧を表示します。"plan" も同じです
                   --feedback <text>           この内容に沿って LLD を書き直す
  replan [path]  方針の変更後に計画の残りを更新するか、計画の変更案の差分を表示します
                   --feedback <text>           計画の変更案を修正する
  quiz           今のチャンクの選択式クイズを受けます（ターミナルでは 1 問ずつ質問し、
                 最後に採点します）。不合格の場合、もう一度実行すると新しい問題が出ます
    answer <answer>...         すべての質問に順番どおりにまとめて回答する。
                               選択肢の文字（A、B...）で指定
    skip                       クイズが任意の場合にスキップする
  verify         今のチャンクを手作業で試すための手動テストを作成します（ターミナルでは
                 1 つずつ質問します）。チェックを付けてから承認してください
    check <n>...               うまくいったテストにチェックを付ける
    uncheck <n>...             テストのチェックを外す
    skip                       手動テストが任意の場合にスキップする
  reexplain [path]
                 今のチャンクを別の言い方でもう一度説明します
                   --focus <what>              わかりにくかった点
  next [path]    今のチャンクをファイルに書き込み、説明と一緒に表示します（すでに待機中なら
                 もう一度表示します）
  back [path]    今のチャンクをファイルから取り除き、前のチャンクを開き直します
                   --discard-edits             ファイルを変更していても実行する
                   --to <chunk>                以前のチャンク（007 など）に戻り、そこから
                                               続ける。チェックポイントを保存します
  restart plan|spec|fresh [path]
                 どの段階からでもタスクをやり直します：LLD の確認（すべてのチャンクを
                 元に戻す）、HLD の確認（LLD も破棄）、またはまっさらな依頼。先にすべてを
                 チェックポイントに保存します
  recover [repair|restore|reset] [path]
                 プロジェクトの LarkCode のファイルが壊れたとき：問題を表示し、直せるものを
                 その場で修復するか（repair）、最新の正常なチェックポイントから復元するか
                 （restore）、削除してセットアップし直します（reset）。先に古いファイルを
                 保存します。コードは変更しません
  migrate [path...]
                 古いバージョンのプロジェクトを新しい構成に移します。LarkCode のファイルを、
                 プロジェクト内の .harness/ から LarkCode フォルダーに移動します。ほかの
                 コマンドを実行するか、アプリでプロジェクトを開いても同じ処理を行います
  skills [path]  モデルに渡される AGENTS.md / CLAUDE.md の指示とスキル、今のタスクが使う
                 スキル、除外されたものとその理由を一覧表示します
  history [path] ブランチにある承認済みチャンクのコミット（チャンクごとに 1 コミット）と、
                 変更したファイルを一覧表示します
  usage [path]   プロジェクトのモデル呼び出しで使ったトークンを担当ごとに表示します：
                 入力（プロンプトキャッシュの分も）、出力、前回のコンテキストウィンドウの
                 使用率
  revert <commit> [file...]
                 チャンクのコミットの全体または一部のファイルを、新しいコミットで
                 取り消します。その後の変更は残ります
                   --path <dir>                プロジェクト（既定：現在のディレクトリ）
  status [path]  セッションの状況、次にすること、プロジェクトの LarkCode のファイルの
                 保存場所を表示します
                   --json                      スクリプトやエージェント用に JSON で表示
  chat-mode [code|plan|explain] [path]
                 チャットのモードを表示または切り替えます。explain（解説）モードは読み取り
                 専用です。LarkCode は説明だけを行い、プロジェクトやセッションを変更する
                 コマンドをすべて拒否します。Claude Code プラグインも、モードを戻すまで編集と
                 シェルコマンドを拒否します
  hook <event>   Claude Code プラグインのフック。標準入力からフックの JSON を読み取ります
    pre-tool-use               セッションが許可しない Edit/Write を拒否する：
                               今のチャンク以外のファイル、上限を超える行数、
                               チャンクを開く前のコード。explain モードでは
                               すべての編集とシェルコマンド
    session-start              LarkCode のセッションについて Claude に伝える
  check-models [path]
                 プロジェクトが使う各モデルに計画担当のサンプルプロンプトを送り、
                 応答がスキーマの検証に通ることを確認します
                   --provider <{providers}>
                   --model <id>                設定済みのモデルの代わりにこのモデルを確認する
                   --base-url <url>            API のエンドポイント（openai-compatible では必須。ollama の既定は localhost）
                   --api-key-env <VAR>         この変数から API キーを読み取る
  trust [path]   プロジェクトの config.json にある独自のエンドポイント（baseUrl）に API キーを
                 送ることを許可します。新しいものを使う前には確認します
  permissions    チャットが確認なしで読み取り・実行できるものを、このプロジェクトと
                 すべてのプロジェクトについて表示します（ルールは Claude Code と同じ形式）
    allow|ask|deny <rule>...   ルールを追加する。例："Read(~/notes/**)"、"Bash(git log:*)"、
                               "Bash(npm test)"。deny、ask、allow の順に優先
    add-dir <folder>...        チャットに別のフォルダーの読み取りを許可する
    add-repo <owner/repo>...   チャットが参考として読む GitHub リポジトリを添付する
    remove <rule|folder|repo>...
                               ルール、フォルダー、リポジトリを外す
                   --global                    このプロジェクトだけでなく、すべてのプロジェクト
                   --project <path>            指定したプロジェクト（既定：このフォルダー）
  github         GitHub の接続（トークンは "keys set github"）と、チャットが GitHub に
                 書き込めるかを表示します
    access <off|ask|allow>     ブランチへのファイルの書き込み、プルリクエストや issue の
                               作成、コメントをチャットに許可する：しない、毎回承認、
                               確認なし
                   --project <path>            このプロジェクトだけ（既定：すべてのプロジェクト）

オプション：
  -h, --help     このヘルプを表示
  -v, --version  バージョンを表示`,
};
