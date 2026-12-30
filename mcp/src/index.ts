/**
 * workflowy-mcp Worker のエントリーポイント
 *
 * OAuth の認可サーバーと MCP サーバーを1つの Worker で兼ねる。設計は docs/mcp-server-design.md を参照。
 */
import { OAuthProvider, type OAuthHelpers, type OAuthResourceContext, insufficientScope } from "@cloudflare/workers-oauth-provider";
import { createMcpHandler } from "agents/mcp/server";
import { AUTHORIZE_PATH, GRANTED_SCOPES, MCP_SCOPE, REFRESH_TOKEN_IDLE_DAYS, handleLogin, isAllowedUser, loginPropsSchema } from "./github-login.ts";
import { WorkflowyStore } from "./store.ts";
import { createServer } from "./tools.ts";

export { WorkflowyStore };

const MCP_PATH = "/mcp";
/** 全件取得の回数制限と削除の確認を共有するため、必ず同じ1個を使う */
const STORE_NAME = "main";
const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
const REFRESH_TOKEN_IDLE_TTL_SECONDS = REFRESH_TOKEN_IDLE_DAYS * 24 * 60 * 60;

type EnvWithOAuth = Env & { OAUTH_PROVIDER: OAuthHelpers };

async function handleMcp(request: Request, env: Env, ctx: OAuthResourceContext<unknown>): Promise<Response> {
	// 許可する ID を変えたら発行済みのトークンもすぐ無効になるよう、毎回照合する
	const login = loginPropsSchema.safeParse(ctx.props);
	if (!login.success || !isAllowedUser(env, login.data.githubUserId)) {
		return new Response("Forbidden", { status: 403 });
	}
	if (!ctx.auth.scope.includes(MCP_SCOPE)) {
		return insufficientScope(ctx.auth, [MCP_SCOPE]);
	}
	// 同じ Worker の Durable Object を名前で参照する設定では、cf の型生成がクラスの型を推論できない
	const namespace = env.WORKFLOWY_STORE as DurableObjectNamespace<WorkflowyStore>;
	const store = namespace.getByName(STORE_NAME);
	return createMcpHandler(() => createServer(store), { route: MCP_PATH })(request, env, ctx);
}

/** 公開する URL をリポジトリに書かずに済むよう、届いたリクエストのオリジンから組み立てる */
function createProvider(origin: string): OAuthProvider<Env> {
	return new OAuthProvider<Env>({
		apiRoute: MCP_PATH,
		apiHandler: {
			// ctx.auth は OAuthProvider が必ず付けるが、ハンドラーの型には表れない
			fetch: (request: Request, env: Env, ctx: ExecutionContext) => handleMcp(request, env, ctx as OAuthResourceContext<unknown>),
		},
		defaultHandler: {
			fetch: (request: Request, env: Env) => handleLogin(request, env, (env as EnvWithOAuth).OAUTH_PROVIDER),
		},
		authorizeEndpoint: AUTHORIZE_PATH,
		tokenEndpoint: "/oauth/token",
		scopesSupported: GRANTED_SCOPES,
		requiredScopes: [MCP_SCOPE],
		resourceMetadata: { resource: `${origin}${MCP_PATH}`, authorization_servers: [origin] },
		clientIdMetadataDocumentEnabled: true,
		accessTokenTTL: ACCESS_TOKEN_TTL_SECONDS,
		refreshTokenTTL: REFRESH_TOKEN_IDLE_TTL_SECONDS,
		refreshTokenIdleTTL: REFRESH_TOKEN_IDLE_TTL_SECONDS,
	});
}

export default {
	fetch(request, env, ctx) {
		return createProvider(new URL(request.url).origin).fetch(request, env, ctx);
	},
} satisfies ExportedHandler<Env>;
