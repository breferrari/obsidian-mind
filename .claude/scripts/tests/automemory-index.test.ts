/**
 * Tests for the MEMORY.md regen property (#125): the index is a DERIVED
 * view — deterministic, pointer-only, rebuildable with zero authored loss
 * because nothing authored is permitted in it.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
	MEMORY_INDEX_BUDGET_BYTES,
	MEMORY_INDEX_BUDGET_LINES,
	MEMORY_INDEX_HEADER,
	generateMemoryIndex,
	overBudgetMessage,
	type BrainNote,
} from "../lib/automemory-index.ts";

const NOTES: readonly BrainNote[] = [
	{ name: "Patterns", description: "Recurring patterns and conventions" },
	{ name: "Gotchas", description: "Things that bit before" },
	{ name: "Key Decisions", description: null },
];

describe("generateMemoryIndex", () => {
	test("deterministic: same input → byte-identical output, order-independent", () => {
		const a = generateMemoryIndex(NOTES);
		const b = generateMemoryIndex([...NOTES].reverse());
		assert.equal(a, b);
	});

	test("pointer-only: every content line is traceable to an input note", () => {
		const out = generateMemoryIndex(NOTES);
		const contentLines = out
			.split("\n")
			.filter((l) => l.startsWith("- "));
		assert.equal(contentLines.length, NOTES.length);
		for (const line of contentLines) {
			assert.match(line, /^- \[\[brain\/.+\]\] — /);
			const name = line.match(/^\- \[\[brain\/(.+?)\]\]/)?.[1];
			assert.ok(NOTES.some((n) => n.name === name), `untraceable line: ${line}`);
		}
	});

	test("regen property: delete-and-rebuild loses nothing authored (there is nothing authored)", () => {
		const first = generateMemoryIndex(NOTES);
		// Simulate deletion + regeneration from the same sources.
		const rebuilt = generateMemoryIndex(NOTES);
		assert.equal(first, rebuilt);
		// Header declares the contract.
		assert.ok(first.startsWith(MEMORY_INDEX_HEADER));
		assert.match(first, /hand edits will be overwritten/);
	});

	test("sorted case-insensitively; missing description gets the fallback", () => {
		const out = generateMemoryIndex(NOTES);
		const lines = out.split("\n").filter((l) => l.startsWith("- "));
		assert.match(lines[0] ?? "", /Gotchas/);
		assert.match(lines[1] ?? "", /Key Decisions.*\(no description\)/);
		assert.match(lines[2] ?? "", /Patterns/);
	});

	test("empty brain → header only, no dangling lines", () => {
		const out = generateMemoryIndex([]);
		assert.equal(out, MEMORY_INDEX_HEADER + "\n\n");
	});
});

describe("determinism under case-collisions", () => {
	test("names differing only by case get one canonical order, input-order-independent", () => {
		const a = generateMemoryIndex([
			{ name: "foo", description: "lower" },
			{ name: "Foo", description: "upper" },
		]);
		const b = generateMemoryIndex([
			{ name: "Foo", description: "upper" },
			{ name: "foo", description: "lower" },
		]);
		assert.equal(a, b);
		assert.ok(a.indexOf("[[brain/Foo]]") < a.indexOf("[[brain/foo]]"));
	});
});

/** The index's lines, by note name. */
function linesOf(index: string): Map<string, string> {
	return new Map(
		index.split("\n").flatMap((l) => {
			const name = /^- \[\[brain\/(.+?)\]\]/.exec(l)?.[1];
			return name === undefined ? [] : [[name, l] as const];
		}),
	);
}

const note = (name: string, extra: Partial<BrainNote> = {}): BrainNote => ({ name, description: `about ${name}`, ...extra });

