// Regression tests from an independent review. Each test pins a bug the
// regular suites missed. Run with: node --test tests/sql-regressions.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { emptySchema, finalize, findTable, mergeSchemas } from '../skills/dbplan/scripts/lib/model.mjs';
import { applySql } from '../skills/dbplan/scripts/lib/sql-schema.mjs';
import { tokenize } from '../skills/dbplan/scripts/lib/sql-tokens.mjs';

function pg(sql, file = 'm.sql') {
  const schema = emptySchema('postgres');
  applySql(schema, sql, { file, dialect: 'postgres' });
  finalize(schema);
  return schema;
}

function my(sql, file = 'm.sql') {
  const schema = emptySchema('mysql');
  applySql(schema, sql, { file, dialect: 'mysql' });
  finalize(schema);
  return schema;
}

function lite(sql, file = 'm.sql') {
  const schema = emptySchema('sqlite');
  applySql(schema, sql, { file, dialect: 'sqlite' });
  finalize(schema);
  return schema;
}

function cols(schema, id) {
  const t = findTable(schema, id);
  return Object.fromEntries(t.columns.map((c) => [c.name, c]));
}

// ---------------------------------------------------------------------------
// 1. Postgres ALTER TABLE ADD COLUMN forms
// ---------------------------------------------------------------------------

test('review 1: ADD COLUMN IF NOT EXISTS reads the type as written, with the foreign key', () => {
  const schema = pg(`
CREATE TABLE orgs (id int PRIMARY KEY);
CREATE TABLE profiles (id int PRIMARY KEY);
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS org int REFERENCES orgs(id);
`);
  const c = cols(schema, 'profiles');
  assert.equal(c.org.name, 'org');
  assert.equal(c.org.type, 'int');
  const fks = findTable(schema, 'profiles').foreignKeys;
  assert.equal(fks.length, 1);
  assert.deepEqual(fks[0].columns, ['org']);
  assert.equal(fks[0].refTable, 'orgs');
  assert.deepEqual(fks[0].refColumns, ['id']);
  assert.deepEqual(schema.warnings, []);
});

test('review 1: every ADD/DROP form, several actions in one statement, IF NOT EXISTS is a no-op', () => {
  const schema = pg(`
CREATE TABLE orgs (id int PRIMARY KEY);
CREATE TABLE t (id int PRIMARY KEY, legacy text);
ALTER TABLE t ADD a int;
ALTER TABLE t ADD COLUMN b int;
ALTER TABLE t ADD COLUMN IF NOT EXISTS c int REFERENCES orgs(id);
ALTER TABLE t ADD COLUMN IF NOT EXISTS c int REFERENCES orgs(id);
ALTER TABLE t ADD COLUMN IF NOT EXISTS b int;
ALTER TABLE t ADD CONSTRAINT IF NOT EXISTS t_a_fkey FOREIGN KEY (a) REFERENCES orgs(id);
ALTER TABLE t DROP COLUMN IF EXISTS legacy CASCADE;
ALTER TABLE t ADD COLUMN d int, ADD COLUMN e int, DROP COLUMN IF EXISTS d CASCADE;
`);
  const t = findTable(schema, 't');
  assert.deepEqual(t.columns.map((c) => c.name), ['id', 'a', 'b', 'c', 'e']);
  assert.equal(cols(schema, 't').c.type, 'int');
  // the repeated IF NOT EXISTS add did not duplicate the foreign key
  const fkCols = t.foreignKeys.map((fk) => fk.columns[0]).sort();
  assert.deepEqual(fkCols, ['a', 'c']);
  assert.equal(t.foreignKeys.find((fk) => fk.columns[0] === 'a').name, 't_a_fkey');
  assert.deepEqual(schema.warnings, []);
});

// ---------------------------------------------------------------------------
// 2. MySQL ADD/MODIFY/CHANGE with FIRST/AFTER and multi-column ADD
// ---------------------------------------------------------------------------

test('review 2: mysql ADD COLUMN x varchar(9) FIRST keeps the type and moves the column', () => {
  const schema = my(`
CREATE TABLE o (id int PRIMARY KEY, a varchar(9), b int);
ALTER TABLE o ADD COLUMN x varchar(9) FIRST;
ALTER TABLE o ADD COLUMN y int AFTER id;
ALTER TABLE o MODIFY COLUMN a varchar(20) FIRST;
ALTER TABLE o CHANGE COLUMN b b2 bigint AFTER x;
ALTER TABLE o ADD COLUMN (p int, q int);
`);
  const t = findTable(schema, 'o');
  assert.deepEqual(t.columns.map((c) => c.name), ['a', 'x', 'b2', 'id', 'y', 'p', 'q']);
  const c = cols(schema, 'o');
  assert.equal(c.x.type, 'varchar(9)');
  assert.equal(c.a.type, 'varchar(20)');
  assert.equal(c.b2.type, 'bigint');
  assert.equal(c.y.type, 'int');
  assert.deepEqual(schema.warnings, []);
});

// ---------------------------------------------------------------------------
// 3. Views: security_invoker, CTEs, dependsOn order, columns, ALTER VIEW
// ---------------------------------------------------------------------------

