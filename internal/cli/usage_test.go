// usage_test.go は、使い方の誤りを API を呼ばずに終了コード2で止めることを検証します。
package cli

import (
	"strings"
	"testing"
)

func Test使い方の誤りはAPIを呼ばずに終了コード2(t *testing.T) {
	tests := map[string][]string{
		"存在しないコマンド":           {"unknown"},
		"存在しないサブコマンド":         {"node", "unknown"},
		"不正なフラグ":              {"node", "list", "--unknown"},
		"タイムアウトが0":            {"node", "list", "--timeout", "0"},
		"タイムアウトが大きすぎる":        {"node", "list", "--timeout", "9223372037"},
		"余分な引数":               {"node", "list", "余分"},
		"空の親":                 {"node", "list", "--parent", ""},
		"追加で名前が無い":            {"node", "create", "--parent", "inbox"},
		"追加で名前が空白だけ":          {"node", "create", "--parent", "inbox", "--name", " "},
		"追加で親が無い":             {"node", "create", "--name", "牛乳"},
		"追加で不正な表示形式":          {"node", "create", "--parent", "inbox", "--name", "牛乳", "--layout", "h9"},
		"追加で負の位置":             {"node", "create", "--parent", "inbox", "--name", "牛乳", "--position", "-1"},
		"追加で不明な位置":            {"node", "create", "--parent", "inbox", "--name", "牛乳", "--position", "middle"},
		"編集する項目が無い":           {"node", "update", fullID},
		"編集で名前が空":             {"node", "update", fullID, "--name", ""},
		"編集の対象がターゲット":         {"node", "update", "inbox", "--name", "変更"},
		"完了の対象がターゲット":         {"node", "complete", "today"},
		"削除の対象がターゲット":         {"node", "delete", "today", "--yes"},
		"削除のdry-runとyesの同時指定": {"node", "delete", fullID, "--dry-run", "--yes"},
		"検索語が空白だけ":            {"node", "search", " "},
		"ツリーの深さが0":            {"node", "tree", "--depth", "0"},
		"ツリーの不明な出力形式":         {"node", "tree", "--format", "xml"},
	}
	for name, args := range tests {
		t.Run(name, func(t *testing.T) {
			e := newTestEnv(t, nil)
			e.run(t, 2, args...)
			e.wantRequests(t)
		})
	}
}

func TestVersion(t *testing.T) {
	e := newTestEnv(t, nil)
	e.run(t, 0, "--version")
	if !strings.Contains(e.stdout.String(), Version) {
		t.Errorf("出力 = %q", e.stdout)
	}
}
