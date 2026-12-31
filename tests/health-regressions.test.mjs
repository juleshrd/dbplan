// Regression tests from the independent review (real Postgres run included).
// One test per review point; the real-server test runs only when
// DBPLAN_TEST_PG holds a postgres:// URL. Everything else uses canned data.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { emptySchema, finalize, findTable } from '../skills/dbplan/scripts/lib/model.mjs';
import { applySql } from '../skills/dbplan/scripts/lib/sql-schema.mjs';
import { CHECKS, checkHealth } from '../skills/dbplan/scripts/lib/health.mjs';
import { compareSchemas } from '../skills/dbplan/scripts/lib/drift.mjs';
import { readLive, redactUrl } from '../skills/dbplan/scripts/lib/live.mjs';
import { makeFakePrograms } from './helpers/fake-program.mjs';

function schemaFrom(sql, dialect = 'postgres') {
  const s = emptySchema(dialect);
  applySql(s, sql, { file: 'm.sql', dialect });
  return finalize(s);
}

function byCheck(findings, check) {
  return findings.filter((f) => f.check === check);
}

// ---------------------------------------------------------------------------
// fake client programs (psql, sqlite3) fed by canned JSON responses
// ---------------------------------------------------------------------------

const FAKE_CLIENT = `#!/usr/bin/env node
const fs = require('fs');
const rec = { cmd: process.argv[1], argv: process.argv.slice(2), env: {} };
for (const k of Object.keys(process.env)) {
  if (/^(PG|MYSQL|DBPLAN_FAKE)/.test(k)) rec.env[k] = process.env[k];
}
if (process.env.DBPLAN_FAKE_LOG) fs.appendFileSync(process.env.DBPLAN_FAKE_LOG, JSON.stringify(rec) + '\\n');
const sql = process.argv.slice(2).join(' ');
let responses = [];
try { responses = JSON.parse(fs.readFileSync(process.env.DBPLAN_FAKE_RESPONSES, 'utf8')); } catch (e) {}
for (const r of responses) {
  if (!sql.includes(r.match)) continue;
  if (r.stderr) process.stderr.write(r.stderr);
  if (r.stdout) process.stdout.write(r.stdout);
  process.exit(r.code === undefined ? 0 : r.code);
}
process.stderr.write('fake client: no canned response matched\\n');
process.exit(1);
`;

function makeFakeBin(t, names) {
  const sources = {};
  for (const n of names) sources[n] = FAKE_CLIENT;
  const { dir } = makeFakePrograms(t, sources);
  const log = path.join(dir, 'log.jsonl');
  const responses = path.join(dir, 'responses.json');
  fs.writeFileSync(responses, '[]');
  const old = {
    DBPLAN_FAKE_LOG: process.env.DBPLAN_FAKE_LOG,
    DBPLAN_FAKE_RESPONSES: process.env.DBPLAN_FAKE_RESPONSES,
  };
  process.env.DBPLAN_FAKE_LOG = log;
  process.env.DBPLAN_FAKE_RESPONSES = responses;
  t.after(() => {
    if (old.DBPLAN_FAKE_LOG === undefined) delete process.env.DBPLAN_FAKE_LOG;
    else process.env.DBPLAN_FAKE_LOG = old.DBPLAN_FAKE_LOG;
    if (old.DBPLAN_FAKE_RESPONSES === undefined) delete process.env.DBPLAN_FAKE_RESPONSES;
    else process.env.DBPLAN_FAKE_RESPONSES = old.DBPLAN_FAKE_RESPONSES;
  });
  return {
    setResponses: (r) => fs.writeFileSync(responses, JSON.stringify(r)),
    readLog: () =>
      fs.existsSync(log)
        ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
        : [],
  };
}

function pgCanned(over = {}) {
  const j = (x) => JSON.stringify(x) + '\n';
  const base = {
    tables: [], columns: [], constraints: [], indexes: [],
    policies: [], triggers: [], functions: [], enums: [],
    ...over,
  };
  return [
    { match: 'relrowsecurity', stdout: j(base.tables) },
    { match: 'attnotnull', stdout: j(base.columns) },
    { match: 'contype', stdout: j(base.constraints) },
    { match: 'indisunique', stdout: j(base.indexes) },
    { match: 'polname', stdout: j(base.policies) },
    { match: 'tgtype', stdout: j(base.triggers) },
    { match: 'prosecdef', stdout: j(base.functions) },
    { match: 'typtype', stdout: j(base.enums) },
  ];
}

