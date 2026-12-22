# Auto-Memory Index (Claude Code)

Claude-only: Claude Code loads this file beside `AGENTS.md` and the shared files in this folder, which hold every convention the other agents share.

**All project memories live in the vault.** The `~/.claude/` MEMORY.md is an auto-loaded index that points to vault locations. The `~/.claude/` MEMORY.md is the only file that should exist there -- it is an auto-loaded index. Never create additional memory files in that directory.

| System | Location | Purpose |
|--------|----------|---------|
| **MEMORY.md** | `~/.claude/projects/.../memory/MEMORY.md` | Auto-loaded index only. Pointers to vault notes. Generated from `brain/`; never edit it by hand. |

The session-start and Stop hooks regenerate MEMORY.md from the frontmatter of the `brain/` notes. Claude Code loads only its first 200 lines or 25KB, so the index is the top of the `brain/` tree rather than a list of every note:

- **A note's `description` is what a session reads before it decides to open the note.** Write the rule itself, not a topic label.
- **A note named `<Name> - <Topic>` gets no line of its own once it is linked** from the note `<Name>` or from a note tagged `index`. It is named on that note's line, after **Holds:**. Until something links to it, it keeps its own line.
- **`pinned: true`** in a note's frontmatter always gives it its own line. Use it for a rule that has to be seen before anyone opens the note.
- **Too large to load whole**, and the hooks say so and name the largest family. Nothing is shortened. Link that family's notes from its first note, or remove a pin.
- **A MEMORY.md the generator did not write** is reported and left alone. Move what is worth keeping into `brain/`, then replace it: `node --experimental-strip-types .claude/scripts/generate-memory-index.ts > <your ~/.claude/projects/<slug>/memory/MEMORY.md path>`.

When asked to "remember" something (steps 1–3 are in `AGENTS.md` → **Memory System**):

4. Do NOT create additional files in `~/.claude/projects/.../memory/` beyond MEMORY.md -- they are not version-controlled

From `AGENTS.md` → **Rules**: Never create memory files in `~/.claude/` -- they are not git-tracked.
