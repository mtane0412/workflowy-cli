// errors.go は WorkFlowy API のエラーレスポンスを Go のエラー型に変換します。
//
// 公式ドキュメントで形が示されているのは 401 の {"code":"...","message":"..."} だけです。
// 実際には {"errors":"..."} の形でも返ります。それ以外の形も含め、解釈できない本文は、原因が分かるようにそのままエラーに含めます。
package workflowy

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// APIError は WorkFlowy API がエラーのステータスコードを返したときのエラーです。
type APIError struct {
	StatusCode int
	// Message は API が返したエラーの説明です。
	Message string
	// RateLimitReset は 429 のときに回数制限が解除される時刻です。分からない場合はゼロ値です。
	RateLimitReset time.Time
}

// Error は error インタフェースを満たします。
func (e *APIError) Error() string {
	msg := fmt.Sprintf("WorkFlowy API がエラーを返しました (status=%d)", e.StatusCode)
	if e.Message != "" {
		msg += ": " + e.Message
	}
	if !e.RateLimitReset.IsZero() {
		msg += fmt.Sprintf("（リクエスト回数の制限は %s に解除されます）", e.RateLimitReset.Format(time.RFC3339))
	}
	return msg
}

func newAPIError(resp *http.Response, body []byte) *APIError {
	apiErr := &APIError{StatusCode: resp.StatusCode, Message: strings.TrimSpace(string(body))}
	if resp.StatusCode == http.StatusTooManyRequests {
		if seconds, err := strconv.ParseInt(resp.Header.Get("X-RateLimit-Reset"), 10, 64); err == nil {
			apiErr.RateLimitReset = time.Unix(seconds, 0)
		}
	}
	var parsed struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	}
	if err := json.Unmarshal(body, &parsed); err == nil && parsed.Message != "" {
		apiErr.Message = parsed.Message
		if parsed.Code != "" {
			apiErr.Message = parsed.Code + ": " + parsed.Message
		}
	}
	return apiErr
}
