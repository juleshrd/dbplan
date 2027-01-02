# Contract

The shapes and function signatures every part of dbplan agrees on.

## Layout

```
.claude-plugin/ .codex-plugin/ .agents/plugins/   plugin manifests
skills/dbplan/
  SKILL.md                     what the AI follows
  references/                  notes-format.md, writing-guide.md
  scripts/                     scan.mjs build.mjs describe.mjs recent.mjs live.mjs open.mjs status.mjs report.mjs
  scripts/lib/
    sql-tokens.mjs             SQL tokenizer
    sql-schema.mjs             applies DDL to a schema
    prisma.mjs drizzle.mjs     ORM schema readers
    model.mjs                  empty schema, ids, merge, normalise
    files.mjs                  walks the project, finds schema sources
    usage.mjs                  which code reads/writes which table
    health.mjs                 checks
    live.mjs                   reads structure from a real database
    drift.mjs                  code schema vs live schema
    changes.mjs                what changed since the last map / in git
    plan.mjs                   schema + notes -> plan.json
    report.mjs                 read-only Git migration reports
  assets/
    viewer.html viewer.css viewer.js   the map page (template)
    viewer-tables.css viewer-tables.js   the Tables catalog
    serve.mjs                  local server: page, live reload, Ask
    query.mjs                  look things up in plan.json from a terminal
    vendor/                    elkjs, fonts
tests/  tests/fixtures/  demo/ (Brewline sample project)  docs/
```

## What dbplan writes in a project: `dbplan/`

| File | Written by | Content |
|---|---|---|
| `.gitignore` | scan, status --prepare, build | `*` |
| `.cache/schema.json` | scan, status --prepare | Schema (below) |
| `.cache/preview-schema.json` | build | Schema captured by the same build as `plan.json`, used for migration preview |
| `.cache/live.json` | live | Schema from the real database, `source: "live"` |
| `.cache/previous.json` | build | schema of the previous build, for changes |
| `.cache/worksheet.md` | describe, status --prepare | facts for tables and columns still needing descriptions |
| `notes.json` | describe, status --prepare, then the AI | names, descriptions, areas, journeys (below) |
| `recent.json` | the AI | recent work (below) |
| `plan.json` | build | everything the page needs |
| `index.html` | build | self-contained page |
| `serve.mjs`, `query.mjs` | build | copies of the assets |

## Schema

Table ids: the bare lower-case name when the SQL schema is `public`, `main`, `dbo` or absent, else `schema.name` (`auth.users`). Names keep the case the database would use: unquoted Postgres identifiers fold to lower case, quoted ones and MySQL/SQLite ones keep theirs. Arrays keep source order.

```js
{
  version: 1,
  dialect: "postgres" | "mysql" | "sqlite",
  source: "code" | "live",
  sources: [{ file: "supabase/migrations/001_init.sql", kind: "sql" | "prisma" | "drizzle" }],
  tables: [{
    id: "orders", schema: "public", name: "orders",
    kind: "table" | "view" | "materialized_view",
    external: false,            // true: referenced but not defined here, e.g. auth.users
    comment: null | "…",
    columns: [{
      name: "id", type: "uuid", nullable: false,
      default: null | "gen_random_uuid()",   // raw text
      primaryKey: true, unique: false, generated: false,
      enum: null | "order_status",           // enum id
      comment: null
    }],
    primaryKey: ["id"],
    foreignKeys: [{ name: null, columns: ["customer_id"], refTable: "customers", refColumns: ["id"], onDelete: null | "cascade" | "set null" | "restrict" | "no action" | "set default", onUpdate: null }],
    uniques: [{ name: null, columns: ["email"] }],
    indexes: [{ name: "orders_customer_idx", columns: ["customer_id"], unique: false, where: null, method: null }],
    checks: [{ name: null, expression: "total >= 0" }],
    rls: { enabled: false, forced: false, unknown: [{ file, line, field: "enabled" | "forced" }] }, // unknown is optional
    policies: [{ name: "…", command: "all|select|insert|update|delete", permissive: true, roles: ["public"], using: null | "…", check: null | "…", file: "…", line: 1 }],
    triggers: [{ name: "…", timing: "before", events: ["insert"], function: "touch_updated_at" }],
    definition: null | "select …",           // views only
    dependsOn: ["orders"],                    // views only: table ids read
    options: null | { security_invoker: true }, // views only: WITH (security_invoker=on)
    partitions: 0,                            // tables only: PARTITION OF / ATTACH PARTITION children
    stats: null | { rows: 1200, bytes: 98304 },  // live only, estimates
    file: "supabase/migrations/001_init.sql", line: 12
  }],
  enums: [{ id: "order_status", name: "order_status", values: ["pending", "paid"], file, line }],
  functions: [{ id: "touch_updated_at", name, language: "plpgsql", securityDefiner: false, searchPathSet: false, returns: "trigger", tables: ["orders"], file, line }],
  usage: [{ table: "orders", file: "src/checkout.ts", line: 42, op: "read" | "write" | "delete", how: "sql|supabase|prisma|drizzle|knex", columns: [] }],
  codeHints: null | { hashesPasswords: boolean, authLibrary: boolean },  // scan: what the code suggests about hashing and auth libraries
  warnings: [{ file, line, message }]
}
```

