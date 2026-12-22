#!/usr/bin/env node
/**
 * UserPromptSubmit hook — classify user messages and inject routing hints.
 *
 * Reads the hook JSON payload from stdin, inspects the `prompt` field for
 * signal patterns (see lib/signals.ts), and emits a hookSpecificOutput
 * envelope on stdout with one hint per matched signal. Names the notes the
 * vault has on each person, team or active project the prompt mentions
 * (lib/subjects.ts, #430). Also hands the agent the previous turn's Stop
 * report when one is waiting (lib/stop-handoff.ts).
 * Exits 0 silently on malformed input, or when there is nothing to say.
 */

import { debug, readStdinJson, writeHookOutput } from "./lib/hook-io.ts";
import { classify } from "./lib/matcher.ts";
import { claimUnseen, forget, HINT_STATE_PATH, peekUnseen, SUBJECT_KEY } from "./lib/hint-state.ts";
import { resolveProjectDir } from "./lib/project-dir.ts";
import { collectSubjects, formatSubjects, loadNotes, matchSubjects, MAX_SUBJECTS, userText } from "./lib/subjects.ts";
import { HANDOFF_DIR, takeHandoff } from "./lib/stop-handoff.ts";
import { takeReinject } from "./lib/reinject.ts";

type HookInput = {
	readonly prompt?: unknown;
	readonly hook_event_name?: unknown;
	readonly session_id?: unknown;
};

const input = await readStdinJson<HookInput>();
if (!input) {
	debug("classify: null input (bad/empty stdin)");
	process.exit(0);
}

// The previous turn's Stop report, if one is waiting (lib/stop-handoff.ts).
// Taken before anything about the prompt is checked: it rides with this
// prompt whatever the prompt holds.
const sessionId = typeof input.session_id === "string" && input.session_id ? input.session_id : null;
const stopReport = sessionId !== null ? takeHandoff(HANDOFF_DIR, sessionId) : null;

const prompt = input.prompt;
const usable = typeof prompt === "string" && prompt !== "";
if (!usable) debug(`classify: no usable prompt (type=${typeof prompt})`);
const signals = usable ? classify(prompt) : [];
debug(`classify: matched ${signals.length} signal(s)`);

// Once-per-session dedupe (#107): each hint fires once per session_id via
// a self-pruning state file (7-day age + 200-session cap). Missing/invalid
// session_id fails OPEN — every hint emits, matching today's behavior.
let toEmit = signals;
if (sessionId !== null && signals.length > 0) {
	toEmit = claimUnseen(HINT_STATE_PATH, sessionId, signals);
	debug(
		`classify: ${signals.length - toEmit.length} signal(s) already fired this session`,
	);
}

// After a Gemini compression, the session context once (#357).
const reinjected = sessionId !== null ? takeReinject(HANDOFF_DIR, sessionId) : null;
// Gemini fires no SessionStart after compressing, so what it read about a
// subject is forgotten here; session-start.ts does it for the others.
if (sessionId !== null && reinjected !== null) forget(HINT_STATE_PATH, sessionId, SUBJECT_KEY);

/**
 * The notes to read on what the prompt names, each subject once per session.
 * One past MAX_SUBJECTS is listed without its notes, so it is not claimed: the
 * next message that names it gets them.
 */
function subjectLookup(text: string): string | null {
	if (text === "") return null;
	const root = resolveProjectDir(process.cwd());
	const named = matchSubjects(text, collectSubjects(root));
	if (named.length === 0) return null;
	const keyOf = (s: (typeof named)[number]): string => `${SUBJECT_KEY}${s.path ?? s.folder}`;
	const keys = named.map(keyOf);
	const fresh = sessionId === null ? keys : peekUnseen(HINT_STATE_PATH, sessionId, keys);
	const shown = named.filter((s) => fresh.includes(keyOf(s)));
	if (shown.length === 0) return null;
	if (sessionId !== null) claimUnseen(HINT_STATE_PATH, sessionId, shown.slice(0, MAX_SUBJECTS).map(keyOf));
	return formatSubjects(shown, loadNotes(root));
}

const parts: string[] = [];
if (toEmit.length > 0) {
	const hints = toEmit.map((s) => `- ${s}`).join("\n");
	parts.push(
		"Content classification hints (act on these if the user's message contains relevant info):\n" +
			hints +
			"\n\nRemember: use proper templates, add [[wikilinks]], follow AGENTS.md conventions.",
	);
}
try {
	const lookup = usable ? subjectLookup(userText(prompt)) : null;
	if (lookup !== null) parts.push(lookup);
} catch (err) {
	debug(`classify: subject lookup failed (${(err as Error).message})`);
}
if (stopReport !== null) parts.push(stopReport);
// The re-injected context goes last: if the output cap cuts anything, it cuts
// the end of the context, not the hints claimUnseen has already marked as fired.
if (reinjected !== null) parts.push(reinjected);

if (parts.length > 0) {
	const eventName =
		typeof input.hook_event_name === "string"
			? input.hook_event_name
			: "UserPromptSubmit";

	writeHookOutput(eventName, parts.join("\n\n"));
}

process.exit(0);