test('review 3: CREATE OR REPLACE VIEW WITH (security_invoker) reads CTE body, deps in order, simple columns', () => {
  const schema = pg(`
CREATE TABLE teams (id int PRIMARY KEY, name text);
CREATE TABLE profiles (id int PRIMARY KEY, team_id int, full_name text);
CREATE OR REPLACE VIEW v WITH (security_invoker=on) AS
WITH x AS (SELECT * FROM teams)
SELECT p.id, p.full_name AS name, count(*) FROM profiles p JOIN x ON true;
`);
  const v = findTable(schema, 'v');
  assert.equal(v.kind, 'view');
  assert.deepEqual(v.options, { security_invoker: true });
  assert.deepEqual(v.dependsOn, ['teams', 'profiles']);
  assert.deepEqual(v.columns.map((c) => c.name), ['id', 'name']);
  assert.equal(v.columns[0].type, '');
  assert.equal(v.columns[1].type, '');
  assert.deepEqual(schema.warnings, []);
});

test('review 3: view options are null when none, ALTER VIEW SET works, column list, recursive, check option', () => {
  const schema = pg(`
CREATE TABLE teams (id int PRIMARY KEY, parent_id int, name text);
CREATE VIEW plain AS SELECT id FROM teams;
CREATE VIEW v (a, b) AS SELECT id, name FROM teams WITH CHECK OPTION;
ALTER VIEW v SET (security_invoker = on);
CREATE RECURSIVE VIEW r (id, parent_id) AS
  SELECT id, parent_id FROM teams WHERE parent_id IS NULL
  UNION ALL
  SELECT t.id, t.parent_id FROM teams t JOIN r ON t.parent_id = r.id;
`);
  assert.equal(findTable(schema, 'plain').options, null);
  const v = findTable(schema, 'v');
  assert.deepEqual(v.columns.map((c) => c.name), ['a', 'b']);
  assert.deepEqual(v.options, { security_invoker: true });
  assert.doesNotMatch(v.definition, /check option/i);
  const r = findTable(schema, 'r');
  assert.equal(r.kind, 'view');
  assert.deepEqual(r.columns.map((c) => c.name), ['id', 'parent_id']);
  assert.deepEqual(r.dependsOn, ['teams']); // the self reference is not a dependency
  assert.deepEqual(schema.warnings, []);
});

// ---------------------------------------------------------------------------
// 4. Function body tables
// ---------------------------------------------------------------------------

test('review 4: security definer function with SET search_path reads FROM/JOIN/INTO/UPDATE/DELETE targets, resolved in finalize', () => {
  const schema = pg(`
CREATE FUNCTION public.h() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  INSERT INTO public.profiles(id) VALUES (NEW.id);
  DELETE FROM public.old_profiles WHERE id = OLD.id;
  UPDATE public.teams SET seen = true;
  PERFORM 1 FROM public.profiles p JOIN public.orgs o ON o.id = p.id;
  RETURN NEW;
END
$fn$;
CREATE TABLE profiles (id int PRIMARY KEY);
CREATE TABLE old_profiles (id int PRIMARY KEY);
CREATE TABLE teams (id int PRIMARY KEY, seen boolean);
CREATE TABLE orgs (id int PRIMARY KEY);
`);
  const f = schema.functions[0];
  assert.equal(f.securityDefiner, true);
  assert.equal(f.searchPathSet, true);
  assert.deepEqual(f.tables, ['profiles', 'old_profiles', 'teams', 'orgs']);
  assert.deepEqual(schema.warnings, []);
});

test('review 4: language sql with BEGIN ATOMIC and quoted body strings; CTE names and variables excluded', () => {
  const schema = pg(`
CREATE TABLE profiles (id int PRIMARY KEY);
CREATE FUNCTION f1() RETURNS int LANGUAGE sql AS $f$ BEGIN ATOMIC SELECT id FROM profiles; END $f$;
CREATE FUNCTION f2() RETURNS int LANGUAGE sql AS 'SELECT id FROM profiles';
CREATE FUNCTION f3() RETURNS int LANGUAGE plpgsql AS $f$
DECLARE
  v_id int;
BEGIN
  SELECT id INTO v_id FROM profiles;
  WITH x AS (SELECT id FROM profiles) SELECT id FROM x;
  RETURN v_id;
END
$f$;
`);
  const byName = Object.fromEntries(schema.functions.map((f) => [f.name, f]));
  assert.deepEqual(byName.f1.tables, ['profiles']);
  assert.deepEqual(byName.f2.tables, ['profiles']);
  assert.deepEqual(byName.f3.tables, ['profiles']);
  assert.deepEqual(schema.warnings, []);
});

// ---------------------------------------------------------------------------
// 5. Triggers and foreign keys on tables not defined here
// ---------------------------------------------------------------------------

test('review 5: a trigger on auth.users makes the table external and carries the trigger, no warning', () => {
  const schema = pg(`
CREATE FUNCTION auth.touch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
CREATE TRIGGER on_auth_user AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION auth.touch();
`);
  const t = findTable(schema, 'auth.users');
  assert.ok(t);
  assert.equal(t.external, true);
  assert.deepEqual(t.triggers, [
    { name: 'on_auth_user', timing: 'after', events: ['insert'], function: 'touch' },
  ]);
  assert.deepEqual(schema.warnings, []);
});

test('review 5: a foreign key to an external table without columns gets refColumns ["id"]', () => {
  const schema = pg(`
CREATE TABLE profiles (id int PRIMARY KEY, user_id int REFERENCES auth.users);
`);
  const fk = findTable(schema, 'profiles').foreignKeys[0];
  assert.equal(fk.refTable, 'auth.users');
  assert.deepEqual(fk.refColumns, ['id']);
  assert.equal(findTable(schema, 'auth.users').external, true);
  assert.deepEqual(schema.warnings, []);
});

// ---------------------------------------------------------------------------
// 6. DO blocks
// ---------------------------------------------------------------------------

