# Reading the live database

dbplan can read the structure of your real database and show the **drift** against the code: tables, columns, types, indexes, row level security, FORCE ROW LEVEL SECURITY and PostgreSQL policies that the two disagree on. This is **opt-in**: it only happens when you explicitly ask. It is **strictly read-only** and **never reads row data**.

## What it needs

- The **`psql`**, **`mysql`** (or **`mariadb`**) or **`sqlite3`** client program already on your machine. For SQLite, `node:sqlite` (Node 22+) is used as a fallback when `sqlite3` is not installed. On Windows the clients are found on `PATH` as `.exe` files; an npm-installed client works too, because its `.cmd` shim is read and the script it starts is run directly, never through a shell.
- The **database address**: in an environment variable (default `DATABASE_URL`, or another name with `--url-env`), in `.env.local` or `.env` in the project root, or passed directly with `--url`.

Install the client tools if they are missing:

- Ubuntu: `sudo apt install postgresql-client` (Postgres), `sudo apt install mariadb-client` (MySQL), `sudo apt install sqlite3` (SQLite)
- macOS: `brew install libpq` (Postgres), `brew install mariadb` (MySQL), `brew install sqlite3` (SQLite)

## How to read it

Ask your AI:

> Compare the map with my real database.

Or run it yourself:

```bash
node skills/dbplan/scripts/live.mjs . --url-env DATABASE_URL
```

The script reads the structure into `dbplan/.cache/live.json`. Then rebuild the map to show the drift:

```bash
node skills/dbplan/scripts/build.mjs .
```

To stop comparing (remove the remembered live schema):

```bash
node skills/dbplan/scripts/live.mjs . --forget
```

## What is read

**PostgreSQL:** tables, views and materialized views (with row estimates and size), columns with types, defaults and comments, primary keys, unique and check constraints, foreign keys with their delete/update rules, indexes, row level security flags (including FORCE), policies with their commands, roles, `USING` and `WITH CHECK` expressions, triggers, functions (with `SECURITY DEFINER` and `search_path`), and enums. Partition children are counted on their parent, not listed as tables. The Supabase internal schemas (`auth`, `storage`, `realtime`, `vault`, `extensions`, `graphql`, `pgsodium`, `net`, `pgbouncer`, `supabase_*`) are skipped by default.

**MySQL:** tables and views, columns with types and comments, indexes and primary keys from `information_schema.STATISTICS`, foreign keys with their rules, triggers, view definitions (with `SECURITY TYPE`), and routines. Enum columns become enums.

**SQLite:** everything in `sqlite_master` (tables, indexes, triggers, views), applied through the same SQL parser the scan uses.

Row data is **never** read. For Postgres the session is opened with `default_transaction_read_only=on` and a statement timeout; for MySQL every query runs inside `START TRANSACTION READ ONLY`; for SQLite the file is opened read-only.

## What is never stored or printed

- The **database URL** and its **password** are never written to disk or printed. The password travels in the child process's environment (`PGPASSWORD`, `MYSQL_PWD`), never in command-line arguments.
- Error messages have the password replaced with `***` if it would appear.
- Only the redacted host and database name are shown (for example `postgres://db.example.com:5432/shop`).

## What the drift report shows

`build.mjs` compares the code schema with the live schema and reports:

| Kind | Meaning |
|---|---|
| `missing-in-db` | the code creates a table the database doesn't have |
| `missing-in-code` | the database has a table the code doesn't create |
| `column-missing-in-db` | the code has a column the database doesn't |
| `column-missing-in-code` | the database has a column the code doesn't |
| `type-differs` | a column has a different type on each side (after alias normalization) |
| `nullable-differs` | a column allows NULL on one side only |
| `index-missing-in-db` | the code has an index, unique constraint or primary key the database doesn't |
| `rls-differs` | row level security or FORCE ROW LEVEL SECURITY differs |
| `policy-missing-in-db` | the code has a PostgreSQL policy the database does not |
| `policy-missing-in-code` | the database has a PostgreSQL policy the code does not |
| `policy-differs` | a policy with the same name has a different definition |

Tables in schemas the live read never looked at (the Supabase internal schemas, or schemas excluded by an explicit list) are never reported as missing. Partition children are not reported as missing tables. RLS and policy comparisons are limited to the same read scope, and external or bookkeeping tables are excluded.

For PostgreSQL, policies are matched by exact, case-sensitive name on tables present on both sides. Both readers fold unquoted names, while quoted names that differ only by case stay distinct. The comparison covers command, permissive or restrictive behavior, roles as a set, `USING` and `WITH CHECK`. Role order, redundant outer parentheses and whitespace outside literals do not create drift. Literal contents stay significant. Details label `Code` and `Live database` and keep both policy definitions readable. Comparing the cached schemas does not issue another database query.

When the code reader is unsure about `enabled` or `forced`, `rls.unknown` records the field with its file and line. Drift skips only the uncertain comparison. A field of `unknown` skips both, while known policies are still compared.

## Honest limits

- **Postgres live reading has been tested against a real PostgreSQL 19 server.** The test in `tests/health-regressions.test.mjs` runs against it when the environment variable `DBPLAN_TEST_PG` holds a connection URL (see [Developing dbplan](development.md#testing-against-a-real-postgres-server)); without that variable the Postgres tests use canned catalog data. The SQL queries are written for current Postgres versions; very old versions may answer differently.
- **SQLite is read for real in the tests**: `tests/live.test.mjs` creates a real database file and reads it, through the `sqlite3` client when it is installed and through `node:sqlite` otherwise (a machine with neither skips that one test, with the reason printed). SQLite reads the file's schema, which is always current; there is no server to drift from.
- **MySQL live reading has only been tested against a stand-in client, not a real server.** The queries are standard `information_schema` queries, but they have not been run against a live MySQL or MariaDB instance in the test suite.
- The read is a **point in time**. If the database changes after the read, rebuild with a fresh `live.mjs` run.
- Policy comparison needs policy metadata on both sides. An older or partial cache without that metadata is not treated as an empty policy list. Expression comparison is deliberately cautious: after the normalizations above, casts, qualification or rewritten SQL can still be reported even when a database expert would consider them equivalent.
