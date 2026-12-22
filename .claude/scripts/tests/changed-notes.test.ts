/**
 * Notes changed outside the Write tool are checked at Stop (#426), from git's
 * list of what changed. Real git repositories, since how git names a file is
 * most of what can go wrong here.
 */

import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { formatInvalidNotes, invalidChangedNotes } from "../lib/changed-notes.ts";
import { gitIn } from "../lib/git.ts";
import { rmTemp, runScript, testGit } from "./_helpers.ts";

const STOP = resolve(dirname(fileURLToPath(import.meta.url)), "../stop-checklist.ts");
const VALID = '---\ndate: 2026-01-01\ndescription: "ok"\ntags:\n  - brain\n---\n\nSee [[Gotchas]].\n';
const BROKEN = "# No frontmatter\n";
let tmp = "";
let root = "";

const write = (rel: string, content: string): void => {
	mkdirSync(dirname(join(root, rel)), { recursive: true });
	writeFileSync(join(root, rel), content);
};
const git = (...args: string[]): string => testGit(root, ...args);
const commit = (): void => {
	git("add", "-A");
	git("commit", "-qm", "c");
};
const invalid = (): string[] => invalidChangedNotes(root, null, "memories");

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "changed-notes-"));
	root = join(tmp, "vault");
	write("vault-manifest.json", "{}");
	git("init", "-q");
	commit();
});
afterEach(() => rmTemp(tmp));

describe("invalidChangedNotes", () => {
	test("names a broken note that is untracked, edited or staged, and no valid one", () => {
		write("brain/Edited.md", VALID);
		write("brain/Staged.md", VALID);
		commit();
		write("brain/Edited.md", BROKEN);
		write("brain/Staged.md", BROKEN);
		git("add", "brain/Staged.md");
		write("brain/New.md", BROKEN);
		write("brain/Good.md", VALID);
		assert.deepEqual(invalid(), ["brain/Edited.md", "brain/New.md", "brain/Staged.md"]);
	});

	test("a broken note that was already committed is not this check's business", () => {
		write("brain/Old.md", BROKEN);
		commit();
		assert.deepEqual(invalid(), []);
	});

	test("an edit to a note that was already broken counts only when it adds a problem", () => {
		const noDate = VALID.replace("date: 2026-01-01\n", "");
		for (const f of ["Same", "Worse", "Ünïcode"]) write(`brain/${f}.md`, noDate);
		commit();
		write("brain/Same.md", `${noDate}\nOne more line.\n`);
		write("brain/Ünïcode.md", `${noDate}\nOne more line.\n`);
		write("brain/Worse.md", noDate.replace('description: "ok"\n', ""));
		assert.deepEqual(invalid(), ["brain/Worse.md"]);
	});

	test("moving a note that was already broken is not breaking it, however it was moved", () => {
		for (const f of ["Staged", "Plain", "Renamed"]) write(`work/active/${f}.md`, `${BROKEN}\nBody of ${f}, long enough to be recognised.\n`);
		commit();
		mkdirSync(join(root, "work/archive"), { recursive: true });
		git("mv", "work/active/Staged.md", "work/archive/Staged.md");
		git("mv", "work/active/Renamed.md", "work/archive/New name.md");
		renameSync(join(root, "work/active/Plain.md"), join(root, "work/archive/Plain.md"));
		assert.deepEqual(invalid(), []);
		write("brain/Other.md", BROKEN);
		assert.deepEqual(invalid(), ["brain/Other.md"]);
	});

	test("a partial repair is not a break", () => {
		write("brain/Bare.md", BROKEN);
		commit();
		write("brain/Bare.md", VALID.replace("date: 2026-01-01\n", ""));
		assert.deepEqual(invalid(), []);
	});

	test("deleted notes, staged or not, break nothing", () => {
		write("brain/A.md", BROKEN);
		write("brain/B.md", BROKEN);
		commit();
		rmSync(join(root, "brain/A.md"));
		git("rm", "-q", "brain/B.md");
		assert.deepEqual(invalid(), []);
	});

	test("names outside ASCII and with spaces are read as they are", () => {
		write("brain/設計 メモ.md", VALID);
		commit();
		write("brain/設計 メモ.md", BROKEN);
		write("brain/Decisão nova.md", BROKEN);
		assert.deepEqual(invalid().map((n) => n.normalize("NFC")), ["brain/Decisão nova.md", "brain/設計 メモ.md"]);
	});

	test("skips what validate-write skips, and the memory folder", () => {
		for (const f of ["thinking/x.md", "templates/x.md", "README.md", "memories/2026/01/x.md", "notes.txt"]) write(f, BROKEN);
		assert.deepEqual(invalid(), []);
		assert.deepEqual(invalidChangedNotes(root, null, "elsewhere"), ["memories/2026/01/x.md"]);
	});

	test("the manifest's required fields apply, by the note's folder", () => {
		write("work/active/Task.md", VALID);
		assert.deepEqual(invalid(), []);
		const manifest = JSON.stringify({ frontmatter_required: { global: ["date"], "work-note": ["status"] } });
		assert.deepEqual(invalidChangedNotes(root, manifest, "memories"), ["work/active/Task.md"]);
	});

	test("a vault inside a larger repository: its own notes only, by their vault path", () => {
		write("sub/brain/In.md", VALID);
		write("Outside.md", VALID);
		commit();
		write("sub/brain/In.md", BROKEN);
		write("sub/brain/New.md", BROKEN);
		write("Outside.md", BROKEN);
		assert.deepEqual(invalidChangedNotes(join(root, "sub"), null, "memories"), ["brain/In.md", "brain/New.md"]);
	});

	test("a repository with no commit yet still lists its notes", () => {
		rmSync(join(root, ".git"), { recursive: true, force: true });
		git("init", "-q");
		write("brain/Staged.md", BROKEN);
		git("add", "brain/Staged.md");
		write("brain/New.md", BROKEN);
		assert.deepEqual(invalid(), ["brain/New.md", "brain/Staged.md"]);
	});

	test("when git cannot read the committed text, nothing is called broken", () => {
		write("brain/Old.md", BROKEN);
		commit();
		write("brain/Old.md", `${BROKEN}\nMore.\n`);
		const real = gitIn(root, 5_000);
		assert.deepEqual(invalidChangedNotes(root, null, "memories", (args, call) => (args[0] === "cat-file" ? null : real(args, call))), []);
	});

	test("a spent budget answers null, not an empty list", () => {
		assert.equal(gitIn(root, 0)(["status"]), null);
	});

	test("not a git repository: no list, no findings", () => {
		rmSync(join(root, ".git"), { recursive: true, force: true });
		write("brain/New.md", BROKEN);
		assert.deepEqual(invalid(), []);
	});
});

