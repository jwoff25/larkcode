/** Japanese for the engine's messages and document headings. Keys are the English texts; see `Catalogue`. */
export const CORE: Readonly<Record<string, string>> = {
  "{0}: done in {1}": "{0}：{1}で完了",
  "{0}: stopped after {1}": "{0}：{1}で停止",
  Planner: "計画担当",
  Chunker: "チャンク担当",
  Explainer: "解説担当",
  Reviewer: "レビュー担当",
  Quizmaster: "クイズ担当",
  "{0} is writing its answer: {1} characters so far": "{0}が回答を書いています（これまでに {1} 文字）",
  "{0} is thinking: {1} characters of reasoning so far": "{0}が考えています（これまでに {1} 文字）",
  "Waiting for the {0}...": "{0}を待っています...",
  "{0} answered in {1}": "{0}が {1}で回答しました",
  "{0} stopped after {1}": "{0}が {1}で停止しました",
  "This alternative adds older releases than the current ones: {0}. I'm asking the chunker to start on the current versions instead.":
    "この代替案は現在のものより古いバージョンを追加しています：{0}。代わりに現在のバージョンで始めるよう、チャンク担当に頼んでいます。",
  "This version still fails its checks after {0} attempts, so ":
    "このバージョンは {0} 回試してもまだチェックに失敗するため、",
  "{0}\nSo ": "{0}\nそのため、",
  "LarkCode is showing the attempt that got furthest instead of stopping. ":
    "LarkCode は止まらずに、最も先まで進んだものを表示しています。",
  "Ask in the chat to fix it (it can read the error and the project), or reject the chunk and say what's wrong.":
    "チャットで修正を依頼するか（エラーとプロジェクトを読めます）、問題点を伝えてチャンクを却下してください。",
  'No alternative to chunk {0} passed LarkCode\'s checks after {1} attempts:\n{2}\nRun "larkcode next" to try again, or "larkcode back" to return to the previous chunk.':
    'チャンク {0} の代替案は、{1} 回試しても LarkCode のチェックに合格しませんでした：\n{2}\nもう一度試すには "larkcode next"、前のチャンクに戻るには "larkcode back" を実行してください。',
  "Comparing the screen before and after the fix took too long, so try the fix yourself.":
    "修正前後の画面の比較に時間がかかりすぎたため、修正を自分で試してください。",
  "I compared the screen before and after the fix, and it isn't right yet:\n{0}":
    "修正前後の画面を比較しましたが、まだ正しくありません：\n{0}",
  "A second try at the fix was no better, so I kept the first.":
    "2 回目の修正でも良くならなかったため、1 回目の修正を残しました。",
  "Still open after the fix, so have a look at it yourself:\n{0}":
    "修正後もまだ残っている点があるので、自分で確認してください：\n{0}",
  "A second try at the fix couldn't be finished, so I kept the first. Still open:\n{0}":
    "2 回目の修正を完了できなかったため、1 回目の修正を残しました。まだ残っている点：\n{0}",
  "The answer key adds older releases than the current ones: {0}. I'm asking the planner to start on the current versions instead.":
    "解答コードは現在のものより古いバージョンを追加しています：{0}。代わりに現在のバージョンで始めるよう、計画担当に頼んでいます。",
  "{0} Planning goes on with the answer key as it is.": "{0} 解答コードはそのままで計画を続けます。",
  "LarkCode couldn't run the answer key's checks ({0}). That looks like the environment rather than the code, so planning goes on without them. Check the \"checks\" commands in Settings.":
    "LarkCode は解答コードのチェックを実行できませんでした（{0}）。コードではなく環境が原因のようなので、チェックなしで計画を続けます。「設定」のチェック用コマンドを確認してください。",
  "The answer key still failed its checks ({0}). Planning goes on with it anyway, so expect to fix that when the chunks get there.":
    "解答コードはまだチェックに失敗します（{0}）。このまま計画を続けるので、該当するチャンクで修正が必要になる見込みです。",
  "Looking for your edits to the chunk": "チャンクへのあなたの編集を探しています",
  "You'd already approved this chunk and haven't changed it, so I'm moving on.":
    "このチャンクは承認済みで変更もないため、先に進みます。",
  "You didn't change the chunk's code, so I'm approving it as it is.":
    "チャンクのコードに変更がないため、そのまま承認します。",
  "needs an answer": "回答が必要",
  "accept or reject": "採用か却下",
  'The review of your edits to "{0}" still needs you:\n{1}\nSee it with "larkcode review", then answer with "larkcode review answer <n> <kind>" or decide with "larkcode review accept|reject <n>".':
    '「{0}」へのあなたの編集のレビューに、まだ対応が必要です：\n{1}\n内容は "larkcode review" で確認できます。回答は "larkcode review answer <n> <kind>"、判断は "larkcode review accept|reject <n>" で行ってください。',
  "Committing the chunk to your branch": "チャンクをブランチにコミットしています",
  "Keeping the chunk's explanations as margin notes": "チャンクの説明を注釈として残しています",
  "You changed this chunk, so {0} after it {1}: I'll write {2} again on top of your change, and you'll approve {3} again.":
    "このチャンクを変更したため、後に続く{0}は無効になります。変更に合わせて書き直すので、もう一度承認してください。",
  "the approved chunk": "承認済みのチャンク",
  "the {0} approved chunks": "承認済みのチャンク {0} 個",
  "no longer stands": "無効",
  "no longer stand": "無効",
  "no checkpoint before the chunk": "チャンクの前のチェックポイントがありません",
  'Didn\'t commit "{0}" to your branch: {1}.': "「{0}」をブランチにコミットしませんでした：{1}。",
  'Couldn\'t commit "{0}" to your branch: {1}': "「{0}」をブランチにコミットできませんでした：{1}",
  "Couldn't keep this chunk's explanations as margin notes: {0}": "このチャンクの説明を注釈として残せませんでした：{0}",
  "A message can carry at most {0} files; this one has {1}.":
    "1 件のメッセージに添付できるファイルは {0} 個までですが、{1} 個あります。",
  "The text files on this message add up to {0}; the limit is {1}. Attach fewer or smaller files, or the parts that matter.":
    "このメッセージのテキストファイルの合計は {0} で、上限は {1} です。ファイルを減らすか、小さいファイルや必要な部分だけを添付してください。",
  "The attached file `{0}` is no longer where LarkCode saved it ({1}). Attach it again.":
    "添付ファイル `{0}` が、LarkCode が保存した場所（{1}）に見つかりません。もう一度添付してください。",
  "The attached file `{0}` ({1}) was changed after it was attached. Attach it again.":
    "添付ファイル `{0}`（{1}）は、添付した後に変更されています。もう一度添付してください。",
  "`{0}` is not an image.": "`{0}` は画像ではありません。",
  "save a request for later": "依頼を後のために保存する",
  "Say what to build, so LarkCode can save it.": "LarkCode が保存できるように、作りたいものを伝えてください。",
  "change a saved request": "保存した依頼を変更する",
  "That request is no longer waiting.": "その依頼はもう待機していません。",
  "There is no plan to add it to, so it can only be a plan of its own.":
    "追加先の計画がないため、単独の計画にすることしかできません。",
  "Its change to the plan isn't ready to approve.": "計画への変更は、まだ承認できる状態ではありません。",
  "Its change to the plan isn't ready to change.": "計画への変更は、まだ変更を依頼できる状態ではありません。",
  "This conversation is getting long, so I'm summarizing the older messages to make room. They stay in the chat for you.":
    "会話が長くなってきたので、古いメッセージを要約して空きを作っています。チャットにはそのまま残ります。",
  "I couldn't summarize them, so I'm answering without the oldest ones this time. {0}":
    "要約できなかったため、今回は最も古いメッセージを除いて回答します。{0}",
  "Not allowed: explain mode changes nothing, so it can't write to GitHub.":
    "許可されていません。解説モードでは何も変更しないため、GitHub に書き込めません。",
  "look at your running app and the Terminal panel": "実行中のアプリと「ターミナル」パネルを見る",
  "It may follow links out of the project and the extra folders":
    "プロジェクトと追加フォルダーの外へのリンクをたどることがあります",
  "Not allowed to {0}": "許可されていない操作：{0}",
  "Not allowed: {0}.": "許可されていません：{0}。",
  "Not allowed: this needs the user's permission, and they can't be asked here.":
    "許可されていません。ユーザーの許可が必要ですが、ここでは確認できません。",
  "You didn't allow LarkCode to {0}": "許可されなかった操作：{0}",
  " They said: {0}": " ユーザーの返答：{0}",
  "The user didn't allow this.{0}": "ユーザーが許可しませんでした。{0}",
  "No GitHub token is connected, so LarkCode can't write to GitHub. Connect one in GitHub settings.":
    "GitHub トークンが接続されていないため、LarkCode は GitHub に書き込めません。GitHub の設定で接続してください。",
  "read `{0}`": "`{0}` を読み取る",
  "{0} in {1} on GitHub": "GitHub の {1} で次を行う：{0}",
  "run `{0}` in `{1}`": "`{1}` で `{0}` を実行する",
  "{0} doesn't exist.": "{0} は存在しません。",
  "{0} isn't a folder, so the command can't run there.":
    "{0} はフォルダーではないため、そこでコマンドを実行できません。",
  "Running `{0}` for {1}{2}": "`{0}` を実行中（{1}経過）{2}",
  "`{0}` ran for {1}": "`{0}` を{1}実行しました",
  "{0}\n\nI'm fixing it in the chunk on show: I'll write the chunk again with the fix and show it to you.":
    "{0}\n\n表示中のチャンクで修正します。修正を加えてチャンクを書き直し、もう一度お見せします。",
  "start a new task": "新しいタスクを始める",
  "split a request into chunks": "依頼をチャンクに分ける",
  "start a small change": "小さな変更を始める",
  "Try what you asked for and check that it works.": "依頼した内容を試して、動くことを確認してください。",
  "A small change, done in one chunk without a design or a plan.":
    "設計や計画なしで、1 つのチャンクで行う小さな変更です。",
  "## What you asked for": "## 依頼内容",
  "## What it takes": "## 必要な作業",
  "That offer isn't open any more. Send the request again to start over.":
    "その提案はもう有効ではありません。やり直すには、依頼をもう一度送ってください。",
  'Choose API keys… in the desktop app, or run "larkcode chatgpt signin".':
    'デスクトップアプリでは「API キー…」を選んでください。コマンドラインでは "larkcode chatgpt signin" を実行してください。',
  "You aren't signed in to ChatGPT.": "ChatGPT にサインインしていません。",
  "Couldn't list your ChatGPT plan's models: {0}": "ChatGPT プランのモデル一覧を取得できませんでした：{0}",
  "ChatGPT's list of models wasn't what LarkCode expected.":
    "ChatGPT のモデル一覧が LarkCode の想定した形式ではありませんでした。",
  "{0} isn't a valid ChatGPT sign-in file. Delete it and sign in again.":
    "{0} は有効な ChatGPT のサインインファイルではありません。削除して、もう一度サインインしてください。",
  "ChatGPT allows this for Plus and Pro plans only. If you have one, sign out of chatgpt.com in your browser, then try again.":
    "ChatGPT がこれを許可しているのは Plus と Pro プランだけです。お持ちの場合は、ブラウザーで chatgpt.com からサインアウトして、もう一度試してください。",
  "ChatGPT didn't say who signed in. Try again.":
    "ChatGPT からサインインしたユーザーの情報が届きませんでした。もう一度試してください。",
  "That is a different ChatGPT account from the saved one. Choose to use a different account.":
    "保存済みのアカウントとは別の ChatGPT アカウントです。「別のアカウントを使う」を選んでください。",
  "You signed in, but LarkCode wasn't allowed to use your ChatGPT plan. Sign in again and allow plan usage (it needs ChatGPT Plus or Pro).":
    "サインインしましたが、LarkCode に ChatGPT プランの使用が許可されませんでした。もう一度サインインして、プランの使用を許可してください（ChatGPT Plus または Pro が必要です）。",
  "You're signed in. You can close this tab and go back to LarkCode.":
    "サインインしました。このタブを閉じて LarkCode に戻ってください。",
  "The sign-in didn't finish. Go back to LarkCode to see why.":
    "サインインが完了しませんでした。理由は LarkCode に戻って確認してください。",
  "ChatGPT didn't confirm the sign-out (HTTP {0}).": "ChatGPT がサインアウトを確認できませんでした（HTTP {0}）。",
  "ChatGPT didn't allow LarkCode to stay signed in. Try again.":
    "ChatGPT が LarkCode のサインイン状態の維持を許可しませんでした。もう一度試してください。",
  "The ChatGPT sign-in was declined.": "ChatGPT のサインインが拒否されました。",
  " If it keeps failing, choose to use a different account to connect afresh.":
    " 失敗が続く場合は、「別のアカウントを使う」を選んで接続し直してください。",
  "ChatGPT didn't complete the sign-in ({0}). Try again.{1}":
    "ChatGPT がサインインを完了しませんでした（{0}）。もう一度試してください。{1}",
  "no code": "コードなし",
  "ChatGPT answered for a different connection. Try again.":
    "ChatGPT から別の接続への応答が届きました。もう一度試してください。",
  "ChatGPT didn't register LarkCode. Try again.":
    "ChatGPT に LarkCode を登録できませんでした。もう一度試してください。",
  "Your ChatGPT sign-in has ended.": "ChatGPT のサインインの有効期限が切れました。",
  "ChatGPT refused the sign-in (invalid_grant).": "ChatGPT がサインインを拒否しました（invalid_grant）。",
  "ChatGPT refused the sign-in ({0}). Try again.":
    "ChatGPT がサインインを拒否しました（{0}）。もう一度試してください。",
  "HTTP {0}": "HTTP {0}",
  "ChatGPT's sign-in reply wasn't what LarkCode expected. Try again.":
    "ChatGPT のサインインの応答が LarkCode の想定した形式ではありませんでした。もう一度試してください。",
  "ChatGPT's proof of who signed in didn't check out. Try again.":
    "サインインしたユーザーを証明する ChatGPT の情報を検証できませんでした。もう一度試してください。",
  "ChatGPT's sign-in keys couldn't be read. Try again.":
    "ChatGPT のサインイン用の鍵を読み取れませんでした。もう一度試してください。",
  "ChatGPT's sign-in service isn't answering properly. Try again shortly.":
    "ChatGPT のサインインサービスが正常に応答していません。しばらくしてからもう一度試してください。",
  "Couldn't reach ChatGPT's sign-in service: {0}": "ChatGPT のサインインサービスに接続できませんでした：{0}",
  "The ChatGPT sign-in was cancelled.": "ChatGPT のサインインがキャンセルされました。",
  "The ChatGPT sign-in took too long. Try again.":
    "ChatGPT のサインインに時間がかかりすぎました。もう一度試してください。",
  "Couldn't start the sign-in: {0}": "サインインを開始できませんでした：{0}",
  "I couldn't try `{0}` in the copy LarkCode checks the chunk in, so run it yourself.":
    "LarkCode がチャンクを確認するコピーでは `{0}` を試せなかったため、自分で実行してください。",
  "A test failed once and passed when run again, so it depends on timing or on another test: {0}":
    "一度失敗したテストが、再実行すると成功しました。タイミングか別のテストに依存しています：{0}",
  "it was not found": "見つかりませんでした",
  'Could not run "{0}" ({1}). Check that it is installed and on PATH, or change the project\'s check commands in Settings.':
    '"{0}" を実行できませんでした（{1}）。インストールされていて PATH にあることを確認するか、「設定」でプロジェクトのチェック用コマンドを変更してください。',
  "timed out": "時間切れになりました",
  "failed (exit code {0})": "失敗しました（終了コード {0}）",
  "The {0} command `{1}` {2}{3}": "{0} コマンド `{1}` が{2}{3}",
  "Running {0} ({1})...": "{0} を実行しています（{1}）...",
  "{0} {1} in {2}": "{0} が{1}（{2}）",
  "Running `{0}`": "`{0}` を実行中",
  passed: "成功しました",
  'Chunk {0} couldn\'t be rewritten to fit your changes after {1} attempts:\n{2}\nRun "larkcode next" to try again, or "larkcode back" to return to the previous chunk.':
    '{1} 回試しましたが、チャンク {0} をあなたの変更に合わせて書き直せませんでした：\n{2}\nもう一度試すには "larkcode next"、前のチャンクに戻るには "larkcode back" を実行してください。',
  "The chunker's diagnosis: {0}": "チャンク担当の診断：{0}",
  "This chunk adds older releases than the current ones: {0}. I'm asking the chunker to start on the current versions instead.":
    "このチャンクは現在のものより古いバージョンを追加しています：{0}。代わりに現在のバージョンで始めるよう、チャンク担当に頼んでいます。",
  "The checks crashed inside {0} the first time but passed when run again, so that was a flaky failure in the package, not this chunk's code.":
    "最初のチェックは {0} の内部でクラッシュしましたが、再実行すると成功しました。このチャンクのコードではなく、パッケージの不安定な動作が原因です。",
  "{0}. It failed before this chunk too, so nothing could be built or tested. I'm asking the chunker to fix the dependencies as part of this chunk.":
    "{0}。このチャンクの前から失敗していたため、ビルドもテストもできませんでした。このチャンクで依存関係も直すよう、チャンク担当に頼んでいます。",
  "This chunk adds {0} before any of its code uses {1}; LarkCode kept it because it builds.":
    "このチャンクは、コードで使う前に {0} を追加しています。ビルドできるため、LarkCode はそのまま残しました。",
  "This chunk still fails its checks after {0}, so ": "このチャンクは{0}試してもまだチェックに失敗するため、",
  "one attempt": " 1 回",
  "{0} attempts": " {0} 回",
  "The tests": "テスト",
  "The build": "ビルド",
  Setup: "セットアップ",
  "{0} already failed the same way before this chunk, so LarkCode didn't count it against the chunk. {1}":
    "{0}はこのチャンクの前から同じように失敗していたため、LarkCode はこのチャンクの問題として数えませんでした。{1}",
  "it uses {0} without adding {1} to the dependencies": "依存関係に追加せずに {0} を使っている",
  "it adds {0} before anything uses {1}": "使う前に {0} を追加している",
  "nothing in the program uses {0} yet, so you couldn't try {1}":
    "プログラムのどこからもまだ {0} が使われておらず、試すことができない",
  "Attempt {0} at this chunk isn't right yet: {1}. I'm sending it back to the chunker with the details.":
    "このチャンクの {0} 回目の案はまだ正しくありません：{1}。詳細を添えてチャンク担当に戻します。",
  ", and ": "、また",
  "{0} and {1}": "{0} と {1}",
  "git is in the middle of {0}": "git が{0}の途中です",
  "revert a chunk": "チャンクを取り消す",
  "git is in the middle of {0}. Finish or abort it, then try again.":
    "git が{0}の途中です。完了または中止してから、もう一度試してください。",
  '"{0}" didn\'t change {1}, so there is nothing to revert there.':
    "「{0}」は {1} を変更していないため、取り消すものがありません。",
  "{0} {1} changes that aren't committed yet. Approve or undo the chunk you're on (or commit or discard those changes) first, then revert.":
    "{0} にまだコミットされていない変更があります。先に今のチャンクを承認するか元に戻して（または変更をコミットするか破棄して）から、取り消してください。",
  'Later changes to {0} overlap "{1}", so LarkCode can\'t take it out cleanly. Change those files by hand instead.':
    "{0} へのその後の変更が「{1}」と重なっているため、LarkCode はきれいに取り除けません。代わりに手作業でファイルを変更してください。",
  '"{0}" is already reverted there.': "「{0}」はすでに取り消されています。",
  "{0} matches more than one chunk commit. Use more of the sha.":
    "{0} に一致するチャンクのコミットが複数あります。sha をもう少し長く指定してください。",
  "{0} isn't one of LarkCode's chunk commits on this branch. See them with \"larkcode history\".":
    '{0} は、このブランチにある LarkCode のチャンクのコミットではありません。一覧は "larkcode history" で確認できます。',
  'You\'ve changed {0} since this chunk was presented, and {1} would undo those changes. Approve the chunk to keep them, or add --discard-edits (as in "larkcode {2} --discard-edits") to lose them.':
    'このチャンクが提示された後に {0} が変更されています。{1}とその変更が失われます。変更を残すにはチャンクを承認してください。変更を破棄してよければ、"larkcode {2} --discard-edits" のように --discard-edits を付けてください。',
  "going back": "戻る",
  "rejecting it": "却下する",
  "Undo your changes to those files first, or approve the chunk to keep them.":
    "先にこれらのファイルへの変更を元に戻すか、チャンクを承認して変更を残してください。",
  "Undo your changes to those files, then have the chunk written again.":
    "これらのファイルへの変更を元に戻してから、チャンクをもう一度書かせてください。",
  "You've changed {0} since this chunk was presented, and the fixed version would overwrite your changes. {1}":
    "このチャンクが提示された後に {0} が変更されており、修正版を書き込むとその変更が上書きされます。{1}",
  "The chunk passes its build and tests, and its reviews have had their time, so here it is. {0}":
    "チャンクはビルドとテストに合格し、レビューの制限時間も過ぎたため、表示します。{0}",
  "They hadn't finished, so look at it yourself when you try it.":
    "レビューは終わっていないので、試すときに自分で確認してください。",
  "The design review took too long to look at this chunk, so check how it looks yourself when you try it.":
    "このチャンクのデザインレビューに時間がかかりすぎたため、試すときに見た目を自分で確認してください。",
  "The design review found {0} to fix in this chunk. I'm sending them back to the chunker:\n{1}":
    "デザインレビューで、このチャンクに直す点が{0}見つかりました。チャンク担当に戻します：\n{1}",
  "one thing": " 1 件",
  "{0} things": " {0} 件",
  "couldn't be finished ({0})": "完了できなかった（{0}）",
  "didn't pass the checks": "チェックに合格しなかった",
  "The chunker found nothing to change in this chunk for the design review. {0}":
    "デザインレビューの指摘について、チャンク担当はこのチャンクに変更すべき点を見つけられませんでした。{0}",
  "The reviews still find problems after the fixes, so the chunker gets one more try at those.":
    "修正後もレビューで問題が見つかったため、チャンク担当がもう一度だけ修正を試みます。",
  "The last fixes made the page look worse, so the chunker tries them once more on the version before.":
    "最後の修正でページの見た目が悪くなったため、チャンク担当が前のバージョンからもう一度だけ試みます。",
  "Those fixes didn't help either, so I kept the version before them. {0}":
    "その修正でも良くならなかったため、修正前のバージョンを残しました。{0}",
  "The last fixes made the page look worse, so the chunker puts that right.":
    "最後の修正でページの見た目が悪くなったため、チャンク担当が直します。",
  "That didn't put it right, so I kept the version before it. {0}":
    "それでも直らなかったため、その前のバージョンを残しました。{0}",
  "The last fixes {0}, so I kept the version before them. {1}":
    "最後の修正は{0}ため、その前のバージョンを残しました。{1}",
  "The fixes {0}, so you get the chunk as it was before them. {1}": "修正は{0}ため、修正前のチャンクを表示します。{1}",
  "The fixes for the logic review {0}, so you get the chunk as it was before them. {1}":
    "ロジックレビューの修正は{0}ため、修正前のチャンクを表示します。{1}",
  "The logic review found {0} in this chunk, which I'm sending back to the chunker:\n{1}":
    "ロジックレビューで、このチャンクに問題が{0}見つかりました。チャンク担当に戻します：\n{1}",
  "a problem": " 1 件",
  "{0} problems": " {0} 件",
  "{0} stopped answering, so I'm asking it again.": "{0}の応答が止まったため、もう一度頼んでいます。",
  "Reading `{0}`{1}": "`{0}`{1}を読んでいます",
  " as it was before": "（変更前）",
  "Searching for `{0}`": "`{0}` を検索しています",
  "Listing {0}": "{0} の一覧を取得しています",
  "the project": "プロジェクト",
  "Editing `{0}`": "`{0}` を編集しています",
  "Reading the design ({0})": "設計（{0}）を読んでいます",
  "Writing `{0}`": "`{0}` を書いています",
  "Deleting `{0}`": "`{0}` を削除しています",
  "{0} ({1} lines, budget {2})": "{0}（{1} 行、上限 {2} 行）",
  "{0} {1} {2} over the line budget, so {3} bigger than usual.":
    "{0} {1} は行数の上限を超えているため、通常より大きくなっています。",
  Chunk: "チャンク",
  Chunks: "チャンク",
  "it is": "大きい",
  "they are": "大きい",
  'cursor.json points at chunk {0}, which isn\'t in plan.json. Run "larkcode recover" to repair it or "larkcode plan" to plan again.':
    'cursor.json が示すチャンク {0} が plan.json にありません。修復するには "larkcode recover"、計画し直すには "larkcode plan" を実行してください。',
  "You approved this chunk before going back, and nothing before it has changed, so here it is as you left it.":
    "戻る前に承認したチャンクで、これより前も変わっていないため、前回の状態のまま表示します。",
  "I'd already written and checked this chunk, and nothing before it has changed, so it's ready now.":
    "このチャンクは作成と確認が済んでいて、これより前も変わっていないため、すぐに表示できます。",
  "The planned code for this chunk is the approach you turned down, so I'm writing a different one.":
    "このチャンクの予定コードは却下された方法のものなので、別の方法で書いています。",
  'answer-key.json and plan.json don\'t match (one stage per chunk is expected). Run "larkcode back" to the plan, then "larkcode plan --feedback <changes>" to rewrite it.':
    'answer-key.json と plan.json が一致しません（チャンクごとに 1 段階必要です）。"larkcode back" で計画に戻り、"larkcode plan --feedback <changes>" で書き直してください。',
  "{0} isn't a project file LarkCode can show.": "{0} は LarkCode が表示できるプロジェクトファイルではありません。",
  "This request is about {0} tokens, which leaves too little of {1}'s {2} context window for its reply, so it may miss some of it. If the model can take more, raise its context size in Settings; otherwise choose a model with a larger one.":
    "このリクエストは約 {0} トークンあり、{1} のコンテキストウィンドウ（{2}）に回答用の余裕がほとんど残らないため、一部が読み落とされる可能性があります。モデルがもっと扱える場合は「設定」でコンテキストサイズを大きくし、そうでなければコンテキストウィンドウの大きいモデルを選んでください。",
  Plan: "計画",
  Changes: "変更",
  Code: "コード",
  Terminal: "ターミナル",
  History: "履歴",
  Quiz: "クイズ",
  "Manual tests": "手動テスト",
  Approve: "承認",
  Reject: "却下",
  Next: "次へ",
  Back: "戻る",
  Settings: "設定",
  "API keys…": "API キー…",
  "Write the LLD": "LLD を作成",
  "write the next chunk": "次のチャンクを書く",
  "show the next chunk": "次のチャンクを表示する",
  '{0} changed while "{1}" was being fixed, so LarkCode didn\'t overwrite it and the chunk is as it was before the fix. Undo that change, then have the chunk written again.':
    "「{1}」の修正中に {0} が変更されたため、LarkCode は上書きしませんでした。チャンクは修正前のままです。その変更を元に戻してから、チャンクをもう一度書かせてください。",
  '{0} changed while "{1}" was being written, so LarkCode didn\'t overwrite it. Run "larkcode next" to write the chunk again on top of your change.':
    '「{1}」の作成中に {0} が変更されたため、LarkCode は上書きしませんでした。変更に合わせてチャンクを書き直すには "larkcode next" を実行してください。',
  "The tests crash": "テストがクラッシュしています",
  "The {0} crashes": "{0} がクラッシュしています",
  "{0} inside the package {1}, not in this chunk's code: {2} ({3})":
    "{0}。原因はこのチャンクのコードではなく、パッケージ {1} の内部です：{2}（{3}）",
  "{0}. It crashed the same way after the chunker's fix, so I stopped rather than keep rewriting code that isn't at fault.":
    "{0}。チャンク担当の修正後も同じようにクラッシュしたため、問題のないコードを書き直し続けずに止まりました。",
  "{0}.\nRewriting the code didn't change it, so LarkCode stopped. ":
    "{0}。\nコードを書き直しても変わらなかったため、LarkCode は止まりました。",
  "The project asks for {0}; {1} {2} is out, so upgrading it is the likeliest fix.":
    "プロジェクトは {0} を指定していますが、{1} {2} が出ているため、アップグレードで直る可能性が最も高いです。",
  "It may be a bug in {0} or a problem reaching a service it uses (a network flake, say).":
    "{0} の不具合か、利用しているサービスへの接続の問題（一時的なネットワーク障害など）の可能性があります。",
  ' Try again with "Next", ask in the chat to pin another version of it or to avoid it, or check its issue tracker.':
    "「次へ」でもう一度試すか、別のバージョンに固定するか使わないようにチャットで依頼するか、開発元の issue を確認してください。",
  "{0}. I'm telling the chunker so it fixes the package rather than rewriting working code.":
    "{0}。動いているコードを書き直さずにパッケージを直すよう、チャンク担当に伝えています。",
  "I couldn't open {0} to take its design ({1}), so the HLD doesn't use it.":
    "デザインの参考にする {0} を開けなかったため（{1}）、HLD では使いません。",
  "Linked pages are only screenshotted as design references in the desktop app; attach a screenshot instead.":
    "リンク先のページをデザインの参考として撮影できるのはデスクトップアプリだけです。代わりにスクリーンショットを添付してください。",
  "The page I opened doesn't show {0}, so that part of the chunk wasn't measured against its mock. Compare it yourself when you try the chunk.":
    "開いたページには {0} が表示されないため、チャンクのその部分はモックと照らし合わせていません。チャンクを試すときに自分で比べてください。",
  " or ": " または ",
  "Preparing the screens the first page doesn't show": "最初のページに表示されない画面を準備しています",
  "I couldn't show the screens this chunk adds, so the design review only saw the first page: {0}":
    "このチャンクで追加された画面を表示できなかったため、デザインレビューでは最初のページだけを確認しました：{0}",
  "I couldn't open the page as it was before this chunk, so the design review may mention things that were already there: {0}":
    "このチャンクの前のページを開けなかったため、デザインレビューに以前からあった点が含まれる可能性があります：{0}",
  "Measuring the design's mocks": "設計のモックを測定しています",
  "I couldn't open the HLD's mocks, so the page wasn't measured against them: {0}":
    "HLD のモックを開けなかったため、ページをモックと照らし合わせていません：{0}",
  "The design review checked the code only: LarkCode doesn't know how to open this UI. Set a preview command and URL in Settings (or `checks.preview` in the project's config.json) to have it screenshotted.":
    "LarkCode はこの UI の開き方がわからないため、デザインレビューではコードだけを確認しました。スクリーンショットを撮るには、「設定」（またはプロジェクトの config.json の `checks.preview`）でプレビューコマンドと URL を設定してください。",
  "I couldn't open the page to screenshot it, so the design review checked the code only: {0}":
    "スクリーンショットを撮るページを開けなかったため、デザインレビューではコードだけを確認しました：{0}",
  "Opening the page and taking screenshots": "ページを開いてスクリーンショットを撮っています",
  " in the state “{0}”": "（状態「{0}」）",
  "Reviewing the design": "デザインをレビューしています",
  "Design review: {0}": "デザインレビュー：{0}",
  "Design review, {0}: {1} Fix: {2}": "デザインレビュー（{0}）：{1} 修正：{2}",
  "The design reviewer couldn't look at the screenshots ({0}), so only the automatic checks ran. Choose a planner model that reads images for the full review.":
    "デザインレビュー担当がスクリーンショットを見られなかったため（{0}）、自動チェックだけを行いました。完全なレビューには、画像を読める計画担当のモデルを選んでください。",
  "Comparing the page before and after the last fixes": "最後の修正の前後のページを比較しています",
  "I compared the page before and after the last fixes, and it is {0} for them:\n{1}":
    "最後の修正の前後のページを比較したところ、{0}：\n{1}",
  "no worse": "悪くなっていません",
  worse: "悪くなっています",
  "The rounds of fixes are used up, and this is still different from the approved design, so have a look at it yourself:\n{0}":
    "修正の回数を使い切りましたが、承認済みの設計とまだ違う点があるので、自分で確認してください：\n{0}",
  "The last fixes made this worse: {0}": "最後の修正で悪くなった点：{0}",
  "### Design system": "### デザインシステム",
  "| Colour | Hex | Role | Scheme |": "| 色 | 16 進 | 役割 | 配色 |",
  "heading {0}": "見出し {0}",
  "body {0}": "本文 {0}",
  "monospace {0}": "等幅 {0}",
  "**Kit:** {0}": "**キット：** {0}",
  "- **Fonts:** {0}": "- **フォント：** {0}",
  "- **Type scale:** {0} px": "- **文字サイズ：** {0} px",
  "- **Spacing:** {0} px": "- **余白：** {0} px",
  "- **Corner radius:** {0} px": "- **角の丸み：** {0} px",
  "## Decisions log": "## 決定事項",
  "{0} is invalid. Fix it, or delete it and allow your endpoints again.":
    "{0} は無効です。修正するか、削除してエンドポイントをもう一度許可してください。",
  "your {0} API key to {1}": "{0} の API キーを {1} に",
  "This project's LarkCode settings would send {0}, a server you haven't allowed. If you set that endpoint up yourself, run \"larkcode trust\" in a terminal to allow it; otherwise remove baseUrl from its config.json.":
    'このプロジェクトの LarkCode の設定では、{0}送信します。これはまだ許可していないサーバーです。自分で設定したエンドポイントなら、ターミナルで "larkcode trust" を実行して許可してください。そうでなければ、config.json から baseUrl を削除してください。',
  "Didn't send {0}. Fix or remove baseUrl in the project's config.json, or allow the endpoint if you trust it.":
    "{0}送信しませんでした。プロジェクトの config.json の baseUrl を直すか削除するか、信頼できる場合はエンドポイントを許可してください。",
  "This project's LarkCode settings send your {0} API key to {1}, which isn't the provider's own server. Allow it only if you set that endpoint up yourself.":
    "このプロジェクトの LarkCode の設定では、{0} の API キーを {1} に送信します。これはプロバイダー自身のサーバーではありません。自分で設定したエンドポイントの場合だけ許可してください。",
  "{0} is invalid:\n{1}": "{0} は無効です：\n{1}",
  "The explainer didn't manage to explain this chunk, so you see its code without notes. Ask me to explain it again if you'd like them.":
    "解説担当がこのチャンクを説明できなかったため、注釈なしでコードを表示しています。必要なら、もう一度説明するよう頼んでください。",
  "Parts of this chunk's explanation didn't come out right, so I left those out. Ask me to explain it again if you miss something.":
    "このチャンクの説明の一部がうまくできなかったため、省きました。足りない点があれば、もう一度説明するよう頼んでください。",
  "Some edits to {0} didn't match the file, so I'm asking for those edits again.":
    "{0} への編集の一部がファイルと合わなかったため、その編集をもう一度頼んでいます。",
  "{0} is in use by another LarkCode. Try again.": "{0} は別の LarkCode が使用中です。もう一度試してください。",
  "{0} doesn't take tools here": "{0}はここではツールを使えません",
  "{0} isn't getting anywhere working step by step": "{0}は段階的な作業ではうまく進んでいません",
  "{0}, so I'm asking it for {1} in one answer instead.": "{0}。代わりに、{1}を 1 回の回答で書くよう頼んでいます。",
  "the rest": "残り",
  "the whole chunk": "チャンク全体",
  change: "変更",
  "Comparing the screen before and after the {0}": "{0}の前後の画面を比較しています",
  "I don't know how to open this project's page, so nobody has looked at the screen yet.":
    "このプロジェクトのページの開き方がわからないため、画面はまだ誰も確認していません。",
  "Preparing the screen you spoke of": "お話のあった画面を準備しています",
  "Pictures of the screen can't show whether this {0} works, so try it yourself.":
    "この{0}が機能するかは画面の画像ではわからないため、自分で試してください。",
  "I couldn't compare the screen before and after this {0}, so only its tests ran{1}":
    "この{0}の前後の画面を比較できなかったため、テストだけを実行しました{1}",
  "What the user said is still wrong on the screen. {0}": "画面では、ユーザーが指摘した点がまだ直っていません。{0}",
  "Nothing about it changed.": "何も変わっていません。",
  "The fix made this worse: {0} Fix: {1}": "修正で悪くなった点：{0} 修正：{1}",
  "go forward to a chunk": "先のチャンクに進む",
  'Chunk {0} isn\'t after "{1}", so there is nothing to go forward to.':
    "チャンク {0} は「{1}」より後ではないため、進む先がありません。",
  '"{0}" waits for your decision, so LarkCode can\'t go past it yet. Approve it first.':
    "「{0}」があなたの判断を待っているため、まだその先に進めません。先に承認してください。",
  'You changed "{0}" since you approved it. Approve it again to keep your change (the approved chunks after it are then written again on top of it), or undo your change first.':
    "承認した後に「{0}」が変更されています。変更を残すにはもう一度承認するか（後に続く承認済みのチャンクはそれに合わせて書き直されます）、先に変更を元に戻してください。",
  "Every remaining chunk was already in your code, so there was no chunk to go forward to.":
    "残りのチャンクはすべてあなたのコードにすでに入っていたため、進む先のチャンクがありませんでした。",
  "a merge": "マージ",
  "a rebase": "リベース",
  "a rebase or git am": "リベースまたは git am",
  "a cherry-pick": "チェリーピック",
  "a revert": "リバート",
  "a bisect": "bisect",
  "Saving a checkpoint of the project": "プロジェクトのチェックポイントを保存しています",
  "{0} should be the file {1} from the chat, but there is no such file.":
    "{0} はチャットのファイル {1} のはずですが、そのファイルがありません。",
  "git {0} failed (exit {1}): {2}": "git {0} が失敗しました（終了コード {1}）：{2}",
  "Could not run git in {0}. Check that git is installed and on PATH, and that the folder exists.":
    "{0} で git を実行できませんでした。git がインストールされていて PATH にあること、フォルダーが存在することを確認してください。",
  "git {0} timed out after {1} ms": "git {0} が {1} ミリ秒で時間切れになりました",
  "{0} isn't a GitHub repository. Write it as owner/repo (or owner/repo@branch), or paste its github.com address.":
    "{0} は GitHub リポジトリではありません。owner/repo（または owner/repo@branch）の形式で書くか、github.com のアドレスを貼り付けてください。",
  "{0} isn't a branch, tag or commit name.": "{0} はブランチ、タグ、コミットの名前ではありません。",
  "{0} is a {1}, not a file or a folder.": "{0} は {1} で、ファイルでもフォルダーでもありません。",
  "{0} is a folder in {1}/{2}.": "{0} は {1}/{2} のフォルダーです。",
  "Couldn't reach GitHub: {0}": "GitHub に接続できませんでした：{0}",
  '{0} can\'t contain "..".': '{0} に ".." を含めることはできません。',
  "request failed": "リクエストに失敗しました",
  "GitHub refused the token (401 Bad credentials): it may have expired or been revoked. Save a new one.":
    "GitHub がトークンを拒否しました（401 Bad credentials）。期限切れか、取り消された可能性があります。新しいトークンを保存してください。",
  "GitHub's rate limit is used up for now; try again in a few minutes.":
    "GitHub の利用上限に達しました。数分後にもう一度試してください。",
  "GitHub's rate limit for requests without a token is used up. Connect a token to raise it.":
    "トークンなしのリクエストでの GitHub の利用上限に達しました。トークンを接続すると上限が上がります。",
  "Not found on GitHub (404). Check the name, and that the token is allowed to see this repository.":
    "GitHub で見つかりません（404）。名前と、トークンにこのリポジトリを見る権限があることを確認してください。",
  "Not found on GitHub (404). It may be private: connect a GitHub token that can see it.":
    "GitHub で見つかりません（404）。非公開の可能性があります。閲覧できる GitHub トークンを接続してください。",
  "GitHub refused this (403: {0}). The token may not have the permission it needs, such as Contents: Read and write.":
    "GitHub が拒否しました（403: {0}）。Contents: Read and write など、必要な権限がトークンにない可能性があります。",
  "GitHub said {0}: {1}": "GitHub の応答 {0}：{1}",
  " (and {0} more bad line{1})": "（ほかに {0} 行の不正な行）",
  "line {0} is invalid{1}: {2}": "{0} 行目が無効です{1}：{2}",
  "points at chunk {0}, which isn't in plan.json": "plan.json にないチャンク {0} を示しています",
  "is missing, but chunk {0} is presented": "ファイルがありませんが、チャンク {0} が提示中です",
  "is missing: LarkCode stopped while it reviewed your edits":
    "ファイルがありません。LarkCode があなたの編集をレビュー中に停止しました",
  "is missing during a re-plan": "計画し直している途中ですが、ファイルがありません",
  "No checkpoint has a usable copy of LarkCode's files for this project. Start fresh instead: your code stays as it is.":
    "このプロジェクトの LarkCode のファイルを復元できるチェックポイントがありません。代わりに最初からやり直してください。コードはそのままです。",
  "The old files are saved in {0}.": "古いファイルは {0} に保存されています。",
  'The old files are saved in the checkpoint {0}; see one with "git show {1}:./{2}/{3}".':
    '古いファイルはチェックポイント {0} に保存されています。"git show {1}:./{2}/{3}" で確認できます。',
  "{0} ({1} UTC)": "{0}（{1} UTC）",
  "LarkCode's files are fine; nothing needed repairing.": "LarkCode のファイルは正常です。修復は必要ありませんでした。",
  "Repair can't fix {0}. Restore them from a checkpoint or start fresh.":
    "{0} は修復できません。チェックポイントから復元するか、最初からやり直してください。",
  "Repaired {0}.": "{0} を修復しました。",
  "{0} still need{1} a restore or a fresh start.": "{0} はまだ復元かやり直しが必要です。",
  "Restored LarkCode's files from the checkpoint {0}. Your code wasn't changed: LarkCode treats what changed since then as your edits.":
    "チェックポイント {0} から LarkCode のファイルを復元しました。コードは変更していません。それ以降の変更は、あなたの編集として扱われます。",
  "Removed LarkCode's files. Set the project up again to carry on; your code wasn't changed.":
    "LarkCode のファイルを削除しました。続けるにはプロジェクトをもう一度セットアップしてください。コードは変更していません。",
  "LarkCode had stopped while it reviewed your edits, so the chunk is back at its decision: approve it again to review them.":
    "LarkCode があなたの編集のレビュー中に停止したため、チャンクは判断待ちに戻っています。もう一度承認すると編集をレビューします。",
  "start the session over": "セッションを最初からやり直す",
  "{0} imports {1}, which doesn't exist.": "{0} は存在しない {1} を読み込んでいます。",
  "the home folder": "ホームフォルダー",
  "{0} imports {1}, which is outside {2}, so it was left out.":
    "{0} は {2}の外にある {1} を読み込んでいるため、除外しました。",
  "{0} imports {1}, more than {2} imports deep; it was left out.":
    "{0} は {2} 段より深く {1} を読み込んでいるため、除外しました。",
  "{0}\n[... the rest of {1} was cut]": "{0}\n[... {1} の残りは省略]",
  "{0} was left out: the instructions passed {1} characters.": "指示が {1} 文字を超えたため、{0} を除外しました。",
  "{0} was cut to {1} characters.": "{0} を {1} 文字に切り詰めました。",
  "The checkpoint {0} for chunk {1} is missing.": "チャンク {1} のチェックポイント {0} がありません。",
  "LarkCode isn't set up in {0}. Set it up in this folder first.":
    "{0} では LarkCode がセットアップされていません。先にこのフォルダーでセットアップしてください。",
  "## Background": "## 背景",
  "## Risks": "## リスク",
  "## Checks": "## チェック",
  "## Skills": "## スキル",
  "## File structure": "## ファイル構成",
  "## Diagrams": "## 図",
  "Reviewing the chunk's logic": "チャンクのロジックをレビューしています",
  "The logic review of this chunk didn't work ({0}), so I went on without it.":
    "このチャンクのロジックレビューがうまくいかなかったため（{0}）、レビューなしで進めました。",
  "This chunk has used {0} input tokens at full price, because {1}'s provider isn't reusing much of what it has already read. To save your tokens, I'm having the model finish in one go instead of step by step.":
    "{1} のプロバイダーが読み込み済みの内容をあまり再利用していないため、このチャンクは通常料金の入力トークンを {0} 使いました。トークンを節約するため、段階的な作業をやめて一度に仕上げるようモデルに頼みます。",
  "Fitting the next chunk to the fix": "次のチャンクを修正に合わせています",
  "Opening the mocks in every view": "すべてのビューでモックを開いています",
  "Looking at the mocks in every view": "すべてのビューのモックを確認しています",
  "The next chunk was already written, so I put it on top of the fix and checked it again.":
    "次のチャンクはすでに書かれていたため、修正の上に重ねてもう一度チェックしました。",
  "Low Level Design (LLD)": "LLD（詳細設計）",
  "## Overview": "## 概要",
  "## Data schemas": "## データスキーマ",
  "that folder holds LarkCode's own state for its projects, so the chat can't change it: use a session action to start over":
    "そのフォルダーには LarkCode 自身のプロジェクト状態が保存されているため、チャットからは変更できません。やり直すにはセッションの操作を使ってください",
  "It changes LarkCode's own files for this project, so LarkCode asks every time":
    "このプロジェクトの LarkCode 自身のファイルを変更するため、毎回確認します",
  "{0} by the rule {1}": "ルール {1} により{0}",
  Denied: "拒否",
  Asks: "確認が必要",
  Allowed: "許可",
  "{0} is denied to Read": "{0} は Read で拒否されています",
  "Inside a folder LarkCode may read": "LarkCode が読み取れるフォルダーの中です",
  "Outside the project and the extra folders": "プロジェクトと追加フォルダーの外です",
  "It can delete files or other work, so LarkCode asks every time":
    "ファイルなどを削除する可能性があるため、毎回確認します",
  "Safe to do with LarkCode's files for this project": "このプロジェクトの LarkCode のファイルに対して安全な操作です",
  "It only makes a folder in the project": "プロジェクト内にフォルダーを作るだけです",
  "Reaches outside the project and the extra folders": "プロジェクトと追加フォルダーの外にアクセスします",
  "It could show the values in an env file": "env ファイルの値が表示される可能性があります",
  "A read-only command inside a folder LarkCode may read":
    "LarkCode が読み取れるフォルダー内での読み取り専用コマンドです",
  "A repository attached to the chat": "チャットに添付されたリポジトリです",
  "Not a repository attached to the chat": "チャットに添付されていないリポジトリです",
  "Writing to GitHub is allowed": "GitHub への書き込みは許可されています",
  "Writing to GitHub asks first": "GitHub への書き込みは先に確認します",
  "writing to GitHub is off. The user can turn it on in the GitHub settings (GitHub… in the app's menu)":
    "GitHub への書き込みはオフです。ユーザーは GitHub の設定（アプリのメニューの「GitHub…」）でオンにできます",
  "{0} is invalid ({1}). Fix it, or delete it to start over.":
    "{0} は無効です（{1}）。修正するか、削除して最初からやり直してください。",
  "move the session to {0}": "セッションを {0} に移す",
  "Can't {0} now: the session is at {1}. {2}": "今はできません（{0}）。セッションは {1} の段階です。{2}",
  "Can't {0} now: {1} {2}": "今はできません（{0}）：{1} {2}",
  "LarkCode isn't set up in this project yet.": "このプロジェクトでは LarkCode がまだセットアップされていません。",
  "no task is under way, so there is no High Level Design (HLD) yet.":
    "進行中のタスクがないため、HLD（基本設計）はまだありません。",
  "the High Level Design (HLD) is written and waiting for your review.":
    "HLD（基本設計）が作成され、確認を待っています。",
  "the HLD is approved, and the Low Level Design (LLD) hasn't been written yet.":
    "HLD は承認済みですが、LLD（詳細設計）がまだ作成されていません。",
  "the LLD is written and waiting for your review; no chunk has been delivered yet.":
    "LLD が作成され、確認を待っています。チャンクはまだ書き込まれていません。",
  "the LLD is approved and the next chunk hasn't been written yet.":
    "LLD は承認済みですが、次のチャンクがまだ書かれていません。",
  "you sent the chunk back, and its new version hasn't been written yet.":
    "チャンクが差し戻され、新しいバージョンがまだ書かれていません。",
  "a chunk is in your files, waiting for its quiz.": "チャンクがファイルに書き込まれ、クイズを待っています。",
  "a chunk is in your files, waiting for its manual tests.":
    "チャンクがファイルに書き込まれ、手動テストを待っています。",
  "a chunk is in your files, waiting for your decision.":
    "チャンクがファイルに書き込まれ、あなたの判断を待っています。",
  "LarkCode reviewed your edits to the chunk and needs your answers.":
    "LarkCode がチャンクへのあなたの編集を確認し、回答を待っています。",
  "you changed direction, and the update to the rest of the LLD hasn't been written yet.":
    "方針が変わりましたが、LLD の残りがまだ更新されていません。",
  "an update to the rest of the LLD is waiting for your review.": "LLD の残りの更新案が確認を待っています。",
  "the session is at {0}, which this version of LarkCode doesn't support yet.":
    "セッションは {0} の段階ですが、このバージョンの LarkCode はまだ対応していません。",
  "every chunk is approved, so the task is finished.": "すべてのチャンクが承認され、タスクは完了しています。",
  "Set the project up from the start screen.": "開始画面でプロジェクトをセットアップしてください。",
  "Describe what to build in the chat.": "作りたいものをチャットで説明してください。",
  "Read it in the Plan tab, then approve it and I'll write the LLD, or tell me in the chat what to change.":
    "「計画」タブで読んで承認すると LLD を作成します。変えたい点があればチャットで伝えてください。",
  "Press Write the LLD, or ask me in the chat to write it. To change the HLD first, ask me to go back to the HLD.":
    "「LLD を作成」を押すか、チャットで作成を頼んでください。先に HLD を変えたい場合は、HLD に戻るよう頼んでください。",
  "Look it over in the Plan tab, then approve it, or tell me in the chat what to change.":
    "「計画」タブで確認して承認するか、変えたい点をチャットで伝えてください。",
  "Press Next, or ask me in the chat for the next chunk.": "「次へ」を押すか、チャットで次のチャンクを頼んでください。",
  "Take or skip the quiz in the Quiz panel, or approve, reject or go back from the decision card.":
    "「クイズ」パネルでクイズを受けるかスキップするか、判断カードから承認、却下、戻るのいずれかを選んでください。",
  "Get the manual tests in the Manual tests panel and check each one off, or skip them where they are optional.":
    "「手動テスト」パネルで手動テストを作成して 1 つずつチェックを付けるか、任意の場合はスキップしてください。",
  "Review it in the Changes tab, then approve it, reject it or go back.":
    "「変更」タブで確認して、承認するか、却下するか、前に戻ってください。",
  "Answer each item in the Review panel, then approve the chunk.":
    "「レビュー」パネルの各項目に回答してから、チャンクを承認してください。",
  "Press Update the LLD, or go back to reopen the chunk.":
    "「LLD を更新」を押すか、前に戻ってチャンクを開き直してください。",
  "Look over the changes in the Plan tab, then take them or keep the old LLD.":
    "「計画」タブで変更を確認して、採用するか、元の LLD を残してください。",
  "Start fresh from the decision card's menu.": "判断カードのメニューから最初からやり直してください。",
  "Describe the next thing to build in the chat, or go back to reopen the last chunk.":
    "次に作りたいものをチャットで説明するか、前に戻って最後のチャンクを開き直してください。",
  'Run "larkcode init".': '"larkcode init" を実行してください。',
  'Run "larkcode hld <what you want to build>", or "larkcode change <what>" for a small change.':
    '"larkcode hld <作りたいもの>" を実行してください。小さな変更なら "larkcode change <変更内容>" を実行してください。',
  'Read the High Level Design (spec.md in the folder "larkcode status" shows; edit it if you like), then run "larkcode approve", or ask for changes with "larkcode hld --feedback <changes>".':
    'HLD（基本設計）を読んでから（"larkcode status" が示すフォルダーの spec.md。編集もできます）、"larkcode approve" を実行してください。変更は "larkcode hld --feedback <変更内容>" で依頼できます。',
  'Run "larkcode lld".': '"larkcode lld" を実行してください。',
  'Look over the Low Level Design and its chunks with "larkcode lld", then run "larkcode approve", or ask for changes with "larkcode lld --feedback <changes>".':
    '"larkcode lld" で LLD（詳細設計）とチャンクを確認してから、"larkcode approve" を実行してください。変更は "larkcode lld --feedback <変更内容>" で依頼できます。',
  'Run "larkcode next" to see the next chunk.': '"larkcode next" を実行すると、次のチャンクが表示されます。',
  'Review the chunk (it is in your files; "larkcode next" shows it again), then run "larkcode approve", "larkcode fix --problem <text>" to have something in it fixed, "larkcode reject [--reason <why>]" for a different approach, or "larkcode back" to undo it.':
    'チャンク（ファイルに書き込み済み。"larkcode next" でもう一度表示）を確認し、"larkcode approve" で承認してください。直してほしい点があれば "larkcode fix --problem <内容>"、別の方法を求めるなら "larkcode reject [--reason <理由>]"、元に戻すなら "larkcode back" を実行してください。',
  'LarkCode has reviewed your edits to the chunk and needs you: see "larkcode review", answer its questions and accept or reject its proposals, then run "larkcode approve" (or "larkcode back" to keep reviewing the chunk).':
    'LarkCode がチャンクへのあなたの編集を確認しました。対応が必要です。"larkcode review" で質問に答え、提案を採用するか却下してから、"larkcode approve" を実行してください（チャンクの確認を続けるには "larkcode back"）。',
  'You sent the chunk back. Run "larkcode next" to see its new version (or "larkcode back" to return to the previous chunk).':
    'チャンクを差し戻しました。"larkcode next" で新しいバージョンを表示してください（前のチャンクに戻るには "larkcode back"）。',
  'You changed direction, so the rest of the plan needs updating. Run "larkcode replan" (or "larkcode back" to reopen the chunk).':
    '方針が変わったため、計画の残りを更新する必要があります。"larkcode replan" を実行してください（チャンクを開き直すには "larkcode back"）。',
  'Look over the plan changes with "larkcode replan", then run "larkcode approve" to take them or "larkcode reject" to keep the old plan, or ask for changes with "larkcode replan --feedback <changes>".':
    '"larkcode replan" で計画の変更を確認し、採用するなら "larkcode approve"、元の計画を残すなら "larkcode reject" を実行してください。変更は "larkcode replan --feedback <変更内容>" で依頼できます。',
  'The chunk is in your files. Take its quiz with "larkcode quiz" ("larkcode reexplain" explains the chunk again). Where quizzes are optional, "larkcode quiz skip" or "larkcode approve" skips it; you can also "larkcode reject" the chunk or go "larkcode back".':
    'チャンクはファイルに書き込まれています。"larkcode quiz" でクイズを受けてください（"larkcode reexplain" でもう一度説明します）。クイズが任意なら "larkcode quiz skip" か "larkcode approve" でスキップできます。"larkcode reject" で却下、"larkcode back" で前に戻ることもできます。',
  'The chunk is in your files. Get manual tests for it with "larkcode verify", try each one and check it off with "larkcode verify check <n>...", then run "larkcode approve". Where manual tests are optional, "larkcode verify skip" skips them; you can also "larkcode reject" the chunk or go "larkcode back".':
    'チャンクはファイルに書き込まれています。"larkcode verify" で手動テストを作成し、1 つずつ試して "larkcode verify check <n>..." でチェックを付けてから、"larkcode approve" を実行してください。手動テストが任意なら "larkcode verify skip" でスキップできます。"larkcode reject" で却下、"larkcode back" で前に戻ることもできます。',
  "This step isn't available in this version of LarkCode yet.":
    "このステップは、このバージョンの LarkCode ではまだ使えません。",
  'Every chunk is approved. Run "larkcode change <what>" for a small change, "larkcode back" to reopen the last one, or "larkcode init --force" to start another session.':
    'すべてのチャンクが承認済みです。小さな変更なら "larkcode change <変更内容>"、最後のチャンクを開き直すなら "larkcode back"、別のセッションを始めるなら "larkcode init --force" を実行してください。',
  "The {0} alters none of the pictures the program draws of its screens, so try it yourself.":
    "この{0}では、プログラムが描画する画面の画像が 1 つも変わらないため、自分で試してください。",
  "I couldn't compare the screen before and after this {0}, so only its tests ran: {1}":
    "この{0}の前後の画面を比較できなかったため、テストだけを実行しました：{1}",
  "The design reviewer couldn't look at the pictures of the program's screens ({0}). Choose a planner model that reads images to have them checked.":
    "デザインレビュー担当がプログラムの画面の画像を見られませんでした（{0}）。確認するには、画像を読める計画担当のモデルを選んでください。",
  "I have no pictures of the program's screens, so nobody checked how they look: {0}":
    "プログラムの画面の画像がないため、見た目は誰も確認していません：{0}",
  "{0} wrote no PNG files to the folder in {1}.": "{0} は {1} のフォルダーに PNG ファイルを書き出しませんでした。",
  " and {0} more": " ほか {0} 個",
  "I looked at {0} of the screens that changed, not at {1}{2}.":
    "変更された画面のうち {0} 個を確認しました。次の画面は確認していません：{1}{2}。",
  "Changes to the design": "設計の変更点",
  "New requirements": "新しい要件",
  Decisions: "決定事項",
  "### File structure": "### ファイル構成",
  "### Diagrams": "### 図",
  "### Data schemas": "### データスキーマ",
  "You asked: {0}": "依頼：{0}",
  "## Added: {0}": "## 追加：{0}",
  "write the plan": "計画を作成する",
  "write a plan": "計画を作成する",
  'The plan is already written. Pass --feedback to change it, or run "larkcode approve".':
    '計画はすでに作成されています。変更するには --feedback を付け、そのままでよければ "larkcode approve" を実行してください。',
  'There is no plan to give feedback on yet. Run "larkcode plan" without --feedback first.':
    'フィードバックの対象となる計画がまだありません。先に --feedback なしで "larkcode plan" を実行してください。',
  'The spec has no approved checkpoint. Run "larkcode approve" first.':
    '設計に承認済みのチェックポイントがありません。先に "larkcode approve" を実行してください。',
  "Revising the LLD and the chunks with your feedback.": "フィードバックをもとに LLD とチャンクを修正しています。",
  "Writing the LLD now: how the code will be laid out, then the chunks it will arrive in.":
    "LLD を作成しています。まずコードの構成、次にコードを届けるチャンクです。",
  "Low Level Design": "LLD（詳細設計）",
  "\n…and {0} more.": "\n…ほか {0} 個。",
  "one chunk": "1 個のチャンク",
  "{0} chunks": "{0} 個のチャンク",
  "I've split the work into {0}, each small enough to read and check on its own:\n{1}{2}":
    "作業を{0}に分けました。それぞれ単独で読んで確認できる大きさです：\n{1}{2}",
  'The preview URL "{0}" isn\'t an http(s) address.': "プレビュー URL「{0}」は http(s) のアドレスではありません。",
  "The preview command is empty.": "プレビューコマンドが空です。",
  'The preview page "{0}" is outside the project.': "プレビューページ「{0}」はプロジェクトの外にあります。",
  "The preview server stopped before it served {0}:\n{1}": "プレビューサーバーが {0} を表示する前に停止しました：\n{1}",
  "The preview server didn't answer at {0} within {1}s:\n{2}":
    "プレビューサーバーが {1} 秒以内に {0} で応答しませんでした：\n{2}",
  "write {0}": "{0} を書き込む",
  "LarkCode won't write {0}: it isn't a project file.":
    "LarkCode は {0} を書き込みません。プロジェクトのファイルではありません。",
  "LarkCode won't write {0}: {1} is a symbolic link.":
    "LarkCode は {0} を書き込みません。{1} がシンボリックリンクです。",
  "Created .gitignore ignoring {0}": "{0} を除外する .gitignore を作成しました",
  "Added {0} to .gitignore": ".gitignore に {0} を追加しました",
  ".gitignore is a link or not a file, so LarkCode left it alone":
    ".gitignore がリンクか、ファイルではないため、LarkCode は変更しませんでした",
  "High Level Design": "HLD（基本設計）",
  "I couldn't summarize the {0}, so I'm sending all of it. {1}": "{0}を要約できなかったため、全文を送ります。{1}",
  "To fit the model's context window, this request leaves out the mocks this chunk doesn't build ({0}). The ones it builds are in it in full.":
    "モデルのコンテキストウィンドウに収めるため、このチャンクで作らないモック（{0}）をこのリクエストから省きました。このチャンクで作るモックは全文が含まれています。",
  "The {0} is too long for {1}'s context window with everything else in this request, so I'm giving it a summary. The full design stays as it is.":
    "{0}は、このリクエストのほかの内容と合わせると {1} のコンテキストウィンドウに収まらないため、要約を渡します。元の設計はそのまま残ります。",
  "add a fix to the plan": "計画に修正を追加する",
  "This plan's code was written ahead of time, so it can't take a new chunk.":
    "この計画のコードは事前に書かれているため、新しいチャンクを追加できません。",
  "Say what to fix, so LarkCode can plan it.": "LarkCode が計画できるように、直したい点を伝えてください。",
  "move a fix": "修正の位置を変える",
  "That fix is no longer waiting.": "その修正はもう待機していません。",
  "is empty": "が空です",
  "must be one of the choices, A to {0}": "は A から {0} までの選択肢のどれかにしてください",
  "start a quiz": "クイズを始める",
  "take a quiz": "クイズを受ける",
  'You already passed the quiz on chunk {0}: run "larkcode approve" to approve it.':
    'チャンク {0} のクイズにはすでに合格しています。承認するには "larkcode approve" を実行してください。',
  "grade a quiz": "クイズを採点する",
  "answer a quiz": "クイズに回答する",
  'There are no quiz questions waiting for answers on chunk {0}. Start with "larkcode quiz".':
    'チャンク {0} に回答待ちのクイズの質問はありません。"larkcode quiz" で始めてください。',
  "The quiz has {0} question{1}; give one answer for each (you gave {2}).":
    "クイズの質問は {0} 問です。それぞれに 1 つずつ回答してください（回答数：{2}）。",
  "Answer {0} {1}.": "回答 {0} {1}。",
  'Chunk {0} has a quiz to pass before you can approve it: run "larkcode quiz". (To make quizzes optional, run "larkcode config set quiz.mode optional" or use Settings.)':
    'チャンク {0} を承認する前に、クイズに合格する必要があります。"larkcode quiz" を実行してください。（クイズを任意にするには、"larkcode config set quiz.mode optional" を実行するか「設定」で変更してください。）',
  "skip the quiz": "クイズをスキップする",
  "skip a quiz": "クイズをスキップする",
  "Explain mode is read-only, so LarkCode won't {0}. Switch the chat to Code or Plan mode first.":
    "解説モードは読み取り専用のため、LarkCode は次の操作を行いません：{0}。先にチャットをコードモードか計画モードに切り替えてください。",
  "unfinished work on this chunk": "このチャンクの未完成の作業",
  "a bug": "不具合",
  "a style preference": "書き方の好み",
  "work from a later chunk": "後のチャンクの作業",
  "a change of direction": "方針の変更",
  "Reading your edits": "あなたの編集を読んでいます",
  "You changed {0} after the chunk was shown, so I'm checking what each edit means for the rest of the plan before moving on.":
    "チャンクの表示後に {0}が変更されています。先に進む前に、それぞれの編集が計画の残りにどう影響するかを確認しています。",
  "1 file": "1 個のファイル",
  "{0} files": "{0} 個のファイル",
  "Say what item {0} is: the answer is blank.": "項目 {0} の内容を伝えてください。回答が空です。",
  "record a review answer": "レビューの回答を記録する",
  "Item {0} isn't a question: LarkCode already classified it as {1}.":
    "項目 {0} は質問ではありません。LarkCode はすでに「{1}」と分類しています。",
  "Item {0} can't be work from a later chunk: no chunk after {1} is still to do. Answer with another kind: {2}.":
    "項目 {0} を後のチャンクの作業にすることはできません。{1} より後に残っているチャンクがありません。次のどれかで回答してください：{2}。",
  "change a review item": "レビュー項目を変更する",
  "decide on a review item": "レビュー項目を判断する",
  "Item {0} is {1}; there is nothing to accept or reject.":
    "項目 {0} は「{1}」なので、採用や却下をするものがありません。",
  "Item {0} is already {1}.": "項目 {0} はすでに処理済みです（{1}）。",
  'LarkCode has no change to offer for item {0}. Fix it yourself if you like, then run "larkcode review reject {1}" to go on.':
    '項目 {0} について LarkCode が提案できる変更はありません。必要なら自分で直してください。先に進むには "larkcode review reject {1}" を実行してください。',
  "a question": "質問",
  "There is no item {0} in the review; items are numbered 1 to {1}.":
    "レビューに項目 {0} はありません。項目の番号は 1 から {1} までです。",
  "answer a review question": "レビューの質問に回答する",
  '{0} has changed since your edits were reviewed, so LarkCode didn\'t apply item {1}. Make the change by hand if you want it, then run "larkcode review reject {2}".':
    '編集のレビュー後に {0} が変更されたため、LarkCode は項目 {1} を適用しませんでした。必要なら手作業で変更してください。その後 "larkcode review reject {2}" を実行してください。',
  "{0} and {1} more": "{0} ほか {1} 個",
  "{0} {1} generated (a lockfile, minified code or build output), so the reviewer only sees a one-line summary of {2}.":
    "{0} は自動生成されたもの（ロックファイル、圧縮されたコード、ビルド出力）のため、レビュー担当には 1 行の要約だけを渡します。",
  "explain the chunk again": "チャンクをもう一度説明する",
  "reject anything": "却下する",
  "fix the chunk": "チャンクを修正する",
  "Say what's wrong with the chunk, so LarkCode knows what to fix.":
    "LarkCode が直す内容がわかるように、チャンクの問題点を伝えてください。",
  'No re-plan passed LarkCode\'s checks after {0} attempts:\n{1}\nRun "larkcode replan" to try again, or "larkcode back" to reopen the chunk you approved.':
    '{0} 回試しましたが、計画し直した内容は LarkCode のチェックに合格しませんでした：\n{1}\nもう一度試すには "larkcode replan"、承認したチャンクを開き直すには "larkcode back" を実行してください。',
  "Regenerated.": "作り直しました。",
  "Removed.": "削除しました。",
  'The re-plan is already proposed. Pass --feedback to change it, or run "larkcode approve" or "larkcode reject".':
    '計画の変更案はすでに出ています。変更するには --feedback を付けるか、"larkcode approve" か "larkcode reject" を実行してください。',
  'There is no re-plan to give feedback on yet. Run "larkcode replan" without --feedback first.':
    'フィードバックの対象となる計画の変更案がまだありません。先に --feedback なしで "larkcode replan" を実行してください。',
  "answer-key.json and plan.json don't match (one stage per chunk is expected).":
    "answer-key.json と plan.json が一致しません（チャンクごとに 1 段階必要です）。",
  'There is no proposed re-plan to approve. Run "larkcode replan".':
    '承認する計画の変更案がありません。"larkcode replan" を実行してください。',
  "start over": "最初からやり直す",
  'Set LarkCode up first with "larkcode init".': '先に "larkcode init" で LarkCode をセットアップしてください。',
  "There is no plan to start over from yet. Approve the spec and write the plan first.":
    "やり直しの起点となる計画がまだありません。先に設計を承認して計画を作成してください。",
  "There is no spec to start over from yet. {0}": "やり直しの起点となる設計がまだありません。{0}",
  "go back to a chunk": "チャンクに戻る",
  "There is no chunk {0} in the plan (its chunks: {1}).": "計画にチャンク {0} はありません（チャンク：{1}）。",
  "No chunk is being delivered yet, so there is nothing to go back to (the session is at {0}).":
    "まだチャンクが始まっていないため、戻る先がありません（セッションは {0} の段階です）。",
  "{0} hasn't been delivered yet, so you can only go back to earlier chunks.":
    "{0} はまだ書き込まれていないため、戻れるのはそれより前のチャンクだけです。",
  "{0} was never shown ({1}), so there is nothing to reopen.":
    "{0} は表示されていないため（{1}）、開き直すものがありません。",
  "Went back past {0} without reopening it. The session is at the plan's review now; everything before is in {1}.":
    "{0} を開き直さずに、その前まで戻りました。セッションは計画の確認に戻っています。以前の状態はすべて {1} にあります。",
  "Couldn't step back to the plan: the session kept moving. Try again, or go back step by step.":
    "計画まで戻れませんでした。セッションが動き続けていました。もう一度試すか、1 つずつ戻ってください。",
  "LarkCode thinks this is {0}, but isn't sure. What is it?":
    "LarkCode はこれを「{0}」だと考えていますが、確信がありません。これは何ですか？",
  "The reconciler couldn't propose a safe fix.": "調整担当は安全な修正を提案できませんでした。",
  "The proposed fix didn't change anything.": "提案された修正は何も変更しませんでした。",
  "The proposed fix changes {0} lines, over the budget of {1}, so it isn't offered.":
    "提案された修正は {0} 行を変更し、上限の {1} 行を超えるため、提示しません。",
  "LarkCode's proposed fix didn't build, so it isn't offered. {0}":
    "LarkCode の修正案はビルドできなかったため、提示しません。{0}",
  "The chunk already looks complete; there is nothing to add.":
    "チャンクはすでに完成しているようです。追加するものはありません。",
  '**Changed during "{0}"**:': "**「{0}」での変更**:",
  "go back": "前に戻る",
  " The message had images attached: if this model can't read images, choose one that can for the {0} role in Settings, or send the message without them.":
    " メッセージに画像が添付されていました。このモデルが画像を読めない場合は、「設定」で{0}に画像を読めるモデルを選ぶか、画像なしでメッセージを送ってください。",
  "The {0} model failed. {1}{2}": "{0}のモデルでエラーが発生しました。{1}{2}",
  'No model is set for the {0} role. Run "larkcode models anthropic" (or another provider, such as openai, deepseek or ollama) to use one provider for every role, choose models in the desktop app\'s Settings, or add one under "models" in the project\'s config.json.':
    '{0}のモデルが設定されていません。デスクトップアプリの「設定」でモデルを選ぶか、プロジェクトの config.json の "models" に追加してください。すべての担当に 1 つのプロバイダーを使うには、"larkcode models anthropic"（または openai、deepseek、ollama など）を実行してください。',
  " in {0}": "（{0}）",
  "Your app was already running before this change: `{0}`{1}, started {2}. If it doesn't pick up changes by itself, stop it and start it again (build it again first if it has a build step) before you try the change.":
    "アプリは、この変更の前から実行されています：`{0}`{1}（{2}に開始）。変更が自動で反映されない場合は、停止してから起動し直して（ビルドが必要なら先にビルドして）、変更を試してください。",
  "less than a minute ago": "1 分以内",
  "{0} minute{1} ago": "{0} 分前",
  "{0} hours ago": "{0} 時間前",
  "{0} days ago": "{0} 日前",
  "### Mock {0}: {1}": "### モック {0}: {1}",
  "{0} mock.": "{0}のモック。",
  "**Views:**": "**ビュー:**",
  "approve anything": "承認する",
  'This chunk has manual tests to check off after its quiz. Take the quiz ("larkcode quiz") or skip it where quizzes are optional ("larkcode quiz skip"), then run "larkcode verify".':
    'このチャンクには、クイズの後にチェックを付ける手動テストがあります。クイズを受けるか（"larkcode quiz"）、任意の場合はスキップして（"larkcode quiz skip"）から、"larkcode verify" を実行してください。',
  'The plan has no chunks. Run "larkcode plan --feedback <changes>".':
    '計画にチャンクがありません。"larkcode plan --feedback <変更内容>" を実行してください。',
  "These settings can't be saved: {0}.": "これらの設定は保存できません：{0}。",
  Mode: "モード",
  "Conversation language": "会話の言語",
  "Explanation depth": "説明の詳しさ",
  "Quiz pass mark": "クイズの合格点",
  "Chunk size": "チャンクサイズ",
  "{0} model": "{0}のモデル",
  "{0} command": "{0} コマンド",
  "Check time limit": "チェックの制限時間",
  Preview: "プレビュー",
  "Built-in skills": "内蔵スキル",
  "Design review": "デザインレビュー",
  "Step-by-step chunks": "チャンクの段階的な作業",
  "Lean start": "リーンスタート",
  "Logic review": "ロジックレビュー",
  default: "既定値",
  "{0}, then {1}": "{0}、次に {1}",
  off: "オフ",
  on: "オン",
  "{0}–{1} lines (boilerplate {2})": "{0}～{1} 行（定型コード {2} 行）",
  "at {0}": "接続先 {0}",
  "key {0}": "キー {0}",
  "context {0}": "コンテキスト {0}",
  "output {0}": "出力 {0}",
  "effort {0}": "思考の強さ {0}",
  "{0} links outside the project, so it was left out.": "{0} のリンク先がプロジェクトの外にあるため、除外しました。",
  "{0} was left out: {1}": "{0} を除外しました：{1}",
  "{0} is hidden by the skill of the same name in {1}.":
    "{0} は、{1} にある同じ名前のスキルが優先されるため使われません。",
  "{0} was left out: only {1} skills are listed.": "{0} を除外しました。一覧に含められるスキルは {1} 個までです。",
  "it has no front matter (a block between --- lines at the top).":
    "フロントマター（先頭の --- で囲まれたブロック）がありません。",
  "its front matter isn't valid YAML: {0}": "フロントマターが有効な YAML ではありません：{0}",
  "front matter": "フロントマター",
  "This task has a plan of its own, so it can't be done again as a small change.":
    "このタスクには専用の計画があるため、小さな変更としてやり直すことはできません。",
  "write the spec": "設計を作成する",
  "write a spec": "設計を作成する",
  "revise the spec": "設計を修正する",
  "Revising the HLD with your feedback: “{0}”.": "フィードバックをもとに HLD を修正しています：「{0}」",
  "The first draft isn't quite right: {0} I'm asking the planner to fix that.":
    "最初の下書きはまだ十分ではありません：{0} 計画担当に修正を頼んでいます。",
  "I looked at the mocks in every view, and the planner is putting these right:\n{0}":
    "すべてのビューのモックを確認しました。計画担当が次の点を直しています：\n{0}",
  "Still open in the mocks, so look at these before you approve:\n{0}":
    "モックにまだ残っている点があるので、承認する前に確認してください：\n{0}",
  "The planner couldn't fix the mocks, so look at the points above before you approve.":
    "計画担当がモックを直せなかったため、承認する前に上の点を確認してください。",
  "## What you asked for since": "## その後の依頼",
  "Feedback on the HLD: “{0}”": "HLD へのフィードバック：「{0}」",
  "High Level Design (HLD)": "HLD（基本設計）",
  Request: "依頼",
  "## Description": "## 説明",
  "## Suggested tech stack": "## 技術スタックの提案",
  "## Requirements": "## 要件",
  "### User requirements": "### ユーザー要件",
  "### Functional requirements": "### 機能要件",
  "## Architecture": "## アーキテクチャ",
  "## Assumptions": "## 前提",
  "## Out of scope": "## 対象外",
  "These run in a temporary copy of the project to check that every chunk builds. Change them in LarkCode's settings (`checks` in `config.json`).":
    "これらはプロジェクトの一時コピーで実行され、すべてのチャンクがビルドできることを確認します。LarkCode の設定（`config.json` の `checks`）で変更できます。",
  "The task follows these skills:": "このタスクは次のスキルに従います：",
  "None.": "なし。",
  "### Figure {0}: {1}": "### 図 {0}: {1}",
  "Already in the project, unchanged:": "すでにプロジェクトにあり、変更しないもの：",
  "This work adds nothing to it.": "この作業では何も追加しません。",
  "| Area | Choice | Why |": "| 領域 | 選択 | 理由 |",
  Architecture: "アーキテクチャ",
  "Sequence diagram": "シーケンス図",
  "Activity diagram": "アクティビティ図",
  "State diagram": "状態遷移図",
  "Class diagram": "クラス図",
  "- pictures (each screen drawn to a PNG file for the design review, built with the first chunk that draws one and extended with every screen): {0}":
    "- pictures（デザインレビュー用に各画面を PNG ファイルに描画します。画面を描画する最初のチャンクで作り、画面が増えるたびに拡張します）：{0}",
  "- preview (screenshotted for the design review): {0}":
    "- preview（デザインレビュー用にスクリーンショットを撮ります）：{0}",
  " It builds on {0}.": " {0} を土台にしています。",
  " New in the tech stack: {0}.": " 技術スタックに新しく加わるもの：{0}。",
  "The HLD is ready: **{0}**.": "HLD ができました：**{0}**。",
  "The main decisions:": "主な決定事項：",
  "Got it, going with:": "わかりました。次の内容で進めます：",
  "You left {0} to me, so I'll decide and note it as an assumption:":
    "{0} は任せていただいたので、こちらで決めて前提として記録します：",
  "Writing the HLD now: the design, the tech stack, the risks and the checks it will run.":
    "HLD を作成しています。設計、技術スタック、リスク、実行するチェックをまとめます。",
  "Moved the backup {0} out of the project, to {1}.": "バックアップ {0} をプロジェクトの外の {1} に移動しました。",
  "This project used to be at {0}, so LarkCode carried its session over.":
    "このプロジェクトは以前 {0} にあったため、LarkCode がセッションを引き継ぎました。",
  "Moved LarkCode's files for this project out of {0}/ in the project, to {1}.":
    "このプロジェクトの LarkCode のファイルを、プロジェクト内の {0}/ から {1} に移動しました。",
  "This project already had its LarkCode files in {0}, so those are used. The {1}/ folder that was still in the project is now {2}.":
    "このプロジェクトの LarkCode のファイルはすでに {0} にあるため、そちらを使います。プロジェクトに残っていた {1}/ フォルダーは {2} になりました。",
  "{0} changed while LarkCode was moving it to {1}. Nothing was deleted; try again.":
    "LarkCode が {1} に移動している間に {0} が変更されました。何も削除していません。もう一度試してください。",
  "Couldn't read {0}: {1}": "{0} を読み取れませんでした：{1}",
  "{0} exists but is not a folder. Move or rename it, then try again.":
    "{0} は存在しますが、フォルダーではありません。移動するか名前を変えてから、もう一度試してください。",
  "{0} line {1}": "{0} の {1} 行目",
  "file is missing": "ファイルがありません",
  "## Design direction": "## デザインの方向性",
  "{0} is not a valid keys file. Delete it and save your keys again.":
    "{0} は有効なキーファイルではありません。削除して、キーをもう一度保存してください。",
  "{0} doesn't look like an API key variable. Use a name with KEY or TOKEN in it, such as MY_API_KEY.":
    "{0} は API キーの変数名ではないようです。MY_API_KEY のように、KEY か TOKEN を含む名前を使ってください。",
  "No key was given for {0}.": "{0} のキーが入力されていません。",
  "That doesn't look like an API key: it has spaces in it.": "API キーではないようです。空白が含まれています。",
  "{0} is not a valid preferences file. Delete it and choose again.":
    "{0} は有効な設定ファイルではありません。削除して、もう一度選んでください。",
  "Nothing in the project uses {0} yet, so {1} can't be tried by hand until a later chunk wires {2} in. LarkCode kept the chunk because it builds.":
    "プロジェクトのどこからもまだ {0} が使われていないため、後のチャンクでつながるまで{1}を手作業で試すことはできません。ビルドできるため、LarkCode はチャンクをそのまま残しました。",
  "edit {0}": "{0} を編集する",
  "No chunk is open for editing: the LarkCode session is at {0}. LarkCode writes the code itself, one chunk at a time, so don't write project files ahead of it. {1}":
    "編集できるチャンクがありません。LarkCode のセッションは {0} の段階です。コードは LarkCode が 1 チャンクずつ書くので、先にプロジェクトのファイルを書かないでください。{1}",
  '{0} is LarkCode\'s own state and changes only through larkcode commands (run "larkcode status" to see what to do next). You may edit {1} at any time, and {2} while the spec is being reviewed.':
    '{0} は LarkCode 自身の状態で、larkcode コマンドでのみ変更されます（次にすることは "larkcode status" で確認できます）。{1} はいつでも、{2} は設計の確認中に編集できます。',
  'the current chunk ("{0}")': "今のチャンク（「{0}」）",
  "{0} isn't part of {1}, which changes only {2}. Keep edits to the current chunk's files; later chunks will add the rest. Run \"larkcode status\" to see where the session is.":
    '{0} は{1}に含まれていません。このチャンクが変更するのは {2} だけです。編集は今のチャンクのファイルにとどめてください。残りは後のチャンクで追加されます。セッションの状況は "larkcode status" で確認できます。',
  'This edit would make {0} changed lines on top of {1} as LarkCode presented it, over the chunk budget of {2}. Make a smaller change. For a bigger change of direction, edit the files yourself and run "larkcode approve" (LarkCode reviews the edits and updates the plan), or "larkcode reject" for a different approach.':
    'この編集を行うと、LarkCode が提示した{1}からの変更が {0} 行になり、チャンクの上限 {2} 行を超えます。変更を小さくしてください。大きく方針を変える場合は、自分でファイルを編集して "larkcode approve" を実行するか（LarkCode が編集を確認して計画を更新します）、"larkcode reject" で別の方法を求めてください。',
  'No plan passed LarkCode\'s checks after {0} attempts:\n{1}\nRun "larkcode plan" to try again.':
    '{0} 回試しましたが、計画は LarkCode のチェックに合格しませんでした：\n{1}\nもう一度試すには "larkcode plan" を実行してください。',
  'LarkCode couldn\'t run the checks from {0} on ({1}). That looks like the environment rather than the code, so the plan is written without it. Check the "checks" commands in Settings.':
    "LarkCode は {0} 以降のチェックを実行できませんでした（{1}）。コードではなく環境が原因のようなので、チェックなしで計画を作成します。「設定」のチェック用コマンドを確認してください。",
  "After {0} the project still didn't pass its checks ({1}). The plan is written anyway; chunks from there on are unchecked, so expect to fix the build when you get there.":
    "{0} の後もプロジェクトはチェックに合格しませんでした（{1}）。このまま計画を作成しますが、それ以降のチャンクは未確認なので、そこまで進んだらビルドの修正が必要になる見込みです。",
  "Write a rule as Read, Read(<path>), Bash, Bash(<command>), Bash(<prefix>:*) or Bash(<prefix> *), GitHub, GitHub(<owner>/<repo>), GitHubWrite or GitHubWrite(<owner>/<repo>)":
    "ルールは Read、Read(<path>)、Bash、Bash(<command>)、Bash(<prefix>:*) または Bash(<prefix> *)、GitHub、GitHub(<owner>/<repo>)、GitHubWrite、GitHubWrite(<owner>/<repo>) のいずれかの形式で書いてください",
  "Every command is allowed in this project": "このプロジェクトではすべてのコマンドが許可されています",
  "Read-only commands are allowed in this project": "このプロジェクトでは読み取り専用のコマンドが許可されています",
  "It only reads, in a folder LarkCode may read": "LarkCode が読み取れるフォルダー内で、読み取りだけを行います",
  "Not a command LarkCode knows only reads files it may read":
    "読み取れるファイルを読むだけのコマンドかどうか、LarkCode には判断できません",
};
