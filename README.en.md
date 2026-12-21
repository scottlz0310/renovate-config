# renovate-config

Centralized Renovate configuration presets for multi-language projects.

This repository provides:

- Reusable presets under `presets/` (languages/package-managers/tools/options)
- A CLI to generate `renovate.json` automatically

## Quick Start

### Generate `renovate.json` with the CLI (recommended)

```bash
# Run via bunx (recommended)
# Note: if you see a 404, the package may be unpublished/private or you may not have access.
bunx @scottlz0310/renovate-config-init

# If you're running from this repository (local development; Bun and Node.js versions are pinned in mise.toml, install them with `mise install`)
mise install
bun install
bun run dev

# Install globally (from npm registry)
bun add --global @scottlz0310/renovate-config-init

# Then run in your project
cd your-project
renovate-config-init
```

The CLI detects your project structure and guides you through:

1. Languages
2. Package managers
3. Tools
4. Options

### Manual setup

Create `renovate.json` in your project root:

```json
{
	"$schema": "https://docs.renovatebot.com/renovate-schema.json",
	"extends": [
		"github>scottlz0310/renovate-config//presets/default",
		"github>scottlz0310/renovate-config//presets/languages/nodejs",
		"github>scottlz0310/renovate-config//presets/languages/typescript",
		"github>scottlz0310/renovate-config//presets/package-managers/npm"
	]
}
```

## 標準設定と参照先

`presets/default.json` が標準設定の唯一の正です。直下の `default.json` は `github>scottlz0310/renovate-config//presets/default` を参照する別名で、オンボーディングや `local>scottlz0310/renovate-config` も同じ設定を使用します。変更は `presets/default.json` に集約してください。

標準はスケジュール制限なし（`schedule: []`）、公開後3日待機（`minimumReleaseAge: "3 days"`・`internalChecksFilter: "strict"`）、手動マージです。GitHub Actions・言語別・`config:recommended` 由来の既存グループ化は維持します。Node.js の既存個別待機期間（Node ランタイムは5日）や利用側の明示設定は引き続き優先されます。公開日時がない datasource では3日の経過を保証できません。lockfile maintenance は公開日時を持たないため待機を除外しますが、標準設定だけでは有効化しません。

lefthook の `remotes` の `ref`（GitHub 上のリポジトリで `x.y.z` 形式のタグ）も更新します。`scottlz0310/.github` の共有 lint は、`ref` と composite action を 1 本の PR にまとめます。

## Presets

### Languages

Use: `github>scottlz0310/renovate-config//presets/languages/<name>`

