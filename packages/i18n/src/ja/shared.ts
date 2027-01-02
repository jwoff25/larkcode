/** Japanese for the schemas, model providers and RPC. Keys are the English texts; see `Catalogue`. */
export const SHARED: Readonly<Record<string, string>> = {
  "no reply for {0}; the model stopped responding": "{0}の間応答がありません。モデルの応答が止まりました",
  "request took longer than {0} while the model kept writing; it may be stuck repeating itself. Try again, or set a lower maxOutputTokens for this model":
    "モデルが書き続けている間に、リクエストが{0}を超えました。同じ内容を繰り返している可能性があります。もう一度試すか、このモデルの maxOutputTokens を小さくしてください",
  "request was aborted": "リクエストが中止されました",
  "request failed: {0}": "リクエストに失敗しました：{0}",
  "{0} min": "{0} 分",
  "your ChatGPT account can't use its plan in other apps. It needs a Plus or Pro plan, and a workspace may turn this off. Choose another provider in Settings":
    "この ChatGPT アカウントでは、プランをほかのアプリで使えません。Plus か Pro プランが必要です。ワークスペースで無効になっている場合もあります。「設定」で別のプロバイダーを選んでください",
  'your ChatGPT plan doesn\'t support this model or something the request uses. Choose another model in Settings ("larkcode chatgpt models" lists yours)':
    'この ChatGPT プランは、このモデルかリクエストで使う機能に対応していません。「設定」で別のモデルを選んでください（使えるモデルは "larkcode chatgpt models" で確認できます）',
  "ChatGPT couldn't check your plan's usage. Try again in a few minutes":
    "ChatGPT がプランの使用状況を確認できませんでした。数分後にもう一度試してください",
  "ChatGPT couldn't look up your account. Try again in a few minutes":
    "ChatGPT がアカウントを確認できませんでした。数分後にもう一度試してください",
  "ChatGPT didn't accept this account. Try again, and sign in again if it keeps happening":
    "ChatGPT がこのアカウントを受け付けませんでした。もう一度試し、続くようならサインインし直してください",
  "ChatGPT plans don't allow this kind of request": "ChatGPT プランではこの種類のリクエストは許可されていません",
  "LarkCode isn't allowed to use your ChatGPT plan. Sign in again and allow plan usage":
    "LarkCode に ChatGPT プランの使用が許可されていません。もう一度サインインして、プランの使用を許可してください",
  "you have reached a usage limit of your ChatGPT plan, or the limit you set for LarkCode. See {0}, or choose another model in Settings":
    "ChatGPT プランの使用上限か、LarkCode 用に設定した上限に達しました。{0} を確認するか、「設定」で別のモデルを選んでください",
  'ChatGPT refused the sign-in. Sign in again under API keys… or with "larkcode chatgpt signin"':
    'ChatGPT がサインインを拒否しました。「API キー…」でもう一度サインインするか、"larkcode chatgpt signin" を実行してください',
  ". It resets on {0}": "。{0} にリセットされます",
  '. OpenAI says: "{0}"': "。OpenAI からのメッセージ：「{0}」",
  "no attempts were made": "一度も試していません",
  "{0} gave no valid output after {1} attempt(s). Last problem: {2}":
    "{0} は {1} 回試しても有効な出力を返しませんでした。最後の問題：{2}",
  "chatgpt needs a ChatGPT sign-in, which isn't available here.":
    "chatgpt には ChatGPT のサインインが必要ですが、ここでは利用できません。",
  "change apiKeyEnv": "apiKeyEnv を変更してください",
  "name another variable with apiKeyEnv": "apiKeyEnv で別の変数を指定してください",
  '{0} needs an API key, but {1} is not set. Save it with "larkcode keys set {2}" (or under API keys… in the desktop app), set it in the environment, or {3} in the project\'s config.json.':
    '{0} には API キーが必要ですが、{1} が設定されていません。"larkcode keys set {2}"（デスクトップアプリでは「API キー…」）で保存するか、環境変数に設定するか、プロジェクトの config.json で{3}。',
  "enter the server's base URL to list its models": "モデルを一覧表示するには、サーバーのベース URL を入力してください",
  "didn't accept the API key (HTTP {0})": "API キーが受け付けられませんでした（HTTP {0}）",
  "no answer after {0}s": "{0} 秒以内に応答がありませんでした",
  "couldn't be reached": "接続できませんでした",
  "the list of models wasn't in the expected form": "モデルの一覧が想定した形式ではありませんでした",
  "Paste the key first.": "先にキーを貼り付けてください。",
  "That is too long to be an API key.": "API キーとしては長すぎます。",
  "An API key has no spaces or line breaks.": "API キーに空白や改行は使えません。",
  "Something went wrong inside LarkCode. The details are in the app's log.":
    "LarkCode の内部で問題が発生しました。詳細はアプリのログにあります。",
  "{0} MB": "{0} MB",
  "{0} KB": "{0} KB",
  "{0} bytes": "{0} バイト",
  "Can't attach `{0}`: LarkCode can attach images (PNG, JPEG, GIF or WebP) and text files, and this is neither.":
    "`{0}` を添付できません。LarkCode に添付できるのは画像（PNG、JPEG、GIF、WebP）とテキストファイルで、これはどちらでもありません。",
  "Can't attach `{0}`: it is {1}, and images can be at most {2}.":
    "`{0}` を添付できません。サイズは {1} ですが、画像は {2} までです。",
  "Can't attach `{0}`: it is {1}, and text files can be at most {2}. Attach the part that matters.":
    "`{0}` を添付できません。サイズは {1} ですが、テキストファイルは {2} までです。必要な部分だけを添付してください。",
  "Draft a full plan": "本格的な計画を作る",
  "Split into chunks by feature": "機能ごとのチャンクに分ける",
  "Do it in one chunk": "1 つのチャンクで行う",
  "A double quote isn't closed.": "二重引用符が閉じられていません。",
  "A single quote isn't closed.": "一重引用符が閉じられていません。",
  "Enter a command.": "コマンドを入力してください。",
  "A command can't have an empty argument.": "コマンドに空の引数は使えません。",
  "Repair sets it aside and starts it again.": "修復すると、このファイルを別の場所に移して作り直します。",
  "Repair drops the bad lines and keeps the rest.": "修復すると、不正な行を取り除いて残りを保持します。",
  "Repair takes the chunk back to its decision; approve it again to review your edits.":
    "修復すると、チャンクは判断待ちに戻ります。もう一度承認すると編集をレビューします。",
  "Repair can't fix this: restore LarkCode's files from a checkpoint, or start fresh.":
    "これは修復できません。チェックポイントから LarkCode のファイルを復元するか、最初からやり直してください。",
  "chunk {0}": "チャンク {0}",
  planner: "計画担当",
  chunker: "チャンク担当",
  explainer: "解説担当",
  reconciler: "レビュー担当",
  quizmaster: "クイズ担当",
  learn: "学習",
  pro: "プロ",
  custom: "カスタム",
};
