// node_outline.go は、アウトライン全体を使うコマンド（tree・search）を実装します。
//
// どちらも全ノードの取得（1分に1回まで）を使います。続けて調べる場合は、`node export` の出力を
// 保存して --file で渡します。古い内容を黙って使わないよう、CLI が自動でキャッシュすることはしません。
package cli

import (
	"context"
	"fmt"
	"io"
	"os"
	"slices"
	"strings"

	"github.com/spf13/cobra"

	"github.com/mtane0412/workflowy-cli/internal/workflowy"
)

const (
	formatJSON = "json"
	formatText = "text"
	// shortIDLength は、WorkFlowy の URL に使われる短縮 ID（完全な ID の末尾）の長さです。
	shortIDLength = 12
	fileHelp      = "全ノードを API から取得せず、保存した node export の出力を使う（- で標準入力）。inbox などの起点を調べるときだけ API を使う"
)

// treeNode は node tree の JSON 出力の1ノードです。全体を見渡せるよう、日時などは省きます。
type treeNode struct {
	ID         string  `json:"id"`
	Name       string  `json:"name"`
	Note       *string `json:"note,omitempty"`
	LayoutMode string  `json:"layout_mode,omitempty"`
	Completed  bool    `json:"completed"`
	// MirrorOriginID はミラーの元のノードの ID です。ミラーの子は元のノードの下にだけ表示します。
	MirrorOriginID *string `json:"mirror_origin_id,omitempty"`
	// ChildrenCount は直下の子の件数です。深さの上限で children を省いた場合も、子があることが分かります。
	ChildrenCount int        `json:"children_count"`
	Children      []treeNode `json:"children,omitempty"`
}

// searchMatch は node search の JSON 出力の1件です。
type searchMatch struct {
	// Path は祖先の名前（最上位から順）です。
	Path []string       `json:"path"`
	Node workflowy.Node `json:"node"`
}

func (a *App) newNodeTreeCmd(flags *globalFlags) *cobra.Command {
	var file, format string
	var depth int
	cmd := &cobra.Command{
		Use:   "tree [起点]",
		Short: "ノードを木の形で出力します（省略時は全体）",
		Long: "ノードを木の形で出力します。起点: " + parentHelp + "\n" +
			"全ノードの取得を使うため、--file を使わない場合は1分に1回しか実行できません。",
		Args: usageArgs(cobra.MaximumNArgs(1)),
		RunE: func(cmd *cobra.Command, args []string) error {
			if cmd.Flags().Changed("depth") && depth <= 0 {
				return usageErrorf("--depth には1以上の数を指定してください: %d", depth)
			}
			if format != formatJSON && format != formatText {
				return usageErrorf("--format には json か text を指定してください: %q", format)
			}
			var ref string
			if len(args) == 1 {
				if ref = args[0]; ref == "" {
					return usageErrorf("起点の指定が空です")
				}
			}
			ctx, cancel := timeoutContext(cmd.Context(), flags)
			defer cancel()
			outline, rootID, err := a.loadOutline(ctx, file, ref)
			if err != nil {
				return err
			}
			roots := outline.Roots()
			if rootID != "" {
				root, err := outline.Find(rootID)
				if err != nil {
					return err
				}
				roots = []workflowy.Node{root}
			}
			tree := buildTree(outline, roots, depth)
			if format == formatText {
				return writeTreeText(a.Stdout, tree, "")
			}
			return writeJSON(a.Stdout, map[string]any{"nodes": tree})
		},
	}
	cmd.Flags().StringVar(&file, "file", "", fileHelp)
	cmd.Flags().StringVar(&format, "format", formatJSON, "出力形式（json / text）")
	cmd.Flags().IntVar(&depth, "depth", 0, "表示する深さ（1なら起点だけ。省略時はすべて）")
	return cmd
}

func (a *App) newNodeSearchCmd(flags *globalFlags) *cobra.Command {
	var file, parent string
	cmd := &cobra.Command{
		Use:   "search <検索語>",
		Short: "名前とメモからノードを探します",
		Long: "空白で区切った語をすべて名前・メモ・リンク先のURLに含むノードを探します（大文字と小文字は区別しません）。\n" +
			"公式 API に検索は無いため、全ノードを取得して手元で探します。--file を使わない場合は1分に1回しか実行できません。",
		Args: usageArgs(cobra.ExactArgs(1)),
		RunE: func(cmd *cobra.Command, args []string) error {
			if strings.TrimSpace(args[0]) == "" {
				return usageErrorf("検索語が空です")
			}
			if cmd.Flags().Changed("parent") && parent == "" {
				return usageErrorf("--parent が空です。全体を対象にするには省略してください")
			}
			ctx, cancel := timeoutContext(cmd.Context(), flags)
			defer cancel()
			outline, rootID, err := a.loadOutline(ctx, file, parent)
			if err != nil {
				return err
			}
			matches := []searchMatch{}
			for _, m := range outline.Search(args[0], rootID) {
				path := m.Path
				if path == nil {
					path = []string{} // 最上位のノードでも null にせず、jq で扱いやすくする
				}
				matches = append(matches, searchMatch{Path: path, Node: m.Node})
			}
			return writeJSON(a.Stdout, map[string]any{"count": len(matches), "matches": matches})
		},
	}
	cmd.Flags().StringVar(&file, "file", "", fileHelp)
	cmd.Flags().StringVar(&parent, "parent", "", "このノードと子孫だけを探す: "+parentHelp)
	return cmd
}

