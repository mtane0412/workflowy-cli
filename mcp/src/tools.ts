/**
 * MCP のツールの定義
 *
 * 入力の検証と説明だけを持ち、処理は WorkflowyStore（Durable Object）に任せる。
 */
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { StoreResult, WorkflowyStore } from "./store.ts";
import { LAYOUT_MODES } from "./workflowy/node.ts";

const DEFAULT_SEARCH_LIMIT = 50;
const MAX_SEARCH_LIMIT = 200;
const DEFAULT_TREE_DEPTH = 3;
const MAX_TREE_DEPTH = 100;

const READ_ONLY = { readOnlyHint: true, openWorldHint: false };
/** 追加するだけで、今ある内容を変えない */
const ADDITIVE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
/** 今ある内容を書き換える。同じ内容で繰り返しても結果は変わらない */
const OVERWRITING = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };
/** 完了の切り替え。元に戻せる */
const REVERSIBLE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const DELETING = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };

const PARENT_VALUES =
	"ノードの ID・短縮 ID・WorkFlowy の URL、inbox・today・tomorrow・next_week・calendar、日付（2026・2026-01・2026-01-15）、自分で定義したショートカット、None（最上位）";

const nodeRef = z.string().min(1).describe("対象のノードの ID・短縮 ID（12文字）・WorkFlowy の URL");
const parentRef = z.string().min(1);
const nonBlank = z.string().refine((value) => value.trim() !== "", "空にはできません");
const layout = z.enum(LAYOUT_MODES).describe("表示形式");

/** 全件取得を使うツールの説明に付ける注意 */
const EXPORT_NOTE =
	"全件取得の結果を60秒間使い回すため、直前の変更が含まれないことがあります（その場合は結果に示します）。最新の状態は list_nodes・get_node で確かめてください。";

