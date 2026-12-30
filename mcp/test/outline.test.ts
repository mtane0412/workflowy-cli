/** アウトラインの組み立て・検索・ツリー表示と、ノードの指定の解釈のテスト */
import { describe, expect, it } from "vitest";
import { parseNodeRef, plainText } from "../src/workflowy/node.ts";
import { Outline } from "../src/workflowy/outline.ts";
import { GYUNYU_ID, KAIMONO_ID, SHIGOTO_ID, TAMAGO_ID, node, sampleNodes } from "./helpers.ts";

describe("parseNodeRef", () => {
	it.each([
		["完全な ID", KAIMONO_ID, KAIMONO_ID],
		["大文字の ID", KAIMONO_ID.toUpperCase(), KAIMONO_ID],
		["短縮 ID", "aaaaaaaaaaaa", "aaaaaaaaaaaa"],
		["URL", "https://workflowy.com/#/aaaaaaaaaaaa?q=test", "aaaaaaaaaaaa"],
	])("%s から ID を取り出す", (_label, ref, expected) => {
		expect(parseNodeRef(ref)).toBe(expected);
	});

	it.each(["today", "inbox", "2026-01-15", "", "https://example.com/#/aaaaaaaaaaaa"])(
		"特定のノードを指さない %j は null にする",
		(ref) => {
			expect(parseNodeRef(ref)).toBeNull();
		},
	);
});

describe("plainText", () => {
	it("HTML タグを取り除き、実体参照を1回だけ元の文字に戻す", () => {
		expect(plainText('<a href="https://example.com">A &amp; B</a> &#x3042; &amp;lt;')).toBe("A & B あ &lt;");
	});

	it("知らない実体参照はそのまま残す", () => {
		expect(plainText("&constructor; &unknown;")).toBe("&constructor; &unknown;");
	});

	it("属性の値に > があっても、タグ全体を取り除く", () => {
		expect(plainText('<a href="https://example.com/?q=>">項目</a>')).toBe("項目");
	});
});

describe("Outline", () => {
	it("priority の順に並べる", () => {
		const outline = new Outline(sampleNodes());
		expect(outline.roots.map((n) => n.id)).toEqual([KAIMONO_ID, SHIGOTO_ID]);
		expect(outline.children(KAIMONO_ID).map((n) => n.id)).toEqual([GYUNYU_ID, TAMAGO_ID]);
	});

	it("親が一覧に無いノードは最上位として扱う", () => {
		const outline = new Outline([node({ id: GYUNYU_ID, name: "牛乳", parent_id: KAIMONO_ID })]);
		expect(outline.roots.map((n) => n.id)).toEqual([GYUNYU_ID]);
	});

	it("ID の重複と親子関係の循環はエラーにする", () => {
		const duplicated = node({ id: KAIMONO_ID, name: "買い物" });
		expect(() => new Outline([duplicated, duplicated])).toThrow("重複");
		expect(
			() =>
				new Outline([
					node({ id: KAIMONO_ID, name: "甲", parent_id: GYUNYU_ID }),
					node({ id: GYUNYU_ID, name: "乙", parent_id: KAIMONO_ID }),
				]),
		).toThrow("循環");
	});

	it("短縮 ID でも見つけ、無ければエラーにする", () => {
		const outline = new Outline(sampleNodes());
		expect(outline.find("bbbbbbbbbbbb").id).toBe(GYUNYU_ID);
		expect(() => outline.find("ffffffffffff")).toThrow("見つかりません");
	});

	it("短縮 ID が複数のノードに一致したらエラーにする", () => {
		const outline = new Outline([
			node({ id: "11111111-1111-4111-8111-aaaaaaaaaaaa", name: "甲" }),
			node({ id: "99999999-9999-4999-8999-aaaaaaaaaaaa", name: "乙" }),
		]);
		expect(() => outline.find("aaaaaaaaaaaa")).toThrow("複数");
	});

	it("空白で区切った語をすべて含むノードを、祖先の名前と一緒に返す", () => {
		const outline = new Outline(sampleNodes());
		const { matches } = outline.search("牛乳　買う");
		expect(matches.map((m) => [m.node.id, m.path])).toEqual([[GYUNYU_ID, ["買い物"]]]);
	});

	it("メモの本文とリンク先の URL も、大文字と小文字を区別せずに探す", () => {
		const outline = new Outline([
			node({ id: SHIGOTO_ID, name: '<a href="https://example.com/Plan">資料</a>', note: "予算" }),
		]);
		expect(outline.search("example.com/plan 予算").count).toBe(1);
	});

	it.each([
		["完全な ID", GYUNYU_ID],
		["短縮 ID", "bbbbbbbbbbbb"],
	])("起点を%sで指定すると、そのノードと子孫だけを探して表示する", (_label, rootId) => {
		const outline = new Outline(sampleNodes());
		expect(outline.search("買", { rootId }).matches.map((m) => m.node.id)).toEqual([GYUNYU_ID]);
		expect(outline.renderTree({ rootId, maxChars: 1000 }).text).toBe("- 牛乳を買う (bbbbbbbbbbbb)");
	});

	it("上限を超えた一致は数えるだけにし、深い入れ子でも全件の祖先をたどらない", () => {
		const id = (i: number) => `00000000-0000-4000-8000-${i.toString(16).padStart(12, "0")}`;
		const nodes = Array.from({ length: 20_000 }, (_, i) => node({ id: id(i), name: `段${i}`, parent_id: i === 0 ? null : id(i - 1) }));
		const { count, matches } = new Outline(nodes).search("段", { limit: 1 });
		expect(count).toBe(20_000);
		expect(matches).toHaveLength(1);
	});

	it("何千段もの深い入れ子でも失敗しない", () => {
		const id = (i: number) => `00000000-0000-4000-8000-${i.toString(16).padStart(12, "0")}`;
		const nodes = Array.from({ length: 20_000 }, (_, i) =>
			node({ id: id(i), name: `段${i}`, parent_id: i === 0 ? null : id(i - 1) }),
		);
		expect(new Outline(nodes).renderTree({ maxChars: 1000 }).omitted).toBeGreaterThan(0);
	});
});

