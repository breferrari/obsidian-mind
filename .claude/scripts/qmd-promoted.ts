#!/usr/bin/env node
/**
 * PostToolUse hook on the qmd query tool: when a result is a raw capture that
 * was promoted, name the note that holds the current text (#429,
 * lib/promoted-results.ts). Silent otherwise, and on malformed input.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseMemoryRoot } from "./lib/active-hygiene.ts";
import { debug, readStdinJson, writeHookOutput } from "./lib/hook-io.ts";
import { resolveProjectDir } from "./lib/project-dir.ts";
import { formatPromotedResults, promotedResults } from "./lib/promoted-results.ts";

const input = await readStdinJson<{ readonly hook_event_name?: unknown; readonly tool_response?: unknown }>();
const response = input?.tool_response;
if (response !== undefined && response !== null) {
	const root = resolveProjectDir(process.cwd());
	let manifestJson: string | null = null;
	try {
		manifestJson = readFileSync(join(root, "vault-manifest.json"), "utf-8");
	} catch {
		/* no manifest → the default memory root */
	}
	const text = typeof response === "string" ? response : JSON.stringify(response);
	const found = promotedResults(root, parseMemoryRoot(manifestJson), text);
	debug(`qmd-promoted: ${found.length} promoted capture(s)`);
	const message = formatPromotedResults(found);
	if (message !== null) {
		writeHookOutput(typeof input?.hook_event_name === "string" ? input.hook_event_name : "PostToolUse", message);
	}
}
