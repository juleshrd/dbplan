# How it works

dbplan divides the job between plain Node scripts and whichever AI hosts them (Claude Code, Codex or Mistral Vibe). The scripts handle everything mechanical and spend no tokens; the AI supplies the reading only a person could do.

```mermaid
flowchart TD
    status["status --prepare: first map or existing status"] -->|no map| prepare["scan + describe in one process<br/>notes.json + worksheet"]
    status -->|existing map| refresh["build --refresh: re-scan, then build"]
    prepare --> agent["The AI writes the notes<br/>areas, names, summaries, column text"]
    agent --> recent["recent: facts for the AI<br/>then the AI writes recent.json"]
    recent --> build["build: validate, health, drift, changes<br/>plan.json + index.html"]
    build --> open["open: serve the map and show it"]
    refresh --> build
```

## 1. Scan

`status.mjs <root> --prepare` is the opt-in first-map path. If `dbplan/plan.json`
is missing, one Node process reports status, runs the scan, and creates the notes
and worksheet. It passes the scan's in-memory schema directly to the describe
logic, without reading or parsing `schema.json` again, and writes the same files
as the separate commands. Existing authored notes are preserved. If no schema is
found, it exits nonzero with the scan diagnostics before creating notes.

If a plan already exists, `--prepare` only prints status and writes nothing,
whether the schema is unchanged or changed. The standalone `status.mjs`,
`scan.mjs`, and `describe.mjs` commands retain their existing behavior for manual
and existing-map work.

`scan.mjs` lists the project's files (with `git ls-files` when possible, so your `.gitignore` is respected, otherwise by walking the folder and skipping `node_modules`, `dist`, `.git` and similar). It then finds the schema sources:

- **SQL migrations:** `supabase/migrations/*.sql`, `supabase/schemas/*.sql`, `prisma/migrations/*/migration.sql`, `drizzle/*.sql` (ordered by `drizzle/meta/_journal.json` when present), `migrations/*.sql`, `db/migrate/*.sql`, golang-migrate `*.up.sql`, dbmate and goose files (with a `migrate:up` or `+goose Up` marker, of which only the up part is read), Flyway `V1__*.sql` and `R__*.sql`, and full dumps (`schema.sql`, `structure.sql`, `dump.sql`, `init.sql`). Seed files, test fixtures and `*.down.sql` files are skipped. When migrations exist, full dumps beside them are ignored.
- **Prisma:** `prisma/schema.prisma` and other `.prisma` files.
- **Drizzle:** TypeScript or JavaScript files that import from `drizzle-orm` and use `pgTable`, `mysqlTable`, `sqliteTable`, `pgSchema` or `pgEnum`.

The SQL parser (`sql-tokens.mjs` and `sql-schema.mjs`) tokenizes each file and applies the statements in order: create, alter, drop and rename of tables, columns, indexes, constraints, policies, triggers, views, functions and enums, for Postgres, MySQL and SQLite dialects. When it meets a statement it doesn't understand, it skips it and adds a warning rather than failing. Migration bookkeeping tables (`_prisma_migrations`, `schema_migrations`, `__drizzle_migrations` and similar) are left out.

When several independent databases are detected (for example two `prisma/` folders in a monorepo), the one with the most tables is used and the others are named in a note. Pass `--source <path>` to `scan.mjs` to pick one.

