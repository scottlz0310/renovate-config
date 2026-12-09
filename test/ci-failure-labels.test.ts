import { describe, expect, it, vi } from "vitest";
import {
	addLabelsToPr,
	classifyFailureText,
	classifyStatusCheckRollup,
	diagnoseFailureLabels,
	extractActionsJobRef,
	hasDiagnosableCheckIssue,
	LABEL_KOTLIN_TOOLCHAIN_INCOMPATIBLE,
	LABEL_MINIMUM_RELEASE_AGE,
	LABEL_TRANSIENT_CI_FAILURE,
	stripAnsi,
} from "../scripts/ci-failure-labels.js";

describe("stripAnsi", () => {
	it("ANSI エスケープシーケンスを除去する", () => {
		const esc = String.fromCharCode(27);
		expect(stripAnsi(`${esc}[1;31merror:${esc}[0m [Hilt] failed`)).toBe(
			"error: [Hilt] failed",
		);
	});
});

describe("extractActionsJobRef", () => {
	it.each([
		[
			"通常の Actions ジョブ URL",
			"https://github.com/scottlz0310/costcalc/actions/runs/48406830891/job/148671288666",
			{ runId: "48406830891", jobId: "148671288666" },
		],
		[
			"クエリ文字列付き URL",
			"https://github.com/o/r/actions/runs/123/job/456?pr=10",
			{ runId: "123", jobId: "456" },
		],
		["外部サービスの URL", "https://app.codecov.io/gh/o/r/pull/1", null],
		["空文字", "", null],
		["undefined", undefined, null],
	])("%s", (_name, url, expected) => {
		expect(extractActionsJobRef(url)).toEqual(expected);
	});
});

describe("hasDiagnosableCheckIssue", () => {
	it.each([
		["チェック 0 件", [], false],
		[
			"成功のみ",
			[{ __typename: "CheckRun", status: "COMPLETED", conclusion: "SUCCESS" }],
			false,
		],
		[
			"実行中 CheckRun のみ",
			[{ __typename: "CheckRun", status: "IN_PROGRESS", conclusion: "" }],
			false,
		],
		[
			"通常 StatusContext の PENDING のみ",
			[{ __typename: "StatusContext", context: "ci/build", state: "PENDING" }],
			false,
		],
		[
			"renovate/stability-days の PENDING",
			[
				{
					__typename: "StatusContext",
					context: "renovate/stability-days",
					state: "PENDING",
				},
			],
			true,
		],
		[
			"renovate/artifacts の FAILURE",
			[
				{
					__typename: "StatusContext",
					context: "renovate/artifacts",
					state: "FAILURE",
				},
			],
			true,
		],
		[
			"失敗 CheckRun を含む",
			[{ __typename: "CheckRun", status: "COMPLETED", conclusion: "FAILURE" }],
			true,
		],
	])("%s -> %s", (_name, rollup, expected) => {
		expect(hasDiagnosableCheckIssue(rollup)).toBe(expected);
	});
});

describe("classifyStatusCheckRollup", () => {
	it.each([
		[
			"renovate/stability-days が PENDING",
			[
				{
					__typename: "StatusContext",
					context: "renovate/stability-days",
					state: "PENDING",
				},
			],
			[LABEL_MINIMUM_RELEASE_AGE],
		],
		[
			"renovate/stability-days が SUCCESS",
			[
				{
					__typename: "StatusContext",
					context: "renovate/stability-days",
					state: "SUCCESS",
				},
			],
			[],
		],
		[
			"renovate/artifacts の FAILURE のみでは確定しない",
			[
				{
					__typename: "StatusContext",
					context: "renovate/artifacts",
					state: "FAILURE",
				},
			],
			[],
		],
	])("%s", (_name, rollup, expected) => {
		expect(classifyStatusCheckRollup(rollup)).toEqual(expected);
	});
});

