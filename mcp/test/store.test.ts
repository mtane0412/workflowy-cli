/** 全件取得の一時保存・削除の確認・WorkFlowy の操作をまとめる Durable Object のテスト */
import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type StoreResult, WorkflowyStore } from "../src/store.ts";
import { API, GYUNYU_ID, KAIMONO_ID, SHIGOTO_ID, TAMAGO_ID, type FakeRoute, fakeFetch, node, sampleNodes } from "./helpers.ts";

const ONE_MINUTE_MS = 60_000;

let store: DurableObjectStub<WorkflowyStore>;

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
	const namespace = env.WORKFLOWY_STORE as DurableObjectNamespace<WorkflowyStore>;
	// テストごとに別のインスタンスを使い、保存した状態が混ざらないようにする
	store = namespace.getByName(crypto.randomUUID());
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

function advance(ms: number) {
	vi.setSystemTime(Date.now() + ms);
}

function textOf(result: StoreResult): string {
	if (!result.ok) {
		throw new Error(`成功するはずの操作が失敗しました: ${result.message}`);
	}
	return result.text;
}

function jsonOf(result: StoreResult) {
	return JSON.parse(textOf(result));
}

function messageOf(result: StoreResult): string {
	if (result.ok) {
		throw new Error(`失敗するはずの操作が成功しました: ${result.text}`);
	}
	return result.message;
}

const exportRoute: Record<string, FakeRoute> = {
	[`GET ${API}/nodes-export`]: () => Response.json({ nodes: sampleNodes() }),
};

