/**
 * 全件取得の平坦な一覧からアウトラインの木を組み立て、検索・ツリー表示する
 *
 * 公式 API には検索が無いため、全ノードを取得して手元で探す。
 * 入れ子が深くてもスタックがあふれないよう、再帰は使わない。
 */
import { type WorkflowyNode, decodeEntities, isShortId, plainText, sortByPriority } from "./node.ts";

const SHORT_ID_LENGTH = 12;

/** 検索に一致したノードと、祖先の名前（最上位から順） */
export type SearchMatch = { path: string[]; node: WorkflowyNode };

export type SearchOptions = {
	/** 起点の ID か短縮 ID。省略時は全体 */
	rootId?: string;
	/** 返す件数の上限。省略時はすべて */
	limit?: number;
};

/** count は、上限で省いた分も含む一致の件数 */
export type SearchResult = { count: number; matches: SearchMatch[] };

export type RenderTreeOptions = {
	/** 起点の ID か短縮 ID。省略時は全体 */
	rootId?: string;
	/** 表示する深さ。1なら起点だけ。省略時はすべて */
	depth?: number;
	/** 出力の文字数の上限 */
	maxChars: number;
};

/** 文字数の上限を超えて省いたノードの数は omitted で返す（深さの上限で省いた分は本文に示す） */
export type RenderedTree = { text: string; omitted: number };

type Visit = { node: WorkflowyNode; level: number };

export class Outline {
	readonly roots: WorkflowyNode[];
	readonly #byId = new Map<string, WorkflowyNode>();
	readonly #children = new Map<string, WorkflowyNode[]>();

	/**
	 * ノードの一覧から木を組み立てる
	 *
	 * 親が一覧に無いノードは、見落としを防ぐため最上位として扱う。
	 * ID の重複や親子関係の循環があると一部のノードが黙って消えるため、エラーにする。
	 */
	constructor(nodes: readonly WorkflowyNode[]) {
		for (const node of nodes) {
			if (this.#byId.has(node.id)) {
				throw new Error(`アウトラインを組み立てられません: ID が重複しています（${node.id}）`);
			}
			this.#byId.set(node.id, node);
		}
		const roots: WorkflowyNode[] = [];
		for (const node of sortByPriority(nodes)) {
			if (node.parent_id == null || !this.#byId.has(node.parent_id)) {
				roots.push(node);
				continue;
			}
			const siblings = this.#children.get(node.parent_id);
			if (siblings) {
				siblings.push(node);
			} else {
				this.#children.set(node.parent_id, [node]);
			}
		}
		this.roots = roots;

		let visited = 0;
		for (const _visit of this.#walk(roots)) {
			visited++;
		}
		if (visited !== nodes.length) {
			throw new Error("アウトラインを組み立てられません: ノードの親子関係が循環しています");
		}
	}

	/** 直下のノード */
	children(id: string): readonly WorkflowyNode[] {
		return this.#children.get(id) ?? [];
	}

	/** 完全な ID か短縮 ID でノードを探す。見つからない場合と、1つに決まらない場合はエラーにする */
	find(id: string): WorkflowyNode {
		const exact = this.#byId.get(id);
		if (exact) {
			return exact;
		}
		const found = isShortId(id) ? [...this.#byId.values()].filter((node) => node.id.endsWith(`-${id}`)) : [];
		const [first] = found;
		if (!first) {
			throw new Error(`ノードが見つかりません: ${id}`);
		}
		if (found.length > 1) {
			throw new Error(`短縮 ID ${id} は複数のノードに一致します。完全な ID を指定してください`);
		}
		return first;
	}

	/** 空白で区切った語をすべて名前・メモ・リンク先の URL に含むノードを、画面の並び順で返す */
	search(query: string, { rootId, limit = Number.POSITIVE_INFINITY }: SearchOptions = {}): SearchResult {
		const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
		const matches: SearchMatch[] = [];
		let count = 0;
		for (const { node } of this.#walk(this.#startNodes(rootId))) {
			const text = searchText(node);
			if (!terms.every((term) => text.includes(term))) {
				continue;
			}
			count++;
			// 祖先をたどるのは、返す分だけにする
			if (matches.length < limit) {
				matches.push({ path: this.#ancestorNames(node), node });
			}
		}
		return { count, matches };
	}

	/** 字下げした箇条書きにする。各行の括弧内は短縮 ID */
	renderTree({ rootId, depth, maxChars }: RenderTreeOptions): RenderedTree {
		const blocks: string[] = [];
		let length = 0;
		let omitted = 0;
		for (const { node, level } of this.#walk(this.#startNodes(rootId), depth)) {
			if (omitted > 0) {
				omitted++;
				continue;
			}
			const hiddenChildren = depth === level + 1 ? this.children(node.id).length : 0;
			const block = renderNode(node, "  ".repeat(level), hiddenChildren);
			// 2件目からは、区切りの改行も数える
			length += block.length + (blocks.length > 0 ? 1 : 0);
			if (length > maxChars) {
				omitted++;
				continue;
			}
			blocks.push(block);
		}
		return { text: blocks.join("\n"), omitted };
	}

	#startNodes(rootId: string | undefined): readonly WorkflowyNode[] {
		return rootId === undefined ? this.roots : [this.find(rootId)];
	}

	/** 画面の並び順（深さ優先）でたどる。depth を渡すと、その深さまでで止める */
	*#walk(start: readonly WorkflowyNode[], depth = Number.POSITIVE_INFINITY): Generator<Visit> {
		const stack: Visit[] = start.toReversed().map((node) => ({ node, level: 0 }));
		for (let visit = stack.pop(); visit; visit = stack.pop()) {
			yield visit;
			const level = visit.level + 1;
			if (level < depth) {
				for (const node of this.children(visit.node.id).toReversed()) {
					stack.push({ node, level });
				}
			}
		}
	}

	#ancestorNames(node: WorkflowyNode): string[] {
		const names: string[] = [];
		let parent = node.parent_id == null ? undefined : this.#byId.get(node.parent_id);
		while (parent) {
			names.push(plainText(parent.name));
			parent = parent.parent_id == null ? undefined : this.#byId.get(parent.parent_id);
		}
		return names.reverse();
	}
}

/** 検索の対象にする文字列（名前・メモの本文とリンク先の URL）を小文字で返す */
function searchText(node: WorkflowyNode): string {
	const parts: string[] = [];
	for (const source of [node.name, node.note ?? ""]) {
		parts.push(plainText(source));
		for (const [, href] of source.matchAll(/<a\s[^>]*href="([^"]*)"/gi)) {
			parts.push(decodeEntities(href ?? ""));
		}
	}
	return parts.join("\n").toLowerCase();
}

function renderNode(node: WorkflowyNode, indent: string, hiddenChildren: number): string {
	const marker = node.completed ? "- [x] " : node.data?.layoutMode === "todo" ? "- [ ] " : "- ";
	const name = plainText(node.name).replaceAll("\n", `\n${indent}  `);
	let line = `${indent}${marker}${name} (${node.id.slice(-SHORT_ID_LENGTH)})`;
	const originId = node.data?.mirror?.origin_id;
	if (originId != null) {
		line += ` [ミラー元: ${originId}]`;
	}
	if (hiddenChildren > 0) {
		line += ` [子 ${hiddenChildren} 件を省略]`;
	}
	const noteLines = node.note ? plainText(node.note).split("\n").map((text) => `${indent}  > ${text}`) : [];
	return [line, ...noteLines].join("\n");
}
