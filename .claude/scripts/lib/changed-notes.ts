/**
 * Uncommitted notes that break the note rules, however they were edited (#426).
 *
 * validate-write.ts sees what the Write and Edit tools touch. A note changed
 * through a shell command never reaches it, and the files a command changed
 * cannot be read reliably from its text, so Stop asks git instead.
 *
 * A vault that is not a git repository has no list to work from: no findings.
 */

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFrontmatterRequired, shouldSkipFile, validateContent } from "./frontmatter.ts";

/** The Stop hook has 5 s in all (.claude/settings.json); both git calls share this. */
const GIT_BUDGET_MS = 2_000;

/**
 * Changed and untracked files, relative to the vault root, or null when git
 * cannot say. `-z` gives names as they are: without it git quotes and escapes
 * any name outside ASCII. `--relative` keeps the names relative to the vault,
 * and to the vault alone, when it is a folder inside a larger repository.
 */
export function changedFiles(vaultRoot: string): string[] | null {
	const deadline = Date.now() + GIT_BUDGET_MS;
	const git = (...args: string[]): string[] | null => {
		const r = spawnSync("git", args, {
			cwd: vaultRoot,
			encoding: "utf-8",
			timeout: Math.max(1, deadline - Date.now()),
			maxBuffer: 16 * 1024 * 1024,
			windowsHide: true,
		});
		return r.status === 0 ? r.stdout.split("\0").filter((f) => f !== "") : null;
	};
	const untracked = git("ls-files", "-z", "--others", "--exclude-standard");
	if (untracked === null) return null;
	// Fails in a repository with no commit yet, where everything staged is new.
	const edited = git("diff", "-z", "--name-only", "--relative", "--diff-filter=d", "HEAD") ?? git("ls-files", "-z", "--cached");
	return [...new Set([...(edited ?? []), ...untracked])].sort();
}

/**
 * The changed notes `validateContent` has something to say about. Files under
 * `memoryRoot` are written by the MCP server: a shape the server chose is not
 * the agent's to fix.
 */
export function invalidChangedNotes(vaultRoot: string, manifestJson: string | null, memoryRoot: string): string[] {
	const files = changedFiles(vaultRoot);
	if (files === null) return [];
	let manifest: unknown = null;
	try {
		manifest = manifestJson === null ? null : JSON.parse(manifestJson);
	} catch {
		/* malformed manifest → the default required fields */
	}
	const required = parseFrontmatterRequired(manifest);
	return files.filter((relPath) => {
		if (shouldSkipFile(relPath) || relPath.startsWith(`${memoryRoot}/`)) return false;
		try {
			return validateContent(readFileSync(join(vaultRoot, relPath), "utf-8"), { required, relPath }).length > 0;
		} catch {
			return false; // gone since git listed it
		}
	});
}

/** The finding's claim, which opens its line in the report and stands alone in the user's summary. */
export const invalidNotesClaim = (count: number): string => `${count} changed note(s) break the note rules`;

/** The finding as report lines, or [] when every changed note is fine. */
export function formatInvalidNotes(notes: readonly string[]): string[] {
	if (notes.length === 0) return [];
	const shown = notes.slice(0, 10).map((n) => `   - ${n}`);
	if (notes.length > shown.length) shown.push(`   - … and ${notes.length - shown.length} more`);
	return [`⚠️  ${invalidNotesClaim(notes.length)} (frontmatter, wikilinks or hard wraps) — fix the ones this session changed:`, ...shown];
}
