import { describe, expect, it, vi } from "vitest";
import {
	checksPassed,
	isCandidate,
	isWorkBranch,
	listRepositories,
	main,
	NO_CANDIDATES,
	processRepository,
	renderSummary,
	selectMergeTarget,
} from "../scripts/global-automerge.js";

const ok = {
	__typename: "CheckRun",
	status: "COMPLETED",
	conclusion: "SUCCESS",
};

function pr(overrides: Record<string, unknown> = {}) {
	return {
		number: 1,
		title: "chore(deps): update foo",
		createdAt: "2026-11-01T00:00:00Z",
		headRefName: "renovate/foo-1.x",
		headRefOid: "sha1",
		baseRefName: "main",
		isDraft: false,
		isCrossRepository: false,
		author: { login: "app/renovate" },
		labels: [{ name: "dependencies" }, { name: "automerge-candidate" }],
		mergeable: "MERGEABLE",
		mergeStateStatus: "CLEAN",
		statusCheckRollup: [ok],
		...overrides,
	};
}

const lockfile = (overrides: Record<string, unknown> = {}) =>
	pr({
		number: 99,
		headRefName: "renovate/lock-file-maintenance",
		labels: [{ name: "automerge-candidate" }, { name: "lockfile-maintenance" }],
		...overrides,
	});

const upToDate = async () => true;

describe("isWorkBranch", () => {
	it.each([
		["main", false],
		["master", false],
		["renovate/foo-1.x", false],
		["feat/x", true],
		["dependabot/npm/foo", true],
		["gh-pages", true],
	])("%s は作業ブランチ=%s", (name, expected) => {
		expect(isWorkBranch(name)).toBe(expected);
	});
});

describe("checksPassed", () => {
	it.each([
		["空は不成功", [], false],
		["すべて成功", [ok, ok], true],
		[
			"スキップと中立は成功扱い",
			[
				{ ...ok, conclusion: "SKIPPED" },
				{ ...ok, conclusion: "NEUTRAL" },
			],
			true,
		],
		["失敗を含む", [ok, { ...ok, conclusion: "FAILURE" }], false],
		[
			"実行中を含む",
			[ok, { ...ok, status: "IN_PROGRESS", conclusion: "" }],
			false,
		],
		[
			"コミットステータス成功",
			[{ __typename: "StatusContext", state: "SUCCESS" }],
			true,
		],
		[
			"コミットステータス保留",
			[{ __typename: "StatusContext", state: "PENDING" }],
			false,
		],
	])("%s", (_name, rollup, expected) => {
		expect(checksPassed(rollup)).toBe(expected);
	});
});

describe("isCandidate", () => {
	it.each([
		["通常の Renovate PR", {}, true],
		["bot 名 renovate[bot]", { author: { login: "renovate[bot]" } }, true],
		["他者の PR", { author: { login: "someone" } }, false],
		["renovate/ 以外のブランチ", { headRefName: "feat/x" }, false],
		["fork からの PR", { isCrossRepository: true }, false],
		["ドラフト", { isDraft: true }, false],
		["main/master 以外が base", { baseRefName: "release/1" }, false],
		["ラベルなし", { labels: [] }, false],
		[
			"major-manual-review が同居するグループ PR",
			{
				labels: [
					{ name: "automerge-candidate" },
					{ name: "major-manual-review" },
				],
			},
			false,
		],
		[
			"manual-verification-required",
			{
				labels: [
					{ name: "automerge-candidate" },
					{ name: "manual-verification-required" },
				],
			},
			false,
		],
	])("%s", (_name, overrides, expected) => {
		expect(isCandidate(pr(overrides))).toBe(expected);
	});
});