describe("Outline.renderTree", () => {
	it("字下げした箇条書きにし、短縮 ID・メモ・完了・ToDo を示す", () => {
		const outline = new Outline([
			node({ id: KAIMONO_ID, name: "買い物", note: "1行目\n2行目" }),
			node({ id: GYUNYU_ID, name: "<b>牛乳</b>", parent_id: KAIMONO_ID, priority: 1, completed: true }),
			node({ id: TAMAGO_ID, name: "卵", parent_id: KAIMONO_ID, priority: 2, data: { layoutMode: "todo" } }),
		]);
		expect(outline.renderTree({ maxChars: 1000 })).toEqual({
			text: [
				"- 買い物 (aaaaaaaaaaaa)",
				"  > 1行目",
				"  > 2行目",
				"  - [x] 牛乳 (bbbbbbbbbbbb)",
				"  - [ ] 卵 (cccccccccccc)",
			].join("\n"),
			omitted: 0,
		});
	});

	it("深さの上限で省いた子の数を示す", () => {
		const { text } = new Outline(sampleNodes()).renderTree({ rootId: KAIMONO_ID, depth: 1, maxChars: 1000 });
		expect(text).toBe("- 買い物 (aaaaaaaaaaaa) [子 2 件を省略]");
	});

	it("文字数の上限を超える分は省き、省いた件数を返す", () => {
		const result = new Outline(sampleNodes()).renderTree({ maxChars: 30 });
		expect(result.text).toBe("- 買い物 (aaaaaaaaaaaa)");
		expect(result.omitted).toBe(3);
	});

	it("文字数の上限ちょうどなら省かない", () => {
		const outline = new Outline(sampleNodes());
		const full = outline.renderTree({ maxChars: 1000 }).text;
		expect(outline.renderTree({ maxChars: full.length })).toEqual({ text: full, omitted: 0 });
	});

	it("ミラーにはミラー元の ID を示す", () => {
		const outline = new Outline([
			node({ id: GYUNYU_ID, name: "写し", data: { layoutMode: "bullets", mirror: { origin_id: KAIMONO_ID } } }),
		]);
		expect(outline.renderTree({ maxChars: 1000 }).text).toBe(`- 写し (bbbbbbbbbbbb) [ミラー元: ${KAIMONO_ID}]`);
	});
});
