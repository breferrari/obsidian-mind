/**
 * The promoted captures in a qmd result, and the note each now lives in (#429).
 *
 * A raw capture under the memory root can outrank the `brain/` note it was
 * promoted to, and only that note gets corrected. `recall` follows the marker
 * itself (lib/memory-promoted.ts); a session searching with qmd sees only the
 * capture. The marker is read with the same parser, so its format has one
 * definition.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parsePromotedMarker } from "./memory-promoted.ts";
import { extractFrontmatterField } from "./session-start.ts";

export type PromotedResult = { readonly capture: string; readonly target: string };

/** A file name as qmd prints it: every run of other characters is one hyphen. Compared in lower case, since versions differ on it. */
const slug = (file: string): string =>
	file
		.normalize("NFC")
		.replace(/\.md$/i, "")
		.replace(/[^\p{L}\p{N}.]+/gu, "-")
		.replace(/^-+|-+$/g, "")
		.toLowerCase();

const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Each promoted capture named in `resultText`, once, in the order the result names it. */
export function promotedResults(vaultRoot: string, memoryRoot: string, resultText: string): PromotedResult[] {
	const out = new Map<string, string>();
	const path = new RegExp(`(?<![\\p{L}\\p{N}_-])${escapeRegex(memoryRoot)}/(\\d{4})/(\\d{2})/([^"\\\\/?\\n:]+?)\\.md`, "giu");
	for (const m of resultText.matchAll(path)) {
		const dir = `${memoryRoot}/${m[1]}/${m[2]}`;
		const wanted = slug(m[3] ?? "");
		try {
			const files = readdirSync(join(vaultRoot, dir)).filter((f) => /\.md$/i.test(f) && slug(f) === wanted);
			// Two names with one slug: the result cannot say which it meant.
			if (files.length !== 1) continue;
			const file = `${dir}/${files[0]}`;
			const ref = parsePromotedMarker(extractFrontmatterField(readFileSync(join(vaultRoot, file), "utf-8"), "promoted"));
			if (ref === null) continue;
			out.set(file, ref.anchor === null ? ref.note : `${ref.note}#${ref.kind === "block" ? "^" : ""}${ref.anchor}`);
		} catch {
			/* no such folder, or unreadable: nothing to say about it */
		}
	}
	return [...out].map(([capture, target]) => ({ capture, target }));
}

/** What the agent is told, or null when no result is a promoted capture. */
export function formatPromotedResults(found: readonly PromotedResult[]): string | null {
	if (found.length === 0) return null;
	return (
		"These results are raw captures that were promoted. The note each was promoted to is the one that gets corrected, so read it before you rely on them:\n" +
		found.map((f) => `- \`${f.capture}\` → \`${f.target}\``).join("\n")
	);
}
