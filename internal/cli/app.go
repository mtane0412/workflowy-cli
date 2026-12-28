// app.go は workflowy CLI のエントリポイントとなる App 構造体を定義します。
//
// App は標準入出力・環境変数・API のURLを差し替えられるようにし、
// 実際の通信や API キーを使わずにコマンドを検証できるようにしています。
package cli

import (
	"context"
	"io"
	"os"

	"github.com/spf13/cobra"

	"github.com/mtane0412/workflowy-cli/internal/workflowy"
)

// App は workflowy CLI の実行に必要な依存をまとめた構造体です。
type App struct {
	// Stdout / Stderr はコマンドの標準出力・標準エラー出力です。
	Stdout, Stderr io.Writer
	// Stdin はコマンドの標準入力です（削除の確認と `--file -` に使います）。
	Stdin io.Reader
	// Getenv は環境変数を読む処理です。
	Getenv func(key string) string
	// APIBaseURL は WorkFlowy API のベースURLです。空文字列の場合は workflowy.DefaultBaseURL を使います。
	APIBaseURL string
}

// NewApp は標準入出力と実際の WorkFlowy API を使う既定の App を生成します。
func NewApp() *App {
	return &App{Stdout: os.Stdout, Stderr: os.Stderr, Stdin: os.Stdin, Getenv: os.Getenv}
}

// newClient は環境変数の API キーを使うクライアントを生成します。キーが無い場合は終了コード3のエラーを返します。
func (a *App) newClient() (*workflowy.Client, error) {
	apiKey, err := a.apiKey()
	if err != nil {
		return nil, err
	}
	var opts []workflowy.Option
	if a.APIBaseURL != "" {
		opts = append(opts, workflowy.WithBaseURL(a.APIBaseURL))
	}
	return workflowy.NewClient(apiKey, opts...), nil
}

// Execute はコマンドライン引数を解釈して実行し、終了コードを返します。
// エラーは「エラー: 」に続けて標準エラー出力へ書き込みます。
func (a *App) Execute(args []string) int {
	root := a.buildRootCommand()
	root.SetArgs(args)
	root.SetOut(a.Stdout)
	root.SetErr(a.Stderr)
	root.SetIn(a.Stdin)

	err := root.ExecuteContext(context.Background())
	if err != nil {
		_, _ = io.WriteString(a.Stderr, "エラー: "+err.Error()+"\n")
	}
	return exitCodeFor(err)
}

// globalFlags はすべてのサブコマンドで共有するグローバルフラグです。
type globalFlags struct {
	timeout int // 秒単位
}

func (a *App) buildRootCommand() *cobra.Command {
	flags := &globalFlags{}

	root := newGroupCmd("workflowy", "WorkFlowy の公式 API を操作するCLI（出力は既定でJSON）")
	root.Version = Version
	root.SilenceUsage = true
	root.SilenceErrors = true
	// 不正なフラグ・フラグの値は使い方の誤り（終了コード2）にする（サブコマンドにも引き継がれる）
	root.SetFlagErrorFunc(func(_ *cobra.Command, err error) error {
		return &exitError{code: exitCodeUsageError, err: err}
	})
	root.PersistentPreRunE = func(cmd *cobra.Command, args []string) error {
		if flags.timeout <= 0 || flags.timeout > maxTimeoutSeconds {
			return usageErrorf("--timeout には1〜%d の秒数を指定してください: %d", maxTimeoutSeconds, flags.timeout)
		}
		return nil
	}
	root.PersistentFlags().IntVar(&flags.timeout, "timeout", defaultTimeoutSeconds, "APIとの通信のタイムアウト（秒）")

	root.AddCommand(a.newAuthCmd(flags))
	root.AddCommand(a.newTargetCmd(flags))
	root.AddCommand(a.newNodeCmd(flags))
	return root
}
