/**
 * WorkFlowy の操作をまとめる Durable Object
 *
 * 1個のインスタンスにすべての操作を集める理由:
 * - 全件取得はアカウントごとに1分に1回しか呼べないため、結果を共有し、同時の要求を1回にまとめる
 * - 削除の確認用の値を、確実に1回だけ使えるようにする
 * - 全件の解析と検索は、無料枠の Worker の CPU 時間（1回10ミリ秒）に収まらないことがある
 *
 * エラーは例外ではなく戻り値で返す。Durable Object の外へ投げた例外は、型と付加情報が失われるため。
 */
import { DurableObject } from "cloudflare:workers";
import { type CreateNodeParams, type UpdateNodeParams, WorkflowyApiError, WorkflowyClient } from "./workflowy/client.ts";
import { ROOT_TARGET, type WorkflowyNode, isCalendarKey, isFullId, isMirror, parseNodeRef, plainText } from "./workflowy/node.ts";
import { Outline } from "./workflowy/outline.ts";

/** 全件取得の結果を使い回す時間。API の制限（1分に1回）と同じにする */
const EXPORT_TTL_MS = 60_000;
/** 削除の確認用の値の有効期限 */
const CONFIRMATION_TTL_MS = 5 * 60_000;
/** 削除の確認で名前を示す直下の子の上限 */
const CHILDREN_PREVIEW_LIMIT = 20;
/** 結果の文字数の上限。claude.ai が受け取れる約15万文字に余裕を持たせる */
const MAX_RESULT_CHARS = 100_000;
/** 最後の安全弁。1件だけで長すぎる結果（巨大なメモなど）を、途中で切らずにエラーにする */
const MAX_RESPONSE_CHARS = 140_000;
/** 1行に保存するバイト数。1行の上限は8MB */
const EXPORT_CHUNK_BYTES = 1_000_000;
const LAST_WRITE_KEY = "last_write_at";

export type StoreResult = { ok: true; text: string } | { ok: false; message: string };

export type SearchParams = { query: string; parent?: string; limit: number };
export type TreeParams = { parent?: string; depth?: number };

type ExportMeta = {
	/** 取得を始めた時刻。これより後の変更は含まれないことがある */
	fetched_at: number;
	expires_at: number;
};
type LoadedExport = ExportMeta & { nodes: WorkflowyNode[] };

/** 利用者に見せるエラー。想定外の失敗（プログラムの誤りなど）と区別する */
class UserFacingError extends Error {}

