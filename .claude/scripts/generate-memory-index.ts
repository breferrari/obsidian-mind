#!/usr/bin/env node
/**
 * Emit the auto-memory MEMORY.md index to stdout (#125), derived from
 * brain/ frontmatter. The caller owns the destination — the memory dir
 * path is session-specific (~/.claude/projects/<slug>/memory/), so the
 * agent redirects:
 *
 *   node --experimental-strip-types .claude/scripts/generate-memory-index.ts \
 *     > ~/.claude/projects/<slug>/memory/MEMORY.md
 *
 * The session-start and Stop hooks do this themselves (lib/memory-refresh.ts);
 * by hand it is for a MEMORY.md the hooks leave alone. An index too large to
 * load is still written, with the reason on stderr and exit code 1.
 *
 * Run from anywhere inside the vault: the root is found by walking up to
 * vault-manifest.json (lib/project-dir.ts), from CLAUDE_PROJECT_DIR when set.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isMainModule } from "./lib/main-guard.ts";
import {
	extractFrontmatterField,
	isMarkdownFilename,
} from "./lib/session-start.ts";
import { generateMemoryIndex, overBudgetMessage, type BrainNote } from "./lib/automemory-index.ts";
import { extractWikilinkTargets } from "./lib/wikilinks.ts";
import { resolveProjectDir } from "./lib/project-dir.ts";

/** Whether the frontmatter tags include `index` or `moc`, in list or inline form. */
function hasIndexTag(content: string): boolean {
	const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content)?.[1] ?? "";
	const tags = /^tags:[^\r\n]*(?:\r?\n[ \t]*-[^\r\n]*)*/m.exec(fm)?.[0].slice("tags:".length) ?? "";
	return tags.split(/[\s,[\]"']+/).some((t) => t === "index" || t === "moc");
}

/**
 * Collect brain/ notes (name, description, place in the tree) for index generation. Exported
 * so the tidy-fix consumer regenerates the index from the same walk.
 * Returns null when brain/ is missing.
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

function main(): void {
	const root = resolveProjectDir(process.cwd());
	const notes = collectBrainNotes(root);
	if (notes === null) {
		process.stderr.write("brain/ not found — run from the vault root.\n");
		process.exit(1);
	}
	const index = generateMemoryIndex(notes);
	process.stdout.write(index);
	const problem = overBudgetMessage(index);
	if (problem !== null) {
		process.stderr.write(`${problem}\n`);
		process.exitCode = 1;
	}
}

if (isMainModule(import.meta.url)) main();
