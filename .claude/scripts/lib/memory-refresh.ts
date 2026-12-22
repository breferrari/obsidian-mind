/**
 * Keeps Claude Code's MEMORY.md in step with brain/ from the hooks (#425), so
 * a note added, renamed or re-described is in the index without anyone running
 * the generator.
 *
 * Only an index this template generated is rewritten. A MEMORY.md that starts
 * any other way holds something written by hand or by Claude Code itself, and
 * replacing it would lose it: it is reported and left alone. The one exception
 * is the starter file earlier releases told users to copy there, unedited.
 */

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write.ts";
import { type BrainNote, GENERATED_PREFIX, generateMemoryIndex, overBudgetMessage } from "./automemory-index.ts";
import { readFrontmatterKeys } from "./frontmatter.ts";
import { extractFrontmatterField, isMarkdownFilename } from "./session-start.ts";
import { extractWikilinkTargets } from "./wikilinks.ts";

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

/** Whether the frontmatter tags include `index` or `moc`. */
function hasIndexTag(content: string): boolean {
	const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content)?.[1] ?? "";
	return readFrontmatterKeys(fm).tags.some((t) => t === "index" || t === "moc");
}

/**
 * Collect brain/ notes (name, description, place in the tree) for index
 * generation, or null when brain/ is missing.
 */
export function collectBrainNotes(root: string): BrainNote[] | null {
	let entries: string[] = [];
	try {
		entries = readdirSync(join(root, "brain")).filter((n) =>
			isMarkdownFilename(n),
		);
	} catch {
		return null;
	}
	return entries.map((f) => {
		const name = f.replace(/\.md$/i, "");
		try {
			const content = readFileSync(join(root, "brain", f), "utf-8");
			return {
				name,
				description: extractFrontmatterField(content, "description"),
				isIndex: hasIndexTag(content),
				pinned: extractFrontmatterField(content, "pinned") === "true",
				links: extractWikilinkTargets(content).map((t) => t.replace(/^brain\//, "").replace(/\.md$/i, "")),
			};
		} catch {
			return { name, description: null }; // unreadable → listed, no description
		}
	});
}

/** `.claude/memory-template.md` as shipped up to v10.0.0, whose setup steps had users copy it to MEMORY.md. */
const COPIED_TEMPLATE_SHA256 = "59a9ca283aee6faf8529a0b43bceca393a838fa881e36265d6016add02b8d4ee";

/** Whether a MEMORY.md holds nothing of the user's: empty, generated, or the starter file unedited. */
const isReplaceable = (current: string): boolean =>
	current.trim() === "" ||
	current.startsWith(GENERATED_PREFIX) ||
	createHash("sha256").update(`${current.replaceAll("\r", "").trimEnd()}\n`).digest("hex") === COPIED_TEMPLATE_SHA256;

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
		if (!isReplaceable(current)) {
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