test('review 6: DO applies DDL inside IF and EXCEPTION handlers, CREATE TYPE included', () => {
  const schema = pg(`
CREATE TABLE teams (id int PRIMARY KEY);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE tablename = 'teams') THEN
    ALTER TABLE teams ADD COLUMN z int;
  END IF;
END $$;
DO $$ BEGIN
  ALTER TABLE teams ADD COLUMN IF NOT EXISTS z int;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  CREATE TYPE mood AS ENUM ('sad', 'ok', 'happy');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
`);
  const t = findTable(schema, 'teams');
  assert.deepEqual(t.columns.map((c) => c.name), ['id', 'z']);
  const mood = schema.enums.find((e) => e.id === 'mood');
  assert.ok(mood);
  assert.deepEqual(mood.values, ['sad', 'ok', 'happy']);
  assert.deepEqual(schema.warnings, []);
});

test('review 6: EXECUTE with a literal string is read, built strings give one warning', () => {
  const schema = pg(`
CREATE TABLE teams (id int PRIMARY KEY);
DO $$ BEGIN
  EXECUTE 'ALTER TABLE teams ADD COLUMN z int';
END $$;
DO $$ BEGIN
  EXECUTE format('ALTER TABLE %I ADD COLUMN y int', 'teams');
END $$;
`);
  const t = findTable(schema, 'teams');
  assert.deepEqual(t.columns.map((c) => c.name), ['id', 'z']);
  assert.equal(schema.warnings.length, 1);
  assert.match(schema.warnings[0].message, /execute|dynamic/i);
});

test('review 6: FOREACH over a literal array applies formatted ENABLE RLS to each table', () => {
  const schema = pg(`
CREATE TABLE users (id int PRIMARY KEY);
CREATE TABLE orders (id int PRIMARY KEY);
CREATE TABLE audit_log (id int PRIMARY KEY);
DO $do$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['users', 'orders'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_name);
  END LOOP;
END
$do$;
`);
  assert.equal(findTable(schema, 'users').rls.enabled, true);
  assert.equal(findTable(schema, 'orders').rls.enabled, true);
  assert.equal(findTable(schema, 'audit_log').rls.enabled, false);
  assert.equal(findTable(schema, 'users').rls.unknown, undefined);
  assert.deepEqual(schema.warnings, []);
});

test('review 6: dynamic RLS marks every candidate with its real source line and survives merge', () => {
  const schema = pg(`CREATE TABLE users (id int PRIMARY KEY);
CREATE TABLE orders (id int PRIMARY KEY);
DO $do$
DECLARE
  table_name text;
  table_names text[];
BEGIN
  FOREACH table_name IN ARRAY table_names LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_name);
  END LOOP;
END
$do$;`, 'dynamic_rls.sql');
  const unknown = [{ file: 'dynamic_rls.sql', line: 9, field: 'enabled' }];
  assert.deepEqual(findTable(schema, 'users').rls.unknown, unknown);
  assert.deepEqual(findTable(schema, 'orders').rls.unknown, unknown);
  assert.equal(findTable(schema, 'users').rls.enabled, false);
  assert.deepEqual(schema.warnings, [{
    file: 'dynamic_rls.sql',
    line: 9,
    message: 'DO block builds SQL with EXECUTE; the statement could not be read',
  }]);

  const primary = pg('CREATE TABLE users (id int PRIMARY KEY);', 'primary.sql');
  mergeSchemas(primary, [schema]);
  finalize(primary);
  assert.deepEqual(findTable(primary, 'users').rls.unknown, unknown);
});

test('review 6: an unrelated dynamic EXECUTE does not mark RLS uncertain', () => {
  const schema = pg(`
CREATE TABLE users (id int PRIMARY KEY);
CREATE TABLE orders (id int PRIMARY KEY);
DO $$ BEGIN
  EXECUTE format('ALTER TABLE %I ADD COLUMN note text', table_name);
END $$;
`);
  assert.equal(findTable(schema, 'users').rls.unknown, undefined);
  assert.equal(findTable(schema, 'orders').rls.unknown, undefined);
  assert.equal(findTable(schema, 'users').rls.enabled, false);
  assert.equal(findTable(schema, 'orders').rls.enabled, false);
  assert.equal(schema.warnings.length, 1);
});

test('review 6: a repeated loop variable keeps corresponding values paired', () => {
  const schema = pg(`
CREATE TABLE users.users (id int PRIMARY KEY);
CREATE TABLE orders.orders (id int PRIMARY KEY);
CREATE TABLE users.orders (id int PRIMARY KEY);
CREATE TABLE orders.users (id int PRIMARY KEY);
DO $do$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['users', 'orders'] LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', table_name, table_name);
  END LOOP;
END
$do$;
`);
  assert.equal(findTable(schema, 'users.users').rls.enabled, true);
  assert.equal(findTable(schema, 'orders.orders').rls.enabled, true);
  assert.equal(findTable(schema, 'users.orders').rls.enabled, false);
  assert.equal(findTable(schema, 'orders.users').rls.enabled, false);
  assert.deepEqual(schema.warnings, []);
});

