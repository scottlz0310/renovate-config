import { readFileSync } from "node:fs";
import { getConfig } from "renovate/dist/config/defaults.js";
import { GlobalConfig } from "renovate/dist/config/global.js";
import { resolveConfigPresets } from "renovate/dist/config/presets/index.js";
import { mergeChildConfig } from "renovate/dist/config/utils.js";
import platformApis from "renovate/dist/modules/platform/api.js";
import { setPlatformApi } from "renovate/dist/modules/platform/index.js";
import { init, reset } from "renovate/dist/util/cache/memory/index.js";
import { GithubHttp } from "renovate/dist/util/http/github.js";
import { applyPackageRules } from "renovate/dist/util/package-rules/index.js";
import { ensureDependencyDashboard } from "renovate/dist/workers/repository/dependency-dashboard.js";
import { detectVulnerabilityAlerts } from "renovate/dist/workers/repository/init/vulnerability.js";
import { isScheduledNow } from "renovate/dist/workers/repository/update/branch/schedule.js";
import { branchifyUpgrades } from "renovate/dist/workers/repository/updates/branchify.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isCandidate } from "../scripts/global-automerge.js";
import { OPTION_PRESETS } from "../src/detector.js";

const ensureIssue = vi.fn();
const getVulnerabilityAlerts = vi.fn();
const githubApi = platformApis.get("github");

const prefix = "github>scottlz0310/renovate-config";
const deprecated = [
	"schedule",
	"production",
	"automerge",
	"security",
	"monorepo",
];

function readPreset(path: string) {
	return JSON.parse(
		readFileSync(new URL(`../${path}.json`, import.meta.url), "utf8"),
	);
}

async function resolve(extendsList: string[]) {
	const { config } = await resolveConfigPresets({
		repository: "another-owner/consumer",
		extends: extendsList,
	});
	return mergeChildConfig(getConfig(), config);
}

beforeEach(() => {
	init();
	GlobalConfig.set({ platform: "github", endpoint: "https://api.github.com/" });
	platformApis.set("github", {
		...githubApi,
		ensureIssue,
		getVulnerabilityAlerts,
		maxBodyLength: () => 65536,
		massageMarkdown: (body: string) => body,
	});
	setPlatformApi("github");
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
	ensureIssue.mockClear();
	getVulnerabilityAlerts.mockReset();
});

afterEach(() => {
	vi.restoreAllMocks();
	platformApis.set("github", githubApi);
	setPlatformApi("github");
	reset();
	GlobalConfig.reset();
});

