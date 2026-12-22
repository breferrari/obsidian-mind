/**
 * A qmd result that is a promoted capture names the note holding the current
 * text (#429). Paths are written as qmd prints them.
 */

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseHookContext } from "../lib/hook-io.ts";
import { promotedResults } from "../lib/promoted-results.ts";
import { rmTemp, runScript } from "./_helpers.ts";

const HOOK = resolve(dirname(fileURLToPath(import.meta.url)), "../qmd-promoted.ts");
let root = "";
const put = (rel: string, frontmatter: string): void => {
	mkdirSync(dirname(join(root, rel)), { recursive: true });
	writeFileSync(join(root, rel), `---\ndate: 2026-01-01\n${frontmatter}---\n\n# x\n`);
};
const find = (text: string, memoryRoot = "memories") => promotedResults(root, memoryRoot, text);
const result = (...files: string[]): string => JSON.stringify({ results: files.map((file) => ({ docid: "#1", file, score: 0.9 })) });

before(() => {
	root = mkdtempSync(join(tmpdir(), "promoted-results-"));
	writeFileSync(join(root, "vault-manifest.json"), "{}");
	put("memories/2026/01/2026-01-02 A cache, when cold, costs 40% (twice).md", 'promoted: "brain/Gotchas - Caching#^om-a1b2c3"\n');
	put("memories/2026/01/2026-01-03 Plain.md", "");
	put("memories/2026/01/2026-01-04 Whole note.md", "promoted: brain/Patterns\n");
	put("memories/2026/01/2026-01-05 決定 メモ.md", 'promoted: "brain/Patterns#Naming"\n');
	put("memories/2026/01/2026-01-06 Broken.md", 'promoted: "#^om-1"\n');
	put("memories/2026/01/2026-01-07 A B.md", "promoted: brain/Patterns\n");
	put("memories/2026/01/2026-01-07 A-B.md", "promoted: brain/Gotchas\n");
	put("memories/2026/01/2026-01-10 Rotate by 90° first ✅ v2.5.md", "promoted: brain/Patterns\n");
	put(`memories/2026/01/${"2026-01-11 データ保存".normalize("NFKD")}.md`, "promoted: brain/Patterns\n");
	put("captures/2026/01/2026-01-08 Moved root.md", "promoted: brain/Patterns\n");
});
after(() => rmTemp(root));

describe("promotedResults", () => {
	const COLD = "memories/2026/01/2026-01-02 A cache, when cold, costs 40% (twice).md";

	test("a slugged path finds its file and names the block it was promoted to", () => {
		for (const path of ["my-vault/memories/2026/01/2026-01-02-A-cache-when-cold-costs-40-twice.md", "qmd://my-vault/memories/2026/01/2026-01-02-a-cache-when-cold-costs-40-twice.md?index=my-vault", COLD]) {
			assert.deepEqual(find(result(path)), [{ capture: COLD, target: "brain/Gotchas - Caching.md#^om-a1b2c3" }], path);
		}
	});

	test("a bare marker and a heading marker are spelled as links resolve them", () => {
		assert.equal(find(result("v/memories/2026/01/2026-01-04-Whole-note.md"))[0]?.target, "brain/Patterns.md");
		assert.equal(find(result("v/memories/2026/01/2026-01-05-決定-メモ.md"))[0]?.target, "brain/Patterns.md#Naming");
	});

	test("symbols, dots and marks that stand apart are matched as qmd spells them", () => {
		// What qmd 2.5.3 prints for these two names.
		for (const name of ["2026-01-10-Rotate-by-90b0-first-2705-v2-5", "2026-01-11-テ-ータ保存", "2026-01-11-データ保存"]) {
			assert.equal(find(result(`v/memories/2026/01/${name}.md`)).length, 1, name);
		}
	});

	test("several captures, each once, in the result's order", () => {
		const text = result("v/memories/2026/01/2026-01-04-Whole-note.md", "v/brain/Patterns.md", "v/memories/2026/01/2026-01-05-決定-メモ.md", "v/memories/2026/01/2026-01-04-Whole-note.md");
		assert.deepEqual(find(text).map((r) => r.capture), ["memories/2026/01/2026-01-04 Whole note.md", "memories/2026/01/2026-01-05 決定 メモ.md"]);
	});

	test("says nothing for an unpromoted capture, a malformed marker, an unknown file, or two files with one slug", () => {
		for (const name of ["2026-01-03-Plain", "2026-01-06-Broken", "2026-01-09-Gone", "2026-01-07-A-B"]) {
			assert.deepEqual(find(result(`v/memories/2026/01/${name}.md`)), [], name);
		}
	});

	test("follows the manifest's memory root, on whole folder names", () => {
		const text = result("v/captures/2026/01/2026-01-08-Moved-root.md");
		assert.deepEqual(find(text), []);
		assert.equal(find(text, "captures").length, 1);
		assert.deepEqual(find(result("v/old-memories/2026/01/2026-01-04-Whole-note.md")), []);
	});
});

describe("the hook", () => {
	const run = (tool_response: unknown) => runScript(HOOK, { hook_event_name: "PostToolUse", tool_name: "mcp__qmd__query", tool_response }, { CLAUDE_PROJECT_DIR: root });

	test("names the note, for a string response and for content blocks", () => {
		const text = result("v/memories/2026/01/2026-01-04-Whole-note.md");
		for (const response of [text, [{ type: "text", text }], { content: [{ type: "text", text }] }]) {
			assert.match(parseHookContext(run(response).stdout, "PostToolUse"), /Whole note\.md` → `brain\/Patterns\.md`/);
		}
	});

	test("silent, and exit 0, when nothing is promoted or the input is malformed", () => {
		for (const r of [run(result("v/brain/Patterns.md")), run(null), runScript(HOOK, "not json", { CLAUDE_PROJECT_DIR: root })]) {
			assert.deepEqual([r.stdout, r.code], ["", 0]);
		}
	});
});
