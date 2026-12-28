// Package workflowy は WorkFlowy の公式 API（https://workflowy.com/api-reference/）の薄いクライアントです。
//
// CLI 固有の関心事（フラグの解析・出力）は持たず、API との通信・エラーの変換・アウトラインの組み立てを担います。
// 失敗したリクエストは、429（回数制限）を含めて自動で再試行しません。ノードを二重に追加しないためです。
package workflowy

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"slices"
)

// DefaultBaseURL は WorkFlowy API の既定のベースURLです（/api/v1 は各リクエストのパスに含めます）。
const DefaultBaseURL = "https://workflowy.com"

// Client は WorkFlowy API の HTTP クライアントです。
type Client struct {
	baseURL string
	apiKey  string
}

// Option は Client の生成時のオプションです。
type Option func(*Client)

// WithBaseURL はベースURLを変更します。テストで httptest のサーバーを指定するために使います。
func WithBaseURL(baseURL string) Option {
	return func(c *Client) { c.baseURL = baseURL }
}

// NewClient は apiKey で認証するクライアントを生成します。
func NewClient(apiKey string, opts ...Option) *Client {
	c := &Client{baseURL: DefaultBaseURL, apiKey: apiKey}
	for _, opt := range opts {
		opt(c)
	}
	return c
}

// Send は req を送信し、成功時のレスポンス本文を返します。
// ステータスコードが 400 以上の場合は *APIError を返します。
func (c *Client) Send(ctx context.Context, req Request) (json.RawMessage, error) {
	var body io.Reader
	if req.Body != nil {
		encoded, err := json.Marshal(req.Body)
		if err != nil {
			return nil, fmt.Errorf("リクエスト本文のエンコードに失敗しました: %w", err)
		}
		body = bytes.NewReader(encoded)
	}
	url := c.baseURL + req.Path
	if len(req.Query) > 0 {
		url += "?" + req.Query.Encode()
	}
	httpReq, err := http.NewRequestWithContext(ctx, req.Method, url, body)
	if err != nil {
		return nil, fmt.Errorf("リクエストの組み立てに失敗しました: %w", err)
	}
	httpReq.Header.Set("Authorization", "Bearer "+c.apiKey)
	httpReq.Header.Set("Accept", "application/json")
	if req.Body != nil {
		httpReq.Header.Set("Content-Type", "application/json")
	}

	resp, err := http.DefaultClient.Do(httpReq)
	if err != nil {
		return nil, fmt.Errorf("リクエストの送信に失敗しました: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	respBody, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("レスポンス本文の読み込みに失敗しました: %w", err)
	}
	if resp.StatusCode >= http.StatusBadRequest {
		return nil, newAPIError(resp, respBody)
	}
	if !json.Valid(respBody) {
		return nil, fmt.Errorf("WorkFlowy API のレスポンスが JSON ではありません (status=%d)", resp.StatusCode)
	}
	return readableJSON(respBody)
}

// jsonStringPattern は JSON の文字列リテラルです。JSON では、引用符は文字列の外に現れません。
var jsonStringPattern = regexp.MustCompile(`"(?:[^"\\]|\\.)*"`)

// readableJSON は、\uXXXX にエスケープされた日本語などを元の文字に戻します。
// API は日本語をエスケープして返すため、そのままでは削除の確認などで対象の名前を読めません。
// 項目の順序や数値の表記を変えないよう、文字列だけを書き直します。raw は正しい JSON である必要があります。
func readableJSON(raw []byte) (json.RawMessage, error) {
	var firstErr error
	out := jsonStringPattern.ReplaceAllFunc(raw, func(literal []byte) []byte {
		if !bytes.Contains(literal, []byte(`\u`)) {
			return literal
		}
		var s string
		err := json.Unmarshal(literal, &s)
		if err == nil {
			var encoded []byte
			if encoded, err = marshalNoEscape(s); err == nil {
				return encoded
			}
		}
		firstErr = cmp.Or(firstErr, err)
		return literal
	})
	if firstErr != nil {
		return nil, fmt.Errorf("レスポンスの文字列の変換に失敗しました: %w", firstErr)
	}
	return out, nil
}

// GetNode はノードを1件取得します。id には完全な ID・短縮 ID・カレンダーのキー（today など）を指定できます。
func (c *Client) GetNode(ctx context.Context, id string) (*Node, error) {
	raw, err := c.Send(ctx, GetNodeRequest(id))
	if err != nil {
		return nil, err
	}
	var parsed struct {
		Node *Node `json:"node"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return nil, fmt.Errorf("ノードの解析に失敗しました: %w", err)
	}
	if parsed.Node == nil || parsed.Node.ID == "" {
		return nil, errors.New("WorkFlowy API のレスポンスに node がありません")
	}
	return parsed.Node, nil
}

// ListNodes は parentID の直下のノードを、画面の並び（priority の昇順）で返します。
// parentID が空文字列の場合は最上位のノードを返します。
func (c *Client) ListNodes(ctx context.Context, parentID string) ([]Node, error) {
	raw, err := c.Send(ctx, ListNodesRequest(parentID))
	if err != nil {
		return nil, err
	}
	nodes, err := ParseNodes(raw)
	if err != nil {
		return nil, err
	}
	slices.SortStableFunc(nodes, compareByPriority)
	return nodes, nil
}

// ParseNodes は {"nodes": [...]} の形の JSON（一覧・エクスポートのレスポンス）を解析します。
func ParseNodes(raw []byte) ([]Node, error) {
	var parsed struct {
		Nodes *[]Node `json:"nodes"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return nil, fmt.Errorf("ノードの一覧の解析に失敗しました: %w", err)
	}
	if parsed.Nodes == nil {
		return nil, errors.New("ノードの一覧の JSON に nodes がありません")
	}
	return *parsed.Nodes, nil
}
