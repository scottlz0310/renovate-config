#!/usr/bin/env node
/**
 * 集中型オートマージ。GitHub App のインストール先リポジトリを巡回し、
 * 1 リポジトリにつき最大 1 本の Renovate PR をスカッシュマージする。
 *
 * 使い方: GH_TOKEN=<App の installation token> bun scripts/global-automerge.js [--dry-run] [--repo owner/name]
 */
import { execFile } from "node:child_process";
import { appendFileSync } from "node:fs";
import { promisify } from "node:util";
import {
	addLabelsToPr,
	diagnoseFailureLabels,
	isWaitingOnKnownCause,
	PASSING_CONCLUSIONS,
	RENOVATE_AUTHOR,
} from "./ci-failure-labels.js";

export const LABEL_CANDIDATE = "automerge-candidate";
export const LABEL_LOCKFILE = "lockfile-maintenance";
// major-manual-review は major 更新、manual-verification-required は android-sdk の targetSdk 更新。
// グループ PR ではこれらと automerge-candidate が同居しうるため、除外ラベルとして扱う。
export const EXCLUDE_LABELS = [
	"major-manual-review",
	"manual-verification-required",
];
const BASE_BRANCHES = ["main", "master"];
const RENOVATE_BRANCH_PREFIX = "renovate/";
const MERGEABLE_STATES = ["CLEAN", "HAS_HOOKS"];
const REASON_CI_NOT_PASSED = "CI が未完了または失敗";

export const NO_CANDIDATES = "候補 PR なし";

const execFileAsync = promisify(execFile);

/**
 * @typedef {(args: string[], options?: { input?: string }) => Promise<string>} Gh gh CLI を実行して標準出力を返す。input は標準入力に渡す。テストで差し替える。
 */

/** @type {Gh} */
export async function runGh(args, { input } = {}) {
	try {
		const running = execFileAsync("gh", args, {
			maxBuffer: 32 * 1024 * 1024,
		});
		if (input !== undefined) {
			// gh が読み切る前に終了すると EPIPE になる。失敗は下の await が終了コードで拾う。
			running.child.stdin.on("error", () => {});
			running.child.stdin.end(input);
		}
		const { stdout } = await running;
		return stdout;
	} catch (error) {
		const stderr = error.stderr?.toString().trim();
		throw new Error(
			`gh ${args.slice(0, 3).join(" ")} が失敗しました: ${stderr || error.message}`,
			{ cause: error },
		);
	}
}

function lines(output) {
	return output.split("\n").filter((line) => line !== "");
}

function hasLabel(pr, name) {
	return pr.labels.some((label) => label.name === name);
}

export function isWorkBranch(name) {
	return (
		!BASE_BRANCHES.includes(name) && !name.startsWith(RENOVATE_BRANCH_PREFIX)
	);
}

/** マージ候補にできる Renovate 製 PR か（CI などの状態は見ない）。 */
export function isCandidate(pr) {
	return (
		hasLabel(pr, LABEL_CANDIDATE) &&
		!EXCLUDE_LABELS.some((name) => hasLabel(pr, name)) &&
		!pr.isDraft &&
		!pr.isCrossRepository &&
		pr.headRefName.startsWith(RENOVATE_BRANCH_PREFIX) &&
		RENOVATE_AUTHOR.test(pr.author?.login ?? "") &&
		BASE_BRANCHES.includes(pr.baseRefName)
	);
}

/** チェックが 1 件以上あり、すべて完了かつ成功（スキップ・中立を含む）か。 */
export function checksPassed(rollup) {
	if (rollup.length === 0) return false;
	return rollup.every((check) =>
		check.__typename === "StatusContext"
			? check.state === "SUCCESS"
			: check.status === "COMPLETED" &&
				PASSING_CONCLUSIONS.includes(check.conclusion),
	);
}

function notReadyReason(pr) {
	if (!checksPassed(pr.statusCheckRollup)) return REASON_CI_NOT_PASSED;
	if (pr.mergeable !== "MERGEABLE") return `mergeable=${pr.mergeable}`;
	if (!MERGEABLE_STATES.includes(pr.mergeStateStatus)) {
		return `mergeStateStatus=${pr.mergeStateStatus}`;
	}
	return null;
}

