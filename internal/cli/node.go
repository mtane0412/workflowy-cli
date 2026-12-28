// node.go は `workflowy node` コマンド群の登録と、ノードの指定の解釈を実装します。
package cli

import (
	"context"

	"github.com/spf13/cobra"

	"github.com/mtane0412/workflowy-cli/internal/workflowy"
)

// parentHelp は、親や起点に指定できる値の説明です。
const parentHelp = "ノードのID・短縮ID・URL、inbox、today などの日付のキー、ショートカット、None（最上位）"

func (a *App) newNodeCmd(flags *globalFlags) *cobra.Command {
	cmd := newGroupCmd("node", "ノード（項目）の操作")
	cmd.AddCommand(
		a.newNodeListCmd(flags),
		a.newNodeGetCmd(flags),
		a.newNodeTreeCmd(flags),
		a.newNodeSearchCmd(flags),
		a.newNodeExportCmd(flags),
		a.newNodeCreateCmd(flags),
		a.newNodeUpdateCmd(flags),
		a.newNodeCompletionCmd(flags, "complete", "ノードを完了にします", workflowy.CompleteNodeRequest),
		a.newNodeCompletionCmd(flags, "uncomplete", "ノードの完了を取り消します", workflowy.UncompleteNodeRequest),
		a.newNodeDeleteCmd(flags),
	)
	return cmd
}

// parseNodeRef は、変更・削除の対象を ID・短縮 ID・URL に限定して解釈します。
// today のように日によって指すノードが変わる指定で、意図しないノードを変更しないためです。
func parseNodeRef(ref string) (string, error) {
	id, ok := workflowy.ParseNodeRef(ref)
	if !ok {
		return "", usageErrorf("対象はノードの ID・12文字の短縮 ID・WorkFlowy の URL で指定してください: %q", ref)
	}
	return id, nil
}

// resolveFullID は短縮 ID を完全な ID に直します。
// 公式ドキュメントで短縮 ID を受け付けるとされているのは取得と親の指定だけで、編集・完了・削除には書かれていないためです。
func resolveFullID(ctx context.Context, client *workflowy.Client, id string) (string, error) {
	if workflowy.IsFullID(id) {
		return id, nil
	}
	node, err := client.GetNode(ctx, id)
	if err != nil {
		return "", err
	}
	return node.ID, nil
}
