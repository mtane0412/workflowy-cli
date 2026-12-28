// auth.go は API キーの読み込みと `workflowy auth status` を実装します。
//
// API キーは環境変数だけから受け取り、ファイルには保存しません。1Password の `op run` で、
// コマンドの実行中だけ渡す使い方を想定しています。シェルの履歴やプロセスの一覧に残るため、
// キーを受け取るフラグは用意しません。
package cli

import (
	"errors"
	"strings"

	"github.com/spf13/cobra"

	"github.com/mtane0412/workflowy-cli/internal/workflowy"
)

const (
	// envAPIKey は API キーを渡す環境変数の名前です。
	envAPIKey = "WORKFLOWY_API_KEY"
	// secretReferencePrefix は 1Password の参照の接頭辞です。op run を通さないと、参照が展開されずにそのまま届きます。
	secretReferencePrefix = "op://"
)

// apiKey は環境変数から API キーを読みます。前後の空白・改行は、貼り付けで紛れ込みやすいため除きます。
func (a *App) apiKey() (string, error) {
	key := strings.TrimSpace(a.Getenv(envAPIKey))
	if key == "" {
		return "", &exitError{code: exitCodeUnauthenticated, err: errors.New(
			"環境変数 " + envAPIKey + " に API キーがありません。1Password の参照を設定し、`op run -- workflowy ...` の形で実行してください")}
	}
	if strings.HasPrefix(key, secretReferencePrefix) {
		return "", &exitError{code: exitCodeUnauthenticated, err: errors.New(
			"環境変数 " + envAPIKey + " が 1Password の参照のままです。`op run -- workflowy ...` の形で実行してください")}
	}
	return key, nil
}

func (a *App) newAuthCmd(flags *globalFlags) *cobra.Command {
	cmd := newGroupCmd("auth", "認証の確認")
	cmd.AddCommand(&cobra.Command{
		Use:   "status",
		Short: "API キーが使えるかを、WorkFlowy API を1回呼んで確かめます",
		Args:  noArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			client, err := a.newClient()
			if err != nil {
				return err
			}
			ctx, cancel := timeoutContext(cmd.Context(), flags)
			defer cancel()
			// 公式 API に認証確認専用のエンドポイントは無いため、応答の小さいターゲットの一覧を使う
			if _, err := client.Send(ctx, workflowy.ListTargetsRequest()); err != nil {
				return err
			}
			return writeJSON(a.Stdout, map[string]bool{"authenticated": true})
		},
	})
	return cmd
}
