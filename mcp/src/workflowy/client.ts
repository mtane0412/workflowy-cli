/**
 * WorkFlowy の公式 API（https://workflowy.com/api-reference/）の薄いクライアント
 *
 * 失敗したリクエストは、429（回数制限）を含めて自動で再試行しない。ノードを二重に追加しないため。
 * API の仕様は docs/workflowy-api.md にまとめてある。
 */
import { z } from "zod";
import { type LAYOUT_MODES, type WorkflowyNode, nodeSchema, sortByPriority } from "./node.ts";

const API_BASE_URL = "https://workflowy.com/api/v1";
const REQUEST_TIMEOUT_MS = 30_000;
/** エラーに含める応答の本文の上限。HTML のエラーページなどで長くなりすぎるのを防ぐ */
const MAX_ERROR_BODY_CHARS = 500;

type LayoutMode = (typeof LAYOUT_MODES)[number];

/** ノードの追加で送る項目 */
export type CreateNodeParams = {
	parent_id: string;
	name: string;
	note?: string;
	layoutMode?: LayoutMode;
	/** "top"・"bottom" か、0始まりの番号 */
	position?: "top" | "bottom" | number;
};

/** ノードの編集で送る項目。省略した項目は今の値を残す */
export type UpdateNodeParams = { name?: string; note?: string; layoutMode?: LayoutMode };

const nodeListSchema = z.object({ nodes: z.array(nodeSchema) });
const singleNodeSchema = z.object({ node: nodeSchema });
const errorBodySchema = z.object({ code: z.string().optional(), message: z.string().min(1) });

/** WorkFlowy API が成功以外のステータスコードを返したときのエラー */
export class WorkflowyApiError extends Error {
	constructor(
		readonly status: number,
		detail: string,
		/** 429 のときに回数制限が解除される時刻。分からない場合は undefined */
		readonly rateLimitReset?: Date,
	) {
		const reset = rateLimitReset ? `（リクエスト回数の制限は ${rateLimitReset.toISOString()} に解除されます）` : "";
		super(`WorkFlowy API がエラーを返しました (status=${status})${detail ? `: ${detail}` : ""}${reset}`);
		this.name = "WorkflowyApiError";
	}
}

export class WorkflowyClient {
	readonly #apiKey: string;

	constructor(apiKey: string) {
		this.#apiKey = apiKey;
	}

	/** ノードを1件取得する。id には完全な ID・短縮 ID・日付のキー（today など）を指定できる */
	async getNode(id: string): Promise<WorkflowyNode> {
		return parseResponse(singleNodeSchema, await this.#send("GET", nodePath(id))).node;
	}

	/** 直下のノードを画面の並び順で返す。parentId を省略すると最上位を返す */
	async listNodes(parentId?: string): Promise<WorkflowyNode[]> {
		const query = parentId === undefined ? "" : `?${new URLSearchParams({ parent_id: parentId })}`;
		return sortByPriority(parseResponse(nodeListSchema, await this.#send("GET", `/nodes${query}`)).nodes);
	}

	/** 全ノードを取得する。アカウントごとに1分に1回しか呼べない */
	async exportNodes(): Promise<WorkflowyNode[]> {
		return parseResponse(nodeListSchema, await this.#send("GET", "/nodes-export")).nodes;
	}

	/** 追加先に使えるターゲット（inbox・自分で定義したショートカット）の一覧 */
	listTargets(): Promise<unknown> {
		return this.#send("GET", "/targets");
	}

	createNode(params: CreateNodeParams): Promise<unknown> {
		return this.#send("POST", "/nodes", params);
	}

	updateNode(id: string, params: UpdateNodeParams): Promise<unknown> {
		return this.#send("POST", nodePath(id), params);
	}

	setCompleted(id: string, completed: boolean): Promise<unknown> {
		return this.#send("POST", `${nodePath(id)}/${completed ? "complete" : "uncomplete"}`);
	}

	/** ノードを子孫ごと完全に削除する。取り消せない */
	deleteNode(id: string): Promise<unknown> {
		return this.#send("DELETE", nodePath(id));
	}

	async #send(method: string, path: string, body?: object): Promise<unknown> {
		const headers = new Headers({ Authorization: `Bearer ${this.#apiKey}`, Accept: "application/json" });
		if (body) {
			headers.set("Content-Type", "application/json");
		}
		const response = await fetch(`${API_BASE_URL}${path}`, {
			method,
			headers,
			body: body ? JSON.stringify(body) : null,
			// 転送先に API キーを送らないよう、転送には従わない
			redirect: "manual",
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		});
		const text = await response.text();
		if (!response.ok) {
			throw toApiError(response, text);
		}
		try {
			return JSON.parse(text);
		} catch (error) {
			throw new Error(`WorkFlowy API の応答が JSON ではありません (status=${response.status})`, { cause: error });
		}
	}
}

function nodePath(id: string): string {
	return `/nodes/${encodeURIComponent(id)}`;
}

function parseResponse<T>(schema: z.ZodType<T>, body: unknown): T {
	const result = schema.safeParse(body);
	if (!result.success) {
		// ノートの中身を含めないよう、場所だけを示す
		const paths = result.error.issues.slice(0, 3).map((issue) => issue.path.join(".") || "(全体)");
		throw new Error(`WorkFlowy API の応答の形が想定と異なります: ${paths.join(", ")}`);
	}
	return result.data;
}

function toApiError(response: Response, text: string): WorkflowyApiError {
	const resetSeconds = Number(response.headers.get("X-RateLimit-Reset"));
	const reset = response.status === 429 && resetSeconds > 0 ? new Date(resetSeconds * 1000) : undefined;
	return new WorkflowyApiError(response.status, describeErrorBody(text), reset);
}

/** 公式ドキュメントにある {code, message} の形なら読みやすくし、それ以外は本文をそのまま使う */
function describeErrorBody(text: string): string {
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		// JSON ではないエラーの本文も、原因が分かるようにそのまま示す
		return text.trim().slice(0, MAX_ERROR_BODY_CHARS);
	}
	const parsed = errorBodySchema.safeParse(body);
	if (!parsed.success) {
		return text.trim().slice(0, MAX_ERROR_BODY_CHARS);
	}
	return parsed.data.code ? `${parsed.data.code}: ${parsed.data.message}` : parsed.data.message;
}
