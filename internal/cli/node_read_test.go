// node_read_test.go は読み取りのコマンド（list・get・tree・search・export・target list）を検証します。
package cli

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// 仕事 > 企画書（メモつき）> 予算 と、完了済みの買い物からなるエクスポート
const exportJSON = `{"nodes":[
 {"id":"6ed4b9ca-256c-bf2e-bd70-d8754237b505","parent_id":null,"name":"<b>仕事</b>","note":null,"priority":100,"completed":false,"data":{"layoutMode":"h1"}},
 {"id":"00000000-0000-0000-0000-000000000003","parent_id":"ee1ac4c4-775e-1983-ae98-a8eeb92b1aca","name":"予算","note":null,"priority":100,"completed":false,"data":{"layoutMode":"todo"}},
 {"id":"ee1ac4c4-775e-1983-ae98-a8eeb92b1aca","parent_id":"6ed4b9ca-256c-bf2e-bd70-d8754237b505","name":"企画書","note":"1行目\n2行目","priority":100,"completed":false,"data":{"layoutMode":"bullets"}},
 {"id":"00000000-0000-0000-0000-000000000004","parent_id":null,"name":"買い物","note":null,"priority":200,"completed":true,"data":{"layoutMode":"bullets","mirror":{"origin_id":"6ed4b9ca-256c-bf2e-bd70-d8754237b505"}}}
]}`

const exportRequest = "GET /api/v1/nodes-export"

func TestNodeList_並び順に出力する(t *testing.T) {
	e := newTestEnv(t, map[string]string{
		"GET /api/v1/nodes?parent_id=inbox": `{"nodes":[{"id":"b","name":"後","priority":2},{"id":"a","name":"先 <b>太字</b>","priority":1}]}`,
	})
	e.run(t, 0, "node", "list", "--parent", "inbox")
	out := e.stdout.String()
	if strings.Index(out, "先") > strings.Index(out, "後") {
		t.Errorf("priority 順ではありません: %s", out)
	}
	if !strings.Contains(out, "<b>太字</b>") {
		t.Errorf("HTML タグがエスケープされています: %s", out)
	}
}

func TestNodeList_0件なら空の配列を出力する(t *testing.T) {
	e := newTestEnv(t, map[string]string{"GET /api/v1/nodes": `{"nodes":[]}`})
	e.run(t, 0, "node", "list")
	if nodes, ok := e.decode(t)["nodes"].([]any); !ok || len(nodes) != 0 {
		t.Errorf("出力 = %s", e.stdout)
	}
}

func TestNodeGet_URLとカレンダーのキーを受け付ける(t *testing.T) {
	for arg, path := range map[string]string{
		"https://workflowy.com/#/" + shortID: "GET /api/v1/nodes/" + shortID,
		"today":                              "GET /api/v1/nodes/today",
	} {
		e := newTestEnv(t, map[string]string{path: `{"node":{"id":"` + fullID + `","name":"会議"}}`})
		e.run(t, 0, "node", "get", arg)
		if node, _ := e.decode(t)["node"].(map[string]any); node["name"] != "会議" {
			t.Errorf("出力 = %s", e.stdout)
		}
	}
}

func TestNodeTree_JSON(t *testing.T) {
	e := newTestEnv(t, map[string]string{exportRequest: exportJSON})
	e.run(t, 0, "node", "tree", "--depth", "2")
	nodes, _ := e.decode(t)["nodes"].([]any)
	if len(nodes) != 2 {
		t.Fatalf("最上位 = %d 件: %s", len(nodes), e.stdout)
	}
	work, _ := nodes[0].(map[string]any)
	children, _ := work["children"].([]any)
	if work["children_count"] != float64(1) || len(children) != 1 {
		t.Fatalf("仕事の子が正しくありません: %v", work)
	}
	plan, _ := children[0].(map[string]any)
	if plan["children"] != nil || plan["children_count"] != float64(1) {
		t.Errorf("深さの上限の先に子があることを件数で示していません: %v", plan)
	}
}

func TestNodeTree_テキスト(t *testing.T) {
	e := newTestEnv(t, map[string]string{exportRequest: exportJSON})
	e.run(t, 0, "node", "tree", "--format", "text")
	want := `- 仕事 (d8754237b505)
  - 企画書 (a8eeb92b1aca)
    > 1行目
    > 2行目
    - [ ] 予算 (000000000003)
- [x] 買い物 (000000000004) [ミラー元: 6ed4b9ca-256c-bf2e-bd70-d8754237b505]
`
	if e.stdout.String() != want {
		t.Errorf("出力 =\n%s\nwant\n%s", e.stdout, want)
	}
}

func TestNodeTree_テキストは深さの上限で省いた子の件数を示す(t *testing.T) {
	e := newTestEnv(t, map[string]string{exportRequest: exportJSON})
	e.run(t, 0, "node", "tree", shortID, "--depth", "1", "--format", "text")
	if want := "- 仕事 (d8754237b505) [子 1 件を省略]\n"; e.stdout.String() != want {
		t.Errorf("出力 = %q, want %q", e.stdout, want)
	}
}