function pgTable(over = {}) {
  return {
    schema: 'public', name: 't', kind: 'r', rls: false, rls_forced: false,
    rows: 0, bytes: 0, comment: null, options: null, definition: null,
    ...over,
  };
}

function pgColumn(over = {}) {
  return {
    schema: 'public', table_name: 't', name: 'id', type: 'integer', not_null: false,
    default: null, comment: null, identity: '', generated: '', attnum: 1,
    ...over,
  };
}

const PG_URL = 'postgres://bob:pw@db.example.com:5433/shop';

// ---------------------------------------------------------------------------
// 1. CREATE INDEX without a name (legal in Postgres) gets the default name
// ---------------------------------------------------------------------------

test('review 1: CREATE INDEX without a name gets the Postgres default name', () => {
  const s = schemaFrom(`
    create table l(a int, b int);
    create index on l(b);
    create index concurrently on l(a);
  `);
  const l = findTable(s, 'l');
  assert.deepEqual(l.indexes, [
    { name: 'l_b_idx', columns: ['b'], unique: false, where: null, method: null },
    { name: 'l_a_idx', columns: ['a'], unique: false, where: null, method: null },
  ]);
  assert.deepEqual(s.warnings, []);
});

test('review 1: CREATE UNIQUE INDEX IF NOT EXISTS x ON ONLY t USING gin (a)', () => {
  const s = schemaFrom(`
    create table t(a int, b int);
    create unique index if not exists x on only t using gin (a);
  `);
  const t = findTable(s, 't');
  assert.deepEqual(t.indexes, [
    { name: 'x', columns: ['a'], unique: true, where: null, method: 'gin' },
  ]);
  assert.deepEqual(s.warnings, []);
});

test('review 1: an unnamed expression index keeps the expressions and gets a default name', () => {
  const s = schemaFrom(`
    create table orders(id bigint, customer_id uuid, created_at timestamptz);
    create index on orders(lower(customer_id::text), created_at);
  `);
  const orders = findTable(s, 'orders');
  assert.deepEqual(orders.indexes, [
    {
      name: 'orders_lower_created_at_idx',
      columns: ['lower(customer_id::text)', 'created_at'],
      unique: false, where: null, method: null,
    },
  ]);
  assert.deepEqual(s.warnings, []);
});

// ---------------------------------------------------------------------------
// 2. live: column order is the table's real order (attnum)
// ---------------------------------------------------------------------------

test('review 2: live columns come out in attnum order, not arrival order', async (t) => {
  const fake = makeFakeBin(t, ['psql']);
  fake.setResponses(pgCanned({
    tables: [pgTable({ name: 'orders' })],
    columns: [
      pgColumn({ table_name: 'orders', name: 'total', type: 'integer', attnum: 5 }),
      pgColumn({ table_name: 'orders', name: 'id', type: 'bigint', not_null: true, attnum: 1 }),
      pgColumn({ table_name: 'orders', name: 'created_at', type: 'timestamp with time zone', attnum: 4 }),
      pgColumn({ table_name: 'orders', name: 'customer_id', type: 'uuid', not_null: true, attnum: 2 }),
      pgColumn({ table_name: 'orders', name: 'status', type: 'order_status', not_null: true, attnum: 3 }),
    ],
  }));
  const s = await readLive(PG_URL);
  const orders = s.tables.find((x) => x.id === 'orders');
  assert.deepEqual(
    orders.columns.map((c) => c.name),
    ['id', 'customer_id', 'status', 'created_at', 'total']
  );
  const log = fake.readLog();
  const colQuery = log.find((r) => r.argv.join(' ').includes('attnotnull'));
  assert.ok(colQuery.argv.join(' ').includes('attnum'), 'the columns query must read attnum');
});

// ---------------------------------------------------------------------------
// 3. live: index expressions kept in place; fk-no-index guards
// ---------------------------------------------------------------------------

