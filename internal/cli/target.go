// target.go は `workflowy target` コマンド（追加先に使えるターゲットの一覧）を実装します。
package cli

import (
	"github.com/spf13/cobra"

	"github.com/mtane0412/workflowy-cli/internal/workflowy"
)

func (a *App) newTargetCmd(flags *globalFlags) *cobra.Command {
	cmd := newGroupCmd("target", "ターゲット（inbox・自分で定義したショートカット）の確認")
	cmd.AddCommand(&cobra.Command{
		Use:   "list",
		Short: "ターゲットの一覧を出力します",
		Args:  noArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			return a.sendRead(cmd, flags, workflowy.ListTargetsRequest())
		},
	})
	return cmd
}