/** ツールを登録した MCP サーバーを作る。リクエストごとに呼ぶ */
export function createServer(store: DurableObjectStub<WorkflowyStore>): McpServer {
	const server = new McpServer({ name: "workflowy", version: "1.0.0" });

	server.registerTool(
		"list_nodes",
		{
			title: "直下の一覧",
			description: "指定した親の直下のノードを、画面の並び順で返します。",
			inputSchema: z.object({ parent: parentRef.optional().describe(`親（省略時は最上位）: ${PARENT_VALUES}`) }),
			annotations: READ_ONLY,
		},
		async ({ parent }) => toToolResult(await store.list(parent === undefined ? {} : { parent })),
	);

	server.registerTool(
		"get_node",
		{
			title: "1件取得",
			description: "ノードを1件返します。子は含みません。",
			inputSchema: z.object({ node: z.string().min(1).describe("ノードの ID・短縮 ID・WorkFlowy の URL、または today・2026-01-15 などの日付") }),
			annotations: READ_ONLY,
		},
		async ({ node }) => toToolResult(await store.get(node)),
	);

	server.registerTool(
		"list_targets",
		{
			title: "追加先の一覧",
			description: "追加先に使えるターゲット（inbox・自分で定義したショートカット）を返します。",
			annotations: READ_ONLY,
		},
		async () => toToolResult(await store.listTargets()),
	);

	server.registerTool(
		"search_nodes",
		{
			title: "検索",
			description: `空白で区切った語をすべて名前・メモ・リンク先の URL に含むノードを、祖先の名前（path）と一緒に返します。大文字と小文字は区別しません。${EXPORT_NOTE}`,
			inputSchema: z.object({
				query: nonBlank.describe("検索語"),
				parent: parentRef.optional().describe(`このノードと子孫だけを探す（省略時は全体）: ${PARENT_VALUES}`),
				limit: z.number().int().min(1).max(MAX_SEARCH_LIMIT).default(DEFAULT_SEARCH_LIMIT).describe("返す件数の上限"),
			}),
			annotations: READ_ONLY,
		},
		async ({ query, parent, limit }) => toToolResult(await store.search({ query, limit, ...(parent === undefined ? {} : { parent }) })),
	);

	server.registerTool(
		"get_tree",
		{
			title: "ツリー表示",
			description: `ノードと子孫を、字下げした箇条書きで返します。括弧内は短縮 ID で、ほかのツールの指定に使えます。${EXPORT_NOTE}`,
			inputSchema: z.object({
				parent: parentRef.optional().describe(`起点（省略時は全体）: ${PARENT_VALUES}`),
				depth: z.number().int().min(1).max(MAX_TREE_DEPTH).default(DEFAULT_TREE_DEPTH).describe("表示する深さ（1なら起点だけ）"),
			}),
			annotations: READ_ONLY,
		},
		async ({ parent, depth }) => toToolResult(await store.tree({ depth, ...(parent === undefined ? {} : { parent }) })),
	);

	server.registerTool(
		"create_node",
		{
			title: "追加",
			description: "ノードを追加し、追加したノードの ID を返します。失敗しても自動では再試行しません。",
			inputSchema: z.object({
				parent: parentRef.describe(`追加先: ${PARENT_VALUES}`),
				name: nonBlank.describe(
					"内容。Markdown（**太字**・[リンク](URL)・「# 」見出し・「- [ ] 」ToDo など）が使えます。空行（改行2つ）で区切ると、1行目が親、2行目以降がその子になります。改行1つは空白になります",
				),
				note: z.string().optional().describe("メモ"),
				layout: layout.optional(),
				position: z
					.union([z.enum(["top", "bottom"]), z.number().int().min(0)])
					.optional()
					.describe("追加する位置: top（既定）・bottom・0始まりの番号"),
			}),
			annotations: ADDITIVE,
		},
		async ({ parent, name, note, layout, position }) =>
			toToolResult(
				await store.create({
					parent_id: parent,
					name,
					...(note === undefined ? {} : { note }),
					...(layout === undefined ? {} : { layoutMode: layout }),
					...(position === undefined ? {} : { position }),
				}),
			),
	);

	server.registerTool(
		"update_node",
		{
			title: "編集",
			description: "ノードの内容・メモ・表示形式のうち、指定した項目だけを書き換えます。元の内容は残りません。",
			inputSchema: z
				.object({
					node: nodeRef,
					name: nonBlank.optional().describe("新しい内容。追加と違い、使えるのは HTML タグ（<b> <i> <s> <code> <a href>）です"),
					note: z.string().optional().describe("新しいメモ。空文字列でメモを空にします"),
					layout: layout.optional(),
				})
				.refine(
					({ name, note, layout }) => name !== undefined || note !== undefined || layout !== undefined,
					"name・note・layout のうち、書き換える項目を指定してください",
				),
			annotations: OVERWRITING,
		},
		async ({ node, name, note, layout }) =>
			toToolResult(
				await store.update(node, {
					...(name === undefined ? {} : { name }),
					...(note === undefined ? {} : { note }),
					...(layout === undefined ? {} : { layoutMode: layout }),
				}),
			),
	);

	server.registerTool(
		"complete_node",
		{ title: "完了", description: "ノードを完了にします。", inputSchema: z.object({ node: nodeRef }), annotations: REVERSIBLE },
		async ({ node }) => toToolResult(await store.setCompleted(node, true)),
	);

	server.registerTool(
		"uncomplete_node",
		{ title: "完了の取り消し", description: "ノードの完了を取り消します。", inputSchema: z.object({ node: nodeRef }), annotations: REVERSIBLE },
		async ({ node }) => toToolResult(await store.setCompleted(node, false)),
	);

	server.registerTool(
		"delete_node",
		{
			title: "削除",
			description:
				"ノードを子孫ごと完全に削除します。取り消せません。必ず2回に分けて呼びます。1回目は confirmation_token を付けずに呼ぶと、削除せずに、消える項目・直下の子の数・子の名前・confirmation_token を返します。その内容をユーザーに見せ、削除してよいかを尋ね、了承を得てから、同じ node と confirmation_token で2回目を呼びます。ユーザーの了承なしに2回目を呼んではいけません。",
			inputSchema: z.object({
				node: nodeRef,
				confirmation_token: z.string().min(1).optional().describe("1回目の呼び出しが返した確認用の値（5分間・1回だけ有効）"),
			}),
			annotations: DELETING,
		},
		async ({ node, confirmation_token }) => toToolResult(await store.delete(node, confirmation_token)),
	);

	return server;
}

function toToolResult(result: StoreResult) {
	const text = result.ok ? result.text : `エラー: ${result.message}`;
	return { content: [{ type: "text" as const, text }], isError: !result.ok };
}
