/**
 * Whether this checkout has the vault's latest notes, for a vault synced
 * between machines through git (#432). Off unless the manifest sets
 * `vault_sync_check: true`: it fetches at every session start, and a vault
 * that syncs another way has no use for it.
 *
 * It only reports. It never pulls, commits or pushes, and never suggests a
 * push: the remote of a vault cloned or forked from the template is public.
 */

import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";

/** The SessionStart hook has 30 s in all; the fetch is the only slow call here. */
const FETCH_TIMEOUT_MS = 6_000;
const LOCAL_TIMEOUT_MS = 3_000;
const DAY_MS = 86_400_000;
const NAMES_SHOWN = 5;

/** The template's own repository: behind it means a release, not missing notes. */
const TEMPLATE_REMOTE = /[/:]breferrari\/obsidian-mind(?:\.git)?\/?$/i;

/** Whether the manifest turned the check on. Anything but `true` leaves it off. */
export function syncCheckEnabled(manifestJson: string | null): boolean {
	if (manifestJson === null) return false;
	try {
		return (JSON.parse(manifestJson) as { vault_sync_check?: unknown } | null)?.vault_sync_check === true;
	} catch {
		return false;
	}
}

export const isTemplateRemote = (url: string): boolean => TEMPLATE_REMOTE.test(url.trim());

function git(root: string, args: readonly string[], timeout = LOCAL_TIMEOUT_MS, env: NodeJS.ProcessEnv = {}): string | null {
	const r = spawnSync("git", args as string[], {
		cwd: root,
		encoding: "utf-8",
		timeout,
		windowsHide: true,
		maxBuffer: 16 * 1024 * 1024,
		// Nobody can answer a password prompt here, so one must fail instead of waiting.
		env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", ...env },
	});
	return r.status === 0 ? r.stdout : null;
}

/**
 * ssh told to fail rather than ask, unless the user names their own command:
 * the variable would override `core.sshCommand`, and with it their key. A
 * command of their own that asks something ends at the fetch's time limit.
 */
export function sshEnv(root: string): NodeJS.ProcessEnv {
	const own = process.env["GIT_SSH_COMMAND"] || process.env["GIT_SSH"] || git(root, ["config", "--get", "core.sshCommand"])?.trim();
	return own ? {} : { GIT_SSH_COMMAND: "ssh -o BatchMode=yes -o ConnectTimeout=5" };
}

/** NUL-separated names, so none is quoted or escaped. */
const names = (out: string | null): string[] => (out ?? "").split("\0").filter((f) => f !== "");
const sample = (files: readonly string[]): string => files.slice(0, NAMES_SHOWN).join(", ") + (files.length > NAMES_SHOWN ? ", …" : "");

function behindNote(root: string, remote: string): string | null {
	const fetched = git(root, ["fetch", "--quiet", remote], FETCH_TIMEOUT_MS, sshEnv(root)) !== null;
	const behind = Number(git(root, ["rev-list", "--count", "HEAD..@{upstream}"]) ?? "0");
	if (behind > 0) {
		const files = names(git(root, ["diff", "-z", "--name-only", "HEAD...@{upstream}"]));
		return `⚠️ This checkout is ${behind} commit(s) behind its remote, so notes are missing or old here (${files.length} file(s): ${sample(files)}). Tell the user, and offer to merge before relying on the vault.`;
	}
	return fetched
		? null
		: "⚠️ The vault's remote could not be reached, so notes written on another machine may be missing here. Say so if an answer depends on recent notes.";
}

function unsharedNote(root: string, now: number): string | null {
	const old = names(git(root, ["ls-files", "-z", "--modified", "--others", "--exclude-standard"])).filter((f) => {
		try {
			return now - statSync(join(root, f)).mtimeMs > DAY_MS;
		} catch {
			return false; // deleted
		}
	});
	const unpushed = (git(root, ["log", "--format=%ct", "@{upstream}..HEAD"]) ?? "").split("\n").filter((t) => t !== "");
	const parts: string[] = [];
	if (old.length > 0) parts.push(`${old.length} file(s) uncommitted for over a day (${sample(old)})`);
	if (unpushed.some((t) => now - Number(t) * 1000 > DAY_MS)) parts.push(`${unpushed.length} commit(s) not on the remote, the oldest for over a day`);
	return parts.length > 0 ? `⚠️ Only on this machine: ${parts.join("; ")}. Tell the user once; what to do about it is their call.` : null;
}

/** What a session should know about this checkout and its remote, or null. Without an upstream there is nothing to compare. */
export function vaultSyncNote(root: string, now: number = Date.now()): string | null {
	const branch = git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"])?.trim();
	if (!branch || git(root, ["rev-parse", "--abbrev-ref", "@{upstream}"]) === null) return null;
	const remote = git(root, ["config", "--get", `branch.${branch}.remote`])?.trim();
	if (!remote || remote === ".") return null;
	if (isTemplateRemote(git(root, ["remote", "get-url", remote]) ?? "")) return null;
	const notes = [behindNote(root, remote), unsharedNote(root, now)].filter((n) => n !== null);
	return notes.length > 0 ? notes.join("\n") : null;
}
