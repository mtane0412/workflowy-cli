// testhelpers_test.go は internal/cli の各テストで共有するヘルパーです。
//
// テストでは、WorkFlowy の API を httptest のサーバーで置き換え、環境変数も差し替えます。
// 実際の API や API キーは使いません。
package cli

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const (
	testAPIKey = "テスト用の偽キー"
	fullID     = "6ed4b9ca-256c-bf2e-bd70-d8754237b505"
	shortID    = "d8754237b505"
	childID    = "ee1ac4c4-775e-1983-ae98-a8eeb92b1aca"
)

// testEnv はテスト用の App と、その入出力・API に届いたリクエストをまとめたものです。
type testEnv struct {
	app            *App
	stdout, stderr *bytes.Buffer
	env            map[string]string
	// requests は API に届いたリクエストです（例: "POST /api/v1/nodes {...}"）。
	requests []string
}

// newTestEnv は、responses（"メソッド パス?クエリ" -> レスポンス本文）を返すモックの API を使う App を生成します。
// responses に無いリクエストが届くと、テストを失敗させます。
func newTestEnv(t *testing.T, responses map[string]string) *testEnv {
	t.Helper()
	e := &testEnv{stdout: &bytes.Buffer{}, stderr: &bytes.Buffer{}, env: map[string]string{envAPIKey: testAPIKey}}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.Header.Get("Authorization"); got != "Bearer "+testAPIKey {
			t.Errorf("Authorization = %q", got)
		}
		key := r.Method + " " + r.URL.RequestURI()
		body, err := io.ReadAll(r.Body)
		if err != nil {
			t.Error(err)
		}
		e.requests = append(e.requests, strings.TrimSpace(key+" "+string(body)))
		response, ok := responses[key]
		if !ok {
			t.Errorf("想定外のリクエストです: %s", key)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_, _ = io.WriteString(w, response)
	}))
	t.Cleanup(server.Close)
	e.app = &App{
		Stdout: e.stdout, Stderr: e.stderr, Stdin: strings.NewReader(""),
		Getenv:     func(key string) string { return e.env[key] },
		APIBaseURL: server.URL,
	}
	return e
}

// run はコマンドを実行し、終了コードが want と一致することを確かめます。
func (e *testEnv) run(t *testing.T, want int, args ...string) {
	t.Helper()
	if got := e.app.Execute(args); got != want {
		t.Fatalf("終了コード = %d, want %d\nstderr: %s", got, want, e.stderr)
	}
	if want != 0 && !strings.Contains(e.stderr.String(), "エラー: ") {
		t.Errorf("エラーの理由が標準エラー出力にありません: %q", e.stderr)
	}
	if strings.Contains(e.stdout.String()+e.stderr.String(), testAPIKey) {
		t.Error("出力に API キーが含まれています")
	}
}

// decode は標準出力の JSON を解析します。
func (e *testEnv) decode(t *testing.T) map[string]any {
	t.Helper()
	var v map[string]any
	if err := json.Unmarshal(e.stdout.Bytes(), &v); err != nil {
		t.Fatalf("標準出力が JSON ではありません: %v\n%s", err, e.stdout)
	}
	return v
}

// wantRequests は、API に届いたリクエストが want と一致することを確かめます。
func (e *testEnv) wantRequests(t *testing.T, want ...string) {
	t.Helper()
	if strings.Join(e.requests, "\n") != strings.Join(want, "\n") {
		t.Errorf("リクエスト =\n%s\nwant\n%s", strings.Join(e.requests, "\n"), strings.Join(want, "\n"))
	}
}
