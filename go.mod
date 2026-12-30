module github.com/mtane0412/workflowy-cli

go 1.26.0

// TypeScript の MCP サーバー。node_modules に Go のファイルを含むパッケージがあるため、対象から外す
ignore ./mcp

require github.com/spf13/cobra v1.10.2

require (
	github.com/inconshreveable/mousetrap v1.1.0 // indirect
	github.com/spf13/pflag v1.0.9 // indirect
)
