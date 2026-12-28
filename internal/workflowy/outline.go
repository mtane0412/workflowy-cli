// outline.go は、エクスポートの平坦な一覧からアウトラインの木を組み立て、検索する処理を実装します。
//
// 公式 API には検索のエンドポイントが無いため、全ノードを取得して手元で検索します。
package workflowy

import (
	"errors"
	"fmt"
	"html"
	"regexp"
	"slices"
	"strings"
)

// Outline は親子関係を組み立てたアウトラインです。
type Outline struct {
	byID     map[string]Node
	children map[string][]Node // 親の ID -> priority 順の子
	roots    []Node
}

// Match は検索に一致したノードと、その祖先の名前（最上位から順）です。
type Match struct {
	Node Node
	Path []string
}

// NewOutline はノードの一覧から木を組み立てます。
//
// 親が一覧に無いノードは、見落としを防ぐため最上位として扱います。
// ID の欠落・重複や親子関係の循環があると、一部のノードが黙って消えるため、エラーにします。
func NewOutline(nodes []Node) (*Outline, error) {
	o := &Outline{byID: make(map[string]Node, len(nodes)), children: map[string][]Node{}}
	for _, n := range nodes {
		if n.ID == "" {
			return nil, errors.New("ID の無いノードが含まれています")
		}
		if _, exists := o.byID[n.ID]; exists {
			return nil, fmt.Errorf("ID が重複しています: %s", n.ID)
		}
		o.byID[n.ID] = n
	}
	for _, n := range nodes {
		if n.ParentID != nil {
			if _, exists := o.byID[*n.ParentID]; exists {
				o.children[*n.ParentID] = append(o.children[*n.ParentID], n)
				continue
			}
		}
		o.roots = append(o.roots, n)
	}
	slices.SortStableFunc(o.roots, compareByPriority)
	for _, siblings := range o.children {
		slices.SortStableFunc(siblings, compareByPriority)
	}

	visited := 0
	o.walk(o.roots, nil, func(Node, []string) { visited++ })
	if visited != len(nodes) {
		return nil, errors.New("ノードの親子関係が循環しています")
	}
	return o, nil
}

// Roots は最上位のノードを返します。
func (o *Outline) Roots() []Node { return o.roots }

// Children は id の直下のノードを返します。
func (o *Outline) Children(id string) []Node { return o.children[id] }

// Find は完全な ID、または短縮 ID（完全な ID の末尾12文字）でノードを探します。
// 見つからない場合と、短縮 ID が複数のノードに一致する場合はエラーを返します。
func (o *Outline) Find(id string) (Node, error) {
	if n, ok := o.byID[id]; ok {
		return n, nil
	}
	var found []Node
	if shortIDPattern.MatchString(id) {
		for fullID, n := range o.byID {
			if strings.HasSuffix(fullID, "-"+id) {
				found = append(found, n)
			}
		}
	}
	switch len(found) {
	case 0:
		return Node{}, fmt.Errorf("ノードが見つかりません: %s", id)
	case 1:
		return found[0], nil
	default:
		return Node{}, fmt.Errorf("短縮 ID %s は複数のノードに一致します。完全な ID を指定してください", id)
	}
}

// Search は、空白で区切った語をすべて名前かメモに含むノードを、画面の並び順で返します。
// 大文字と小文字は区別しません。rootID が空文字列でなければ、そのノードと子孫だけを対象にします。
func (o *Outline) Search(query, rootID string) []Match {
	terms := strings.Fields(strings.ToLower(query))
	start, path := o.roots, []string(nil)
	if rootID != "" {
		root, ok := o.byID[rootID]
		if !ok {
			return nil
		}
		start, path = []Node{root}, o.ancestorNames(root)
	}
	var matches []Match
	o.walk(start, path, func(n Node, ancestors []string) {
		text := searchText(n)
		for _, term := range terms {
			if !strings.Contains(text, term) {
				return
			}
		}
		matches = append(matches, Match{Node: n, Path: slices.Clone(ancestors)})
	})
	return matches
}

// walk は nodes とその子孫を、画面の並び順（深さ優先）でたどります。
// visit に渡す祖先の名前は、たどる間に使い回します。残す場合は visit の側で複製してください。
func (o *Outline) walk(nodes []Node, path []string, visit func(Node, []string)) {
	for _, n := range nodes {
		visit(n, path)
		if children := o.children[n.ID]; len(children) > 0 {
			o.walk(children, append(path, PlainText(n.Name)), visit)
		}
	}
}

// ancestorNames は祖先の名前を最上位から順に返します。
func (o *Outline) ancestorNames(n Node) []string {
	var names []string
	for n.ParentID != nil {
		parent, ok := o.byID[*n.ParentID]
		if !ok {
			break
		}
		names = append(names, PlainText(parent.Name))
		n = parent
	}
	slices.Reverse(names)
	return names
}

var (
	tagPattern  = regexp.MustCompile(`(?i)</?[a-z][^>]*>`)
	hrefPattern = regexp.MustCompile(`(?i)<a\s[^>]*href="([^"]*)"`)
)

// PlainText は名前・メモの HTML タグを取り除き、実体参照（&amp; など）を元の文字に戻します。
func PlainText(s string) string {
	return html.UnescapeString(tagPattern.ReplaceAllString(s, ""))
}

// searchText は検索の対象にする文字列（名前・メモの本文とリンク先の URL）を小文字で返します。
func searchText(n Node) string {
	sources := []string{n.Name}
	if n.Note != nil {
		sources = append(sources, *n.Note)
	}
	var parts []string
	for _, s := range sources {
		parts = append(parts, PlainText(s))
		for _, m := range hrefPattern.FindAllStringSubmatch(s, -1) {
			parts = append(parts, html.UnescapeString(m[1]))
		}
	}
	return strings.ToLower(strings.Join(parts, "\n"))
}
