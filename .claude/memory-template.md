# Auto Memory

All project memories live in the vault (git-tracked). Claude Code's `MEMORY.md` is a lightweight index of them.

## Rule: Vault-First Memories

**All new memories for this project MUST be written to vault notes in `brain/`, NOT to files in Claude Code's memory folder.**

- Durable knowledge → `brain/` notes (git-tracked, Obsidian-browsable, linked)
- `MEMORY.md` → index only, pointers to vault locations
- Never create new `.md` files in the `~/.claude/` memory folder — they aren't version-controlled

## Where to Find Things

| Topic | Vault Location |
|-------|---------------|
| Technical gotchas | `brain/Gotchas.md` |
| Patterns and conventions | `brain/Patterns.md` |
| Key decisions | `brain/Key Decisions.md` |
| Goals and focus | `brain/North Star.md` |
| Slash commands and skills | `brain/Skills.md` |
| People and org context | `org/People & Context.md` |
| Active work and projects | `work/Index.md` |
| Performance evidence | `perf/Brag Doc.md` |

## Setup

Nothing to copy. Once Claude Code has a memory folder for this vault (`~/.claude/projects/<encoded-path>/memory/`), the session-start and Stop hooks write `MEMORY.md` there from the notes in `brain/` and keep it current. A `MEMORY.md` you wrote yourself is reported and left alone.

When Claude creates memories, they go to vault notes, not to that folder.
