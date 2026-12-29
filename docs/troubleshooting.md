# Troubleshooting

### The Ask bar finds no AI helper
The map is open but has nobody to ask. Install [Claude Code](https://code.claude.com/docs/en/overview) or one of the other supported tools (Codex, Mistral Vibe), sign in, and restart the map's server (`node dbplan/serve.mjs`). Or name the helper explicitly: `--engine claude`, `--engine codex` or `--engine vibe`.

### The helper is installed but not found
`serve.mjs` searches your `PATH` and `~/.local/bin`. On Windows it also tries the `PATHEXT` extensions (a real `.exe` wins over a `.cmd` shim), and an npm-installed helper works: its `.cmd` shim is read and the script it starts is run directly. Elsewhere? Add its folder to the server process's `PATH`, or launch the server from a terminal that has it.

### A question fails with "You are not signed in"
The helper reports you are signed out. Open the tool (or run its login command), sign in, and ask again.

### `node` isn't recognized
Install Node.js 18 or newer ([nodejs.org](https://nodejs.org)), then open a new session so your AI tool picks it up.

### Repeated prompts to run `node` scripts
Claude Code pre-approves dbplan's scripts while the skill runs, but some setups still prompt. Choose the always-allow option for this project. Codex and Mistral Vibe use their own approval settings; permit dbplan's `node` scripts for the project and the prompts stop.

### The first run asks about the skill, or `claude -p` stops at the prompt
The first time the skill runs, Claude Code asks whether it may use it. Say yes, or choose the always-allow option. With `claude -p` nobody can answer, so the run stops there: pass `--allowedTools "Skill(dbplan:dbplan)"` on the command line.

### The skill doesn't show up
Sessions load plugins and skills at start, so open a new one after installing. Claude Code: `claude plugin list` shows what is installed and enabled. Codex: **Plugins** in the app, or `codex plugin list`. Mistral Vibe: check that `~/.vibe/skills/dbplan/SKILL.md` exists.

### The map looks out of date
Say "update the dbplan" to your AI. A tab that was already open reloads when the update finishes.

### No database schema found
The scan checked the usual places (`supabase/migrations/`, `prisma/`, `drizzle/`, `migrations/`, `db/migrate/`, `*.up.sql`, Flyway files, full dumps) and found nothing. Add a migration or schema file, or point the scan at one with `--source <path>`.

### The map stays blank, or hangs on "Laying out"
Layout happens in your browser with the bundled engine. If the map stays blank, check the browser console for an error and [open an issue](https://github.com/juleshrd/dbplan/issues/new/choose) describing what you saw. Maps work offline; nothing loads from the internet.

### A table is missing from the map
The parser skips what it does not understand and records a warning. Check the scan output and `dbplan/.cache/schema.json` for what was read. If a common DDL shape is missed, [open an issue](https://github.com/juleshrd/dbplan/issues/new/choose) with a small sample.

### A table is in the wrong area, or under "Everything else"
Ask your AI to move it, or edit `areas` in `dbplan/notes.json` yourself (each table belongs to exactly one area) and ask for an update.

### Code usage looks wrong
Pattern matching finds usage: SQL in strings, Supabase `.from()` calls, Prisma client calls, Drizzle query builder calls, Knex calls. A file that uses a table in a way the patterns miss won't show up. Usage is rebuilt from the code on every scan, so it cannot be added or corrected by hand; if a common pattern is missed, [open an issue](https://github.com/juleshrd/dbplan/issues/new/choose) with a small sample.

### The health check found something that isn't a problem
Press **Not a problem** on the finding in the Health panel. It leaves the count and stays dismissed across rebuilds. **Restore** brings it back.

### The health check found nothing, but I expected something
Look at **What was checked** in the Health panel: each check names what it examined, or why it stayed silent (wrong dialect, no Supabase project, code not scanned). A check with nothing to examine finds nothing.

### Reading the live database fails
- **`psql`/`mysql`/`sqlite3` missing.** Install the client tools for your database (see [Live database](live-database.md#what-it-needs)).
- **Cannot reach the database.** Check host and port in the URL, and that the database accepts connections from this machine.
- **Password rejected.** Check the password in the URL or environment variable. The script never prints it.
- **Timeout.** The connection gave up after 10 seconds. Check that the database is reachable.

### Port 4388 is in use
No action needed: the server takes the next free port and prints the right URL.

### Stopping the background server

```bash
node dbplan/serve.mjs --stop
```

Left alone, it exits once two hours have passed since the last tab closed.

### `git status` lists files under `dbplan/`
They were committed before dbplan began ignoring the folder. Untrack them while keeping the files on disk:

```bash
git rm -r --cached dbplan
```

### Nothing above helped?
[Open an issue](https://github.com/juleshrd/dbplan/issues/new/choose) and include: your request, what happened, the tool you used (Claude Code, Codex or Mistral Vibe), and the output shown. Omit anything private from your code.