describe("標準プリセットの入口と更新方針", () => {
	it("直下は別名だけを持ち、設定の重複を許さない", () => {
		const alias = readPreset("default");
		expect(Object.keys(alias).sort()).toEqual([
			"$schema",
			"description",
			"extends",
		]);
		expect(alias.extends).toEqual([`${prefix}//presets/default`]);
	});

	it.each([prefix, "local>scottlz0310/renovate-config"])(
		"別リポジトリから %s を参照しても標準設定と一致する",
		async (entry) => {
			const alias = await resolve([entry]);
			const direct = await resolve([`${prefix}//presets/default`]);
			delete alias.description;
			delete direct.description;
			expect(alias).toEqual(direct);
			expect(GithubHttp.prototype.getJsonUnchecked).toHaveBeenCalledWith(
				expect.stringMatching(
					/repos\/scottlz0310\/renovate-config\/contents\/presets\/default\.json$/,
				),
				expect.anything(),
			);
		},
	);

	it.each(["major", "minor", "patch"])(
		"旧5 options併用後も %s 更新はスケジュールなし・3日待機・手動マージになる",
		async (updateType) => {
			const config = await resolve([
				prefix,
				...deprecated.map((name) => `${prefix}//presets/options/${name}`),
			]);
			const result = await applyPackageRules({
				...config,
				manager: "github-actions",
				datasource: "github-tags",
				depName: "actions/checkout",
				currentValue: "v7",
				updateType,
			});
			expect(result).toMatchObject({
				schedule: [],
				minimumReleaseAge: "3 days",
				internalChecksFilter: "strict",
				automerge: false,
				dependencyDashboardApproval: false,
				groupName: "GitHub Actions",
			});
			expect(config.lockFileMaintenance.minimumReleaseAge).toBeNull();
		},
	);

	it.each([
		["日曜 23:59", "2026-12-27T14:59:00Z", false],
		["月曜 00:00", "2026-12-27T15:00:00Z", true],
		["月曜 04:00", "2026-12-27T19:00:00Z", true],
		["月曜 12:00", "2026-12-28T03:00:00Z", true],
		["月曜 23:59", "2026-12-28T14:59:00Z", true],
		["火曜 00:00", "2026-12-28T15:00:00Z", false],
	])(
		"lock file maintenance は日本時間の月曜の終日だけ作成できる: %s",
		async (_label, now, expected) => {
			// 言語・パッケージマネージャのプリセットを重ねても予定が残ることも確認する
			const config = await resolve([
				prefix,
				`${prefix}//presets/languages/nodejs`,
				`${prefix}//presets/package-managers/bun`,
			]);
			const maintenance = mergeChildConfig(config, config.lockFileMaintenance);
			vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
			try {
				expect(isScheduledNow(maintenance)).toBe(expected);
			} finally {
				vi.useRealTimers();
			}
		},
	);

	it.each([
		["major", ["dependencies", "major-manual-review"]],
		["minor", ["dependencies", "automerge-candidate"]],
		["patch", ["dependencies", "automerge-candidate"]],
		[
			"lockFileMaintenance",
			["dependencies", "automerge-candidate", "lockfile-maintenance"],
		],
		["digest", ["dependencies"]],
		["pin", ["dependencies"]],
	])(
		"%s 更新には集中オートマージ用のラベルが付く: %j",
		async (updateType, expected) => {
			const config = await resolve([prefix]);
			const result = await applyPackageRules({
				...config,
				manager: "npm",
				datasource: "npm",
				depName: "example",
				updateType,
			});
			expect([...config.labels, ...(result.addLabels ?? [])].sort()).toEqual(
				[...expected].sort(),
			);
		},
	);

	it.each([
		["github-actions", "action", "github-tags", true],
		["github-actions", "workflow", "github-tags", true],
		["github-actions", "docker", "docker", false],
		["github-actions", "container", "docker", false],
		["github-actions", "service", "docker", false],
		["dockerfile", "final", "docker", false],
		["npm", "dependencies", "npm", false],
	])(
		"digest 更新の集中オートマージ候補ラベル: %s（depType %s、%s）は %s",
		async (manager, depType, datasource, candidate) => {
			const config = await resolve([prefix]);
			const result = await applyPackageRules({
				...config,
				manager,
				datasource,
				depName: "example",
				depType,
				updateType: "digest",
			});
			expect(result.addLabels?.includes("automerge-candidate") ?? false).toBe(
				candidate,
			);
		},
	);

	const aged = () =>
		new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString();
	const digestDep = (depName: string, depType: string, datasource: string) => ({
		depName,
		packageName: depName,
		depType,
		datasource,
		currentValue: "v1",
		currentDigest: "a",
		updates: [
			{
				updateType: "digest",
				newDigest: "b",
				newValue: "v1",
				releaseTimestamp: aged(),
			},
		],
	});
	const minorDep = (depName: string, depType: string, datasource: string) => ({
		depName,
		packageName: depName,
		depType,
		datasource,
		currentValue: "v1.0.0",
		currentVersion: "1.0.0",
		updates: [
			{
				updateType: "minor",
				newVersion: "1.1.0",
				newValue: "v1.1.0",
				releaseTimestamp: aged(),
			},
		],
	});

	it.each([
		{
			name: "action と再利用ワークフローの digest だけ",
			deps: [
				digestDep("actions/checkout", "action", "github-tags"),
				digestDep("org/repo", "workflow", "github-tags"),
			],
			expected: [{ deps: ["actions/checkout", "org/repo"], candidate: true }],
		},
		{
			name: "container と service の digest だけ",
			deps: [
				digestDep("node", "container", "docker"),
				digestDep("postgres", "service", "docker"),
			],
			expected: [{ deps: ["node", "postgres"], candidate: false }],
		},
		{
			name: "action の digest と container の digest が同居",
			deps: [
				digestDep("actions/checkout", "action", "github-tags"),
				digestDep("node", "container", "docker"),
			],
			expected: [
				{ deps: ["actions/checkout"], candidate: true },
				{ deps: ["node"], candidate: false },
			],
		},
		{
			name: "action の minor と service の digest が同居",
			deps: [
				minorDep("actions/checkout", "action", "github-tags"),
				digestDep("postgres", "service", "docker"),
			],
			expected: [
				{ deps: ["actions/checkout"], candidate: true },
				{ deps: ["postgres"], candidate: false },
			],
		},
	])("PR 単位の集中オートマージ候補: $name", async ({ deps, expected }) => {
		const config = await resolve([prefix]);
		const { branches } = await branchifyUpgrades(
			{ ...config, repoIsOnboarded: true, errors: [], warnings: [] },
			{
				"github-actions": [{ packageFile: ".github/workflows/ci.yml", deps }],
			},
		);
		const actual = branches
			.map((branch) => ({
				deps: branch.upgrades.map((upgrade) => upgrade.depName).sort(),
				candidate: isCandidate({
					labels: [...(branch.labels ?? []), ...(branch.addLabels ?? [])].map(
						(name: string) => ({ name }),
					),
					isDraft: false,
					isCrossRepository: false,
					headRefName: branch.branchName,
					author: { login: "app/renovate" },
					baseRefName: "main",
				}),
			}))
			.sort((a, b) => a.deps[0].localeCompare(b.deps[0]));
		expect(actual).toEqual(expected);
	});

	it.each([
		["major", "2.0.0", ["major-manual-review", "security"], false],
		["minor", "1.1.0", ["automerge-candidate", "security"], true],
		["patch", "1.0.1", ["automerge-candidate", "security"], true],
	])(
		"脆弱性修正の %s 更新 (%s) は通常更新と別の PR になり、ラベルは %j、集中オートマージ候補は %s",
		async (updateType, fixedVersion, labels, candidate) => {
			getVulnerabilityAlerts.mockResolvedValue([
				{
					security_advisory: {
						ghsa_id: "GHSA-xxxx-xxxx-xxxx",
						summary: "example",
						description: "example",
						severity: "high",
						identifiers: [],
						references: [],
					},
					security_vulnerability: {
						package: { ecosystem: "npm", name: "vulnerable" },
						severity: "high",
						first_patched_version: { identifier: fixedVersion },
					},
				},
			]);
			const config = await detectVulnerabilityAlerts(
				await resolve([prefix, `${prefix}//presets/languages/nodejs`]),
			);
			const npmDep = (depName: string) => ({
				depName,
				packageName: depName,
				depType: "dependencies",
				datasource: "npm",
				versioning: "npm",
				currentValue: "1.0.0",
				currentVersion: "1.0.0",
				updates: [
					{
						updateType,
						newVersion: fixedVersion,
						newValue: fixedVersion,
						releaseTimestamp: aged(),
					},
				],
			});
			const { branches } = await branchifyUpgrades(
				{ ...config, repoIsOnboarded: true, errors: [], warnings: [] },
				{
					npm: [
						{
							packageFile: "package.json",
							deps: [npmDep("vulnerable"), npmDep("unrelated")],
						},
					],
				},
			);
			const branch = branches.find(({ upgrades }) =>
				upgrades.some(({ depName }) => depName === "vulnerable"),
			);
			expect(branch?.upgrades.map(({ depName }) => depName)).toEqual([
				"vulnerable",
			]);
			const actual = [
				...(branch?.labels ?? []),
				...(branch?.addLabels ?? []),
			].sort();
			expect(actual).toEqual(labels);
			expect(branch?.minimumReleaseAge).toBeNull();
			expect(
				isCandidate({
					labels: actual.map((name: string) => ({ name })),
					isDraft: false,
					isCrossRepository: false,
					headRefName: branch?.branchName,
					author: { login: "app/renovate" },
					baseRefName: "main",
				}),
			).toBe(candidate);
		},
	);

	it.each([
		["github-actions", "github-tags", "actions/checkout", true],
		["npm", "npm", "example", false],
	])(
		"%s の依存は commit SHA への固定が有効になる: %s",
		async (manager, datasource, depName, pinDigests) => {
			const config = await resolve([prefix]);
			const result = await applyPackageRules({
				...config,
				manager,
				datasource,
				depName,
				depType: manager === "github-actions" ? "action" : "dependencies",
				updateType: "patch",
			});
			expect(result.pinDigests).toBe(pinDigests);
		},
	);

	it.each([
		["pinDigest", null, "timestamp-required"],
		["digest", "3 days", "timestamp-optional"],
		["minor", "3 days", "timestamp-required"],
	])(
		"github-actions の %s 更新の待機日数は %s、公開日時の扱いは %s になる",
		async (updateType, age, behaviour) => {
			const config = await resolve([prefix]);
			const result = await applyPackageRules({
				...config,
				minimumReleaseAgeBehaviour: "timestamp-required",
				manager: "github-actions",
				datasource: "github-tags",
				depName: "actions/checkout",
				depType: "action",
				updateType,
			});
			expect(result.minimumReleaseAge).toBe(age);
			expect(result.minimumReleaseAgeBehaviour).toBe(behaviour);
		},
	);

	it.each([
		["dockerfile", "final", "docker", "node", "timestamp-required"],
		[
			"github-actions",
			"action",
			"github-tags",
			"actions/checkout",
			"timestamp-optional",
		],
		[
			"github-actions",
			"workflow",
			"github-tags",
			"org/repo",
			"timestamp-optional",
		],
		["github-actions", "docker", "docker", "node", "timestamp-required"],
		["github-actions", "container", "docker", "node", "timestamp-required"],
		["github-actions", "service", "docker", "postgres", "timestamp-required"],
	])(
		"%s（depType %s、%s: %s）の digest 更新の公開日時の扱いは %s になる",
		async (manager, depType, datasource, depName, behaviour) => {
			const config = await resolve([prefix]);
			const result = await applyPackageRules({
				...config,
				minimumReleaseAgeBehaviour: "timestamp-required",
				manager,
				datasource,
				depName,
				depType,
				updateType: "digest",
			});
			expect(result.minimumReleaseAge).toBe("3 days");
			expect(result.minimumReleaseAgeBehaviour).toBe(behaviour);
		},
	);

	it.each([
		["npm", "npm", "3 days"],
		["node-version", "nodenv", "5 days"],
	])(
		"languages/nodejs 併用時の %s (%s) の待機日数が %s になる",
		async (datasource, manager, age) => {
			const config = await resolve([
				prefix,
				`${prefix}//presets/languages/nodejs`,
			]);
			const result = await applyPackageRules({
				...config,
				datasource,
				manager,
				depName: datasource === "npm" ? "example" : "node",
				updateType: "patch",
			});
			expect(result.minimumReleaseAge).toBe(age);
		},
	);
});

