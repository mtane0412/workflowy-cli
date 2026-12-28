// node_delete.go は `workflowy node delete` を実装します。
//
// API の削除は完全な削除で、取り消せません。誤って消さないよう、次の順に確かめます。
//
//  1. 対象は ID・短縮 ID・URL だけで受け付ける（today など、指すノードが変わる指定は使えない）
//  2. 必ず対象のノードと直下の子を取得し、何が消えるかを示す
//  3. --dry-run なら、示すだけで終わる
//  4. --yes が無ければ [y/N] で確認する。y / yes 以外の答え、または標準入力が無い場合
//     （Claude Code の Bash など）は削除せず、終了コード2で終わる
package cli

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"

	"github.com/spf13/cobra"

	"github.com/mtane0412/workflowy-cli/internal/workflowy"
)

// childrenPreviewLimit は、削除の確認で名前を示す直下の子の上限です。全件数は children_count で示します。
const childrenPreviewLimit = 20

// deletePlan は削除の対象と、一緒に消えるものです。
type deletePlan struct {
	DryRun bool `json:"dry_run"`
	workflowy.Request
	Target workflowy.Node `json:"target"`
	// MirrorOnly が true の場合、消えるのはミラーだけで、元のノードと子は残ります。
	MirrorOnly bool `json:"mirror_only"`
	// ChildrenCount は直下の子の件数です。子の下にあるノードもすべて一緒に消えます。
	ChildrenCount int `json:"children_count"`
	// ChildrenPreview は直下の子の名前です（childrenPreviewLimit 件まで）。
	ChildrenPreview []string `json:"children_preview"`
}

// deleteResult は削除したあとの出力です。取り消せないため、消したノードの内容を残します。
type deleteResult struct {
	Response json.RawMessage `json:"response"`
	Deleted  workflowy.Node  `json:"deleted"`
}

func (a *App) newNodeDeleteCmd(flags *globalFlags) *cobra.Command {
	var dryRun, yes bool
	cmd := &cobra.Command{
		Use:   "delete <ID|URL>",
		Short: "ノードを子孫ごと完全に削除します（取り消せません）",
		Long: "ノードを子孫ごと完全に削除します。取り消せません。\n" +
			"先に --dry-run で対象を確かめてください。--yes が無ければ、削除の前に確認します。",
		Args: usageArgs(cobra.ExactArgs(1)),
		RunE: func(cmd *cobra.Command, args []string) error {
			if dryRun && yes {
				return usageErrorf("--dry-run と --yes は同時に指定できません")
			}
			id, err := parseNodeRef(args[0])
			if err != nil {
				return err
			}
			client, err := a.newClient()
			if err != nil {
				return err
			}
			plan, err := planDelete(cmd.Context(), flags, client, id)
			if err != nil {
				return err
			}
			if dryRun {
				plan.DryRun = true
				return writeJSON(a.Stdout, plan)
			}
			if !yes {
				confirmed, err := a.confirmDelete(plan)
				if err != nil {
					return err
				}
				if !confirmed {
					return usageErrorf("削除を中止しました。確認なしで削除するには、--dry-run で対象を確かめてから --yes を付けてください")
				}
			}

			// 確認を待った時間を含めないよう、送信の直前にタイムアウトを設定する
			ctx, cancel := timeoutContext(cmd.Context(), flags)
			defer cancel()
			raw, err := client.Send(ctx, plan.Request)
			if err != nil {
				return err
			}
			return writeJSON(a.Stdout, deleteResult{Response: raw, Deleted: plan.Target})
		},
	}
	cmd.Flags().BoolVar(&dryRun, "dry-run", false, "削除せずに、対象と一緒に消える子を JSON で出力する")
	cmd.Flags().BoolVarP(&yes, "yes", "y", false, "確認なしで削除する（--dry-run で対象を確かめてから使うこと）")
	return cmd
}

// planDelete は対象のノードと直下の子を取得し、何が消えるかをまとめます。
func planDelete(parent context.Context, flags *globalFlags, client *workflowy.Client, id string) (*deletePlan, error) {
	ctx, cancel := timeoutContext(parent, flags)
	defer cancel()
	node, err := client.GetNode(ctx, id)
	if err != nil {
		return nil, err
	}
	plan := &deletePlan{
		Request:         workflowy.DeleteNodeRequest(node.ID),
		Target:          *node,
		MirrorOnly:      node.IsMirror(),
		ChildrenPreview: []string{},
	}
	if plan.MirrorOnly {
		return plan, nil
	}
	children, err := client.ListNodes(ctx, node.ID)
	if err != nil {
		return nil, err
	}
	plan.ChildrenCount = len(children)
	for _, child := range children[:min(len(children), childrenPreviewLimit)] {
		plan.ChildrenPreview = append(plan.ChildrenPreview, workflowy.PlainText(child.Name))
	}
	return plan, nil
}

// confirmDelete は削除の対象を標準エラー出力に示し、標準入力から [y/N] の答えを読みます。
// 改行で終わる y / yes だけを「はい」とし、入力の終わり（EOF）は途中まで入力があっても「いいえ」とします。
func (a *App) confirmDelete(plan *deletePlan) (bool, error) {
	var buf bytes.Buffer
	if err := writeJSON(&buf, plan); err != nil {
		return false, err
	}
	summary := "次のノードを子孫ごと完全に削除します（取り消せません）"
	if plan.MirrorOnly {
		summary = "次のミラーだけを削除します（取り消せません。元のノードと子は残ります）"
	}
	_, _ = fmt.Fprintf(a.Stderr, "%s:\n%s削除しますか？ [y/N]: ", summary, buf.String())

	line, err := bufio.NewReader(a.Stdin).ReadString('\n')
	if errors.Is(err, io.EOF) {
		_, _ = fmt.Fprintln(a.Stderr)
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("確認の入力の読み込みに失敗しました: %w", err)
	}
	answer := strings.ToLower(strings.TrimSpace(line))
	return answer == "y" || answer == "yes", nil
}