func TestNodeTree_ターゲットは一覧APIで起点のIDを調べる(t *testing.T) {
	e := newTestEnv(t, map[string]string{
		"GET /api/v1/nodes?parent_id=inbox": `{"nodes":[{"id":"` + childID + `","parent_id":"` + fullID + `","name":"企画書"}]}`,
		exportRequest:                       exportJSON,
	})
	e.run(t, 0, "node", "tree", "inbox")
	nodes, _ := e.decode(t)["nodes"].([]any)
	if root, _ := nodes[0].(map[string]any); len(nodes) != 1 || root["id"] != fullID {
		t.Errorf("出力 = %s", e.stdout)
	}
}

func TestNodeTree_空のターゲットは理由を示して失敗する(t *testing.T) {
	e := newTestEnv(t, map[string]string{"GET /api/v1/nodes?parent_id=inbox": `{"nodes":[]}`})
	e.run(t, 1, "node", "tree", "inbox")
	e.wantRequests(t, "GET /api/v1/nodes?parent_id=inbox")
}

func TestNodeTree_存在しないIDは失敗する(t *testing.T) {
	e := newTestEnv(t, map[string]string{exportRequest: exportJSON})
	e.run(t, 1, "node", "tree", "ffffffffffff")
}

func TestNodeSearch_祖先のパスつきで出力する(t *testing.T) {
	e := newTestEnv(t, map[string]string{exportRequest: exportJSON})
	e.run(t, 0, "node", "search", "予算")
	out := e.decode(t)
	matches, _ := out["matches"].([]any)
	if out["count"] != float64(1) || len(matches) != 1 {
		t.Fatalf("出力 = %s", e.stdout)
	}
	match, _ := matches[0].(map[string]any)
	if want := []any{"仕事", "企画書"}; !reflect.DeepEqual(match["path"], want) {
		t.Errorf("path = %v, want %v", match["path"], want)
	}
}

func TestNodeSearch_一致なしは空の配列(t *testing.T) {
	e := newTestEnv(t, map[string]string{exportRequest: exportJSON})
	e.run(t, 0, "node", "search", "存在しない語")
	if matches, ok := e.decode(t)["matches"].([]any); !ok || len(matches) != 0 {
		t.Errorf("出力 = %s", e.stdout)
	}
}

func Test保存したエクスポートを使えばAPIもキーも要らない(t *testing.T) {
	path := filepath.Join(t.TempDir(), "export.json")
	if err := os.WriteFile(path, []byte(exportJSON), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{
		{"node", "search", "予算", "--parent", shortID, "--file", path},
		{"node", "tree", fullID, "--file", path},
	} {
		e := newTestEnv(t, nil)
		e.env = nil
		e.run(t, 0, args...)
		e.wantRequests(t)
		if !strings.Contains(e.stdout.String(), "予算") {
			t.Errorf("出力 = %s", e.stdout)
		}
	}
}

func TestNodeExport_標準入力から検索に渡せる(t *testing.T) {
	e := newTestEnv(t, map[string]string{exportRequest: exportJSON})
	e.run(t, 0, "node", "export")
	exported := e.stdout.String()

	e2 := newTestEnv(t, nil)
	e2.app.Stdin = strings.NewReader(exported)
	e2.run(t, 0, "node", "search", "企画書", "--file", "-")
	if e2.decode(t)["count"] != float64(1) {
		t.Errorf("出力 = %s", e2.stdout)
	}
}

func TestTargetList(t *testing.T) {
	e := newTestEnv(t, map[string]string{"GET /api/v1/targets": `{"targets":[{"key":"inbox","type":"system","name":null}]}`})
	e.run(t, 0, "target", "list")
	if !strings.Contains(e.stdout.String(), `"key": "inbox"`) {
		t.Errorf("出力 = %s", e.stdout)
	}
}

func TestNodeTree_子の無い日付のノードも表示する(t *testing.T) {
	const todayID = "00000000-0000-0000-0000-000000000009"
	e := newTestEnv(t, map[string]string{
		"GET /api/v1/nodes/today": `{"node":{"id":"` + todayID + `","name":"12月28日"}}`,
		exportRequest:             `{"nodes":[{"id":"` + todayID + `","name":"12月28日"}]}`,
	})
	e.run(t, 0, "node", "tree", "today", "--format", "text")
	if want := "- 12月28日 (000000000009)\n"; e.stdout.String() != want {
		t.Errorf("出力 = %q, want %q", e.stdout, want)
	}
}

func TestNodeTree_Noneは保存したファイルだけで全体を表示する(t *testing.T) {
	e := newTestEnv(t, nil)
	e.app.Stdin = strings.NewReader(exportJSON)
	e.run(t, 0, "node", "tree", "None", "--file", "-")
	if nodes, _ := e.decode(t)["nodes"].([]any); len(nodes) != 2 {
		t.Errorf("出力 = %s", e.stdout)
	}
}

func TestNodeTree_ファイルを使うときのAPIは起点の解決だけ(t *testing.T) {
	const listInbox = "GET /api/v1/nodes?parent_id=inbox"
	e := newTestEnv(t, map[string]string{listInbox: `{"nodes":[{"id":"` + childID + `","parent_id":"` + fullID + `","name":"企画書"}]}`})
	e.app.Stdin = strings.NewReader(exportJSON)
	e.run(t, 0, "node", "tree", "inbox", "--file", "-")
	e.wantRequests(t, listInbox)
}