describe("selectMergeTarget", () => {
	it("個別更新はマージ可能な最古を選ぶ（先頭が CI 失敗でも後続を選ぶ）", async () => {
		const failing = pr({
			number: 1,
			createdAt: "2026-11-01T00:00:00Z",
			statusCheckRollup: [{ ...ok, conclusion: "FAILURE" }],
		});
		const second = pr({ number: 2, createdAt: "2026-11-02T00:00:00Z" });
		const third = pr({ number: 3, createdAt: "2026-11-03T00:00:00Z" });
		const result = await selectMergeTarget([third, second, failing], upToDate);
		expect(result.target?.number).toBe(2);
		expect(result.priority).toBe(1);
		expect(result.skipped).toEqual([
			{ number: 1, reason: "CI が未完了または失敗" },
		]);
	});

	it("base に未追従の PR は飛ばして次を選ぶ", async () => {
		const behind = pr({ number: 1, headRefOid: "behind" });
		const next = pr({ number: 2, createdAt: "2026-11-02T00:00:00Z" });
		const result = await selectMergeTarget(
			[behind, next],
			async (candidate) => candidate.headRefOid !== "behind",
		);
		expect(result.target?.number).toBe(2);
		expect(result.skipped).toEqual([{ number: 1, reason: "base に未追従" }]);
	});

	it("個別更新が open の間は、lockfile maintenance が成功していても選ばない", async () => {
		const pending = pr({
			number: 1,
			statusCheckRollup: [{ ...ok, status: "IN_PROGRESS", conclusion: "" }],
		});
		const result = await selectMergeTarget([pending, lockfile()], upToDate);
		expect(result.target).toBeNull();
		expect(result.priority).toBe(1);
	});

	const failed = { ...ok, conclusion: "FAILURE" };
	const running = { ...ok, status: "IN_PROGRESS", conclusion: "" };
	const queued = { ...ok, status: "QUEUED", conclusion: "" };
	const statusPending = {
		__typename: "StatusContext",
		context: "external/ci",
		state: "PENDING",
	};
	const stabilityPending = {
		__typename: "StatusContext",
		context: "renovate/stability-days",
		state: "PENDING",
	};
	const labeled = (label: string, rollup: unknown[], number = 1) =>
		pr({
			number,
			labels: [{ name: "automerge-candidate" }, { name: label }],
			statusCheckRollup: rollup,
		});

	it.each([
		["kotlin-toolchain-incompatible", [failed]],
		["transient-ci-failure", [ok, failed]],
		["minimum-release-age", [ok, stabilityPending]],
		["minimum-release-age", [failed, stabilityPending]],
	])(
		"%s で止まっている個別更新だけなら、lockfile maintenance を選ぶ",
		async (label, rollup) => {
			const result = await selectMergeTarget(
				[labeled(label, rollup), lockfile()],
				upToDate,
			);
			expect(result.target?.number).toBe(99);
			expect(result.priority).toBe(2);
			// 待たない PR も診断と結果表示の対象に残す
			expect(result.skipped).toEqual([
				{ number: 1, reason: "CI が未完了または失敗" },
			]);
		},
	);

	it.each([
		[
			"ラベルが残っていても CI が実行中",
			[labeled("kotlin-toolchain-incompatible", [ok, running])],
		],
		[
			"失敗したジョブと実行中のジョブが混在",
			[labeled("transient-ci-failure", [failed, running])],
		],
		[
			"失敗したジョブとキュー待ちのジョブが混在",
			[labeled("transient-ci-failure", [failed, queued])],
		],
		[
			"失敗したジョブと保留中のコミットステータスが混在",
			[labeled("transient-ci-failure", [failed, statusPending])],
		],
		[
			"stability-days の保留と実行中のジョブが混在",
			[labeled("minimum-release-age", [stabilityPending, running])],
		],
		["待機ラベルのない CI 失敗", [pr({ statusCheckRollup: [failed] })]],
		["分類ラベルだけの CI 失敗", [labeled("kotlin-toolchain", [failed])]],
		[
			"止まっている PR と通常の PR が混在",
			[
				labeled("kotlin-toolchain-incompatible", [failed]),
				pr({ number: 2, statusCheckRollup: [running] }),
			],
		],
	])("%s なら、lockfile maintenance を選ばない", async (_name, individual) => {
		const result = await selectMergeTarget(
			[...individual, lockfile()],
			upToDate,
		);
		expect(result.target).toBeNull();
		expect(result.priority).toBe(1);
	});

	it("ラベルが残っていても CI が成功していれば、個別更新を先に選ぶ", async () => {
		const result = await selectMergeTarget(
			[labeled("kotlin-toolchain-incompatible", [ok]), lockfile()],
			upToDate,
		);
		expect(result.target?.number).toBe(1);
		expect(result.priority).toBe(1);
	});

	it.each([
		["lockfile maintenance が無い", [], 1],
		[
			"lockfile maintenance も CI 失敗",
			[lockfile({ statusCheckRollup: [failed] })],
			2,
		],
	])(
		"止まっている個別更新があり、%s なら何も選ばない",
		async (_name, others, priority) => {
			const result = await selectMergeTarget(
				[labeled("transient-ci-failure", [failed]), ...others],
				upToDate,
			);
			expect(result.target).toBeNull();
			expect(result.priority).toBe(priority);
		},
	);

	it("個別更新が無ければ lockfile maintenance を選ぶ", async () => {
		const result = await selectMergeTarget([lockfile()], upToDate);
		expect(result.target?.number).toBe(99);
		expect(result.priority).toBe(2);
	});

	it("major と同居する PR は個別更新として数えず、lockfile を止めない", async () => {
		const mixed = pr({
			labels: [
				{ name: "automerge-candidate" },
				{ name: "major-manual-review" },
			],
		});
		const result = await selectMergeTarget([mixed, lockfile()], upToDate);
		expect(result.target?.number).toBe(99);
	});

	it.each([
		["mergeable が UNKNOWN", { mergeable: "UNKNOWN" }],
		["mergeStateStatus が BLOCKED", { mergeStateStatus: "BLOCKED" }],
		["mergeStateStatus が DIRTY", { mergeStateStatus: "DIRTY" }],
		["チェックが 0 件", { statusCheckRollup: [] }],
	])("%s の PR は選ばない", async (_name, overrides) => {
		const result = await selectMergeTarget([pr(overrides)], upToDate);
		expect(result.target).toBeNull();
	});
});

