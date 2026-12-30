/**
 * claude.ai からの接続の許可（同意画面）と、GitHub による本人確認
 *
 * 流れ: /authorize（同意画面）→ GitHub のログイン → /callback（ID の照合）→ claude.ai
 * GitHub のアクセストークンは ID を調べるためだけに使い、保存しない。
 */
import {
	AuthorizationError,
	CimdFetchError,
	type ConsentDescription,
	type OAuthHelpers,
	authorizationErrorRedirect,
} from "@cloudflare/workers-oauth-provider";
import { z } from "zod";

/** このサーバーが発行する権限。操作ごとに分けず、すべての操作を許可する1つだけにする */
export const MCP_SCOPE = "workflowy";
export const GRANTED_SCOPES = [MCP_SCOPE, "offline_access"];

/** 更新用のトークンが、最後に使ってから切れるまでの日数 */
export const REFRESH_TOKEN_IDLE_DAYS = 30;

export const AUTHORIZE_PATH = "/authorize";
const CALLBACK_PATH = "/callback";

/**
 * トークンの送り先として認める URL。Web・デスクトップ・スマホの Claude はすべてこれを使う
 *
 * 出典: https://claude.com/docs/connectors/building/authentication （Callback URLs）
 */
const CLAUDE_CALLBACK_URL = "https://claude.ai/api/mcp/auth_callback";

const GITHUB_AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
const GITHUB_TOKEN_URL = "https://github.com/login/oauth/access_token";
const GITHUB_USER_URL = "https://api.github.com/user";
const GITHUB_TIMEOUT_MS = 10_000;

const githubTokenSchema = z.object({ access_token: z.string().min(1) });
const githubUserSchema = z.object({ id: z.number().int().positive() });

/** ログインした人の情報。トークンと一緒に暗号化して保存され、/mcp の呼び出しのたびに照合する */
export const loginPropsSchema = z.object({ githubUserId: z.string() });
type LoginProps = z.infer<typeof loginPropsSchema>;

/** GitHub との通信の失敗。詳細はログにだけ残す */
class GithubError extends Error {}

/**
 * 許可された GitHub ユーザーかを返す
 *
 * ユーザー名は変更でき、手放した名前を他人が取れるため、数値の ID で照合する。
 * 設定が無い・正しくない場合は、だれも通さない。
 */
export function isAllowedUser(env: Env, githubUserId: string): boolean {
	const allowed: unknown = env.ALLOWED_GITHUB_USER_ID;
	if (typeof allowed !== "string" || !/^[1-9]\d*$/.test(allowed)) {
		console.error(JSON.stringify({ event: "allowed_github_user_id_invalid" }));
		return false;
	}
	return githubUserId === allowed;
}

/** ログインに関わるリクエストを処理する */
export async function handleLogin(request: Request, env: Env, oauth: OAuthHelpers): Promise<Response> {
	const { pathname } = new URL(request.url);
	try {
		if (pathname === AUTHORIZE_PATH && request.method === "GET") {
			return await showConsent(request, oauth);
		}
		if (pathname === AUTHORIZE_PATH && request.method === "POST") {
			return await answerConsent(request, env, oauth);
		}
		if (pathname === CALLBACK_PATH && request.method === "GET") {
			return await finishLogin(request, env, oauth);
		}
	} catch (error) {
		return toErrorResponse(error);
	}
	return new Response("Not Found", { status: 404 });
}

async function showConsent(request: Request, oauth: OAuthHelpers): Promise<Response> {
	// 接続元の情報を取りに行く前に、送り先を確かめる
	const redirectUris = new URL(request.url).searchParams.getAll("redirect_uri");
	if (redirectUris.length !== 1 || redirectUris[0] !== CLAUDE_CALLBACK_URL) {
		return textResponse("このサーバーに接続できるのは Claude（claude.ai）だけです。", 400);
	}
	const authRequest = await oauth.parseAuthRequest(request);
	const details = await oauth.describeConsent(authRequest);
	const consent = await oauth.beginConsent(authRequest);
	consent.headers.set("Content-Type", "text/html; charset=utf-8");
	return new Response(consentPage(details, consent.handle), { headers: consent.headers });
}

async function answerConsent(request: Request, env: Env, oauth: OAuthHelpers): Promise<Response> {
	const form = await request.formData();
	const handle = String(form.get("handle"));
	if (form.get("decision") !== "approve") {
		const denied = await oauth.denyConsent(request, handle);
		return redirect(denied.redirectTo, denied.headers);
	}
	const approved = await oauth.approveConsent(request, handle, { scope: GRANTED_SCOPES });
	const verifier = randomBase64Url();
	const { state, headers } = await oauth.beginUpstream(approved.request, { data: { verifier }, headers: approved.headers });
	const url = new URL(GITHUB_AUTHORIZE_URL);
	url.search = new URLSearchParams({
		client_id: env.GITHUB_CLIENT_ID,
		redirect_uri: callbackUrl(request),
		state,
		code_challenge: await sha256Base64Url(verifier),
		code_challenge_method: "S256",
		allow_signup: "false",
	}).toString();
	return redirect(url.href, headers);
}

