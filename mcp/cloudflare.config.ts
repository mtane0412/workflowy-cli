/**
 * workflowy-mcp Worker の Cloudflare 設定
 *
 * 秘密情報と許可する GitHub ユーザーの ID はシークレットとして登録し、リポジトリに置かない。
 * KV の ID も書かない（初回のデプロイで自動的に作られ、Worker に結び付く）。
 */
import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

const WORKER_NAME = "workflowy-mcp";

export default defineConfig({
	worker: {
		name: WORKER_NAME,
		compatibilityDate: "2026-12-20",
		// CIMD（クライアント情報の文書）の取得に必要。Worker から内部のホストへ届かないようにする
		compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
		entrypoint,
		workersDev: true,
		// 版ごとの URL を公開すると、古い版の Worker にも接続できてしまう
		previewUrls: false,
		observability: {
			enabled: true,
			// ログインの戻り先の URL には認可コードが付くため、ログに残さない
			redactQueryString: true,
			traces: { enabled: true },
		},
		exports: {
			WorkflowyStore: exports.durableObject({ storage: "sqlite" }),
		},
		env: {
			WORKFLOWY_STORE: bindings.durableObject({ worker: WORKER_NAME, exportName: "WorkflowyStore" }),
			OAUTH_KV: bindings.kv(),
			WORKFLOWY_API_KEY: bindings.secret(),
			GITHUB_CLIENT_ID: bindings.secret(),
			GITHUB_CLIENT_SECRET: bindings.secret(),
			ALLOWED_GITHUB_USER_ID: bindings.secret(),
		},
	},
});