type Call = string[];

/** 引数の先頭に応じて応答を返す gh のスタブ。呼び出しも記録する。 */
function fakeGh(responses: {
	prs?: unknown[];
	branches?: string[];
	behindBy?: string;
	comments?: Record<number, unknown[]>;
	jobLogs?: Record<string, string>;
}) {
	const calls: Call[] = [];
	const gh = vi.fn(async (args: string[]) => {
		calls.push(args);
		if (args[0] === "pr" && args[1] === "list") {
			return JSON.stringify(responses.prs ?? []);
		}
		if (args[0] === "api" && args[2]?.endsWith("/branches")) {
			return `${(responses.branches ?? ["main"]).join("\n")}\n`;
		}
		if (args[0] === "api" && args[1]?.includes("/compare/")) {
			return `${responses.behindBy ?? "0"}\n`;
		}
		if (args[0] === "api" && args.some((arg) => arg.endsWith("/comments"))) {
			const endpoint = args.find((arg) => arg.endsWith("/comments")) ?? "";
			const match = /\/issues\/(\d+)\/comments$/.exec(endpoint);
			const prNumber = match ? Number(match[1]) : -1;
			return JSON.stringify([responses.comments?.[prNumber] ?? []]);
		}
		if (args[0] === "api" && args[1]?.endsWith("/labels")) {
			return "[]";
		}
		if (args[0] === "run" && args[1] === "view") {
			const jobIndex = args.indexOf("--job");
			const jobId = jobIndex === -1 ? "" : args[jobIndex + 1];
			return responses.jobLogs?.[jobId] ?? "";
		}
		if (args[0] === "pr" && args[1] === "merge") return "";
		throw new Error(`想定外の gh 呼び出し: ${args.join(" ")}`);
	});
	return { gh, calls };
}