The scan also reads the code that uses the tables. For each code file (JavaScript, TypeScript, Python, Go, Ruby, PHP, Java, Kotlin, C#, Rust, Vue, Svelte, Astro, up to 1 MB each, skipping tests, fixtures, migrations, generated files and lock files) it looks for:

- **SQL in string literals:** strings that look like a real query (`SELECT … FROM …`, `INSERT INTO …`, `UPDATE … SET …`, `DELETE FROM …`), with the tables they read or write;
- **Supabase:** `.from('table')` calls, with the operation taken from the same call chain (`.select()`, `.insert()`, `.update()`, `.delete()`);
- **Prisma:** `prisma.model.findMany()` and similar client calls, including related tables reached through nested `include`/`select`;
- **Drizzle:** `db.select().from(table)`, `db.insert(table)`, `db.query.table.findMany()` and related tables through `with:` blocks;
- **Knex:** `knex('table')` and `.table('table')` calls.

This is pattern matching rather than a compiler, so most usage is caught but not all of it. The scan also records two hints about the code: whether it imports a password-hashing library or an auth library that hashes (which silences the "check that passwords are hashed" finding), and whether it imports an auth library (which lowers the severity of secret-looking columns in the auth library's own tables).

The result is written to `dbplan/.cache/schema.json`.

## 2. The AI describes the database

`describe.mjs` creates `dbplan/notes.json` when it is missing (with proposed areas, grouped by shared name prefixes and foreign-key closeness), adds empty entries for tables and columns that are not described yet, keeps everything already written, and drops entries for removed tables. It also writes `dbplan/.cache/worksheet.md`: the facts needed to describe each table that still has no summary (its columns with types and flags, its links in and out, its policies, and a few lines of the code that uses it, with secrets masked).

The AI reads the worksheet and the references (`references/writing-guide.md` for how to name things in plain language, `references/notes-format.md` for the exact shape of `notes.json`), then fills in:

- the **areas** of the database (each table in exactly one);
- a plain **name** and one-line **summary** for every table;
- what every **column** holds;
- **relation labels** ("placed by", not "foreign key");
- **journeys** (guided paths through the data) and a **tour**.

Columns like `id`, `created_at`, `updated_at` and plain single-column foreign keys get default text at build time, so they don't need to be described by hand.

Unless you ask otherwise, the wording targets the app's owner rather than an engineer. Request the developer audience and the wording turns technical (`"audience": "developers"` in `notes.json`).

## 3. Build

`build.mjs` validates `notes.json` and `recent.json`, naming each problem ("did you mean …"). Lines marked ✗ are errors (structural mistakes, like a table in two areas), ! are warnings (references to things that don't exist). Nothing here stops a build. It then:

- runs the **health checks** (see [Health checks](health-checks.md));
- compares with the **live database** when `dbplan/.cache/live.json` exists (see [Reading the live database](live-database.md));
- diffs against `dbplan/.cache/previous.json` for **changes** since the last map;
- writes `dbplan/plan.json` (everything the page needs) and `dbplan/index.html` (the self-contained page), plus copies of `serve.mjs` and `query.mjs`.

The page fills `viewer.html`: the CSS, the layout engine (elkjs) and the app script go into the template, `plan.json` goes into a `<script type="application/json">` element with `<` written as `\u003c` (so no scanned name can inject markup), fonts become data URIs, and a Content-Security-Policy is computed that allows only the page's own scripts (each allowed by its SHA-256 hash) and connections to `'self'`.

Layout happens in the browser via [ELK](https://eclipse.dev/elk/), which keeps builds fast.

`build.mjs --refresh` re-scans the schema first, then builds, with a summary of what changed.

## 4. Recent work

`recent.mjs` lists the facts: schema changes since the previous map, uncommitted changes, and commits from the last 14 days (max 20) that touch schema files or files that use tables. It uses read-only git commands and works without git. The AI turns these facts into `dbplan/recent.json`: the request, a summary of the work, and a note per changed table. On a first map, this happens before the single `build.mjs` invocation, which includes the recent work. After an update's refresh build, follow its NEXT directions if it asks for recent work and another build.

## 5. Showing it

`open.mjs` starts `dbplan/serve.mjs` in the background (or reuses the server already running for this map, checked through `/api/ping`), prints the URL and opens your browser. On a machine with no display, pass `--no-open` and the URL is still printed.

The server listens on `127.0.0.1` only, on port 4388 or the next free one. It watches `index.html` and tells open tabs to reload when it changes. Left alone, it exits once two hours have passed since the last tab closed; `node dbplan/serve.mjs --stop` (or `node skills/dbplan/scripts/open.mjs . --stop`) ends it right away.

## Updates

An update runs `build.mjs --refresh`: the schema is re-scanned and diffed against the previous scan. Follow its NEXT lines and run `describe.mjs` separately when new or changed tables need descriptions. `describe.mjs` preserves every description already written and adds entries only for what is new, so the AI describes just the new or changed tables and the update stays cheap. `status.mjs --prepare` does not replace these update steps for an existing map.

A rebuild with an unchanged schema keeps showing the same changes, so rebuilding doesn't erase them.

## Asking questions

Each question is answered on your machine, inside your project, by the map's server spawning your AI:

- **Claude Code:** `claude -p` with read-only tools only (`Read`, `Grep`, `Glob`, and `Bash(node dbplan/query.mjs *)`), with `Edit`, `Write`, `WebFetch` and `WebSearch` disallowed, and without any of your MCP servers.
- **Codex:** `codex exec` inside Codex's read-only sandbox, ephemeral (never saved to your Codex history).
- **Mistral Vibe:** `vibe` with only the read-only tools enabled (`read_file`, `glob`, `search`).

The prompt includes a summary of the map (areas, tables, relations, known issues) and tells the AI to look things up with `dbplan/query.mjs` rather than guess. The answer comes back as text plus the tables and steps to highlight, parsed from a fenced JSON block the AI appends. If the block is missing or broken, the tables are found by name in the text instead.

`dbplan/query.mjs` is also useful on its own from a terminal: `overview`, `table <name>`, `find <words>`, `path <a> <b>`, `impact <table>`, `file <path>`, `health`, each with `--json` for machine-readable output.
