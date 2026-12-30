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
2. GitHub の [OAuth App](https://github.com/settings/developers) を作ります。`<URL>` は `https://workflowy-mcp.<サブドメイン>.workers.dev` です
   - Homepage URL: `<URL>`
   - Authorization callback URL: `<URL>/callback`
3. 次の4つをシークレットとして登録します。値をコマンドの引数に書くと、シェルの履歴に残ります

   | 名前 | 値 |
   |---|---|
   | `WORKFLOWY_API_KEY` | [WorkFlowy の API キー](https://workflowy.com/api-key)。CLI とは別のキーを発行すると、片方だけを無効にできます |
   | `GITHUB_CLIENT_ID`・`GITHUB_CLIENT_SECRET` | 手順2で作った OAuth App の値 |
   | `ALLOWED_GITHUB_USER_ID` | 使う人の GitHub の数値の ID。`gh api user --jq .id` で分かります |

   - 初回は Worker がまだ無いため、ファイルに書いて `npm run deploy -- --secrets-file <ファイル>` で一緒に登録し、終わったらファイルを消します
   - 2回目以降は `npx cf workers secrets update <名前> --worker workflowy-mcp` で変更します
4. claude.ai の[コネクタの画面](https://claude.ai/customize/connectors)で「Add custom connector」を選び、`<URL>/mcp` を登録して接続します
5. 接続したコネクタの「Tool permissions」で、`delete_node` を「Always ask」（表示されない場合は「Needs approval」）にします。サーバーは、Claude が確認せずに2回続けて呼ぶことまでは止められないためです

`ALLOWED_GITHUB_USER_ID` が無いか正しくない場合は、だれもログインできません。値を変えると、発行済みのトークンもすぐ使えなくなります。

## 開発

```bash
npm test             # Workers ランタイム上のテスト。外部との通信はすべて偽物に置き換える
npm run type-check
npm run lint
npm run build
```