/**
 * マージ対象を最大 1 本選ぶ。
 * 個別更新（Priority 1）が 1 本でも open なら lockfile maintenance（Priority 2）は選ばない。
 * ただし、待機・環境要因で止まっている個別更新は、いつ解消するか分からないため待たない。
 * 先頭の PR が CI 失敗でも後続が詰まらないよう、マージ可能な最古の PR を選ぶ。
 *
 * @param {object[]} prs
 * @param {(pr: object) => Promise<boolean>} isUpToDate base に追従済みか
 */
export async function selectMergeTarget(prs, isUpToDate) {
	const candidates = prs
		.filter(isCandidate)
		.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
	const individual = candidates.filter((pr) => !hasLabel(pr, LABEL_LOCKFILE));
	const lockfile = candidates.filter((pr) => hasLabel(pr, LABEL_LOCKFILE));
	const pools = [{ priority: 1, prs: individual }];
	if (individual.every(isWaitingOnKnownCause)) {
		pools.push({ priority: 2, prs: lockfile });
	}

	const skipped = [];
	let lastPriority = 1;
	for (const { priority, prs: pool } of pools) {
		if (pool.length > 0) lastPriority = priority;
		for (const pr of pool) {
			const reason = notReadyReason(pr);
			if (reason) {
				skipped.push({ number: pr.number, reason });
			} else if (await isUpToDate(pr)) {
				return { target: pr, priority, skipped };
			} else {
				skipped.push({ number: pr.number, reason: "base に未追従" });
			}
		}
	}
	return { target: null, priority: lastPriority, skipped };
}

const PR_FIELDS = [
	"number",
	"title",
	"createdAt",
	"headRefName",
	"headRefOid",
	"baseRefName",
	"isDraft",
	"isCrossRepository",
	"author",
	"labels",
	"mergeable",
	"mergeStateStatus",
	"statusCheckRollup",
].join(",");

/**
 * 1 リポジトリを処理する。結果の要約文を返す。
 *
 * @param {string} repo owner/name
 * @param {{ gh: Gh, dryRun: boolean, warn?: (message: string) => void }} deps
 */
export async function processRepository(repo, { gh, dryRun, warn = () => {} }) {
	const prs = JSON.parse(
		await gh([
			"pr",
			"list",
			"-R",
			repo,
			"--state",
			"open",
			"--label",
			LABEL_CANDIDATE,
			"--limit",
			"200",
			"--json",
			PR_FIELDS,
		]),
	);
	if (!prs.some(isCandidate)) return NO_CANDIDATES;

	const branches = lines(
		await gh([
			"api",
			"--paginate",
			`repos/${repo}/branches`,
			"--jq",
			".[].name",
		]),
	);
	const workBranches = branches.filter(isWorkBranch);
	if (workBranches.length > 0) {
		return `作業ブランチあり (${workBranches.join(", ")}) のためスキップ`;
	}

	const { target, priority, skipped } = await selectMergeTarget(
		prs,
		async (pr) =>
			(
				await gh([
					"api",
					`repos/${repo}/compare/${pr.baseRefName}...${pr.headRefOid}`,
					"--jq",
					".behind_by",
				])
			).trim() === "0",
	);

	const prsByNumber = new Map(prs.map((pr) => [pr.number, pr]));
	const appliedLabels = new Map();
	for (const item of skipped) {
		if (item.reason !== REASON_CI_NOT_PASSED) continue;
		const skippedPr = prsByNumber.get(item.number);
		if (!skippedPr) continue;
		const labels = await diagnoseFailureLabels(repo, skippedPr, { gh, warn });
		if (labels.length === 0) continue;
		if (!dryRun) {
			try {
				await addLabelsToPr(repo, item.number, labels, { gh });
			} catch (error) {
				warn(
					`${repo}#${item.number}: ラベル付与をスキップしました: ${error.message}`,
				);
				continue;
			}
		}
		appliedLabels.set(item.number, labels);
	}

	const labelTag = dryRun ? "dry-run ラベル" : "ラベル付与";
	const skippedText = skipped
		.map(({ number, reason }) => {
			const labels = appliedLabels.get(number);
			const suffix = labels ? ` [${labelTag}: ${labels.join(", ")}]` : "";
			return `#${number}: ${reason}${suffix}`;
		})
		.join(", ");
	if (!target) {
		return `マージ可能な PR なし (Priority ${priority}${skippedText ? `; ${skippedText}` : ""})`;
	}

	const labelNote =
		appliedLabels.size > 0
			? ` [${labelTag}: ${[...appliedLabels.entries()]
					.map(([number, labels]) => `#${number}=${labels.join(",")}`)
					.join(", ")}]`
			: "";
	const summary = `#${target.number} ${target.title} (Priority ${priority})`;
	if (dryRun) return `[dry-run] マージ対象: ${summary}${labelNote}`;
	await gh([
		"pr",
		"merge",
		String(target.number),
		"-R",
		repo,
		"--squash",
		"--delete-branch",
		"--match-head-commit",
		target.headRefOid,
	]);
	return `マージ: ${summary}${labelNote}`;
}