describe("the index is the top of the brain/ tree (#424)", () => {
	const family: readonly BrainNote[] = [
		note("Gotchas", { links: ["Gotchas - Shells", "Gotchas - Paths", "Patterns"] }),
		note("Gotchas - Paths"),
		note("Gotchas - Shells"),
		note("Gotchas - Unlinked"),
		note("Memories", { isIndex: true, links: ["Gotchas", "Patterns"] }),
		note("Patterns"),
	];

	test("a family note its head links to is named on the head's line, without one of its own", () => {
		const lines = linesOf(generateMemoryIndex(family));
		assert.equal(lines.get("Gotchas"), "- [[brain/Gotchas]] — about Gotchas **Holds:** Gotchas - Paths · Gotchas - Shells");
		assert.equal(lines.has("Gotchas - Paths"), false);
		assert.equal(lines.has("Gotchas - Shells"), false);
	});

	test("a family note nobody links to keeps its line: collapsing it would hide it", () => {
		assert.ok(linesOf(generateMemoryIndex(family)).has("Gotchas - Unlinked"));
	});

	test("a link alone collapses nothing: a note an index lists outside its family keeps its line", () => {
		const lines = linesOf(generateMemoryIndex(family));
		assert.ok(lines.has("Patterns"));
		assert.doesNotMatch(lines.get("Memories") ?? "", /Holds/);
	});

	test("a pinned note keeps its line, and its head does not also name it", () => {
		const lines = linesOf(generateMemoryIndex(family.map((n) => (n.name === "Gotchas - Paths" ? { ...n, pinned: true } : n))));
		assert.ok(lines.has("Gotchas - Paths"));
		assert.match(lines.get("Gotchas") ?? "", /\*\*Holds:\*\* Gotchas - Shells$/);
	});

	test("a separate index note can hold a family, and the holder closest by name wins", () => {
		const lines = linesOf(
			generateMemoryIndex([
				note("Gotchas", { isIndex: true, links: ["Gotchas - Shells"] }),
				note("Gotchas - Shells"),
				note("Gotchas - Shells - Quoting"),
				note("Gotchas - Shells Index", { isIndex: true, links: ["Gotchas - Shells - Quoting"] }),
			]),
		);
		assert.match(lines.get("Gotchas - Shells Index") ?? "", /Holds:\*\* Gotchas - Shells - Quoting$/);
	});

	test("nested families: a note never lands under one that has no line itself", () => {
		const nested = [
			note("Gotchas", { links: ["Gotchas - Shells"] }),
			note("Gotchas - Shells", { links: ["Gotchas - Shells - Quoting"] }),
			note("Gotchas - Shells - Quoting"),
		];
		const index = generateMemoryIndex(nested);
		assert.ok(linesOf(index).has("Gotchas - Shells - Quoting"));
		for (const { name } of nested) assert.ok(index.includes(name));
	});

	test("two notes linking each other cannot hide one another", () => {
		const index = generateMemoryIndex([
			note("A", { links: ["A - B"] }),
			note("A - B", { links: ["A"] }),
		]);
		assert.ok(linesOf(index).has("A"));
		assert.match(index, /Holds:\*\* A - B/);
	});

	test("every note is named exactly once as a line or a held name, in any input order", () => {
		const a = generateMemoryIndex(family);
		assert.equal(generateMemoryIndex([...family].reverse()), a);
		const named = [...linesOf(a)].flatMap(([name, line]) => [name, ...(line.split("**Holds:** ")[1]?.split(" · ") ?? [])]);
		assert.deepEqual(named.sort(), family.map((n) => n.name).sort());
	});
});

describe("overBudgetMessage (#424)", () => {
	const long = "d".repeat(150);
	const topics = Array.from({ length: 150 }, (_, i) => `Gotchas - Topic number ${String(i).padStart(3, "0")}`);
	const flat = [note("Gotchas"), note("Patterns"), ...topics.map((name) => ({ name, description: long }))];

	test("a flat 150-note family is over, and the message names the family", () => {
		const index = generateMemoryIndex(flat);
		assert.ok(Buffer.byteLength(index) > MEMORY_INDEX_BUDGET_BYTES);
		assert.match(overBudgetMessage(index) ?? "", /Largest family: "Gotchas"/);
		assert.ok(index.includes(long), "a description was shortened");
	});

	test("the same notes linked from their head fit", () => {
		const linked = flat.map((n) => (n.name === "Gotchas" ? { ...n, links: topics } : n));
		assert.equal(overBudgetMessage(generateMemoryIndex(linked)), null);
	});

	test("the line limit counts on its own: short notes can pass it inside the byte budget", () => {
		const many = Array.from({ length: MEMORY_INDEX_BUDGET_LINES }, (_, i) => ({ name: `n${i}`, description: "x" }));
		const index = generateMemoryIndex(many);
		assert.ok(Buffer.byteLength(index) < MEMORY_INDEX_BUDGET_BYTES);
		assert.notEqual(overBudgetMessage(index), null);
	});
});
