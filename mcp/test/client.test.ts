/** WorkFlowy API のクライアントのテスト */
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkflowyClient } from "../src/workflowy/client.ts";
import { API, GYUNYU_ID, KAIMONO_ID, SHIGOTO_ID, fakeFetch, sampleNodes } from "./helpers.ts";

const client = new WorkflowyClient("test-key");

afterEach(() => vi.restoreAllMocks());

describe("WorkflowyClient", () => {
	it("API キーを付けて直下の一覧を取得し、priority の順に並べる", async () => {
		const sent = fakeFetch({ [`GET ${API}/nodes`]: () => Response.json({ nodes: sampleNodes().filter((n) => !n.parent_id) }) });

		const nodes = await client.listNodes("inbox");

		expect(nodes.map((n) => n.id)).toEqual([KAIMONO_ID, SHIGOTO_ID]);
		expect(sent[0]?.url).toBe(`${API}/nodes?parent_id=inbox`);
		expect(sent[0]?.headers.get("Authorization")).toBe("Bearer test-key");
	});

	it("API が返した未知の項目も残す", async () => {
		fakeFetch({
			[`GET ${API}/nodes/${GYUNYU_ID}`]: () =>
				Response.json({ node: { id: GYUNYU_ID, name: "牛乳", priority: 1, createdAt: 1767000000 } }),
		});
		expect(await client.getNode(GYUNYU_ID)).toMatchObject({ createdAt: 1767000000 });
	});

	it.each([
		["message の形", { code: "invalid_credentials", message: "無効なキー" }, "invalid_credentials: 無効なキー"],
		["それ以外の形", { errors: "Invalid Credentials" }, "Invalid Credentials"],
	])("エラーの応答（%s）を、ステータスと説明つきのエラーにする", async (_label, body, expected) => {
		fakeFetch({ [`GET ${API}/targets`]: () => Response.json(body, { status: 401 }) });
		await expect(client.listTargets()).rejects.toThrow(expected);
		await expect(client.listTargets()).rejects.toThrow("status=401");
	});

	it("長すぎるエラーの説明は切り詰める", async () => {
		fakeFetch({ [`GET ${API}/targets`]: () => Response.json({ message: "長".repeat(10_000) }, { status: 400 }) });
		const error: Error = await client.listTargets().then(() => new Error("成功した"), (e) => e);
		expect(error.message).toContain("status=400");
		expect(error.message.length).toBeLessThan(600);
	});

	it("回数制限のエラーには、解除される時刻を含める", async () => {
		fakeFetch({
			[`GET ${API}/nodes-export`]: () =>
				new Response("{}", { status: 429, headers: { "X-RateLimit-Reset": "1795098580" } }),
		});
		await expect(client.exportNodes()).rejects.toThrow(new Date(1795098580 * 1000).toISOString());
	});

	it("書き込みに失敗しても再試行しない", async () => {
		const sent = fakeFetch({ [`POST ${API}/nodes`]: () => new Response("busy", { status: 503 }) });
		await expect(client.createNode({ parent_id: "inbox", name: "牛乳" })).rejects.toThrow("status=503");
		expect(sent).toHaveLength(1);
	});

	it("API キーを別の場所へ送らないよう、転送には従わずエラーにする", async () => {
		const sent = fakeFetch({
			[`GET ${API}/targets`]: () => new Response(null, { status: 302, headers: { Location: "https://example.com/" } }),
		});
		await expect(client.listTargets()).rejects.toThrow("status=302");
		expect(sent[0]?.redirect).toBe("manual");
	});

	it("想定と違う形の応答はエラーにする", async () => {
		fakeFetch({ [`GET ${API}/nodes`]: () => Response.json({ items: [] }) });
		await expect(client.listNodes()).rejects.toThrow("想定と異なります");
	});
});
