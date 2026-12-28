// auth_test.go は API キーの受け取りと `workflowy auth status` を検証します。
package cli

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAuthStatus_APIキーが使えることを確かめる(t *testing.T) {
	e := newTestEnv(t, map[string]string{"GET /api/v1/targets": `{"targets":[]}`})
	e.run(t, 0, "auth", "status")
	if e.decode(t)["authenticated"] != true {
		t.Errorf("出力 = %s", e.stdout)
	}
}

func TestAPIキーが無い_または1Passwordの参照のままなら終了コード3(t *testing.T) {
	for name, value := range map[string]string{
		"未設定":             "",
		"空白だけ":            " \n",
		"op runを通していない参照": "op://dev/workflowy-cli/credential",
	} {
		t.Run(name, func(t *testing.T) {
			e := newTestEnv(t, nil)
			e.env[envAPIKey] = value
			e.run(t, 3, "node", "list")
			if !strings.Contains(e.stderr.String(), "op run") {
				t.Errorf("対処方法が示されていません: %s", e.stderr)
			}
			e.wantRequests(t)
		})
	}
}

func TestAPIのエラーを終了コードで区別する(t *testing.T) {
	for status, want := range map[int]int{401: 3, 404: 4, 429: 4, 500: 4} {
		e := newTestEnv(t, nil)
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(status)
		}))
		e.app.APIBaseURL = server.URL
		e.run(t, want, "auth", "status")
		server.Close()
	}
}
