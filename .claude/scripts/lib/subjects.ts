/**
 * Which people, teams and active projects a message names, and which notes
 * hold them (#430).
 *
 * The routing hints (lib/signals.ts) say where what a message tells belongs.
 * This says what to read before answering it. A name is the one signal precise
 * enough for that without a model, and the vault already lists its names: they
 * are its file names. A topic raised without a name is the agent's to query.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { escapeRegex } from "./regex.ts";
import { extractFrontmatterField } from "./session-start.ts";
import { extractAliases, extractWikilinkTargets } from "./wikilinks.ts";

type SubjectKind = "person" | "team" | "project";

export type Subject = {
	readonly kind: SubjectKind;
	readonly name: string;
	/** Its own note, vault-relative with forward slashes, or null for a project folder without one. */
	readonly path: string | null;
	/** The project's folder, with a trailing slash, or null. */
	readonly folder: string | null;
	/** Other spellings that name it: aliases, and a person's first name. */
	readonly otherNames: readonly string[];
};

export type Note = { readonly path: string; readonly name: string; readonly content: string; readonly date: string };

/** At most this many subjects are described for one message; the rest are only listed. */
export const MAX_SUBJECTS = 4;

/** How many of its newest notes each one gets. */
const MAX_RELATED = 3;

/** Where a subject's dated notes live. */
const NOTE_ROOTS = ["work", "org", "perf"] as const;
const INDEX_NAMES = new Set(["index", "readme"]);

/** First names that are everyday English words: matched in their own case, and not where a sentence starts. */
const WORD_NAMES = new Set(
	"art bill chance chase christian dawn drew earnest faith frank grace grant guy hope hunter joy june april may august mark max miles nick pat pierce ray rich rob rose sky sue summer victor will".split(" "),
);

/** Scripts written without spaces between words, or (Korean) with particles attached to them. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

const markdownIn = (root: string, dir: string): { readonly files: string[]; readonly dirs: string[] } => {
	try {
		const entries = readdirSync(join(root, dir), { withFileTypes: true });
		return {
			files: entries.filter((e) => e.isFile() && /\.md$/i.test(e.name)).map((e) => `${dir}/${e.name}`),
			dirs: entries.filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => `${dir}/${e.name}`),
		};
	} catch {
		return { files: [], dirs: [] };
	}
};
const walk = (root: string, dir: string): string[] => {
	const { files, dirs } = markdownIn(root, dir);
	return [...files, ...dirs.flatMap((d) => walk(root, d))];
};
const read = (root: string, path: string): string => {
	try {
		return readFileSync(join(root, path), "utf-8");
	} catch {
		return "";
	}
};
const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "").normalize("NFC");

/** Every name the vault gives a person, a team or an active project. */
export function collectSubjects(root: string): Subject[] {
	const subject = (kind: SubjectKind, path: string, extra: readonly string[] = []): Subject => ({
		kind,
		name: nameOf(path),
		path,
		folder: null,
		otherNames: [...new Set([...extra, ...extractAliases(read(root, path)).map((a) => a.normalize("NFC"))])],
	});
	const isSubject = (path: string): boolean => !INDEX_NAMES.has(nameOf(path).toLowerCase());
	const active = markdownIn(root, "work/active");
	return [
		...walk(root, "org/people").filter(isSubject).map((p) => subject("person", p, shortNames(nameOf(p)))),
		...walk(root, "org/teams").filter(isSubject).map((p) => subject("team", p)),
		...active.files.filter(isSubject).map((p) => subject("project", p)),
		...active.dirs.map((dir): Subject => {
			const name = nameOf(dir);
			const own = markdownIn(root, dir).files.find((p) => nameOf(p) === name || nameOf(p).toLowerCase() === "readme") ?? null;
			return { ...(own === null ? { kind: "project", path: null, otherNames: [] } : subject("project", own)), name, folder: `${dir}/` };
		}),
	];
}

/** The shorter ways to write a person's name: its first word, and an unspaced script's name without the space. */
function shortNames(name: string): string[] {
	const [first, ...rest] = name.split(/\s+/);
	if (first === undefined || rest.length === 0) return [];
	const short = UNSPACED.test(name) ? [name.replace(/\s+/g, ""), first] : [first];
	return short.filter((s) => s.length >= 2);
}

/** A character that continues a word. Not the unspaced scripts: a Latin name beside one still ends there ("Sarahさん"). */
const WORD_CHAR = `(?!${UNSPACED.source})[\\p{L}\\p{M}\\p{N}_-]`;

/**
 * Where `name` stands as a word of its own in `text`, every time. A side that
 * ends in an unspaced script needs no boundary there.
 */
