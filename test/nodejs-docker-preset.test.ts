import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { getConfig } from "renovate/dist/config/defaults.js";
import { GlobalConfig } from "renovate/dist/config/global.js";
import { mergeChildConfig } from "renovate/dist/config/utils.js";
import { DockerDatasource } from "renovate/dist/modules/datasource/docker/index.js";
import { NodeVersionDatasource } from "renovate/dist/modules/datasource/node-version/index.js";
import { extractPackageFile } from "renovate/dist/modules/manager/dockerfile/extract.js";
import { init, reset } from "renovate/dist/util/cache/memory/index.js";
import { fetchUpdates } from "renovate/dist/workers/repository/process/fetch.js";
import { branchifyUpgrades } from "renovate/dist/workers/repository/updates/branchify.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function readRules(path: string) {
	return JSON.parse(
		readFileSync(new URL(`../presets/${path}.json`, import.meta.url), "utf8"),
	).packageRules;
}

const daysAgo = (days: number) =>
	new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

function releases(versions: Record<string, number>, suffix = "") {
	return {
		releases: Object.entries(versions).map(([version, age]) => ({
			version: `${version}${suffix}`,
			releaseTimestamp: daysAgo(age),
		})),
	};
}

// 利用側と同じく、mise と Dockerfile の 2 つが Node.js を固定している状態。
// Dockerfile は Renovate の抽出結果をそのまま使う（イメージの書き方で depName / packageName が変わる）
async function packageFiles(image: string) {
	const dockerfile = await extractPackageFile(
		`FROM ${image}:26.15.0-alpine AS runtime\n`,
		"Dockerfile",
		{},
	);
	return {
		mise: [
			{
				packageFile: "mise.toml",
				deps: [
					{
						depName: "node",
						packageName: "node",
						currentValue: "26.15.0",
						datasource: "node-version",
					},
				],
			},
		],
		dockerfile: [{ packageFile: "Dockerfile", deps: dockerfile?.deps ?? [] }],
	};
}

// nodejs.org は先に公開される。Docker Hub のタグは、同じ版でも push の時刻が違う
function publish(age: { plain: number; alpine: number }) {
	vi.spyOn(NodeVersionDatasource.prototype, "getReleases").mockResolvedValue(
		releases({ "26.15.0": 60, "26.15.1": 30, "26.15.2": 4 }),
	);
	vi.spyOn(DockerDatasource.prototype, "getReleases").mockResolvedValue({
		releases: [
			...releases({ "26.15.0": 60, "26.15.1": 30, "26.15.2": age.plain })
				.releases,
			...releases(
				{ "26.15.0": 60, "26.15.1": 30, "26.15.2": age.alpine },
				"-alpine",
			).releases,
		],
	});
}

function expected(version: string) {
	return [
		{
			branchName: "renovate/node.js-runtime",
			updates: [`Dockerfile=${version}-alpine`, `mise.toml=${version}`],
		},
	];
}

async function branches(presets: string[], image = "node") {
	const config = mergeChildConfig(getConfig(), {
		repository: "another-owner/consumer",
		minimumReleaseAge: "3 days",
		internalChecksFilter: "strict",
		// git の履歴を読ませない
		semanticCommits: "disabled",
		errors: [],
		warnings: [],
		packageRules: presets.flatMap(readRules),
	});
	const files = await packageFiles(image);
	await fetchUpdates(config, files);
	const result = await branchifyUpgrades(config, files);
	return result.branches.map((branch) => ({
		branchName: branch.branchName,
		updates: branch.upgrades
			.map((upgrade) => `${upgrade.packageFile}=${upgrade.newValue}`)
			.sort(),
	}));
}

beforeEach(() => {
	init();
	GlobalConfig.set({
		platform: "github",
		endpoint: "https://api.github.com/",
		localDir: tmpdir(),
	});
});

afterEach(() => {
	vi.restoreAllMocks();
	reset();
	GlobalConfig.reset();
});

// languages/nodejs の 5 日待機の後ろに置く（後の規則が勝つ）
const optIn = [
	"languages/nodejs",
	"languages/docker",
	"languages/nodejs-docker",
];
const withoutOptIn = ["languages/nodejs", "languages/docker"];

describe("languages/nodejs-docker preset", () => {
	it.each([
		{ state: "どちらのタグも待機中", plain: 2, alpine: 2, version: "26.15.1" },
		{
			state: "-alpine だけ経過（node-version の 5 日待機より短い）",
			plain: 2,
			alpine: 4,
			version: "26.15.2",
		},
		{ state: "通常タグだけ経過", plain: 4, alpine: 2, version: "26.15.1" },
		{ state: "どちらも経過", plain: 4, alpine: 4, version: "26.15.2" },
	])(
		"$state: mise.toml と Dockerfile は同じ版 $version になる",
		async ({ plain, alpine, version }) => {
			publish({ plain, alpine });
			expect(await branches(optIn)).toEqual(expected(version));
		},
	);

	it.each([
		"node",
		"library/node",
		"docker.io/node",
		"docker.io/library/node",
		"index.docker.io/library/node",
	])(
		"Dockerfile の %s:*-alpine も mise.toml と同じ版の 1 本の PR になる",
		async (image) => {
			publish({ plain: 4, alpine: 4 });
			expect(await branches(optIn, image)).toEqual(expected("26.15.2"));
		},
	);

	it("他のレジストリの node イメージは対象にしない", async () => {
		publish({ plain: 4, alpine: 4 });
		const result = await branches(optIn, "ghcr.io/another-owner/node");
		expect(result.map((branch) => branch.updates).sort()).toEqual([
			["Dockerfile=26.15.2-alpine"],
			["mise.toml=26.15.2"],
		]);
	});

	it("opt-in しないと、mise.toml と Dockerfile の更新が別々に出て版もずれる", async () => {
		publish({ plain: 4, alpine: 4 });
		const result = await branches(withoutOptIn);
		expect(result.map((branch) => branch.updates).sort()).toEqual([
			["Dockerfile=26.15.2-alpine"],
			["mise.toml=26.15.1"],
		]);
	});

	it("Node.js 以外の mise ツールは配信元を変えない", async () => {
		publish({ plain: 4, alpine: 4 });
		const docker = vi.spyOn(DockerDatasource.prototype, "getReleases");
		const config = mergeChildConfig(getConfig(), {
			repository: "another-owner/consumer",
			packageRules: optIn.flatMap(readRules),
		});
		await fetchUpdates(config, {
			mise: [
				{
					packageFile: "mise.toml",
					deps: [
						{
							depName: "lefthook",
							packageName: "evilmartians/lefthook",
							currentValue: "1.4.5",
							datasource: "github-releases",
						},
					],
				},
			],
		});
		expect(docker).not.toHaveBeenCalled();
	});
});
