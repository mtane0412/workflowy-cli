---
name: workflowy
description: WorkFlowy の公式 API を workflowy CLI から操作する。アウトラインの一覧・検索・ツリー表示、項目（ノード・バレット）の追加・編集・完了／未完了・削除、受信箱（inbox）や今日の日付のノードへの追加など、WorkFlowy に関する依頼や workflowy.com の URL を渡されたときに使用する。
---

# workflowy CLI

WorkFlowy の公式 API を操作する非公式の CLI です。出力は既定で JSON なので、必要な部分は `jq` で絞り込んでください。エラーは標準エラー出力に `エラー: ...` の形で出ます。

## 前提: 認証確認

```bash
workflowy auth status
```

- 終了コード3で「API キーがありません」と出た場合は、1Password の参照を付けて実行し直す（`dev/workflowy-cli/credential` は例。ユーザーの環境に合わせる）

  ```bash
  WORKFLOWY_API_KEY='op://dev/workflowy-cli/credential' op run -- workflowy auth status
  ```

  これで成功したら、以降のコマンドもすべて同じ形で実行する。`op` が Touch ID の確認を求めた場合は、ユーザーに頼んで待つ
- それでも終了コード3の場合は、キーが無効か、1Password に項目が無い。ユーザーに <https://workflowy.com/api-key> での発行と 1Password への登録を依頼する
- **API キーをチャットで受け取ったり、コマンドに直接書いたり、表示したりしない**

## 終了コード

| コード | 意味 |
|---|---|
| 0 | 成功 |
| 1 | 一般的な失敗（ネットワーク・対象が見つからないなど） |
| 2 | 使い方の誤り（削除を確認できない場合を含む） |
| 3 | 未認証 |
| 4 | API がエラーを返した（429 は回数制限） |

## ノードの指定

- 変更・削除の対象: 完全な ID、短縮 ID（12文字）、WorkFlowy の URL
- 親（`--parent`）と `node tree` の起点: 上に加えて `inbox`、`today`・`tomorrow`・`next_week`・`calendar`・`2026-01-15` などの日付のキー、`target list` に出るショートカット、`None`（最上位）
- `node get`: ID・短縮 ID・URL と日付のキー（`inbox` とショートカットは不可）
- 日付のノードは、まだ無ければ一覧で 404 になる（終了コード4）。追加では自動で作られる

## 読む

```bash
# 直下の一覧（何度でも使える。まずこれを使う）
workflowy node list --parent inbox | jq '.nodes[] | {id, name, completed}'

# 未完了だけ
workflowy node list --parent today | jq '.nodes[] | select(.completed | not) | {id, name}'

# 1件
workflowy node get https://workflowy.com/#/d8754237b505
```

検索・ツリー・エクスポートは、合わせて**1分に1回**しか実行できない（API の制限）。2回以上使いそうなら、最初に保存して `--file` で渡す。

```bash
export_file=$(mktemp) && workflowy node export > "$export_file" && echo "$export_file"

# 空白で区切った語をすべて含むノード。path は祖先の名前
workflowy node search "企画 予算" --file "$export_file" | jq '.matches[] | {path, id: .node.id, name: .node.name}'

# ツリー（text は件数が多いときに読みやすい。括弧内は短縮 ID）
workflowy node tree d8754237b505 --depth 2 --format text --file "$export_file"
```

- シェルの変数は次の Bash 呼び出しに引き継がれないため、`echo` で出したパスを使う
- 保存したファイルは、変更を加えると古くなる。書き込んだあとに確かめるときは `node list` か `node get` を使う
- 保存したファイルには WorkFlowy の全内容が入る。リポジトリの中には置かず、使い終わったら消す
- 429 の場合は、エラーに出た解除時刻まで待つ。すぐに繰り返さない
- 全体が大きいことがあるため、`node export` や深さを指定しない `node tree` の出力を、そのまま会話に出さない
- ミラーは展開されない。`mirror_origin_id` の ID を起点にして読む

## 追加・編集・完了

```bash
workflowy node create --parent inbox --name "牛乳を買う"
workflowy node create --parent today --name "見積もりを送る" --note "金額は税抜き" --layout todo --position bottom
workflowy node update d8754237b505 --name "新しい内容" --note "新しいメモ"
workflowy node complete d8754237b505
workflowy node uncomplete d8754237b505
```

- `--parent` は必須。ユーザーが追加先を言っていなければ `inbox` にし、そうしたことを伝える
- 位置の既定は先頭。複数を順に追加するときは `--position bottom` を付ける
- 追加の `--name` は Markdown を解釈する（`**太字**`・`[リンク](URL)`・`- [ ] ` ToDo・`# ` 見出し・`[2026-01-15]` 日付）
- 親と子を一度に追加するには、`--name` を空行（改行2つ）で区切る。1行目が親、以降が子になる（改行1つは空白になる）

  ```bash
  workflowy node create --parent inbox --name $'買い物\n\n牛乳\n\n卵'
  ```

- 編集の `--name` は Markdown ではなく HTML タグ（`<b>` `<i>` `<s>` `<code>` `<a href="">`）を使う
- 編集は上書きで、元の内容は API から戻せない。先に `node get` で今の内容を確かめ、既存のメモに書き足すときは今の内容を含めて `--note` に渡す
- ミラーを編集・完了にすると、元のノードとほかのミラーも変わる
- 内容や対象に迷うときは、`--dry-run` で送る内容をユーザーに見せて確かめる
- 失敗しても、すぐに同じ追加を繰り返さない。タイムアウトなどでは追加済みのことがあるため、`node list` で確かめてから再実行する

## 削除（必ず守ること）

削除は子孫も含む完全な削除で、**取り消せない**。

1. ユーザーが削除を頼んだときだけ使う。片付けや重複の整理のために自分の判断で消さない。「終わった」「済んだ」は `node complete` を使う
2. `workflowy node delete <ID> --dry-run` を実行し、`target`（消えるノード）、`children_count` と `children_preview`（直下の子）、`mirror_only`（ミラーだけが消えるか）をユーザーに見せる。子があれば、その下もすべて消えることを伝える
3. ユーザーが**その対象を消してよいと明示的に答えた場合だけ**、`--dry-run` を外し `--yes` を付けて実行する
4. 複数を消すときも、1件ずつ dry-run の結果を示す

`--yes` が無い場合は、標準入力が無いため削除されず、終了コード2で終わる。対象か子孫がミラー元だと API がエラーを返すことがある。その場合は内容を伝えて判断を仰ぐ。

## できないこと

ノードの移動・ミラーの作成はこの CLI では未対応、削除の取り消し・変更履歴・共有の設定は公式 API に無い。WorkFlowy の画面での操作を案内する。移動の代わりに、追加と削除を組み合わせない（子・作成日時・ミラーが失われる）。
