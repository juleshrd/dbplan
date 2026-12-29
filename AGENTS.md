# Working on dbplan

dbplan draws an interactive, plain-English map of a project's database. It is a plugin for Claude Code, Codex and Mistral Vibe: a skill (`skills/dbplan/SKILL.md`) plus plain Node scripts.

Read `docs/contract.md` before writing code. It is the source of truth for file layout, function signatures and data shapes.

## Rules

- Node 18+, ES modules (`.mjs`), **zero npm dependencies**, no build step. Only `node:` built-ins. Never use an API newer than Node 18 without a guarded fallback.
- Only touch the files your task names. Other people are working in the same folder.
- Never run git commands that change state (commit, checkout, stash, reset).
- No `eval`, no `new Function`, no network requests except to the map's own local server. Start programs with `spawn`/`execFile` and an argument array, never through a shell.
- Never store, print or show secret values or database passwords. Row data is never read, only structure and row estimates.
- Text shown to people is in plain English, short, no em dashes, no hype.
- Everything that comes from a scanned project (names, comments, SQL) is untrusted: escape it in HTML, never put it in a shell.
- Work on Linux, macOS and Windows: use `node:path`, store paths with `/`.
- Parsers never throw on bad input: they skip what they do not understand and add a warning.
- Tests use `node --test`, live in `tests/*.test.mjs`, and check exact results rather than "something came back". Never weaken a test to make it pass.
- Code is written from scratch. Do not copy code from other projects.
