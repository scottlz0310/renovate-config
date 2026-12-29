# 集中型オートマージ

GitHub App のインストール先リポジトリを巡回し、安全な Renovate PR を 1 リポジトリにつき最大 1 本だけスカッシュマージするワークフロー（`.github/workflows/global-automerge.yml`、ロジックは `scripts/global-automerge.js`）。

## 動作

1. 次のどれかなら、そのリポジトリには触れずに終える。
   - `automerge-candidate` ラベルを持つ Renovate PR が無い。
   - `main` / `master` / `renovate/*` 以外のリモートブランチ（作業中ブランチ）がある。ローカル作業中に main が動いてリベースやコンフリクトが起きるのを防ぐため。
2. マージ対象を最大 1 本選ぶ。
   - **Priority 1**: `lockfile-maintenance` 以外の候補のうち、CI が成功し、mergeable で、base に追従済みの最古の 1 本。最古の PR が失敗中でも後続は詰まらない。
   - **Priority 2**: `lockfile-maintenance` の PR。Priority 1 の候補が 1 本でも open の間（CI 失敗中を含む）は処理しない。ただし、待機・環境要因で止まっている PR は待たない（「[自動ラベル付与](#ci-失敗でスキップした-pr-への自動ラベル付与)」を参照）。
3. `gh pr merge --squash --delete-branch --match-head-commit <選出時の SHA>` でマージする。後続 PR のリベースと再 CI は Renovate に任せ、待機しない。

候補から外れる PR: 作成者が Renovate でない、`renovate/` 以外のブランチ、fork 由来、ドラフト、base が `main` / `master` 以外、`major-manual-review` または `manual-verification-required` ラベル付き。

CI の判定は、チェックが 1 件以上あり、すべて完了していて、成功・スキップ・中立のいずれかであること。チェックが 0 件の PR はマージしない。

## ラベル

`presets/default.json` の packageRules が付与する。Renovate 自体は自動マージしない。

| 更新種別              | ラベル                                        |
| --------------------- | --------------------------------------------- |
| minor / patch         | `automerge-candidate`                         |
| lock file maintenance | `automerge-candidate`, `lockfile-maintenance` |
| major                 | `major-manual-review`                         |

脆弱性の修正 PR（`vulnerabilityAlerts`）は、`dependencies` の代わりに `security` が付き、上の表のラベルは更新種別に応じてそのまま加わる。minor / patch は自動マージの候補になり、major は人が確認する。`vulnerabilityAlerts.labels` に `automerge-candidate` を足す必要はない。修正 PR には Renovate の公開後の待機期間（`minimumReleaseAge`）が適用されない。マージの条件は通常の PR と同じで、作業中ブランチがある場合や base に未追従の場合などはスキップされる（「[動作](#動作)」を参照）。

脆弱性対応を Dependabot security updates から Renovate へ切り替えるときは、次の順に行う。Renovate がアラートを読めないと、警告を出して 0 件として扱うため、先に security updates を止めると、どちらからも修正 PR が出なくなる。

1. 対象リポジトリの Dependency graph と Dependabot alerts を有効にする。
2. Renovate App に `Dependabot alerts: Read` の権限があり、対象リポジトリにインストールされていることを確認する。組織では次のコマンドで確認できる（`read` が返ればよい）。

   ```sh
   gh api orgs/<組織名>/installations --jq '.installations[] | select(.app_slug == "renovate") | .permissions.vulnerability_alerts'
   ```

3. 対象リポジトリの `renovate.json` が `presets/default` を継承し、`vulnerabilityAlerts.enabled` を `false` で上書きしていないことを確認する。
4. alerts を有効化した後に実行された Renovate のジョブログを **DEBUG レベル**で開き、アラートの取得に成功したことを確認する。次の両方を満たすまで、手順 5 に進まない。ログが INFO 以上しか見られない場合や、該当するログがない場合は、未確認として扱う。
   - `GitHub vulnerability details`（アラートあり）または `No vulnerability alerts found`（0 件）がある。
   - `Cannot access vulnerability alerts`（権限不足などの取得失敗）、`No vulnerability alerts enabled for repo`（リポジトリ側が無効）、`Vulnerability alerts are disabled`（Renovate の設定で無効）のどれもない。取得失敗とリポジトリ側の無効では `No vulnerability alerts found` も出るため、上の条件だけでは判断できない。
5. Dependabot security updates を無効にする。有効のままだと、PR が重複するうえ、`dependabot/` ブランチが作業中ブランチと判定されて自動マージが止まる。Dependabot alerts は有効のままにする。

npm / pnpm / bun / Cargo の間接依存には修正 PR が作られないので、lock file maintenance か手動で更新する。Bun の間接依存は、[bun.lock の送信](bun-dependency-submission.md)でアラートに出る。

### CI 失敗でスキップした PR への自動ラベル付与

巡回時に CI が失敗してスキップした PR に明らかな待機・環境要因がある場合、`scripts/ci-failure-labels.js` が自動でラベルを付与する。PR 一覧で「待てば解消する赤」と「人が調査すべき赤」を区別することが目的で、ラベルが付いた PR 自体のマージ可否は変えない。剥離もしない（CI が緑になればそのままオートマージされて PR が閉じるため）。

lock file maintenance を待たせるかの判定にも使う。下の表のラベルが付き、かつ現在の CI に失敗または `renovate/stability-days` の保留がある個別更新は、待つ対象から外す。上流の対応待ちなどが長引いても、間接依存の更新（脆弱性の修正を含む）を止めないためである。CI に実行中のチェックが残っている PR（一部が失敗済みの場合を含む）と、CI が成功した PR は、ラベルが残っていても従来どおり優先する。ラベルは PR をスキップした巡回で付くため、効くのは次の巡回からになる。

| ラベル                          | 主な検出ソース・対象                                                                                     |
| ------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `minimum-release-age`           | `renovate/stability-days` 保留、Renovate の artifact 更新失敗コメント、Bun / pnpm / Cargo の経過日数制限 |
| `kotlin-toolchain-incompatible` | Gradle 失敗ログ上の Kotlin / KSP / Hilt のメタデータ・バージョン非互換エラー                             |
| `transient-ci-failure`          | 失敗ジョブログ上のレジストリ 429 / 502 / 503 / 504、ネットワークタイムアウト、API レート制限             |

※ Android の `Android Kotlin toolchain` グループ PR には Renovate 側から分類ラベル `kotlin-toolchain` が付くが、実際にバージョン非互換でビルド失敗した場合に `kotlin-toolchain-incompatible` が追加される。ラベル付与は REST API（`POST /repos/{owner}/{repo}/issues/{number}/labels`）で行うため、未作成ラベルも既存の `pull_requests: write` 権限のみで自動作成される。`--dry-run` 時は付与を行わず結果表示のみ行う。

## セットアップ

GitHub App の作成から Secret / Variable の登録までは `scripts/create-github-app.js` が行う。前提は `gh` と wrangler（`bunx wrangler login`）にログイン済みであること、Worker をデプロイ済みであること（下記「定期実行」）。

```sh
bun scripts/create-github-app.js
```

ブラウザで GitHub の確認画面が開くので、内容を確認して「Create GitHub App」を押す。所有者（個人 / 組織）はリポジトリから自動判定する。スクリプトは次を登録する。鍵はメモリ上でのみ扱い、ディスクには書かない。

- GitHub の Variable `GLOBAL_AUTOMERGE_CLIENT_ID` と Secret `GLOBAL_AUTOMERGE_PRIVATE_KEY`
- Cloudflare Workers の Secret `GITHUB_APP_CLIENT_ID` と `GITHUB_APP_PRIVATE_KEY`（PKCS#8 に変換済み）

その後、自動マージの対象にしたいリポジトリにだけ App をインストールする。巡回範囲はインストール先で決まる。

App に付与する権限は Contents / Pull requests / Actions が Read and write、Checks / Commit statuses が Read-only。Actions は、Worker の `workflow_dispatch`（write）と、非公開リポジトリでの CI 状態の取得（read）に使う。手動で作る場合も同じ権限にする。

`GLOBAL_AUTOMERGE_CLIENT_ID` が未登録の間、ワークフローはジョブごとスキップされる。削除すれば停止できる。

## 定期実行（Cloudflare Workers）

Actions の `schedule` は間引き・遅延されるため、`workflow_dispatch` を Cloudflare Workers の Cron Trigger（`17,47 * * * *`）から呼ぶ（`workers/automerge-trigger`）。Worker は App の JWT で Installation Access Token（`actions: write`、本リポジトリのみ）を発行して dispatch する。PAT は使わない。多重起動は `concurrency` が防ぐ。

1. 既存の App を使う場合は、App の権限に Actions を **Read and write** で追加し、インストール先で承認する（未承認だとトークン発行が失敗する）。
2. Worker をデプロイする（`workers/automerge-trigger` で実行）。

   ```sh
   bunx wrangler deploy --config wrangler.jsonc
   ```

3. Secret を登録する。新規に App を作るときは上の `scripts/create-github-app.js` が登録する。既存の App、鍵の紛失、ローテーションの場合は、App の設定ページの「Generate a private key」で新しい鍵を作り（鍵は複数持てるため、Actions 用の鍵には影響しない）、PEM を渡して再実行する。PKCS#8 への変換と登録まで行い、何度実行しても同じ結果になる。

   ```sh
   bun scripts/sync-worker-secrets.js <秘密鍵.pem>
   ```

4. 動作確認: Cloudflare ダッシュボードの Cron で手動実行するか、次の定時に Actions の「Global Automerge」が `workflow_dispatch` で起動することを確認する。

## 動作確認

Actions の「Global Automerge」を手動実行する。`dry_run` を有効にするとマージせず判定結果だけを表示し、`repository`（`owner/name`）で対象を 1 リポジトリに絞れる。

結果は実行ページの Summary に表で出る。候補 PR が無いリポジトリは件数にまとめ、マージした PR、スキップの理由、エラーだけを一覧にする。詳細は「Merge at most one Renovate PR per repository」ステップのログにある。

## lock file maintenance の予定

`presets/default.json` で、日本時間の月曜の終日（`"schedule": ["* * * * 1"]`）に PR を作成できるようにしている。Renovate の既定（月曜 0〜4 時）では、Mend の定期ジョブの待ち時間（数十分〜約 10 時間）で時間帯を逃し、その週の PR が作られないことがあった。

`schedule` は作成してよい時間帯の指定で、Renovate を起動するものではない。予定を待たずに作成するには、Dependency Dashboard の「Awaiting Schedule」でチェックを入れる。

## lock file maintenance を自動マージする前提

lock file maintenance は `minimumReleaseAge` を無効にしており、公開直後の版を取り込める。自動マージの対象にするリポジトリでは、パッケージマネージャ側の最小リリース経過日数を 3 日で有効にする。

| 種別         | 設定                                                                        | 備考                                  |
| ------------ | --------------------------------------------------------------------------- | ------------------------------------- |
| bun          | `bunfig.toml` の `[install]` に `minimumReleaseAge = 259200`（秒）          | 各リポジトリに必要                    |
| pnpm         | 既定で有効（pnpm 11）                                                       | 設定不要                              |
| Rust (cargo) | `.cargo/config.toml` の `[registry]` に `global-min-publish-age = "3 days"` | 各リポジトリに必要（Rust 1.100 以降） |
