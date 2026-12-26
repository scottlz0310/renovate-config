import { describe, expect, it, vi } from "vitest";
import {
	main,
	NO_LOCKFILE,
	processRepository,
} from "../scripts/bun-dependency-submission.js";
import { parseBunLock, resolveBunLock } from "../scripts/bun-lock-snapshot.js";

const LOCK = `{
  "lockfileVersion": 2,
  "workspaces": {
    "": {
      "name": "root",
      "dependencies": { "app": "^1.0.0", },
      "devDependencies": { "@scope/tool": "^2.0.0", },
    },
    "client": {
      "name": "client-pkg",
      "dependencies": { "shared": "^2.0.0", },
    },
  },
  "packages": {
    "app": ["app@1.2.3", "", { "dependencies": { "shared": "^1.0.0" }, "optionalDependencies": { "missing-optional": "1.0.0" }, "peerDependencies": { "peer": "*", "optional-peer": "*" }, "optionalPeers": ["optional-peer"] }, "sha512-a,]=="],
    "@scope/tool": ["@scope/tool@2.0.0", "", { "dependencies": { "shared": "^2.0.0", "local": "file:local" } }, "sha512-b=="],
    "client-pkg": ["client-pkg@workspace:client"],
    "local": ["local@file:local", { "dependencies": { "deep": "1.0.0" } }],
    "deep": ["deep@1.0.0", "", {}, "sha512-c=="],
    "optional-peer": ["optional-peer@1.0.0", "", {}, "sha512-d=="],
    "peer": ["peer@1.0.0+build", "", {}, "sha512-e=="],
    "shared": ["shared@1.0.0", "", {}, "sha512-f=="],
    "@scope/tool/shared": ["shared@2.0.0", "", {}, "sha512-g=="],
    "client-pkg/shared": ["shared@2.1.0", "", {}, "sha512-h=="],
  },
}`;

describe("parseBunLock", () => {
	it("末尾カンマを取り除き、文字列の中のカンマは残す", () => {
		expect(parseBunLock(LOCK).packages.app[3]).toBe("sha512-a,]==");
	});

	it("未対応の lockfileVersion を拒否する", () => {
		expect(() => parseBunLock('{ "lockfileVersion": 99 }')).toThrow(
			"未対応の lockfileVersion",
		);
	});
});

describe("resolveBunLock", () => {
	const resolved = resolveBunLock(LOCK);

	it.each([
		["直接の runtime 依存", "pkg:npm/app@1.2.3", "direct", "runtime"],
		[
			"直接の開発依存（スコープ付き）",
			"pkg:npm/%40scope/tool@2.0.0",
			"direct",
			"development",
		],
		["間接の runtime 依存", "pkg:npm/shared@1.0.0", "indirect", "runtime"],
		["入れ子の別の版", "pkg:npm/shared@2.0.0", "indirect", "development"],
		["workspace の直接依存", "pkg:npm/shared@2.1.0", "direct", "runtime"],
		[
			"file: 依存の先にある依存",
			"pkg:npm/deep@1.0.0",
			"indirect",
			"development",
		],
		["peer 依存", "pkg:npm/peer@1.0.0%2Bbuild", "indirect", "runtime"],
		[
			"任意の peer としてだけ参照される依存",
			"pkg:npm/optional-peer@1.0.0",
			"indirect",
			"development",
		],
	])("%s を分類する", (_, url, relationship, scope) => {
		expect(resolved[url]).toMatchObject({
			package_url: url,
			relationship,
			scope,
		});
	});

	it("npm の版を持たない workspace と file: は送らない", () => {
		expect(Object.keys(resolved)).toHaveLength(8);
	});

	it("依存は、入れ子の版を優先して解決する", () => {
		expect(resolved["pkg:npm/%40scope/tool@2.0.0"].dependencies).toEqual([
			"pkg:npm/shared@2.0.0",
		]);
		expect(resolved["pkg:npm/app@1.2.3"].dependencies).toEqual([
			"pkg:npm/shared@1.0.0",
			"pkg:npm/peer@1.0.0%2Bbuild",
		]);
	});

	it("必須の依存が見つからなければ失敗する", () => {
		expect(() =>
			resolveBunLock(
				'{ "lockfileVersion": 2, "workspaces": { "": { "name": "r", "dependencies": { "x": "1" } } }, "packages": {} }',
			),
		).toThrow("ルート の依存 x");
	});
});

const deps = {
	dryRun: false,
	now: () => new Date("2026-12-26T00:00:00Z"),
	runId: "42",
};