describe("classifyFailureText", () => {
	const esc = String.fromCharCode(27);

	it.each([
		[
			"Renovate artifact update problem (実測: md-peruse#338)",
			"Artifact update for serde_json resolved to version 1.0.157, which is a pending version that has not yet passed the Minimum Release Age threshold.",
			[LABEL_MINIMUM_RELEASE_AGE],
		],
		[
			"Bun minimumReleaseAge",
			"error: All versions of foo blocked by minimum-release-age",
			[LABEL_MINIMUM_RELEASE_AGE],
		],
		[
			"pnpm ERR_PNPM_NO_MATURE_MATCHING_VERSION",
			"ERR_PNPM_NO_MATURE_MATCHING_VERSION 1 version does not meet the minimumReleaseAge constraint",
			[LABEL_MINIMUM_RELEASE_AGE],
		],
		[
			"pnpm ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION",
			"ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION",
			[LABEL_MINIMUM_RELEASE_AGE],
		],
		[
			"Cargo global-min-publish-age",
			"version 1.0.157 is too new (published 1 days ago, minimum age 3 days)\nhelp: to preserve the min-publish-age, downgrade the requirement",
			[LABEL_MINIMUM_RELEASE_AGE],
		],
		[
			"Hilt Kotlin metadata version 不整合 (実測: costcalc#174)",
			`error: ${esc}[1;31m[Hilt]${esc}[0m Provided Metadata instance has version 2.5.0, while maximum supported version is 2.4.0. To support newer versions, update the kotlin-metadata-jvm library.`,
			[LABEL_KOTLIN_TOOLCHAIN_INCOMPATIBLE],
		],
		[
			"Kotlin コンパイラ非互換",
			"Class 'foo.Bar' was compiled with an incompatible version of Kotlin. The binary version of its metadata is 2.5.0, expected version is 2.3.0.",
			[LABEL_KOTLIN_TOOLCHAIN_INCOMPATIBLE],
		],
		[
			"KSP と Kotlin の非互換",
			"KSP 2.3.0-1.0.30 is incompatible with Kotlin 2.5.0",
			[LABEL_KOTLIN_TOOLCHAIN_INCOMPATIBLE],
		],
		[
			"HTTP 503 Service Unavailable",
			"npm error 503 Service Unavailable - GET https://registry.npmjs.org/foo",
			[LABEL_TRANSIENT_CI_FAILURE],
		],
		[
			"HTTP status code 502",
			"Download failed with HTTP 502 from registry",
			[LABEL_TRANSIENT_CI_FAILURE],
		],
		[
			"ネットワーク ETIMEDOUT",
			"request to https://registry.npmjs.org/foo failed, reason: connect ETIMEDOUT 104.16.0.1:443",
			[LABEL_TRANSIENT_CI_FAILURE],
		],
		[
			"GitHub API rate limit",
			"API rate limit exceeded for installation",
			[LABEL_TRANSIENT_CI_FAILURE],
		],
		[
			"通常のテスト失敗では誤検知しない",
			"AssertionError: expected 503 to equal 200\nTest timed out after 5000ms\nTypeError: Cannot read properties of undefined",
			[],
		],
		["空文字", "", []],
	])("%s", (_name, text, expected) => {
		expect(classifyFailureText(text)).toEqual(expected);
	});
});

