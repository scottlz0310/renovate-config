import { readFileSync } from "node:fs";
import { matchRegexOrGlob } from "renovate/dist/util/string-match.js";
import { describe, expect, it } from "vitest";

interface PackageRule {
	matchPackageNames?: string[];
	matchUpdateTypes?: string[];
	groupName?: string;
	minimumReleaseAge?: string;
}

const preset = JSON.parse(
	readFileSync(
		new URL("../presets/languages/android.json", import.meta.url),
		"utf8",
	),
) as { packageRules: PackageRule[] };

const toolchainRule = preset.packageRules.find(
	(rule) => rule.groupName === "Android Kotlin toolchain",
);

const kotlinWaitRule = preset.packageRules.find(
	(rule) => rule.minimumReleaseAge === "14 days",
);

describe("Android プリセットの Kotlin / Hilt 連携ルール", () => {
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
		const matched = toolchainRule?.matchPackageNames?.some((pattern) =>
			matchRegexOrGlob(pkg, pattern),
		);
		expect(matched).toBe(expected);
	});

	it.each([
		["org.jetbrains.kotlin.android", true],
		["org.jetbrains.kotlin.plugin.compose", true],
		["org.jetbrains.kotlin:kotlin-stdlib", true],
		["com.google.dagger:hilt-android", false],
		["com.google.devtools.ksp", false],
	])("Kotlin minor/major 14 日待機の対象 %s: %s", (pkg, expected) => {
		expect(kotlinWaitRule).toBeDefined();
		expect(kotlinWaitRule?.matchUpdateTypes).toEqual(["major", "minor"]);
		const matched = kotlinWaitRule?.matchPackageNames?.some((pattern) =>
			matchRegexOrGlob(pkg, pattern),
		);
		expect(matched).toBe(expected);
	});
});
