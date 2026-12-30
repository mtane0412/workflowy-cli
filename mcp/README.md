# workflowy-mcp

WorkFlowy を claude.ai（Web・スマホ）と Claude Desktop から操作するための、リモート MCP サーバーです。Cloudflare Workers で動き、GitHub のログインで本人だけが使えます。

設計と、その根拠にした公式ドキュメントは [docs/mcp-server-design.md](../docs/mcp-server-design.md) にまとめています。

## できること

| ツール | 内容 |
|---|---|
| `list_nodes`・`get_node`・`list_targets` | 直下の一覧・1件取得・追加先の一覧 |
| `search_nodes`・`get_tree` | 検索・ツリー表示 |
| `create_node`・`update_node` | 追加・編集 |
| `complete_node`・`uncomplete_node` | 完了・完了の取り消し |
| `delete_node` | 削除（取り消せません） |

- 検索とツリーは、API の制限（全件取得は1分に1回）のため、取得した結果を60秒間使い回します。直前の変更が含まれない場合は、結果に示します
- `delete_node` は、1回目の呼び出しでは消さず、消える内容と確認用の値を返します。その値を付けた2回目の呼び出しでだけ消します

## 立てる手順

Node.js 24 と Cloudflare のアカウントが必要です。

1. `npm ci` を実行します
2. 4つのシークレットに仮の値 `unset` を入れてデプロイします。初回は、必要なシークレットがそろっていないとデプロイできず、Worker ができるまで1つずつ登録することもできないためです。仮の値の間は、だれもログインできません

   ```bash
   echo '{"WORKFLOWY_API_KEY":"unset","GITHUB_CLIENT_ID":"unset","GITHUB_CLIENT_SECRET":"unset","ALLOWED_GITHUB_USER_ID":"unset"}' > placeholder.json
   npm run deploy -- --secrets-file placeholder.json
   rm placeholder.json
   ```

   最後に表示される `https://workflowy-mcp.<サブドメイン>.workers.dev` が、以下の `<URL>` です。KV と Durable Object も一緒に作られます。直後は、反映が終わるまで（長くて2分ほど） `error code: 1042` が返ることがあります
3. GitHub の [OAuth App](https://github.com/settings/applications/new) を作り、Client Secret を発行します
   - Homepage URL: `<URL>`
   - Authorization callback URL: `<URL>/callback`
4. シークレットを1つずつ本物の値に置き換えます。値は実行後に聞かれるので、コマンドの引数やファイルには書きません

   ```bash
   npx cf workers secrets update WORKFLOWY_API_KEY --worker workflowy-mcp --type secret_text
   npx cf workers secrets update GITHUB_CLIENT_ID --worker workflowy-mcp --type secret_text
   npx cf workers secrets update GITHUB_CLIENT_SECRET --worker workflowy-mcp --type secret_text
   npx cf workers secrets update ALLOWED_GITHUB_USER_ID --worker workflowy-mcp --type secret_text
   ```

   | 名前 | 値 |
   |---|---|
   | `WORKFLOWY_API_KEY` | [WorkFlowy の API キー](https://workflowy.com/api-key)。CLI とは別のキーを発行すると、片方だけを無効にできます |
   | `GITHUB_CLIENT_ID`・`GITHUB_CLIENT_SECRET` | 手順3で作った OAuth App の値 |
   | `ALLOWED_GITHUB_USER_ID` | 使う人の GitHub の数値の ID。`gh api user --jq .id` で分かります |

   端末から入力できない環境（Claude Code の `!` など）では、値を標準入力から渡します。macOS なら、伏せ字の入力欄を開いて渡せます

   ```bash
   osascript -e 'text returned of (display dialog "WORKFLOWY_API_KEY" default answer "" with hidden answer)' | npx cf workers secrets update WORKFLOWY_API_KEY --worker workflowy-mcp --type secret_text
   ```

   値を変えるときも同じコマンドを使います。2回目以降のデプロイは `npm run deploy` だけで、登録済みの値はそのまま残ります
5. claude.ai の[コネクタの画面](https://claude.ai/customize/connectors)で「Add custom connector」を選び、`<URL>/mcp` を登録して接続します
6. 接続したコネクタの「Tool permissions」で、`delete_node` を「Always ask」（表示されない場合は「Needs approval」）にします。サーバーは、Claude が確認せずに2回続けて呼ぶことまでは止められないためです

`ALLOWED_GITHUB_USER_ID` が無いか正しくない場合は、だれもログインできません。値を変えると、発行済みのトークンもすぐ使えなくなります。

## 開発

```bash
npm test             # Workers ランタイム上のテスト。外部との通信はすべて偽物に置き換える
npm run type-check
npm run lint
npm run build
```
