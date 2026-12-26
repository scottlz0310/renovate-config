# bun.lock の依存グラフへの送信

GitHub の依存グラフは `bun.lock` を読まない。Bun のリポジトリでは `package.json` に書いた依存しか見えず、間接依存に脆弱性があっても Dependabot alerts が出ない。

`.github/workflows/bun-dependency-submission.yml`（ロジックは `scripts/bun-dependency-submission.js`）は、[集中型オートマージ](global-automerge.md)と同じ GitHub App のインストール先を 1 日 1 回巡回し、既定ブランチの `bun.lock` の依存を [dependency submission API](https://docs.github.com/en/rest/dependency-graph/dependency-submission) で送る。各リポジトリへの設定は不要で、新しい Bun リポジトリも App をインストールすれば対象になる。

## 動作

- `node_modules` 以外のすべての `bun.lock` を、リポジトリごとに 1 回で送る。送信のたびに前回分が置き換わる。
- npm の版を持つパッケージだけを送る。`workspace:`・`file:`・git などの依存は対象外。
- 失敗したリポジトリがあっても残りを処理し、最後にジョブを失敗にする。未対応の `lockfileVersion`、バイナリ形式の `bun.lockb`、依存グラフに反映されなかった送信も失敗として扱う（気付かないままアラートが出なくなるのを防ぐため）。
- App の権限は Contents の Read and write を使う（オートマージ用に付与済み）。`GLOBAL_AUTOMERGE_CLIENT_ID` が未登録の間はスキップされる。

## アラートへの対応

- **直接依存**: Renovate が修正 PR を作る。
- **間接依存**: Renovate は修正 PR を作らない。依存元の範囲内に修正版があれば、lock file maintenance で直る。範囲外なら、`package.json` の `overrides` で固定するか、上流の更新を待つかを個別に判断する。

`package.json` にも書いてある直接依存は、`package.json` と `bun.lock` の両方でアラートが出ることがある。Renovate はパッケージ名でまとめるため、PR は重複しない。

## 手動実行

Actions の「Bun Dependency Submission」を手動実行する。`dry_run` を有効にすると送信せず、対象とパッケージ数だけを表示する。`repository`（`owner/name`）で対象を 1 リポジトリに絞れる。

## 送信をやめるとき

リポジトリから `bun.lock` を削除しても、最後に送った内容は依存グラフに残る。残ったアラートが不要なら、同じ correlator（`bun-dependency-submission`）で `manifests` を空にして送り直す。
