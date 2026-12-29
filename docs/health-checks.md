# Health checks

The health check is an automatic first pass over the schema. It catches common risky shapes and says where they are. **It is not a security audit**: it can't judge your business rules, and a clean result doesn't mean the database is safe. Treat every finding as a question to answer, not a verdict.

Each finding has a severity (**high**, **medium** or **low**), a title, a detail sentence, the file and line where the shape was found, and a **fix**: a ready-to-paste request for your AI that asks for a new migration file (never an edit of an existing one). When the schema comes from Prisma or Drizzle, the fix asks for a schema change and a generated migration instead.

More than 5 findings of the same check at medium or low severity are merged into one finding that lists the tables. High findings are never merged.

Some checks only run in certain conditions. When a check stays silent, the Health panel says why under **What was checked**.

## The checks

### `rls-off`: Row level security is off

- **What:** a table in the `public` schema of a Postgres database that looks like Supabase, with row level security neither enabled nor forced.
- **Why it matters:** anyone holding the project's public key can read and change every row through the API.
- **Severity:** high.
- **Stays silent when:** the database is not Postgres, doesn't look like Supabase (no policies, no `auth` schema, no references to `auth.*`), or the table already has RLS on.
- **Fix:** switch row level security on and add policies that say who may read and change which rows.

### `policy-open-write`: Write policies open to everyone

- **What:** a permissive policy for `insert`, `update`, `delete` or `all` whose condition is literally `true` (allowing wrapping parens and a `::boolean` cast), open to the `public`, `anon` or `authenticated` role.
- **Why it matters:** anyone the policy lets in can add, change or delete rows with no condition on which rows.
- **Severity:** high when visitors who are not signed in can write; medium when only signed-in users can; low for an insert-only policy open to visitors (often right for contact forms, but worth checking).
- **Stays silent when:** the policy has a real `using` condition, is restrictive (`permissive: false`), or targets a role outside `public`/`anon`/`authenticated`.
- **Fix:** replace the open policy with one that checks the row belongs to the caller.

### `policy-loose-check`: Update policies that let a row change hands

- **What:** an `update` or `all` policy with a real `using` condition that compares the caller's identity (`auth.uid()`, `current_user`, …) with a column of the table, but `with check (true)`.
- **Why it matters:** the caller may reach only their own rows, yet nothing stops them changing the owner column, so they can hand their row to somebody else.
- **Severity:** low.
- **Stays silent when:** the policy has no real `using` condition, no `with check (true)`, or the `using` doesn't compare an owner column.
- **Fix:** add a `with check` condition that keeps the row with its owner.

### `policy-open-read`: Read policies open on personal data

- **What:** a `select` or `all` policy with `using (true)` open to `anon` or `public`, on a table that has columns whose names look personal (`email`, `phone`, `address`, `birth`, `token`, …).
- **Why it matters:** anyone holding the public key could read personal data.
- **Severity:** medium.
- **Stays silent when:** the table has no personal-looking columns, or the read policy has a real condition or targets a narrower role.
- **Fix:** restrict the read policy so people only read their own rows.

### `rls-no-policy`: Row level security on without policies

