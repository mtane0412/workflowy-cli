// helpers.go は各コマンドで共通して使う小さなユーティリティです。
package cli

import (
	"context"
	"encoding/json"
	"io"
	"time"

	"github.com/spf13/cobra"

	"github.com/mtane0412/workflowy-cli/internal/workflowy"
)

// defaultTimeoutSeconds は --timeout の既定値（秒）です。
const defaultTimeoutSeconds = 30

// maxTimeoutSeconds は --timeout の上限（1時間）です。大きすぎる値が time.Duration であふれるのも防ぎます。
const maxTimeoutSeconds = 3600

// timeoutContext は --timeout の値でタイムアウト付きのコンテキストを生成します。
func timeoutContext(parent context.Context, flags *globalFlags) (context.Context, context.CancelFunc) {
	return context.WithTimeout(parent, time.Duration(flags.timeout)*time.Second)
}

// writeJSON は v をインデント付きのJSONで書き込みます。
// 名前に含まれる HTML タグや日本語をそのまま読めるよう、HTMLエスケープはしません。
func writeJSON(w io.Writer, v any) error {
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	enc.SetEscapeHTML(false)
	return enc.Encode(v)
}

// usageArgs は cobra の引数検証を包み、検証の失敗を使い方の誤り（終了コード2）にします。
func usageArgs(validate cobra.PositionalArgs) cobra.PositionalArgs {
	return func(cmd *cobra.Command, args []string) error {
		if err := validate(cmd, args); err != nil {
			return &exitError{code: exitCodeUsageError, err: err}
		}
		return nil
	}
}

// noArgs は引数を受け付けないコマンドの引数検証です。
var noArgs = usageArgs(cobra.NoArgs)

// newGroupCmd はサブコマンドをまとめるだけのコマンド（auth・node など）を生成します。
// サブコマンドを省略した場合はヘルプを表示し、存在しないサブコマンドは使い方の誤り（終了コード2）にします。
func newGroupCmd(use, short string) *cobra.Command {
	return &cobra.Command{
		Use:   use,
		Short: short,
		Args:  noArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			return cmd.Help()
		},
	}
}

// sendRead は読み取りのリクエストを送り、API のレスポンスをそのまま JSON で出力します。
func (a *App) sendRead(cmd *cobra.Command, flags *globalFlags, req workflowy.Request) error {
	client, err := a.newClient()
	if err != nil {
		return err
	}
	ctx, cancel := timeoutContext(cmd.Context(), flags)
	defer cancel()
	raw, err := client.Send(ctx, req)
	if err != nil {
		return err
	}
	return writeJSON(a.Stdout, raw)
}