function fakeGh({
	branch = "main",
	paths = ["bun.lock"],
	truncated = false,
	result = "SUCCESS",
} = {}) {
	return vi.fn(async (args: string[], _options?: { input?: string }) => {
		const target = args.find((arg) => /^\/?(repos|installation)\//.test(arg));
		if (target === "/installation/repositories") return "o/bad\no/good\n";
		if (target?.startsWith("repos/o/bad")) throw new Error("boom");
		if (target?.endsWith("/snapshots")) {
			return JSON.stringify({ id: 1, result, message: "msg" });
		}
		if (target?.includes("/git/trees/")) {
			return JSON.stringify({
				truncated,
				tree: paths.map((path) => ({ path })),
			});
		}
		if (target?.includes("/commits/")) return "abc123\n";
		if (target?.includes("/contents/")) return LOCK;
		return `${branch}\n`;
	});
}

const submissions = (gh: ReturnType<typeof fakeGh>) =>
	gh.mock.calls.filter(([args]) => args.includes("POST"));

describe("processRepository", () => {
	it("node_modules 以外のすべての bun.lock を 1 回で送る", async () => {
		const gh = fakeGh({
			paths: ["bun.lock", "tools/x/bun.lock", "node_modules/y/bun.lock"],
		});
		await expect(processRepository("o/r", { gh, ...deps })).resolves.toBe(
			"送信: 16 パッケージ (bun.lock, tools/x/bun.lock)",
		);
		const [[, options]] = submissions(gh);
		const body = JSON.parse(options?.input ?? "");
		expect(body).toMatchObject({
			version: 0,
			sha: "abc123",
			ref: "refs/heads/main",
			job: { correlator: "bun-dependency-submission", id: "42" },
			scanned: "2026-12-26T00:00:00.000Z",
		});
		expect(Object.keys(body.manifests)).toEqual([
			"bun.lock",
			"tools/x/bun.lock",
		]);
	});

	it("URL の予約文字を含むブランチ名とパスをエンコードして取得し、元の値で送る", async () => {
		const path = "docs#examples/a b?/bun.lock";
		const gh = fakeGh({ branch: "release#2026/x", paths: [path] });
		await processRepository("o/r", { gh, ...deps });
		const targets = gh.mock.calls.flatMap(([args]) => args);
		expect(targets).toContain("repos/o/r/commits/release%232026%2Fx");
		expect(targets).toContain(
			"repos/o/r/contents/docs%23examples/a%20b%3F/bun.lock?ref=abc123",
		);
		const [[, options]] = submissions(gh);
		const body = JSON.parse(options?.input ?? "");
		expect(body.ref).toBe("refs/heads/release#2026/x");
		expect(body.manifests[path].file.source_location).toBe(path);
	});

	it("dry-run では送信しない", async () => {
		const gh = fakeGh();
		await expect(
			processRepository("o/r", { gh, ...deps, dryRun: true }),
		).resolves.toBe("[dry-run] 送信対象: 8 パッケージ (bun.lock)");
		expect(submissions(gh)).toHaveLength(0);
	});

	it("bun.lock が無ければ送信しない", async () => {
		const gh = fakeGh({ paths: ["package.json"] });
		await expect(processRepository("o/r", { gh, ...deps })).resolves.toBe(
			NO_LOCKFILE,
		);
		expect(submissions(gh)).toHaveLength(0);
	});

	it.each([
		["一覧が切り詰められた", { truncated: true }, "列挙できません"],
		["bun.lockb がある", { paths: ["bun.lockb"] }, "未対応です: bun.lockb"],
		[
			"依存グラフに反映されない",
			{ result: "ACCEPTED" },
			"反映されませんでした: ACCEPTED msg",
		],
	])("%s場合は失敗する", async (_, options, message) => {
		await expect(
			processRepository("o/r", { gh: fakeGh(options), ...deps }),
		).rejects.toThrow(message);
	});
});

describe("main", () => {
	it("1 件が失敗しても残りを処理し、終了コード 1 を返す", async () => {
		const log = vi.fn();
		await expect(main([], { gh: fakeGh(), log, ...deps })).resolves.toBe(1);
		expect(log.mock.calls.flat()).toEqual([
			"o/bad: エラー: boom",
			"o/good: 送信: 8 パッケージ (bun.lock)",
			"1 件のリポジトリで失敗しました: o/bad",
		]);
	});

	it("--repo で対象を 1 件に絞る", async () => {
		const gh = fakeGh();
		await expect(
			main(["--repo", "o/only", "--dry-run"], { gh, log: vi.fn(), ...deps }),
		).resolves.toBe(0);
		expect(gh.mock.calls.flat(2)).not.toContain("/installation/repositories");
		expect(submissions(gh)).toHaveLength(0);
	});

	it("--repo の値が無ければ失敗する", async () => {
		await expect(
			main(["--repo"], { gh: fakeGh(), log: vi.fn(), ...deps }),
		).rejects.toThrow("--repo には");
	});
});
