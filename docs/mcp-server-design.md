# WorkFlowy MCP サーバーの設計

状態: **承認済み**（2026-12-30）。リポジトリは A 案（`mcp/`）、ログインは A 案（GitHub の OAuth App）に決まりました。

`workflowy` CLI と同じ操作を claude.ai（Web・スマホ）と Claude Desktop から使えるようにする、リモート MCP サーバーの設計です。外部の仕様は、2026-12-30 に末尾の公式ドキュメントで確認しました。同じ日にデプロイし、接続・動作・上限に対する余裕も確かめました。

## 決まっていること

- Cloudflare Workers に TypeScript で書く。Go のコードは使い回さない
- 操作は、読む（一覧・取得・検索・ツリー）・追加・編集・完了／未完了・削除
- 削除は、1回目の呼び出しでは消さず、確認用の値を付けた2回目の呼び出しでだけ消す
- HTTPS で公開し、OAuth のログインでユーザー本人だけが使えるようにする

## 全体の構成

```
claude.ai / Claude Desktop / スマホ
   │  Anthropic のサーバーから HTTPS で接続
   ▼
Worker「workflowy-mcp」
   ├─ OAuth（workers-oauth-provider）── ログインは GitHub に任せる
   │     └─ KV: 許可とトークンの記録
   ├─ /mcp: MCP のツール
   └─ Durable Object（1個）: 全件取得の一時保存・検索・削除の確認用の値
         │
         ▼
      WorkFlowy 公式 API（API キーは Worker の Secret）
```

| 部品 | 採用するもの | 理由 |
|---|---|---|
| MCP | `agents` の `createMcpHandler` と `@modelcontextprotocol/server` 2.x | Cloudflare が新規に勧める形。以前の `McpAgent` は非推奨 [1] |
| OAuth | `@cloudflare/workers-oauth-provider` 1.x の `OAuthProvider` | 認可と MCP を1つの Worker にまとめられる [2]。2つに分ける形が推奨だが、MCP サーバーが1つなので分ける利点が無い |
| 開発・デプロイ | `cf` と `cloudflare.config.ts` | 新規のプロジェクトのため。`doorbell` と同じ構成 |
| URL | `https://workflowy-mcp.<サブドメイン>.workers.dev/mcp` | DNS の設定が要らない。独自ドメインに変えると、claude.ai でコネクタの登録し直しが必要 |

## 1. リポジトリの置き場所

| 案 | 良い点 | 悪い点 |
|---|---|---|
| **A. このリポジトリの `mcp/`（推奨）** | API の仕様メモ（`docs/workflowy-api.md`）を CLI と共有でき、API の変更に両方で気づきやすい。新しいリポジトリが要らない | Go と TypeScript が同居し、CI のジョブと Dependabot の設定が増える |
| B. 新しいリポジトリ | 言語・CI・リリースが分かれる | 仕様メモが二重になり、ずれやすい |

このリポジトリは公開です。API キー・Client Secret・GitHub のユーザー ID・アカウント ID・デプロイ先の URL は、A でも B でもリポジトリに書きません。

## 2. ログイン

### 方式

| 案 | 良い点 | 悪い点 |
|---|---|---|
| **A. GitHub の OAuth App（推奨）** | ライブラリに、外部のログインをつなぐ部品と手順がある [3]。GitHub の2要素認証がそのまま効く | GitHub で OAuth App を1つ作る |
| B. Cloudflare Access（メールのワンタイム PIN など） | GitHub が要らない。Cloudflare の画面で許可する人を管理できる [4] | Zero Trust の組織の用意が要り、設定する場所が増える |

### 流れ

1. claude.ai でコネクタに接続すると、Worker の同意画面が開く。接続元の名前と、戻り先のホスト名を表示する
2. 許可すると GitHub のログインに移る。GitHub には追加の権限（scope）を求めない
3. Worker が GitHub のユーザー ID（数値）を調べ、本人の ID と一致したときだけトークンを発行する。GitHub のトークンはここで捨てる
4. 以後、claude.ai は Worker が発行したトークンで `/mcp` を呼ぶ

### 本人だけを通す方法

- Worker の Secret `ALLOWED_GITHUB_USER_ID` と**数値の ID** で照合する。ユーザー名は変更でき、手放した名前を他人が取れるため使わない
- 照合はログイン時だけでなく、`/mcp` の呼び出しのたびにも行う。Secret を変えれば、発行済みのトークンもすぐ使えなくなる
- Secret が無い、または形式が正しくない場合は、全員を拒否する
- 戻り先は claude.ai の `https://claude.ai/api/mcp/auth_callback` だけを受け付ける。別のアプリが本人に許可を押させて、トークンを得るのを防ぐため
- クライアントの自由な登録（DCR）は開けず、Anthropic が公開するクライアント情報（CIMD）だけを使う
- アクセストークンは1時間、更新用のトークンは最後に使ってから30日で切れる

