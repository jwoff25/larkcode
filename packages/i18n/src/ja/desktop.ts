/** Japanese for the desktop app's menus, dialogs and messages. Keys are the English texts; see `Catalogue`. */
export const DESKTOP: Readonly<Record<string, string>> = {
  "The saved {0} can't be decrypted (was the keychain reset?). Save it again.":
    "保存した {0} を復号できません（キーチェーンがリセットされた可能性があります）。もう一度保存してください。",
  "This system has no keychain LarkCode can encrypt keys with. Set the key in the environment instead.":
    "このシステムには、LarkCode がキーの暗号化に使えるキーチェーンがありません。代わりに環境変数にキーを設定してください。",
  "{0} is not a valid API keys file; ignoring it until a key is saved again.":
    "{0} は有効な API キーファイルではありません。キーがもう一度保存されるまで無視します。",
  "{0} is too big to be a LarkCode layout.": "{0} は LarkCode のレイアウトとしては大きすぎます。",
  "{0} isn't a LarkCode layout file. Export one from Layout → Export… first.":
    "{0} は LarkCode のレイアウトファイルではありません。先に「レイアウト」→「書き出す…」で書き出してください。",
  "A ChatGPT sign-in is already open in your browser.": "ChatGPT のサインインがすでにブラウザーで開いています。",
  "Move LarkCode to your Applications folder and open it from there, then choose Install Command Line Tool… again.":
    "LarkCode を「アプリケーション」フォルダーに移動し、そこから開いてから、もう一度「コマンドラインツールをインストール…」を選んでください。",
  "Add to Dictionary": "辞書に追加",
  "Look Up “{selection}”": "“{selection}” を調べる",
  Cut: "切り取り",
  Copy: "コピー",
  Paste: "貼り付け",
  "Select All": "すべて選択",
  "Copy Link": "リンクをコピー",
  "No Guesses Found": "候補なし",
  "Open a project first.": "先にプロジェクトを開いてください。",
  "{0} couldn't be opened": "{0} を開けませんでした",
  "Open System Settings": "システム設定を開く",
  Close: "閉じる",
  "Notifications are off for {0}": "{0} の通知がオフになっています",
  "{0} couldn't tell you that a step was ready. Allow its notifications in the system settings to hear about it while you're in another app.":
    "{0} はステップの準備ができたことをお知らせできませんでした。ほかのアプリを使っている間も通知を受け取るには、システム設定で通知を許可してください。",
  Notifications: "通知",
  "{0} notifies you when an HLD, LLD, chunk, quiz or set of manual tests is ready while you're in another app. If the test doesn't show, allow notifications in the system settings.":
    "ほかのアプリを使っている間に HLD、LLD、チャンク、クイズ、手動テストの準備ができると、{0} が通知します。テスト通知が表示されない場合は、システム設定で通知を許可してください。",
  "Send a Test": "テスト通知を送る",
  "Test from {0}": "{0} からのテスト",
  "Notifications work.": "通知は正常に動作しています。",
  "Export layout": "レイアウトを書き出す",
  "LarkCode layout": "LarkCode レイアウト",
  "Import layout": "レイアウトを読み込む",
  "Allow this endpoint?": "このエンドポイントを許可しますか？",
  "Send your {0} API key to {1}?": "{0} の API キーを {1} に送信しますか？",
  "{0}\n\nLarkCode remembers your answer for this endpoint.":
    "{0}\n\nLarkCode はこのエンドポイントについての回答を記憶します。",
  "Don't allow": "許可しない",
  Allow: "許可",
  "LarkCode is still working. Close anyway?": "LarkCode はまだ作業中です。閉じますか？",
  "Still running: {0}.\n\nWhat it has finished so far is saved. Open the project again and press Resume to pick up where it stopped.":
    "実行中：{0}。\n\nここまでに完了した分は保存されています。続きから再開するには、プロジェクトをもう一度開いて「再開」を押してください。",
  "Keep Working": "作業を続ける",
  "Close Anyway": "閉じる",
  "The command line tool can't be installed from here": "ここからはコマンドラインツールをインストールできません",
  "Installed the larkcode command at {0}.": "larkcode コマンドを {0} にインストールしました。",
  "If a new terminal can't find larkcode, its folder isn't on your PATH yet. {0} can add this line to {1}:\n\n{2}":
    "新しいターミナルで larkcode が見つからない場合は、フォルダーがまだ PATH に含まれていません。{0} が次の行を {1} に追加できます：\n\n{2}",
  "If a new terminal can't find larkcode, add {0} to your Path in Settings > System > About > Advanced system settings > Environment Variables.":
    "新しいターミナルで larkcode が見つからない場合は、「設定 > システム > バージョン情報 > システムの詳細設定 > 環境変数」で {0} を Path に追加してください。",
  Done: "完了",
  "Add to {0}": "{0} に追加",
  "Added it to {0}.": "{0} に追加しました。",
  "{0} already has it.": "{0} にはすでに追加されています。",
  "Open a new terminal window, then try: larkcode doctor": "新しいターミナルを開いて、larkcode doctor を試してください",
  "The command line tool couldn't be installed": "コマンドラインツールをインストールできませんでした",
  "The language couldn't be saved": "言語を保存できませんでした",
  "Check for Updates…": "アップデートを確認…",
  "API Keys…": "API キー…",
  "GitHub…": "GitHub…",
  "Notifications…": "通知…",
  "Install Command Line Tool…": "コマンドラインツールをインストール…",
  "Settings…": "設定…",
  Language: "言語",
  "Same as This Computer": "このコンピューターと同じ",
  "About {0}": "{0} について",
  Services: "サービス",
  "Hide {0}": "{0} を隠す",
  "Hide Others": "ほかを隠す",
  "Show All": "すべてを表示",
  "Quit {0}": "{0} を終了",
  File: "ファイル",
  "New Window": "新しいウィンドウ",
  "Open Project…": "プロジェクトを開く…",
  "Open Project in This Window…": "このウィンドウでプロジェクトを開く…",
  "Close Window": "ウィンドウを閉じる",
  Edit: "編集",
  Undo: "取り消す",
  Redo: "やり直す",
  "Paste and Match Style": "ペーストしてスタイルを合わせる",
  Delete: "削除",
  Session: "セッション",
  "Reject…": "却下…",
  "Show Next Chunk": "次のチャンクを表示",
  "Re-explain": "もう一度説明",
  Cancel: "キャンセル",
  View: "表示",
  "Toggle Terminal": "ターミナルの表示を切り替え",
  "New Terminal": "新しいターミナル",
  Reload: "再読み込み",
  "Force Reload": "強制的に再読み込み",
  "Toggle Developer Tools": "開発者ツールを切り替え",
  "Actual Size": "実際のサイズ",
  "Zoom In": "拡大",
  "Zoom Out": "縮小",
  "Toggle Full Screen": "フルスクリーンを切り替え",
  Window: "ウィンドウ",
  Minimize: "最小化",
  Zoom: "拡大／縮小",
  "Bring All to Front": "すべてを手前に移動",
  Help: "ヘルプ",
  "LarkCode {0} is ready to install.": "LarkCode {0} をインストールする準備ができました。",
  "Restart now to update, or it installs the next time you quit.":
    "今すぐ再起動して更新するか、次回終了したときにインストールされます。",
  "Restart Now": "今すぐ再起動",
  Later: "後で",
  "is outside the project": "プロジェクトの外にあります",
  "doesn't exist or can't be read": "存在しないか、読み取れません",
  "is an env file": "env ファイルです",
  "The page couldn't load {0}: it {1}.": "ページが {0} を読み込めませんでした：{1}。",
  "Re-planning the chunks (attempt {0})...": "チャンクを計画し直しています（{0} 回目）...",
  'Building after "{0}"...': "「{0}」の後をビルドしています...",
  'Fixing "{0}"...': "「{0}」を修正しています...",
  "Fixing the chunk (attempt {0})...": "チャンクを修正しています（{0} 回目）...",
  "Building...": "ビルドしています...",
  "Building the proposed fix for item {0}...": "項目 {0} の修正案をビルドしています...",
  "Writing a completion for item {0}...": "項目 {0} の補完を書いています...",
  "Updating the rest of the LLD...": "LLD の残りを更新しています...",
  "Writing manual tests...": "手動テストを作成しています...",
  "Preparing {0}. The project has changed since the plan was made, so it is being rewritten to fit...":
    "{0} を準備しています。計画の作成後にプロジェクトが変わったため、合うように書き直しています...",
  "HLD ready in {0}": "{0} の HLD ができました",
  "{0} is ready to review.": "{0} を確認できます。",
  "LLD ready in {0}": "{0} の LLD ができました",
  "The plan of {0} chunk{1} is ready to review.": "{0} 個のチャンクからなる計画を確認できます。",
  "LLD changes ready in {0}": "{0} の LLD の変更案ができました",
  "The proposed changes to the rest of the plan are ready to review.": "計画の残りの部分への変更案を確認できます。",
  "Chunk ready in {0}": "{0} のチャンクができました",
  "{0} ({1} of {2}) is ready to review.": "{0}（{1}/{2}）を確認できます。",
  "Quiz ready in {0}": "{0} のクイズができました",
  "The questions on {0} are ready.": "{0} についての質問ができました。",
  "Manual tests ready in {0}": "{0} の手動テストができました",
  "{0} has nothing to test by hand yet.": "{0} にはまだ手作業で試すものがありません。",
  "{0} has {1} manual test{2} to try.": "{0} の手動テストが {1} 件あります。",
  "Your message: {0}": "あなたのメッセージ：{0}",
  "the fixes that wait": "待っている修正",
  "what to add to the plan": "計画に追加する内容",
  "Planned {0} and added it to the plan as the next chunk.": "{0} を計画し、次のチャンクとして計画に追加しました。",
  "Planned {0} and added them to the plan as the next chunks.": "{0} を計画し、次のチャンクとして計画に追加しました。",
  "Planned {0} and added it to the plan as the last chunk.": "{0} を計画し、最後のチャンクとして計画に追加しました。",
  "Planned {0} and added them to the plan as the last chunks.":
    "{0} を計画し、最後のチャンクとして計画に追加しました。",
  "before **{0}**": "**{0}** の前",
  "at the end": "最後",
  "Added **{0}** to the plan: {1} new chunk{2} {3}. The HLD and the LLD say what changed.":
    "**{0}** を計画に追加しました。新しいチャンクは {1} 個で、位置は{3}です。変更点は HLD と LLD に書かれています。",
  "Add to the plan": "計画に追加",
  "I couldn't finish the chunk I had started, so I'm writing it again. {0}":
    "書きかけのチャンクを完成できなかったため、もう一度書いています。{0}",
  "(no answer)": "（回答なし）",
  "Saving your changes": "変更を保存しています",
  "Cancelled.": "キャンセルしました。",
  "LarkCode is still working on the last step. Wait for it to finish, or cancel it.":
    "LarkCode は前のステップをまだ実行中です。終わるまで待つか、キャンセルしてください。",
  "Cancelled. {0}": "キャンセルしました。{0}",
  "{0} can still join this plan: see the Plan tab.":
    "{0} は今からでもこの計画に追加できます。「計画」タブを見てください。",
  "I'm still planning {0}. I'll write the code as soon as the planning is done.":
    "{0} をまだ計画中です。計画が終わりしだい、コードを書きます。",
  "I couldn't plan {0} yet. It is saved, and I'll try again after your next step.":
    "{0} をまだ計画できていません。依頼は保存してあり、次のステップの後にもう一度試します。",
  "the next chunk": "次のチャンク",
  "I started writing {0} while you reviewed the last one, so I'm carrying on from where I am.":
    "前のチャンクを確認している間に {0} を書き始めていたので、その続きから進めます。",
  "I changed nothing for **{0}**: your code already does it.":
    "**{0}** では何も変更しませんでした。あなたのコードにすでに入っています。",
  "Skipped **{0}**: your code already does it.": "**{0}** をスキップしました。あなたのコードにすでに入っています。",
  "I left **{0}** as it was, and it is waiting for you again.":
    "**{0}** はそのままにしました。もう一度あなたの判断を待っています。",
  "**{0}** ({1} of {2}) is back in your files as you approved it.":
    "**{0}**（{1}/{2}）を承認時の状態でファイルに戻しました。",
  "**{0}** ({1} of {2}) is in your files. Review it in the Changes tab, then approve it, reject it or go back.":
    "**{0}**（{1}/{2}）をファイルに書き込みました。「変更」タブで確認して、承認するか、却下するか、前に戻ってください。",
  "LarkCode proposes changes to the rest of the LLD. Look them over in the Plan tab.":
    "LLD の残りの部分に変更案があります。「計画」タブで確認してください。",
  "No later chunk depends on the change, so the plan stays as it is.":
    "この変更に依存する後のチャンクはないので、計画はそのままです。",
  "I'm still planning {0} in the background, so I'm going on with the next chunk.":
    "{0} は裏側でまだ計画中なので、次のチャンクに進みます。",
  "Approved the HLD.": "HLD を承認しました。",
  "LarkCode reviewed your edits and needs you: see the Review panel.":
    "LarkCode があなたの編集を確認しました。対応が必要です。「レビュー」パネルを見てください。",
  "Approved **{0}**.": "**{0}** を承認しました。",
  "Your own changes are kept, and later chunks build on them.":
    "あなたの変更は残され、後のチャンクはそれを土台にします。",
  "Wrote the HLD: **{0}**. Read it in the Plan tab, then approve it, or tell me what to change.":
    "HLD を作成しました：**{0}**。「計画」タブで読んで承認するか、変えたい点を伝えてください。",
  "Revised the HLD: **{0}**. Approve it when it looks right.":
    "HLD を修正しました：**{0}**。よければ承認してください。",
  "{0}: {1} chunk{2}. Look it over in the Plan tab, then approve it.":
    "{0}：チャンク {1} 個。「計画」タブで確認して承認してください。",
  "Wrote the LLD": "LLD を作成しました",
  "Wrote a new LLD": "新しい LLD を作成しました",
  "Revised the LLD": "LLD を修正しました",
  "Planned **{0}** in {1} chunk{2}.": "**{0}** を {1} 個のチャンクで計画しました。",
  "The LLD is saved.": "LLD は保存されています。",
  "Reading the project, the HLD and the conversation...": "プロジェクト、HLD、会話を読んでいます...",
  "Saved {0} margin note{1} on {2}": "{2} に注釈を {0} 件保存しました",
  "Saved {0} margin note{1} on {2}. They stay beside the code in the Code panel until it changes.":
    "{2} に注釈を {0} 件保存しました。コードが変わるまで、「コード」パネルでコードの横に表示されます。",
  "Reading the project and the conversation...": "プロジェクトと会話を読んでいます...",
  "This is new work, so I'm starting it from scratch.": "これは新しい作業なので、最初から始めます。",
  "I can't tell if this is small enough for one chunk. Do you want all of it in one chunk, which is quickest, or split into chunks by feature, so you review one piece at a time?":
    "1 つのチャンクに収まる大きさか判断できません。すべてを 1 つのチャンクで行いますか（最も速い方法です）？それとも機能ごとにチャンクを分けて、少しずつ確認しますか？",
  "This is bigger than a quick change. Want me to draft a full plan? I'll write a High Level Design (HLD) for you to review first, then a Low Level Design (LLD) that splits the work into small chunks.":
    "これは小さな変更の範囲を超えています。本格的な計画を作りましょうか？まず確認用の HLD（基本設計）を書き、次に作業を小さなチャンクに分けた LLD（詳細設計）を書きます。",
  "Took **{0}** out of your files ({1}).": "**{0}** をファイルから取り除きました（{1}）。",
  "Showing **{0}**, which you approved. Press Next chunk to move on; the chunks after it come back as you left them. If you change this chunk, the approved ones after it are written again and need approving again.":
    "承認済みの **{0}** を表示しています。先に進むには「次のチャンク」を押してください。後のチャンクは前回の状態のまま戻ってきます。このチャンクを変更すると、後に続く承認済みのチャンクは書き直され、もう一度承認が必要になります。",
  "**{0}** is waiting for your decision again.": "**{0}** はもう一度あなたの判断を待っています。",
  "Rejected **{0}** and took it out of your files.": "**{0}** を却下し、ファイルから取り除きました。",
  "The current chunk": "今のチャンク",
  "I'm planning **{0}** in the background as a chunk of its own. {1} stays as it is.":
    "**{0}** を専用のチャンクとして裏側で計画しています。{1}はそのままです。",
  "Should the fix be the next chunk or the last one?":
    "この修正を次のチャンクにしますか？それとも最後のチャンクにしますか？",
  "The fix comes last.": "修正は最後に行います。",
  "The fix comes next.": "修正は次に行います。",
  "**{0}** comes last.": "**{0}** は最後に行います。",
  "**{0}** comes next.": "**{0}** は次に行います。",
  "I saved **{0}**, so you don't have to ask again.": "**{0}** を保存したので、もう一度依頼する必要はありません。",
  "{0} Should I add it to the current plan, or make it the next plan after this one? You can go on with this plan meanwhile.":
    "{0} 今の計画に追加しますか？それともこの後の次の計画にしますか？その間も今の計画を進められます。",
  "{0} It is up next: start it from the Plan tab once this task is finished.":
    "{0} 次の計画に入っています。このタスクが終わったら「計画」タブから始めてください。",
  "**{0}** is up next, after this plan.": "**{0}** はこの計画の次に行います。",
  "Saved your changes to **{0}**.": "**{0}** への変更を保存しました。",
  "Removed **{0}**.": "**{0}** を削除しました。",
  "I'm drafting what **{0}** changes again, in the background.":
    "**{0}** による変更点の下書きを裏側で作り直しています。",
  "I'm starting **{0}** without the files sent with it. {1}": "送信されたファイルなしで **{0}** を始めます。{1}",
  "**{0}** stays in your files as it is until the fix is ready.":
    "修正ができるまで、**{0}** はそのままファイルに残ります。",
  "**{0}** is no longer a chunk of its own.": "**{0}** は専用のチャンクではなくなりました。",
  "Your fix request is saved.": "修正の依頼は保存されています。",
  "Everything as it was is saved in the checkpoint `{0}`, in case you want it back.":
    "元に戻したくなったときのために、以前の状態をすべてチェックポイント `{0}` に保存しました。",
  "Saving a checkpoint, then doing the change again...": "チェックポイントを保存してから、変更をやり直します...",
  "Back at the LLD's review. Approve the LLD to start the chunks again, or tell me what to change.":
    "LLD の確認に戻りました。LLD を承認してチャンクを最初から始めるか、変えたい点を伝えてください。",
  "Back at the HLD's review. Approve it to plan again, or tell me what to change.":
    "HLD の確認に戻りました。承認して計画し直すか、変えたい点を伝えてください。",
  "Started over with a blank request. Describe what to build in the chat.":
    "まっさらな状態からやり直します。作りたいものをチャットで説明してください。",
  "Going back to {0}...": "{0} に戻っています...",
  "**{0}** is already the chunk on show.": "**{0}** はすでに表示中のチャンクです。",
  "Took {0} later chunk{1} out of your files and kept {2} for when you come forward again.":
    "後のチャンク {0} 個をファイルから取り除きました。また先に進むときのために保存してあります。",
  "Going forward to {0}...": "{0} に進んでいます...",
  "**{0}** is back in your files{1}.": "**{0}** をファイルに戻しました{1}。",
  ", still approved": "（承認済みのまま）",
  "Stopped at **{0}**, which waits for your decision.": "**{0}** で止まりました。あなたの判断を待っています。",
  "Tell me what to change in it.": "どこを変えるか教えてください。",
  "Which chunk should I go back to? Name it, or pick it in the Plan tab.":
    "どのチャンクに戻りますか？名前を伝えるか、「計画」タブで選んでください。",
  "Answer the questions in the Quiz panel.": "「クイズ」パネルで質問に答えてください。",
  "Nothing to test by hand in this chunk yet: approve it when you're ready.":
    "このチャンクにはまだ手作業で試すものがありません。よければ承認してください。",
  "Try each test in the Manual tests panel and check it off when it works.":
    "「手動テスト」パネルの各テストを試し、うまくいったらチェックを付けてください。",
  "Explained the chunk again: see the Description panel.":
    "チャンクをもう一度説明しました。「説明」パネルを見てください。",
  "Finish the current task first: approve or reject its remaining chunks.":
    "先に今のタスクを終わらせてください。残りのチャンクを承認するか却下してください。",
  "This chunk": "このチャンク",
  "Approve HLD": "HLD を承認",
  "Approve LLD": "LLD を承認",
  "Take the new LLD": "新しい LLD を採用",
  'Approve "{0}"': "「{0}」を承認",
  "Keep the old plan": "元の計画を残す",
  "Reject: {0}": "却下：{0}",
  "{0} has no mainland-China endpoint; leave the region as global.":
    "{0} には中国本土用のエンドポイントがありません。リージョンは「グローバル」のままにしてください。",
  "Created a git repository for the project.": "プロジェクトの git リポジトリを作成しました。",
  "Set up LarkCode in this project (mode: {0}).": "このプロジェクトに LarkCode をセットアップしました（モード：{0}）。",
  "Choose a model for each role in Settings… before you ask for an HLD.":
    "HLD を依頼する前に、「設定…」で各担当のモデルを選んでください。",
  "Every role uses {0}:{1}; change models in Settings….":
    "すべての担当が {0}:{1} を使います。モデルは「設定…」で変更できます。",
  "Add your {0} under API keys… before you ask for an HLD.":
    "HLD を依頼する前に、「API キー…」で {0} を追加してください。",
  "Explain mode: LarkCode only explains, and changes nothing until you switch back.":
    "解説モード：LarkCode は説明だけを行い、モードを戻すまで何も変更しません。",
  "Compact the conversation": "会話を要約",
  "Compact the conversation: {0}": "会話を要約：{0}",
  "Summarizing the conversation...": "会話を要約しています...",
  "There's nothing to compact: the conversation is still short, or is already a summary.":
    "要約するものがありません。会話がまだ短いか、すでに要約されています。",
  "Compacted {0} exchange{1}, from about {2} tokens to {3}. Your next message sends the summary instead. The messages stay here for you.":
    "{0} 回のやり取りを約 {2} トークンから {3} トークンに要約しました。次のメッセージからは要約を送ります。元のメッセージはここに残ります。",
  "Clear the conversation": "会話を消去",
  "Cleared. I won't look back at the earlier messages. Your files, and the HLD, LLD and chunks of any task under way, are as they were.":
    "消去しました。以前のメッセージは参照しません。ファイルと、進行中のタスクの HLD、LLD、チャンクはそのままです。",
  " in {0} files": "（{0} 個のファイル）",
  'Revert "{0}"{1}': "「{0}」を取り消す{1}",
  "Reverted **{0}** in {1} with a new commit ({2}).": "{1} の **{0}** を新しいコミット（{2}）で取り消しました。",
  "Next chunk": "次のチャンク",
  "Back, discarding my edits": "自分の編集を破棄して戻る",
  'Go back to "{0}"': "「{0}」に戻る",
  "Update the LLD": "LLD を更新",
  "Take the quiz": "クイズを受ける",
  "Submit quiz answers": "クイズの回答を送信",
  "You passed the quiz ({0}). Approve the chunk when you're ready.":
    "クイズに合格しました（{0}）。よければチャンクを承認してください。",
  "Not passed yet: {0}, and {1} passes. Ask for new questions in the Quiz panel.":
    "まだ合格していません（{0}、合格は {1}）。「クイズ」パネルで新しい問題を出せます。",
  "Skip the quiz": "クイズをスキップ",
  "Get manual tests": "手動テストを作成",
  "Skip manual tests": "手動テストをスキップ",
  "Re-explain: {0}": "もう一度説明：{0}",
  "Accept item {0}": "項目 {0} を採用",
  "Keep my code for item {0}": "項目 {0} は自分のコードを残す",
  "Answer item {0}": "項目 {0} に回答",
  "Saved this layout for this project.": "このレイアウトをこのプロジェクト用に保存しました。",
  "Saved the {0} layout as the project's layout.": "「{0}」レイアウトをプロジェクトのレイアウトとして保存しました。",
  "Approve what is added to the plan": "計画への追加内容を承認",
  "Start next plan": "次の計画を始める",
  "Nothing changed in the settings.": "設定に変更はありません。",
  "Saved the project's settings. {0}.": "プロジェクトの設定を保存しました。{0}。",
  "Testing the models": "モデルをテストしています",
  "LarkCode isn't set up in {0}. Set it up first.":
    "{0} では LarkCode がセットアップされていません。先にセットアップしてください。",
  "No models are set yet. Choose one for each role, save, then test them.":
    "モデルがまだ設定されていません。各担当のモデルを選んで保存してから、テストしてください。",
  "Testing {0} model{1} with a sample planner prompt...":
    "計画担当のサンプルプロンプトで {0} 個のモデルをテストしています...",
  "That question is no longer waiting for an answer.": "その質問はもう回答を待っていません。",
  "Discarded the saved work. Running the step again starts from scratch.":
    "保存した作業を破棄しました。このステップをもう一度実行すると、最初から始まります。",
  "do that": "その操作を行う",
  "{0} tokens in, {1} out": "入力 {0} トークン、出力 {1} トークン",
  "first try": "1 回目",
  "attempt {0}": "{0} 回目",
  "Valid output on the {0} ({1}).": "{0}で有効な出力が得られました（{1}）。",
  "Type “next” in the chat to try again.": "もう一度試すには、チャットに /next と入力してください。",
  "Press Write the LLD to try again.": "もう一度試すには、「LLD を作成」を押してください。",
  "This covers your earlier request{0} too, which {1} been started yet:\n{2}":
    "まだ始まっていなかった以前の依頼にもあわせて対応します：\n{2}",
  "I'm drafting what it changes in the HLD, the LLD and the chunks, in the background. I'll show you only that to review. Approved chunks stay approved.":
    "HLD、LLD、チャンクの変更点の下書きを裏側で作っています。確認していただくのはその部分だけです。承認済みのチャンクは承認済みのままです。",
  "Start fresh from the LLD": "LLD からやり直す",
  "Start fresh from the HLD": "HLD からやり直す",
  "Start a new task": "新しいタスクを始める",
  "Saving a checkpoint, then taking the chunks out of your files...":
    "チェックポイントを保存してから、チャンクをファイルから取り除いています...",
  "Saving a checkpoint, then taking the chunks out and dropping the LLD...":
    "チェックポイントを保存してから、チャンクを取り除き、LLD を破棄しています...",
  "Saving a checkpoint, then clearing the task...": "チェックポイントを保存してから、タスクを消去しています...",
  "Yes, this once": "はい、今回だけ",
  No: "いいえ",
  "LarkCode wants to {0}. {1}. Allow it?": "LarkCode が次の操作の許可を求めています：{0}。{1}。許可しますか？",
  "the folder `{0}`": "フォルダー `{0}`",
  "Yes, and always allow {0} in this project": "はい、このプロジェクトでは今後も{0}を許可する",
  " and ": "と",
  "That terminal has ended. Open a new one.": "そのターミナルは終了しています。新しいターミナルを開いてください。",
  "{0} terminals are open, the most a window runs. Close one first.":
    "ターミナルは 1 つのウィンドウで最大 {0} 個です。先にどれかを閉じてください。",
  "The terminal couldn't start {0}: {1}": "ターミナルで {0} を起動できませんでした：{1}",
  "Terminal {0}": "ターミナル {0}",
  "This is a development build; it doesn't update itself.": "これは開発用ビルドなので、自動更新されません。",
  "This build wasn't made for a release channel, so it doesn't update itself.":
    "このビルドはリリースチャンネル用ではないため、自動更新されません。",
  "Updates are switched off (LARKCODE_DISABLE_UPDATES=1).": "更新は無効になっています（LARKCODE_DISABLE_UPDATES=1）。",
  "This copy isn't signed by Apple, so it can't update itself. Download the latest version to update it.":
    "このコピーは Apple の署名がないため、自動更新できません。最新版をダウンロードして更新してください。",
  "This copy was installed from a package. Install the new release's package to update it.":
    "このコピーはパッケージからインストールされています。新しいリリースのパッケージをインストールして更新してください。",
  "Update failed: {0}": "更新に失敗しました：{0}",
  "Couldn't check for updates: {0}": "アップデートを確認できませんでした：{0}",
  "LarkCode {0} is downloading. You'll be asked to restart when it's ready.":
    "LarkCode {0} をダウンロードしています。準備ができたら再起動をお願いします。",
  "LarkCode {0} is the latest version.": "LarkCode {0} は最新バージョンです。",
  "Attach a folder to the chat": "チャットにフォルダーを添付",
  "Open a project": "プロジェクトを開く",
  "{0} only opens projects you chose. Use Open Project… to pick {1}.":
    "{0} は、あなたが選んだプロジェクトだけを開きます。「プロジェクトを開く…」で {1} を選んでください。",
  "{0} doesn't exist. Choose another folder.": "{0} は存在しません。別のフォルダーを選んでください。",
  "{0} is a file, not a folder. Choose a project folder.":
    "{0} はフォルダーではなくファイルです。プロジェクトフォルダーを選んでください。",
  "Yes, and always allow commands that only read in this project":
    "はい、このプロジェクトでは今後も読み取るだけのコマンドを許可する",
  "every `{0}` command (`{1} *`)": "すべての `{0}` コマンド（`{1} *`）",
};
