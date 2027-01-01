# Developing dbplan

## Repo layout

```
.claude-plugin/
  plugin.json          the plugin: name, version, author
  marketplace.json     this repo as its own one-plugin marketplace
  icon.png
.codex-plugin/
  plugin.json          the same plugin for Codex (same skill, same version)
  icon.png
.agents/plugins/
  marketplace.json     this repo as a Codex marketplace
skills/dbplan/
  SKILL.md             the workflow the AI follows
  agents/openai.yaml   how Codex lists the skill
  references/          notes-format.md, writing-guide.md
  scripts/             Node.js, no dependencies; the AI runs these
    status.mjs     map status; --prepare also does a first scan + describe
    scan.mjs       schema files + code usage → .cache/schema.json
    describe.mjs   notes.json + worksheet for the AI to fill in
    build.mjs      validate, health, drift, changes → plan.json + index.html
    recent.mjs     facts for marking recent work
    report.mjs     read-only Git report in Markdown or JSON
    live.mjs       read the real database (opt-in, not pre-approved)
    open.mjs       start or reuse the map's server, and open the browser
    lib/           SQL tokenizer and reader, Prisma and Drizzle readers,
                   model, files, usage, health, live, drift, changes, plan,
                   render
  assets/
    viewer.html    the map (template the build fills in)
    viewer.css     the map's styles
    viewer.js      the map's app
    viewer-tables.css and viewer-tables.js  Tables catalog
    serve.mjs      copied into each project's dbplan/ folder; answers through
                   Claude Code, Codex or Mistral Vibe
    query.mjs      becomes dbplan/query.mjs; looks things up from a terminal
    vendor/        bundled layout engine (elkjs) and fonts, with their licenses
tests/             regression tests, node --test
  fixtures/        a finished plan.json for the query and serve tests
demo/              the Brewline sample project and make.mjs
docs/              these guides
```

## Try your working copy

**Claude Code**: add your local folder as the marketplace source:

```bash
claude plugin marketplace add /path/to/dbplan
claude plugin install dbplan@dbplan
```

A local install runs from that folder, so your edits are live in the next session, no update step needed.