test('review 3: live keeps index expressions in place as text', async (t) => {
  const fake = makeFakeBin(t, ['psql']);
  fake.setResponses(pgCanned({
    tables: [pgTable({ name: 'orders' })],
    columns: [
      pgColumn({ table_name: 'orders', name: 'customer_id', type: 'uuid', attnum: 1 }),
      pgColumn({ table_name: 'orders', name: 'created_at', type: 'timestamp with time zone', attnum: 2 }),
    ],
    constraints: [
      {
        schema: 'public', table_name: 'orders', name: 'orders_customer_fk', type: 'f',
        columns: ['customer_id'], ref_schema: 'public', ref_table: 'customers',
        ref_columns: ['id'], on_delete: 'a', on_update: 'a', expression: null,
      },
    ],
    indexes: [
      {
        schema: 'public', table_name: 'orders', name: 'orders_lower_created_at_idx',
        unique: false, where: null, method: 'btree',
        columns: ['lower((customer_id)::text)', 'created_at'],
      },
    ],
  }));
  const s = await readLive(PG_URL);
  const orders = s.tables.find((x) => x.id === 'orders');
  assert.deepEqual(orders.indexes[0].columns, ['lower((customer_id)::text)', 'created_at']);
  const log = fake.readLog();
  const ixQuery = log.find((r) => r.argv.join(' ').includes('indisunique'));
  assert.ok(ixQuery.argv.join(' ').includes('pg_get_indexdef'), 'the indexes query must use pg_get_indexdef');

  // fk-no-index must not count an index whose first key is an expression
  const findings = byCheck(checkHealth(s, {}), 'fk-no-index');
  assert.equal(findings.length, 1);
  assert.deepEqual(findings[0].columns, ['customer_id']);
});

test('review 3: fk-no-index ignores expression-first and partial indexes, counts plain ones', () => {
  const base = `
    create table customers(id integer primary key);
    create table orders(id integer primary key, customer_id integer references customers(id), created_at timestamp);
  `;
  // an index whose first key is an expression does not cover the foreign key
  let s = schemaFrom(`${base} create index orders_expr_idx on orders(lower(customer_id::text), created_at);`);
  assert.equal(byCheck(checkHealth(s, {}), 'fk-no-index').length, 1);
  // a partial index (WHERE) does not cover it either
  s = schemaFrom(`${base} create index orders_partial_idx on orders(customer_id) where created_at > now();`);
  assert.equal(byCheck(checkHealth(s, {}), 'fk-no-index').length, 1);
  // a plain index on the column covers it
  s = schemaFrom(`${base} create index orders_customer_idx on orders(customer_id);`);
  assert.deepEqual(byCheck(checkHealth(s, {}), 'fk-no-index'), []);
  // a plain leading column still covers, even with an expression after it
  s = schemaFrom(`${base} create index orders_lead_idx on orders(customer_id, lower(created_at::text));`);
  assert.deepEqual(byCheck(checkHealth(s, {}), 'fk-no-index'), []);
});

// ---------------------------------------------------------------------------
// 4. live: a view depends on every table it reads (pg_depend/pg_rewrite)
// ---------------------------------------------------------------------------

test('review 4: live view dependsOn holds all tables it reads', async (t) => {
  const fake = makeFakeBin(t, ['psql']);
  fake.setResponses(pgCanned({
    tables: [
      pgTable({ name: 'orders' }),
      pgTable({ name: 'customers' }),
      pgTable({
        name: 'v', kind: 'v',
        definition: ' SELECT o.id FROM (orders o JOIN customers c ON true)',
        depends_on: [
          { schema: 'public', name: 'customers' },
          { schema: 'public', name: 'orders' },
        ],
      }),
      // a row without depends_on (older canned data) falls back to the definition
      pgTable({ name: 'v2', kind: 'v', definition: ' SELECT id FROM orders' }),
    ],
    columns: [
      pgColumn({ table_name: 'orders', name: 'id', attnum: 1 }),
      pgColumn({ table_name: 'customers', name: 'id', attnum: 1 }),
      pgColumn({ table_name: 'v', name: 'id', attnum: 1 }),
      pgColumn({ table_name: 'v2', name: 'id', attnum: 1 }),
    ],
  }));
  const s = await readLive(PG_URL);
  const v = s.tables.find((x) => x.id === 'v');
  assert.deepEqual(v.dependsOn, ['customers', 'orders']);
  assert.deepEqual(s.tables.find((x) => x.id === 'v2').dependsOn, ['orders']);
  const log = fake.readLog();
  const tablesQuery = log.find((r) => r.argv.join(' ').includes('relrowsecurity'));
  assert.ok(tablesQuery.argv.join(' ').includes('pg_depend'), 'the tables query must read pg_depend');
});