- `nodejs` — npm packages use the default 3-day wait after publish; the Node.js runtime itself (`node-version` datasource) waits 5 days, because what has to catch up there is other vendors' build images rather than the package itself
- `nodejs-major` — opt-in preset to enable Node.js major version updates (engines/nvm/nodenv/Docker)
- `nodejs-docker` — opt-in preset for repositories that pin Node.js in both `mise.toml` and a Dockerfile `node` image; keeps the two in one PR with the same version (see below)
- `typescript`
- `android` — also detects the ktlint version from a `.ktlint-version` file (containing only `x.y.z`, e.g. `1.8.0`) and proposes updates from the [ktlint/ktlint](https://github.com/ktlint/ktlint) GitHub Releases
- `python`
- `docker`
- `go`
- `rust`
- `csharp`
- `cpp`

### Package managers

Use: `github>scottlz0310/renovate-config//presets/package-managers/<name>`

- `npm` — detected from `package-lock.json`
- `pnpm` — detected from `pnpm-lock.yaml`
- `bun` — detected from `bun.lock` or legacy `bun.lockb`; also updates the Bun runtime in `mise.toml` or `.bun-version`, in the same PR as the `oven/bun` Docker image. Releases for `mise.toml` and `.bun-version` are taken from the `-alpine` tags of the official `oven/bun` image; an update appears only after that image is published and past the minimum release age. Use the `-alpine` variant in Dockerfiles too: tags of one release are pushed at different times, so other variants can briefly end up on a different version

Corepack and Renovate do not support updating Bun through the `package.json` `packageManager` field. Declare the Bun version in one of `mise.toml` or `.bun-version` and use the `package-managers/bun` preset instead. Prefer the text-based `bun.lock` format for new projects.

For a Node.js and TypeScript repository using Bun, commit `bun.lock` and the file that declares the Bun version, then extend all four presets:

```json
{
	"$schema": "https://docs.renovatebot.com/renovate-schema.json",
	"extends": [
		"github>scottlz0310/renovate-config//presets/default",
		"github>scottlz0310/renovate-config//presets/languages/nodejs",
		"github>scottlz0310/renovate-config//presets/languages/typescript",
		"github>scottlz0310/renovate-config//presets/package-managers/bun"
	]
}
```

### Tools

Use: `github>scottlz0310/renovate-config//presets/tools/<name>`

- `precommit`
- `lefthook`

### Options

Use: `github>scottlz0310/renovate-config//presets/options/<name>`

- `android-sdk` — 安定版 API（マイナー API レベル・AGP 9 ブロック構文対応）の compileSdk / targetSdk 更新 PR（任意選択）

`options/schedule`・`options/production`・`options/automerge`・`options/security`・`options/monorepo` は非推奨です。従来のスケジュール・長い待機期間・自動マージ・承認要求・これら5 options由来のグループ化を中央で一括解除しました。利用側の `extends` を変更しなくても次回の巡回から反映されます。ファイルは参照切れを防ぐため残し、Dependency Dashboard の末尾に不要になった参照の削除案内を表示します。複数参照時も案内は1つで、全参照を削除すると消えます。Dashboard の無効化や `dependencyDashboardFooter` の上書き時は表示されません。CLI の選択肢から除外し、`--presets` での指定もエラーになります。

## Node.js Major Version Updates (opt-in)

The `languages/nodejs-major` preset enables Node.js major version updates, which are disabled by default in Renovate.

- Bumps the `engines.node` range in `package.json` (e.g. `>=22` → `>=24`)
- Enables major updates in `.nvmrc` and `.node-version`
- Enables major updates for Docker base images (`node`, `library/node`)

```json
{
	"$schema": "https://docs.renovatebot.com/renovate-schema.json",
	"extends": [
		"github>scottlz0310/renovate-config//presets/default",
		"github>scottlz0310/renovate-config//presets/languages/nodejs",
		"github>scottlz0310/renovate-config//presets/languages/nodejs-major"
	]
}
```

## Keeping Node.js in mise.toml and a Dockerfile in step (opt-in)

A repository that pins Node.js in both `mise.toml` and a Dockerfile (`node` image) extends `languages/nodejs-docker` **after** `languages/nodejs`.

- Both updates go into one `Node.js runtime` PR.
- The candidates for `mise.toml` are also taken from the `-alpine` tags of the official `node` image on Docker Hub. `mise.toml` (`node-version`) and the Dockerfile (Docker Hub) see a release at different times and wait different periods (5 and 3 days), so on their own one of them is updated first and the `version-lint` of `scottlz0310/.github` fails. The wait is aligned to the 3 days of the Docker image.
- The Dockerfile image has to be the official `node` image of Docker Hub. `FROM` may spell it `node`, `library/node`, `docker.io/node`, `docker.io/library/node` or `index.docker.io/library/node`; images of other registries are not covered.
- Use the `-alpine` variant in the Dockerfile too: tags of one release are pushed at different times, so other variants can briefly end up on a different version.
- Repositories without Docker do not use this preset and keep the 5-day wait of `node-version`.

```json
{
	"$schema": "https://docs.renovatebot.com/renovate-schema.json",
	"extends": [
		"github>scottlz0310/renovate-config//presets/default",
		"github>scottlz0310/renovate-config//presets/languages/nodejs",
		"github>scottlz0310/renovate-config//presets/languages/docker",
		"github>scottlz0310/renovate-config//presets/languages/nodejs-docker"
	]
}
```

## CLI Options

```bash
# Interactive mode (default)
renovate-config-init

# Apply detected presets without prompting
renovate-config-init --yes

# Dry run (preview without writing files)
renovate-config-init --dry-run

# Specify presets (e.g. nodejs,pnpm,typescript)
renovate-config-init --presets nodejs,pnpm,typescript

# Specify output path (file or directory)
renovate-config-init --output ./config/renovate.json
```

## License

MIT License
