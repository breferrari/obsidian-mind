/**
 * The checkout check at session start (#432): off by default, silent without
 * an upstream or against the template's own repository, and only a report.
 */

import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gitIn } from "../lib/git.ts";
import { isTemplateRemote, sshEnv, syncCheckEnabled, vaultSyncNote } from "../lib/vault-sync.ts";
import { hookContext, rmTemp, runScript, testGit } from "./_helpers.ts";

const START = resolve(dirname(fileURLToPath(import.meta.url)), "../session-start.ts");
const TWO_DAYS = 2 * 86_400_000;
let tmp = "";
let other = "";
let here = "";

const git = testGit;
const commit = (cwd: string, file: string, content = "x"): void => {
	writeFileSync(join(cwd, file), content);
	git(cwd, "add", "-A");
	git(cwd, "commit", "-qm", file);
};

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "vault-sync-"));
	git(tmp, "init", "-q", "-b", "main", "other");
	other = join(tmp, "other");
	commit(other, "vault-manifest.json", '{"vault_sync_check": true}');
	git(tmp, "clone", "-q", "other", "here");
	here = join(tmp, "here");
});
afterEach(() => rmTemp(tmp));

test("the switch: only a literal true turns it on", () => {
	assert.equal(syncCheckEnabled('{"vault_sync_check": true}'), true);
	for (const m of [null, "{}", '{"vault_sync_check": "true"}', '{"vault_sync_check": false}', "null", "{"]) assert.equal(syncCheckEnabled(m), false, String(m));
});

test("the template's own repository is recognised in every URL form, and a fork is not", () => {
	for (const url of ["https://github.com/breferrari/obsidian-mind", "https://github.com/breferrari/obsidian-mind.git\n", "git@github.com:breferrari/obsidian-mind.git", "ssh://git@github.com/breferrari/obsidian-mind/"]) assert.equal(isTemplateRemote(url), true, url);
	for (const url of ["https://github.com/someone/obsidian-mind", "git@github.com:breferrari/obsidian-mind-notes.git", other]) assert.equal(isTemplateRemote(url), false, url);
});

describe("vaultSyncNote", () => {
	test("level with the remote: nothing, and today's own work is not a warning", () => {
		assert.equal(vaultSyncNote(here), null);
		commit(here, "Mine.md");
		writeFileSync(join(here, "New.md"), "x");
		assert.equal(vaultSyncNote(here, Date.now() + 3_600_000), null);
	});

	test("behind: says how far, and names the notes as they are spelled", () => {
		commit(other, "Decisão nova.md");
		assert.match((vaultSyncNote(here) ?? "").normalize("NFC"), /1 commit\(s\) behind.*Decisão nova\.md/);
	});

	test("work only on this machine for over a day is named, with no hint to push", () => {
		commit(here, "Mine.md");
		writeFileSync(join(here, "Draft.md"), "x");
		const note = vaultSyncNote(here, Date.now() + TWO_DAYS) ?? "";
		assert.match(note, /1 file\(s\) uncommitted.*Draft\.md.*1 commit\(s\) not on the remote/);
		assert.doesNotMatch(note, /push/i);
	});

	test("a note staged long ago and never committed is only on this machine too", () => {
		writeFileSync(join(here, "Staged.md"), "x");
		git(here, "add", "Staged.md");
		assert.match(vaultSyncNote(here, Date.now() + TWO_DAYS) ?? "", /1 file\(s\) uncommitted.*Staged\.md/);
	});

	test("an unreachable remote is said, since silence would read as up to date", () => {
		rmSync(other, { recursive: true, force: true });
		assert.match(vaultSyncNote(here) ?? "", /could not be reached/);
	});

	test("ssh never asks, and a command the user configured is left alone", () => {
		const saved = { cmd: process.env["GIT_SSH_COMMAND"], ssh: process.env["GIT_SSH"] };
		delete process.env["GIT_SSH_COMMAND"];
		delete process.env["GIT_SSH"];
		try {
			git(here, "config", "core.sshCommand", "");
			assert.match(sshEnv(gitIn(here, 5_000))["GIT_SSH_COMMAND"] ?? "", /BatchMode=yes/);
			git(here, "config", "core.sshCommand", "ssh -i my-key");
			assert.deepEqual(sshEnv(gitIn(here, 5_000)), {});
		} finally {
			if (saved.cmd !== undefined) process.env["GIT_SSH_COMMAND"] = saved.cmd;
			if (saved.ssh !== undefined) process.env["GIT_SSH"] = saved.ssh;
		}
	});

	test("no upstream, a detached HEAD, or no repository: nothing", () => {
		assert.equal(vaultSyncNote(other, Date.now() + TWO_DAYS), null);
		git(here, "checkout", "-q", "--detach");
		assert.equal(vaultSyncNote(here, Date.now() + TWO_DAYS), null);
		assert.equal(vaultSyncNote(tmp), null);
	});

	test("a vault still on the template's repository: nothing, whatever it is missing", () => {
		commit(other, "Release.md");
		git(here, "fetch", "-q");
		git(here, "remote", "set-url", "origin", "https://github.com/breferrari/obsidian-mind.git");
		assert.equal(vaultSyncNote(here, Date.now() + TWO_DAYS), null);
	});
});

describe("the session-start hook", () => {
	const start = (): string => hookContext(runScript(START, { source: "startup" }, { CLAUDE_PROJECT_DIR: here, TIDY_FIX_MEMORY_DIR: join(tmp, "none") }).stdout);

	test("reports when the manifest turned it on, and not when it did not", () => {
		commit(other, "New note.md");
		assert.match(start(), /### Vault Sync\n⚠️ This checkout is 1 commit\(s\) behind/);
		writeFileSync(join(here, "vault-manifest.json"), "{}");
		assert.doesNotMatch(start(), /Vault Sync/);
	});
});