describe("diagnoseFailureLabels", () => {
	it("renovate/artifacts 失敗時は Renovate のコメントのみから診断し、他者コメントは無視する", async () => {
		const gh = vi.fn(async (args: string[]) => {
			if (args.includes("repos/o/r/issues/338/comments")) {
				return JSON.stringify([
					[
						{
							user: { login: "someone" },
							body: "503 Service Unavailable",
						},
						{
							user: { login: "renovate[bot]" },
							body: "Artifact update for serde_json resolved to version 1.0.157, which is a pending version that has not yet passed the Minimum Release Age threshold.",
						},
					],
				]);
			}
			throw new Error(`想定外の呼び出し: ${args.join(" ")}`);
		});

		const labels = await diagnoseFailureLabels(
			"o/r",
			{
				number: 338,
				labels: [{ name: "automerge-candidate" }],
				statusCheckRollup: [
					{
						__typename: "StatusContext",
						context: "renovate/artifacts",
						state: "FAILURE",
					},
				],
			},
			{ gh },
		);

		expect(labels).toEqual([LABEL_MINIMUM_RELEASE_AGE]);
	});

	it("失敗 CheckRun の Actions ジョブログから診断し、同一ジョブを重複取得しない", async () => {
		const gh = vi.fn(async (args: string[]) => {
			if (args[0] === "run" && args[1] === "view") {
				return "error: [Hilt] Provided Metadata instance has version 2.5.0, while maximum supported version is 2.4.0.";
			}
			throw new Error(`想定外の呼び出し: ${args.join(" ")}`);
		});

		const labels = await diagnoseFailureLabels(
			"o/r",
			{
				number: 174,
				labels: [{ name: "automerge-candidate" }],
				statusCheckRollup: [
					{
						__typename: "CheckRun",
						status: "COMPLETED",
						conclusion: "FAILURE",
						detailsUrl: "https://github.com/o/r/actions/runs/100/job/200",
					},
					{
						__typename: "CheckRun",
						status: "COMPLETED",
						conclusion: "FAILURE",
						detailsUrl: "https://github.com/o/r/actions/runs/100/job/200",
					},
					{
						__typename: "CheckRun",
						status: "COMPLETED",
						conclusion: "FAILURE",
						detailsUrl: "https://app.codecov.io/gh/o/r/pull/174",
					},
				],
			},
			{ gh },
		);

		expect(labels).toEqual([LABEL_KOTLIN_TOOLCHAIN_INCOMPATIBLE]);
		expect(gh).toHaveBeenCalledTimes(1);
		expect(gh).toHaveBeenCalledWith([
			"run",
			"view",
			"100",
			"-R",
			"o/r",
			"--job",
			"200",
			"--log-failed",
		]);
	});

	it("既に PR に付いているラベルは返さない", async () => {
		const gh = vi.fn();
		const labels = await diagnoseFailureLabels(
			"o/r",
			{
				number: 1,
				labels: [
					{ name: "automerge-candidate" },
					{ name: LABEL_MINIMUM_RELEASE_AGE },
				],
				statusCheckRollup: [
					{
						__typename: "StatusContext",
						context: "renovate/stability-days",
						state: "PENDING",
					},
				],
			},
			{ gh },
		);
		expect(labels).toEqual([]);
		expect(gh).not.toHaveBeenCalled();
	});

	it("ログ取得に失敗しても警告を出して他のジョブの診断を続ける", async () => {
		const warn = vi.fn();
		const gh = vi.fn(async (args: string[]) => {
			if (args.includes("201")) throw new Error("HTTP 410 Gone");
			if (args.includes("202")) return "connect ETIMEDOUT 104.16.0.1:443";
			throw new Error(`想定外の呼び出し: ${args.join(" ")}`);
		});

		const labels = await diagnoseFailureLabels(
			"o/r",
			{
				number: 10,
				labels: [{ name: "automerge-candidate" }],
				statusCheckRollup: [
					{
						__typename: "CheckRun",
						status: "COMPLETED",
						conclusion: "FAILURE",
						detailsUrl: "https://github.com/o/r/actions/runs/100/job/201",
					},
					{
						__typename: "CheckRun",
						status: "COMPLETED",
						conclusion: "FAILURE",
						detailsUrl: "https://github.com/o/r/actions/runs/100/job/202",
					},
				],
			},
			{ gh, warn },
		);

		expect(labels).toEqual([LABEL_TRANSIENT_CI_FAILURE]);
		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0][0]).toContain("HTTP 410 Gone");
	});
});

describe("addLabelsToPr", () => {
	it("空配列なら API を呼ばない", async () => {
		const gh = vi.fn();
		await addLabelsToPr("o/r", 1, [], { gh });
		expect(gh).not.toHaveBeenCalled();
	});

	it("REST API の issues/labels エンドポイントへ POST する", async () => {
		const gh = vi.fn(async () => "[]");
		await addLabelsToPr(
			"o/r",
			42,
			[LABEL_MINIMUM_RELEASE_AGE, LABEL_TRANSIENT_CI_FAILURE],
			{ gh },
		);
		expect(gh).toHaveBeenCalledWith([
			"api",
			"repos/o/r/issues/42/labels",
			"-X",
			"POST",
			"-f",
			`labels[]=${LABEL_MINIMUM_RELEASE_AGE}`,
			"-f",
			`labels[]=${LABEL_TRANSIENT_CI_FAILURE}`,
		]);
	});
});