// ---------------------------------------------------------------------------
// 5. live: partitions left out and counted on the parent; matview options null
// ---------------------------------------------------------------------------

test('review 5: partitions are left out, counted on the parent; a materialized view has options null', async (t) => {
  const fake = makeFakeBin(t, ['psql']);
  fake.setResponses(pgCanned({
    tables: [
      pgTable({ name: 'parted', kind: 'p' }),
      pgTable({
        name: 'parted_1', kind: 'r', is_partition: true,
        partition_of: { schema: 'public', name: 'parted' },
      }),
      pgTable({ name: 'mv', kind: 'm', definition: ' SELECT count(*) FROM parted' }),
      pgTable({
        name: 'v', kind: 'v', options: ['security_invoker=on'],
        definition: ' SELECT id FROM parted',
        depends_on: [{ schema: 'public', name: 'parted' }],
      }),
    ],
    columns: [
      pgColumn({ table_name: 'parted', name: 'id', attnum: 1 }),
      pgColumn({ table_name: 'parted_1', name: 'id', attnum: 1 }),
      pgColumn({ table_name: 'mv', name: 'n', type: 'bigint', attnum: 1 }),
      pgColumn({ table_name: 'v', name: 'id', attnum: 1 }),
    ],
  }));
  const s = await readLive(PG_URL);
  assert.deepEqual(s.tables.map((x) => x.id).sort(), ['mv', 'parted', 'v']);
  assert.equal(s.tables.find((x) => x.id === 'parted').partitions, 1);
  assert.deepEqual(s.partitionChildren, ['parted_1']);
  assert.equal(s.tables.find((x) => x.id === 'mv').options, null);
  assert.deepEqual(s.tables.find((x) => x.id === 'v').options, { security_invoker: true });
});

// ---------------------------------------------------------------------------
// 6. drift: unread schemas, external tables and partitions are never missing
// ---------------------------------------------------------------------------

function driftTable(over = {}) {
  return {
    id: 't', schema: 'public', name: 't', kind: 'table', external: false, comment: null,
    columns: [], primaryKey: [], foreignKeys: [], uniques: [], indexes: [], checks: [],
    rls: { enabled: false, forced: false }, policies: [], triggers: [],
    definition: null, dependsOn: [], options: null, partitions: 0, stats: null,
    file: 'a.sql', line: 1,
    ...over,
  };
}

function driftSchema(tables, over = {}) {
  const s = emptySchema('postgres');
  s.tables = tables;
  return Object.assign(s, over);
}

test('review 6: a table the live side knows only as an external ref is never missing', () => {
  const code = driftSchema([driftTable({ id: 'auth.users', schema: 'auth', name: 'users' })]);
  const live = driftSchema(
    [driftTable({ id: 'auth.users', schema: 'auth', name: 'users', external: true })],
    { source: 'live' }
  );
  assert.deepEqual(compareSchemas(code, live), []);
  // and the other direction: an external stub in the code is not missing-in-code
  const code2 = driftSchema([driftTable({ id: 'orders', external: true })]);
  const live2 = driftSchema([driftTable({ id: 'orders' })], { source: 'live' });
  assert.deepEqual(compareSchemas(code2, live2), []);
});

test('review 6: tables of schemas the live read did not read are never missing', () => {
  // default live read: Supabase internal schemas are not read
  const code = driftSchema([driftTable({ id: 'auth.users', schema: 'auth', name: 'users' })]);
  const live = driftSchema([], { source: 'live' });
  assert.deepEqual(compareSchemas(code, live), []);
  // an explicit schemas option records what was read
  const code2 = driftSchema([
    driftTable({ id: 'private.notes', schema: 'private', name: 'notes' }),
    driftTable({ id: 'orders' }),
  ]);
  const live2 = driftSchema([], { source: 'live', schemasRead: ['public'] });
  assert.deepEqual(compareSchemas(code2, live2).map((d) => d.id), ['missing-in-db:orders']);
  // a schema the live read did look at still reports normally
  const code3 = driftSchema([driftTable({ id: 'orders' })]);
  const live3 = driftSchema([], { source: 'live' });
  assert.deepEqual(compareSchemas(code3, live3).map((d) => d.id), ['missing-in-db:orders']);
});

