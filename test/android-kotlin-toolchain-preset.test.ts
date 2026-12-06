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

interface PackageRule {
	matchPackageNames?: string[];
	matchUpdateTypes?: string[];
	groupName?: string;
	minimumReleaseAge?: string;
	separateMinorPatch?: boolean;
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

const toolchainWaitRule = preset.packageRules.find(
	(rule) => rule.minimumReleaseAge === "14 days",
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

	it.each([
		["org.jetbrains.kotlin.android", true],
		["org.jetbrains.kotlin.plugin.compose", true],
		["org.jetbrains.kotlin:kotlin-stdlib", true],
		["com.google.devtools.ksp", true],
		["com.google.devtools.ksp:symbol-processing-api", true],
		["com.google.dagger:hilt-android", false],
	])("Kotlin / KSP minor/major 14 日待機の対象 %s: %s", (pkg, expected) => {
		expect(toolchainWaitRule).toBeDefined();
		expect(toolchainWaitRule?.matchUpdateTypes).toEqual(["major", "minor"]);
		const matched = toolchainWaitRule?.matchPackageNames?.some((pattern) =>
			matchRegexOrGlob(pkg, pattern),
		);
		expect(matched).toBe(expected);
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

	it("公開後 5 日の Kotlin minor / KSP minor はどちらも保留され KSP が単独先行しない", async () => {
		const branches = await simulateBranches([
			{
				depName: "org.jetbrains.kotlin.android",
				currentVersion: "2.4.21",
				newVersion: "2.5.0",
				updateType: "minor",
				ageDays: 5,
			},
			{
				depName: "com.google.devtools.ksp",
				currentVersion: "2.4.21-1.0.30",
				newVersion: "2.5.0-1.0.31",
				updateType: "minor",
				ageDays: 5,
			},
		]);

		expect(branches).toHaveLength(0);
	});

	it("公開後 15 日で Kotlin minor・KSP minor・Hilt patch が同一ブランチにまとまる", async () => {
		const branches = await simulateBranches([
			{
				depName: "org.jetbrains.kotlin.android",
				currentVersion: "2.4.21",
				newVersion: "2.5.0",
				updateType: "minor",
				ageDays: 15,
			},
			{
				depName: "com.google.devtools.ksp",
				currentVersion: "2.4.21-1.0.30",
				newVersion: "2.5.0-1.0.31",
				updateType: "minor",
				ageDays: 15,
			},
			{
				depName: "com.google.dagger:hilt-android",
				currentVersion: "2.60.1",
				newVersion: "2.60.2",
				updateType: "patch",
				ageDays: 15,
			},
		]);

		expect(branches).toHaveLength(1);
		expect(branches[0]?.groupName).toBe("Android Kotlin toolchain");
		const depNames = branches[0]?.upgrades.map((u) => u.depName).sort();
		expect(depNames).toEqual([
			"com.google.dagger:hilt-android",
			"com.google.devtools.ksp",
			"org.jetbrains.kotlin.android",
		]);
	});

	it("公開後 5 日の Kotlin patch・KSP patch は 3 日待機を通過して同一ブランチにまとまる", async () => {
		const branches = await simulateBranches([
			{
				depName: "org.jetbrains.kotlin.android",
				currentVersion: "2.4.20",
				newVersion: "2.4.21",
				updateType: "patch",
				ageDays: 5,
			},
			{
				depName: "com.google.devtools.ksp",
				currentVersion: "2.4.20-1.0.29",
				newVersion: "2.4.21-1.0.30",
				updateType: "patch",
				ageDays: 5,
			},
		]);

		expect(branches).toHaveLength(1);
		expect(branches[0]?.groupName).toBe("Android Kotlin toolchain");
		const depNames = branches[0]?.upgrades.map((u) => u.depName).sort();
		expect(depNames).toEqual([
			"com.google.devtools.ksp",
			"org.jetbrains.kotlin.android",
		]);
	});
});
