import { readFileSync } from "node:fs";
import { getConfig } from "renovate/dist/config/defaults.js";
import { GlobalConfig } from "renovate/dist/config/global.js";
import { resolveConfigPresets } from "renovate/dist/config/presets/index.js";
import { mergeChildConfig } from "renovate/dist/config/utils.js";
import { get as getVersioning } from "renovate/dist/modules/versioning/index.js";
import { init, reset } from "renovate/dist/util/cache/memory/index.js";
import { GithubHttp } from "renovate/dist/util/http/github.js";
import { applyPackageRules } from "renovate/dist/util/package-rules/index.js";
import { matchRegexOrGlob } from "renovate/dist/util/string-match.js";
import { filterInternalChecks } from "renovate/dist/workers/repository/process/lookup/filter-checks.js";
import { branchifyUpgrades } from "renovate/dist/workers/repository/updates/branchify.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isCandidate } from "../scripts/global-automerge.js";

interface PackageRule {
	matchPackageNames?: string[];
	matchUpdateTypes?: string[];
	groupName?: string;
	minimumReleaseAge?: string;
	separateMinorPatch?: boolean;
	addLabels?: string[];
}

const prefix = "github>scottlz0310/renovate-config";

function readPreset(path: string) {
	return JSON.parse(
		readFileSync(new URL(`../${path}.json`, import.meta.url), "utf8"),
	);
}

const preset = readPreset("presets/languages/android") as {
	packageRules: PackageRule[];
};

const toolchainRule = preset.packageRules.find(
	(rule) => rule.groupName === "Android Kotlin toolchain",
);

async function resolveDefaultAndAndroid() {
	const { config } = await resolveConfigPresets({
		repository: "another-owner/android-app",
		extends: [
			`${prefix}//presets/default`,
			`${prefix}//presets/languages/android`,
		],
	});
	return mergeChildConfig(getConfig(), config);
}

interface CandidateSpec {
	depName: string;
	currentVersion: string;
	newVersion: string;
	updateType: "major" | "minor" | "patch";
	ageDays: number;
}

async function simulateBranches(candidates: CandidateSpec[]) {
	const config = await resolveDefaultAndAndroid();
	const versioningApi = getVersioning("gradle");
	const nowMs = Date.now();
	const deps = [];

	for (const candidate of candidates) {
		const releaseTimestamp = new Date(
			nowMs - candidate.ageDays * 24 * 60 * 60 * 1000,
		).toISOString();
		const depBase = {
			...config,
			manager: "gradle",
			packageFile: "gradle/libs.versions.toml",
			datasource: "maven",
			depName: candidate.depName,
			packageName: candidate.depName,
			currentValue: candidate.currentVersion,
			currentVersion: candidate.currentVersion,
		};
		const depConfig = await applyPackageRules(depBase);
		const checked = await filterInternalChecks(
			depConfig,
			versioningApi,
			candidate.updateType,
			[{ version: candidate.newVersion, releaseTimestamp }],
		);
		const updates =
			checked.release && !checked.pendingChecks
				? [
						{
							newVersion: checked.release.version,
							newValue: checked.release.version,
							releaseTimestamp: checked.release.releaseTimestamp,
							updateType: candidate.updateType,
						},
					]
				: [];
		deps.push({
			depName: candidate.depName,
			packageName: candidate.depName,
			datasource: "maven",
			currentValue: candidate.currentVersion,
			currentVersion: candidate.currentVersion,
			updates,
		});
	}

	const { branches } = await branchifyUpgrades(
		{ ...config, repoIsOnboarded: true, errors: [], warnings: [] },
		{
			gradle: [
				{
					packageFile: "gradle/libs.versions.toml",
					deps,
				},
			],
		},
	);
	return branches;
}

describe("Android プリセットの Kotlin / KSP / Hilt 連携ルール", () => {
	it.each([
		["org.jetbrains.kotlin.android", true],
		["org.jetbrains.kotlin.plugin.compose", true],
		["org.jetbrains.kotlin:kotlin-stdlib", true],
		["com.google.devtools.ksp", true],
		["com.google.devtools.ksp:symbol-processing-api", true],
		["com.google.dagger.hilt.android", true],
		["com.google.dagger:hilt-android", true],
		["com.google.dagger:hilt-compiler", true],
		["androidx.hilt:hilt-navigation-compose", false],
		["com.android.application", false],
	])("Android Kotlin toolchain グループの対象 %s: %s", (pkg, expected) => {
		expect(toolchainRule?.matchPackageNames).toBeDefined();
		expect(toolchainRule?.separateMinorPatch).toBe(false);
		const matched = toolchainRule?.matchPackageNames?.some((pattern) =>
			matchRegexOrGlob(pkg, pattern),
		);
		expect(matched).toBe(expected);
	});

	it("Android Kotlin toolchain グループに kotlin-toolchain ラベルが付与される", () => {
		expect(toolchainRule?.addLabels).toEqual(["kotlin-toolchain"]);
	});

	it("Android プリセット側に個別の minimumReleaseAge 上書きを持たない", () => {
		expect(
			preset.packageRules.some((rule) => rule.minimumReleaseAge !== undefined),
		).toBe(false);
	});
});