describe("検索とツリー", () => {
	it("60秒以内なら、続けて検索してもツリーを表示しても全件取得は1回だけ", async () => {
		const sent = fakeFetch(exportRoute);

		const first = jsonOf(await store.search({ query: "牛乳", limit: 10 }));
		advance(ONE_MINUTE_MS - 1);
		const tree = textOf(await store.tree({ parent: KAIMONO_ID, depth: 3 }));

		expect(first).toMatchObject({ count: 1, changed_since_fetch: false, matches: [{ path: ["買い物"], node: { id: GYUNYU_ID } }] });
		expect(tree).toContain("- 買い物 (aaaaaaaaaaaa)\n  - 牛乳を買う (bbbbbbbbbbbb)");
		expect(tree).toContain(first.fetched_at);
		expect(sent).toHaveLength(1);
	});

	it("60秒を過ぎたら取得し直す", async () => {
		const sent = fakeFetch(exportRoute);
		await store.search({ query: "牛乳", limit: 10 });
		advance(ONE_MINUTE_MS);
		await store.search({ query: "牛乳", limit: 10 });
		expect(sent).toHaveLength(2);
	});

	it("同時に検索しても全件取得は1回にまとめる", async () => {
		const sent = fakeFetch(exportRoute);
		const results = await Promise.all([1, 2, 3].map(() => store.search({ query: "卵", limit: 10 })));
		expect(results.map((r) => jsonOf(r).count)).toEqual([1, 1, 1]);
		expect(sent).toHaveLength(1);
	});

	it("Durable Object がメモリから消えても、保存した結果を使う", async () => {
		const sent = fakeFetch(exportRoute);
		await store.search({ query: "牛乳", limit: 10 });
		// 同じ保存領域から新しいインスタンスを作り、メモリから消えて作り直された状態を再現する
		const result = await runInDurableObject(store, (_instance, state) =>
			new WorkflowyStore(state, env).search({ query: "卵", limit: 10 }),
		);
		expect(jsonOf(result).count).toBe(1);
		expect(sent).toHaveLength(1);
	});

	it("1行の上限を超える大きさの全件取得も保存できる", async () => {
		// 絵文字を1文字ずらして並べ、分割の境目が文字の途中に来るようにする
		const longNote = `あ${"🥛".repeat(2_000_000)}`;
		const sent = fakeFetch({
			[`GET ${API}/nodes-export`]: () => Response.json({ nodes: [node({ id: SHIGOTO_ID, name: "議事録", note: longNote }), node({ id: GYUNYU_ID, name: "牛乳" })] }),
		});
		await store.search({ query: "牛乳", limit: 10 });
		expect(jsonOf(await store.search({ query: "牛乳", limit: 10 })).count).toBe(1);
		expect(jsonOf(await store.search({ query: longNote, limit: 0 })).count).toBe(1);
		expect(sent).toHaveLength(1);
	});

	it("全件取得の件数と大きさをログに残し、ノートの中身は出さない", async () => {
		fakeFetch(exportRoute);
		const log = vi.spyOn(console, "log").mockImplementation(() => {});

		await store.search({ query: "牛乳", limit: 10 });

		const storedBytes = new TextEncoder().encode(JSON.stringify(sampleNodes())).length;
		expect(log.mock.calls).toEqual([[JSON.stringify({ event: "export_fetched", node_count: 4, stored_bytes: storedBytes })]]);
	});

	it("期限が来たら、保存したノートの中身を消す", async () => {
		fakeFetch(exportRoute);
		await store.search({ query: "牛乳", limit: 10 });
		advance(ONE_MINUTE_MS);
		await runDurableObjectAlarm(store);
		const rows = await runInDurableObject(store, (_instance, state) =>
			state.storage.sql.exec("SELECT COUNT(*) AS count FROM export_chunks").one(),
		);
		expect(rows.count).toBe(0);
	});

	it("取得したあとに書き込んだ場合は、結果に直前の変更が含まれないことを示す", async () => {
		fakeFetch({ ...exportRoute, [`POST ${API}/nodes`]: () => Response.json({ item_id: "new" }) });
		await store.search({ query: "牛乳", limit: 10 });
		advance(1000);
		await store.create({ parent_id: "inbox", name: "バターを買う" });

		expect(jsonOf(await store.search({ query: "バター", limit: 10 }))).toMatchObject({ count: 0, changed_since_fetch: true });
		expect(textOf(await store.tree({ depth: 1 }))).toContain("直前の変更は含まれていません");
	});

	it("回数制限に当たったら、古い結果で代用せずエラーを返す", async () => {
		let limited = false;
		fakeFetch({
			[`GET ${API}/nodes-export`]: () => (limited ? new Response("{}", { status: 429 }) : Response.json({ nodes: sampleNodes() })),
		});
		await store.search({ query: "牛乳", limit: 10 });
		limited = true;
		advance(ONE_MINUTE_MS);
		expect(messageOf(await store.search({ query: "牛乳", limit: 10 }))).toContain("status=429");
	});

	it("件数の上限を超えた一致は省き、全体の件数と省いた件数を返す", async () => {
		fakeFetch(exportRoute);
		const result = jsonOf(await store.search({ query: "買", limit: 1 }));
		expect(result).toMatchObject({ count: 3, omitted: 2 });
		expect(result.matches).toHaveLength(1);
	});

	it("inbox などの起点は、直下のノードの親から特定する", async () => {
		fakeFetch({
			...exportRoute,
			[`GET ${API}/nodes`]: () => Response.json({ nodes: sampleNodes().filter((n) => n.parent_id === KAIMONO_ID) }),
		});
		expect(jsonOf(await store.search({ query: "買", parent: "inbox", limit: 10 })).count).toBe(3);
	});

	it("起点を特定できないときは、1分に1回の全件取得を使わない", async () => {
		const sent = fakeFetch({ ...exportRoute, [`GET ${API}/nodes`]: () => Response.json({ nodes: [] }) });
		expect(messageOf(await store.tree({ parent: "inbox", depth: 1 }))).toContain("inbox");
		expect(sent.filter((r) => r.url.endsWith("nodes-export"))).toHaveLength(0);
	});
});

