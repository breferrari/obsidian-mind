/**
 * Keeps Claude Code's MEMORY.md in step with brain/ from the hooks (#425), so
 * a note added, renamed or re-described is in the index without anyone running
 * the generator.
 *
 * Only an index this template generated is rewritten. A MEMORY.md that starts
 * any other way holds something written by hand or by Claude Code itself, and
 * replacing it would lose it: it is reported and left alone.
 */

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { collectBrainNotes } from "../generate-memory-index.ts";
import { writeFileAtomic } from "./atomic-write.ts";
import { GENERATED_PREFIX, generateMemoryIndex, overBudgetMessage } from "./automemory-index.ts";

/**
 * Claude Code's project folder name: every character that is not a letter,
 * a digit or `-` becomes `-`, case kept, on every platform. Observed:
 * `C:\Dev\site.com-next` → `C--Dev-site-com-next`, a path with spaces →
 * dashes, `C:\` → `C--`, `/home/a/vault` → `-home-a-vault`. The same rule as
 * `.github/scripts/delivery-gate.ts:sessionDirs`.
 */
export function projectSlug(path: string): string {
	return path.replace(/[^A-Za-z0-9-]/g, "-");
}

/**
 * The auto-memory folder for this vault. Claude Code may slug the path as
 * given or as resolved (macOS's /var is /private/var), so both are tried and
 * the first that exists wins; neither existing means no memory here.
 */
export function deriveMemoryDir(vaultRoot: string): string {
	const override = process.env["TIDY_FIX_MEMORY_DIR"];
	if (override) return override;
	const projects = join(
		process.env["CLAUDE_CONFIG_DIR"] ?? join(homedir(), ".claude"),
		"projects",
	);
	let real = vaultRoot;
	try {
		real = realpathSync(vaultRoot);
	} catch {
		/* keep the path as given */
	}
	const dirs = [...new Set([vaultRoot, real].map(projectSlug))].map((slug) =>
		join(projects, slug, "memory"),
	);
	return dirs.find((d) => existsSync(d)) ?? (dirs[0] as string);
}

/** What is wrong with MEMORY.md. `kind` identifies it; the text carries sizes that change from turn to turn. */
export type MemoryIndexProblem = {
	readonly kind: "not-generated" | "over-budget" | "write-failed";
	/** One line for the user's summary. */
	readonly claim: string;
	readonly text: string;
};

/**
 * Rewrite MEMORY.md when brain/ says something else, and return what is wrong
 * with it, or null. Does nothing where Claude Code keeps no memory folder for
 * this vault (another agent, or a first session): never creates one.
 */
export function refreshMemoryIndex(vaultRoot: string): MemoryIndexProblem | null {
	const dir = deriveMemoryDir(vaultRoot);
	if (!existsSync(dir)) return null;
	const notes = collectBrainNotes(vaultRoot);
	if (notes === null || notes.length === 0) return null;
	const index = generateMemoryIndex(notes);
	const target = join(dir, "MEMORY.md");
	try {
		const current = existsSync(target) ? readFileSync(target, "utf-8") : "";
		if (current.trim() !== "" && !current.startsWith(GENERATED_PREFIX)) {
			return {
				kind: "not-generated",
				claim: "MEMORY.md is not the generated index",
				text: "Claude Code's MEMORY.md for this vault was not generated from brain/, so it is left alone and may be missing notes. Move anything worth keeping into brain/, then replace it with the output of `.claude/scripts/generate-memory-index.ts`; the hooks keep it current from then on.",
			};
		}
		if (current !== index) writeFileAtomic(target, index);
	} catch (err) {
		return { kind: "write-failed", claim: "MEMORY.md could not be updated", text: `MEMORY.md could not be updated: ${(err as Error).message}` };
	}
	const text = overBudgetMessage(index);
	return text === null ? null : { kind: "over-budget", claim: "MEMORY.md is too large to load whole", text };
}
