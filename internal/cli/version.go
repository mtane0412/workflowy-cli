// version.go はビルド時に ldflags で埋め込むバージョン文字列を保持します。
package cli

// Version は workflowy CLI のバージョンです。
// goreleaser のビルドで `-X github.com/mtane0412/workflowy-cli/internal/cli.Version={{.Version}}` により上書きされます。
// ローカルのビルド（go build / go install）では "dev" のままです。
var Version = "dev"
