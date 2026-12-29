# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- GitHub App のインストール先リポジトリの `bun.lock` を 1 日 1 回依存グラフへ送信するワークフロー（`bun-dependency-submission.yml`）を追加した。GitHub の依存グラフは `bun.lock` を読まず、Bun のリポジトリでは間接依存の脆弱性に Dependabot alerts が出なかったため。詳細は `docs/bun-dependency-submission.md`。
- 脆弱性の修正 PR（`vulnerabilityAlerts`）に付くラベルと集中オートマージの判定（minor / patch は候補、major は対象外）をテストで固定し、Dependabot alerts を有効・security updates を無効にする前提とあわせて `docs/global-automerge.md` に記載した。設定値の変更はない。
- opt-in プリセット `languages/nodejs-docker` を追加した。`mise.toml` と Dockerfile（`node` イメージ）の両方で Node.js の版を固定しているリポジトリで、2 つの更新を `Node.js runtime` の 1 本の PR にまとめ、同じ版にそろえる。`mise.toml` の候補は Docker Hub の公式 `node` イメージの `-alpine` タグから選び、待機期間はイメージ側の 3 日にそろえる（`node-version` の 5 日待機と公開時刻の違いで、片方だけが先に更新されて `version-lint` が失敗していた）。Dockerfile の `FROM` は `node`・`library/node`・`docker.io/node`・`docker.io/library/node`・`index.docker.io/library/node` のいずれの書き方でも対象にする（Renovate の抽出結果でパッケージ名が変わるため）。`languages/nodejs` の後ろに `extends` する。
- `presets/default.json` で、GitHub Actions のリポジトリ参照（`action`・`workflow`）の `digest` 更新にも集中オートマージの候補ラベル（`automerge-candidate`）を付ける。待機が解けた digest の PR が、人が手でマージするまで残り続けないようにするため。Dockerfile、ワークフローが参照する Docker イメージ（`docker`・`container`・`service`）、他の manager の `digest` 更新は対象外（従来どおり人が確認する）。あわせて、ワークフローが参照する Docker イメージ（`docker`・`container`・`service`）を `GitHub Actions container images` の別グループにし、リポジトリ参照と同じ PR にならないようにした（PR のラベルは各更新の和集合のため、同じ PR だと Docker イメージの更新まで自動マージの候補になる）。
- 共有 lint（`scottlz0310/.github` の `workflow-lint`）を、commit 時（lefthook）と CI に導入した。ワークフローの構文と意味を検査する。
- `presets/default.json` に、lefthook の `remotes` の `ref`（GitHub 上のリポジトリで `x.y.z` 形式のタグ）を追跡する custom manager を追加した。`v1` のような移動タグやブランチは対象にしない。`scottlz0310/.github` の共有 lint は、`ref` と composite action の更新を 1 本の PR にまとめ、commit 時と CI の版がずれないようにした（scottlz0310/.github#5）

### Changed

