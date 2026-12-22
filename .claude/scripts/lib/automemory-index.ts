/**
 * MEMORY.md generation (#125) — the auto-memory index as a DERIVED view.
 *
 * NOT the vault memory layer. This module builds Claude Code's local
 * `MEMORY.md` pointer index; `memory-write.ts` / `memory-recall.ts` are the
 * cross-repo vault memory reached over MCP. Two unrelated things were both
 * called "memory" until this file was renamed — the entry script keeps its
 * original name because it is quoted verbatim in `om-wrap-up.md` and pinned in
 * `vault-manifest.json`, and a rename there would break a documented command.
 *
 * .claude/rules/memory.md doctrine: `~/.claude/.../memory/MEMORY.md` is an auto-loaded
 * index ONLY — pointers to brain/ topic notes, never content. The doctrine
 * only holds if the index is derivable: the moment authored knowledge
 * accumulates there, it forks the source of truth and silently desyncs
 * from the vault. This module makes it derivable — deterministic output
 * from brain/ sources, byte-for-byte reproducible, so nothing authored
 * can be lost on regeneration because nothing authored is permitted.
 */

export type BrainNote = {
	/** Note name without extension, e.g. "Gotchas". */
	readonly name: string;
	/** Frontmatter description, or null when absent. */
	readonly description: string | null;
	/** Tagged `index` or `moc`: a map of other notes, always on a line of its own. */
	readonly isIndex?: boolean;
	/** `pinned: true`: its rule must be seen before anyone opens the note. */
	readonly pinned?: boolean;
	/** Names of the notes this one links to. */
	readonly links?: readonly string[];
};

/** How every generated index starts, so a file someone wrote by hand is told apart (lib/memory-refresh.ts). */
export const GENERATED_PREFIX = "All durable memory lives in the vault under `brain/`";

export const MEMORY_INDEX_HEADER =
	`${GENERATED_PREFIX} per .claude/rules/memory.md. ` +
	"This index points to vault topic notes — never write content here. " +
	"It is a map, not the search: when a subject comes up, search the vault too (`.claude/rules/` and AGENTS.md say how). " +
	"A name after **Holds:** is the note `brain/<name>.md`. " +
	"Regenerated from brain/ frontmatter (see `generate-memory-index.ts`); " +
	"hand edits will be overwritten.";

/**
 * Claude Code loads "the first 200 lines or 25KB of MEMORY.md, whichever comes
 * first" (https://code.claude.com/docs/en/memory, read 2026-12-22) and drops
 * the rest, so the notes sorted last vanish with nothing in the file to show
 * it. Both limits are held with room to spare.
 */
export const MEMORY_INDEX_BUDGET_BYTES = 24_500;
export const MEMORY_INDEX_BUDGET_LINES = 195;

/** Length of the prefix two names share. */
function sharedPrefix(a: string, b: string): number {
	let i = 0;
	while (i < a.length && i < b.length && a[i] === b[i]) i++;
	return i;
}

/**
 * Notes that get no line of their own, each with the note whose line names it.
 *
 * brain/ is a tree and MEMORY.md is its top, so the file grows with families
 * and pins rather than with notes. A note moves under another only when BOTH
 * hold: its name marks it as part of a family ("Gotchas - X" under
 * "Gotchas"), and a note that has a line of its own links to it: the family's
 * head, or an index note. The name alone would lose a note nobody indexed;
 * the link alone would hide a note every index happens to mention.
 *
 * Shorter names are settled first, so a note never lands under one that has
 * itself moved. Of several holders the closest by name wins.
 */
export function holders(notes: readonly BrainNote[]): Map<string, string> {
	const out = new Map<string, string>();
	const heads = (n: BrainNote) => notes.filter((p) => n.name.startsWith(`${p.name} - `));
	for (const n of [...notes].sort((a, b) => a.name.length - b.name.length || compare(a.name, b.name))) {
		if (n.isIndex || n.pinned) continue;
		const family = heads(n);
		if (family.length === 0) continue;
		let best: BrainNote | undefined;
		for (const h of notes) {
			if (h === n || out.has(h.name) || !h.links?.includes(n.name)) continue;
			if (!h.isIndex && !family.includes(h)) continue;
			const closer = best === undefined ? 1 : sharedPrefix(h.name, n.name) - sharedPrefix(best.name, n.name);
			if (best === undefined || closer > 0 || (closer === 0 && compare(h.name, best.name) < 0)) best = h;
		}
		if (best !== undefined) out.set(n.name, best.name);
	}
	return out;
}

/** Why the index will not load whole and what to do about it, or null when it will. */
export function overBudgetMessage(index: string): string | null {
	const bytes = Buffer.byteLength(index, "utf-8");
	const lines = index.split("\n").length - 1;
	if (bytes <= MEMORY_INDEX_BUDGET_BYTES && lines <= MEMORY_INDEX_BUDGET_LINES) return null;
	const families = new Map<string, number>();
	for (const line of index.split("\n")) {
		const name = line.match(/^- \[\[brain\/(.+?)\]\]/)?.[1];
		if (name === undefined) continue;
		const family = name.split(" - ")[0] ?? name;
		families.set(family, (families.get(family) ?? 0) + Buffer.byteLength(line, "utf-8"));
	}
	const [family, size] = [...families].sort((a, b) => b[1] - a[1])[0] ?? ["none", 0];
	return (
		`MEMORY.md is ${bytes} bytes and ${lines} lines, past what Claude Code loads (${MEMORY_INDEX_BUDGET_BYTES} bytes, ${MEMORY_INDEX_BUDGET_LINES} lines), so its last notes will not load. ` +
		`Largest family: "${family}" (${size} bytes). Link its notes from "${family}", or remove \`pinned: true\` where a rule can wait until the note is opened.`
	);
}

/**
 * Codepoint comparison, not locale collation (collation rules can vary across
 * ICU versions and would leak into the bytes); case-insensitive primary with a
 * case-sensitive tie-break so "Foo" vs "foo" still has ONE canonical order
 * regardless of input order.
 */
function compare(a: string, b: string): number {
	const cmp = (x: string, y: string): number => (x < y ? -1 : x > y ? 1 : 0);
	return cmp(a.toLowerCase(), b.toLowerCase()) || cmp(a, b);
}

/**
 * Render the index. Deterministic: notes are sorted by name, the same input
 * always produces the same bytes. Never shortens a description: a clipped rule
 * is a topic label. The caller reports overBudgetMessage instead.
 */
export function generateMemoryIndex(notes: readonly BrainNote[]): string {
	const sorted = [...notes].sort((a, b) => compare(a.name, b.name));
	const under = holders(notes);
	const held = new Map<string, string[]>();
	for (const { name } of sorted) {
		const holder = under.get(name);
		if (holder !== undefined) held.set(holder, [...(held.get(holder) ?? []), name]);
	}
	const lines = [MEMORY_INDEX_HEADER, ""];
	for (const n of sorted) {
		if (under.has(n.name)) continue;
		const names = held.get(n.name);
		lines.push(
			`- [[brain/${n.name}]] — ${n.description ?? "(no description)"}` + (names ? ` **Holds:** ${names.join(" · ")}` : ""),
		);
	}
	return lines.join("\n") + "\n";
}
