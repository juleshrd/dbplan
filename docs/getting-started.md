# Getting started

dbplan runs in **Claude Code**, **Codex** and **Mistral Vibe**. The map itself is identical in all three; only installation differs. The steps below use Claude Code; [dbplan in Codex](codex.md) and [dbplan in Mistral Vibe](vibe.md) cover the other two.

## What you need

- Claude Code (desktop app Code tab or CLI), Codex (app or CLI, ChatGPT sign-in), or Mistral Vibe.
- Node.js 18 or newer ([nodejs.org](https://nodejs.org)) to run the scripts. `node --version` shows yours.

## Install

**Claude Code**, once, in any terminal:

```bash
claude plugin marketplace add juleshrd/dbplan
claude plugin install dbplan@dbplan
```

Command one registers this repo as a plugin source; command two installs dbplan everywhere. Desktop app and CLI share settings, so both get it. From inside Claude Code, one step also works: `/plugin install dbplan --marketplace juleshrd/dbplan`.

**Codex**: see [its page](codex.md#install). **Mistral Vibe**: see [its page](vibe.md#install).

After installing, open a new session: plugins and skills load at session start.

## Make your first map

1. **Open the project.** Desktop app: pick the folder in the Code tab. Terminal: run `claude`, `codex` or `vibe` inside the folder.

2. **Ask:**

   > Make me a map of my database.

   Mistral Vibe also takes `/dbplan`.

   First time only, Claude Code asks permission to use the skill: say yes, or pick the always-allow option. With `claude -p` nobody can answer the prompt, so pass `--allowedTools "Skill(dbplan:dbplan)"` on the command line.

3. **Wait for it.** What happens:
   - The scan reads schema files (SQL migrations, Prisma, Drizzle) plus the code that uses the tables. Seconds, no tokens.
   - Your AI reads the scan summary and decides the areas and each table's purpose.
   - It writes a plain name and one-line summary per table, and a description per column.
   - The build runs the checks: health findings, recent work, coverage.

   Small databases take minutes; large ones longer. Allow the `node …` script runs when asked.

4. **Explore.** The map opens in your browser; a short **Start here** tour runs on first open. The chat reply summarizes the data and calls out the serious findings.

The [map guide](using-the-map.md) covers everything the page can do.

## Keep it current

After schema work (yours or your AI's):

> Update the dbplan.

The scan runs again and is diffed against the last map: new tables get described, deleted ones vanish, and only new or changed text is rewritten. An open map reloads itself, and freshly changed tables are marked under **Recent work**.

## Open the map yourself

The map lives in your project as a folder. Two ways in:

```bash
node dbplan/serve.mjs
```

serves it on http://127.0.0.1:4388, Ask bar included. Or open `dbplan/index.html` directly; all features work there except asking questions.

Stop the server with:

```bash
node dbplan/serve.mjs --stop
```

Left alone, it exits once two hours have passed since the last tab closed.

## Update the plugin

Claude Code does not auto-update plugins from GitHub unless you enable it:

```bash
claude plugin update dbplan@dbplan
```

For Codex see [its page](codex.md); for Mistral Vibe, replace `~/.vibe/skills/dbplan` with a fresh copy. The [changelog](../CHANGELOG.md) lists what changed.

## Remove it

```bash
claude plugin uninstall dbplan@dbplan
```

Codex: [its page](codex.md). Mistral Vibe: delete `~/.vibe/skills/dbplan`. Then delete the `dbplan/` folder in each project where you used it.
