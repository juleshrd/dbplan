# Changelog

All notable changes to dbplan are listed here, in plain language. Versions follow [semantic versioning](https://semver.org).

## 0.3.2 (2027-01-02)

- Builds maps faster for projects with many tables or migrations. Schema details and health findings stay the same.

## 0.3.1 (2027-01-01)

- Keeps the three database views, Search and Health in the header, and groups other actions under Tools.
- Gives search and schema filtering priority in Tables, with less common filters available on demand.
- Adds one-command first-map preparation with `node skills/dbplan/scripts/status.mjs . --prepare`. Existing maps are checked without being rewritten.
- Speeds up first-map preparation in the measured local Brewline CLI benchmark.

## 0.3.0 (2026-12-31)

- Preview draft SQL on the map without executing it or saving the draft. The preview recognizes column additions, drops and renames, and table drops, and warns when some SQL was skipped.
- Review one changed table at a time, compare column names and types before and after, and inspect existing dependencies and code usage. Jump to related cards without losing the draft, including on narrow screens.

## 0.2.0 (2026-12-31)

- Recognizes some generated RLS migrations built from explicit lists.
- Marks dynamic RLS DDL as uncertain instead of guessing its effect.
- Compares Postgres policies and FORCE RLS with the live database.
- Adds a read-only Git report in Markdown or JSON: `node skills/dbplan/scripts/report.mjs . --base <git-ref> --head <git-ref> [--json]`. See [Migration report](docs/migration-report.md).
- Offers a [downloadable Brewline demo](https://github.com/juleshrd/dbplan/releases/download/v0.2.0/dbplan-demo.html).

## 0.1.0 (2026-12-30)

First release.

- Reads your schema sources: SQL migrations (Supabase, Prisma, Drizzle, Flyway, golang-migrate, dbmate, goose and more) and Prisma or Drizzle schemas, for PostgreSQL, MySQL and SQLite.
- Builds an interactive map in your browser: tables grouped into areas, every table and column named in plain English, plus guided journeys and a Start here tour.
- Runs health checks that flag risky shapes: row level security off, policies open to everyone, money stored as a float, foreign keys without an index.
- Shows code usage: which files read or write which tables, found through SQL strings, Supabase, Prisma, Drizzle and Knex calls.
- Marks recent work: the tables your AI just changed, each with a note on what the change was for.
- Answers questions in the Ask bar, with the tables involved highlighted on the map. Runs in Claude Code, Codex and Mistral Vibe.
- Compares the map with your live database, only when you ask and strictly read-only. Postgres is tested against a real server and SQLite is read for real; MySQL has only been tested against a stand-in client, not a real server.
- Exports the map as one HTML file for sharing.
- Tested on Linux and Windows on every push, on Node 18, 20 and 22.