- **What:** a table with RLS enabled or forced but no policies at all.
- **Why it matters:** no role can read or change rows through the API. That is fine when only the server uses the table, but worth confirming.
- **Severity:** low.
- **Stays silent when:** the table has at least one policy, or RLS is off (that's `rls-off` instead).
- **Fix:** add a policy that says who may read and change rows, or confirm that only the server uses this table.

### `plain-password`: Password columns that may hold plain text

- **What:** a text column named like a password (`password`, `passwd`, `pwd`) without a safe word (`hash`, `salt`, `encrypted`, …) in its name.
- **Why it matters:** if the column holds plain text, anyone who can read the database sees every user's password.
- **Severity:** medium.
- **Stays silent when:** the code imports a hashing library or an auth library that hashes (bcrypt, argon2, passlib, better-auth, Supabase auth, Django, werkzeug, and similar), which the scan records as a hint. A hint only ever silences this finding, never raises one.
- **Fix:** check that the code hashes passwords before writing them, and rename the column to something like `password_hash` if it holds a hash.

### `plain-secret`: Columns that look like secrets

- **What:** a column whose name looks like it holds an API key, token, card number or other secret (`secret`, `api_key`, `access_token`, `refresh_token`, `card_number`, `cvv`, `ssn`), without a safe word and not ending in `_id`.
- **Why it matters:** plain secrets leak through backups, logs and read replicas.
- **Severity:** medium, or low when the table is an auth library's own table (Auth.js, better-auth and friends) and the code imports that library.
- **Stays silent when:** the column name has a safe word (`hash`, `encrypted`, `expires`, …) or ends in `_id`.
- **Fix:** check how these columns are stored and move the secrets to encrypted storage or a secrets vault if they are held in plain text.

### `definer-view`: Views that bypass row level security

- **What:** a view in the `public` schema that reads tables which have RLS on, without `security_invoker` set.
- **Why it matters:** the view runs with its owner's rights, so the row policies of the tables it reads do not apply. Anyone holding the public key can read every row through the view.
- **Severity:** high.
- **Stays silent when:** the view sets `security_invoker`, reads no RLS-protected table, or its options are unknown (skipped rather than guessed).
- **Fix:** recreate the view with `security_invoker` so the row policies apply to the caller.

### `definer-function`: Functions that run with their owner's rights

- **What:** a `SECURITY DEFINER` function without a fixed `search_path`.
- **Why it matters:** a caller who can create objects in a schema on the search path could shadow a table or function the body uses and run SQL as the function's owner.
- **Severity:** medium.
- **Stays silent when:** the function sets a `search_path`, or is not `SECURITY DEFINER`.
- **Fix:** set a fixed `search_path` (for example `pg_catalog, public`).

### `no-primary-key`: Tables without a primary key

- **What:** a table with columns but no primary key.
- **Why it matters:** updates and deletes can hit the wrong row, duplicates are easy to create, and some tools refuse to work with the table.
- **Severity:** medium.
- **Stays silent when:** the table has a primary key or no columns.
- **Fix:** add a primary key.

### `fk-no-index`: Foreign keys without an index

- **What:** a foreign key whose columns are not the leading columns of any index, unique constraint or primary key (an expression index or a partial index doesn't count).
- **Why it matters:** every join or delete that uses the link scans the whole table.
- **Severity:** medium.
- **Stays silent when:** an index, unique constraint or primary key starts with the foreign key columns. Only runs on Postgres and SQLite (MySQL creates these indexes automatically).
- **Fix:** add an index on the foreign key columns.

### `unused-index`: Indexes that duplicate another index

- **What:** a non-unique, non-partial index whose columns are the leading columns of another index, unique constraint or primary key, with the same method and order.
- **Why it matters:** the database never needs it for lookups, so it only slows writes and takes space.
- **Severity:** low.
- **Stays silent when:** the index is unique, partial, or not a prefix of another index.
- **Fix:** drop the duplicate index.

### `money-float`: Money stored as a floating point number

- **What:** a column named like money (`price`, `amount`, `total`, `cost`, `balance`) with a float, real or double type.
- **Why it matters:** floating point rounds in binary, so sums come out wrong and totals can drift by cents.
- **Severity:** medium.
- **Stays silent when:** no column matches both the name and the type.
- **Fix:** change the money columns to an exact numeric type, converting the existing values carefully.

### `missing-foreign-key`: Likely links without a foreign key

- **What:** a column ending in `_id` (or `Id`) whose type matches the primary key of exactly one other table named after the column's prefix, with no foreign key declaring the link.
- **Why it matters:** without the constraint the database cannot check the link, so rows can point at nothing.
- **Severity:** low.
- **Stays silent when:** the column already has a foreign key, more than one table matches the name, or the types don't match.
- **Fix:** add a foreign key, after checking that existing rows match.

### `time-no-zone`: Timestamps without a time zone

- **What:** a `timestamp without time zone` column on Postgres. Prisma's default `DateTime` (which renders as `timestamp(3) without time zone`) is left alone; only an explicit different type is reported.
- **Why it matters:** a time stored without its zone shifts when a reader sits in another zone, and daylight saving changes can move it by an hour.
- **Severity:** low.
- **Stays silent when:** the database is not Postgres, or the column already has a time zone.
- **Fix:** change the timestamp columns to `timestamp with time zone`, deciding how existing values should be interpreted.

### `unused-table`: Tables nothing uses

- **What:** a table that no code reads or writes, no other table points at, and no view or function reads, while other tables are used.
- **Why it matters:** it may be left over from removed work.
- **Severity:** low.
- **Stays silent when:** the code was not scanned for usage, the table is a join table, an auth library's adapter table (when the code imports an auth library), pointed at by another table, read by a view or function, or no other table is used either.
- **Fix:** confirm that this table is really unused and drop it.

### `fk-type-mismatch`: Foreign keys whose types do not match

- **What:** a foreign key column whose normalized type differs from the column it references.
- **Why it matters:** the database can refuse the constraint or compare values of different types, which can silently miss rows.
- **Severity:** medium.
- **Stays silent when:** the types match after normalization (aliases like `int4` = `integer`, `varchar` = `character varying` are resolved), or the target table is external.
- **Fix:** make the foreign key columns the same type as the columns they reference.

### `wide-table`: Tables with many columns

- **What:** a table with more than 40 columns.
- **Why it matters:** wide tables are hard to read and often mean several concerns share one table.
- **Severity:** low.
- **Stays silent when:** the table has 40 or fewer columns.
- **Fix:** review the columns and split groups that belong together into their own tables.

## What the checks don't do

- They read the **schema**, not your data. Row data is never read.
- They can't judge whether a policy's condition is *correct*, only whether it is literally `true` or missing.
- They don't run against the live database unless you opt in (see [Reading the live database](live-database.md)).
- Code usage is **pattern matching**: a table used in a way the patterns don't recognise looks unused.