/** App のインストール先（アーカイブ済みを除く）を返す。範囲は App のインストール設定で決まる。 */
export async function listRepositories(gh) {
	return lines(
		await gh([
			"api",
			"--paginate",
			"/installation/repositories",
			"--jq",
			".repositories[] | select(.archived | not) | .full_name",
		]),
	);
}

const MAX_CELL_LENGTH = 300;

function tableCell(text) {
	const flat = text.replaceAll("\n", " ").replaceAll("|", "\\|");
	return flat.length > MAX_CELL_LENGTH
		? `${flat.slice(0, MAX_CELL_LENGTH)}…`
		: flat;
}

/**
 * 実行結果を GitHub Actions の Summary 用 Markdown にする。
 * 候補 PR なしのリポジトリは件数にまとめ、対応が要るもの・動いたものだけを表にする。
 *
 * @param {{ repo: string, result: string, failed: boolean }[]} rows
 * @param {{ dryRun: boolean }} options
 */
export function renderSummary(rows, { dryRun }) {
	const noCandidates = rows.filter(
		({ result, failed }) => !failed && result === NO_CANDIDATES,
	).length;
	const notable = rows.filter(
		({ result, failed }) => failed || result !== NO_CANDIDATES,
	);
	const out = [`## Global Automerge${dryRun ? " (dry-run)" : ""}`, ""];
	out.push(
		`対象 ${rows.length} 件 / 候補 PR なし ${noCandidates} 件 / 失敗 ${rows.filter(({ failed }) => failed).length} 件`,
		"",
	);
	if (notable.length > 0) {
		out.push("| リポジトリ | 結果 |", "| --- | --- |");
		for (const { repo, result } of notable) {
			out.push(`| ${tableCell(repo)} | ${tableCell(result)} |`);
		}
		out.push("");
	}
	return out.join("\n");
}

/**
 * @param {string[]} argv
 * @param {{ gh: Gh, log: (message: string) => void, summary?: (markdown: string) => void }} deps
 * @returns {Promise<number>} 終了コード
 */
export async function main(argv, { gh, log, summary = () => {} }) {
	const dryRun = argv.includes("--dry-run");
	const repoIndex = argv.indexOf("--repo");
	const only = repoIndex === -1 ? undefined : argv[repoIndex + 1];
	if (repoIndex !== -1 && !only) {
		throw new Error("--repo には owner/name を指定してください");
	}

	const repos = only ? [only] : await listRepositories(gh);
	const failures = [];
	const rows = [];
	// リポジトリ間は独立。1 件の失敗で他を止めず、最後に失敗として終了コードへ反映する。
	for (const repo of repos) {
		try {
			const result = await processRepository(repo, { gh, dryRun, warn: log });
			rows.push({ repo, result, failed: false });
			log(`${repo}: ${result}`);
		} catch (error) {
			failures.push(repo);
			rows.push({ repo, result: `エラー: ${error.message}`, failed: true });
			log(`${repo}: エラー: ${error.message}`);
		}
	}
	summary(renderSummary(rows, { dryRun }));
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
		summary: (markdown) => {
			if (process.env.GITHUB_STEP_SUMMARY) {
				appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
			}
		},
	});
}
