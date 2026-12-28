// node_read.go はノードを読むコマンド（list・get・export）を実装します。
package cli

import (
	"github.com/spf13/cobra"

	"github.com/mtane0412/workflowy-cli/internal/workflowy"
)

func (a *App) newNodeListCmd(flags *globalFlags) *cobra.Command {
	var parent string
	cmd := &cobra.Command{
		Use:   "list",
		Short: "直下のノードを、画面の並び順で出力します",
		Args:  noArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			if cmd.Flags().Changed("parent") && parent == "" {
				return usageErrorf("--parent が空です。最上位を対象にするには、省略するか None を指定してください")
			}
			client, err := a.newClient()
			if err != nil {
				return err
			}
			ctx, cancel := timeoutContext(cmd.Context(), flags)
			defer cancel()
			nodes, err := client.ListNodes(ctx, parent)
			if err != nil {
				return err
			}
			return writeJSON(a.Stdout, map[string]any{"nodes": nodes})
		},
	}
	cmd.Flags().StringVar(&parent, "parent", "", "親（省略時は最上位）: "+parentHelp)
	return cmd
}

func (a *App) newNodeGetCmd(flags *globalFlags) *cobra.Command {
	return &cobra.Command{
		Use:   "get <ID|URL|日付のキー>",
		Short: "ノードを1件出力します",
		Args:  usageArgs(cobra.ExactArgs(1)),
		RunE: func(cmd *cobra.Command, args []string) error {
			ref := args[0]
			if ref == "" {
				return usageErrorf("ノードの指定が空です")
			}
			// 取得の API は URL を受け付けないため、短縮 ID に直す。today などのキーはそのまま渡す
			if id, ok := workflowy.ParseNodeRef(ref); ok {
				ref = id
			}
			return a.sendRead(cmd, flags, workflowy.GetNodeRequest(ref))
		},
	}
}

func (a *App) newNodeExportCmd(flags *globalFlags) *cobra.Command {
	return &cobra.Command{
		Use:   "export",
		Short: "全ノードを平坦な一覧で出力します（API の制限で1分に1回まで）",
		Long: "全ノードを平坦な一覧で出力します。API の制限で1分に1回しか実行できません。\n" +
			"保存したファイルを node tree・node search の --file に渡すと、この制限を受けずに何度でも表示・検索できます。",
		Args: noArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			return a.sendRead(cmd, flags, workflowy.ExportNodesRequest())
		},
	}
}
