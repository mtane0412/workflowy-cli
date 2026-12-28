// client_test.go は、WorkFlowy API クライアントの通信・エラー変換を httptest のモックで検証します。
package workflowy

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const testAPIKey = "テスト用の偽キー"

// newTestClient は handler を WorkFlowy API のモックとして使うクライアントを生成します。
func newTestClient(t *testing.T, handler http.HandlerFunc) *Client {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	return NewClient(testAPIKey, WithBaseURL(server.URL))
}

func TestSend_認証ヘッダーとJSON本文を送る(t *testing.T) {
	client := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		if got := r.Header.Get("Authorization"); got != "Bearer "+testAPIKey {
			t.Errorf("Authorization = %q", got)
		}
		if got := r.Header.Get("Content-Type"); got != "application/json" {
			t.Errorf("Content-Type = %q", got)
		}
		if r.Method != http.MethodPost || r.URL.Path != "/api/v1/nodes" {
			t.Errorf("リクエスト = %s %s", r.Method, r.URL.Path)
		}
		body, err := io.ReadAll(r.Body)
		if err != nil {
			t.Error(err)
		}
		want := `{"parent_id":"inbox","name":"牛乳を買う","position":2}`
		if string(body) != want {
			t.Errorf("本文 = %s, want %s", body, want)
		}
		_, _ = io.WriteString(w, `{"item_id":"作成されたID"}`)
	})
	index := IndexPosition(2)
	raw, err := client.Send(context.Background(), CreateNodeRequest(CreateNodeParams{
		ParentID: "inbox", Name: "牛乳を買う", Position: &index,
	}))
	if err != nil {
		t.Fatal(err)
	}
	if string(raw) != `{"item_id":"作成されたID"}` {
		t.Errorf("レスポンス = %s", raw)
	}
}

func TestUpdateNodeRequest_指定した項目だけを送る(t *testing.T) {
	emptyNote := ""
	req := UpdateNodeRequest("ノードID", UpdateNodeParams{Note: &emptyNote})
	body, err := json.Marshal(req.Body)
	if err != nil {
		t.Fatal(err)
	}
	if string(body) != `{"note":""}` {
		t.Errorf("本文 = %s（空のメモは送り、未指定の項目は送らない）", body)
	}
}

func TestSend_エラーレスポンスをAPIErrorに変換する(t *testing.T) {
	tests := []struct {
		name         string
		status       int
		header       map[string]string
		body         string
		wantContains []string
	}{
		{"認証エラー", 401, nil, `{"code":"invalid_credentials","message":"Invalid Credentials, try again."}`, []string{"status=401", "invalid_credentials", "Invalid Credentials"}},
		{"実際のAPIで確認した認証エラー", 401, nil, `{"errors": "Invalid Credentials, try again."}`, []string{"status=401", "Invalid Credentials"}},
		{"回数制限", 429, map[string]string{"X-RateLimit-Reset": "1795098580"}, ``, []string{"status=429", "2026-11-"}},
		{"JSONでない本文", 502, nil, "Bad Gateway", []string{"status=502", "Bad Gateway"}},
		{"知らない形のJSON", 404, nil, `{"error":"Item not found."}`, []string{"status=404", "Item not found."}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			client := newTestClient(t, func(w http.ResponseWriter, _ *http.Request) {
				for key, value := range tt.header {
					w.Header().Set(key, value)
				}
				w.WriteHeader(tt.status)
				_, _ = io.WriteString(w, tt.body)
			})
			_, err := client.Send(context.Background(), ListTargetsRequest())
			var apiErr *APIError
			if !errors.As(err, &apiErr) {
				t.Fatalf("APIError ではありません: %v", err)
			}
			if apiErr.StatusCode != tt.status {
				t.Errorf("StatusCode = %d", apiErr.StatusCode)
			}
			for _, want := range tt.wantContains {
				if !strings.Contains(err.Error(), want) {
					t.Errorf("エラー %q に %q が含まれていません", err, want)
				}
			}
			if strings.Contains(err.Error(), testAPIKey) {
				t.Error("エラーに API キーが含まれています")
			}
		})
	}
}

func TestListNodes_priorityの昇順に並べ替え_未知の項目も残す(t *testing.T) {
	client := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		if got := r.URL.Query().Get("parent_id"); got != "inbox" {
			t.Errorf("parent_id = %q", got)
		}
		_, _ = io.WriteString(w, `{"nodes":[{"id":"b","name":"2番目","priority":200},{"id":"a","name":"1番目","priority":100,"future_field":true}]}`)
	})
	nodes, err := client.ListNodes(context.Background(), "inbox")
	if err != nil {
		t.Fatal(err)
	}
	if len(nodes) != 2 || nodes[0].ID != "a" || nodes[1].ID != "b" {
		t.Fatalf("並び順が正しくありません: %+v", nodes)
	}
	out, err := json.Marshal(nodes[0])
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(out), "future_field") {
		t.Errorf("API が返した項目が失われました: %s", out)
	}
}

func TestListNodes_親を省略するとparent_idを送らない(t *testing.T) {
	client := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.RawQuery != "" {
			t.Errorf("クエリ = %q", r.URL.RawQuery)
		}
		_, _ = io.WriteString(w, `{"nodes":[]}`)
	})
	if _, err := client.ListNodes(context.Background(), ""); err != nil {
		t.Fatal(err)
	}
}

func Test想定外の形のレスポンスはエラーにする(t *testing.T) {
	client := newTestClient(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, `{}`)
	})
	if _, err := client.ListNodes(context.Background(), ""); err == nil {
		t.Error("nodes が無いのに ListNodes が成功しました")
	}
	if _, err := client.GetNode(context.Background(), "ノードID"); err == nil {
		t.Error("node が無いのに GetNode が成功しました")
	}
}

func TestGetNode_IDをパスとしてエスケープする(t *testing.T) {
	client := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		if got := r.URL.EscapedPath(); got != "/api/v1/nodes/a%2Fb" {
			t.Errorf("パス = %q", got)
		}
		_, _ = io.WriteString(w, `{"node":{"id":"完全なID","name":"会議メモ"}}`)
	})
	node, err := client.GetNode(context.Background(), "a/b")
	if err != nil {
		t.Fatal(err)
	}
	if node.ID != "完全なID" {
		t.Errorf("ID = %q", node.ID)
	}
}

// 実際の API は、日本語を \uXXXX の形にエスケープして返す
func TestSend_エスケープされた日本語を読める形に戻す(t *testing.T) {
	client := newTestClient(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, `{"z":"\u5b9f\u6a5f <b>\"\\u5b9f\"</b> & \ud83d\ude00\n","a":1.50}`)
	})
	raw, err := client.Send(context.Background(), ListTargetsRequest())
	if err != nil {
		t.Fatal(err)
	}
	// 項目の順序・数値の表記・必要なエスケープは変えない
	if want := `{"z":"実機 <b>\"\\u5b9f\"</b> & 😀\n","a":1.50}`; string(raw) != want {
		t.Errorf("レスポンス = %s, want %s", raw, want)
	}
}
