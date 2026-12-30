/**
 * WorkFlowy のノードの型と、ノードの指定（ID・短縮 ID・URL）の解釈
 *
 * CLI の internal/workflowy/node.go と同じ規則に従う。
 */
import { z } from "zod";

/** API が受け付ける layoutMode の値 */
export const LAYOUT_MODES = ["bullets", "todo", "h1", "h2", "h3", "code-block", "quote-block"] as const;

/** 親の指定で最上位を表す値 */
export const ROOT_TARGET = "None";

/** ミラーの情報。ミラーなら origin_id、ミラー元なら mirror_ids が入る */
const mirrorSchema = z.looseObject({
	origin_id: z.string().nullish(),
	mirror_ids: z.array(z.string()).nullish(),
});

/** ノード。使う項目だけを検証し、API が返したほかの項目もそのまま残す */
export const nodeSchema = z.looseObject({
	id: z.string().min(1),
	parent_id: z.string().nullish(),
	name: z.string(),
	note: z.string().nullish(),
	priority: z.number().default(0),
	completed: z.boolean().default(false),
	data: z.looseObject({ layoutMode: z.string().optional(), mirror: mirrorSchema.nullish() }).nullish(),
});

export type WorkflowyNode = z.infer<typeof nodeSchema>;

/**
 * ノードがほかのノードのミラーかを返す
 *
 * ミラー元が見えない場合、API は origin_id を null で返すため、mirror_ids の有無で見分ける。
 */
export function isMirror(node: WorkflowyNode): boolean {
	const mirror = node.data?.mirror;
	return mirror != null && (mirror.origin_id != null || mirror.mirror_ids == null);
}

/** 画面の並び（priority の昇順）に並べ替えた新しい配列を返す */
export function sortByPriority(nodes: readonly WorkflowyNode[]): WorkflowyNode[] {
	return nodes.toSorted((a, b) => a.priority - b.priority);
}

const FULL_ID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const SHORT_ID_PATTERN = /^[0-9a-f]{12}$/;
const NODE_URL_PATTERN = /^https:\/\/(?:[a-z0-9-]+\.)?workflowy\.com\/#\/([0-9a-f]{12})(?:[?/].*)?$/;
const CALENDAR_KEY_PATTERN = /^(?:calendar|today|tomorrow|next_week|\d{4}(?:-\d{2}(?:-\d{2})?)?)$/;

/** 完全な ID（UUID の形）か */
export function isFullId(id: string): boolean {
	return FULL_ID_PATTERN.test(id);
}

/** URL の末尾に使われる12文字の短縮 ID か */
export function isShortId(id: string): boolean {
	return SHORT_ID_PATTERN.test(id);
}

/** today・2026-01-15 など、取得の API が受け付ける日付のキーか */
export function isCalendarKey(key: string): boolean {
	return CALENDAR_KEY_PATTERN.test(key);
}

/**
 * 完全な ID・短縮 ID・WorkFlowy の URL からノードの ID を取り出す
 *
 * inbox・today・日付などのターゲットは、特定のノードを指さないため null を返す。
 */
export function parseNodeRef(ref: string): string | null {
	const normalized = ref.toLowerCase();
	if (isFullId(normalized) || isShortId(normalized)) {
		return normalized;
	}
	return NODE_URL_PATTERN.exec(normalized)?.[1] ?? null;
}

const NAMED_ENTITIES = new Map([
	["amp", "&"],
	["lt", "<"],
	["gt", ">"],
	["quot", '"'],
	["apos", "'"],
	["nbsp", "\u00a0"],
]);
/** HTML タグ。引用符で囲まれた属性の値には > が入ることがある */
const TAG_PATTERN = /<\/?[a-z](?:"[^"]*"|'[^']*'|[^'">])*>/gi;
const MAX_CODE_POINT = 0x10ffff;

/** 実体参照（&amp;・&#39; など）を元の文字に戻す。知らないものはそのまま残す */
export function decodeEntities(text: string): string {
	return text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (entity, hex?: string, decimal?: string, name?: string) => {
		if (name !== undefined) {
			return NAMED_ENTITIES.get(name.toLowerCase()) ?? entity;
		}
		const codePoint = hex === undefined ? Number.parseInt(decimal ?? "", 10) : Number.parseInt(hex, 16);
		return codePoint <= MAX_CODE_POINT ? String.fromCodePoint(codePoint) : entity;
	});
}

/** 名前・メモの HTML タグを取り除き、実体参照を元の文字に戻す */
export function plainText(html: string): string {
	return decodeEntities(html.replace(TAG_PATTERN, ""));
}