test('review 6: more than 100 formatted RLS candidates stay dynamic and uncertain', () => {
  const names = ['users', 'orders', ...Array.from({ length: 99 }, (_, i) => `t${i}`)];
  const sql = [
    'CREATE TABLE users (id int PRIMARY KEY);',
    'CREATE TABLE orders (id int PRIMARY KEY);',
    'DO $do$ BEGIN',
    '  FOREACH table_name IN ARRAY ARRAY[' + names.map((name) => `'${name}'`).join(', ') + '] LOOP',
    `    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);`,
    '  END LOOP;',
    'END',
    '$do$;',
  ].join('\n');
  const schema = pg(sql, 'many.sql');
  const unknown = [{ file: 'many.sql', line: 5, field: 'enabled' }];
  assert.equal(findTable(schema, 'users').rls.enabled, false);
  assert.equal(findTable(schema, 'orders').rls.enabled, false);
  assert.deepEqual(findTable(schema, 'users').rls.unknown, unknown);
  assert.deepEqual(findTable(schema, 'orders').rls.unknown, unknown);
  assert.deepEqual(schema.warnings, [{
    file: 'many.sql',
    line: 5,
    message: 'DO block builds SQL with EXECUTE; the statement could not be read',
  }]);
});

// ---------------------------------------------------------------------------
// 7. Partitions
// ---------------------------------------------------------------------------

test('review 7: PARTITION OF and ATTACH PARTITION count on the parent, no child tables', () => {
  const schema = pg(`
CREATE TABLE events (id int PRIMARY KEY, happened date) PARTITION BY RANGE (happened);
CREATE TABLE events_2024 PARTITION OF events FOR VALUES FROM ('2024-01-01') TO ('2025-01-01');
CREATE TABLE events_2025 (LIKE events INCLUDING ALL);
ALTER TABLE events ATTACH PARTITION events_2025 FOR VALUES FROM ('2025-01-01') TO ('2026-01-01');
ALTER TABLE events DETACH PARTITION events_2024;
`);
  assert.equal(findTable(schema, 'events_2024'), null);
  assert.equal(findTable(schema, 'events_2025'), null);
  const parent = findTable(schema, 'events');
  assert.ok(parent);
  assert.equal(parent.partitions, 1); // 2 attached, 1 detached
  assert.deepEqual(schema.warnings, []);
});

// ---------------------------------------------------------------------------
// 8. Defaults: NULL and auto increment
// ---------------------------------------------------------------------------

test('review 8: mysql DEFAULT NULL is null and auto_increment is a default, not generated', () => {
  const schema = my(`
CREATE TABLE t (id int NOT NULL AUTO_INCREMENT, a varchar(10) DEFAULT NULL, b int DEFAULT 5, PRIMARY KEY (id));
`);
  const c = cols(schema, 't');
  assert.equal(c.id.default, 'auto_increment');
  assert.equal(c.id.generated, false);
  assert.equal(c.a.default, null);
  assert.equal(c.b.default, '5');
  assert.deepEqual(schema.warnings, []);
});

test('review 8: sqlite AUTOINCREMENT is not generated and DEFAULT NULL is null', () => {
  const schema = lite('CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT DEFAULT NULL);');
  const c = cols(schema, 't');
  assert.equal(c.id.generated, false);
  assert.equal(c.id.default, null);
  assert.equal(c.name.default, null);
  assert.deepEqual(schema.warnings, []);
});

test('review 8: postgres DEFAULT NULL is null too', () => {
  const schema = pg("CREATE TABLE t (id int PRIMARY KEY, a text DEFAULT NULL, b text DEFAULT 'x');");
  assert.equal(cols(schema, 't').a.default, null);
  assert.equal(cols(schema, 't').b.default, "'x'");
  assert.deepEqual(schema.warnings, []);
});

// ---------------------------------------------------------------------------
// 9. Behave like the database: duplicates, renames, drop and recreate
// ---------------------------------------------------------------------------

test('review 9: the same constraint twice warns and keeps the first', () => {
  const schema = pg(`
CREATE TABLE t (id int PRIMARY KEY, email text);
ALTER TABLE t ADD CONSTRAINT t_email_key UNIQUE (email);
ALTER TABLE t ADD CONSTRAINT t_email_key UNIQUE (email);
`);
  assert.equal(findTable(schema, 't').uniques.length, 1);
  assert.equal(schema.warnings.length, 1);
  assert.match(schema.warnings[0].message, /already exists/);
});

test('review 9: an unnamed constraint clashes with a later ADD using its default name', () => {
  const schema = pg(`
CREATE TABLE t (id int PRIMARY KEY, email text UNIQUE);
ALTER TABLE t ADD CONSTRAINT t_email_key UNIQUE (email);
`);
  assert.equal(findTable(schema, 't').uniques.length, 1);
  assert.equal(schema.warnings.length, 1);
  assert.match(schema.warnings[0].message, /already exists/);
});

test('review 9: ADD CONSTRAINT IF NOT EXISTS skips silently when the constraint exists', () => {
  const schema = pg(`
CREATE TABLE t (id int PRIMARY KEY, email text UNIQUE);
ALTER TABLE t ADD CONSTRAINT IF NOT EXISTS t_email_key UNIQUE (email);
`);
  assert.equal(findTable(schema, 't').uniques.length, 1);
  assert.deepEqual(schema.warnings, []);
});

test('review 9: rename to an existing name is refused with a warning', () => {
  const schema = pg(`
CREATE TABLE t (id int PRIMARY KEY, a int, b int);
ALTER TABLE t RENAME COLUMN a TO b;
`);
  const t = findTable(schema, 't');
  assert.deepEqual(t.columns.map((c) => c.name), ['id', 'a', 'b']);
  assert.equal(schema.warnings.length, 1);
  assert.match(schema.warnings[0].message, /cannot rename/);

  const schema2 = pg(`
CREATE TABLE t (id int PRIMARY KEY, a int UNIQUE, b int UNIQUE);
ALTER TABLE t RENAME CONSTRAINT t_a_key TO t_b_key;
`);
  assert.deepEqual(findTable(schema2, 't').uniques.map((u) => u.name), [null, null]);
  assert.equal(schema2.warnings.length, 1);
  assert.match(schema2.warnings[0].message, /cannot rename/);
});

