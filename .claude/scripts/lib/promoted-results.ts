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
import { formatPromotedRef, parsePromotedMarker } from "./memory-promoted.ts";
import { escapeRegex } from "./regex.ts";
import { extractFrontmatterField } from "./session-start.ts";

export type PromotedResult = { readonly capture: string; readonly target: string };

/**
 * A file name as qmd prints it: symbols and emoji as their hex code points,
 * then every run of anything but letters and digits as one hyphen (`handelize`
 * in qmd's store, read at 2.5.3). Compared in lower case, since versions
 * differ on case.
 */
const slug = (file: string): string =>
	file
		.replace(/\.md$/i, "")
		.replace(/(?:\p{So}\p{Mn}?|\p{Sk})+/gu, (run) => (run.match(/\p{So}|\p{Sk}/gu) ?? []).map((c) => c.codePointAt(0)?.toString(16)).join("-"))
		.replace(/[^\p{L}\p{N}]+/gu, "-")
		.replace(/^-+|-+$/g, "")
		.toLowerCase();

/**
 * Whether `file` is the one qmd printed as `wanted`. qmd slugs the name as it
 * is on disk, where a mark may stand apart from its letter and become a
 * hyphen, so that spelling is tried as well as the composed one.
 */
const isNamed = (file: string, wanted: string): boolean => slug(file) === wanted || slug(file.normalize("NFC")) === wanted;

/** Each promoted capture named in `resultText`, once, in the order the result names it. */
export function promotedResults(vaultRoot: string, memoryRoot: string, resultText: string): PromotedResult[] {
	const out = new Map<string, string>();
	const path = new RegExp(`(?<![\\p{L}\\p{N}_-])${escapeRegex(memoryRoot)}/(\\d{4})/(\\d{2})/([^"\\\\/?\\n:]+?)\\.md`, "giu");
	const named = new Set([...resultText.matchAll(path)].map((m) => `${m[1]}/${m[2]}/${slug(m[3] ?? "")}`));
	for (const entry of named) {
		const dir = `${memoryRoot}/${entry.slice(0, 7)}`;
		try {
			const files = readdirSync(join(vaultRoot, dir)).filter((f) => /\.md$/i.test(f) && isNamed(f, entry.slice(8)));
			// Two names with one slug: the result cannot say which it meant.
			if (files.length !== 1) continue;
			const file = `${dir}/${files[0]}`;
			const ref = parsePromotedMarker(extractFrontmatterField(readFileSync(join(vaultRoot, file), "utf-8"), "promoted"));
			if (ref !== null) out.set(file, formatPromotedRef(ref));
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