test('review 6: partitions are never missing on either side', () => {
  const code = driftSchema([
    driftTable({ id: 'parted', partitions: 1 }),
    driftTable({ id: 'parted_1' }),
  ]);
  const live = driftSchema([driftTable({ id: 'parted', partitions: 1 })], {
    source: 'live',
    partitionChildren: ['parted_1'],
  });
  assert.deepEqual(compareSchemas(code, live), []);
  // without the partition knowledge the child is reported, as a control
  const live2 = driftSchema([driftTable({ id: 'parted', partitions: 1 })], { source: 'live' });
  assert.deepEqual(compareSchemas(code, live2).map((d) => d.id), ['missing-in-db:parted_1']);
});

// ---------------------------------------------------------------------------
// 7. health: policy-open-write counts only really open policies, per policy
// ---------------------------------------------------------------------------

const POLICY_TABLE = `
  create table t(id uuid primary key, status text);
  alter table t enable row level security;
`;

function policyFindings(policySql, check = 'policy-open-write') {
  const s = schemaFrom(`${POLICY_TABLE} ${policySql}`);
  return byCheck(checkHealth(s, { supabase: true }), check);
}

test('review 7: an update with a real using is not open, a delete to anon with using true is', () => {
  const s = schemaFrom(`
    create table customers(id uuid primary key);
    alter table customers enable row level security;
    create policy b on customers for update using (auth.uid() = id) with check (true);
    create policy d on customers for delete to anon using (true);
  `);
  const findings = byCheck(checkHealth(s, { supabase: true }), 'policy-open-write');
  assert.equal(findings.length, 1);
  const f = findings[0];
  assert.equal(f.severity, 'high');
  assert.ok(f.detail.includes('"d"'), f.detail);
  assert.ok(!f.detail.includes('"b"'), f.detail);
  assert.ok(f.detail.includes('visitors who are not signed in'), f.detail);
  assert.ok(f.detail.includes('delete rows from'), f.detail);
});

test('review 7: the open rules per command', () => {
  // delete: using true
  assert.equal(policyFindings('create policy p on t for delete using (true);').length, 1);
  assert.equal(policyFindings('create policy p on t for delete using (id > 0);').length, 0);
  // insert: check true
  assert.equal(policyFindings('create policy p on t for insert with check (true);').length, 1);
  assert.equal(policyFindings('create policy p on t for insert with check (id > 0);').length, 0);
  // update: using true, with check missing or true
  assert.equal(policyFindings('create policy p on t for update using (true);').length, 1);
  assert.equal(policyFindings('create policy p on t for update using (true) with check (true);').length, 1);
  assert.equal(policyFindings('create policy p on t for update using (true) with check (id > 0);').length, 0);
  assert.equal(policyFindings('create policy p on t for update using (id > 0);').length, 0);
  // all: using true
  assert.equal(policyFindings('create policy p on t for all using (true);').length, 1);
  assert.equal(policyFindings('create policy p on t for all using (id > 0);').length, 0);
  // select is never a write
  assert.equal(policyFindings('create policy p on t for select using (true);').length, 0);
});

test('review 7: policy-loose-check fires only for a real owner using with check true', () => {
  // registered as its own check
  const c = CHECKS.find((x) => x.id === 'policy-loose-check');
  assert.ok(c, 'policy-loose-check must be a registered check');
  assert.deepEqual(c.dialects, ['postgres']);

  // a real using that compares an owner column, with check (true): low finding
  let loose = policyFindings(
    'create policy p on t for update using (auth.uid() = id) with check (true);',
    'policy-loose-check'
  );
  assert.equal(loose.length, 1);
  assert.equal(loose[0].severity, 'low');
  assert.ok(loose[0].detail.includes('hand their row to somebody else'), loose[0].detail);
  // and it is not an open-write finding
  assert.equal(policyFindings('create policy p on t for update using (auth.uid() = id) with check (true);').length, 0);

  // check that also compares the owner: fine
  assert.equal(policyFindings(
    'create policy p on t for update using (auth.uid() = id) with check (auth.uid() = id);',
    'policy-loose-check'
  ).length, 0);
  // a using that compares no owner column: no finding
  assert.equal(policyFindings(
    "create policy p on t for update using (status = 'active') with check (true);",
    'policy-loose-check'
  ).length, 0);
  // using true is an open-write matter, not a loose check
  assert.equal(policyFindings(
    'create policy p on t for update using (true) with check (true);',
    'policy-loose-check'
  ).length, 0);
  // the same shape under for all counts too
  assert.equal(policyFindings(
    'create policy p on t for all using (auth.uid() = id) with check (true);',
    'policy-loose-check'
  ).length, 1);
});

