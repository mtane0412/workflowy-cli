# WorkFlowy 公式 API の仕様メモ

`workflowy` CLI が使う WorkFlowy 公式 API の要点です。2026-12-28 に公式ドキュメントを読んで確認しました。非公式の内部 API は使っていません。

- 出典: [WorkFlowy API reference](https://workflowy.com/api-reference/)（[Markdown 版](https://workflowy.com/api-reference.md)）
- 以下、特に断りの無い記述はすべてこの出典によります。「未記載」は、出典に書かれていないことを示します。

## 基本

| 項目 | 内容 |
|---|---|
| ベース URL | `https://workflowy.com/api/v1` |
| 形式 | リクエスト・レスポンスとも JSON |
| 認証 | `Authorization: Bearer <API キー>`（[Authentication](https://workflowy.com/api-reference/#authentication)） |
| API キー | [API key page](https://workflowy.com/api-key) で発行する。全体が表示されるのは発行時の1回だけ。複数発行でき、どのキーも自分のアカウントとして動く |
| 認証エラー | 401 と `{"code": "invalid_credentials", "message": "..."}`。ただし 2026-12-28 に無効なキーで試すと、本文は `{"errors": "Invalid Credentials, try again."}` だった |

キーごとの権限（読み取り専用など）は未記載です。どのキーでも、読み書きと削除ができる前提で扱ってください。

## エンドポイントと CLI の対応

| 操作 | エンドポイント | CLI |
|---|---|---|
| 直下の一覧 | `GET /nodes?parent_id=` | `node list` |
| 1件取得 | `GET /nodes/:id` | `node get` |
| 全件取得 | `GET /nodes-export` | `node export`・`node tree`・`node search` |
| 追加 | `POST /nodes` | `node create` |
| 編集 | `POST /nodes/:id` | `node update` |
| 完了 / 取り消し | `POST /nodes/:id/complete`・`/uncomplete` | `node complete`・`node uncomplete` |
| 削除 | `DELETE /nodes/:id` | `node delete` |
| ターゲットの一覧 | `GET /targets` | `target list`・`auth status` |
| 移動 | `POST /nodes/:id/move` | 未対応 |
| ミラーの作成 / 削除 | `POST`・`DELETE /nodes/:id/mirror` | 未対応（`node delete` でもミラーを消せる） |

## 回数制限

出典: [Rate limits](https://workflowy.com/api-reference/#rate-limits)

- エンドポイントごと・アカウントごとに、60秒間の回数で制限される
- `GET /nodes-export` は**1分に1回**
- ほかの上限の一覧は未記載。例として `GET /nodes` のレスポンスに `X-RateLimit-Limit: 300` が示されている
- 状況は `X-RateLimit-Limit`・`-Remaining`・`-Used`・`-Reset`（Unix 秒）・`-Resource` ヘッダーで分かる
- 上限を超えたときのステータスコードと本文は未記載。CLI は、429 なら `X-RateLimit-Reset` の時刻をエラーに含める

## 仕様上の注意

- **一覧と全件取得は順不同**で返る。`priority` の昇順に並べ替える必要がある。CLI では `node list`・`node tree`・`node search` が並べ替え、`node export` は API の応答のまま（順不同）出力する
- **追加の `name` は Markdown** を解釈する（太字・リンク・`# ` 見出し・`- [ ] ` ToDo・`[YYYY-MM-DD]` 日付など）。改行1つは空白になり、空行（改行2つ）で区切ると2行目以降が子ノードになる
- **編集の `name` は HTML タグ**（`<b>` `<i>` `<s>` `<code>` `<a href>`）だけが記載されている。Markdown や改行を入れたときの動きは未記載
- **削除は完全な削除**で、取り消せない（"Permanently deletes a node. This cannot be undone."）
  - ミラーを指定すると、ミラーだけが消えて元のノードは残る
  - 対象か子孫に、ミラーが残っているミラー元があると、エラーになる
- ミラーを指定した編集・完了は、元のノードの内容を変える
- 日付のノード（`today`・`2026-01-15` など）は、追加では無ければ作られ、一覧では無ければ 404 になる
- 短縮 ID（URL の末尾12文字）を受け付けると書かれているのは、取得と親の指定だけ。CLI は編集・完了・削除の前に完全な ID へ直す

- レスポンスの日本語は `\uXXXX` にエスケープされて返る（文書には未記載。2026-12-28 に実機で確認）。CLI は読める文字に戻して出力する

## 親・追加先に指定できる値

完全な ID、短縮 ID、WorkFlowy の URL、自分で定義したショートカット、`None`（最上位）、`inbox`、`calendar`、`today`、`tomorrow`、`next_week`、`YYYY`、`YYYY-MM`、`YYYY-MM-DD`。

`GET /nodes/:id`（`node get`）で使えると書かれているのは、このうち ID・短縮 ID・`calendar` 以降の日付のキーだけです。

## 公式 API でできないこと

次の操作は出典に記載がありません。

- **検索**: CLI は全件を取得して手元で検索する（そのため1分に1回の制限を受ける）
- **差分の取得・変更の通知（Webhook）**
- **削除の取り消し・変更履歴の参照**
- **共有の設定・ファイルの添付**
- **複数のノードの一括編集・一括削除**

## 参考: 公式のデスクトップアプリの MCP サーバー

デスクトップアプリには、API キー無しで検索・更新ができるローカルの MCP サーバーが組み込まれています（[MCP](https://workflowy.com/api-reference/#mcp)・[案内](https://community.workflowy.com/t/workflowy-desktop-mcp/1695)）。デスクトップアプリの起動が必要なため、この CLI では使っていません。
