/**
 * Git from a hook: every call is bounded, asks nothing, and says so when it
 * fails. The caller has one budget for all its calls, since what limits it is
 * the hook's own timeout and not any single call.
 */

import { spawnSync } from "node:child_process";

export type GitCall = { readonly input?: string; readonly timeout?: number; readonly env?: NodeJS.ProcessEnv };

/** stdout as bytes, or null when the call failed or the budget is spent. */
export type Git = (args: readonly string[], call?: GitCall) => Buffer | null;

/** A runner for one folder and one budget. */
export function gitIn(cwd: string, budgetMs: number): Git {
	const deadline = Date.now() + budgetMs;
	return (args, { input, timeout = budgetMs, env } = {}) => {
		const left = deadline - Date.now();
		if (left <= 0) return null;
		const r = spawnSync("git", args as string[], {
			cwd,
			timeout: Math.min(timeout, left),
			maxBuffer: 64 * 1024 * 1024,
			windowsHide: true,
			// Nobody can answer a password prompt here, so one must fail instead of waiting.
			env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", ...env },
			...(input === undefined ? {} : { input }),
		});
		return r.status === 0 ? r.stdout : null;
	};
}

/** The fields of a `-z` listing, which gives names as they are: without it git quotes and escapes any outside ASCII. */
export const nulFields = (out: Buffer): string[] => out.toString("utf-8").split("\0").filter((f) => f !== "");

export type Changes = {
	/** Changed and untracked files, relative to the runner's folder. */
	readonly files: readonly string[];
	/** Where a file's committed version is, when it is not at the file's own path. */
	readonly movedFrom: ReadonlyMap<string, string>;
};

/**
 * What differs from the last commit, staged or not, or null when git cannot
 * say. `--relative` keeps to the runner's folder when it is inside a larger
 * repository.
 *
 * Git pairs the two ends of a move only once both are staged. A note moved in
 * a file manager is an untracked file and a deleted one, so those are paired
 * here by file name, when only one deleted file has it.
 */
export function changedFiles(git: Git): Changes | null {
	const untracked = git(["ls-files", "-z", "--others", "--exclude-standard"]);
	if (untracked === null) return null;
	const added = nulFields(untracked);
	const files = [...added];
	const movedFrom = new Map<string, string>();
	const deleted = new Map<string, string[]>();
	const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
	const diff = git(["diff", "-z", "--name-status", "-M", "--relative", "HEAD"]);
	if (diff === null) {
		// A repository with no commit yet, where everything staged is new.
		const staged = git(["ls-files", "-z", "--cached"]);
		if (staged === null) return null;
		files.push(...nulFields(staged));
	} else {
		const fields = nulFields(diff);
		for (let i = 0; i < fields.length; ) {
			const status = fields[i++] ?? "";
			const path = fields[i++] ?? "";
			if (status === "D") deleted.set(nameOf(path), [...(deleted.get(nameOf(path)) ?? []), path]);
			else if (/^[RC]/.test(status)) {
				const to = fields[i++] ?? "";
				files.push(to);
				movedFrom.set(to, path);
			} else {
				files.push(path);
				if (status === "A") added.push(path);
			}
		}
	}
	for (const path of added) {
		const from = deleted.get(nameOf(path));
		if (from?.length === 1) movedFrom.set(path, from[0] as string);
	}
	return { files: [...new Set(files)].sort(), movedFrom };
}
