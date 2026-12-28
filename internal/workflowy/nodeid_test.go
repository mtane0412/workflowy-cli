// nodeid_test.go は、ノードの指定（ID・短縮ID・URL）の解釈を検証します。
package workflowy

import "testing"

func TestParseNodeRef(t *testing.T) {
	const fullID = "6ed4b9ca-256c-bf2e-bd70-d8754237b505"
	tests := []struct {
		name, input, wantID string
		wantOK              bool
	}{
		{"完全なID", fullID, fullID, true},
		{"大文字の完全なID", "6ED4B9CA-256C-BF2E-BD70-D8754237B505", fullID, true},
		{"短縮ID", "d8754237b505", "d8754237b505", true},
		{"URL", "https://workflowy.com/#/d8754237b505", "d8754237b505", true},
		{"検索条件つきURL", "https://workflowy.com/#/d8754237b505?q=test", "d8754237b505", true},
		{"別サイトのURL", "https://example.com/#/d8754237b505", "", false},
		{"ターゲット", "inbox", "", false},
		{"日付", "2026-01-15", "", false},
		{"空文字列", "", "", false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			id, ok := ParseNodeRef(tt.input)
			if id != tt.wantID || ok != tt.wantOK {
				t.Errorf("ParseNodeRef(%q) = %q, %v", tt.input, id, ok)
			}
		})
	}
}