describe("一覧・取得", () => {
	it("大きすぎる一覧は途中で切り、省いた件数を返す", async () => {
		const nodes = Array.from({ length: 30 }, (_, i) =>
			node({ id: `00000000-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`, name: "長文".repeat(5000), priority: i }),
		);
		fakeFetch({ [`GET ${API}/nodes`]: () => Response.json({ nodes }) });
		const text = textOf(await store.list({}));
		expect(text.length).toBeLessThan(150_000);
		const result = JSON.parse(text);
		expect(result.nodes.length + result.omitted).toBe(30);
		expect(result.omitted).toBeGreaterThan(0);
	});

	it("URL を短縮 ID に直して1件取得する", async () => {
		fakeFetch({ [`GET ${API}/nodes/aaaaaaaaaaaa`]: () => Response.json({ node: node({ id: KAIMONO_ID, name: "買い物" }) }) });
		expect(jsonOf(await store.get("https://workflowy.com/#/aaaaaaaaaaaa"))).toMatchObject({ node: { name: "買い物" } });
	});
});

describe("編集・完了", () => {
	it("短縮 ID を完全な ID に直してから、指定した項目だけを送る", async () => {
		const sent = fakeFetch({
			[`GET ${API}/nodes/aaaaaaaaaaaa`]: () => Response.json({ node: node({ id: KAIMONO_ID, name: "買い物" }) }),
			[`POST ${API}/nodes/${KAIMONO_ID}`]: () => Response.json({ status: "ok" }),
		});
		await store.update("aaaaaaaaaaaa", { note: "" });
		expect(JSON.parse(sent[1]?.body ?? "")).toEqual({ note: "" });
	});

	it("完了と完了の取り消しを送る", async () => {
		const sent = fakeFetch({
			[`POST ${API}/nodes/${GYUNYU_ID}/complete`]: () => Response.json({ status: "ok" }),
			[`POST ${API}/nodes/${GYUNYU_ID}/uncomplete`]: () => Response.json({ status: "ok" }),
		});
		await store.setCompleted(GYUNYU_ID, true);
		await store.setCompleted(GYUNYU_ID, false);
		expect(sent).toHaveLength(2);
	});

	it("today など、指すノードが変わる指定での編集は断る", async () => {
		const sent = fakeFetch({});
		expect(messageOf(await store.update("today", { name: "上書き" }))).toContain("ID か URL");
		expect(sent).toHaveLength(0);
	});
});