const merged = (calls: Call[]) =>
	calls.filter((args) => args[0] === "pr" && args[1] === "merge");

const addedLabels = (calls: Call[]) =>
	calls.filter((args) => args[0] === "api" && args[1]?.endsWith("/labels"));

describe("processRepository", () => {
	it("候補が無ければブランチ走査もせずに終える", async () => {
		const { gh, calls } = fakeGh({ prs: [] });
		await expect(processRepository("o/r", { gh, dryRun: false })).resolves.toBe(
			"候補 PR なし",
		);
		expect(calls).toHaveLength(1);
	});

	it("作業ブランチがあればマージしない", async () => {
		const { gh, calls } = fakeGh({
			prs: [pr()],
			branches: ["main", "renovate/foo-1.x", "feat/wip"],
		});
		const result = await processRepository("o/r", { gh, dryRun: false });
		expect(result).toContain("feat/wip");
		expect(merged(calls)).toHaveLength(0);
	});

	it("条件を満たせば head SHA を固定して 1 本だけスカッシュマージする", async () => {
		const { gh, calls } = fakeGh({
			prs: [
				pr({ number: 1, headRefOid: "aaa" }),
				pr({ number: 2, headRefOid: "bbb", createdAt: "2026-11-02T00:00:00Z" }),
			],
			branches: ["main", "renovate/foo-1.x"],
		});
		const result = await processRepository("o/r", { gh, dryRun: false });
		expect(result).toContain("#1");
		expect(merged(calls)).toEqual([
			[
				"pr",
				"merge",
				"1",
				"-R",
				"o/r",
				"--squash",
				"--delete-branch",
				"--match-head-commit",
				"aaa",
			],
		]);
	});

	it("dry-run ではマージしない", async () => {
		const { gh, calls } = fakeGh({ prs: [pr()] });
		const result = await processRepository("o/r", { gh, dryRun: true });
		expect(result).toContain("[dry-run]");
		expect(merged(calls)).toHaveLength(0);
	});

	it("base に未追従ならマージしない", async () => {
		const { gh, calls } = fakeGh({ prs: [pr()], behindBy: "2" });
		const result = await processRepository("o/r", { gh, dryRun: false });
		expect(result).toContain("マージ可能な PR なし");
		expect(merged(calls)).toHaveLength(0);
	});

	it("CI 失敗でスキップした PR に明らかな理由があれば自動でラベルを付与する", async () => {
		const failing = pr({
			number: 139,
			statusCheckRollup: [
				{
					__typename: "StatusContext",
					context: "renovate/artifacts",
					state: "FAILURE",
				},
			],
		});
		const { gh, calls } = fakeGh({
			prs: [failing],
			comments: {
				139: [
					{
						user: { login: "renovate[bot]" },
						body: "Artifact update for serde_json resolved to version 1.0.157, which is a pending version that has not yet passed the Minimum Release Age threshold.",
					},
				],
			},
		});
		const result = await processRepository("o/r", { gh, dryRun: false });
		expect(result).toContain("ラベル付与: minimum-release-age");
		expect(addedLabels(calls)).toEqual([
			[
				"api",
				"repos/o/r/issues/139/labels",
				"-X",
				"POST",
				"-f",
				"labels[]=minimum-release-age",
			],
		]);
		expect(merged(calls)).toHaveLength(0);
	});

	it("dry-run ではラベル付与 API を呼ばずに予定だけ表示する", async () => {
		const failing = pr({
			number: 174,
			statusCheckRollup: [
				{
					__typename: "CheckRun",
					status: "COMPLETED",
					conclusion: "FAILURE",
					detailsUrl: "https://github.com/o/r/actions/runs/100/job/200",
				},
			],
		});
		const { gh, calls } = fakeGh({
			prs: [failing],
			jobLogs: {
				"200":
					"error: [Hilt] Provided Metadata instance has version 2.5.0, while maximum supported version is 2.4.0.",
			},
		});
		const result = await processRepository("o/r", { gh, dryRun: true });
		expect(result).toContain("dry-run ラベル: kotlin-toolchain-incompatible");
		expect(addedLabels(calls)).toHaveLength(0);
	});

	it("実行中チェックのみの PR はログ取得もラベル付与もしない", async () => {
		const running = pr({
			number: 5,
			statusCheckRollup: [
				{
					__typename: "CheckRun",
					status: "IN_PROGRESS",
					conclusion: "",
					detailsUrl: "https://github.com/o/r/actions/runs/100/job/200",
				},
			],
		});
		const { gh, calls } = fakeGh({ prs: [running] });
		await processRepository("o/r", { gh, dryRun: false });
		expect(calls.some((args) => args[0] === "run")).toBe(false);
		expect(addedLabels(calls)).toHaveLength(0);
	});

	it("先頭 PR が CI 失敗でスキップされ後続がマージされる場合も、先頭 PR へラベル付与する", async () => {
		const failing = pr({
			number: 1,
			createdAt: "2026-11-01T00:00:00Z",
			statusCheckRollup: [
				{
					__typename: "StatusContext",
					context: "renovate/stability-days",
					state: "PENDING",
				},
			],
		});
		const ready = pr({
			number: 2,
			createdAt: "2026-11-02T00:00:00Z",
			headRefOid: "bbb",
		});
		const { gh, calls } = fakeGh({ prs: [failing, ready] });
		const result = await processRepository("o/r", { gh, dryRun: false });
		expect(result).toContain("マージ: #2");
		expect(result).toContain("ラベル付与: #1=minimum-release-age");
		expect(merged(calls)).toHaveLength(1);
		expect(addedLabels(calls)).toHaveLength(1);
	});

	it("ラベル付与 API が失敗しても警告を出して残りの診断と後続 PR のマージを継続する", async () => {
		const failingFirst = pr({
			number: 1,
			createdAt: "2026-11-01T00:00:00Z",
			statusCheckRollup: [
				{
					__typename: "StatusContext",
					context: "renovate/stability-days",
					state: "PENDING",
				},
			],
		});
		const failingSecond = pr({
			number: 2,
			createdAt: "2026-11-02T00:00:00Z",
			statusCheckRollup: [
				{
					__typename: "StatusContext",
					context: "renovate/stability-days",
					state: "PENDING",
				},
			],
		});
		const ready = pr({
			number: 3,
			createdAt: "2026-11-03T00:00:00Z",
			headRefOid: "ccc",
		});
		const warn = vi.fn();
		const { gh: baseGh, calls } = fakeGh({
			prs: [failingFirst, failingSecond, ready],
		});
		const gh = vi.fn(async (args: string[]) => {
			if (args[0] === "api" && args[1] === "repos/o/r/issues/1/labels") {
				throw new Error("HTTP 503 Service Unavailable");
			}
			return baseGh(args);
		});
		const result = await processRepository("o/r", { gh, dryRun: false, warn });
		expect(result).toContain("マージ: #3");
		expect(result).toContain("ラベル付与: #2=minimum-release-age");
		expect(result).not.toContain("#1=");
		expect(merged(calls)).toHaveLength(1);
		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0][0]).toContain("o/r#1");
		expect(warn.mock.calls[0][0]).toContain("HTTP 503 Service Unavailable");
	});
});

