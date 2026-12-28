// node.go は WorkFlowy のノードの型と、ノードの指定（ID・短縮 ID・URL）の解釈を定義します。
package workflowy

import (
	"bytes"
	"cmp"
	"encoding/json"
	"regexp"
	"strings"
)

// LayoutModes は API が受け付ける layoutMode の値です。
var LayoutModes = []string{"bullets", "todo", "h1", "h2", "h3", "code-block", "quote-block"}

// Node は WorkFlowy のノードです。
// CLI が使う項目だけを取り出し、JSON に戻すときは API が返した内容をそのまま出力します。
type Node struct {
	ID        string   `json:"id"`
	ParentID  *string  `json:"parent_id"`
	Name      string   `json:"name"`
	Note      *string  `json:"note"`
	Priority  float64  `json:"priority"`
	Completed bool     `json:"completed"`
	Data      NodeData `json:"data"`

	raw json.RawMessage
}

// NodeData はノードの表示形式とミラーの情報です。
type NodeData struct {
	LayoutMode string `json:"layoutMode"`
	// Mirror はミラー、またはミラー元のノードにだけ付きます。
	Mirror *Mirror `json:"mirror"`
}

// Mirror はミラーの情報です。ミラーなら OriginID、ミラー元なら MirrorIDs が入ります。
type Mirror struct {
	OriginID  *string  `json:"origin_id"`
	MirrorIDs []string `json:"mirror_ids"`
}

// UnmarshalJSON は、CLI が使う項目を取り出しながら元の JSON を保持します。
func (n *Node) UnmarshalJSON(data []byte) error {
	type fields Node // UnmarshalJSON の再帰を避けるための別名
	var parsed fields
	if err := json.Unmarshal(data, &parsed); err != nil {
		return err
	}
	*n = Node(parsed)
	n.raw = bytes.Clone(data)
	return nil
}

// MarshalJSON は API が返した JSON をそのまま返します。
func (n Node) MarshalJSON() ([]byte, error) {
	if n.raw != nil {
		return n.raw, nil
	}
	type fields Node
	return marshalNoEscape(fields(n))
}

// IsMirror は、ノードがほかのノードのミラーかを返します。
// ミラー元が見えない場合、API は origin_id を null で返すため、mirror_ids の有無で見分けます。
func (n Node) IsMirror() bool {
	return n.Data.Mirror != nil && (n.Data.Mirror.OriginID != nil || n.Data.Mirror.MirrorIDs == nil)
}

func compareByPriority(a, b Node) int { return cmp.Compare(a.Priority, b.Priority) }

// marshalNoEscape は、< や & をエスケープせずに JSON へ変換します。
func marshalNoEscape(v any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	return bytes.TrimSpace(buf.Bytes()), nil
}

var (
	fullIDPattern  = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	shortIDPattern = regexp.MustCompile(`^[0-9a-f]{12}$`)
	nodeURLPattern = regexp.MustCompile(`^https://(?:[a-z0-9-]+\.)?workflowy\.com/#/([0-9a-f]{12})(?:[?/].*)?$`)
)

// calendarKeyPattern は、公式ドキュメントで取得の API が受け付けるとされる日付のキーです。
var calendarKeyPattern = regexp.MustCompile(`^(?:calendar|today|tomorrow|next_week|\d{4}(?:-\d{2}(?:-\d{2})?)?)$`)

// IsCalendarKey は、key が today・2026-01-15 などの日付のキーかを返します。
func IsCalendarKey(key string) bool { return calendarKeyPattern.MatchString(key) }

// IsFullID は、id が完全な ID（UUID の形）かを返します。
func IsFullID(id string) bool { return fullIDPattern.MatchString(id) }

// ParseNodeRef は、完全な ID・12文字の短縮 ID・WorkFlowy の URL からノードの ID を取り出します。
// inbox・today・日付などのターゲットは、特定のノードの ID ではないため false を返します。
func ParseNodeRef(ref string) (id string, ok bool) {
	ref = strings.ToLower(ref)
	if fullIDPattern.MatchString(ref) || shortIDPattern.MatchString(ref) {
		return ref, true
	}
	if m := nodeURLPattern.FindStringSubmatch(ref); m != nil {
		return m[1], true
	}
	return "", false
}
