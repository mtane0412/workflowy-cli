// request.go は API リクエストを「送る前に内容を確かめられる値」として表す Request 型と、各エンドポイントの組み立てを定義します。
//
// 書き込み系のコマンドは --dry-run でこの値をそのまま表示します。API のパスはこのパッケージの中だけで扱います。
package workflowy

import (
	"net/http"
	"net/url"
)

const nodesPath = "/api/v1/nodes"

// RootTarget は、親の指定で最上位を表す値です。
const RootTarget = "None"

// Request は1回分の API リクエストの内容です。--dry-run の出力にもそのまま使います。
type Request struct {
	Method string     `json:"method"`
	Path   string     `json:"path"`
	Query  url.Values `json:"query,omitempty"`
	// Body は JSON として送る本文です。本文の無いリクエストでは nil です。
	Body any `json:"body,omitempty"`
}

// Position はノードを置く位置です。API は "top"・"bottom" の文字列か、0 始まりの整数を受け取ります。
type Position struct{ value any }

// 親の先頭・末尾を表す位置です。
var (
	PositionTop    = Position{"top"}
	PositionBottom = Position{"bottom"}
)

// IndexPosition は 0 始まりの番号で位置を指定します。
func IndexPosition(index int) Position { return Position{index} }

// MarshalJSON は json.Marshaler を満たします。
func (p Position) MarshalJSON() ([]byte, error) { return marshalNoEscape(p.value) }

// CreateNodeParams はノードの追加で送る項目です。空の項目は送りません。
type CreateNodeParams struct {
	ParentID   string    `json:"parent_id"`
	Name       string    `json:"name"`
	Note       string    `json:"note,omitempty"`
	LayoutMode string    `json:"layoutMode,omitempty"`
	Position   *Position `json:"position,omitempty"`
}

// UpdateNodeParams はノードの編集で送る項目です。nil の項目は送らず、今の値を残します。
type UpdateNodeParams struct {
	Name       *string `json:"name,omitempty"`
	Note       *string `json:"note,omitempty"`
	LayoutMode *string `json:"layoutMode,omitempty"`
}

func nodePath(id string) string { return nodesPath + "/" + url.PathEscape(id) }

// GetNodeRequest はノードの取得（GET /nodes/:id）です。
func GetNodeRequest(id string) Request {
	return Request{Method: http.MethodGet, Path: nodePath(id)}
}

// ListNodesRequest は直下のノードの一覧（GET /nodes）です。parentID が空文字列なら最上位を対象にします。
func ListNodesRequest(parentID string) Request {
	req := Request{Method: http.MethodGet, Path: nodesPath}
	if parentID != "" {
		req.Query = url.Values{"parent_id": {parentID}}
	}
	return req
}

// ExportNodesRequest は全ノードの取得（GET /nodes-export）です。1分に1回しか呼べません。
func ExportNodesRequest() Request {
	return Request{Method: http.MethodGet, Path: "/api/v1/nodes-export"}
}

// ListTargetsRequest はターゲット（inbox やショートカット）の一覧（GET /targets）です。
func ListTargetsRequest() Request {
	return Request{Method: http.MethodGet, Path: "/api/v1/targets"}
}

// CreateNodeRequest はノードの追加（POST /nodes）です。
func CreateNodeRequest(params CreateNodeParams) Request {
	return Request{Method: http.MethodPost, Path: nodesPath, Body: params}
}

// UpdateNodeRequest はノードの編集（POST /nodes/:id）です。
func UpdateNodeRequest(id string, params UpdateNodeParams) Request {
	return Request{Method: http.MethodPost, Path: nodePath(id), Body: params}
}

// CompleteNodeRequest はノードの完了（POST /nodes/:id/complete）です。
func CompleteNodeRequest(id string) Request {
	return Request{Method: http.MethodPost, Path: nodePath(id) + "/complete"}
}

// UncompleteNodeRequest は完了の取り消し（POST /nodes/:id/uncomplete）です。
func UncompleteNodeRequest(id string) Request {
	return Request{Method: http.MethodPost, Path: nodePath(id) + "/uncomplete"}
}

// DeleteNodeRequest はノードの完全な削除（DELETE /nodes/:id）です。取り消せません。
func DeleteNodeRequest(id string) Request {
	return Request{Method: http.MethodDelete, Path: nodePath(id)}
}
