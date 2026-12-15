import { readFileSync } from "node:fs";
import type { PackageRuleInputConfig } from "renovate/dist/config/types.js";
import { applyPackageRules } from "renovate/dist/util/package-rules/index.js";
import { describe, expect, it } from "vitest";

const { packageRules } = JSON.parse(
	readFileSync(
		new URL("../presets/package-managers/bun.json", import.meta.url),
		"utf8",
	),
);

async function groupName(input: PackageRuleInputConfig) {
	const result = await applyPackageRules(
		{ ...input, packageRules },
		"pre-lookup",
	);
	return result.groupName;
}

describe("package-managers/bun preset", () => {
	it.each([
		{ manager: "bun-version", depName: "Bun", packageName: "bun" },
		{ manager: "mise", depName: "bun", packageName: "oven-sh/bun" },
		{ manager: "dockerfile", depName: "oven/bun", packageName: "oven/bun" },
	])("$manager の Bun 本体は Bun runtime にまとめる", async (input) => {
		expect(await groupName(input)).toBe("Bun runtime");
	});

	it.each([
		{
			manager: "mise",
			depName: "lefthook",
			packageName: "evilmartians/lefthook",
		},
		{ manager: "dockerfile", depName: "golang", packageName: "golang" },
		{ manager: "npm", depName: "bun", packageName: "bun" },
	])("$manager の $depName は Bun runtime にしない", async (input) => {
		expect(await groupName(input)).not.toBe("Bun runtime");
	});
});