test("a long list is capped, with the rest counted", () => {
	const lines = formatInvalidNotes(Array.from({ length: 13 }, (_, i) => `n${i}.md`));
	assert.equal(lines.length, 12);
	assert.match(lines[0] ?? "", /13 changed note\(s\)/);
	assert.match(lines.at(-1) ?? "", /and 3 more/);
});

describe("the Stop hook", () => {
	const stop = (session: string) =>
		runScript(STOP, { hook_event_name: "Stop", session_id: session }, {
			CLAUDE_PROJECT_DIR: root,
			TIDY_FIX_MEMORY_DIR: join(tmp, "none"),
			STOP_CHECKLIST_STATE: join(tmp, "state.json"),
			STOP_HANDOFF_DIR: join(tmp, "handoff"),
		});

	test("reports the note once, and again when another one breaks", () => {
		write("brain/New.md", BROKEN);
		assert.match(stop("s").stdout, /1 changed note\(s\) break the note rules/);
		assert.doesNotMatch(stop("s").stdout, /changed note/);
		write("brain/Other.md", BROKEN);
		assert.match(stop("s").stdout, /2 changed note\(s\) break the note rules/);
	});

	test("names the file in the full report", () => {
		write("brain/New.md", BROKEN);
		const r = runScript(STOP, { hook_event_name: "SessionEnd" }, { CLAUDE_PROJECT_DIR: root, TIDY_FIX_MEMORY_DIR: join(tmp, "none") });
		assert.match(r.stdout, /brain\/New\.md/);
	});
});