describe("非推奨 options の削除案内", () => {
	it("CLI の選択肢は Android SDK だけにする", () => {
		expect(OPTION_PRESETS.map((option) => option.preset)).toEqual([
			"android-sdk",
		]);
	});

	it.each(deprecated)("%s は警告表示だけを持つ", (name) => {
		expect(Object.keys(readPreset(`presets/options/${name}`)).sort()).toEqual([
			"$schema",
			"dependencyDashboardFooter",
			"description",
		]);
	});

	it.each([...deprecated.map((name) => [[name]]), [deprecated]])(
		"%j の参照中は更新PRがなくても Dashboard に削除案内が生成される",
		async (names) => {
			const config = await resolve([
				prefix,
				...names.map((name) => `${prefix}//presets/options/${name}`),
			]);
			await ensureDependencyDashboard(
				config,
				[],
				{},
				{ result: "no-migration" },
			);
			const body = ensureIssue.mock.calls[0][0].body;
			expect(body).toContain("非推奨の options プリセットが参照されています");
			for (const name of names) expect(body).toContain(`options/${name}`);
			expect(body).toContain("extends で参照している項目を削除してください");
		},
	);

	it("旧 options の参照を削除すると Dashboard から警告が消える", async () => {
		await ensureDependencyDashboard(
			await resolve([prefix]),
			[],
			{},
			{
				result: "no-migration",
			},
		);
		expect(ensureIssue.mock.calls[0][0].body).not.toContain("非推奨の options");
	});
});