describe("listRepositories", () => {
	it("App のインストール先を installation API から取得する", async () => {
		const { gh } = fakeGh({});
		gh.mockResolvedValueOnce("o/a\no/b\n");
		await expect(listRepositories(gh)).resolves.toEqual(["o/a", "o/b"]);
		expect(gh.mock.calls[0][0]).toContain("/installation/repositories");
	});
});

describe("renderSummary", () => {
	const row = (repo: string, result: string, failed = false) => ({
		repo,
		result,
		failed,
	});

	it.each([
		["実マージ", false, "## Global Automerge\n"],
		["dry-run", true, "## Global Automerge (dry-run)\n"],
	])("%s の見出しを付ける", (_name, dryRun, heading) => {
		expect(renderSummary([], { dryRun })).toContain(heading);
	});

	it("候補なしは件数にまとめ、動きのあったものだけを表にする", () => {
		const markdown = renderSummary(
			[
				row("o/a", NO_CANDIDATES),
				row("o/b", NO_CANDIDATES),
				row("o/c", "マージ: #1 chore: update foo (Priority 1)"),
				row("o/d", "エラー: 権限不足", true),
			],
			{ dryRun: false },
		);
		expect(markdown).toContain("対象 4 件 / 候補 PR なし 2 件 / 失敗 1 件");
		expect(markdown).toContain(
			"| o/c | マージ: #1 chore: update foo (Priority 1) |",
		);
		expect(markdown).toContain("| o/d | エラー: 権限不足 |");
		expect(markdown).not.toContain("| o/a |");
	});

	it("全件が候補なしなら表を出さない", () => {
		const markdown = renderSummary([row("o/a", NO_CANDIDATES)], {
			dryRun: false,
		});
		expect(markdown).not.toContain("| リポジトリ |");
	});

	it.each([
		["パイプ", "a | b", "a \\| b"],
		["改行", "a\nb", "a b"],
	])("表を壊す文字（%s）をエスケープする", (_name, input, expected) => {
		const markdown = renderSummary([row("o/a", input)], { dryRun: false });
		expect(markdown).toContain(`| o/a | ${expected} |`);
	});

	it("長すぎる結果は切り詰める", () => {
		const markdown = renderSummary([row("o/a", "x".repeat(1000), true)], {
			dryRun: false,
		});
		expect(markdown).toContain(`${"x".repeat(300)}…`);
		expect(markdown).not.toContain("x".repeat(301));
	});
});

