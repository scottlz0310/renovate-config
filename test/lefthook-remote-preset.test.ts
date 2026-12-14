import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getConfig } from "renovate/dist/config/defaults.js";
import { GlobalConfig } from "renovate/dist/config/global.js";
import { mergeChildConfig } from "renovate/dist/config/utils.js";
import { extractPackageFile as extractRegex } from "renovate/dist/modules/manager/custom/regex/index.js";
import { extractPackageFile as extractActions } from "renovate/dist/modules/manager/github-actions/extract.js";
import { applyPackageRules } from "renovate/dist/util/package-rules/index.js";
import { matchRegexOrGlobList } from "renovate/dist/util/string-match.js";
import { doAutoReplace } from "renovate/dist/workers/repository/update/branch/auto-replace.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const preset = JSON.parse(
	readFileSync(new URL("../presets/default.json", import.meta.url), "utf8"),
);
const manager = preset.customManagers[0];
const sha = "267db965d6e11235c6d2bc227a5056d4e8c3efd4";

function lefthook(gitUrl: string, ref: string, eol = "\n") {
	return [
		"remotes:",
		`  - git_url: ${gitUrl}`,
		`    ref: ${ref}`,
		"    configs:",
		"      - lefthook/workflow-lint.yml",
		"",
	].join(eol);
}

function extract(content: string) {
	return (
		extractRegex(content, "lefthook.yml", {
			...manager,
			manager: "regex",
		})?.deps ?? []
	);
}

describe("lefthook remotes の ref の追跡", () => {
	// github-actions の抽出は localDir を読む。内部の Git 処理が checkout を壊さないよう、空の一時領域を渡す。
	let localDir: string;
	beforeAll(() => {
		localDir = mkdtempSync(join(tmpdir(), "lefthook-remote-"));
		GlobalConfig.set({ localDir });
	});
	afterAll(() => {
		GlobalConfig.reset();
		rmSync(localDir, { recursive: true, force: true });
	});

	it.each([
		["lefthook.yml", true],
		[".lefthook.yml", true],
		["sub/lefthook.yaml", true],
		["lefthook/workflow-lint.yml", false],
		["not-lefthook.yml", false],
	])("%s を対象にする: %s", (path, expected) => {
		expect(matchRegexOrGlobList(path, manager.managerFilePatterns)).toBe(
			expected,
		);
	});

	it.each([
		["https://github.com/scottlz0310/.github", "v2.0.0", "\n"],
		["https://github.com/scottlz0310/.github", "v2.0.0", "\r\n"],
		["https://github.com/scottlz0310/.github.git", '"2.0.0"', "\n"],
	])("%s の %s を抽出する", (gitUrl, ref, eol) => {
		expect(extract(lefthook(gitUrl, ref, eol))).toEqual([
			expect.objectContaining({
				depName: "scottlz0310/.github",
				currentValue: ref.replaceAll('"', ""),
				datasource: "github-tags",
			}),
		]);
	});

	it.each([
		["移動タグ", "https://github.com/scottlz0310/.github", "v1"],
		["ブランチ", "https://github.com/scottlz0310/.github", "main"],
		[
			"プレリリースタグ",
			"https://github.com/scottlz0310/.github",
			"v2.0.0-rc.1",
		],
		[
			"版で始まるブランチ",
			"https://github.com/scottlz0310/.github",
			'"v2.0.0-maintenance"',
		],
		["4 桁の版", "https://github.com/scottlz0310/.github", "2.0.0.1"],
		["GitHub 以外", "https://example.com/scottlz0310/.github", "v2.0.0"],
	])("%s は対象にしない", (_, gitUrl, ref) => {
		expect(extract(lefthook(gitUrl, ref))).toEqual([]);
	});

	it.each(["\n", "\r\n"])(
		"ref だけを新しいタグに置き換える（改行 %j）",
		async (eol) => {
			const content = lefthook(
				"https://github.com/scottlz0310/.github",
				"v2.0.0",
				eol,
			);
			const [dep] = extract(content);

			const updated = await doAutoReplace(
				{
					...getConfig(),
					...manager,
					...dep,
					manager: "regex",
					packageFile: "lefthook.yml",
					depIndex: 0,
					newValue: "v2.1.0",
				},
				content,
				false,
			);

			expect(updated).toBe(content.replace("ref: v2.0.0", "ref: v2.1.0"));
		},
	);

	it.each([
		['"v2.0.0"', '"v2.1.0"'],
		["'v2.0.0'", "'v2.1.0'"],
		["v2.0.0 # 共有 lint", "v2.1.0 # 共有 lint"],
		['"v2.0.0"  # 共有 lint', '"v2.1.0"  # 共有 lint'],
	])("ref: %s の引用符と行末コメントを保って更新する", async (ref, next) => {
		const content = lefthook("https://github.com/scottlz0310/.github", ref);
		const [dep] = extract(content);

		const updated = await doAutoReplace(
			{
				...getConfig(),
				...manager,
				...dep,
				manager: "regex",
				packageFile: "lefthook.yml",
				depIndex: 0,
				newValue: "v2.1.0",
			},
			content,
			false,
		);

		expect(updated).toBe(content.replace(ref, next));
	});

	it("ファイル末尾に改行が無くても抽出する", () => {
		const content = lefthook(
			"https://github.com/scottlz0310/.github",
			"v2.0.0",
		).split("\n    configs:")[0];

		expect(extract(content)).toHaveLength(1);
	});

	it("commit 時の ref と CI の action を同じグループにする", async () => {
		const workflow = [
			"jobs:",
			"  lint:",
			"    runs-on: ubuntu-latest",
			"    steps:",
			`      - uses: scottlz0310/.github/actions/workflow-lint@${sha} # v2.0.0`,
			"",
		].join("\n");
		const config = mergeChildConfig(getConfig(), preset);
		const extracted = await extractActions(
			workflow,
			".github/workflows/ci.yml",
		);
		const actionDeps = extracted?.deps.filter(
			(dep) => dep.depName === "scottlz0310/.github",
		);
		expect(actionDeps).toHaveLength(1);
		const [remoteDep] = extract(
			lefthook("https://github.com/scottlz0310/.github", "v2.0.0"),
		);

		const groups = [];
		for (const dep of [
			{ ...actionDeps?.[0], manager: "github-actions" },
			{ ...remoteDep, manager: "regex" },
		]) {
			const applied = await applyPackageRules({
				...config,
				...dep,
				packageName: dep.packageName ?? dep.depName,
				updateType: "minor",
			});
			groups.push(applied.groupName);
		}

		expect(groups).toEqual(["shared lint", "shared lint"]);
	});
});
