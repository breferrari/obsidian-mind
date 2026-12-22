/**
 * The lookup by name (#430): which people, teams and projects a message
 * names, and that the hook points at their notes once per session.
 */

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseHookContext } from "../lib/hook-io.ts";
import { storeReinject } from "../lib/reinject.ts";
import { collectSubjects, formatSubjects, loadNotes, matchSubjects, relatedNotes, userText, type Subject } from "../lib/subjects.ts";
import { rmTemp, runScript } from "./_helpers.ts";

const SCRIPTS = resolve(dirname(fileURLToPath(import.meta.url)), "..");
let tmp = "";
let root = "";
let subjects: Subject[] = [];

const put = (rel: string, content = ""): void => {
	mkdirSync(dirname(join(root, rel)), { recursive: true });
	writeFileSync(join(root, rel), content);
};
const named = (text: string): string[] => matchSubjects(text, subjects).map((s) => s.name);
const by = (name: string): Subject => subjects.find((s) => s.name === name) ?? assert.fail(`no subject ${name}`);

before(() => {
	tmp = mkdtempSync(join(tmpdir(), "subjects-"));
	root = join(tmp, "vault");
	put("vault-manifest.json", "{}");
	put("org/people/Index.md");
	put("org/people/Sarah Chen.md", '---\naliases:\n  - "SC-lead"\n---\n');
	put("org/people/Sarah Okoye.md");
	put("org/people/Will Turner.md");
	put("org/people/Jo Park.md");
	put("org/people/platform/Dana Ruiz.md");
	put("org/people/田中太郎.md");
	put("org/people/김 민수.md");
	put("org/teams/Payments.md", "---\naliases: [money-movers]\n---\n");
	put("work/active/Search.md", "---\ndate: 2026-03-03\n---\nWith [[Dana Ruiz]].\n");
	put("work/active/Auth Refactor.md");
	put("work/active/PayHub.md");
	put("work/active/Ledger Move/Ledger Move.md");
	put("work/active/Ledger Move/Plan.md", "---\ndate: 2026-02-01\n---\n");
	put("work/active/Ledger Move/Rollout.md", "---\ndate: 2026-02-09\n---\n");
	put("work/1-1/Dana Ruiz 2026-01-05.md");
	put("work/1-1/Dana Ruiz 2026-01-12.md");
	subjects = collectSubjects(root);
});
after(() => rmTemp(tmp));

describe("matchSubjects", () => {
	test("a full name, a first name, an alias and a possessive, in any case", () => {
		for (const t of ["Dana Ruiz wrote", "did dana reply?", "Dana's review"]) assert.deepEqual(named(t), ["Dana Ruiz"], t);
		assert.deepEqual(named("ask SC-lead"), ["Sarah Chen"]);
		assert.deepEqual(named("the money-movers standup"), ["Payments"]);
	});

	test("a shared first name offers everyone; the full name settles it", () => {
		assert.deepEqual(named("Sarah called").sort(), ["Sarah Chen", "Sarah Okoye"]);
		assert.deepEqual(named("Sarah Okoye called"), ["Sarah Okoye"]);
	});

	test("whole words only, and names of three letters or fewer match their case", () => {
		assert.deepEqual(named("danali, predana, dana-lib, jo"), []);
		assert.deepEqual(named("back with Jo"), ["Jo Park"]);
	});

	test("a first name that is also a word needs its case, and not a sentence's first word", () => {
		assert.deepEqual(named("Will you check it? this will do.\n- Will it?"), []);
		assert.deepEqual(named("I asked Will about it"), ["Will Turner"]);
		assert.deepEqual(named("Will Turner said no"), ["Will Turner"]);
	});

	test("a first name that is also a word is found past a sentence that opens with the word", () => {
		assert.deepEqual(named("Will it ship? I asked Will about it"), ["Will Turner"]);
	});

	test("other spaced scripts keep their word boundary, and Thai needs none", () => {
		const person = (name: string): Subject => ({ kind: "person", name, path: `${name}.md`, folder: null, otherNames: [] });
		const people = ["علي", "राम", "דן", "สมชาย"].map(person);
		const hits = (text: string): string[] => matchSubjects(text, people).map((s) => s.name);
		assert.deepEqual(["سلام عليهم", "रामायण पढ़ी", "דניאל כתב"].flatMap(hits), []);
		assert.deepEqual(["قال علي نعم", "राम ने कहा", "דן כתב", "คุยกับสมชายแล้ว"].flatMap(hits), ["علي", "राम", "דן", "สมชาย"]);
	});

	test("a one-word project or team name needs its case; a distinctive one does not", () => {
		assert.deepEqual(named("search the payments folder"), []);
		assert.deepEqual(named("is Search done? ask Payments"), ["Search", "Payments"]);
		assert.deepEqual(named("the auth refactor and payhub"), ["Auth Refactor", "PayHub"]);
	});

	test("scripts without spaces: a particle after the name, and Korean with or without the space", () => {
		assert.deepEqual(named("昨日田中太郎さんと話した"), ["田中太郎"]);
		assert.deepEqual(named("김민수가 말했다"), ["김 민수"]);
		assert.deepEqual(named("김 민수는"), ["김 민수"]);
		assert.deepEqual(named("김치 먹자"), [], "a one-syllable surname alone names nobody");
		assert.deepEqual(named("Danaさんに聞いた"), ["Dana Ruiz"]);
	});

	test("a decomposed spelling matches a composed one", () => {
		const jose: Subject = { kind: "person", name: "José Lima", path: "x.md", folder: null, otherNames: ["José"] };
		assert.equal(matchSubjects("José said".normalize("NFD"), [jose]).length, 1);
	});

	test("index notes and ordinary talk name nothing", () => {
		for (const t of ["update the index", "Index it", "ok, that'd be better.", ""]) assert.deepEqual(named(t), [], t);
	});
});

