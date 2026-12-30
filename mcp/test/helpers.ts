/**
 * テスト共通の偽の外部サービスとデータ
 *
 * WorkFlowy・GitHub・claude.ai への通信は、グローバルの fetch を差し替えて再現する。
 */
import { vi } from "vitest";

export const KAIMONO_ID = "11111111-1111-4111-8111-aaaaaaaaaaaa";
export const GYUNYU_ID = "22222222-2222-4222-8222-bbbbbbbbbbbb";
export const TAMAGO_ID = "33333333-3333-4333-8333-cccccccccccc";
export const SHIGOTO_ID = "44444444-4444-4444-8444-dddddddddddd";

/** WorkFlowy のノードを作る。指定しない項目は、よくある値で埋める */
export function node(overrides: Record<string, unknown> & { id: string; name: string }) {
	return { parent_id: null, note: null, priority: 0, completed: false, data: { layoutMode: "bullets" }, ...overrides };
}

/** 「買い物（牛乳・卵）」と「仕事」があるアウトライン。API と同じく順不同で並べる */
export function sampleNodes() {
	return [
		node({ id: TAMAGO_ID, name: "卵を買う", parent_id: KAIMONO_ID, priority: 200 }),
		node({ id: SHIGOTO_ID, name: "仕事", note: "見積もりの<b>予算</b>を確認", priority: 200 }),
		node({ id: GYUNYU_ID, name: "<b>牛乳</b>を買う", parent_id: KAIMONO_ID, priority: 100 }),
		node({ id: KAIMONO_ID, name: "買い物", priority: 100 }),
	];
}

export type FakeRoute = (request: Request, body: string) => Response | Promise<Response>;

/** 送られたリクエストの記録 */
export type SentRequest = { method: string; url: string; headers: Headers; body: string; redirect: string };

/**
 * グローバルの fetch を差し替え、「メソッド URL（クエリを除く）」に対応する応答を返す
 *
 * 用意していない宛先への通信は、気づけるようにエラーにする。
 */
export function fakeFetch(routes: Record<string, FakeRoute>): SentRequest[] {
	const sent: SentRequest[] = [];
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		const request = new Request(input as RequestInfo, init as RequestInit);
		const body = await request.text();
		sent.push({ method: request.method, url: request.url, headers: request.headers, body, redirect: request.redirect });
		const url = new URL(request.url);
		const route = routes[`${request.method} ${url.origin}${url.pathname}`];
		if (!route) {
			throw new Error(`テストで用意していない通信です: ${request.method} ${request.url}`);
		}
		return route(request, body);
	});
	return sent;
}

export const API = "https://workflowy.com/api/v1";