A single-column foreign key, unique or primary key written inline goes into the table-level arrays too. `column.unique` is true for a single-column unique constraint or a full (non-partial) unique index. `functions[].tables` holds only ids of tables in the schema; words that are not tables are dropped at finalize. `codeHints.hashesPasswords` is true when the code imports a hashing library or an auth library that hashes (bcrypt, bcryptjs, argon2, @node-rs/*, scrypt, pbkdf2, passlib, werkzeug.security, password_hash(, better-auth, next-auth with a hash call, Supabase auth, django); `codeHints.authLibrary` is true when the code imports an auth library (better-auth, next-auth/@auth, Supabase auth, django, lucia).

## Functions

```js
// model.mjs
emptySchema(dialect)
tableId(schema, name)
findTable(schema, id)                    // case-insensitive fallback
finalize(schema)                         // adds external tables for unknown refs, fills refColumns from the target's primary key (["id"] for external tables), sets column flags, removes duplicates
ensureExternal(schema, refId, referrer, index?) // the table a ref points at, or a new external stub for it
createTableRefIndex(tables)             // operation-local lookup with the same precedence as findTable
resolveTableRef(schema, ref)             // the table a written ref (id, name, schema.name) points at, or null
mergeSchemas(primary, others)            // primary wins; others fill in only missing tables, policies, indexes, comments
// sql-tokens.mjs
tokenize(sql, dialect)                   // [{ type: "word|quoted|string|number|punct|param", value, raw, start, end, line }]; comments dropped, dollar quotes are one string token
splitStatements(sql, dialect)            // [{ text, tokens, line }]
// sql-schema.mjs
applySql(schema, sql, { file, dialect }) // mutates and returns schema; statements apply in order: create, alter, drop, rename…
createSqlReader(schema, dialect)         // returns (sql, file) => void; applies inputs in order to the same schema
detectDialect(sqlTexts)                  // "postgres" | "mysql" | "sqlite"
// prisma.mjs / drizzle.mjs
parsePrisma(files)                       // files: [{ file, text }] -> Schema (dialect from datasource)
parseDrizzle(files)                      // -> Schema
// scan.mjs
runScan(root, options)                   // scans and writes schema.json when tables exist; returns { schema, written, codeFiles }
// describe.mjs
runDescribe(root, schema)                // writes notes.json + worksheet from the supplied in-memory schema; returns CLI feedback
// files.mjs
listFiles(root)                          // git ls-files when possible, else a walk; skips node_modules, dist, build, .git, vendor, dbplan/
findSources(root, files)                 // { sql: [ordered files], prisma: [...], drizzle: [...], notes: ["…"] }
readSchema(root, options)                // Schema without usage
ormUsageMaps(root, schema)               // { prismaModels, prismaRelations, drizzleTables, drizzleRelations } for the source kind in schema.sources
// usage.mjs
findUsage(schema, files, options)        // files: [{ file, text }], options: { prismaModels, prismaRelations, drizzleTables, drizzleRelations } -> usage[]
drizzleRelationMap(files, drizzleTables) // Map of "sourceVar.field" -> { table, var } from relations() calls
// health.mjs
checkHealth(schema, { codeScanned })     // Finding[]
// live.mjs
readLive(url, { schemas })               // Promise<Schema>
// drift.mjs
compareSchemas(code, live)               // Drift[]
// changes.mjs
diffSchemas(before, after)               // [{ table, change: "new|changed|removed", details: ["Added column refunded_at"] }]
// plan.mjs
makePlan(schema, { notes, recent, health, drift, changes, meta })
```

Finding: `{ id, check, severity: "high|medium|low", title, detail, table: id | null, tables: [ids], columns: [], file, line, fix: "ready-to-paste request for the AI" }`. `id` is stable between runs (`check:table:columns`). `tables` lists every table a combined finding concerns (first 8 and "and N more" in the text, all in `fix`); `table` stays the first. Combined findings (one for a whole database, or more than 5 findings of the same check at medium or low merged into one) use the id `check:many:`. High findings are never merged.
Drift: `{ id, kind: "missing-in-db|missing-in-code|column-missing-in-db|column-missing-in-code|type-differs|nullable-differs|index-missing-in-db|rls-differs|policy-missing-in-db|policy-missing-in-code|policy-differs", table, column, title, detail }`.

## First-map preparation

`node skills/dbplan/scripts/status.mjs <root> --prepare` checks for `dbplan/plan.json`. When it is missing, the same process runs status, `runScan`, and `runDescribe`, passing the in-memory schema directly to `runDescribe`. It writes the same schema, notes, and worksheet as the standalone commands and preserves authored notes. No schema means a nonzero exit with actionable diagnostics and no notes write. When the plan exists, the command only reports status and writes nothing, including when the schema changed; the existing `build.mjs --refresh` and standalone describe update path still applies. Omitting `--prepare` leaves status unchanged.

## notes.json (written by the AI)

```js
{
  project: { name: "Brewline", summary: "…" },
  audience: "everyone" | "developers",
  areas: [{ id: "sales", name: "Orders and payments", summary: "…", tables: ["orders", "order_items"] }],   // each table in exactly one
  tables: { "orders": { name: "Customer orders", summary: "One row for each time someone checks out.", columns: { "customer_id": "Who placed the order" } } },
  relations: { "orders.customer_id": "placed by" },
  journeys: [{ id: "checkout", name: "Someone buys coffee", summary: "…", steps: [{ table: "orders", title: "…", note: "…", action: "read|write|delete" }] }],
  tour: [{ table: "customers", title: "…", note: "…" }]
}
```

## recent.json (written by the AI)

`{ tasks: [{ title, request, summary, items: [{ table: "orders", change: "new|changed", note: "…", columns: ["refunded_at"] }] }] }`

## plan.json (what the page reads)

```js
{
  version: 1,
  meta: { project, summary, audience, dialect, builtAt, engine: "claude|codex|vibe|null", sources: [...], live: null | { readAt }, root: "/abs/path", dbplanVersion },
  areas: [{ id, name, summary, tables: [ids] }],       // tables without an area go to { id: "other", name: "Everything else" }
  tables: [{ ...schema table, label, summary, area, columns: [{ ...column, description, foreignKey: null | { table, column } }], usedBy: [{ file, line, op, how }], health: [finding ids], recent: null | { change, note, columns } }],
  relations: [{ id: "orders.customer_id", from: "orders", fromColumns: [], to: "customers", toColumns: [], label: "placed by", kind: "many-to-one" | "one-to-one", optional: false, onDelete, inferred: false }],
  // a view gets relations of kind "reads" to each table in dependsOn
  enums, functions, journeys, tour,
  health: [Finding], checks: [{ id, name, ran: true, found: 0, note: null }],
  drift: [Drift], recent: { tasks }, changes: [...], warnings: [...],
  coverage: { tables: { described: 0, total: 0 }, columns: { described: 0, total: 0 } }
}
```

`inferred: true` marks a likely link with no foreign key: a column `customer_id`/`customerId` whose type matches the primary key of the one table named `customer`/`customers`. Shown dashed.

## The page

`build.mjs` fills `viewer.html`: `/*__CSS__*/`, `/*__ELK__*/`, `/*__APP__*/` and `__PLAN_JSON__` (inside `<script type="application/json" id="plan">`, with `<` written as `\u003c`), fonts as data URIs in place of `__FONT_name__`, and `__CSP__` with a policy that allows only the page's own scripts by SHA-256 hash and connections to `'self'`. Catalog styles are appended to the inline styles, and catalog code fills `/*__TABLES__*/` inside the viewer script before hashing. No additional runtime assets are requested.

## Server API (`serve.mjs`)

Listens on `127.0.0.1` only, port 4388 or the next free one. Checks the Host header. Every `/api` request needs the header `x-dbplan-token`, given to the page as `<meta name="dbplan-token">`.

- `GET /` the page
- `GET /api/status` → `{ ask: true, engine: "claude" | "codex" | "vibe" | null, builtAt }`
- `GET /api/events?token=…` server-sent events: `reload` when `index.html` changes
- `POST /api/preview` `{ sql }` → `{ changes: [{ table, change, details, columns: [{ before: null | { name, type }, after: null | { name, type } }], dependencies: [{ kind, name }], usage: [{ file, line, op }] }], warnings: [], partial: boolean }`. `columns` contains only changed columns (all columns for a removed table), matched by exact case-preserving name; snapshots contain no defaults or extra SQL. The JSON body is limited to 64 KiB. Preview reads `.cache/preview-schema.json` from the last build, never the independently updated `.cache/schema.json`. Responses have `Cache-Control: no-store`. Invalid JSON or a missing `sql` gives 400, an oversized body gives 413, and a missing preview runtime or build baseline gives 503.
- `POST /api/ask` `{ question, history: [{ question, answer }] }` → server-sent events: `progress` `{ text }`, then `answer` `{ answer: "markdown", tables: [{ id, note }], steps: [{ table, note }] }`, or `error` `{ message }`