// ---------------------------------------------------------------------------
// 7b. Dynamic RLS uncertainty suppresses only categorical state findings
// ---------------------------------------------------------------------------

test('review 7b: dynamic RLS suppresses rls-off and rls-no-policy on candidate tables', () => {
  const s = schemaFrom(`
    create table users(id uuid primary key);
    create table orders(id uuid primary key);
    alter table users enable row level security;
    DO $do$
    DECLARE
      table_name text;
      table_names text[];
    BEGIN
      FOREACH table_name IN ARRAY table_names LOOP
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_name);
      END LOOP;
    END
    $do$;
  `);
  const findings = checkHealth(s, { supabase: true });
  assert.deepEqual(byCheck(findings, 'rls-off'), []);
  assert.deepEqual(byCheck(findings, 'rls-no-policy'), []);
});

test('review 7b: an unrelated dynamic EXECUTE leaves rls-off findings intact', () => {
  const s = schemaFrom(`
    create table users(id uuid primary key);
    create table orders(id uuid primary key);
    DO $$ BEGIN
      EXECUTE format('ALTER TABLE %I ADD COLUMN note text', table_name);
    END $$;
  `);
  const findings = byCheck(checkHealth(s, { supabase: true }), 'rls-off');
  assert.deepEqual(findings.map((f) => f.table).sort(), ['orders', 'users']);
});

test('review 7b: uncertainty in forced does not hide a certain enabled state', () => {
  const s = schemaFrom(`
    create table t(id uuid primary key);
    alter table t enable row level security;
  `);
  const t = findTable(s, 't');
  t.rls.unknown = [{ file: 'm.sql', line: 2, field: 'forced' }];
  assert.equal(byCheck(checkHealth(s, { supabase: true }), 'rls-no-policy').length, 1);
  t.rls.unknown = [{ file: 'm.sql', line: 2, field: 'enabled' }];
  assert.equal(byCheck(checkHealth(s, { supabase: true }), 'rls-no-policy').length, 0);
});

// ---------------------------------------------------------------------------
// 8. redactUrl masks query secrets and libsql auth tokens
// ---------------------------------------------------------------------------

test('review 8: redactUrl masks passwords in the query and in libsql URLs', () => {
  assert.equal(
    redactUrl('postgres://bob:p@h/db?password=zz'),
    'postgres://bob:***@h/db?password=***'
  );
  assert.equal(
    redactUrl('postgres://h/db?sslpassword=a&sslkey=b&passfile=c&token=d'),
    'postgres://h/db?sslpassword=***&sslkey=***&passfile=***&token=***'
  );
  assert.equal(
    redactUrl('postgres://h/db?apiKey=a&api_secret=b&dbPassword=c'),
    'postgres://h/db?apiKey=***&api_secret=***&dbPassword=***'
  );
  assert.equal(
    redactUrl('postgres://h/db?PASSWORD=a&sslKey=b'),
    'postgres://h/db?PASSWORD=***&sslKey=***'
  );
  assert.equal(
    redactUrl('libsql://user:pass@host?authToken=secret'),
    'libsql://user:***@host?authToken=***'
  );
  // parameters that are not secrets stay readable
  assert.equal(
    redactUrl('postgres://h/db?sslmode=require&application_name=app'),
    'postgres://h/db?sslmode=require&application_name=app'
  );
  // the plain user:password masking still works
  assert.equal(redactUrl('postgres://bob:s3cret@host:5432/db'), 'postgres://bob:***@host:5432/db');
  assert.equal(redactUrl('sqlite:/tmp/x.db'), 'sqlite:/tmp/x.db');
});

