/**
 * オートマージ巡回で CI 失敗によりスキップされた PR の原因を診断し、
 * 明らかな待機・環境要因に該当する場合のみラベルを自動付与する。
 *
 * 付与したラベルは剥離しない（CI が緑になればそのままオートマージされて PR が閉じるため）。
 * PR 自体のマージ可否には使わず、lock file maintenance を待たせるかの判定にだけ使う。
 */

export const LABEL_MINIMUM_RELEASE_AGE = "minimum-release-age";
export const LABEL_KOTLIN_TOOLCHAIN_INCOMPATIBLE =
	"kotlin-toolchain-incompatible";
export const LABEL_TRANSIENT_CI_FAILURE = "transient-ci-failure";

// GitHub App 版 (app/renovate)、bot アカウント名 (renovate[bot])、PAT 運用 (renovate) を許容する。
export const RENOVATE_AUTHOR = /^(app\/)?renovate(\[bot\])?$/;
export const PASSING_CONCLUSIONS = ["SUCCESS", "NEUTRAL", "SKIPPED"];

const STABILITY_DAYS_CONTEXT = "renovate/stability-days";
const FAILED_STATUS_STATES = ["FAILURE", "ERROR"];
const ACTIONS_JOB_URL = /\/actions\/runs\/(\d+)\/job\/(\d+)(?:[/?#]|$)/;
const ANSI_ESCAPE = new RegExp(
	`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`,
	"g",
);

/**
 * テキスト（Renovate コメントや失敗ジョブログ）から検出するルール群。
 * 誤検知を防ぐため、一般的な単語ではなく実際のツール・障害出力に特有の表現へ絞る。
 *
 * @type {{ label: string, patterns: RegExp[] }[]}
 */
const FAILURE_TEXT_RULES = [
	{
		label: LABEL_MINIMUM_RELEASE_AGE,
		patterns: [
			/has not yet passed the Minimum Release Age threshold/i,
			/blocked by minimum[- ]release[- ]age/i,
			/ERR_PNPM_NO_MATURE_MATCHING_VERSION/,
			/ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION/,
			/within the minimumReleaseAge (?:cutoff|window)/i,
			/does not meet the minimumReleaseAge constraint/i,
			/is too new \(published .+?, minimum age /i,
			/to preserve the min-publish-age/i,
			/CARGO_RESOLVER_INCOMPATIBLE_PUBLISH_AGE/,
		],
	},
	{
		label: LABEL_KOTLIN_TOOLCHAIN_INCOMPATIBLE,
		patterns: [
			/Provided Metadata instance has version [\d.]+, while maximum supported version is [\d.]+/i,
			/was compiled with an incompatible version of Kotlin/i,
			/\bKSP\b[^\n]*(?:incompatible with Kotlin|is too old for kotlin)/i,
		],
	},
	{
		label: LABEL_TRANSIENT_CI_FAILURE,
		patterns: [
			/\b(?:HTTP(?:\/\d(?:\.\d)?)?\s+|status(?:\s+code)?[:\s]+)(?:429|502|503|504)\b/i,
			/\b(?:502 Bad Gateway|503 Service Unavailable|504 Gateway Timeout|429 Too Many Requests)\b/i,
			/\b(?:ETIMEDOUT|ECONNRESET|EAI_AGAIN|ENOTFOUND|ECONNREFUSED)\b/,
			/\b(?:socket hang up|Connection timed out|Connection reset by peer|TLS handshake timeout|i\/o timeout)\b/i,
			/API rate limit exceeded|secondary rate limit/i,
		],
	},
];

/** このスクリプトが付ける、待機・環境要因を示すラベル。検出ルールから導き、追加漏れを防ぐ。 */
const WAITING_LABELS = FAILURE_TEXT_RULES.map(({ label }) => label);

export function stripAnsi(text) {
	return text.replace(ANSI_ESCAPE, "");
}

/**
 * GitHub Actions のジョブ URL から runId と jobId を抽出する。
 *
 * @param {string | null | undefined} detailsUrl
 * @returns {{ runId: string, jobId: string } | null}
 */
export function extractActionsJobRef(detailsUrl) {
	if (typeof detailsUrl !== "string") return null;
	const match = ACTIONS_JOB_URL.exec(detailsUrl);
	if (!match) return null;
	return { runId: match[1], jobId: match[2] };
}

function isFailedStatusContext(check) {
	return (
		check.__typename === "StatusContext" &&
		FAILED_STATUS_STATES.includes(check.state)
	);
}

function isStabilityDaysWaiting(check) {
	return (
		check.__typename === "StatusContext" &&
		check.context === STABILITY_DAYS_CONTEXT &&
		check.state !== "SUCCESS"
	);
}

function isFailedCheckRun(check) {
	return (
		check.__typename === "CheckRun" &&
		check.status === "COMPLETED" &&
		!PASSING_CONCLUSIONS.includes(check.conclusion)
	);
}

/**
 * 失敗チェック（または stability-days 保留）が存在し、原因診断の対象になるか。
 * 通常の実行中チェックのみ、またはチェック 0 件の場合は false。
 */
export function hasDiagnosableCheckIssue(rollup) {
	return rollup.some(
		(check) =>
			isStabilityDaysWaiting(check) ||
			isFailedStatusContext(check) ||
			isFailedCheckRun(check),
	);
}

/** 結果がまだ出ていないチェックか。日数の経過を待つだけの stability-days は含めない。 */
function isRunningCheck(check) {
	return check.__typename === "StatusContext"
		? ["PENDING", "EXPECTED"].includes(check.state) &&
				!isStabilityDaysWaiting(check)
		: check.status !== "COMPLETED";
}

/**
 * 待機・環境要因で止まっている PR か。
 * ラベルは原因の解消後も残るため、現在の CI が失敗か待機の保留で確定していることも条件にする。
 */
export function isWaitingOnKnownCause(pr) {
	return (
		pr.labels.some((label) => WAITING_LABELS.includes(label.name)) &&
		hasDiagnosableCheckIssue(pr.statusCheckRollup) &&
		!pr.statusCheckRollup.some(isRunningCheck)
	);
}

/** statusCheckRollup だけで確定できるラベルを返す。 */
export function classifyStatusCheckRollup(rollup) {
	const labels = new Set();
	for (const check of rollup) {
		if (isStabilityDaysWaiting(check)) {
			labels.add(LABEL_MINIMUM_RELEASE_AGE);
		}
	}
	return [...labels];
}

/** 失敗ログや Renovate コメント本文から該当ラベルを返す。 */
export function classifyFailureText(text) {
	if (!text) return [];
	const clean = stripAnsi(text);
	const labels = new Set();
	for (const { label, patterns } of FAILURE_TEXT_RULES) {
		if (patterns.some((pattern) => pattern.test(clean))) {
			labels.add(label);
		}
	}
	return [...labels];
}

/**
 * PR の失敗チェックから自動付与すべき未付与ラベル一覧を診断する。
 *
 * @param {string} repo owner/name
 * @param {object} pr
 * @param {{ gh: (args: string[]) => Promise<string>, warn?: (message: string) => void }} deps
 * @returns {Promise<string[]>}
 */
export async function diagnoseFailureLabels(repo, pr, { gh, warn = () => {} }) {
	const rollup = pr.statusCheckRollup ?? [];
	if (!hasDiagnosableCheckIssue(rollup)) return [];

	const detected = new Set(classifyStatusCheckRollup(rollup));

	if (rollup.some(isFailedStatusContext)) {
		try {
			const raw = await gh([
				"api",
				"--paginate",
				"--slurp",
				`repos/${repo}/issues/${pr.number}/comments`,
			]);
			const pages = JSON.parse(raw);
			const comments = Array.isArray(pages) ? pages.flat() : [];
			for (const comment of comments) {
				if (!RENOVATE_AUTHOR.test(comment?.user?.login ?? "")) continue;
				for (const label of classifyFailureText(comment.body ?? "")) {
					detected.add(label);
				}
			}
		} catch (error) {
			warn(
				`${repo}#${pr.number}: コメント取得をスキップしました: ${error.message}`,
			);
		}
	}

	const jobRefs = new Map();
	for (const check of rollup) {
		if (!isFailedCheckRun(check)) continue;
		const ref = extractActionsJobRef(check.detailsUrl);
		if (ref) {
			jobRefs.set(`${ref.runId}:${ref.jobId}`, ref);
		}
	}

	for (const { runId, jobId } of jobRefs.values()) {
		try {
			const log = await gh([
				"run",
				"view",
				runId,
				"-R",
				repo,
				"--job",
				jobId,
				"--log-failed",
			]);
			for (const label of classifyFailureText(log)) {
				detected.add(label);
			}
		} catch (error) {
			warn(
				`${repo}#${pr.number} (job ${jobId}): 失敗ログ取得をスキップしました: ${error.message}`,
			);
		}
	}

	const existing = new Set((pr.labels ?? []).map((label) => label.name));
	return [...detected].filter((label) => !existing.has(label));
}

/**
 * REST API 経由で PR にラベルを付与する。
 * リポジトリに未作成のラベルも自動作成されるため、`pull_requests: write` のみで動作する。
 *
 * @param {string} repo owner/name
 * @param {number} prNumber
 * @param {string[]} labels
 * @param {{ gh: (args: string[]) => Promise<string> }} deps
 */
export async function addLabelsToPr(repo, prNumber, labels, { gh }) {
	if (labels.length === 0) return;
	await gh([
		"api",
		`repos/${repo}/issues/${prNumber}/labels`,
		"-X",
		"POST",
		...labels.flatMap((label) => ["-f", `labels[]=${label}`]),
	]);
}
