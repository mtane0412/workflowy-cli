# workflowy-cli

[WorkFlowy の公式 API](https://workflowy.com/api-reference/) を操作する非公式の CLI `workflowy` と、Claude Code 用の Agent Skill を同梱するリポジトリです。

Claude Code などのエージェントが、必要なときだけ Skill を読み込み、JSON の出力を `jq` で絞り込みながら WorkFlowy を扱えるようにすることを目的としています。

API の仕様・制限・できないことは [docs/workflowy-api.md](docs/workflowy-api.md) にまとめています。

## インストール

Go 1.26 以上が必要です。

```bash
go install github.com/mtane0412/workflowy-cli/cmd/workflowy@latest
```

ソースからビルドする場合:

```bash
git clone https://github.com/mtane0412/workflowy-cli.git
cd workflowy-cli
go build -o workflowy ./cmd/workflowy
./workflowy --version
```

## API キーの設定

CLI は環境変数 `WORKFLOWY_API_KEY` からだけ API キーを読みます。ファイルには保存せず、キーを受け取るフラグもありません（シェルの履歴やプロセスの一覧に残るため）。1Password CLI（`op`）で、コマンドの実行中だけ渡す使い方を想定しています。

1. WorkFlowy にサインインした状態で <https://workflowy.com/api-key> を開き、API キーを発行します。キーの全体が表示されるのは、このときだけです。
2. 1Password に項目を作り、キーを保存します。以下の例では、保管庫 `dev`・項目 `workflowy-cli`・フィールド `credential` とします。
3. `op run` を通して実行します。環境変数に書くのは 1Password の参照だけで、キーそのものではありません。

   ```bash
   WORKFLOWY_API_KEY='op://dev/workflowy-cli/credential' op run -- workflowy auth status
   ```

   `{"authenticated": true}` と表示されれば使えます。

毎回入力しなくて済むよう、`~/.zshrc` などに関数を定義しておくと便利です。以降の例は、この関数を定義した前提で書いています。

```bash
workflowy() {
  WORKFLOWY_API_KEY='op://dev/workflowy-cli/credential' op run -- workflowy "$@"
}
```

## 使い方

ノードは、ID・12文字の短縮 ID・WorkFlowy の URL（`https://workflowy.com/#/d8754237b505`）のどれでも指定できます。

### 読む

```bash
# 最上位・受信箱・今日のノードの直下を一覧する
workflowy node list
workflowy node list --parent inbox
workflowy node list --parent today

# 1件取得する
workflowy node get d8754237b505

# 木の形で表示する（起点と深さは省略可）
workflowy node tree d8754237b505 --depth 3 --format text

# 名前とメモから探す（空白で区切った語をすべて含むもの）
workflowy node search "企画 予算"

# 追加先に使えるターゲット（inbox・自分で定義したショートカット）
workflowy target list
```

`node tree`・`node search`・`node export` は全ノードを取得する API を使うため、合わせて**1分に1回**しか実行できません。続けて調べる場合は、一度保存して `--file` で渡します（`inbox` などの起点の ID を調べるときだけ、制限の緩い別の API を呼びます）。

```bash
export_file=$(mktemp)   # 本人だけが読める一時ファイル
workflowy node export > "$export_file"
workflowy node search "予算" --file "$export_file"
workflowy node tree inbox --file "$export_file" --format text
rm "$export_file"
```

`node tree` はミラーの中身を展開しません。`mirror_origin_id`（テキストでは「ミラー元」）の ID を起点にして表示してください。

### 追加・編集・完了

```bash
# 受信箱に追加する（--parent は必須。最上位は None）
workflowy node create --parent inbox --name "牛乳を買う"

# ToDo として、メモつきで末尾に追加する
workflowy node create --parent today --name "見積もりを送る" --note "金額は税抜き" --layout todo --position bottom

# 指定した項目だけを書き換える（--note "" でメモを空にする）
workflowy node update d8754237b505 --name "見積もりを<b>再送</b>する"

# 完了にする・取り消す
workflowy node complete d8754237b505
workflowy node uncomplete d8754237b505
```

どのコマンドも `--dry-run` を付けると、書き込まずに送る内容を JSON で表示します。失敗しても自動で再試行しません（二重の追加を防ぐため）。

追加の `--name` では Markdown が使えます。編集の `--name` に使えるのは HTML タグです（API の仕様。[詳細](docs/workflowy-api.md#仕様上の注意)）。

### 削除

削除は子孫も含む完全な削除で、**取り消せません**。

```bash
# 対象と、一緒に消える直下の子を確かめる（削除しない）
workflowy node delete d8754237b505 --dry-run

# 削除する（[y/N] で確認する）
workflowy node delete d8754237b505

# 確認なしで削除する
workflowy node delete d8754237b505 --yes
```

`--yes` が無く、`y` 以外の答えか標準入力が無い場合（Claude Code の Bash など）は、削除せずに終了コード2で終わります。

Claude Code から使う場合は、`.claude/settings.json` で削除を `ask` にしておくと、`--yes` を付けた実行にも人の確認が入ります。

```json
{
  "permissions": {
    "ask": ["Bash(workflowy node delete *)", "Bash(* workflowy node delete *)"]
  }
}
```

### 出力と終了コード

出力は既定で JSON です（`node tree --format text` だけがテキスト）。エラーは標準エラー出力に `エラー: ...` の形で書き込みます。

| コード | 意味 |
|---|---|
| 0 | 成功 |
| 1 | 一般的な失敗（ネットワーク・ファイルの入出力・対象が見つからないなど） |
| 2 | 使い方の誤り（不正なフラグの値・必須の指定が無い・削除を確認できないなど） |
| 3 | 未認証（API キーが無い・無効） |
| 4 | WorkFlowy API がエラーを返した（回数制限の 429 を含む） |

## claude.ai・Claude Desktop との連携

`mcp/` に、同じ操作を claude.ai（Web・スマホ）と Claude Desktop から使うためのリモート MCP サーバーがあります。自分の Cloudflare アカウントに立てて使います。手順は [mcp/README.md](mcp/README.md) を参照してください。

## Claude Code との連携

`skills/workflowy/SKILL.md` に、Claude Code がこの CLI を操作するためのガイドがあります。`skills/workflowy` を `~/.claude/skills/` にコピーしてください。

## 開発

```bash
go build ./...
go vet ./...
go test ./...
golangci-lint run ./...
```

テストは WorkFlowy の API をモックで置き換えるため、API キーは要りません。`mcp/` の開発の手順は [mcp/README.md](mcp/README.md#開発) にあります。

## ライセンス

[MIT](LICENSE)
