/**
 * ログインから MCP のツールの呼び出しまでを、HTTP で通して確かめるテスト
 *
 * claude.ai と同じ手順（CIMD・PKCE）で接続する。GitHub と claude.ai の応答は偽物を使う。
 */
import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { API, type FakeRoute, KAIMONO_ID, type SentRequest, fakeFetch, node } from "./helpers.ts";

const ORIGIN = "https://workflowy-mcp.example.workers.dev";
const CLIENT_ID = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const OWNER_ID = 1001;
const CODE_VERIFIER = "test-code-verifier-that-is-long-enough-for-pkce-0123456789";

let sent: SentRequest[];
let githubUserId: number;
let routes: Record<string, FakeRoute>;

beforeEach(() => {
	githubUserId = OWNER_ID;
	routes = {
		"GET https://claude.ai/oauth/mcp-oauth-client-metadata": () =>
			Response.json({
				client_id: CLIENT_ID,
				client_name: "Claude",
				redirect_uris: [CALLBACK, "https://evil.example.com/callback"],
				token_endpoint_auth_method: "none",
			}),
		"POST https://github.com/login/oauth/access_token": () => Response.json({ access_token: "github-token-secret" }),
		"GET https://api.github.com/user": () => Response.json({ id: githubUserId, login: "someone" }),
		[`GET ${API}/nodes/${KAIMONO_ID}`]: () => Response.json({ node: node({ id: KAIMONO_ID, name: "買い物" }) }),
		[`GET ${API}/nodes`]: () => Response.json({ nodes: [] }),
		[`POST ${API}/nodes`]: () => Response.json({ item_id: "new" }),
	};
	sent = fakeFetch(routes);
});

afterEach(() => {
	vi.restoreAllMocks();
	env.ALLOWED_GITHUB_USER_ID = String(OWNER_ID);
});

function send(url: string, init?: RequestInit): Promise<Response> {
	return exports.default.fetch(new Request(url, { redirect: "manual", ...init }));
}

async function authorizeUrl(overrides: Record<string, string> = {}): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(CODE_VERIFIER));
	const params = new URLSearchParams({
		response_type: "code",
		client_id: CLIENT_ID,
		redirect_uri: CALLBACK,
		scope: "workflowy offline_access",
		state: "claude-state",
		code_challenge: new Uint8Array(digest).toBase64({ alphabet: "base64url", omitPadding: true }),
		code_challenge_method: "S256",
		resource: `${ORIGIN}/mcp`,
		...overrides,
	});
	return `${ORIGIN}/authorize?${params}`;
}

function cookiesOf(response: Response): string {
	return response.headers.getSetCookie().map((cookie) => cookie.split(";")[0]).join("; ");
}

/** 同意画面を開き、ボタンを押す */
async function answerConsent(decision: string): Promise<Response> {
	const page = await send(await authorizeUrl());
	const handle = /name="handle" value="([^"]+)"/.exec(await page.text())?.[1] ?? "";
	return send(`${ORIGIN}/authorize`, {
		method: "POST",
		headers: { Cookie: cookiesOf(page), Origin: ORIGIN },
		body: new URLSearchParams({ handle, decision }),
	});
}

/** 同意したあと、GitHub から戻ってくるところまで進める */
async function signIn(callbackQuery: Record<string, string> = { code: "github-code" }): Promise<Response> {
	const toGithub = await answerConsent("approve");
	const state = new URL(toGithub.headers.get("Location") ?? "").searchParams.get("state") ?? "";
	return send(`${ORIGIN}/callback?${new URLSearchParams({ ...callbackQuery, state })}`, { headers: { Cookie: cookiesOf(toGithub) } });
}

async function getAccessToken(): Promise<string> {
	const back = await signIn();
	const code = new URL(back.headers.get("Location") ?? "").searchParams.get("code") ?? "";
	const response = await send(`${ORIGIN}/oauth/token`, {
		method: "POST",
		body: new URLSearchParams({
			grant_type: "authorization_code",
			code,
			client_id: CLIENT_ID,
			redirect_uri: CALLBACK,
			code_verifier: CODE_VERIFIER,
			resource: `${ORIGIN}/mcp`,
		}),
	});
	const body = await response.json<{ access_token: string; refresh_token?: string }>();
	expect(body.refresh_token).toBeTruthy();
	return body.access_token;
}

function callMcp(token: string | undefined, method: string, params: object = {}, headers: Record<string, string> = {}): Promise<Response> {
	return send(`${ORIGIN}/mcp`, {
		method: "POST",
		headers: {
			// 実際の HTTP では必ず付くが、テストで作った Request には付かない
			Host: new URL(ORIGIN).host,
			"Content-Type": "application/json",
			Accept: "application/json, text/event-stream",
			"MCP-Protocol-Version": "2025-11-25",
			...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
			...headers,
		},
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
	});
}