async function finishLogin(request: Request, env: Env, oauth: OAuthHelpers): Promise<Response> {
	const { request: authRequest, data, headers } = await oauth.finishUpstream<{ verifier: string }>(request);
	const code = new URL(request.url).searchParams.get("code");
	if (!code) {
		return redirect(authorizationErrorRedirect(authRequest, "access_denied"), headers);
	}
	const githubUserId = await fetchGithubUserId(env, code, data.verifier, callbackUrl(request));
	if (!isAllowedUser(env, githubUserId)) {
		return textResponse("この GitHub アカウントでは利用できません。", 403, headers);
	}
	const props: LoginProps = { githubUserId };
	const { redirectTo } = await oauth.completeAuthorization({
		request: authRequest,
		userId: githubUserId,
		metadata: {},
		scope: authRequest.scope,
		props,
	});
	return redirect(redirectTo, headers);
}

/** 認可コードから、ログインした人の GitHub の数値の ID を調べる */
async function fetchGithubUserId(env: Env, code: string, verifier: string, redirectUri: string): Promise<string> {
	const { access_token: accessToken } = await fetchGithub(githubTokenSchema, GITHUB_TOKEN_URL, {
		method: "POST",
		headers: { Accept: "application/json" },
		body: new URLSearchParams({
			client_id: env.GITHUB_CLIENT_ID,
			client_secret: env.GITHUB_CLIENT_SECRET,
			code,
			redirect_uri: redirectUri,
			code_verifier: verifier,
		}),
	});
	const user = await fetchGithub(githubUserSchema, GITHUB_USER_URL, {
		headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${accessToken}`, "User-Agent": "workflowy-mcp" },
	});
	return String(user.id);
}

async function fetchGithub<T>(schema: z.ZodType<T>, url: string, init: RequestInit): Promise<T> {
	let response: Response;
	let body: unknown;
	try {
		response = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS) });
		body = await response.json();
	} catch (error) {
		throw new GithubError(`${url} との通信に失敗しました`, { cause: error });
	}
	const parsed = schema.safeParse(body);
	if (!response.ok || !parsed.success) {
		// GitHub は失敗しても 200 で {error} を返すことがある
		const reason = z.object({ error: z.string() }).safeParse(body);
		throw new GithubError(`${url} が失敗を返しました (status=${response.status}, error=${reason.data?.error ?? "不明"})`);
	}
	return parsed.data;
}

function toErrorResponse(error: unknown): Response {
	if (error instanceof AuthorizationError) {
		return error.redirectTo ? redirect(error.redirectTo) : textResponse("ログインの手続きが正しくないか、期限切れです。Claude からやり直してください。", 400);
	}
	if (error instanceof CimdFetchError) {
		return textResponse("接続元のアプリを確認できませんでした。", 400);
	}
	if (error instanceof GithubError) {
		console.error(JSON.stringify({ event: "github_login_failed", message: error.message }));
		return textResponse("GitHub でのログインを確認できませんでした。Claude からやり直してください。", 502);
	}
	throw error;
}

function consentPage(details: ConsentDescription, handle: string): string {
	const name = escapeHtml(details.clientName);
	const publisher = details.clientDomain ? `<p>提供元: <strong>${escapeHtml(details.clientDomain)}</strong></p>` : "";
	return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>WorkFlowy への接続の許可</title>
<style>
body { font-family: system-ui, sans-serif; line-height: 1.7; max-width: 34rem; margin: 3rem auto; padding: 0 1rem; color: #222; }
button { font: inherit; padding: 0.6rem 1.4rem; margin-right: 0.5rem; }
</style>
</head>
<body>
<h1>${name} に WorkFlowy の操作を許可しますか？</h1>
${publisher}
<p>アクセス権の送り先: <strong>${escapeHtml(details.redirectHost)}</strong></p>
<p>許可すると、すべての項目の閲覧・追加・編集・完了・削除ができるようになります。続けて GitHub で本人確認をします。</p>
<p>許可は、接続を使っている間は続き、最後に使ってから${REFRESH_TOKEN_IDLE_DAYS}日で切れます。</p>
<form method="post">
<input type="hidden" name="handle" value="${escapeHtml(handle)}">
<button name="decision" value="approve">許可して GitHub へ進む</button>
<button name="decision" value="deny">拒否する</button>
</form>
</body>
</html>`;
}

function escapeHtml(value: string): string {
	return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

function callbackUrl(request: Request): string {
	return new URL(CALLBACK_PATH, request.url).href;
}

function redirect(location: string, headers = new Headers()): Response {
	headers.set("Location", location);
	return new Response(null, { status: 302, headers });
}

function textResponse(message: string, status: number, headers = new Headers()): Response {
	headers.set("Content-Type", "text/plain; charset=utf-8");
	return new Response(message, { status, headers });
}

const BASE64URL = { alphabet: "base64url", omitPadding: true } as const;

function randomBase64Url(): string {
	return crypto.getRandomValues(new Uint8Array(32)).toBase64(BASE64URL);
}

async function sha256Base64Url(value: string): Promise<string> {
	return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))).toBase64(BASE64URL);
}