**Codex**: [its page](codex.md#trying-a-working-copy) explains; remember Codex caches the plugin at add time, so re-add after each change.

**Mistral Vibe**: re-copy the skill folder after each change:

```bash
cp -r /path/to/dbplan/skills/dbplan ~/.vibe/skills/dbplan
```

The scripts also run standalone, which is the quickest way to iterate:

```bash
node skills/dbplan/scripts/status.mjs /path/to/project --prepare
node skills/dbplan/scripts/build.mjs /path/to/project
node skills/dbplan/scripts/open.mjs /path/to/project
node skills/dbplan/scripts/report.mjs . --base <git-ref> --head <git-ref> [--json]
```

`status.mjs --prepare` combines status, scan, and describe only when no map exists. The no-flag status command and standalone `scan.mjs` and `describe.mjs` commands remain available for manual and existing-map work.

`report.mjs` prints a read-only Markdown comparison by default; `--json` selects machine-readable output. Both refs must exist locally, and the command does not fetch or check them out. See [Migration report](migration-report.md).

`build.mjs` expects `dbplan/notes.json` to exist in the project; run the skill once, or hand-write a small one (format: [Contract](contract.md)).

Rebuild the Brewline demo map with:

```bash
node demo/make.mjs --out /tmp/dbplan-demo.html
```

## Tests

```bash
npm test
```

For the browser smoke test, run `node demo/make.mjs`, then start
`node demo/brewline/dbplan/serve.mjs --no-ask --port 4388` in a separate terminal:

```bash
playwright-cli -s=dbplan open http://127.0.0.1:4388
playwright-cli -s=dbplan run-code "$(cat tests/browser/schema.js)"
playwright-cli -s=dbplan close
```

This uses a separate Playwright CLI installation, not an npm dependency of dbplan.
For the foreign-key geometry test, copy `tests/fixtures/viewer-schema` into a
temporary folder, scan and build it with the commands above, serve the generated
map, and run `tests/browser/schema-edges.js` the same way.

Node's built-in runner does the work; there is nothing to install (`npm test` equals `node --test`). Run it plain, with no path argument: on Node 22 a directory argument such as `node --test tests/` is treated as a glob pattern and fails with "Cannot find module", while plain `node --test` finds the same test files on Node 18, 20 and 22. CI runs the suite on every push and pull request (Linux and Windows on Node 18, 20 and 22), and on macOS when started by hand (Actions → macOS → Run workflow).

| File | What it checks |
|---|---|
| `sql-postgres.test.mjs` | the SQL tokenizer, splitter and Postgres DDL reader |
| `sql-mysql.test.mjs` | the MySQL side of the SQL reader |
| `sql-sqlite.test.mjs` | the SQLite side of the SQL reader |
| `sql-regressions.test.mjs` | regression tests for SQL reader bugs an independent review found |
| `prisma.test.mjs` | the Prisma schema reader |
| `drizzle.test.mjs` | the Drizzle schema reader |
| `orm-regressions.test.mjs` | regression tests for ORM reader bugs |
| `model.test.mjs` | the schema model: ids, merge, finalize |
| `files.test.mjs` | file discovery and schema source resolution |
| `usage.test.mjs` | which code reads/writes which table, per pattern |
| `health.test.mjs` | every health check, with look-alikes that must stay silent |
| `health-regressions.test.mjs` | regression tests for health check bugs, plus a run against a real Postgres server when `DBPLAN_TEST_PG` is set (see below) |
| `live.test.mjs` | reading structure from a database: a real SQLite file through `sqlite3`, and Postgres/MySQL through stand-in client programs that return canned catalog data |
| `drift.test.mjs` | code schema vs live schema |
| `changes.test.mjs` | diffSchemas and gitFacts |
| `report.test.mjs` | read-only Git snapshots, Markdown and JSON migration reports |
| `plan.test.mjs` | makePlan, validateNotes, proposeAreas |
| `pipeline.test.mjs` | end-to-end: prepare, scan, describe, build, recent, live, open, status on small temporary projects |
| `realworld.test.mjs` | small Prisma and Drizzle projects through scan.mjs, with exact usage |
| `query.test.mjs` | every query.mjs command, exact output |
| `serve.test.mjs` | the map's server: security rules, live reload, the Ask flow through fake AI programs, stopping |
| `skill.test.mjs` | the skill package: SKILL.md frontmatter, script coverage, manifest consistency |
| `demo.test.mjs` | the Brewline demo through the full pipeline, exact plan.json shape |
| `supply-chain.test.mjs` | the plugin's capabilities stay within what [Install safety](is-it-safe.md) documents; also covers the dev tools in `demo/` |
| `docs.test.mjs` | links and images in the docs resolve, named scripts and checks exist in the code, versions agree, no em dash |

Bug fix in a detector? Add a sample that reproduces it and confirm the test fails without the fix.

### Testing against a real Postgres server

Most tests use canned data, so they run anywhere. One test goes further: `health-regressions.test.mjs` contains a test that reads structure from a **real PostgreSQL server** and checks the result (column order, expression indexes, view dependencies, partitions, and that drift against the matching SQL file is empty). It runs only when the environment variable `DBPLAN_TEST_PG` holds a connection URL, for example:

```bash
DBPLAN_TEST_PG="postgres://user:password@localhost:5432/dbplan_test" node --test tests/health-regressions.test.mjs
```

Without the variable the test is skipped and everything else still runs. The server it has been run against is PostgreSQL 19. SQLite needs no such variable: `live.test.mjs` creates a real database file and reads it through the `sqlite3` client. MySQL has only been tested against a stand-in client program, not a real server.

## Guidelines

- **No dependencies.** Scripts run on any Node 18+ with zero installs; `node:` built-ins only.
- **Plain language first.** Map text must be clear to an app's owner, not only to engineers. No em dashes, no hype.
- **Never store or print secret values.** Findings name the column and file, never a value; live URLs and passwords stay out of disk and logs.
- **Parsers never throw on bad input.** They skip what they cannot parse and add a warning.
- **Scanned projects are untrusted.** Escape their text in HTML (the page renders via `textContent`); never hand it to a shell.
- **Cross-platform.** Linux, macOS and Windows all matter: reach for `node:path` and keep stored paths slash-separated.
- **No shells.** Programs start via `spawn`/`execFile` with argument arrays, never through a shell.
- **Written from scratch.** No code copied from other projects.

## Maintaining

### Branches and commits

- `stable` stays releasable.
- Branch names say what they are: `fix/short-name`, `feat/short-name`, `docs/…`, `chore/…`.
- Commits open with a short imperative summary; the body explains why.

### Versions and the changelog

- Versions follow [semver](https://semver.org): before 1.0, patch (0.1.x) means fixes and small improvements, minor (0.x.0) means features.
- Users get an update only when the version changes, so ship fixes promptly instead of letting them sit on `stable`.
- Anything users will notice earns a `CHANGELOG.md` line under `## Unreleased`, worded plainly.
- The version lives in five places that must agree: `package.json`, `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json` (the Claude marketplace), `.codex-plugin/plugin.json` and `DBPLAN_VERSION` in `skills/dbplan/scripts/lib/plan.mjs`; the README badge matches too. The badge is the file `docs/images/badges/version-X.Y.Z.svg`: rename it and edit its text when the version changes. `tests/docs.test.mjs` fails when any differ.

### Releasing

1. Merge `dev` into `stable` and run the suite:
   ```bash
   npm test
   ```
2. Raise the version in the five places listed above, including the Claude marketplace, plus the README badge.
3. Turn `## Unreleased` into `## X.Y.Z (YYYY-MM-DD)` in `CHANGELOG.md`.
4. Commit, push `stable`, and tag the release.
5. Create the GitHub release from the tag; its notes are that version's changelog section.

### Issues and pull requests

- Describe the shape of a problem when reporting; never ask for private code, secrets or shots of a private map.
- Credit contributors in the changelog and release notes, and thank them.
- Report security problems via [SECURITY.md](../SECURITY.md) privately; keep them out of public issues until a fix ships.