/** JSON でも SSE でも、JSON-RPC の結果を取り出す */
async function resultOf(response: Response) {
	const text = await response.text();
	const json = text.startsWith("{") ? text : (/^data: (.+)$/m.exec(text)?.[1] ?? "");
	return JSON.parse(json).result;
}

describe("接続先の案内", () => {
	it("トークンが無ければ 401 を返し、認可の情報の場所を示す", async () => {
		const response = await callMcp(undefined, "tools/list");
		expect(response.status).toBe(401);
		expect(response.headers.get("WWW-Authenticate")).toContain(`${ORIGIN}/.well-known/oauth-protected-resource`);
	});

	it("claude.ai が必要とする情報を公開し、クライアントの自由な登録は公開しない", async () => {
		const resource = await (await send(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`)).json();
		expect(resource).toMatchObject({ resource: `${ORIGIN}/mcp`, authorization_servers: [ORIGIN] });

		const server = await (await send(`${ORIGIN}/.well-known/oauth-authorization-server`)).json<Record<string, unknown>>();
		expect(server).toMatchObject({ client_id_metadata_document_supported: true, code_challenge_methods_supported: ["S256"] });
		expect(server.token_endpoint_auth_methods_supported).toContain("none");
		expect(server.scopes_supported).toContain("offline_access");
		expect(server.registration_endpoint).toBeUndefined();
	});

	it("知らないパスは 404 にする", async () => {
		expect((await send(`${ORIGIN}/unknown`)).status).toBe(404);
	});
});

describe("ログイン", () => {
	it("同意画面に、接続元の名前とトークンの送り先を表示する", async () => {
		const page = await send(await authorizeUrl());
		const html = await page.text();
		expect(page.status).toBe(200);
		expect(html).toContain("Claude");
		expect(html).toContain("<strong>claude.ai</strong>");
		expect(html).toContain("30日");
		expect(page.headers.get("X-Frame-Options")).toBe("DENY");
	});

	it("接続元の名前に含まれる HTML を無害にする", async () => {
		routes["GET https://claude.ai/oauth/mcp-oauth-client-metadata"] = () =>
			Response.json({ client_id: CLIENT_ID, client_name: "<script>alert(1)</script>", redirect_uris: [CALLBACK], token_endpoint_auth_method: "none" });
		// 前のテストで取得したクライアント情報が使い回されないよう、別の ID にする
		const otherId = `${CLIENT_ID}-xss`;
		routes[`GET ${otherId}`] = () =>
			Response.json({ client_id: otherId, client_name: "<script>alert(1)</script>", redirect_uris: [CALLBACK], token_endpoint_auth_method: "none" });
		const html = await (await send(await authorizeUrl({ client_id: otherId }))).text();
		expect(html).not.toContain("<script>");
		expect(html).toContain("&#60;script&#62;");
	});

	it("claude.ai 以外へトークンを送る接続は、相手の情報を取得せずに断る", async () => {
		const response = await send(await authorizeUrl({ redirect_uri: "https://evil.example.com/callback" }));
		expect(response.status).toBe(400);
		expect(sent).toHaveLength(0);
	});

	it("同意すると、権限を求めずに GitHub のログインへ移る", async () => {
		const response = await answerConsent("approve");
		const location = new URL(response.headers.get("Location") ?? "");
		expect(location.origin + location.pathname).toBe("https://github.com/login/oauth/authorize");
		expect(location.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/callback`);
		expect(location.searchParams.get("scope")).toBeNull();
		expect(location.searchParams.get("code_challenge_method")).toBe("S256");
	});

	it("拒否すると、GitHub へ行かずに claude.ai へ戻る", async () => {
		const location = new URL((await answerConsent("deny")).headers.get("Location") ?? "");
		expect(location.origin).toBe("https://claude.ai");
		expect(location.searchParams.get("error")).toBe("access_denied");
	});

	it("別のブラウザから届いた GitHub の戻りは受け付けない", async () => {
		const toGithub = await answerConsent("approve");
		const state = new URL(toGithub.headers.get("Location") ?? "").searchParams.get("state") ?? "";
		expect((await send(`${ORIGIN}/callback?code=github-code&state=${state}`)).status).toBe(400);
	});

	it("GitHub で拒否されたら、claude.ai へ拒否として戻る", async () => {
		const location = new URL((await signIn({ error: "access_denied" })).headers.get("Location") ?? "");
		expect(location.searchParams.get("error")).toBe("access_denied");
	});

	it("GitHub がエラーを返したらログインさせず、GitHub の応答の中身も表示しない", async () => {
		routes["POST https://github.com/login/oauth/access_token"] = () => Response.json({ error: "bad_verification_code" });
		const response = await signIn();
		expect(response.status).toBe(502);
		expect(await response.text()).not.toContain("bad_verification_code");
	});

	it("本人なら claude.ai へ認可コードを返す", async () => {
		const location = new URL((await signIn()).headers.get("Location") ?? "");
		expect(location.origin + location.pathname).toBe(CALLBACK);
		expect(location.searchParams.get("code")).toBeTruthy();
		expect(location.searchParams.get("state")).toBe("claude-state");
	});

	it("本人以外の GitHub ユーザーは断り、認可コードを渡さない", async () => {
		githubUserId = 2002;
		const response = await signIn();
		expect(response.status).toBe(403);
		expect(response.headers.get("Location")).toBeNull();
	});

	it.each(["", "abc", "1001,2002", " 1001", "0"])("許可する ID の設定が正しくない（%j）ときは、本人も断る", async (setting) => {
		env.ALLOWED_GITHUB_USER_ID = setting;
		expect((await signIn()).status).toBe(403);
	});
});

describe("/mcp", () => {
	it("発行済みのトークンも、許可する ID を変えたらすぐ使えなくなる", async () => {
		const token = await getAccessToken();
		expect((await callMcp(token, "tools/list")).status).toBe(200);
		env.ALLOWED_GITHUB_USER_ID = "2002";
		expect((await callMcp(token, "tools/list")).status).toBe(403);
	});

	it("ほかのサイトを開いたブラウザからの呼び出しは断る", async () => {
		const response = await callMcp(await getAccessToken(), "tools/list", {}, { Origin: "https://evil.example.com" });
		expect(response.status).toBe(403);
	});

	it("設計どおりのツールを公開し、読むだけのツールと消すツールを区別する", async () => {
		const { tools } = await resultOf(await callMcp(await getAccessToken(), "tools/list"));
		const byName = new Map<string, { annotations: Record<string, boolean> }>(tools.map((tool: { name: string }) => [tool.name, tool]));
		expect([...byName.keys()].sort()).toEqual([
			"complete_node",
			"create_node",
			"delete_node",
			"get_node",
			"get_tree",
			"list_nodes",
			"list_targets",
			"search_nodes",
			"uncomplete_node",
			"update_node",
		]);
		expect(byName.get("search_nodes")?.annotations.readOnlyHint).toBe(true);
		expect(byName.get("create_node")?.annotations.destructiveHint).toBe(false);
		expect(byName.get("delete_node")?.annotations.destructiveHint).toBe(true);
	});

	it("ツールを呼ぶと WorkFlowy の結果を返す", async () => {
		const result = await resultOf(await callMcp(await getAccessToken(), "tools/call", { name: "get_node", arguments: { node: KAIMONO_ID } }));
		expect(result.isError).toBeFalsy();
		expect(JSON.parse(result.content[0].text).node.name).toBe("買い物");
	});

	it("追加では、指定した項目を API の名前に直して送る", async () => {
		const result = await resultOf(
			await callMcp(await getAccessToken(), "tools/call", {
				name: "create_node",
				arguments: { parent: "inbox", name: "牛乳を買う", layout: "todo", position: "bottom" },
			}),
		);
		expect(result).toMatchObject({ isError: false, content: [{ text: '{"item_id":"new"}' }] });
		const request = sent.find((r) => r.method === "POST" && r.url === `${API}/nodes`);
		expect(JSON.parse(request?.body ?? "")).toEqual({ parent_id: "inbox", name: "牛乳を買う", layoutMode: "todo", position: "bottom" });
	});

	it("確認用の値を付けない削除は、消さずに確認の内容を返す", async () => {
		const result = await resultOf(await callMcp(await getAccessToken(), "tools/call", { name: "delete_node", arguments: { node: KAIMONO_ID } }));
		expect(JSON.parse(result.content[0].text)).toMatchObject({ deleted: false, target: { name: "買い物" } });
		expect(sent.some((r) => r.method === "DELETE")).toBe(false);
	});

	it.each([
		["空の名前での追加", "create_node", { parent: "inbox", name: " " }],
		["書き換える項目の無い編集", "update_node", { node: KAIMONO_ID }],
		["空の名前への編集", "update_node", { node: KAIMONO_ID, name: "" }],
		["空の検索語", "search_nodes", { query: "　" }],
		["today への編集", "update_node", { node: "today", name: "上書き" }],
	])("%s はエラーにし、WorkFlowy へ送らない", async (_label, name, args) => {
		const token = await getAccessToken();
		const before = sent.length;
		const result = await resultOf(await callMcp(token, "tools/call", { name, arguments: args }));
		expect(result.isError).toBe(true);
		expect(sent).toHaveLength(before);
	});

	it("GitHub のトークンと WorkFlowy の API キーを、保存も出力もしない", async () => {
		const token = await getAccessToken();
		const { keys } = await env.OAUTH_KV.list();
		const stored = await Promise.all(keys.map(async ({ name }) => name + (await env.OAUTH_KV.get(name))));
		const listed = await (await callMcp(token, "tools/list")).text();
		for (const text of [...stored, listed]) {
			expect(text).not.toContain("github-token-secret");
			expect(text).not.toContain("test-workflowy-api-key");
		}
	});
});
