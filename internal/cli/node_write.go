// node_write.go はノードの追加・編集・完了のコマンドを実装します。
//
// どれも --dry-run で、書き込まずに送る予定のリクエストを確かめられます。
// 失敗しても自動で再試行しません（同じノードを二重に追加しないため）。
package cli

import (
	"slices"
	"strconv"
	"strings"

	"github.com/spf13/cobra"

	"github.com/mtane0412/workflowy-cli/internal/workflowy"
)

const dryRunHelp = "書き込まずに、送る予定の内容を JSON で出力する"

// writePlan は --dry-run の出力です。
type writePlan struct {
	DryRun bool `json:"dry_run"`
	workflowy.Request
}

func (a *App) newNodeCreateCmd(flags *globalFlags) *cobra.Command {
	var params workflowy.CreateNodeParams
	var position string
	var dryRun bool
	cmd := &cobra.Command{
		Use:   "create",
		Short: "ノードを追加し、追加したノードのIDを出力します",
		Long: "ノードを追加します。--name では Markdown（**太字**・[リンク](URL)・「# 」見出し・「- [ ] 」ToDo など）が使えます。\n" +
			"--name に空行（改行2つ）を入れると、1行目が親、2行目以降がその子になります。改行1つは空白になります。",
		Args: noArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			// 公式ドキュメントに親を省略したときの追加先が書かれていないため、必ず指定してもらう
			if params.ParentID == "" {
				return usageErrorf("--parent で追加先を指定してください（最上位なら None、受信箱なら inbox）")
			}
			if strings.TrimSpace(params.Name) == "" {
				return usageErrorf("--name で追加する内容を指定してください")
			}
			if cmd.Flags().Changed("layout") {
				if err := validateLayout(params.LayoutMode); err != nil {
					return err
				}
			}
			if cmd.Flags().Changed("position") {
				parsed, err := parsePosition(position)
				if err != nil {
					return err
				}
				params.Position = &parsed
			}
			req := workflowy.CreateNodeRequest(params)
			if dryRun {
				return writeJSON(a.Stdout, writePlan{DryRun: true, Request: req})
			}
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
		},
	}
	cmd.Flags().StringVar(&params.ParentID, "parent", "", "追加先（必須）: "+parentHelp)
	cmd.Flags().StringVar(&params.Name, "name", "", "ノードの内容（必須）")
	cmd.Flags().StringVar(&params.Note, "note", "", "メモ")
	addLayoutFlag(cmd, &params.LayoutMode)
	cmd.Flags().StringVar(&position, "position", "", "追加する位置: top（API の既定）・bottom・0始まりの番号")
	cmd.Flags().BoolVar(&dryRun, "dry-run", false, dryRunHelp)
	return cmd
}

func (a *App) newNodeUpdateCmd(flags *globalFlags) *cobra.Command {
	var name, note, layout string
	var dryRun bool
	cmd := &cobra.Command{
		Use:   "update <ID|URL>",
		Short: "ノードの内容・メモ・表示形式を、指定した項目だけ書き換えます",
		Long: "指定した項目だけを書き換えます。--note \"\" でメモを空にします。\n" +
			"追加と違い、公式ドキュメントでは --name に使えるのは HTML タグ（<b> <i> <s> <code> <a href>）です。",
		Args: usageArgs(cobra.ExactArgs(1)),
		RunE: func(cmd *cobra.Command, args []string) error {
			var params workflowy.UpdateNodeParams
			if cmd.Flags().Changed("name") {
				// 未設定の変数を渡した場合などに、本文を誤って消さないようにする
				if strings.TrimSpace(name) == "" {
					return usageErrorf("--name を空にはできません")
				}
				params.Name = &name
			}
			if cmd.Flags().Changed("note") {
				params.Note = &note
			}
			if cmd.Flags().Changed("layout") {
				if err := validateLayout(layout); err != nil {
					return err
				}
				params.LayoutMode = &layout
			}
			if params == (workflowy.UpdateNodeParams{}) {
				return usageErrorf("--name・--note・--layout のうち、書き換える項目を指定してください")
			}
			return a.changeNode(cmd, flags, args[0], dryRun, func(id string) workflowy.Request {
				return workflowy.UpdateNodeRequest(id, params)
			})
		},
	}
	cmd.Flags().StringVar(&name, "name", "", "新しい内容")
	cmd.Flags().StringVar(&note, "note", "", "新しいメモ")
	addLayoutFlag(cmd, &layout)
	cmd.Flags().BoolVar(&dryRun, "dry-run", false, dryRunHelp)
	return cmd
}

// newNodeCompletionCmd は complete・uncomplete コマンドを生成します。
func (a *App) newNodeCompletionCmd(flags *globalFlags, action, short string, build func(id string) workflowy.Request) *cobra.Command {
	var dryRun bool
	cmd := &cobra.Command{
		Use:   action + " <ID|URL>",
		Short: short,
		Args:  usageArgs(cobra.ExactArgs(1)),
		RunE: func(cmd *cobra.Command, args []string) error {
			return a.changeNode(cmd, flags, args[0], dryRun, build)
		},
	}
	cmd.Flags().BoolVar(&dryRun, "dry-run", false, dryRunHelp)
	return cmd
}

// changeNode は既存のノードへの変更を送ります。
// --dry-run で API を呼ぶのは、短縮 ID を完全な ID に直すための取得だけです。
func (a *App) changeNode(cmd *cobra.Command, flags *globalFlags, ref string, dryRun bool, build func(id string) workflowy.Request) error {
	id, err := parseNodeRef(ref)
	if err != nil {
		return err
	}
	client, err := a.newClient()
	if err != nil {
		return err
	}
	ctx, cancel := timeoutContext(cmd.Context(), flags)
	defer cancel()
	fullID, err := resolveFullID(ctx, client, id)
	if err != nil {
		return err
	}
	req := build(fullID)
	if dryRun {
		return writeJSON(a.Stdout, writePlan{DryRun: true, Request: req})
	}
	raw, err := client.Send(ctx, req)
	if err != nil {
		return err
	}
	return writeJSON(a.Stdout, raw)
}

func addLayoutFlag(cmd *cobra.Command, layout *string) {
	cmd.Flags().StringVar(layout, "layout", "", "表示形式: "+strings.Join(workflowy.LayoutModes, " / "))
}

func validateLayout(layout string) error {
	if !slices.Contains(workflowy.LayoutModes, layout) {
		return usageErrorf("--layout には %s のいずれかを指定してください: %q", strings.Join(workflowy.LayoutModes, " / "), layout)
	}
	return nil
}

func parsePosition(value string) (workflowy.Position, error) {
	switch value {
	case "top":
		return workflowy.PositionTop, nil
	case "bottom":
		return workflowy.PositionBottom, nil
	}
	index, err := strconv.Atoi(value)
	if err != nil || index < 0 {
		return workflowy.Position{}, usageErrorf("--position には top・bottom・0以上の番号を指定してください: %q", value)
	}
	return workflowy.IndexPosition(index), nil
}
