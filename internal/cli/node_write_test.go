// node_write_test.go は書き込みのコマンド（create・update・complete・uncomplete・delete）を検証します。
package cli

import (
	"strings"
	"testing"
)

const okResponse = `{"status":"ok"}`

func TestNodeCreate(t *testing.T) {
	tests := []struct {
		name     string
		args     []string
		wantBody string
	}{
		{"必須の項目だけ", []string{"--parent", "inbox", "--name", "牛乳を買う"}, `{"parent_id":"inbox","name":"牛乳を買う"}`},
		{"すべての項目", []string{"--parent", "None", "--name", "牛乳", "--note", "低脂肪", "--layout", "todo", "--position", "bottom"},
			`{"parent_id":"None","name":"牛乳","note":"低脂肪","layoutMode":"todo","position":"bottom"}`},
		{"番号の位置は数値で送る", []string{"--parent", "today", "--name", "牛乳", "--position", "0"}, `{"parent_id":"today","name":"牛乳","position":0}`},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e := newTestEnv(t, map[string]string{"POST /api/v1/nodes": `{"item_id":"` + childID + `"}`})
			e.run(t, 0, append([]string{"node", "create"}, tt.args...)...)
			e.wantRequests(t, "POST /api/v1/nodes "+tt.wantBody)
			if e.decode(t)["item_id"] != childID {
				t.Errorf("出力 = %s", e.stdout)
			}
		})
	}
}

func TestDryRunは書き込まずに送る内容を出力する(t *testing.T) {
	for name, tt := range map[string]struct {
		args       []string
		wantMethod string
		wantPath   string
	}{
		"追加":    {[]string{"node", "create", "--parent", "inbox", "--name", "牛乳"}, "POST", "/api/v1/nodes"},
		"編集":    {[]string{"node", "update", fullID, "--name", "変更後"}, "POST", "/api/v1/nodes/" + fullID},
		"完了":    {[]string{"node", "complete", fullID}, "POST", "/api/v1/nodes/" + fullID + "/complete"},
		"完了の取消": {[]string{"node", "uncomplete", fullID}, "POST", "/api/v1/nodes/" + fullID + "/uncomplete"},
	} {
		t.Run(name, func(t *testing.T) {
			e := newTestEnv(t, nil)
			e.run(t, 0, append(tt.args, "--dry-run")...)
			e.wantRequests(t)
			out := e.decode(t)
			if out["dry_run"] != true || out["method"] != tt.wantMethod || out["path"] != tt.wantPath {
				t.Errorf("出力 = %s", e.stdout)
			}
		})
	}
}

func TestNodeUpdate_短縮IDは完全なIDに直してから送る(t *testing.T) {
	e := newTestEnv(t, map[string]string{
		"GET /api/v1/nodes/" + shortID: `{"node":{"id":"` + fullID + `","name":"変更前"}}`,
		"POST /api/v1/nodes/" + fullID: okResponse,
	})
	e.run(t, 0, "node", "update", shortID, "--name", "変更後", "--note", "")
	e.wantRequests(t,
		"GET /api/v1/nodes/"+shortID,
		`POST /api/v1/nodes/`+fullID+` {"name":"変更後","note":""}`,
	)
}

func TestNodeComplete_Uncomplete(t *testing.T) {
	for _, action := range []string{"complete", "uncomplete"} {
		request := "POST /api/v1/nodes/" + fullID + "/" + action
		e := newTestEnv(t, map[string]string{request: okResponse})
		e.run(t, 0, "node", action, fullID)
		e.wantRequests(t, request)
	}
}

// deleteResponses は、子を1件持つノードの削除に必要な API のモックです。
func deleteResponses() map[string]string {
	return map[string]string{
		"GET /api/v1/nodes/" + fullID:           `{"node":{"id":"` + fullID + `","name":"古い企画","completed":false}}`,
		"GET /api/v1/nodes?parent_id=" + fullID: `{"nodes":[{"id":"` + childID + `","name":"予算"}]}`,
		"DELETE /api/v1/nodes/" + fullID:        okResponse,
	}
}

func (e *testEnv) deleted() bool {
	return strings.Contains(strings.Join(e.requests, "\n"), "DELETE ")
}

func TestNodeDelete_DryRunは対象と子を表示して削除しない(t *testing.T) {
	e := newTestEnv(t, deleteResponses())
	e.run(t, 0, "node", "delete", fullID, "--dry-run")
	if e.deleted() {
		t.Fatal("--dry-run なのに削除しました")
	}
	out := e.decode(t)
	target, _ := out["target"].(map[string]any)
	if out["dry_run"] != true || target["name"] != "古い企画" || out["children_count"] != float64(1) {
		t.Errorf("出力 = %s", e.stdout)
	}
	if !strings.Contains(e.stdout.String(), "予算") {
		t.Errorf("子の名前がありません: %s", e.stdout)
	}
}

func TestNodeDelete_確認の答えで決まる(t *testing.T) {
	tests := []struct {
		name, stdin string
		args        []string
		wantCode    int
		wantDeleted bool
	}{
		{"標準入力が無い", "", nil, 2, false},
		{"いいえ", "n\n", nil, 2, false},
		{"改行の無いyは確定していない", "y", nil, 2, false},
		{"はい", "y\n", nil, 0, true},
		{"--yes", "", []string{"--yes"}, 0, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e := newTestEnv(t, deleteResponses())
			e.app.Stdin = strings.NewReader(tt.stdin)
			e.run(t, tt.wantCode, append([]string{"node", "delete", fullID}, tt.args...)...)
			if e.deleted() != tt.wantDeleted {
				t.Errorf("削除したか = %v, want %v", e.deleted(), tt.wantDeleted)
			}
			if len(tt.args) == 0 && !strings.Contains(e.stderr.String(), "古い企画") {
				t.Errorf("確認に対象が示されていません: %s", e.stderr)
			}
			if tt.wantDeleted && !strings.Contains(e.stdout.String(), "古い企画") {
				t.Errorf("削除した対象が出力に残っていません: %s", e.stdout)
			}
		})
	}
}

func TestNodeDelete_ミラーは元のノードと子が消えないことを示す(t *testing.T) {
	e := newTestEnv(t, map[string]string{
		"GET /api/v1/nodes/" + childID: `{"node":{"id":"` + childID + `","name":"共有メモ","data":{"mirror":{"origin_id":"` + fullID + `"}}}}`,
	})
	e.run(t, 0, "node", "delete", childID, "--dry-run")
	out := e.decode(t)
	if out["mirror_only"] != true || out["children_count"] != float64(0) {
		t.Errorf("出力 = %s", e.stdout)
	}
}

func TestNodeDelete_ミラーの確認文は子孫が消えると言わない(t *testing.T) {
	e := newTestEnv(t, map[string]string{
		"GET /api/v1/nodes/" + childID: `{"node":{"id":"` + childID + `","name":"共有メモ","data":{"mirror":{"origin_id":"` + fullID + `"}}}}`,
	})
	e.run(t, 2, "node", "delete", childID)
	if out := e.stderr.String(); strings.Contains(out, "子孫ごと") || !strings.Contains(out, "元のノードと子は残ります") {
		t.Errorf("確認文 = %s", out)
	}
}