// loadOutline はアウトライン全体と、ref が指す起点の完全な ID（全体なら空文字列）を返します。
func (a *App) loadOutline(ctx context.Context, file, ref string) (*workflowy.Outline, string, error) {
	// ターゲットの解決に失敗したときに1分に1回の取得を無駄にしないよう、先に起点を調べる
	rootID, isNodeRef := workflowy.ParseNodeRef(ref)
	if ref != "" && ref != workflowy.RootTarget && !isNodeRef {
		var err error
		if rootID, err = a.resolveTarget(ctx, ref); err != nil {
			return nil, "", err
		}
	}

	raw, err := a.readExport(ctx, file)
	if err != nil {
		return nil, "", err
	}
	nodes, err := workflowy.ParseNodes(raw)
	if err != nil {
		return nil, "", err
	}
	outline, err := workflowy.NewOutline(nodes)
	if err != nil {
		return nil, "", fmt.Errorf("アウトラインを組み立てられません: %w", err)
	}
	if rootID == "" {
		return outline, "", nil
	}
	root, err := outline.Find(rootID)
	if err != nil {
		return nil, "", fmt.Errorf("起点を特定できません: %w", err)
	}
	return outline, root.ID, nil
}

// readExport は全ノードの一覧を、file（指定が無ければ API）から読みます。
func (a *App) readExport(ctx context.Context, file string) ([]byte, error) {
	switch file {
	case "":
		client, err := a.newClient()
		if err != nil {
			return nil, err
		}
		return client.Send(ctx, workflowy.ExportNodesRequest())
	case "-":
		raw, err := io.ReadAll(a.Stdin)
		if err != nil {
			return nil, fmt.Errorf("標準入力の読み込みに失敗しました: %w", err)
		}
		return raw, nil
	default:
		raw, err := os.ReadFile(file)
		if err != nil {
			return nil, fmt.Errorf("エクスポートのファイルの読み込みに失敗しました: %w", err)
		}
		return raw, nil
	}
}

// resolveTarget は inbox・today・ショートカットなどが指すノードの完全な ID を返します。
//
// 日付のキーは取得の API で調べます。
// inbox とショートカットは取得の API の対象外で、公式ドキュメントで受け付けるとされるのは一覧の parent_id です。
// そのため、直下のノードの parent_id から起点の ID を得ます。子が無い場合は ID が分からないため、エラーにします。
func (a *App) resolveTarget(ctx context.Context, target string) (string, error) {
	client, err := a.newClient()
	if err != nil {
		return "", err
	}
	if workflowy.IsCalendarKey(target) {
		node, err := client.GetNode(ctx, target)
		if err != nil {
			return "", err
		}
		return node.ID, nil
	}
	children, err := client.ListNodes(ctx, target)
	if err != nil {
		return "", err
	}
	if len(children) == 0 {
		return "", fmt.Errorf("%q の下にノードがありません", target)
	}
	if children[0].ParentID == nil {
		return "", fmt.Errorf("%q が指すノードの ID を特定できません", target)
	}
	return *children[0].ParentID, nil
}

// buildTree は nodes とその子孫を出力用の木に変換します。depth が 0 なら深さを制限しません。
func buildTree(outline *workflowy.Outline, nodes []workflowy.Node, depth int) []treeNode {
	tree := make([]treeNode, 0, len(nodes))
	for _, n := range nodes {
		children := outline.Children(n.ID)
		t := treeNode{
			ID: n.ID, Name: n.Name, Note: n.Note, LayoutMode: n.Data.LayoutMode,
			Completed: n.Completed, ChildrenCount: len(children),
		}
		if n.Data.Mirror != nil {
			t.MirrorOriginID = n.Data.Mirror.OriginID
		}
		if depth != 1 {
			t.Children = buildTree(outline, children, max(depth-1, 0))
		}
		tree = append(tree, t)
	}
	return tree
}

// writeTreeText は木を、字下げした箇条書きで書き込みます。各行の括弧内は短縮 ID です。
func writeTreeText(w io.Writer, nodes []treeNode, indent string) error {
	for _, n := range nodes {
		marker := "- "
		if n.Completed {
			marker = "- [x] "
		} else if n.LayoutMode == "todo" {
			marker = "- [ ] "
		}
		name := strings.ReplaceAll(workflowy.PlainText(n.Name), "\n", "\n"+indent+"  ")
		line := fmt.Sprintf("%s%s%s (%s)", indent, marker, name, n.ID[max(len(n.ID)-shortIDLength, 0):])
		if n.MirrorOriginID != nil {
			line += fmt.Sprintf(" [ミラー元: %s]", *n.MirrorOriginID)
		}
		if n.ChildrenCount > len(n.Children) {
			line += fmt.Sprintf(" [子 %d 件を省略]", n.ChildrenCount)
		}
		lines := []string{line}
		if n.Note != nil && *n.Note != "" {
			for noteLine := range strings.SplitSeq(workflowy.PlainText(*n.Note), "\n") {
				lines = append(lines, indent+"  > "+noteLine)
			}
		}
		if _, err := io.WriteString(w, strings.Join(slices.Concat(lines, []string{""}), "\n")); err != nil {
			return err
		}
		if err := writeTreeText(w, n.Children, indent+"  "); err != nil {
			return err
		}
	}
	return nil
}
