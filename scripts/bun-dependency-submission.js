#!/usr/bin/env node
/**
 * GitHub App のインストール先リポジトリを巡回し、既定ブランチの bun.lock の依存を
 * 依存グラフへ送信する。間接依存の脆弱性も Dependabot alerts に出るようにするため。
 *
 * 使い方: GH_TOKEN=<App の installation token> bun scripts/bun-dependency-submission.js [--dry-run] [--repo owner/name]
 */
import { encodePath, resolveBunLock } from "./bun-lock-snapshot.js";
import { listRepositories, runGh } from "./global-automerge.js";

const DETECTOR = {
	name: "renovate-config-bun-dependency-submission",
	version: "1.0.0",
	url: "https://github.com/scottlz0310/renovate-config",
};
// 同じ correlator の送信は前回分を置き換える。変えると古い送信が残り、アラートが重複する。
const CORRELATOR = "bun-dependency-submission";

export const NO_LOCKFILE = "bun.lock なし";

/** @typedef {import("./global-automerge.js").Gh} Gh */

function isProjectFile(path, name) {
	const segments = path.split("/");
	return segments.at(-1) === name && !segments.includes("node_modules");
}

/**
 * 1 リポジトリを処理する。結果の要約文を返す。
 *
 * @param {string} repo owner/name
 * @param {{ gh: Gh, dryRun: boolean, now: () => Date, runId: string }} deps
 */
export async function processRepository(repo, { gh, dryRun, now, runId }) {
	const branch = (
		await gh(["api", `repos/${repo}`, "--jq", ".default_branch"])
	).trim();
	const sha = (
		await gh([
			"api",
			`repos/${repo}/commits/${encodeURIComponent(branch)}`,
			"--jq",
			".sha",
		])
	).trim();
	const { tree, truncated } = JSON.parse(
		await gh(["api", `repos/${repo}/git/trees/${sha}?recursive=1`]),
	);
	if (truncated) {
		throw new Error("ファイル一覧が大きすぎて bun.lock を列挙できません");
	}
	const paths = tree.map(({ path }) => path);
	const binaryLock = paths.find((path) => isProjectFile(path, "bun.lockb"));
	if (binaryLock) {
		throw new Error(`バイナリ形式の lockfile には未対応です: ${binaryLock}`);
	}
	const lockfiles = paths.filter((path) => isProjectFile(path, "bun.lock"));
	if (lockfiles.length === 0) return NO_LOCKFILE;

	const manifests = {};
	let count = 0;
	for (const path of lockfiles) {
		const text = await gh([
			"api",
			"-H",
			"Accept: application/vnd.github.raw+json",
			`repos/${repo}/contents/${encodePath(path)}?ref=${sha}`,
		]);
		const resolved = resolveBunLock(text);
		count += Object.keys(resolved).length;
		manifests[path] = {
			name: path,
			file: { source_location: path },
			resolved,
		};
	}
	const summary = `${count} パッケージ (${lockfiles.join(", ")})`;
	if (dryRun) return `[dry-run] 送信対象: ${summary}`;

	const response = JSON.parse(
		await gh(
			[
				"api",
				"--method",
				"POST",
				`repos/${repo}/dependency-graph/snapshots`,
				"--input",
				"-",
			],
			{
				input: JSON.stringify({
					version: 0,
					sha,
					ref: `refs/heads/${branch}`,
					job: { correlator: CORRELATOR, id: runId },
					detector: DETECTOR,
					scanned: now().toISOString(),
					manifests,
				}),
			},
		),
	);
	// SUCCESS 以外（ACCEPTED など）は、既定ブランチの依存グラフに反映されない。
	if (response.result !== "SUCCESS") {
		throw new Error(
			`依存グラフに反映されませんでした: ${response.result} ${response.message}`,
		);
	}
	return `送信: ${summary}`;
}

/**
 * @param {string[]} argv
 * @param {{ gh: Gh, log: (message: string) => void, now: () => Date, runId: string }} deps
 * @returns {Promise<number>} 終了コード
 */
export async function main(argv, { gh, log, now, runId }) {
	const dryRun = argv.includes("--dry-run");
	const repoIndex = argv.indexOf("--repo");
	const only = repoIndex === -1 ? undefined : argv[repoIndex + 1];
	if (repoIndex !== -1 && !only) {
		throw new Error("--repo には owner/name を指定してください");
	}

	const failures = [];
	// リポジトリ間は独立。1 件の失敗で他を止めず、最後に失敗として終了コードへ反映する。
	for (const repo of only ? [only] : await listRepositories(gh)) {
		try {
			log(
				`${repo}: ${await processRepository(repo, { gh, dryRun, now, runId })}`,
			);
		} catch (error) {
			failures.push(repo);
			log(`${repo}: エラー: ${error.message}`);
		}
	}
	if (failures.length > 0) {
		log(
			`${failures.length} 件のリポジトリで失敗しました: ${failures.join(", ")}`,
		);
		return 1;
	}
	return 0;
}

if (import.meta.main) {
	process.exitCode = await main(process.argv.slice(2), {
		gh: runGh,
		log: console.log,
		now: () => new Date(),
		runId: process.env.GITHUB_RUN_ID ?? "local",
	});
}
