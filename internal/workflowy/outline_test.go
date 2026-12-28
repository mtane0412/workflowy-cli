// outline_test.go は、エクスポートの平坦な一覧からの木の組み立てと検索を検証します。
package workflowy

import (
	"encoding/json"
	"reflect"
	"testing"
)

// 仕事 > 企画書 > 予算 と、買い物 > 牛乳 からなるアウトライン（順不同）
const sampleExport = `[
 {"id":"id-yosan","parent_id":"id-kikaku","name":"予算の<b>見</b>積もり","note":null,"priority":100},
 {"id":"id-kaimono","parent_id":null,"name":"買い物","priority":200},
 {"id":"id-gyunyu","parent_id":"id-kaimono","name":"牛乳","note":"Budget は300円","priority":100,"completed":true},
 {"id":"id-shigoto","parent_id":null,"name":"仕事 &amp; 計画","priority":100},
 {"id":"id-kikaku","parent_id":"id-shigoto","name":"<a href=\"https://example.com/plan\">企画書</a>","priority":100}
]`

func buildSample(t *testing.T, data string) (*Outline, error) {
	t.Helper()
	var nodes []Node
	if err := json.Unmarshal([]byte(data), &nodes); err != nil {
		t.Fatal(err)
	}
	return NewOutline(nodes)
}

func mustSample(t *testing.T) *Outline {
	t.Helper()
	outline, err := buildSample(t, sampleExport)
	if err != nil {
		t.Fatal(err)
	}
	return outline
}

func TestOutline_子をpriority順に返す(t *testing.T) {
	outline := mustSample(t)
	var names []string
	for _, n := range outline.Roots() {
		names = append(names, n.ID)
	}
	if want := []string{"id-shigoto", "id-kaimono"}; !reflect.DeepEqual(names, want) {
		t.Errorf("ルート = %v, want %v", names, want)
	}
	if got := outline.Children("id-shigoto"); len(got) != 1 || got[0].ID != "id-kikaku" {
		t.Errorf("仕事の子 = %+v", got)
	}
}

func TestOutline_親が一覧に無いノードもルートとして残す(t *testing.T) {
	outline, err := buildSample(t, `[{"id":"共有ノード","parent_id":"見えない親","name":"共有された項目"}]`)
	if err != nil {
		t.Fatal(err)
	}
	if len(outline.Roots()) != 1 {
		t.Error("親が見えないノードが失われました")
	}
}

func TestNewOutline_壊れた一覧はエラーにする(t *testing.T) {
	for name, data := range map[string]string{
		"親子関係の循環": `[{"id":"a","parent_id":"b","name":"A"},{"id":"b","parent_id":"a","name":"B"}]`,
		"IDの重複":   `[{"id":"a","name":"A"},{"id":"a","name":"A"}]`,
		"IDなし":    `[{"name":"A"}]`,
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := buildSample(t, data); err == nil {
				t.Error("エラーになりませんでした")
			}
		})
	}
}

func TestOutline_Find(t *testing.T) {
	outline, err := buildSample(t, `[{"id":"6ed4b9ca-256c-bf2e-bd70-d8754237b505","name":"会議"}]`)
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"6ed4b9ca-256c-bf2e-bd70-d8754237b505", "d8754237b505"} {
		if n, err := outline.Find(id); err != nil || n.Name != "会議" {
			t.Errorf("Find(%q) で見つかりません", id)
		}
	}
	if _, err := outline.Find("000000000000"); err == nil {
		t.Error("存在しない ID が見つかりました")
	}
}

func TestOutline_Search(t *testing.T) {
	outline := mustSample(t)
	tests := []struct {
		name, query, rootID string
		want                []string
	}{
		{"タグをまたぐ語", "見積もり", "", []string{"id-yosan"}},
		{"メモを大文字小文字の区別なく探す", "budget", "", []string{"id-gyunyu"}},
		{"複数の語はすべて含むもの", "牛乳　300円", "", []string{"id-gyunyu"}},
		{"リンク先のURL", "example.com/plan", "", []string{"id-kikaku"}},
		{"実体参照を戻して探す", "仕事 & 計画", "", []string{"id-shigoto"}},
		{"HTMLタグの名前には一致しない", "href", "", nil},
		{"範囲を子孫に絞る", "牛乳", "id-shigoto", nil},
		{"範囲の起点自身も含む", "企画書", "id-kikaku", []string{"id-kikaku"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var got []string
			for _, m := range outline.Search(tt.query, tt.rootID) {
				got = append(got, m.Node.ID)
			}
			if !reflect.DeepEqual(got, tt.want) {
				t.Errorf("一致 = %v, want %v", got, tt.want)
			}
		})
	}
	matches := outline.Search("予算", "id-kikaku")
	if want := []string{"仕事 & 計画", "企画書"}; len(matches) != 1 || !reflect.DeepEqual(matches[0].Path, want) {
		t.Errorf("祖先のパスが正しくありません: %+v", matches)
	}
}

func TestOutline_Find_短縮IDが複数に一致したらエラーにする(t *testing.T) {
	outline, err := buildSample(t, `[
		{"id":"11111111-1111-1111-1111-d8754237b505","name":"会議A"},
		{"id":"22222222-2222-2222-2222-d8754237b505","name":"会議B"}]`)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := outline.Find("d8754237b505"); err == nil {
		t.Error("曖昧な短縮 ID がエラーになりませんでした")
	}
}