describe("default + android 合成時の待機判定とブランチ生成の回帰テスト", () => {
	beforeEach(() => {
		init();
		GlobalConfig.set({
			platform: "github",
			endpoint: "https://api.github.com/",
		});
		vi.spyOn(GithubHttp.prototype, "getJsonUnchecked").mockImplementation(
			async (url: string) => {
				const path = url.replace(
					/^(?:https:\/\/api\.github\.com\/)?repos\/scottlz0310\/renovate-config\/contents\//,
					"",
				);
				if (path === url || !/^(default|presets\/[\w/-]+)\.json$/.test(path)) {
					throw new Error(`想定外のプリセット取得先: ${url}`);
				}
				return {
					body: {
						content: Buffer.from(
							JSON.stringify(readPreset(path.slice(0, -5))),
						).toString("base64"),
					},
				};
			},
		);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		reset();
		GlobalConfig.reset();
	});

	it("公開後 2 日の Kotlin / KSP / Hilt は default の 3 日待機によりすべて保留される", async () => {
		const branches = await simulateBranches([
			{
				depName: "org.jetbrains.kotlin.android",
				currentVersion: "2.4.21",
				newVersion: "2.5.0",
				updateType: "minor",
				ageDays: 2,
			},
			{
				depName: "com.google.devtools.ksp",
				currentVersion: "2.4.21-1.0.30",
				newVersion: "2.5.0-1.0.31",
				updateType: "minor",
				ageDays: 2,
			},
			{
				depName: "com.google.dagger:hilt-android",
				currentVersion: "2.60.1",
				newVersion: "2.60.2",
				updateType: "patch",
				ageDays: 2,
			},
		]);

		expect(branches).toHaveLength(0);
	});

	it("公開後 4 日で Kotlin minor・KSP minor・Hilt patch が同一ブランチにまとまる", async () => {
		const branches = await simulateBranches([
			{
				depName: "org.jetbrains.kotlin.android",
				currentVersion: "2.4.21",
				newVersion: "2.5.0",
				updateType: "minor",
				ageDays: 4,
			},
			{
				depName: "com.google.devtools.ksp",
				currentVersion: "2.4.21-1.0.30",
				newVersion: "2.5.0-1.0.31",
				updateType: "minor",
				ageDays: 4,
			},
			{
				depName: "com.google.dagger:hilt-android",
				currentVersion: "2.60.1",
				newVersion: "2.60.2",
				updateType: "patch",
				ageDays: 4,
			},
		]);

		expect(branches).toHaveLength(1);
		expect(branches[0]?.groupName).toBe("Android Kotlin toolchain");
		expect(branches[0]?.addLabels).toEqual(
			expect.arrayContaining(["automerge-candidate", "kotlin-toolchain"]),
		);
		const depNames = branches[0]?.upgrades.map((u) => u.depName).sort();
		expect(depNames).toEqual([
			"com.google.dagger:hilt-android",
			"com.google.devtools.ksp",
			"org.jetbrains.kotlin.android",
		]);
	});

	it.each([
		[
			"org.jetbrains.kotlin.android",
			"minor",
			true,
			["automerge-candidate", "kotlin-toolchain"],
		],
		[
			"com.google.devtools.ksp",
			"patch",
			true,
			["automerge-candidate", "kotlin-toolchain"],
		],
		[
			"com.google.dagger:hilt-android",
			"major",
			false,
			["kotlin-toolchain", "major-manual-review"],
		],
		["com.android.application", "minor", true, ["automerge-candidate"]],
	] as const)(
		"default + android 合成時のラベル付与とオートマージ判定: %s (%s)",
		async (depName, updateType, expectedCandidate, expectedAddLabels) => {
			const config = await resolveDefaultAndAndroid();
			const result = await applyPackageRules({
				...config,
				manager: "gradle",
				packageFile: "gradle/libs.versions.toml",
				datasource: "maven",
				depName,
				packageName: depName,
				updateType,
			});
			expect([...(result.addLabels ?? [])].sort()).toEqual(
				[...expectedAddLabels].sort(),
			);
			const labels = [
				...(config.labels ?? []),
				...(result.addLabels ?? []),
			].map((name: string) => ({ name }));
			expect(
				isCandidate({
					labels,
					isDraft: false,
					isCrossRepository: false,
					headRefName: "renovate/android-kotlin-toolchain",
					author: { login: "app/renovate" },
					baseRefName: "main",
				}),
			).toBe(expectedCandidate);
		},
	);
});