test('review 9: a table created again after DROP, without IF NOT EXISTS, is a fresh table', () => {
  const schema = pg(`
CREATE TABLE t (id int PRIMARY KEY, a text);
DROP TABLE t;
CREATE TABLE t (id int PRIMARY KEY, b text);
`);
  const t = findTable(schema, 't');
  assert.deepEqual(t.columns.map((c) => c.name), ['id', 'b']);
  assert.deepEqual(schema.warnings, []);
});

// ---------------------------------------------------------------------------
// 10. Temporary tables are left out
// ---------------------------------------------------------------------------

test('review 10: CREATE TABLE AS, SELECT INTO and CREATE TEMP TABLE leave no table behind', () => {
  const schema = pg(`
CREATE TABLE base (id int PRIMARY KEY);
CREATE TABLE x AS SELECT id FROM base;
SELECT id INTO y FROM base;
CREATE TEMP TABLE scratch (id int);
CREATE TEMPORARY TABLE IF NOT EXISTS scratch2 (id int);
`);
  assert.equal(findTable(schema, 'x'), null);
  assert.equal(findTable(schema, 'y'), null);
  assert.equal(findTable(schema, 'scratch'), null);
  assert.equal(findTable(schema, 'scratch2'), null);
  assert.ok(findTable(schema, 'base'));
  assert.deepEqual(schema.warnings, []);
});

// ---------------------------------------------------------------------------
// 11. LIKE and INHERITS copy columns
// ---------------------------------------------------------------------------

test('review 11: LIKE INCLUDING ALL and INHERITS copy the parent columns', () => {
  const schema = pg(`
CREATE TABLE b (id int PRIMARY KEY, name text NOT NULL DEFAULT 'x');
CREATE TABLE a (LIKE b INCLUDING ALL);
CREATE TABLE c (extra text) INHERITS (b);
`);
  assert.deepEqual(findTable(schema, 'a').columns.map((c) => c.name), ['id', 'name']);
  assert.deepEqual(findTable(schema, 'c').columns.map((c) => c.name), ['id', 'name', 'extra']);
  assert.deepEqual(schema.warnings, []);
});

// ---------------------------------------------------------------------------
// 12. Postgres default constraint names are recognised
// ---------------------------------------------------------------------------

test('review 12: DROP CONSTRAINT recognises table_column_fkey, _key, _check and _pkey', () => {
  const schema = pg(`
CREATE TABLE orders (id int PRIMARY KEY, customer_id int REFERENCES customers(id), email text UNIQUE, total int CHECK (total >= 0));
CREATE TABLE customers (id int PRIMARY KEY);
ALTER TABLE orders DROP CONSTRAINT orders_customer_id_fkey;
ALTER TABLE orders DROP CONSTRAINT orders_email_key;
ALTER TABLE orders DROP CONSTRAINT orders_total_check;
ALTER TABLE orders DROP CONSTRAINT orders_pkey;
`);
  const t = findTable(schema, 'orders');
  assert.deepEqual(t.foreignKeys, []);
  assert.deepEqual(t.uniques, []);
  assert.deepEqual(t.checks, []);
  assert.deepEqual(t.primaryKey, []);
  assert.deepEqual(schema.warnings, []);
});

test('review 12: RENAME CONSTRAINT by default name works, DROP INDEX finds constraint-backed indexes', () => {
  const schema = pg(`
CREATE TABLE t (id int PRIMARY KEY, email text UNIQUE, a int);
CREATE INDEX t_a_idx ON t (a);
ALTER TABLE t RENAME CONSTRAINT t_email_key TO t_email_unique;
DROP INDEX t_a_idx;
`);
  const t = findTable(schema, 't');
  assert.deepEqual(t.uniques.map((u) => u.name), ['t_email_unique']);
  assert.deepEqual(t.indexes, []);
  assert.deepEqual(schema.warnings, []);

  const schema2 = pg(`
CREATE TABLE t (id int PRIMARY KEY, email text UNIQUE);
DROP INDEX t_email_key;
`);
  assert.deepEqual(findTable(schema2, 't').uniques, []);
  assert.deepEqual(schema2.warnings, []);
});

// ---------------------------------------------------------------------------
// 13. Policies
// ---------------------------------------------------------------------------

test('review 13: restrictive policies, policies on storage.objects, alter policy, drop policy if exists', () => {
  const schema = pg(`
CREATE TABLE t (id int, owner int);
ALTER TABLE t ENABLE ROW LEVEL SECURITY;
CREATE POLICY p_restr ON t AS RESTRICTIVE FOR SELECT TO authenticated USING (owner = 1);
CREATE POLICY p_store ON storage.objects FOR SELECT TO public USING (true);
ALTER POLICY p_store ON storage.objects TO authenticated USING (owner = 2);
ALTER POLICY p_new ON t USING (owner = 3);
DROP POLICY IF EXISTS "ghost" ON t;
DROP POLICY IF EXISTS p_gone ON storage.objects;
`);
  const t = findTable(schema, 't');
  const pRest = t.policies.find((p) => p.name === 'p_restr');
  assert.equal(pRest.permissive, false);
  assert.equal(pRest.command, 'select');
  assert.deepEqual(pRest.roles, ['authenticated']);
  const pNew = t.policies.find((p) => p.name === 'p_new');
  assert.ok(pNew);
  assert.equal(pNew.using, 'owner = 3');
  const store = findTable(schema, 'storage.objects');
  assert.ok(store);
  assert.equal(store.external, true);
  const pStore = store.policies.find((p) => p.name === 'p_store');
  assert.deepEqual(pStore.roles, ['authenticated']);
  assert.equal(pStore.using, 'owner = 2');
  assert.deepEqual(schema.warnings, []);
});