### claude.ai で使えることの根拠

| 要件 | 出典 | この設計 |
|---|---|---|
| URL を指定してコネクタを追加できる。Free・Pro・Max・Ultra・Team・Enterprise が対象（Team・Enterprise で追加できるのは Owner など） | [5][6] | Free は1個まで |
| Web・Desktop・スマホのどれでも、Anthropic のサーバーから接続する | [5] | 公開 URL の443番で受ける |
| 認証が無い呼び出しに 401 と `resource_metadata` を返す | [7] | ライブラリが返す |
| CIMD か DCR に対応する。PKCE（S256）は必須 | [7] | CIMD と PKCE に対応 |
| ログインを保つには `offline_access` と更新用のトークンが要る | [5][7] | 対応 |

2026-12-30 にデプロイし、claude.ai に登録して GitHub でログインできることを確かめました（CIMD のまま。DCR は不要）。

## 3. ツール

| ツール | 内容 | WorkFlowy API |
|---|---|---|
| `list_nodes` | 直下の一覧（`inbox`・`today` なども可） | `GET /nodes` |
| `get_node` | 1件取得 | `GET /nodes/:id` |
| `list_targets` | 追加先に使えるターゲット | `GET /targets` |
| `search_nodes` | 名前とメモから検索。祖先の名前も返す | `GET /nodes-export` |
| `get_tree` | 起点と深さを指定してツリー表示 | `GET /nodes-export` |
| `create_node` | 追加。親の指定は必須 | `POST /nodes` |
| `update_node` | 名前・メモ・表示形式の編集 | `POST /nodes/:id` |
| `complete_node`・`uncomplete_node` | 完了・未完了 | `POST /nodes/:id/complete`・`/uncomplete` |
| `delete_node` | 削除（確認つき） | `DELETE /nodes/:id` |

- ID・短縮 ID・URL の解釈、`priority` 順の並べ替え、ミラーの見分け方、エラーの形は `internal/workflowy/` に合わせる
- 書き込みは、失敗しても自動で再試行しない（二重の追加を防ぐため）
- エクスポートのツールは作らない。claude.ai が受け取れる結果は1回に約15万文字までで [8]、全件は入りきらないことがあるため。検索とツリーも件数と文字数に上限を設け、省いた場合は省いた件数を返す

### 削除の確認

1. `delete_node` に対象だけを渡すと、消さずに、対象の名前とメモ・直下の子の数・子の名前（20件まで）・ミラーだけが消えるか・確認用の値を返す
2. 同じ対象と確認用の値を渡すと、対象と直下の子を取得し直し、1回目と同じときだけ消す。変わっていれば消さずに、新しい内容と値を返す。このサーバーからの書き込みは1つずつ順に行い、確認と削除の間に割り込ませない（WorkFlowy のアプリなど、外からの変更が同じ瞬間に入ることまでは防げない）

確認用の値は推測できない乱数で、5分間・1回だけ使えます。対象は ID・短縮 ID・URL だけで受け付けます。`today` など、指すノードが変わる指定は使えません。

**限界**: この仕組みは取り違えを防ぎますが、Claude が人に聞かずに2回続けて呼ぶことは止められません。ツールの説明に「1回目の内容をユーザーに見せ、了承を得てから2回目を呼ぶ」と書き、破壊的な操作の印（`destructiveHint`）を付けます。確実に人が確認するには、claude.ai のコネクタの設定で `delete_node` を「Always ask」（表示されない場合は「Needs approval」）にしてください [9]。

## 4. 1分に1回の制限への対処

WorkFlowy の公式 API に検索は無く、検索とツリーには全件取得（`GET /nodes-export`、アカウントごとに1分に1回）が要ります。

- 全件取得を Durable Object 1個に集め、結果を60秒だけ保存する。60秒以内の検索とツリーは保存した結果を使うため、続けて何度でも実行できる
- 同時に来た要求は、1回の全件取得にまとめる
- 60秒を過ぎた結果は使わず、削除する。ノートの中身を Cloudflare に残し続けないため
- 結果には、必ず取得した時刻を付ける。取得後にこのサーバーから書き込んでいれば「直前の変更は含まれない」と、次に取得できる時刻も返す。最新の状態は、この制限を受けない `list_nodes`・`get_node` で読める
- CLI が直前に全件取得していて制限に当たった場合は、古い結果で代用せず、いつ再実行できるかをエラーで返す