describe("relatedNotes", () => {
	test("a link counts in every form Obsidian resolves, and not inside code", () => {
		const note = (content: string) => ({ path: "work/x.md", name: "x", content, date: "2026-01-01" });
		for (const link of ["[[Sarah Chen#Notes]]", "[[org/people/Sarah Chen]]", "| [[Sarah Chen\\|her]] |", "[[sarah chen]]"]) {
			assert.equal(relatedNotes(by("Sarah Chen"), [note(link)]).length, 1, link);
		}
		for (const text of ["Sarah Chen", "`[[Sarah Chen]]`", "[[Sarah Chen Notes]]"]) assert.equal(relatedNotes(by("Sarah Chen"), [note(text)]).length, 0, text);
	});

	test("a person's newest 1:1s first, then notes that link to them", () => {
		assert.deepEqual(relatedNotes(by("Dana Ruiz"), loadNotes(root)).map((n) => n.path), [
			"work/1-1/Dana Ruiz 2026-01-12.md",
			"work/1-1/Dana Ruiz 2026-01-05.md",
			"work/active/Search.md",
		]);
	});

	test("a project folder's newest notes, without its own", () => {
		assert.equal(by("Ledger Move").path, "work/active/Ledger Move/Ledger Move.md");
		assert.deepEqual(relatedNotes(by("Ledger Move"), loadNotes(root)).map((n) => n.name), ["Rollout", "Plan"]);
	});
});

test("formatSubjects describes the first few and lists the rest; nothing named is null", () => {
	assert.equal(formatSubjects([], []), null);
	const out = formatSubjects(subjects, []) ?? "";
	assert.equal(out.split("\n").filter((l) => /^- .+ \((?:person|team|project)\): `/.test(l)).length, 4);
	assert.match(out, /also named: /);
});

test("userText drops reminders and messages the user did not write", () => {
	assert.equal(userText("<system-reminder>Dana</system-reminder> hi"), "hi");
	for (const t of ["<bash-stdout>Dana</bash-stdout>", "<task-notification>Dana", "[SYSTEM NOTIFICATION - NOT USER INPUT]\nDana", "This session is being continued from a previous conversation. Dana"]) {
		assert.equal(userText(t), "", t);
	}
});

describe("the hooks", () => {
	let n = 0;
	const session = () => {
		const env = {
			CLAUDE_PROJECT_DIR: root,
			CLASSIFY_HINT_STATE: join(tmp, `hints-${++n}.json`),
			STOP_HANDOFF_DIR: join(tmp, `handoff-${n}`),
			TIDY_FIX_MEMORY_DIR: join(tmp, "none"),
		};
		return {
			say: (prompt: string): string => {
				const { stdout, code } = runScript(join(SCRIPTS, "classify-message.ts"), { hook_event_name: "UserPromptSubmit", session_id: "s", prompt }, env);
				assert.equal(code, 0);
				return stdout === "" ? "" : parseHookContext(stdout, "UserPromptSubmit");
			},
			compress: (): void => storeReinject(env.STOP_HANDOFF_DIR, "s", "context"),
			start: (extra: object): void => {
				assert.equal(runScript(join(SCRIPTS, "session-start.ts"), { session_id: "s", ...extra }, env).code, 0);
			},
		};
	};

	test("a named subject's notes are given once per session, and a new one still is", () => {
		const s = session();
		assert.match(s.say("how is Dana?"), /`org\/people\/platform\/Dana Ruiz\.md`; newest: `work\/1-1\/Dana Ruiz 2026-01-12\.md`/);
		assert.equal(s.say("and Dana again"), "");
		const next = s.say("Dana and the auth refactor");
		assert.match(next, /Auth Refactor/);
		assert.doesNotMatch(next, /Dana/);
	});

	test("a subject past the first few is only listed, and gets its notes the next time it is named", () => {
		const s = session();
		assert.match(s.say("Dana, Will Turner, Jo Park, 田中太郎 and the auth refactor"), /also named: Auth Refactor/);
		assert.match(s.say("so, the auth refactor"), /`work\/active\/Auth Refactor\.md`/);
		assert.equal(s.say("the auth refactor with Dana"), "");
	});

	test("the routing hints still come, beside the notes", () => {
		const out = session().say("we decided with Dana to use Redis");
		assert.match(out, /DECISION/);
		assert.match(out, /Dana Ruiz/);
	});

	test("after a compaction the notes are named again, with or without the mod; a resume changes nothing", () => {
		for (const extra of [{}, { om_mod: "standdown" }]) {
			const s = session();
			s.say("how is Dana?");
			s.start({ source: "resume", ...extra });
			assert.equal(s.say("how is Dana?"), "");
			s.start({ source: "compact", ...extra });
			assert.match(s.say("how is Dana?"), /Dana Ruiz/);
		}
	});

	test("a compression with no compact event forgets too, whichever hook takes the context first", () => {
		for (const resumed of [true, false]) {
			const s = session();
			s.say("how is Dana?");
			s.compress();
			if (resumed) s.start({ source: "resume" });
			assert.match(s.say("how is Dana?"), /Dana Ruiz\.md/, String(resumed));
		}
	});
});