// ---------------------------------------------------------------------------
// 14. Administrative statements are silent
// ---------------------------------------------------------------------------

test('review 14: default privileges, grants, extensions, schemas, sequences, domains, roles, publications, notify, rules, labels, statistics', () => {
  const schema = pg(`
CREATE TABLE t (id int PRIMARY KEY);
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO postgres;
GRANT SELECT ON t TO anon;
REVOKE SELECT ON t FROM anon;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE SCHEMA IF NOT EXISTS private;
CREATE SEQUENCE IF NOT EXISTS t_id_seq;
CREATE DOMAIN positive_int AS int CHECK (VALUE > 0);
CREATE ROLE app_user LOGIN;
CREATE PUBLICATION pub FOR TABLE t;
ALTER PUBLICATION pub ADD TABLE t;
NOTIFY payload_channel;
CREATE RULE rule_1 AS ON INSERT TO t DO NOTHING;
SECURITY LABEL ON TABLE t IS 'classified';
CREATE STATISTICS t_stats ON id FROM t;
`);
  assert.ok(findTable(schema, 't'));
  assert.deepEqual(schema.warnings, []);
});

// ---------------------------------------------------------------------------
// A realistic Supabase migration set, end to end
// ---------------------------------------------------------------------------

const SUPABASE_MIGRATIONS = [
  {
    file: 'supabase/migrations/20240101000000_init.sql',
    sql: `
-- extensions and types
create extension if not exists pgcrypto with schema extensions;

create type public.order_status as enum ('pending', 'paid', 'shipped', 'cancelled');

-- customers
create table public.customers (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  full_name text,
  created_at timestamptz not null default now(),
  constraint customers_email_key unique (email)
);

comment on table public.customers is 'People who buy coffee';
comment on column public.customers.email is 'Login email, unique';

-- orders
create table public.orders (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null,
  status public.order_status not null default 'pending',
  total numeric(10,2) not null default 0 check (total >= 0),
  created_at timestamptz not null default now()
);

create index orders_customer_id_idx on public.orders (customer_id);
create index orders_created_at_idx on public.orders (created_at desc);

-- order items
create table public.order_items (
  id bigint generated always as identity primary key,
  order_id uuid not null references public.orders(id) on delete cascade,
  product_name text not null,
  quantity integer not null default 1 check (quantity > 0),
  unit_price numeric(10,2) not null default 0
);

create index order_items_order_id_idx on public.order_items (order_id);

create type public.address_kind as enum ('home', 'work');

create table public.addresses (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers (id) on delete cascade,
  kind public.address_kind not null default 'home',
  line1 text not null,
  city text not null,
  created_at timestamptz not null default now(),
  constraint addresses_customer_kind_key unique (customer_id, kind)
);

create index addresses_customer_id_idx on public.addresses (customer_id);
`,
  },
  {
    file: 'supabase/migrations/20240102000000_rls.sql',
    sql: `
-- row level security
alter table public.customers enable row level security;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;

create policy customers_select on public.customers
  for select to authenticated
  using (auth.uid() = id);

create policy customers_insert on public.customers
  for insert to authenticated
  with check (auth.uid() = id);

create policy customers_update on public.customers
  for update to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

create policy orders_select on public.orders
  for select to authenticated
  using (customer_id = auth.uid());

create policy orders_insert on public.orders
  for insert to authenticated
  with check (customer_id = auth.uid());

create policy order_items_select on public.order_items
  for select to authenticated
  using (exists (
    select 1 from public.orders o
    where o.id = order_id and o.customer_id = auth.uid()
  ));

-- avatars live in storage, which this project does not define
create policy avatars_select on storage.objects
  for select to public
  using (bucket_id = 'avatars');

alter table public.addresses enable row level security;

create policy addresses_select on public.addresses
  for select to authenticated
  using (customer_id = auth.uid());

create policy addresses_insert on public.addresses
  for insert to authenticated
  with check (customer_id = auth.uid());

create policy orders_delete on public.orders
  for delete to authenticated
  using (customer_id = auth.uid() and status = 'pending');

-- a restrictive policy for the service role on top of the permissive ones
create policy orders_service on public.orders
  as restrictive
  for all to service_role
  using (true);

grant usage on schema public to authenticated;
grant select on public.customers, public.orders, public.order_items, public.addresses to authenticated;
grant insert on public.orders, public.order_items, public.addresses to authenticated;

alter default privileges in schema public grant select on tables to authenticated;
`,
  },
  {
    file: 'supabase/migrations/20240103000000_functions.sql',
    sql: `
-- the function is created before the table it writes to: order must not matter
create function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = ''
as $$
begin
  insert into public.profiles (id, full_name, avatar_url)
  values (
    new.id,
    new.raw_user_meta_data ->> 'full_name',
    new.raw_user_meta_data ->> 'avatar_url'
  );
  return new;
end;
$$;

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text,
  avatar_url text,
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

create policy profiles_select on public.profiles
  for select to authenticated
  using (auth.uid() = id);

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger profiles_touch
  before update on public.profiles
  for each row execute function public.touch_updated_at();

create function public.order_total(p_order_id uuid)
returns numeric
language sql
stable
as $$
  select coalesce(sum(quantity * unit_price), 0)
  from public.order_items
  where order_id = p_order_id;
$$;

-- a CTE inside the body is not a table
create function public.customer_order_count(p_customer_id uuid)
returns integer
language sql
stable
as $$
  with my_orders as (
    select id from public.orders where customer_id = p_customer_id
  )
  select count(*)::integer from my_orders;
$$;

create function public.set_default_address()
returns trigger
language plpgsql
as $$
declare
  v_count integer;
begin
  select count(*) into v_count from public.addresses where customer_id = new.customer_id;
  if v_count = 1 then
    update public.customers set default_address_id = new.id where id = new.customer_id;
  end if;
  return new;
end;
$$;
`,
  },
  {
    file: 'supabase/migrations/20240104000000_views.sql',
    sql: `
create or replace view public.order_summary
with (security_invoker = on)
as
select
  o.id,
  o.total,
  o.status,
  c.email as customer_email
  from public.orders o
  join public.customers c on c.id = o.customer_id;

create view public.customer_names (customer_name) as
  select full_name from public.customers;

alter view public.order_summary set (security_invoker = on);
`,
  },
  {
    file: 'supabase/migrations/20240105000000_iterations.sql',
    sql: `
-- drizzle style: types inside DO blocks with an exception handler
do $$ begin
  create type public.mood as enum ('sad', 'ok', 'happy');
exception
  when duplicate_object then null;
end $$;

do $$ begin
  if not exists (
    select 1 from pg_attribute
    where attrelid = 'public.customers'::regclass and attname = 'mood'
  ) then
    alter table public.customers add column mood public.mood;
  end if;
end $$;

-- the foreign key arrives late, named by hand
alter table public.orders
  add constraint orders_customer_id_fkey
  foreign key (customer_id) references public.customers (id) on delete cascade;

-- the inline check from the init migration goes away, dropped by default name
alter table public.orders drop constraint orders_total_check;

alter table public.orders add column if not exists notes text;
alter table public.orders add column if not exists notes text;

-- the column the trigger function writes to
alter table public.customers add column if not exists default_address_id uuid;

alter type public.order_status add value if not exists 'refunded';

create index concurrently orders_status_idx on public.orders (status);

-- order_items already has an unnamed foreign key on order_id, whose default
-- name is order_items_order_id_fkey: IF NOT EXISTS makes this a no-op
alter table public.order_items
  add constraint if not exists order_items_order_id_fkey
  foreign key (order_id) references public.orders (id) on delete cascade;

alter table public.orders replica identity full;

-- partitioned events: the parent stands for the partitions
create table public.events (
  id bigint generated always as identity primary key,
  happened_on date not null,
  kind text not null
) partition by range (happened_on);

create table public.events_2024
  partition of public.events
  for values from ('2024-01-01') to ('2025-01-01');

create table public.events_2025 (like public.events including all);
alter table public.events attach partition public.events_2025
  for values from ('2025-01-01') to ('2026-01-01');
`,
  },
  {
    file: 'supabase/migrations/20240106000000_misc.sql',
    sql: `
-- realtime and cache reloads
alter publication supabase_realtime add table public.orders;
notify pgrst, 'reload schema';

comment on view public.order_summary is 'Orders with the customer email';

revoke all on public.addresses from anon;

-- scratch work: never part of the map
create temp table scratch_pad (id int);
create table public.tmp_export as select id from public.orders;

-- a view replaced by a newer definition
create or replace view public.order_summary
with (security_invoker = on)
as
select
  o.id,
  o.total,
  o.status,
  o.notes,
  c.email as customer_email
  from public.orders o
  join public.customers c on c.id = o.customer_id;
`,
  },
];