## 5. 費用

**無料枠に収まる見込みで、月0ドル**です。

| 項目 | 無料枠 [10][11] | 1日200回呼び出した場合の見込み |
|---|---|---|
| Worker の呼び出し | 1日10万回 | 数百回 |
| Worker の CPU 時間 | 1回10ミリ秒 | 半数ほどが10ミリ秒を超える（下記） |
| KV の書き込み | 1日1,000回 | ログインとトークンの更新で数十回 |
| Durable Object の呼び出し | 1日10万回 | 数百回 |
| Durable Object の保存容量 | 合計5GB | 全件取得1回分を60秒だけ |

注意が要るのは CPU 時間です。全件の解析と検索は、1回30秒まで使える Durable Object で行い [12]、Worker には軽い処理だけを残します。

2026-12-30 にデプロイ先で測った結果は次のとおりです。CPU 時間の超過で打ち切られた要求はありませんでした。

| 対象 | 件数 | 中央値 | 最大 | 10ミリ秒超 |
|---|---|---|---|---|
| Worker への POST（ほとんどが `/mcp`） | 57 | 12ミリ秒 | 47ミリ秒 | 30件 |
| そのうちツールの呼び出し | 25 | 9ミリ秒 | 28ミリ秒 | 12件 |
| Durable Object | 24 | 1ミリ秒 | 8ミリ秒 | 0件 |

無料プランの上限を超える要求が多いため、無料プランでは今後打ち切られる可能性があります。その場合の選択肢は有料プラン（アカウント全体で月5ドルから [10]）で、切り替える前に相談します。

メモリの上限は128MBです。2026-12-30 に測った全件取得は113件・約34KBで、十分な余裕があります。取得のたびに、件数と大きさだけをログ（`export_fetched`）に残します。

## 6. 秘密情報

| 値 | 置き場所 | 入力する人 |
|---|---|---|
| WorkFlowy の API キー | Worker の Secret | ユーザー |
| GitHub の Client ID・Client Secret | Worker の Secret | ユーザー |
| 許可する GitHub のユーザー ID | Worker の Secret | ユーザー |

- API キーは CLI 用と分けて新しく発行するのを勧めます。漏れたときに片方だけ無効にできるためです
- ログには、ノートの中身・トークン・API キーを出しません
- API キーには読み取り専用などの権限の区別が見当たりません（`docs/workflowy-api.md`）。Worker に侵入されると、全ノートの読み書きと削除ができます

## 7. 進め方

| 段階 | 内容 | 必要な承認 |
|---|---|---|
| 1 | `mcp/` に TDD で実装し、PR を作る。API はモックで置き換える | 承認済み |
| 2 | GitHub の OAuth App の作成、KV の作成、Secret の入力、デプロイ | 実行の前に改めて確認 |
| 3 | claude.ai に登録し、inbox のテスト用の項目で全ツールを確かめる | 登録とログインはユーザー |
| 4 | マージ | ユーザー |

テストでは、本人以外の拒否、Secret が無いときの拒否、許可していない戻り先の拒否、確認用の値の期限切れ・使い回し・対象の変更、60秒以内の再利用と同時の要求を必ず確かめます。

## 出典

1. [MCP Server（createMcpHandler）](https://developers.cloudflare.com/agents/model-context-protocol/apis/handler-api/)
2. [workers-oauth-provider](https://github.com/cloudflare/workers-oauth-provider)、[Authorization](https://developers.cloudflare.com/agents/model-context-protocol/protocol/authorization/)
3. [Signing in through another provider](https://github.com/cloudflare/workers-oauth-provider/blob/main/docs/upstream-sign-in.md)
4. [Secure MCP servers](https://developers.cloudflare.com/cloudflare-one/access-controls/ai-controls/secure-mcp-servers/)
5. [Get started with custom connectors using remote MCP](https://support.claude.com/en/articles/11175166-use-connectors-in-claude)
6. [Add a connector that isn't in the directory](https://claude.com/docs/connectors/custom/add-unlisted)
7. [Authentication for connectors](https://claude.com/docs/connectors/building/authentication)
8. [Build an MCP server for Claude](https://claude.com/docs/connectors/building/index)
9. [Get started with connectors](https://claude.com/docs/connectors/getting-started)
10. [Workers の料金](https://developers.cloudflare.com/workers/platform/pricing/)
11. [Workers の制限](https://developers.cloudflare.com/workers/platform/limits/)
12. [Durable Objects の制限](https://developers.cloudflare.com/durable-objects/platform/limits/)
