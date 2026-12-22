/**
 * Notes an uncommitted change broke, however it was made (#426).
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

/** The Stop hook has 5 s in all (.claude/settings.json); every git call here shares this. */
const GIT_BUDGET_MS = 2_000;

/** A git runner for one vault and one budget: stdout as bytes, or null when the call failed. */
type Git = (args: readonly string[], input?: string) => Buffer | null;

function gitIn(vaultRoot: string): Git {
	const deadline = Date.now() + GIT_BUDGET_MS;
	return (args, input) => {
		const r = spawnSync("git", args as string[], {
			cwd: vaultRoot,
			timeout: Math.max(1, deadline - Date.now()),
			maxBuffer: 64 * 1024 * 1024,
			windowsHide: true,
			...(input === undefined ? {} : { input }),
		});
		return r.status === 0 ? r.stdout : null;
	};
}

/**
 * Changed and untracked files, relative to the vault root, or null when git
 * cannot say. `-z` gives names as they are: without it git quotes and escapes
 * any name outside ASCII. `--relative` keeps the names relative to the vault,
 * and to the vault alone, when it is a folder inside a larger repository.
 */
export function changedFiles(git: Git): string[] | null {
	const list = (...args: string[]): string[] | null =>
		git(args)?.toString("utf-8").split("\0").filter((f) => f !== "") ?? null;
	const untracked = list("ls-files", "-z", "--others", "--exclude-standard");
	if (untracked === null) return null;
	// Fails in a repository with no commit yet, where everything staged is new.
	const edited = list("diff", "-z", "--name-only", "--relative", "--diff-filter=d", "HEAD") ?? list("ls-files", "-z", "--cached");
	return [...new Set([...(edited ?? []), ...untracked])].sort();
}

/** The committed text of each path that has one, read in a single git call. */
function committedText(git: Git, paths: readonly string[]): Map<string, string> {
	const out = new Map<string, string>();
	const askable = paths.filter((p) => !p.includes("\n"));
	if (askable.length === 0) return out;
	const bytes = git(["cat-file", "--batch"], askable.map((p) => `HEAD:./${p}\n`).join(""));
	if (bytes === null) return out;
	// One answer per path, in order: "<oid> blob <size>\n<content>\n", or a
	// single line ending in "missing" for a path with no committed version.
	let at = 0;
	for (const path of askable) {
		const eol = bytes.indexOf(10, at);
		if (eol === -1) break;
		const size = / blob (\d+)$/.exec(bytes.toString("utf-8", at, eol))?.[1];
		at = eol + 1;
		if (size === undefined) continue;
		out.set(path, bytes.toString("utf-8", at, at + Number(size)));
		at += Number(size) + 1;
	}
	return out;
}

/** A warning without its counts and line numbers, so the same problem compares equal after an edit. */
const kindOf = (warning: string): string => warning.replace(/\d+/g, "#");

/**
 * The notes an uncommitted change broke. A new note counts for anything
 * `validateContent` says about it; an edited one only for a problem its
 * committed version did not have. Most notes the template ships fail some
 * rule (no `date`), and an edit to one of those is not what broke it.
 *
 * Files under `memoryRoot` are written by the MCP server: a shape the server
 * chose is not the agent's to fix.
 */
export function invalidChangedNotes(vaultRoot: string, manifestJson: string | null, memoryRoot: string): string[] {
	const git = gitIn(vaultRoot);
	const files = changedFiles(git);
	if (files === null) return [];
	let manifest: unknown = null;
	try {
		manifest = manifestJson === null ? null : JSON.parse(manifestJson);
	} catch {
		/* malformed manifest → the default required fields */
	}
	const required = parseFrontmatterRequired(manifest);
	const found = new Map<string, readonly string[]>();
	for (const relPath of files) {
		if (shouldSkipFile(relPath) || relPath.startsWith(`${memoryRoot}/`)) continue;
		try {
			const warnings = validateContent(readFileSync(join(vaultRoot, relPath), "utf-8"), { required, relPath });
			if (warnings.length > 0) found.set(relPath, warnings);
		} catch {
			/* gone since git listed it */
		}
	}
	const before = committedText(git, [...found.keys()]);
	return [...found].flatMap(([relPath, warnings]) => {
		const old = before.get(relPath);
		if (old === undefined) return [relPath];
		const known = new Set(validateContent(old, { required, relPath }).map(kindOf));
		return warnings.some((w) => !known.has(kindOf(w))) ? [relPath] : [];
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
