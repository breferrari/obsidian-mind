/**
 * Whether this checkout has the vault's latest notes, for a vault synced
 * between machines through git (#432). Off unless the manifest sets
 * `vault_sync_check: true`: it fetches at every session start, and a vault
 * that syncs another way has no use for it.
 *
 * It only reports. It never pulls, commits or pushes, and never suggests a
 * push: the remote of a vault cloned or forked from the template is public.
 */

import { statSync } from "node:fs";
import { join } from "node:path";
import { changedFiles, type Git, gitIn, nulFields } from "./git.ts";

/** The SessionStart hook has 30 s for everything it does; every git call here shares this. The fetch is the only slow one. */
const GIT_BUDGET_MS = 10_000;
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

const text = (git: Git, ...args: string[]): string | null => git(args, { timeout: LOCAL_TIMEOUT_MS })?.toString("utf-8") ?? null;

/**
 * ssh told to fail rather than ask, unless the user names their own command:
 * the variable would override `core.sshCommand`, and with it their key. A
 * command of their own that asks something ends at the fetch's time limit.
 */
export function sshEnv(git: Git): NodeJS.ProcessEnv {
	const own = process.env["GIT_SSH_COMMAND"] || process.env["GIT_SSH"] || text(git, "config", "--get", "core.sshCommand")?.trim();
	return own ? {} : { GIT_SSH_COMMAND: "ssh -o BatchMode=yes -o ConnectTimeout=5" };
}

const sample = (files: readonly string[]): string => files.slice(0, NAMES_SHOWN).join(", ") + (files.length > NAMES_SHOWN ? ", …" : "");

function behindNote(git: Git, remote: string): string | null {
	const fetched = git(["fetch", "--quiet", remote], { timeout: FETCH_TIMEOUT_MS, env: sshEnv(git) }) !== null;
	const behind = Number(text(git, "rev-list", "--count", "HEAD..@{upstream}") ?? "0");
	if (behind > 0) {
		const files = nulFields(git(["diff", "-z", "--name-only", "HEAD...@{upstream}"]) ?? Buffer.alloc(0));
		return `⚠️ This checkout is ${behind} commit(s) behind its remote, so notes are missing or old here (${files.length} file(s): ${sample(files)}). Tell the user, and offer to merge before relying on the vault.`;
	}
	return fetched
		? null
		: "⚠️ The vault's remote could not be reached, so notes written on another machine may be missing here. Say so if an answer depends on recent notes.";
}

function unsharedNote(root: string, git: Git, now: number): string | null {
	const old = (changedFiles(git)?.files ?? []).filter((f) => {
		try {
			return now - statSync(join(root, f)).mtimeMs > DAY_MS;
		} catch {
			return false; // gone since git listed it
		}
	});
	const unpushed = (text(git, "log", "--format=%ct", "@{upstream}..HEAD") ?? "").split("\n").filter((t) => t !== "");
	const parts: string[] = [];
	if (old.length > 0) parts.push(`${old.length} file(s) uncommitted for over a day (${sample(old)})`);
	if (unpushed.some((t) => now - Number(t) * 1000 > DAY_MS)) parts.push(`${unpushed.length} commit(s) not on the remote, the oldest for over a day`);
	return parts.length > 0 ? `⚠️ Only on this machine: ${parts.join("; ")}. Tell the user once; what to do about it is their call.` : null;
}

/** What a session should know about this checkout and its remote, or null. Without an upstream there is nothing to compare. */
export function vaultSyncNote(root: string, now: number = Date.now()): string | null {
	const git = gitIn(root, GIT_BUDGET_MS);
	const branch = text(git, "symbolic-ref", "--quiet", "--short", "HEAD")?.trim();
	if (!branch || text(git, "rev-parse", "--abbrev-ref", "@{upstream}") === null) return null;
	const remote = text(git, "config", "--get", `branch.${branch}.remote`)?.trim();
	if (!remote || remote === ".") return null;
	if (isTemplateRemote(text(git, "remote", "get-url", remote) ?? "")) return null;
	const notes = [behindNote(git, remote), unsharedNote(root, git, now)].filter((n) => n !== null);
	return notes.length > 0 ? notes.join("\n") : null;
}
