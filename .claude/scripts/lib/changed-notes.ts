/**
 * Notes an uncommitted change broke, however it was made (#426).
 *
 * validate-write.ts sees what the Write and Edit tools touch. A note changed
 * through a shell command never reaches it, and the files a command changed
 * cannot be read reliably from its text, so Stop asks git instead.
 *
 * A vault that is not a git repository has no list to work from: no findings.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { listCapped } from "./active-hygiene.ts";
import { parseFrontmatterRequired, shouldSkipFile, validateContent } from "./frontmatter.ts";
import { changedFiles, type Git, gitIn } from "./git.ts";

/** The Stop hook has 5 s in all (.claude/settings.json); every git call here shares this. */
const GIT_BUDGET_MS = 2_000;

/** The committed text of each path that has one, read in a single git call, or null when it failed. */
function committedText(git: Git, paths: readonly string[]): Map<string, string> | null {
	const out = new Map<string, string>();
	const askable = paths.filter((p) => !p.includes("\n"));
	if (askable.length === 0) return out;
	const bytes = git(["cat-file", "--batch"], { input: askable.map((p) => `HEAD:./${p}\n`).join("") });
	if (bytes === null) return null;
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

/** A note with no frontmatter gets that one warning, though it lacks every field: adding some of them is a repair. */
const NO_FRONTMATTER = "Missing YAML frontmatter";
const isMissingField = (warning: string): boolean => warning.startsWith("Missing `");

/**
 * The notes an uncommitted change broke. A new note counts for anything
 * `validateContent` says about it; an edited one only for a problem its
 * committed version did not have. Most notes the template ships fail some
 * rule (no `date`), and an edit to one of those is not what broke it; nor is
 * moving it. When git cannot say what was committed, nothing is reported.
 *
 * Files under `memoryRoot` are written by the MCP server: a shape the server
 * chose is not the agent's to fix.
 */
export function invalidChangedNotes(vaultRoot: string, manifestJson: string | null, memoryRoot: string, git: Git = gitIn(vaultRoot, GIT_BUDGET_MS)): string[] {
	const changes = changedFiles(git);
	if (changes === null) return [];
	let manifest: unknown = null;
	try {
		manifest = manifestJson === null ? null : JSON.parse(manifestJson);
	} catch {
		/* malformed manifest → the default required fields */
	}
	const required = parseFrontmatterRequired(manifest);
	const found = new Map<string, readonly string[]>();
	for (const relPath of changes.files) {
		if (shouldSkipFile(relPath) || relPath.startsWith(`${memoryRoot}/`)) continue;
		try {
			const warnings = validateContent(readFileSync(join(vaultRoot, relPath), "utf-8"), { required, relPath });
			if (warnings.length > 0) found.set(relPath, warnings);
		} catch {
			/* gone since git listed it */
		}
	}
	const committedAt = (relPath: string): string => changes.movedFrom.get(relPath) ?? relPath;
	const before = committedText(git, [...found.keys()].map(committedAt));
	if (before === null) return [];
	return [...found].flatMap(([relPath, warnings]) => {
		const old = before.get(committedAt(relPath));
		if (old === undefined) return [relPath];
		const known = new Set(validateContent(old, { required, relPath }).map(kindOf));
		const isKnown = (w: string): boolean => known.has(kindOf(w)) || (known.has(NO_FRONTMATTER) && isMissingField(w));
		return warnings.every(isKnown) ? [] : [relPath];
	});
}

/** The finding's claim, which opens its line in the report and stands alone in the user's summary. */
export const invalidNotesClaim = (count: number): string => `${count} changed note(s) break the note rules`;

/** The finding as report lines, or [] when every changed note is fine. */
export function formatInvalidNotes(notes: readonly string[]): string[] {
	if (notes.length === 0) return [];
	return [`⚠️  ${invalidNotesClaim(notes.length)} (frontmatter, wikilinks or hard wraps) — fix the ones this session changed:`, ...listCapped(notes, (n) => `   - ${n}`)];
}