// ---------------------------------------------------------------------------
// 9. a host or SQLite path starting with - must not reach the client program
// ---------------------------------------------------------------------------

test('review 9: a host starting with - is refused', async () => {
  const message = 'The host name in the URL starts with "-", so the client program would read it as an option. Check the URL.';
  await assert.rejects(readLive('postgres://bob:pw@-evil.example/db'), { message });
  await assert.rejects(readLive('mysql://alice:pw@--help/db'), { message });
});

test('review 9: a SQLite path starting with - is passed as ./-x', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbplan-dash-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, '-x.db'), '');
  const fake = makeFakeBin(t, ['sqlite3']);
  fake.setResponses([{ match: 'sqlite_master', stdout: '' }]);
  const oldCwd = process.cwd();
  process.chdir(dir);
  t.after(() => process.chdir(oldCwd));
  try {
    const a = await readLive('-x.db');
    const b = await readLive('sqlite:-x.db');
    assert.deepEqual(a.tables, []);
    assert.deepEqual(b.tables, []);
  } finally {
    process.chdir(oldCwd);
  }
  const log = fake.readLog();
  assert.equal(log.length, 2);
  for (const rec of log) {
    assert.ok(rec.argv.includes('./-x.db'), JSON.stringify(rec.argv));
    assert.ok(!rec.argv.includes('-x.db'), JSON.stringify(rec.argv));
  }
});

// ---------------------------------------------------------------------------
// 10. titles use names people read and say who can do what
// ---------------------------------------------------------------------------

test('review 10: policy-open-write titles say who and what, with a readable name', () => {
  const s = schemaFrom(`
    create table customers(id uuid primary key);
    alter table customers enable row level security;
    create policy d on customers for delete to authenticated using (true);
  `);
  const f = byCheck(checkHealth(s, { supabase: true }), 'policy-open-write')[0];
  assert.equal(f.title, 'Anyone who signs in can delete rows from Customers');

  const s2 = schemaFrom(`
    create table audit_logs(id uuid primary key);
    alter table audit_logs enable row level security;
    create policy p on audit_logs for delete to authenticated using (true);
  `);
  const f2 = byCheck(checkHealth(s2, { supabase: true }), 'policy-open-write')[0];
  assert.equal(f2.title, 'Anyone who signs in can delete rows from Audit logs');
});

// ---------------------------------------------------------------------------
// the real server, when DBPLAN_TEST_PG is set
// ---------------------------------------------------------------------------

const REAL_PG = process.env.DBPLAN_TEST_PG;

test('real postgres: structure matches the review points and drift is empty', { skip: !REAL_PG }, async () => {
  const live = await readLive(REAL_PG, {});

  // 2. column order is the table's real order
  const orders = live.tables.find((x) => x.id === 'orders');
  assert.deepEqual(
    orders.columns.map((c) => c.name),
    ['id', 'customer_id', 'status', 'created_at', 'total']
  );

  // 3. the expression index keeps its expressions in place
  const expr = orders.indexes.find((i) => i.columns.some((c) => String(c).includes('lower')));
  assert.ok(expr, 'the expression index must be read');
  assert.deepEqual(expr.columns, ['lower((customer_id)::text)', 'created_at']);

  // 4. the view depends on every table it reads
  const v = live.tables.find((x) => x.id === 'v');
  assert.deepEqual([...v.dependsOn].sort(), ['customers', 'orders']);

  // 5. partitions are left out and counted on the parent; matview options null
  assert.equal(live.tables.some((x) => x.id === 'parted_1'), false);
  assert.equal(live.tables.find((x) => x.id === 'parted').partitions, 1);
  assert.equal(live.tables.find((x) => x.id === 'mv').options, null);

  // 6. drift between the code and the live server is empty
  const sqlPath = '/tmp/pgx/s.sql';
  if (fs.existsSync(sqlPath)) {
    const code = emptySchema('postgres');
    applySql(code, fs.readFileSync(sqlPath, 'utf8'), { file: 's.sql', dialect: 'postgres' });
    finalize(code);
    assert.deepEqual(compareSchemas(code, live), []);
  }
});