describe("main", () => {
	it("1 件が失敗しても残りを処理し、終了コード 1 で失敗を伝える", async () => {
		const log = vi.fn();
		const gh = vi.fn(async (args: string[]) => {
			if (args.includes("/installation/repositories")) return "o/bad\no/good\n";
			if (args.includes("o/bad")) throw new Error("権限不足");
			return "[]";
		});
		await expect(main([], { gh, log })).resolves.toBe(1);
		expect(log).toHaveBeenCalledWith("o/bad: エラー: 権限不足");
		expect(log).toHaveBeenCalledWith("o/good: 候補 PR なし");
	});

	it("--repo で対象を 1 件に限定し、一覧 API を呼ばない", async () => {
		const log = vi.fn();
		const { gh, calls } = fakeGh({ prs: [] });
		await expect(main(["--repo", "o/only"], { gh, log })).resolves.toBe(0);
		expect(
			calls.some((args) => args.includes("/installation/repositories")),
		).toBe(false);
	});

	it("実行の最後に、全リポジトリの結果を Summary として 1 回渡す", async () => {
		const summary = vi.fn();
		const gh = vi.fn(async (args: string[]) => {
			if (args.includes("/installation/repositories")) return "o/bad\no/good\n";
			if (args.includes("o/bad")) throw new Error("権限不足");
			return "[]";
		});
		await main(["--dry-run"], { gh, log: vi.fn(), summary });
		expect(summary).toHaveBeenCalledTimes(1);
		const markdown = summary.mock.calls[0][0];
		expect(markdown).toContain("## Global Automerge (dry-run)");
		expect(markdown).toContain("| o/bad | エラー: 権限不足 |");
		expect(markdown).not.toContain("o/good");
	});

	it("--repo に値が無ければエラーにする", async () => {
		const { gh } = fakeGh({});
		await expect(main(["--repo"], { gh, log: vi.fn() })).rejects.toThrow(
			"--repo",
		);
	});
});