export class WorkflowyStore extends DurableObject<Env> {
	readonly #client: WorkflowyClient;
	/** 進行中の全件取得。同時の要求を1回にまとめる */
	#pendingExport: Promise<LoadedExport> | undefined;
	/** 直前の書き込みの完了。書き込みを1つずつ順に行うために使う */
	#lastWrite: Promise<unknown> = Promise.resolve();

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.#client = new WorkflowyClient(env.WORKFLOWY_API_KEY);
		ctx.storage.sql.exec(`
			CREATE TABLE IF NOT EXISTS export_meta (
				id INTEGER PRIMARY KEY CHECK (id = 1),
				fetched_at INTEGER NOT NULL,
				expires_at INTEGER NOT NULL
			);
			CREATE TABLE IF NOT EXISTS export_chunks (position INTEGER PRIMARY KEY, body BLOB NOT NULL);
			CREATE TABLE IF NOT EXISTS delete_confirmations (
				token TEXT PRIMARY KEY,
				node_id TEXT NOT NULL,
				fingerprint TEXT NOT NULL,
				expires_at INTEGER NOT NULL
			);
		`);
	}

	/** 直下の一覧 */
	list({ parent }: { parent?: string }): Promise<StoreResult> {
		return this.#run(async () => {
			const nodes = await this.#client.listNodes(parent);
			const { items, omitted } = takeWithinLimit(nodes);
			return toJson({ nodes: items, omitted });
		});
	}

	/** 1件取得。日付のキーも受け付ける */
	get(ref: string): Promise<StoreResult> {
		// 取得の API は URL を受け付けないため、短縮 ID に直す
		return this.#run(async () => toJson({ node: await this.#client.getNode(parseNodeRef(ref) ?? ref) }));
	}

	listTargets(): Promise<StoreResult> {
		return this.#run(async () => toJson(await this.#client.listTargets()));
	}

	search({ query, parent, limit }: SearchParams): Promise<StoreResult> {
		return this.#run(async () => {
			const rootId = await this.#resolveRoot(parent);
			const exported = await this.#loadExport();
			const outline = new Outline(exported.nodes);
			const { count, matches } = outline.search(query, { limit, ...(rootId === undefined ? {} : { rootId }) });
			const { items } = takeWithinLimit(matches);
			return toJson({
				fetched_at: toIso(exported.fetched_at),
				next_fetch_at: toIso(exported.expires_at),
				changed_since_fetch: this.#hasChangedSince(exported.fetched_at),
				count,
				omitted: count - items.length,
				matches: items,
			});
		});
	}

	tree({ parent, depth }: TreeParams): Promise<StoreResult> {
		return this.#run(async () => {
			const rootId = await this.#resolveRoot(parent);
			const exported = await this.#loadExport();
			const { text, omitted } = new Outline(exported.nodes).renderTree({
				maxChars: MAX_RESULT_CHARS,
				...(rootId === undefined ? {} : { rootId }),
				...(depth === undefined ? {} : { depth }),
			});
			const header = [`取得した時刻: ${toIso(exported.fetched_at)}`];
			if (this.#hasChangedSince(exported.fetched_at)) {
				header.push(`注意: 直前の変更は含まれていません。${toIso(exported.expires_at)} 以降に取得し直せます`);
			}
			if (omitted > 0) {
				header.push(`注意: 長すぎるため、続きの ${omitted} 件を省きました。起点か深さを絞ってください`);
			}
			return `${header.join("\n")}\n\n${text}`;
		});
	}

	create(params: CreateNodeParams): Promise<StoreResult> {
		return this.#runExclusive(() => this.#write(() => this.#client.createNode(params)));
	}

	update(ref: string, params: UpdateNodeParams): Promise<StoreResult> {
		return this.#runExclusive(async () => {
			const id = await this.#resolveFullId(ref);
			return this.#write(() => this.#client.updateNode(id, params));
		});
	}

	setCompleted(ref: string, completed: boolean): Promise<StoreResult> {
		return this.#runExclusive(async () => {
			const id = await this.#resolveFullId(ref);
			return this.#write(() => this.#client.setCompleted(id, completed));
		});
	}

	/**
	 * 確認つきの削除
	 *
	 * token が無ければ、消さずに、何が消えるかと確認用の値を返す。
	 * token があれば、対象を取得し直し、確認したときと同じ場合だけ消す。
	 */
	delete(ref: string, token?: string): Promise<StoreResult> {
		return this.#runExclusive(async () => {
			const id = requireNodeId(ref);
			const confirmed = token === undefined ? undefined : this.#consumeConfirmation(token);
			const plan = await this.#planDelete(id);
			if (!confirmed) {
				return this.#previewDelete(plan, "まだ削除していません。この内容をユーザーに見せ、了承を得てから、confirmation_token を付けてもう一度呼んでください。");
			}
			if (confirmed.node_id !== plan.target.id) {
				throw invalidConfirmation();
			}
			if (confirmed.fingerprint !== plan.fingerprint) {
				return this.#previewDelete(plan, "確認したあとに内容が変わったため、削除していません。新しい内容をユーザーに見せ、もう一度了承を得てください。");
			}
			await this.#write(() => this.#client.deleteNode(plan.target.id));
			// 取り消せないため、消したノードの内容を残す
			return toJson({ deleted: true, target: plan.target });
		});
	}

	/** 期限の過ぎた全件取得の結果と確認用の値を消す */
	override async alarm(): Promise<void> {
		const now = Date.now();
		const { sql } = this.ctx.storage;
		sql.exec("DELETE FROM delete_confirmations WHERE expires_at <= ?", now);
		const meta = this.#exportMeta();
		if (meta && meta.expires_at <= now) {
			this.#clearExport();
		}
		await this.#scheduleCleanup();
	}

	/** 操作を実行し、利用者に見せてよいエラーを戻り値に直す */
	async #run(operation: () => Promise<string>): Promise<StoreResult> {
		try {
			const text = await operation();
			if (text.length > MAX_RESPONSE_CHARS) {
				return { ok: false, message: "結果が大きすぎて返せません。対象を絞ってください" };
			}
			return { ok: true, text };
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			if (!(error instanceof UserFacingError) && !(error instanceof WorkflowyApiError)) {
				console.error(JSON.stringify({ event: "store_operation_failed", message }));
			}
			return { ok: false, message };
		}
	}

	/**
	 * ほかの書き込みが終わってから実行する
	 *
	 * 削除の直前の確認から削除までの間に、このサーバーからの編集が割り込むと、確認していない内容を消してしまうため。
	 */
	#runExclusive(operation: () => Promise<string>): Promise<StoreResult> {
		// #run は失敗しても例外を投げないため、前の失敗で止まることはない
		const result = this.#lastWrite.then(() => this.#run(operation));
		this.#lastWrite = result;
		return result;
	}

	/** 書き込む。失敗しても届いている可能性があるため、結果によらず書き込みの時刻を記録する */
	async #write(send: () => Promise<unknown>): Promise<string> {
		try {
			return toJson(await send());
		} catch (error) {
			if (error instanceof WorkflowyApiError) {
				throw error;
			}
			throw new Error(
				`書き込みの結果を確認できませんでした。反映されている可能性があるため、やり直す前に対象を確かめてください（${error instanceof Error ? error.message : String(error)}）`,
				{ cause: error },
			);
		} finally {
			this.ctx.storage.kv.put(LAST_WRITE_KEY, Date.now());
		}
	}

	#hasChangedSince(fetchedAt: number): boolean {
		const lastWrite = this.ctx.storage.kv.get<number>(LAST_WRITE_KEY);
		return lastWrite !== undefined && lastWrite >= fetchedAt;
	}

	/** 編集・完了の API は短縮 ID を受け付けるか不明なため、完全な ID に直す */
	async #resolveFullId(ref: string): Promise<string> {
		const id = requireNodeId(ref);
		return isFullId(id) ? id : (await this.#client.getNode(id)).id;
	}

	/**
	 * 検索・ツリーの起点を ID に直す。全体なら undefined
	 *
	 * 全件取得を無駄に使わないよう、必ず先に呼ぶ。
	 * inbox やショートカットの ID を直接調べる API は無いため、直下のノードの親から得る。
	 */
	async #resolveRoot(parent: string | undefined): Promise<string | undefined> {
		if (parent === undefined || parent === ROOT_TARGET) {
			return undefined;
		}
		const id = parseNodeRef(parent);
		if (id !== null) {
			return id;
		}
		if (isCalendarKey(parent)) {
			return (await this.#client.getNode(parent)).id;
		}
		const [child] = await this.#client.listNodes(parent);
		if (child?.parent_id == null) {
			throw new UserFacingError(`${parent} の下に項目が無いため、起点を特定できません`);
		}
		return child.parent_id;
	}

	/** 60秒以内に取得した結果があれば使い、無ければ取得する */
	async #loadExport(): Promise<LoadedExport> {
		if (this.#pendingExport) {
			return this.#pendingExport;
		}
		const meta = this.#exportMeta();
		if (meta && Date.now() < meta.expires_at) {
			return { ...meta, nodes: JSON.parse(this.#readExportBody()) };
		}
		this.#pendingExport = this.#fetchExport();
		try {
			return await this.#pendingExport;
		} finally {
			this.#pendingExport = undefined;
		}
	}

	async #fetchExport(): Promise<LoadedExport> {
		const fetchedAt = Date.now();
		const nodes = await this.#client.exportNodes();
		const meta: ExportMeta = { fetched_at: fetchedAt, expires_at: Date.now() + EXPORT_TTL_MS };
		const body = new TextEncoder().encode(toJson(nodes));
		this.ctx.storage.transactionSync(() => {
			const { sql } = this.ctx.storage;
			this.#clearExport();
			for (let start = 0; start < body.length; start += EXPORT_CHUNK_BYTES) {
				sql.exec("INSERT INTO export_chunks (position, body) VALUES (?, ?)", start, body.slice(start, start + EXPORT_CHUNK_BYTES));
			}
			sql.exec("INSERT INTO export_meta (id, fetched_at, expires_at) VALUES (1, ?, ?)", meta.fetched_at, meta.expires_at);
		});
		// メモリの上限（128MB）に近づいていないかを、デプロイ先で確かめるための記録。ノートの中身は出さない
		console.log(JSON.stringify({ event: "export_fetched", node_count: nodes.length, stored_bytes: body.length }));
		await this.#scheduleCleanup();
		return { ...meta, nodes };
	}

	/** 分けて保存した本文をつなぐ。文字の途中で分かれていることがあるため、続きとして復号する */
	#readExportBody(): string {
		const decoder = new TextDecoder();
		let text = "";
		for (const { body } of this.ctx.storage.sql.exec<{ body: ArrayBuffer }>("SELECT body FROM export_chunks ORDER BY position")) {
			text += decoder.decode(body, { stream: true });
		}
		return text + decoder.decode();
	}

	#exportMeta(): ExportMeta | undefined {
		return this.ctx.storage.sql.exec<ExportMeta>("SELECT fetched_at, expires_at FROM export_meta").toArray()[0];
	}

	#clearExport(): void {
		this.ctx.storage.sql.exec("DELETE FROM export_chunks; DELETE FROM export_meta;");
	}

	/** 次に期限が来る時刻に掃除を予約する */
	async #scheduleCleanup(): Promise<void> {
		const { next } = this.ctx.storage.sql
			.exec<{ next: number | null }>(
				"SELECT MIN(expires_at) AS next FROM (SELECT expires_at FROM export_meta UNION ALL SELECT expires_at FROM delete_confirmations)",
			)
			.one();
		if (next !== null) {
			await this.ctx.storage.setAlarm(next);
		}
	}

	async #planDelete(id: string): Promise<DeletePlan> {
		const target = await this.#client.getNode(id);
		const mirrorOnly = isMirror(target);
		const children = mirrorOnly ? [] : await this.#client.listNodes(target.id);
		return { target, mirrorOnly, children, fingerprint: await fingerprintOf(target, mirrorOnly, children) };
	}

	async #previewDelete(plan: DeletePlan, message: string): Promise<string> {
		const token = crypto.randomUUID().replaceAll("-", "");
		const expiresAt = Date.now() + CONFIRMATION_TTL_MS;
		this.ctx.storage.sql.exec(
			"INSERT INTO delete_confirmations (token, node_id, fingerprint, expires_at) VALUES (?, ?, ?, ?)",
			token,
			plan.target.id,
			plan.fingerprint,
			expiresAt,
		);
		await this.#scheduleCleanup();
		return toJson({
			deleted: false,
			message,
			target: plan.target,
			// true の場合、消えるのはミラーだけで、元のノードと子は残る
			mirror_only: plan.mirrorOnly,
			// 直下の子の数。子の下にあるノードもすべて一緒に消える
			children_count: plan.children.length,
			children_preview: plan.children.slice(0, CHILDREN_PREVIEW_LIMIT).map((child) => plainText(child.name)),
			confirmation_token: token,
			confirmation_expires_at: toIso(expiresAt),
		});
	}

	/** 確認用の値を使用済みにして、確認したときの内容を返す */
	#consumeConfirmation(token: string): { node_id: string; fingerprint: string } {
		const [row] = this.ctx.storage.sql
			.exec<{ node_id: string; fingerprint: string; expires_at: number }>(
				"DELETE FROM delete_confirmations WHERE token = ? RETURNING node_id, fingerprint, expires_at",
				token,
			)
			.toArray();
		if (!row || row.expires_at <= Date.now()) {
			throw invalidConfirmation();
		}
		return row;
	}
}

