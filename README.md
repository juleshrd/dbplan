<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.png">
  <img src="docs/images/logo-light.png" alt="dbplan logo" height="88">
</picture>

# dbplan

**See what's actually in your database.**

Point it at a project and your AI (Claude, Codex or Mistral Vibe) reads the schema files and the code that uses them, then builds an interactive map of the database. Every table and column is named in plain English, and the risky shapes are flagged.

[![Current release](https://img.shields.io/static/v1?label=version&message=0.1.0&color=111)](CHANGELOG.md)
[![CI status](https://github.com/juleshrd/dbplan/actions/workflows/test.yml/badge.svg)](https://github.com/juleshrd/dbplan/actions/workflows/test.yml)
[![MIT licensed](https://img.shields.io/static/v1?label=license&message=MIT&color=111)](LICENSE)
[![Node.js 18 or later](https://img.shields.io/static/v1?label=node&message=18%2B&color=111)](https://nodejs.org)
[![No runtime dependencies](https://img.shields.io/static/v1?label=dependencies&message=0&color=111)](#how-it-works)
[![Claude Code](https://img.shields.io/static/v1?label=Claude%20Code&message=plugin&color=D97757)](https://code.claude.com/docs/en/overview)
[![Mistral Vibe](https://img.shields.io/static/v1?label=Mistral%20Vibe&message=skill&color=FF8000)](docs/vibe.md)
[![Codex](https://img.shields.io/static/v1?label=Codex&message=plugin&color=111)](docs/codex.md)

**[Install](#install)** · [Features](#features) · [Quick start](#quick-start) · [Screenshots](#see-it-in-action) · [Docs](docs/README.md) · [How it works](#how-it-works) · [FAQ](#faq)

</div>

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/overview.png">
    <img src="docs/images/demo.gif" alt="The dbplan map of Brewline in motion: the overview of five areas, opening Orders and payments, the Orders details panel, what breaks if the table changes, the Health findings, and back to the overview" width="100%">
  </picture>
</p>

## Why dbplan?

The database is where an app's truth lives: who the customers are, what they ordered, what they paid. AI wrote the migrations that created it, and nobody has read them since. A few months in there are thirty tables, and nobody can say which ones hold personal data, which are dead weight, and who is allowed to read what.

dbplan answers those questions from the files themselves. Ask your AI for a map; minutes later you have a page that shows which code touches each table, states its access rules in sentences anyone can read, and flags what needs fixing.

- **For builders:** read what your AI built, without learning SQL first.
- **For teams:** hand a newcomer a map of the data instead of a folder of migrations.
- **For working with AI:** after each change, see which tables moved and what the checks say about them.

## dbplan or an ERD tool?

| | **dbplan** | **[dbdiagram.io](https://dbdiagram.io)** | **[DrawSQL](https://drawsql.app)** | **Prisma Studio / ERD generators** | **[Floorplan](https://github.com/haydenschmitty/floorplan)** |
|---|---|---|---|---|---|
| **The question it answers** | What is really in my database, and what needs fixing? | How do I draw a schema diagram? | How do I draw and keep a schema diagram online? | What does my Prisma schema look like as data or a diagram? | How does my whole app fit together? |
| **Starts from** | your migration files and the code that uses them | a text description of the schema (DBML) or an import | tables drawn in the browser | your Prisma schema | your codebase |
| **What you get** | an interactive map with plain names, health findings, code usage and access rules | a diagram you can export as an image or PDF | a diagram kept in their web app | a data browser, or a static diagram | an interactive map of code: parts, files, endpoints |
| **Runs in** | Claude Code, Codex, Mistral Vibe | browser | browser | browser / CLI | Claude Code, Codex |

**Pick dbplan** when you want to understand and check the database of an app you own. **Pick dbdiagram.io or DrawSQL** when you want to draw or publish a schema diagram. **Pick Prisma Studio** when you want to browse your Prisma data. **Pick Floorplan** when you want that kind of map for your code instead. They complement each other.

## Features

<table>
<tr>
<td width="50%" valign="top">

**A map at every zoom**<br>
Open on the whole database grouped into areas, drill into one area, then into a single table. Every view shows what points at what.

</td>
<td width="50%" valign="top">

**Plain English everywhere**<br>
"Customer orders", not "orders". Every column says what it holds. One switch shows the developer view with real names and types.

</td>
</tr>
<tr>
<td valign="top">

**Health check**<br>
Flags the shapes that hurt in AI-built schemas: row level security off, policies open to everyone, money as a float, foreign keys without an index.

</td>
<td valign="top">

**Who can access what**<br>
Each table's panel states its access rules in plain words: whether row level security is on, and which role can read, add, change or delete which rows, with the SQL rule one click away.

</td>
</tr>
<tr>
<td valign="top">

**Code usage**<br>
Shows which files read or write which tables, found through SQL strings, Supabase calls, Prisma, Drizzle and Knex. Pattern matching, not a compiler.

</td>
<td valign="top">

**Compare with your database**<br>
Opt in to read the real database and see where code and database disagree.

</td>
</tr>
<tr>
<td valign="top">

**Recent work**<br>
The tables your AI just changed are marked, each with a note on what the change was for.

</td>
<td valign="top">

**Ask the map**<br>
Type a question at the bottom and get a written answer plus the tables involved, highlighted on the map.

</td>
</tr>
</table>

Plus guided **journeys** through the data ("Someone buys coffee"), a **Start here** tour, **Export** as one HTML file for sharing, search, and keyboard shortcuts.

A real finding from the demo map, with the fix request it carries:

> **Money in Coffees is stored as a floating point number** (medium). The column sample_price in coffees holds money as real. Floating point rounds in binary, so sums come out wrong and totals can drift by cents.
>
> **Copy fix request:** "Table coffees (columns: sample_price) in supabase/migrations/20240108_0900_init.sql at line 39: change the money columns to an exact numeric type, converting the existing values carefully. Put the fix in a NEW migration file (never edit supabase/migrations/20240108_0900_init.sql). Example SQL: alter table coffees alter column sample_price type numeric(12,2);"

## See it in action

<table>
<tr>
<td width="50%" valign="top">
<img src="docs/images/area.png" alt="Inside the Orders and payments area of Brewline: its tables in the middle, tables from other areas that point here on the left and on the right">
<p><b>Areas.</b> Tables grouped by what the business does, not by which migration file created them.</p>
</td>
<td width="50%" valign="top">
<img src="docs/images/table.png" alt="The details panel for the Orders table: its plain-English summary, every column with what it holds, and the tables it points at">
<p><b>Every table explained.</b> Select a table for its summary, its columns in plain words, and its links.</p>
</td>
</tr>
<tr>
<td valign="top">
<img src="docs/images/health.png" alt="The Health panel listing an open delete policy and row level security that is off, each with Show on map and a copyable fix request">
<p><b>Health check.</b> Findings listed with their severity, each with Show on map, a copyable fix request, and Not a problem.</p>
</td>
<td valign="top">
<img src="docs/images/impact.png" alt="The impact view for a table: what points at it, what it points at, which views and functions read it, and which files touch it">
<p><b>What breaks if I change this?</b> One click lists everything that depends on a table.</p>
</td>
</tr>
<tr>
<td valign="top">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="docs/images/journey.png">
<img src="docs/images/journey.gif" alt="A guided journey, Someone buys coffee, stepping through three tables with a note at each stop">
</picture>
<p><b>Journeys.</b> A guided walk through a real path in the data, with a note at each stop.</p>
</td>
<td valign="top">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="docs/images/ask.png">
<img src="docs/images/ask.gif" alt="Typing a question in the Ask bar and getting a written answer, with the tables involved lit up on the map">
</picture>
<p><b>Ask the map.</b> A question answered in words, with the tables involved lit up on the map. Waiting time cut.</p>
</td>
</tr>
<tr>
<td valign="top">
<img src="docs/images/recent.png" alt="The Recent work board: the changed tables on one board with green Changed and New tags, and a note on each change">
<p><b>Recent work.</b> The tables your AI just changed, each with a note on what the change was for.</p>
</td>
<td valign="top">
<img src="docs/images/dark.png" alt="The same overview in the dark blueprint theme">
<p><b>Two themes.</b> The same map in the dark blueprint theme, easy on the eyes at night.</p>
</td>
</tr>
</table>

## Install

dbplan needs Node.js 18 or newer ([nodejs.org](https://nodejs.org)) and one of Claude Code, Codex or Mistral Vibe. It works on the plan you already pay for; no API keys to create.

### Claude Code

Run once, in any terminal:

```bash
claude plugin marketplace add juleshrd/dbplan
claude plugin install dbplan@dbplan
```

Or in one step, inside Claude Code:

```
/plugin install dbplan --marketplace juleshrd/dbplan
```

Then open a fresh session so the plugin loads. Details: [Getting started](docs/getting-started.md), which also covers updates and removal.

### Codex

With your ChatGPT sign-in, from a terminal:

```bash
codex plugin marketplace add juleshrd/dbplan
codex plugin add dbplan@dbplan
```

Open a fresh chat and ask for a map. More in [dbplan in Codex](docs/codex.md).

### Mistral Vibe

```bash
# Linux / macOS
git clone https://github.com/juleshrd/dbplan
cp -r dbplan/skills/dbplan ~/.vibe/skills/dbplan

# Windows (PowerShell)
git clone https://github.com/juleshrd/dbplan
Copy-Item -Recurse dbplan/skills/dbplan ~/.vibe/skills/dbplan
```

Then start a new session and type `/dbplan`. More in [dbplan in Mistral Vibe](docs/vibe.md).

## Quick start

1. Open the project folder in Claude Code, Codex or Mistral Vibe.
2. Ask for the map:
   > Make me a map of my database.

   In Mistral Vibe, `/dbplan` does the same.
3. Look around. The map opens in your browser with a short guided tour.

Later, after more work on the schema, say:

> Update the dbplan.

The scan runs again, only new or changed tables need describing, and the tables you just touched are marked under **Recent work**.

### Things to try

| Ask the AI | Ask the map |
|---|---|
| "Make me a map of my database" | "Which tables hold personal data?" |
| "Update the dbplan" | "Who can read the customers table?" |
| "Fix the important issues from the health check" | "If I change the orders table, what breaks?" |
| "Compare the map with my real database" | "Where do we store payment details?" |
| "Rewrite the map for developers" | "Which tables does the checkout code write to?" |
| "Export the map as one file for the team" | "Which tables changed for refunds?" |

## How it works

```mermaid
flowchart LR
    schema["Your schema files<br/>SQL, Prisma, Drizzle"] --> scan["Scan<br/>schema + code usage"]
    scan --> agent["Claude, Codex or Vibe<br/>names the tables, describes every column"]
    agent --> build["Build<br/>map, health, recent work"]
    build --> map["dbplan/index.html<br/>opens in your browser"]
    map -. "update the dbplan" .-> scan
```

The scripts do the digging: they find the schema files, parse SQL, Prisma and Drizzle, match code to tables, run the health checks and compute the layout. Plain Node, no dependencies, no tokens spent. The AI does the reading: it decides what each table is for and writes that down in plain words. The full pipeline is in [How dbplan works](docs/how-it-works.md).

## What it reads

**Databases:** PostgreSQL, MySQL, SQLite.

**ORMs:** Prisma (`schema.prisma`), Drizzle (TypeScript schema files using `pgTable`, `mysqlTable` or `sqliteTable`).

**Migration tools and file layouts:** Supabase (`supabase/migrations/`), Prisma migrations, Drizzle migrations (`drizzle/`), `migrations/`, `db/migrate/`, golang-migrate (`*.up.sql`), dbmate and goose (files with a `migrate:up` or `+goose Up` marker), Flyway (`V1__*.sql`, `R__*.sql`), and full dumps (`schema.sql`, `structure.sql`, `dump.sql`, `init.sql`).

**Languages for code usage:** JavaScript, TypeScript (including `.mjs`, `.cjs`, `.mts`, `.cts`, `.jsx`, `.tsx`), Python, Go, Ruby, PHP, Java, Kotlin, C#, Rust, and Vue, Svelte and Astro files. Usage is found by pattern matching: SQL in string literals, Supabase `.from()` calls, Prisma client calls, Drizzle query builder calls, and Knex calls.

## Compare with your real database

Opt in, and only when you ask. dbplan can read the structure of your real database and show the drift against the code: tables, columns, types and indexes that disagree. It is strictly read-only and never reads row data.

What it needs: the `psql`, `mysql` (or `mariadb`) or `sqlite3` client program already on your machine, and the database address in an environment variable (for example `DATABASE_URL`) or in `.env`. The URL and password are never written to disk or printed. More in [Reading the live database](docs/live-database.md).

How well tested is the live reading? Postgres has been run against a real PostgreSQL 19 server (the test suite does this when `DBPLAN_TEST_PG` holds a connection URL), and SQLite is read for real in the tests. MySQL has only been tested against a stand-in client, not a real server.

## What it adds to your project

One new folder, `dbplan/`, holds the map and its cache. The folder carries its own `.gitignore` (a single `*`), so git never sees it and your own ignore file stays untouched. Nothing else in your project is written. The full file list is in [Project files](docs/project-files.md).

## Privacy

- Everything runs on your machine: the scan, the map file and its small local server, which only accepts connections from your own computer.
- No dependencies and no install scripts; the map works offline because the layout engine and fonts are inside the file.
- Questions typed on the map are answered by your own AI tool, signed in as you, with read-only access to your files.
- The health check records where a secret-looking column is, never what it holds.
- Reading the live database happens only when you ask; the password reaches the client program through its environment, never through arguments or files.
- No analytics, no tracking, no outbound requests.

Details in [Privacy details](docs/privacy-and-security.md). For what the plugin can and cannot do on your machine, and how to check your installed copy, see [Install safety](docs/is-it-safe.md).

## Docs

| | |
|---|---|
| [Getting started](docs/getting-started.md) | Setup, your first map, updates, removal |
| [Map guide](docs/using-the-map.md) | Views, panels, buttons and shortcuts |
| [How dbplan works](docs/how-it-works.md) | From scan to map: the pipeline, health checks, updates |
| [Health checks](docs/health-checks.md) | Each check: what it looks for, why it matters, how to fix it |
| [Reading the live database](docs/live-database.md) | Comparing the code schema with the real database |
| [Project files](docs/project-files.md) | The files dbplan writes, and how to edit them |
| [Privacy details](docs/privacy-and-security.md) | Data flows and secret handling |
| [Install safety](docs/is-it-safe.md) | The supply-chain rules, every program it runs, verifying your copy |
| [dbplan in Codex](docs/codex.md) | Setup and daily use in Codex |
| [dbplan in Mistral Vibe](docs/vibe.md) | Setup and daily use in Mistral Vibe |
| [Troubleshooting](docs/troubleshooting.md) | When something goes wrong |
| [Developing dbplan](docs/development.md) | Repo layout, tests, local copies, releases |
| [Contract](docs/contract.md) | The data shapes every part agrees on |

## FAQ

<details>
<summary><b>Is this plugin safe to install?</b></summary>

No hooks, no MCP servers, no dependencies, nothing downloaded, no code from the internet executed. The only thing that listens on a port is the map's own server, on 127.0.0.1. [Install safety](docs/is-it-safe.md) lists every program dbplan runs and how a test enforces that list on every change.
</details>

<details>
<summary><b>Is my code sent anywhere?</b></summary>

Only through your AI tool, under your own account, exactly like any other task you give it: it reads the schema and code files it needs. dbplan itself sends nothing; the map and its server stay on your machine.
</details>

<details>
<summary><b>What does a map cost in time and tokens?</b></summary>

A first map describes every table and column, so a small database takes a few minutes and a large one longer. It spends your AI plan like any other task. Updates only describe what is new or changed, so they cost less.
</details>

<details>
<summary><b>Does it touch my files or git?</b></summary>

Only its own `dbplan/` folder, which ignores itself in git. Nothing else is written.
</details>

<details>
<summary><b>Can I rename what it called things?</b></summary>

Yes. Ask your AI ("call 'Orders' 'Purchases' on the map"), or edit `dbplan/notes.json` directly. Updates keep what you wrote.
</details>

<details>
<summary><b>Does it also run in Codex and Mistral Vibe?</b></summary>

Yes. Same skill, same scripts, same map format. Each tool runs it on your own plan, and a map built in one opens in the others. See [dbplan in Codex](docs/codex.md) and [dbplan in Mistral Vibe](docs/vibe.md).
</details>

<details>
<summary><b>Is the health check a security audit?</b></summary>

No. It is a first pass, not an audit: it cannot judge your business rules, and a clean result does not mean the database is safe. [Health checks](docs/health-checks.md) explains what each check looks for.
</details>

<details>
<summary><b>How does it know which code uses which table?</b></summary>

By pattern matching against the table names in the schema (the patterns are listed under [What it reads](#what-it-reads) above). It catches most usage but not all. Usage is rebuilt from the code on every scan, so it cannot be added by hand; if a common pattern is missed, open an issue with a small sample.
</details>

<details>
<summary><b>Can it read my real database?</b></summary>

Yes, but only on explicit request: read-only, structure only, never rows. Details in the section above and in [Reading the live database](docs/live-database.md).
</details>

<details>
<summary><b>What does the parser skip?</b></summary>

The SQL parser handles the common DDL shapes (create, alter, drop, rename of tables, columns, indexes, constraints, policies, triggers, views, functions, enums) but not every dialect-specific corner. When it meets something it doesn't understand, it skips that statement and adds a warning rather than failing. Seed files, test fixtures and down-migrations are skipped on purpose. Migration bookkeeping tables (`_prisma_migrations`, `schema_migrations` and similar) are left off the map.
</details>

## Contributing

Found a bug or have an idea? Open an issue or a pull request. [CONTRIBUTING.md](CONTRIBUTING.md) and [Developing dbplan](docs/development.md) explain how.

## Credits

Inspired by [Floorplan](https://github.com/haydenschmitty/floorplan) by Hayden Smith, which does this for codebases. dbplan is written from scratch and is not affiliated with Floorplan.

Built with [Mistral Vibe](https://github.com/mistralai/mistral-vibe) and [Claude Code](https://code.claude.com/docs/en/overview).

Layout by [elkjs](https://github.com/kieler/elkjs) (EPL-2.0). Fonts: [Instrument Sans](https://github.com/Instrument/instrument-sans) and [IBM Plex Mono](https://github.com/IBM/plex) (SIL Open Font License).

## License

[MIT](LICENSE) © 2026 [Jules Herduin](https://github.com/juleshrd)