- 集中型オートマージで、待機・環境要因のラベル（`kotlin-toolchain-incompatible`・`minimum-release-age`・`transient-ci-failure`）が付き、CI が失敗または待機中の個別更新は、lock file maintenance を待たせないようにした。上流の対応待ちが長引くと、間接依存の更新も止まっていたため (#596)。
- 標準プリセット（`presets/default.json`）に `helpers:pinGitHubActionDigests` を追加し、GitHub Actions の `uses:` を commit SHA で固定する（`# v7.0.1` の版コメント付き）。タグ指定のものは、SHA 固定に直す PR が作られ、以降の更新も SHA で追従する。タグは付け替えられるため、固定でサプライチェーン攻撃を防ぐ。
- `.gitignore` に `.env.*`（`.env.example` は除く）を追加し、`.env.production` などの環境変数ファイルを誤ってコミットしないようにした個別に並べていた `.env.*` の行（6 行）は、これに統合した。
- `package-managers/bun` は、`.bun-version` と `mise.toml` の Bun の更新候補を、npm / GitHub Releases ではなく Docker Hub の公式イメージ `oven/bun` の `-alpine` タグから選ぶ。配信元ごとに公開時刻が違い、待機期間の境目で 1 本の PR に違う版が入っていた。
- `package-managers/bun` の Bun ランタイムのグループが、`mise.toml`（`mise` manager）と `oven/bun` の Docker イメージも対象にするようにした。版を `mise.toml` へ移しても、開発・CI・Docker build の版が 1 本の PR にまとまる。
- CI の Codecov アップロードの認証を、`CODECOV_TOKEN` から OIDC（`use_oidc: true`）に切り替えました。
- Bun と Node.js の版を `mise.toml` にまとめ、`.bun-version` を廃止しました。CI は `oven-sh/setup-bun` と `actions/setup-node` の代わりに `jdx/mise-action` で入れます。開発では `mise install` が必要です。

### Fixed

- `languages/go` に `gomodUpdateImportPaths` を追加した。Go モジュールのメジャー更新で import のパスも書き換え、`go mod tidy` も実行する。これまでは `go.mod` に新しい版が追加されるだけで、`go mod tidy -diff` を検査する CI が失敗していた（scottlz0310/review-raven#218）。API の破壊的変更への対応は、引き続き手作業で行う。
- 標準プリセットの lock file maintenance の予定を、Renovate の既定（月曜 0〜4 時）から月曜の終日（日本時間）に広げた。Mend の定期ジョブの待ち時間で 4 時間の枠を逃し、2026-12-21 と 12-28 の 2 週続けて PR が作られず、間接依存の脆弱性の修正が遅れていた。
- 標準プリセットで、GitHub Actions の commit SHA 固定（`pinDigest`）の更新に `minimumReleaseAge` を適用しないようにした。固定は新しい版を取り込まず、固定対象のタグ（`v7` など）には公開日時が取れないため、`renovate/stability-days` が永久に pending になっていた。`digest` やバージョンの更新の待機は、そのまま 3 日。
- 標準プリセットで、GitHub Actions の `digest` 更新（`v7` などの移動タグが指すコミットの更新）が `renovate/stability-days` で永久に pending になる問題を直した。移動タグには公開日時が取れないため、`minimumReleaseAgeBehaviour: "timestamp-optional"` を指定し、公開日時が取れる更新は従来どおり 3 日待ち、取れない更新は待たずに通す。対象は GitHub Actions のリポジトリ参照（`action`・`workflow`）に限り、Dockerfile と、ワークフローが参照する Docker イメージ（`docker`・`container`・`service`）の digest 更新は従来どおり公開日時を必須とする（公開日時を返さないレジストリで待機を迂回しないため）。
- `build-dist.yml` と `lockfile-check.yml` のシェルで、変数の展開を引用符で囲み、共有の `workflow-lint`（shellcheck の SC2086）の指摘を解消しました。

### Removed

- ビルド成果物 `dist/` の git 追跡と、`main` へ `dist` を直接コミットする `build-dist.yml` を廃止した。`dist` は GitHub から直接インストールするために追跡していたが、配布は npm（`release.yml` がビルドして検証）に一本化しており、追跡済みの `dist` はどこからも使われていなかった。`main` への直接 push はリポジトリの規則で拒否され、`build-dist.yml` は TypeScript 7.1.2 への更新後に失敗して `dist` が実際の出力と食い違っていた（reviewer のビルド後の作業ツリー検査も、これで中断していた）。
- README から「GitHub から直接インストール」（`bun add --global git+https://github.com/scottlz0310/renovate-config.git`）を削除した。`dist` が無いため動かない。インストールは npm（`bunx @scottlz0310/renovate-config-init`）を使う。

## [2.8.1] - 2026-12-09

> ※ `v2.8.0` は npm 未公開（`release.yml` の `package-output` 未作成による失敗）のため、変更内容はすべて `2.8.1` に統合しています。

### Removed

- CodeQL の既定セットアップ移行に伴い無効化された `.github/workflows/codeql.yml` を削除した (#446)

### Added

- 集中型オートマージ（`scripts/global-automerge.js` / `scripts/ci-failure-labels.js`）で CI 失敗によりスキップした PR の原因を診断し、明らかな要因（`minimum-release-age` / `kotlin-toolchain-incompatible` / `transient-ci-failure`）に該当する場合に自動でラベルを付与する機能を追加した。`renovate/stability-days`・Renovate の artifact 更新失敗コメント・失敗した GitHub Actions ジョブのログから判定し、既存の `pull_requests: write` 権限のまま REST API で付与する

- `bunfig.toml` に最小リリース経過日数（3 日）を設定し、`docs/global-automerge.md` に bun / pnpm / Rust 別の前提設定を整理した。lock file maintenance を無人でマージするための前提条件 (#333)

- 集中型オートマージ（`.github/workflows/global-automerge.yml`、`scripts/global-automerge.js`）を追加。GitHub App のインストール先を巡回し、作業中ブランチが無いリポジトリでだけ、1 実行につき 1 リポジトリ最大 1 本の Renovate PR をスカッシュマージする。個別の minor / patch を先に処理し、lock file maintenance は最後に回す。設定手順は `docs/global-automerge.md` (#333)

- 集中型オートマージの結果を、Actions の実行ページの Summary にリポジトリごとの表で出力するようにした。候補 PR が無いリポジトリは件数にまとめ、マージした PR・スキップの理由・エラーだけを一覧にする (#333)

- 集中型オートマージの定期実行を、Cloudflare Workers の Cron Trigger（`workers/automerge-trigger`）に外部化した。GitHub App の JWT から Installation Access Token（`actions:write`）を発行し、`workflow_dispatch` を呼ぶ。`global-automerge.yml` から `schedule` を削除した。**デプロイと App への Actions: write の承認が済むまで定期実行は止まる**。手順は `docs/global-automerge.md` (#345)

- GitHub App の作成スクリプトを `scripts/create-github-app.js` として追跡するようにした。所有者（個人 / 組織）をリポジトリから判定し、`actions: write` を要求し、秘密鍵を GitHub と Cloudflare Workers の両方の Secret に登録する。鍵の紛失・ローテーション用に、PEM から Worker の Secret を再登録する `scripts/sync-worker-secrets.js` を追加 (#345)

### Fixed

- `.github/workflows/release.yml` の `Pack and verify tarball` ステップで `npm pack --pack-destination package-output` 実行前に `mkdir -p package-output` を追加し、出力先ディレクトリ未作成による `ENOENT` 失敗を修正した

- `presets/languages/nodejs.json` に残っていた npm パッケージ向けの `minimumReleaseAge: "1 day"` を削除し、`presets/default.json` およびパッケージマネージャ側（`bunfig.toml` / pnpm）の 3 日待機と一致させた。Renovate が公開 1 日後に更新 PR を作成し、lockfile 更新時の `bun install` が 3 日待機制限で失敗していた問題を解消

- 集中型オートマージが、非公開リポジトリで CI の状態を取得できず `Resource not accessible by integration` で失敗する問題を修正。GitHub App に Actions: read を追加し、ワークフローのトークンにも同じ権限を要求する。**App 側で権限を承認してからマージすること**（先にマージするとトークン発行が失敗し、全リポジトリで停止する） (#333)

### Changed

- `presets/languages/android.json` の `Android Kotlin toolchain` グループに `addLabels: ["kotlin-toolchain"]` を追加した。Kotlin の先行更新で KSP / Hilt の追従待ちが発生した際に、PR 一覧や通知から該当更新をすぐ識別できるようにしつつ、既存の `automerge-candidate` / `major-manual-review` 付与と集中型オートマージ判定は維持する

- `presets/languages/android.json` の `Android Kotlin toolchain` グループに `com.google.dagger.**` / `com.google.dagger:**` と `org.jetbrains.kotlin:**` を追加し、`separateMinorPatch: false` を設定した。待機期間は `presets/default.json` 共通の 3 日を維持しつつ、Kotlin・KSP・Hilt の更新が揃った際に同一ブランチへ統合されるようにした

- `presets/options/android-sdk.json` を Google 公式 SDK Repository XML（`repository2-3.xml`）参照へ切り替え、Android マイナー API レベル（`37.1` / `37.2` 等）と AGP 9 ブロック構文（`compileSdk { version = release(...) { minorApiLevel = ... } }`）の自動更新に対応した (#415)
  - 既存の整数代入形式（`compileSdk = 37` 等）との後方互換を維持し、マイナー版へ更新する際は AGP 9 ブロック構文へ自動変換する（AGP 8.13+ 前提）。メジャー `.0` 更新時は元の記法を維持し、既存ブロック更新時は行末コメントと改行コード（LF / CRLF）を保持する
  - `targetSdk` は引き続き現在の `compileSdk` のメジャー API レベル以下（整数版のみ）に制限して別 PR で提案する
  - XML にはリリース日時が無いため `minimumReleaseAge: null` を設定し、`presets/default.json` の 3 日待機で PR 作成が止まらないようにした
  - `compileSdk` のマイナー更新は集中型オートマージ対象（`automerge-candidate`）、`compileSdk` のメジャー更新（`major-manual-review`）と `targetSdk`（`manual-verification-required`）は手動マージとする

- 対象 4 リポジトリ（`md-peruse` / `arbor` / `clp2cfg` / `agent-statusline`）の `rust-toolchain.toml` が 1.100.0 へ更新され、cargo 1.100.0 で `registry.global-min-publish-age` 警告の解消と 3 日未満のクレート除外を確認したため、`docs/global-automerge.md` の Rust 欄から移行待ちの注記を整理した (#348)

- 標準プリセットが更新種別のラベルを付与するようにした。minor / patch に `automerge-candidate`、lock file maintenance に `automerge-candidate` と `lockfile-maintenance`、major に `major-manual-review`。Renovate 自体の自動マージは引き続き無効 (#333)

- Biome 2.6.5のフォーマット結果に合わせ、既存のMarkdown文書3件を整形した。

- リリース手順を release-automate（v3.2.1）に移行。手動の Prepare Release（`prepare-release.yml`）が `package.json` の版と CHANGELOG を確定する準備 PR を作り、そのマージで `release.yml` が tag と draft Release を作成、検証済みの tarball を npm へ公開（provenance 付き）し、公開物の照合後に Release を公開する。従来のタグ push と手動の `workflow_dispatch` による起動は廃止
- `renovate.json` の `extends` から、中央プリセットで解除済みの非推奨プリセット（`options/automerge`・`options/schedule`・`options/security`）への参照を削除した。スケジュール・待機期間・自動マージ等は中央側で既に解除されているため更新の挙動は変わらず、Dependency Dashboard の警告表示が消える。

## [2.7.0] - 2026-10-30

### Changed

- 標準設定をスケジュール制限なし・公開後3日待機の手動マージ運用に変更。既存の GitHub Actions・言語別グループ化と Node.js の個別待機ルールは維持 (#297)
- schedule・production・automerge・security・monorepo の5 optionsを非推奨化し、従来の更新設定を中央で一括解除した互換プリセットに変更。CLI選択肢から除外し、参照中は Dependency Dashboard に削除案内を表示 (#297)
  - CLI の `--presets` に旧5 optionsを指定するとエラーになります。コマンド引数から該当項目を削除してください。既存の `renovate.json` の参照は引き続き解決できます。
- 直下の `default.json` を `presets/default.json` の別名に統一し、別リポジトリからの参照解決と別名の形をテストで検査。直下もプリセット検証の対象に追加 (#298)

### Added

- `languages/android` に、`.ktlint-version`（`x.y.z` だけを書いたファイル）から ktlint の版を検出して GitHub Releases で更新する regex custom manager を追加 (#283)
  - ktlint の版を 1 つのファイルに集約し、CI・lefthook・インストールスクリプトで共有する構成の更新漏れを防ぐ
  - `.ktlint-version` が無いリポジトリでは何も検出しない

## [2.6.0] - 2026-10-15

### Added

- 任意選択の `options/android-sdk` を追加し、安定版 API の `compileSdk` / `targetSdk` 更新 PR を手動マージ前提で作成する (#280)
  - `targetSdk` の候補を現在の `compileSdk` 以下に制限し、手動検証の注意書きとラベルを付与する
  - CLI で明示選択でき、共通プリセットより後に適用する

### Changed

- CI の Node.js を `package.json` の engines に合わせ、Renovate 本体の置換テストが必要とする `RegExp.escape` を利用可能にする (#280)
- `languages/go` の GitHub Actions workflow 向け regex custom manager で、`go install` に加えて `go run <package>@vX.Y.Z` 形式の固定版も Renovate の更新対象に含める (#273)
  - `go run` で直接実行する CLI ツールが依存追従から漏れ、Go ランタイム更新後に古いツールが CI で失敗する問題を防ぐ

## [2.5.0] - 2026-09-24

### Added

- `languages/powershell` で PowerShell Gallery の固定バージョンを追跡し、CLI の PowerShell 検出を追加 (#264)
- `languages/go` で GitHub Actions workflow 内の `go install <package>@vX.Y.Z` 固定版を Renovate の更新対象として検出する regex custom manager を追加 (#240)

### Changed

- `languages/csharp` の NuGet グループから regex custom manager の依存関係を除外 (#264)
- Node.js を 26.8.1 に更新（`package.json` の `engines.node` を `>=24.20.0` → `>=26.8.1`、`release.yml` の `actions/setup-node` の pin を `24.20.0` → `26.8.1`）
  - Node 26 は 2026-10 に LTS 化予定の Current 系列。同梱 npm は 11.19.0 で Trusted Publishing の要件（npm >= 11.16）を満たす
- `languages/nodejs` で Node ランタイム本体（`node-version` datasource）の更新に `minimumReleaseAge: "5 days"` と `internalChecksFilter: "strict"` を適用 (#230)
  - 従来 `minimumReleaseAge` は `matchDatasources: ["npm"]` にのみ掛かっており、`.node-version` / `.nvmrc` / `engines.node` の更新は**リリース当日に PR が立っていた**
  - 待機の対象がパッケージ自体ではなく**他ベンダーの追随**（Cloudflare Pages・`node-build` の定義追加、Docker 公式イメージ、`actions/setup-node` のマニフェスト）であり数日遅れるため、npm の 1 日より長く取る
  - 実例: Node 26.8.0 リリース当日（2026-08-26）の更新 PR で Cloudflare Pages のビルドが `node-build: definition not found: 26.8.0` で失敗した

### Fixed

- `languages/powershell` で 1～4 要素のバージョンを完全に抽出し、依存名を `Install-Module` の引数から取得するよう修正 (#264)

## [2.4.0] - 2026-07-16

### Added

- npm・pnpm・Bun向けのパッケージマネージャプリセットとCLI自動検出を追加 (#185, #187)
- Bun利用リポジトリ向けに `package-managers/bun` の導入手順を追加 (#185)

### Changed

- 開発環境とGitHub ActionsをpnpmからBun 1.3.14へ移行し、`bun.lock` と `.bun-version` で依存関係・ランタイムバージョンを管理 (#185)
- install scriptの許可設定を `pnpm-workspace.yaml` から `package.json` の `trustedDependencies` へ移行 (#185)

### Fixed

- `options/schedule` プリセットの `lockFileMaintenance` で `minimumReleaseAge` を `null` にリセット (#176)
  - 利用側リポジトリがトップレベルに `minimumReleaseAge` を設定していると、lockFileMaintenance PR の `renovate/stability-days` が永遠に pending になる問題を修正
  - lockFileMaintenance の更新は `releaseTimestamp` を持たないため、Renovate v42+ ではタイムスタンプ不明の更新が「未達」扱いとなり続けることが原因

## [2.3.0] - 2026-06-29

### Added

- **`languages/nodejs-major` preset** — opt-in preset to enable Node.js major version updates (#146, #150)
  - `package.json` の `engines.node` 範囲を `rangeStrategy: "bump"` でバンプ（例: `>=22` → `>=24`）
  - `.nvmrc` / `.node-version` のメジャーバージョン更新を有効化
  - Docker ベースイメージ（`node`, `library/node`）のメジャー更新を有効化
  - デフォルト設定と分離したオプトインプリセットとして提供

### Changed

- **`languages/nodejs` preset**: pnpm `packageManager` 更新を有効化 (#151)
  - `enabled: false` を削除し、通常の Renovate 更新フローに委ねる
  - `groupName: "pnpm"` を付与（`options/schedule` を後段に `extends` する場合は schedule 側のグループに統合される）
  - `options/automerge` を使うリポジトリでは patch/minor が自動マージされる
  - major は引き続き手動レビュー対象

- `languages/android` プリセットで Kotlin / KSP の更新を `Android Kotlin toolchain` グループに分離し、通常の Android ライブラリ更新（`Android minor and patch updates`）と切り離すようにした (#113)
  - 対象: `org.jetbrains.kotlin.**`（Kotlin plugins・serialization 等）と `com.google.devtools.ksp:**`（KSP）
  - 旧グループ名 `Kotlin libraries and plugins` を廃止

## [2.2.2] - 2026-06-08

### Fixed

- `tools/biome` プリセットの `regexManagers` を `customManagers` に移行し、Renovate v36+ の新 API に対応 (#104)
  - `fileMatch` → `managerFilePatterns`（パターンを `/pattern/` 形式に変更）

## [2.2.1] - 2026-05-29

### Changed

- `languages/nodejs` プリセットで npm パッケージ更新に 1 日の minimum release age を適用し、pnpm 11 の supply-chain policy と Renovate PR 作成タイミングを揃えるようにした

### Internal

- Add `.gitattributes` to enforce LF line endings, preventing spurious "modified" status for `dist/` files on Windows checkouts (`core.autocrlf=true`)

## [2.2.0] - 2026-02-21

### Added

- **Android preset** - New `languages/android` preset for general Android app development (Kotlin/Java, Gradle)
  - Groups AndroidX / Google Android ecosystem / Kotlin libraries and plugins
  - Includes Gradle wrapper update grouping
- **CLI detection** - Android detection added to `renovate-config-init` CLI
  - Detects `app/build.gradle(.kts)` to avoid generic JVM Gradle false positives

## [2.1.0] - 2025-12-21

### Added

- **Biome preset** - New `tools/biome` preset for Biome formatter/linter support
  - Automatic synchronization of `biome.json`/`biome.jsonc` `$schema` version with `@biomejs/biome` package version
  - Uses `regexManagers` to keep schema URLs up-to-date automatically
  - Groups Biome updates with semantic commits (`chore(biome):`)
- **CLI detection** - Biome detection added to `renovate-config-init` CLI
  - Auto-detects `biome.json` and `biome.jsonc` configuration files
  - Suggests `tools/biome` preset when Biome is detected

### Fixed

- Excluded `presets/` directory from Biome checking to prevent false validation errors

## [2.0.0] - 2025-12-20

### Changed

- **Breaking Change**: Simplified repository structure from monorepo to single-package structure
- CLI source moved to root directory (`src/` instead of `packages/cli/src/`)
- Package name changed to `@scottlz0310/renovate-config-init` (at root level)
- Removed workspace configuration (`pnpm-workspace.yaml`)
- Removed `prepare` script to enable git-based installation
- lefthook installation is now manual (see CONTRIBUTING.md)

### Added

- Direct installation from GitHub now supported: `pnpm add -g git+https://github.com/scottlz0310/renovate-config.git`
- GitHub Actions workflow to automatically build and commit `dist/` directory

### Migration Guide

- **npm registry users**: No changes required - package name and functionality remain the same
- **Local developers**: Re-clone the repository, run `pnpm install`, then `pnpm exec lefthook install`
- **GitHub preset users**: No changes required - preset paths remain unchanged (`github>scottlz0310/renovate-config//presets/...`)

## [1.0.0] - 2025-01-19

### Added

#### Core Features

- 🎉 Initial release of renovate-config
- Centralized Renovate configuration management for multi-language projects
- Shareable preset system with `github>scottlz0310/renovate-config//presets/` format

#### Language Support

- **Node.js** - npm/pnpm package management (`languages/nodejs`)
- **TypeScript** - TypeScript-specific configurations (`languages/typescript`)
- **Python** - uv/pyproject.toml support (`languages/python`)
- **Docker** - Dockerfile and docker-compose updates (`languages/docker`)
- **Go** - Go modules management (`languages/go`)
- **Rust** - Cargo dependencies (`languages/rust`)
- **C#** - NuGet and .NET packages (`languages/csharp`)
- **C++** - Conan, vcpkg, and CMake support (`languages/cpp`)

#### Tool Support

- **Pre-commit** - Pre-commit hooks management (`tools/precommit`)
- **Lefthook** - Git hooks manager support (`tools/lefthook`)

#### Options

- **Automerge** - Automatic merging for minor/patch updates (`options/automerge`)
- **Schedule** - Scheduled updates (Monday 3am JST) (`options/schedule`)
- **Security** - Security-focused update prioritization (`options/security`)
- **Production** - Conservative settings for production environments (`options/production`)
- **Monorepo** - Monorepo-optimized configurations (`options/monorepo`)

#### CLI Tool

- **renovate-config-init** - Interactive CLI for automatic configuration generation
  - Auto-detection of project structure (languages, tools, frameworks)
  - Interactive preset selection with detected defaults
  - Support for `--yes`, `--dry-run`, `--presets`, and `--output` options
  - Generates optimized `renovate.json` based on project analysis

#### Default Configuration

- Semantic commits enabled
- Dependency dashboard enabled
- Separate minor and patch updates
- Vulnerability alerts enabled
- Timezone: Asia/Tokyo

#### Documentation

- Comprehensive README in Japanese and English
- CONTRIBUTING.md with development guidelines
- SECURITY.md for security reporting
- MIT License

#### Development Infrastructure

- **pnpm** - Package manager (migrated from npm)
- Biome for linting and formatting
- Lefthook for Git hooks
- Knip for dead code detection
- GitHub Actions for CI/CD
- Automated preset validation
- Renovate self-hosting configuration

### Changed

- Migrated package manager from npm to pnpm
- Updated all documentation to reflect pnpm usage
- Updated GitHub Actions workflows to use pnpm

[Unreleased]: https://github.com/scottlz0310/renovate-config/compare/v2.8.1...HEAD
[2.8.1]: https://github.com/scottlz0310/renovate-config/compare/v2.7.0...v2.8.1
[2.5.0]: https://github.com/scottlz0310/renovate-config/compare/v2.4.0...v2.5.0
[2.4.0]: https://github.com/scottlz0310/renovate-config/compare/v2.3.0...v2.4.0
[2.3.0]: https://github.com/scottlz0310/renovate-config/compare/v2.2.2...v2.3.0
[2.2.2]: https://github.com/scottlz0310/renovate-config/compare/v2.2.1...v2.2.2
[2.2.1]: https://github.com/scottlz0310/renovate-config/releases/tag/v2.2.1
[2.2.0]: https://github.com/scottlz0310/renovate-config/releases/tag/v2.2.0
[2.1.0]: https://github.com/scottlz0310/renovate-config/releases/tag/v2.1.0
[2.0.0]: https://github.com/scottlz0310/renovate-config/releases/tag/v2.0.0
[1.0.0]: https://github.com/scottlz0310/renovate-config/releases/tag/v1.0.0