type DeletePlan = {
	target: WorkflowyNode;
	mirrorOnly: boolean;
	children: WorkflowyNode[];
	/** 確認したときから変わっていないかを比べるための値 */
	fingerprint: string;
};

/** 対象と直下の子の内容から指紋を作る。ノートの中身を残さないよう、ハッシュにする */
async function fingerprintOf(target: WorkflowyNode, mirrorOnly: boolean, children: WorkflowyNode[]): Promise<string> {
	const contents = [target, ...children].map((node) => [node.id, node.parent_id ?? null, node.name, node.note ?? null, node.completed]);
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([mirrorOnly, contents])));
	return new Uint8Array(digest).toHex();
}

function invalidConfirmation(): UserFacingError {
	return new UserFacingError(
		"確認用の値が正しくないか、期限切れか、使用済みです。confirmation_token を付けずに呼び、消える内容を確かめ直してください",
	);
}

/** today など、指すノードが変わる指定を断る */
function requireNodeId(ref: string): string {
	const id = parseNodeRef(ref);
	if (id === null) {
		throw new UserFacingError("対象はノードの ID か URL で指定してください（today や inbox は使えません）");
	}
	return id;
}

/** 文字数の上限に収まる分だけを先頭から取り、省いた件数を返す */
function takeWithinLimit<T>(items: readonly T[]): { items: T[]; omitted: number } {
	const taken: T[] = [];
	let length = 0;
	for (const item of items) {
		length += toJson(item).length + 1;
		if (length > MAX_RESULT_CHARS) {
			break;
		}
		taken.push(item);
	}
	return { items: taken, omitted: items.length - taken.length };
}

function toJson(value: unknown): string {
	return JSON.stringify(value);
}

function toIso(timestamp: number): string {
	return new Date(timestamp).toISOString();
}
