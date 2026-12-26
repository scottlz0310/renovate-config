/**
 * bun.lock を GitHub の dependency submission API のスナップショット形式に変換する。
 * GitHub の依存グラフは bun.lock を読まず、間接依存の脆弱性アラートが出ないため。
 */

const SUPPORTED_LOCKFILE_VERSIONS = [1, 2, 3];

/** bun.lock は末尾カンマ付きの JSON。文字列の中のカンマには触れずに取り除く。 */
export function parseBunLock(text) {
	const lock = JSON.parse(
		text.replace(/("(?:[^"\\]|\\.)*")|,(?=\s*[}\]])/g, "$1"),
	);
	if (!SUPPORTED_LOCKFILE_VERSIONS.includes(lock.lockfileVersion)) {
		throw new Error(`未対応の lockfileVersion です: ${lock.lockfileVersion}`);
	}
	return lock;
}

/** `a/@scope/b` のような packages のキーを、パッケージ名の配列に分ける。 */
function splitKey(key) {
	return key.match(/@[^/]+\/[^/]+|[^/]+/g) ?? [];
}

function createResolver(packages) {
	return (parentKey, name) => {
		const parents = splitKey(parentKey);
		for (let depth = parents.length; depth >= 0; depth--) {
			const key = [...parents.slice(0, depth), name].join("/");
			if (Object.hasOwn(packages, key)) return key;
		}
		return null;
	};
}

/** `/` で区切られた各要素を URL エンコードする。 */
export function encodePath(path) {
	return path.split("/").map(encodeURIComponent).join("/");
}

/** レジストリ由来なら package URL を返す。workspace / file / git などは npm の版を持たないため null。 */
function toPackageUrl([resolution]) {
	const at = resolution.lastIndexOf("@");
	const name = resolution.slice(0, at);
	const version = resolution.slice(at + 1);
	if (at <= 0 || !/^\d+\.\d+\.\d+/.test(version)) return null;
	return `pkg:npm/${encodePath(name)}@${encodeURIComponent(version)}`;
}

/** 依存名と必須かどうかの組を返す。optional と peer は未インストールのことがある。 */
function runtimeDependencies(info) {
	const optionalPeers = new Set(info.optionalPeers ?? []);
	return [
		...Object.keys(info.dependencies ?? {}).map((name) => [name, true]),
		...Object.keys(info.optionalDependencies ?? {}).map((name) => [
			name,
			false,
		]),
		...Object.keys(info.peerDependencies ?? {})
			.filter((name) => !optionalPeers.has(name))
			.map((name) => [name, false]),
	];
}

/**
 * スナップショットの `resolved`（package URL をキーにした依存の一覧）を作る。
 *
 * @param {string} text bun.lock の内容
 */
export function resolveBunLock(text) {
	const { workspaces, packages } = parseBunLock(text);
	const resolve = createResolver(packages);
	const resolveAll = (parentKey, dependencies) =>
		dependencies.flatMap(([name, required]) => {
			const key = resolve(parentKey, name);
			if (key === null && required) {
				throw new Error(
					`${parentKey || "ルート"} の依存 ${name} が bun.lock の packages にありません`,
				);
			}
			return key === null ? [] : [key];
		});

	// workspace の依存は packages ではなく workspaces 側にある。
	const workspaceByPackageKey = new Map(
		Object.entries(workspaces)
			.filter(([path]) => path !== "")
			.map(([, workspace]) => [workspace.name, workspace]),
	);
	const dependenciesOf = new Map(
		Object.entries(packages).map(([key, entry]) => {
			const info =
				workspaceByPackageKey.get(key) ??
				entry.find((item) => typeof item === "object" && item !== null) ??
				{};
			return [key, resolveAll(key, runtimeDependencies(info))];
		}),
	);

	const direct = new Set();
	const runtime = new Set();
	for (const [path, workspace] of Object.entries(workspaces)) {
		const parentKey = path === "" ? "" : workspace.name;
		const runtimeKeys = resolveAll(parentKey, runtimeDependencies(workspace));
		const devKeys = resolveAll(
			parentKey,
			Object.keys(workspace.devDependencies ?? {}).map((name) => [name, true]),
		);
		for (const key of [...runtimeKeys, ...devKeys]) direct.add(key);
		const queue = [...runtimeKeys];
		while (queue.length > 0) {
			const key = queue.pop();
			if (runtime.has(key)) continue;
			runtime.add(key);
			queue.push(...dependenciesOf.get(key));
		}
	}

	// 同じ版が複数の場所に入ることがあるため、package URL ごとに 1 件へまとめる。
	const resolved = {};
	for (const [key, entry] of Object.entries(packages)) {
		const packageUrl = toPackageUrl(entry);
		if (packageUrl === null) continue;
		resolved[packageUrl] ??= {
			package_url: packageUrl,
			relationship: "indirect",
			scope: "development",
			dependencies: [],
		};
		const item = resolved[packageUrl];
		if (direct.has(key)) item.relationship = "direct";
		if (runtime.has(key)) item.scope = "runtime";
		const dependencies = dependenciesOf
			.get(key)
			.map((dependency) => toPackageUrl(packages[dependency]))
			.filter((url) => url !== null);
		item.dependencies = [...new Set([...item.dependencies, ...dependencies])];
	}
	return resolved;
}
