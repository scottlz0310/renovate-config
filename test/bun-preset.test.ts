import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { getConfig } from "renovate/dist/config/defaults.js";
import { GlobalConfig } from "renovate/dist/config/global.js";
import { mergeChildConfig } from "renovate/dist/config/utils.js";
import { DockerDatasource } from "renovate/dist/modules/datasource/docker/index.js";
import { GithubReleasesDatasource } from "renovate/dist/modules/datasource/github-releases/index.js";
import { NpmDatasource } from "renovate/dist/modules/datasource/npm/index.js";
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

function releases(versions: Record<string, number>, prefix = "", suffix = "") {
	return {
		releases: Object.entries(versions).map(([version, age]) => ({
			version: `${prefix}${version}${suffix}`,
			releaseTimestamp: daysAgo(age),
		})),
	};
}

// 利用側と同じく、mise・bun-version・dockerfile の 3 つが Bun を固定している状態
function packageFiles() {
	return {
		"bun-version": [
			{
				packageFile: ".bun-version",
				deps: [
					{
						depName: "Bun",
						packageName: "bun",
						currentValue: "1.4.5",
						datasource: "npm",
						versioning: "npm",
					},
				],
			},
		],
		mise: [
			{
				packageFile: "mise.toml",
				deps: [
					{
						depName: "bun",
						packageName: "oven-sh/bun",
						currentValue: "1.4.5",
						datasource: "github-releases",
						extractVersion: "^bun-v(?<version>\\S+)",
					},
				],
			},
		],
		dockerfile: [
			{
				packageFile: "Dockerfile",
				deps: [
					{
						depName: "oven/bun",
						packageName: "oven/bun",
						currentValue: "1.4.5-alpine",
						datasource: "docker",
						depType: "final",
					},
				],
			},
		],
	};
}

// GitHub と npm は先に公開される。Docker Hub のタグは、同じ版でも push の時刻が違う
function publish(age: { plain: number; alpine: number }) {
	const source = { "1.4.5": 30, "1.4.6": 6, "1.4.7": 4 };
	vi.spyOn(NpmDatasource.prototype, "getReleases").mockResolvedValue(
		releases(source),
	);
	vi.spyOn(GithubReleasesDatasource.prototype, "getReleases").mockResolvedValue(
		releases(source, "bun-v"),
	);
	vi.spyOn(DockerDatasource.prototype, "getReleases").mockResolvedValue({
		releases: [
			...releases({ "1.4.5": 30, "1.4.6": 5, "1.4.7": age.plain }).releases,
			...releases(
				{ "1.4.5": 30, "1.4.6": 5, "1.4.7": age.alpine },
				"",
				"-alpine",
			).releases,
		],
	});
}

function expected(version: string) {
	return [
		{
			branchName: "renovate/bun-runtime",
			updates: [
				`.bun-version=${version}`,
				`Dockerfile=${version}-alpine`,
				`mise.toml=${version}`,
			],
		},
	];
}

async function branches(presets: string[]) {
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
	const files = packageFiles();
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

const bunOnly = ["package-managers/bun"];
const withDocker = ["languages/docker", "package-managers/bun"];

describe("package-managers/bun preset", () => {
	it.each([
		{ state: "どちらのタグも待機中", plain: 2, alpine: 2, version: "1.4.6" },
		{ state: "-alpine だけ経過", plain: 2, alpine: 4, version: "1.4.7" },
		{ state: "通常タグだけ経過", plain: 4, alpine: 2, version: "1.4.6" },
		{ state: "どちらも経過", plain: 4, alpine: 4, version: "1.4.7" },
	])(
		"$state: 3 ファイルは同じ版 $version になる",
		async ({ plain, alpine, version }) => {
			publish({ plain, alpine });
			expect(await branches(bunOnly)).toEqual(expected(version));
			expect(await branches(withDocker)).toEqual(expected(version));
		},
	);

	it("Bun 本体以外の mise ツールは配信元を変えない", async () => {
		publish({ plain: 4, alpine: 4 });
		const docker = vi.spyOn(DockerDatasource.prototype, "getReleases");
		const config = mergeChildConfig(getConfig(), {
			repository: "another-owner/consumer",
			packageRules: readRules("package-managers/bun"),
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