function positionsOf(text: string, name: string, matchCase: boolean): number[] {
	// Building the pattern is the slow part, and most names are not in the text at all.
	if (!text.toLowerCase().includes(name.toLowerCase())) return [];
	const chars = [...name];
	const before = UNSPACED.test(chars[0] ?? "") ? "" : `(?<!${WORD_CHAR})`;
	const after = UNSPACED.test(chars.at(-1) ?? "") ? "" : `(?!${WORD_CHAR})`;
	return [...text.matchAll(new RegExp(`${before}${escapeRegex(name)}${after}`, matchCase ? "gu" : "giu"))].map((m) => m.index);
}

/** Whether `at` opens a sentence or a line, where an ordinary word is capitalised too. */
const opensSentence = (text: string, at: number): boolean => /(?:^|[.!?:\n])[\s"'(*-]*$/.test(text.slice(0, at));

/** Where `text` names `subject` by this spelling, or -1. */
function find(text: string, kind: SubjectKind, name: string): number {
	// One word could be an ordinary one, so it has to match its case: always for
	// a project or team ("Search"), and for a person only when it is a word.
	const oneWord = !/[\s\p{N}_-]|\p{Ll}\p{Lu}/u.test(name);
	const isWord = kind === "person" && WORD_NAMES.has(name.toLowerCase());
	const at = positionsOf(text, name, name.length <= 3 || isWord || (oneWord && kind !== "person"));
	return at.find((i) => !isWord || !opensSentence(text, i)) ?? -1;
}

/**
 * The subjects `text` names, in the order it names them. A full name settles
 * who is meant: "Sarah Chen" names one person, "Sarah" everyone called that.
 */
export function matchSubjects(text: string, subjects: readonly Subject[]): Subject[] {
	const clean = text.normalize("NFC");
	const hits = subjects.flatMap((s) => {
		const full = find(clean, s.kind, s.name);
		const found = [full, ...s.otherNames.map((n) => find(clean, s.kind, n))].filter((at) => at >= 0);
		return found.length === 0 ? [] : [{ s, at: Math.min(...found), full: full >= 0 }];
	});
	return hits
		.filter((h) => h.full || !hits.some((o) => o.full && o.s.kind === h.s.kind && o.at === h.at))
		.sort((a, b) => a.at - b.at)
		.map((h) => h.s);
}

/** The notes a subject's newest ones are picked from. Read only once something is named. */
export function loadNotes(root: string): Note[] {
	return NOTE_ROOTS.flatMap((dir) => walk(root, dir)).map((path) => {
		const content = read(root, path).normalize("NFC");
		const name = nameOf(path);
		const day = /\d{4}-\d{2}-\d{2}/;
		return { path, name, content, date: day.exec(name)?.[0] ?? day.exec(extractFrontmatterField(content, "date") ?? "")?.[0] ?? "" };
	});
}

/**
 * The newest dated notes about a subject, its own left out: first those in its
 * folder or with its full name in the title (a 1:1), then those that link to it.
 */
export function relatedNotes(s: Subject, notes: readonly Note[]): Note[] {
	const about = (n: Note): boolean => (s.folder !== null && n.path.startsWith(s.folder)) || positionsOf(n.name, s.name, false).length > 0;
	const key = s.name.toLowerCase();
	// The plain search first: it is cheap, and most notes do not hold the name.
	const links = (n: Note): boolean => n.content.toLowerCase().includes(key) && extractWikilinkTargets(n.content).some((t) => nameOf(t).toLowerCase() === key);
	const newest = (list: readonly Note[]): Note[] =>
		[...list].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.path < b.path ? -1 : 1));
	const dated = notes.filter((n) => n.date !== "" && n.path !== s.path);
	return [...newest(dated.filter(about)), ...newest(dated.filter((n) => !about(n) && links(n)))].slice(0, MAX_RELATED);
}

/** What the agent is told, or null when nothing is named. */
export function formatSubjects(found: readonly Subject[], notes: readonly Note[]): string | null {
	if (found.length === 0) return null;
	const rows = found.slice(0, MAX_SUBJECTS).map((s) => {
		const own = s.path !== null ? `\`${s.path}\`` : `\`${s.folder}\``;
		const latest = relatedNotes(s, notes).map((n) => `\`${n.path}\``);
		return `- ${s.name} (${s.kind}): ${own}${latest.length > 0 ? `; newest: ${latest.join(", ")}` : ""}`;
	});
	if (found.length > MAX_SUBJECTS) rows.push(`- also named: ${found.slice(MAX_SUBJECTS).map((s) => s.name).join(", ")}`);
	return (
		"The vault has notes on what this message names. Unless you already read them in this conversation, read what bears on the message before you reply, and search the vault with the actual question. A first name is only a guess at who is meant: if two people fit, or none here does, say so.\n" +
		rows.join("\n")
	);
}

/** What the user wrote: empty for a notification, a peer's message, command output or a compaction summary, and without injected reminders. */
export function userText(prompt: string): string {
	const text = prompt.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
	return /^(?:\[SYSTEM NOTIFICATION|<(?:task-notification|agent-message|cross-session|teammate|local-command|command-name|command-message|bash-input|bash-stdout|bash-stderr)|This session is being continued from a previous conversation)/.test(text)
		? ""
		: text;
}