test('supabase set: a realistic migration run ends with the expected schema', () => {
  const schema = emptySchema('postgres');
  for (const m of SUPABASE_MIGRATIONS) {
    applySql(schema, m.sql, { file: m.file, dialect: 'postgres' });
  }
  finalize(schema);

  const ids = schema.tables.map((t) => t.id).sort();
  assert.deepEqual(ids, [
    'addresses',
    'auth.users',
    'customer_names',
    'customers',
    'events',
    'order_items',
    'order_summary',
    'orders',
    'profiles',
    'storage.objects',
  ]);

  // scratch tables and partitions are left out
  assert.equal(findTable(schema, 'tmp_export'), null);
  assert.equal(findTable(schema, 'scratch_pad'), null);
  assert.equal(findTable(schema, 'events_2024'), null);
  assert.equal(findTable(schema, 'events_2025'), null);
  assert.equal(findTable(schema, 'events').partitions, 2);

  // customers: enum column added inside a DO block, unique kept
  const customers = findTable(schema, 'customers');
  assert.deepEqual(customers.columns.map((c) => c.name), [
    'id', 'email', 'full_name', 'created_at', 'mood', 'default_address_id',
  ]);
  assert.equal(cols(schema, 'customers').mood.enum, 'mood');
  assert.deepEqual(customers.uniques, [{ name: 'customers_email_key', columns: ['email'] }]);
  assert.equal(customers.rls.enabled, true);
  assert.deepEqual(customers.policies.map((p) => p.name).sort(), [
    'customers_insert',
    'customers_select',
    'customers_update',
  ]);
  assert.equal(customers.comment, 'People who buy coffee');

  // addresses: composite unique, foreign key, own policies
  const addresses = findTable(schema, 'addresses');
  assert.deepEqual(addresses.uniques, [{ name: 'addresses_customer_kind_key', columns: ['customer_id', 'kind'] }]);
  assert.equal(addresses.foreignKeys[0].refTable, 'customers');
  assert.equal(addresses.foreignKeys[0].onDelete, 'cascade');
  assert.equal(cols(schema, 'addresses').kind.enum, 'address_kind');
  assert.deepEqual(addresses.policies.map((p) => p.name).sort(), ['addresses_insert', 'addresses_select']);

  // orders: late foreign key, check dropped by default name, notes added once
  const orders = findTable(schema, 'orders');
  assert.deepEqual(orders.columns.map((c) => c.name), ['id', 'customer_id', 'status', 'total', 'created_at', 'notes']);
  assert.equal(orders.foreignKeys.length, 1);
  assert.equal(orders.foreignKeys[0].name, 'orders_customer_id_fkey');
  assert.equal(orders.foreignKeys[0].refTable, 'customers');
  assert.deepEqual(orders.checks, []);
  assert.equal(cols(schema, 'orders').status.enum, 'order_status');
  assert.deepEqual(orders.indexes.map((i) => i.name).sort(), [
    'orders_created_at_idx',
    'orders_customer_id_idx',
    'orders_status_idx',
  ]);
  const ordersService = orders.policies.find((p) => p.name === 'orders_service');
  assert.equal(ordersService.permissive, false); // AS RESTRICTIVE
  assert.deepEqual(ordersService.roles, ['service_role']);
  assert.ok(orders.policies.find((p) => p.name === 'orders_delete'));

  // order items: identity column, cascading foreign key, no duplicate from
  // the ADD CONSTRAINT IF NOT EXISTS whose name collides with the default
  const items = findTable(schema, 'order_items');
  assert.equal(cols(schema, 'order_items').id.generated, true);
  assert.equal(items.foreignKeys.length, 1);
  assert.equal(items.foreignKeys[0].refTable, 'orders');
  assert.equal(items.foreignKeys[0].onDelete, 'cascade');

  // profiles references auth.users, which stays external and carries the trigger
  const authUsers = findTable(schema, 'auth.users');
  assert.equal(authUsers.external, true);
  assert.deepEqual(authUsers.triggers.map((t) => t.name), ['on_auth_user_created']);
  const profiles = findTable(schema, 'profiles');
  assert.equal(profiles.foreignKeys[0].refTable, 'auth.users');
  assert.deepEqual(profiles.foreignKeys[0].refColumns, ['id']);
  assert.deepEqual(profiles.triggers.map((t) => t.name), ['profiles_touch']);

  // storage.objects is external and carries its policy
  const storage = findTable(schema, 'storage.objects');
  assert.equal(storage.external, true);
  assert.deepEqual(storage.policies.map((p) => p.name), ['avatars_select']);

  // the view: security invoker, deps in order, columns from the select list,
  // and the replaced definition won
  const summary = findTable(schema, 'order_summary');
  assert.equal(summary.kind, 'view');
  assert.deepEqual(summary.options, { security_invoker: true });
  assert.deepEqual(summary.dependsOn, ['orders', 'customers']);
  assert.deepEqual(summary.columns.map((c) => c.name), ['id', 'total', 'status', 'notes', 'customer_email']);
  assert.match(summary.definition, /o\.notes/);

  const names = findTable(schema, 'customer_names');
  assert.deepEqual(names.columns.map((c) => c.name), ['customer_name']);
  assert.equal(names.options, null);

  // functions: body tables resolved against the final table set
  const fns = Object.fromEntries(schema.functions.map((f) => [f.name, f]));
  assert.deepEqual(fns.handle_new_user.tables, ['profiles']);
  assert.equal(fns.handle_new_user.securityDefiner, true);
  assert.equal(fns.handle_new_user.searchPathSet, true);
  assert.deepEqual(fns.order_total.tables, ['order_items']);
  assert.equal(fns.order_total.language, 'sql');
  assert.deepEqual(fns.touch_updated_at.tables, []);
  assert.deepEqual(fns.customer_order_count.tables, ['orders']); // the CTE is not a table
  assert.deepEqual(fns.set_default_address.tables, ['addresses', 'customers']);

  // enums from CREATE TYPE, the DO block and ALTER TYPE ADD VALUE
  assert.deepEqual(schema.enums.map((e) => e.id).sort(), ['address_kind', 'mood', 'order_status']);
  assert.deepEqual(schema.enums.find((e) => e.id === 'mood').values, ['sad', 'ok', 'happy']);
  assert.deepEqual(schema.enums.find((e) => e.id === 'order_status').values, [
    'pending', 'paid', 'shipped', 'cancelled', 'refunded',
  ]);

  // the view carries its comment
  assert.equal(findTable(schema, 'order_summary').comment, 'Orders with the customer email');

  // nothing about tables could not be read
  assert.deepEqual(schema.warnings, []);
});

test('tokenizer word checks preserve UTF-16 code-unit boundaries and offsets', () => {
  assert.deepEqual(tokenize('A😀B', 'postgres'), [
    { type: 'word', value: 'a😀b', raw: 'A😀B', start: 0, end: 4, line: 1 },
  ]);
  assert.deepEqual(tokenize(':😀 $😀', 'sqlite').map((t) => [t.type, t.value, t.start, t.end]), [
    ['param', ':😀', 0, 3],
    ['param', '$😀', 4, 7],
  ]);
  assert.deepEqual(tokenize('0xA_F 0x😀', 'mysql').map((t) => [t.type, t.raw, t.start, t.end]), [
    ['number', '0xA', 0, 3],
    ['word', '_F', 3, 5],
    ['number', '0x', 6, 8],
    ['word', '😀', 8, 10],
  ]);
});
