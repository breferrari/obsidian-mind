/**
 * MEMORY.md follows brain/ from the hooks (#425). The unit half drives
 * refreshMemoryIndex against a temp vault and memory folder; the other half
 * runs the two hooks that call it, since a function nobody calls keeps
 * nothing current.
 */

import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { collectBrainNotes } from "../generate-memory-index.ts";
import { refreshMemoryIndex } from "../lib/memory-refresh.ts";
import { rmTemp, runScript } from "./_helpers.ts";

const SCRIPTS = resolve(dirname(fileURLToPath(import.meta.url)), "..");
let tmp = "";
let root = "";
let mem = "";
const saved = process.env["TIDY_FIX_MEMORY_DIR"];

const brain = (name: string, description: string, body = "", extra = ""): void =>
	writeFileSync(join(root, "brain", `${name}.md`), `---\ndescription: "${description}"\n${extra}tags:\n  - brain\n---\n\n# ${name}\n\n${body}\n`);
const memory = (): string => readFileSync(join(mem, "MEMORY.md"), "utf-8");

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "memory-refresh-"));
	root = join(tmp, "vault");
	mem = join(tmp, "memory");
	mkdirSync(join(root, "brain"), { recursive: true });
	mkdirSync(mem);
	writeFileSync(join(root, "vault-manifest.json"), "{}");
	process.env["TIDY_FIX_MEMORY_DIR"] = mem;
	brain("Gotchas", "first wording");
});
afterEach(() => {
	if (saved === undefined) delete process.env["TIDY_FIX_MEMORY_DIR"];
	else process.env["TIDY_FIX_MEMORY_DIR"] = saved;
	rmTemp(tmp);
});

describe("refreshMemoryIndex", () => {
	test("writes the index, and a changed description reaches it on the next run", () => {
		assert.equal(refreshMemoryIndex(root), null);
		assert.match(memory(), /first wording/);
		brain("Gotchas", "second wording");
		assert.equal(refreshMemoryIndex(root), null);
		assert.match(memory(), /second wording/);
	});

	test("unchanged notes: the file is not rewritten", () => {
		refreshMemoryIndex(root);
		const old = new Date(2020, 0, 1);
		utimesSync(join(mem, "MEMORY.md"), old, old);
		refreshMemoryIndex(root);
		assert.equal(statSync(join(mem, "MEMORY.md")).mtimeMs, old.getTime());
	});

	test("no memory folder: nothing is created", () => {
		process.env["TIDY_FIX_MEMORY_DIR"] = join(tmp, "absent");
		assert.equal(refreshMemoryIndex(root), null);
		assert.equal(existsSync(join(tmp, "absent")), false);
	});

	test("a MEMORY.md nobody generated is reported and left byte for byte", () => {
		const own = "# Memory\n\n- the deploy key rotates in March\n";
		writeFileSync(join(mem, "MEMORY.md"), own);
		assert.equal(refreshMemoryIndex(root)?.kind, "not-generated");
		assert.equal(memory(), own);
	});

	test("an index from an earlier release is recognised and replaced", () => {
		writeFileSync(join(mem, "MEMORY.md"), "All durable memory lives in the vault under `brain/` per CLAUDE.md. Old.\n");
		assert.equal(refreshMemoryIndex(root), null);
		assert.match(memory(), /first wording/);
	});

	test("over budget: written whole, and reported", () => {
		for (let i = 0; i < 150; i++) brain(`Topic ${i}`, "d".repeat(150));
		assert.equal(refreshMemoryIndex(root)?.kind, "over-budget");
		assert.match(memory(), /\[\[brain\/Topic 99\]\]/);
	});

	test("a write that fails is reported, not thrown", () => {
		mkdirSync(join(mem, "MEMORY.md"));
		assert.equal(refreshMemoryIndex(root)?.kind, "write-failed");
	});
});

describe("collectBrainNotes reads a note's place in the tree", () => {
	test("tags in list and inline form, pins, and links with a folder, alias or heading", () => {
		brain("Listed", "x", "[[brain/Gotchas|alias]] and [[Patterns#Part]]", "pinned: true\n");
		writeFileSync(join(root, "brain", "Inline.md"), "---\ndescription: y\ntags: [brain, index]\n---\n\nThe word moc in the body.\n");
		writeFileSync(join(root, "brain", "Body.md"), "---\ndescription: z\ntags:\n  - brain\n---\n\ntags: index\n");
		const by = new Map((collectBrainNotes(root) ?? []).map((n) => [n.name, n]));
		assert.equal(by.get("Listed")?.pinned, true);
		assert.equal(by.get("Listed")?.isIndex, false);
		assert.deepEqual(by.get("Listed")?.links, ["Gotchas", "Patterns"]);
		assert.equal(by.get("Inline")?.isIndex, true);
		assert.equal(by.get("Body")?.isIndex, false);
	});
});

describe("the hooks that call it", () => {
	const hook = (script: string, stdin: object) =>
		runScript(join(SCRIPTS, script), stdin, {
			CLAUDE_PROJECT_DIR: root,
			TIDY_FIX_MEMORY_DIR: mem,
			STOP_CHECKLIST_STATE: join(tmp, "state.json"),
			STOP_HANDOFF_DIR: join(tmp, "handoff"),
		});

	for (const [script, stdin] of [
		["session-start.ts", { source: "startup" }],
		["stop-checklist.ts", { hook_event_name: "Stop", session_id: "s1" }],
	] as const) {
		test(`${script} brings MEMORY.md up to date`, () => {
			assert.equal(hook(script, stdin).code, 0);
			assert.match(memory(), /first wording/);
		});

		test(`${script} reports a MEMORY.md it will not replace`, () => {
			writeFileSync(join(mem, "MEMORY.md"), "my own notes\n");
			assert.match(hook(script, stdin).stdout, /MEMORY\.md/);
			assert.equal(memory(), "my own notes\n");
		});

		test(`${script} standing down for the mod leaves MEMORY.md alone`, () => {
			assert.equal(hook(script, { ...stdin, om_mod: "standdown" }).code, 0);
			assert.equal(existsSync(join(mem, "MEMORY.md")), false);
		});
	}
});