describe("削除", () => {
	let children: ReturnType<typeof node>[];
	let deleted: string[];

	beforeEach(() => {
		children = sampleNodes().filter((n) => n.parent_id === KAIMONO_ID);
		deleted = [];
		fakeFetch({
			[`GET ${API}/nodes/${KAIMONO_ID}`]: () => Response.json({ node: node({ id: KAIMONO_ID, name: "買い物" }) }),
			[`GET ${API}/nodes/${SHIGOTO_ID}`]: () => Response.json({ node: node({ id: SHIGOTO_ID, name: "仕事" }) }),
			[`GET ${API}/nodes`]: (request) =>
				Response.json({ nodes: new URL(request.url).searchParams.get("parent_id") === KAIMONO_ID ? children : [] }),
			[`DELETE ${API}/nodes/${KAIMONO_ID}`]: () => {
				deleted.push(KAIMONO_ID);
				return Response.json({ status: "ok" });
			},
		});
	});

	it("1回目は消さずに、消える項目・子の数・子の名前・確認用の値を返す", async () => {
		const preview = jsonOf(await store.delete(KAIMONO_ID));
		expect(preview).toMatchObject({
			deleted: false,
			target: { id: KAIMONO_ID, name: "買い物" },
			mirror_only: false,
			children_count: 2,
			children_preview: ["牛乳を買う", "卵を買う"],
		});
		expect(preview.confirmation_token).toMatch(/^[0-9a-f]{32}$/);
		expect(deleted).toEqual([]);
	});

	it("確認用の値を付けた2回目で消す", async () => {
		const { confirmation_token } = jsonOf(await store.delete(KAIMONO_ID));
		expect(jsonOf(await store.delete(KAIMONO_ID, confirmation_token))).toMatchObject({ deleted: true, target: { name: "買い物" } });
		expect(deleted).toEqual([KAIMONO_ID]);
	});

	it("確認用の値は1回しか使えない", async () => {
		const { confirmation_token } = jsonOf(await store.delete(KAIMONO_ID));
		await Promise.all([store.delete(KAIMONO_ID, confirmation_token), store.delete(KAIMONO_ID, confirmation_token)]);
		expect(deleted).toEqual([KAIMONO_ID]);
	});

	it("でたらめな値・期限切れの値・別の項目の値では消さない", async () => {
		expect(messageOf(await store.delete(KAIMONO_ID, "0".repeat(32)))).toContain("確認用の値");

		const other = jsonOf(await store.delete(SHIGOTO_ID));
		expect(messageOf(await store.delete(KAIMONO_ID, other.confirmation_token))).toContain("確認用の値");

		const expired = jsonOf(await store.delete(KAIMONO_ID));
		advance(5 * ONE_MINUTE_MS);
		expect(messageOf(await store.delete(KAIMONO_ID, expired.confirmation_token))).toContain("確認用の値");
		expect(deleted).toEqual([]);
	});

	it("確認のあとに子が変わっていたら消さず、新しい内容と値を返す", async () => {
		const first = jsonOf(await store.delete(KAIMONO_ID));
		children = [...children, node({ id: "55555555-5555-4555-8555-eeeeeeeeeeee", name: "大事なメモ", priority: 300 })];

		const second = jsonOf(await store.delete(KAIMONO_ID, first.confirmation_token));

		expect(second).toMatchObject({ deleted: false, children_count: 3 });
		expect(second.message).toContain("変わった");
		expect(second.confirmation_token).not.toBe(first.confirmation_token);
		expect(deleted).toEqual([]);
	});

	it("削除の直前の確認中に編集が届いても、確認していない内容を消さない", async () => {
		const events: string[] = [];
		let name = "買い物";
		const { promise: updateRequested, resolve: notifyUpdate } = Promise.withResolvers<void>();
		fakeFetch({
			[`GET ${API}/nodes/${KAIMONO_ID}`]: () => Response.json({ node: node({ id: KAIMONO_ID, name }) }),
			[`GET ${API}/nodes`]: async () => {
				// 編集が割り込めるだけの時間を作る。割り込まれなければ、少し待って先へ進む
				await Promise.race([updateRequested, new Promise((resolve) => setTimeout(resolve, 50))]);
				return Response.json({ nodes: [] });
			},
			[`POST ${API}/nodes/${KAIMONO_ID}`]: () => {
				name = "大事な買い物";
				events.push("編集");
				notifyUpdate();
				return Response.json({ status: "ok" });
			},
			[`DELETE ${API}/nodes/${KAIMONO_ID}`]: () => {
				events.push(`削除: ${name}`);
				return Response.json({ status: "ok" });
			},
		});
		const { confirmation_token } = jsonOf(await store.delete(KAIMONO_ID));

		await Promise.all([store.delete(KAIMONO_ID, confirmation_token), store.update(KAIMONO_ID, { name: "大事な買い物" })]);

		expect(events).not.toContain("削除: 大事な買い物");
	});

	it("子が20件を超えたら、名前は20件までにして全体の数を示す", async () => {
		children = Array.from({ length: 25 }, (_, i) =>
			node({ id: `00000000-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`, name: `子${i}`, priority: i }),
		);
		const preview = jsonOf(await store.delete(KAIMONO_ID));
		expect(preview.children_count).toBe(25);
		expect(preview.children_preview).toHaveLength(20);
	});

	it("ミラーは、ミラーだけが消えることを示す", async () => {
		fakeFetch({
			[`GET ${API}/nodes/${TAMAGO_ID}`]: () =>
				Response.json({ node: node({ id: TAMAGO_ID, name: "写し", data: { mirror: { origin_id: KAIMONO_ID } } }) }),
		});
		expect(jsonOf(await store.delete(TAMAGO_ID))).toMatchObject({ mirror_only: true, children_count: 0 });
	});

	it("today など、指すノードが変わる指定では消せない", async () => {
		expect(messageOf(await store.delete("today"))).toContain("ID か URL");
	});
});
