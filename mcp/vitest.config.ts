/**
 * Workers ランタイム上でテストを実行する Vitest 設定
 *
 * バインディングは cloudflare.config.ts から読み、シークレットだけをテスト専用のダミーで上書きする。
 */
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
	plugins: [
		cloudflareTest({
			config: true,
			miniflare: {
				bindings: {
					WORKFLOWY_API_KEY: "test-workflowy-api-key",
					GITHUB_CLIENT_ID: "test-github-client-id",
					GITHUB_CLIENT_SECRET: "test-github-client-secret",
					ALLOWED_GITHUB_USER_ID: "1001",
				},
			},
		}),
	],
});
