// Tests for skills/dbplan/scripts/lib/live.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { readLive, redactUrl } from '../skills/dbplan/scripts/lib/live.mjs';
import { makeFakePrograms } from './helpers/fake-program.mjs';

// ---------------------------------------------------------------------------
// fake client programs
// ---------------------------------------------------------------------------

const FAKE = `#!/usr/bin/env node
const fs = require('fs');
const rec = { cmd: process.argv[1], argv: process.argv.slice(2), env: {} };
for (const k of Object.keys(process.env)) {
  if (/^(PG|MYSQL|DBPLAN_FAKE)/.test(k)) rec.env[k] = process.env[k];
}
if (process.env.DBPLAN_FAKE_LOG) fs.appendFileSync(process.env.DBPLAN_FAKE_LOG, JSON.stringify(rec) + '\\n');
const sql = process.argv.slice(2).join(' ');
let responses = [];
try { responses = JSON.parse(fs.readFileSync(process.env.DBPLAN_FAKE_RESPONSES, 'utf8')); } catch (e) {}
let handled = false;
for (const r of responses) {
  if (!sql.includes(r.match)) continue;
  handled = true;
  if (r.sleep) { setTimeout(() => process.exit(0), r.sleep); break; }
  if (r.stderr) process.stderr.write(r.stderr);
  if (r.stdout) process.stdout.write(r.stdout);
  process.exit(r.code === undefined ? 0 : r.code);
}
if (!handled) { process.stderr.write('fake client: no canned response matched\\n'); process.exit(1); }
`;

function makeFakeBin(t, names, options = {}) {
  const sources = {};
  for (const n of names) sources[n] = FAKE;
  const { dir, bin } = makeFakePrograms(t, sources, options);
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
    dir,
    bin,
    log,
    setResponses: (r) => fs.writeFileSync(responses, JSON.stringify(r)),
    readLog: () =>
      fs.existsSync(log)
        ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
        : [],
  };
}

// ---------------------------------------------------------------------------
// redactUrl
// ---------------------------------------------------------------------------

test('redactUrl: exact values', () => {
  assert.equal(redactUrl('postgres://bob:s3cret@host:5432/db'), 'postgres://bob:***@host:5432/db');
  assert.equal(redactUrl('postgresql://bob:s3cret@host/db'), 'postgresql://bob:***@host/db');
  assert.equal(redactUrl('mysql://alice:pw99@h:3306/db'), 'mysql://alice:***@h:3306/db');
  assert.equal(redactUrl('postgres://host/db'), 'postgres://host/db');
  assert.equal(redactUrl('postgres://bob@host/db'), 'postgres://bob@host/db');
  assert.equal(redactUrl('postgres://bob:p%40ss@host/db'), 'postgres://bob:***@host/db');
  assert.equal(redactUrl('sqlite:/tmp/x.db'), 'sqlite:/tmp/x.db');
  assert.equal(redactUrl('/tmp/x.db'), '/tmp/x.db');
});

// ---------------------------------------------------------------------------
// SQLite, for real
// ---------------------------------------------------------------------------

// The SQLite reader on this machine: the sqlite3 program, or Node's built-in
// node:sqlite (Node 22+), or neither. Tests that need a real reader skip with
// a reason when there is none (the Windows runners have no sqlite3).
let SQLITE_CLI = false;
try {
  execFileSync('sqlite3', ['--version'], { stdio: 'ignore' });
  SQLITE_CLI = true;
} catch { /* not installed */ }
let SQLITE_NODE = false;
try {
  await import('node:sqlite');
  SQLITE_NODE = true;
} catch { /* Node without node:sqlite */ }
const NO_SQLITE = SQLITE_CLI || SQLITE_NODE
  ? false
  : 'sqlite3 is not installed and node:sqlite needs Node 22 or later';

async function makeSqliteDb(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbplan-sqlite-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dbPath = path.join(dir, 'shop.db');
  const SQL = `
CREATE TABLE customers (id INTEGER PRIMARY KEY, email TEXT NOT NULL);
CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers(id), total REAL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX orders_customer_idx ON orders(customer_id);
CREATE VIEW order_summary AS SELECT orders.id, customers.email FROM orders JOIN customers ON customers.id = orders.customer_id;
CREATE TABLE logs (id INTEGER PRIMARY KEY AUTOINCREMENT, message TEXT);
CREATE TRIGGER orders_touch AFTER INSERT ON orders BEGIN UPDATE orders SET total = total WHERE id = NEW.id; END;
`;
  if (SQLITE_CLI) {
    execFileSync('sqlite3', [dbPath, SQL]);
  } else {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(dbPath);
    try {
      db.exec(SQL);
    } finally {
      db.close();
    }
  }
  return { dir, dbPath };
}

test('readLive: reads a real SQLite database', { skip: NO_SQLITE }, async (t) => {
  // one test for everything that needs a real SQLite reader, so a machine
  // without sqlite3 and without node:sqlite skips once, with a reason
  const { dir, dbPath } = await makeSqliteDb(t);
  const s = await readLive(`sqlite:${dbPath}`);
  assert.equal(s.dialect, 'sqlite');
  assert.equal(s.source, 'live');
  assert.deepEqual(s.warnings, []);
  assert.deepEqual(s.tables.map((x) => x.id).sort(), ['customers', 'logs', 'order_summary', 'orders']);

  const orders = s.tables.find((x) => x.id === 'orders');
  assert.equal(orders.kind, 'table');
  assert.equal(orders.external, false);
  assert.equal(orders.stats, null);
  assert.deepEqual(orders.primaryKey, ['id']);
  assert.deepEqual(
    orders.columns.map((c) => [c.name, c.type, c.nullable, c.default, c.primaryKey, c.generated]),
    [
      ['id', 'INTEGER', false, null, true, false],
      ['customer_id', 'INTEGER', true, null, false, false],
      ['total', 'REAL', true, null, false, false],
      ['created_at', 'DATETIME', true, 'CURRENT_TIMESTAMP', false, false],
    ]
  );
  assert.deepEqual(orders.foreignKeys, [
    { name: null, columns: ['customer_id'], refTable: 'customers', refColumns: ['id'], onDelete: null, onUpdate: null },
  ]);
  assert.deepEqual(orders.indexes, [
    { name: 'orders_customer_idx', columns: ['customer_id'], unique: false, where: null, method: null },
  ]);
  assert.deepEqual(orders.triggers, [
    { name: 'orders_touch', timing: 'after', events: ['insert'], function: null },
  ]);

  const view = s.tables.find((x) => x.id === 'order_summary');
  assert.equal(view.kind, 'view');
  assert.deepEqual(view.dependsOn, ['orders', 'customers']);
  assert.ok(view.definition.includes('SELECT orders.id, customers.email FROM orders'));

  const logs = s.tables.find((x) => x.id === 'logs');
  // sql-schema.mjs treats SQLite AUTOINCREMENT as a keyword only
  // (INTEGER PRIMARY KEY already aliases the rowid), so generated stays false
  assert.equal(logs.columns.find((c) => c.name === 'id').generated, false);
  assert.equal(logs.columns.find((c) => c.name === 'id').primaryKey, true);
  // sqlite_sequence is bookkeeping and must not appear
  assert.equal(s.tables.some((x) => x.id === 'sqlite_sequence'), false);

  // the same database from a plain path and from a file: URL
  const a = await readLive(dbPath);
  const b = await readLive(`file://${dbPath}`);
  assert.deepEqual(a.tables.map((x) => x.id).sort(), ['customers', 'logs', 'order_summary', 'orders']);
  assert.deepEqual(b.tables.map((x) => x.id).sort(), ['customers', 'logs', 'order_summary', 'orders']);

  // a file that is not a database gets the same plain words from either reader
  const notDb = path.join(dir, 'not.db');
  fs.writeFileSync(notDb, 'this is not a database');
  await assert.rejects(readLive(`sqlite:${notDb}`), {
    message: `"${notDb}" is not a SQLite database.`,
  });
});

test('readLive: SQLite errors in plain words', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbplan-sqlite-err-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const missing = path.join(dir, 'nope.db');
  await assert.rejects(readLive(`sqlite:${missing}`), {
    message: `There is no file at "${missing}". Check the path and try again.`,
  });
  await assert.rejects(readLive('oracle://host/db'), {
    message: 'Cannot read "oracle://host/db": use a postgres://, postgresql:// or mysql:// URL, a sqlite: URL, or the path of a SQLite file.',
  });
});

// ---------------------------------------------------------------------------
// Postgres through a fake psql
// ---------------------------------------------------------------------------

const PG_TABLES = [
  { schema: 'public', name: 'orders', kind: 'r', rls: true, rls_forced: false, rows: 1200, bytes: 98304, comment: 'Customer orders', options: null, definition: null },
  { schema: 'public', name: 'order_summary', kind: 'v', rls: false, rls_forced: false, rows: 0, bytes: 0, comment: null, options: ['security_invoker=true'], definition: ' SELECT orders.id FROM orders' },
  { schema: 'auth', name: 'users', kind: 'r', rls: true, rls_forced: false, rows: 50, bytes: 8192, comment: null, options: null, definition: null },
  { schema: 'public', name: 'schema_migrations', kind: 'r', rls: false, rls_forced: false, rows: 3, bytes: 8192, comment: null, options: null, definition: null },
];
const PG_COLUMNS = [
  { schema: 'public', table_name: 'orders', name: 'id', type: 'uuid', not_null: true, default: 'gen_random_uuid()', comment: null, identity: '', generated: '' },
  { schema: 'public', table_name: 'orders', name: 'customer_id', type: 'uuid', not_null: true, default: null, comment: null, identity: '', generated: '' },
  { schema: 'public', table_name: 'orders', name: 'status', type: 'order_status', not_null: false, default: null, comment: null, identity: '', generated: '' },
  { schema: 'public', table_name: 'orders', name: 'total', type: 'numeric(10,2)', not_null: false, default: null, comment: null, identity: '', generated: '' },
  { schema: 'public', table_name: 'order_summary', name: 'id', type: 'uuid', not_null: true, default: null, comment: null, identity: '', generated: '' },
  { schema: 'auth', table_name: 'users', name: 'id', type: 'uuid', not_null: true, default: null, comment: null, identity: '', generated: '' },
];
const PG_CONSTRAINTS = [
  { schema: 'public', table_name: 'orders', name: 'orders_pkey', type: 'p', columns: ['id'], ref_schema: null, ref_table: null, ref_columns: null, on_delete: null, on_update: null, expression: null },
  { schema: 'public', table_name: 'orders', name: 'orders_customer_fk', type: 'f', columns: ['customer_id'], ref_schema: 'auth', ref_table: 'users', ref_columns: ['id'], on_delete: 'c', on_update: 'a', expression: null },
  { schema: 'public', table_name: 'orders', name: 'orders_total_check', type: 'c', columns: null, ref_schema: null, ref_table: null, ref_columns: null, on_delete: null, on_update: null, expression: '(total >= 0)' },
];
const PG_INDEXES = [
  { schema: 'public', table_name: 'orders', name: 'orders_total_idx', unique: false, where: null, method: 'btree', columns: ['total'] },
];
const PG_POLICIES = [
  { schema: 'public', table_name: 'orders', name: 'orders_select', command: 'r', permissive: true, roles: ['authenticated'], using: '(auth.uid() = customer_id)', check: null },
];
const PG_TRIGGERS = [
  { schema: 'public', table_name: 'orders', name: 'orders_touch', tgtype: 6, function: 'touch_updated_at' },
];
const PG_FUNCTIONS = [
  { schema: 'public', name: 'touch_updated_at', language: 'plpgsql', security_definer: false, config: null, returns: 'trigger', definition: 'CREATE OR REPLACE FUNCTION public.touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $function$ BEGIN RETURN NEW; END; $function$' },
];
const PG_ENUMS = [
  { schema: 'public', name: 'order_status', values: ['pending', 'paid'] },
];

function pgResponses() {
  const j = (x) => JSON.stringify(x) + '\n';
  return [
    { match: 'relrowsecurity', stdout: j(PG_TABLES) },
    { match: 'attnotnull', stdout: j(PG_COLUMNS) },
    { match: 'contype', stdout: j(PG_CONSTRAINTS) },
    { match: 'indisunique', stdout: j(PG_INDEXES) },
    { match: 'polname', stdout: j(PG_POLICIES) },
    { match: 'tgtype', stdout: j(PG_TRIGGERS) },
    { match: 'prosecdef', stdout: j(PG_FUNCTIONS) },
    { match: 'typtype', stdout: j(PG_ENUMS) },
  ];
}

const PG_URL = 'postgres://bob:s3cret@db.example.com:5433/shop?sslmode=require';

test('readLive postgres: psql args and env carry no password in arguments', async (t) => {
  const fake = makeFakeBin(t, ['psql']);
  fake.setResponses(pgResponses());
  await readLive(PG_URL);
  const log = fake.readLog();
  assert.equal(log.length, 8);
  for (const rec of log) {
    assert.deepEqual(rec.argv.slice(0, 6), ['-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c']);
    assert.equal(typeof rec.argv[6], 'string');
    assert.equal(rec.argv.length, 7);
    assert.equal(JSON.stringify(rec.argv).includes('s3cret'), false, 'password in args');
  }
  const env = log[0].env;
  assert.equal(env.PGHOST, 'db.example.com');
  assert.equal(env.PGPORT, '5433');
  assert.equal(env.PGUSER, 'bob');
  assert.equal(env.PGPASSWORD, 's3cret');
  assert.equal(env.PGDATABASE, 'shop');
  assert.equal(env.PGSSLMODE, 'require');
  assert.equal(env.PGOPTIONS, '-c default_transaction_read_only=on -c statement_timeout=15000');
  assert.equal(env.PGCONNECT_TIMEOUT, '10');
  // the queries are read-only catalog queries
  assert.ok(log[0].argv[6].includes('pg_class'));
  assert.ok(log.every((rec) => !/insert |update |delete |drop |alter /i.test(rec.argv[6])));
});

test('readLive postgres: result matches the contract', async (t) => {
  const fake = makeFakeBin(t, ['psql']);
  fake.setResponses(pgResponses());
  const s = await readLive(PG_URL);
  assert.equal(s.dialect, 'postgres');
  assert.equal(s.source, 'live');
  assert.deepEqual(s.warnings, []);
  assert.deepEqual(s.tables.map((x) => x.id).sort(), ['auth.users', 'order_summary', 'orders']);

  const orders = s.tables.find((x) => x.id === 'orders');
  assert.equal(orders.kind, 'table');
  assert.equal(orders.external, false);
  assert.equal(orders.comment, 'Customer orders');
  assert.deepEqual(orders.rls, { enabled: true, forced: false });
  assert.deepEqual(orders.stats, { rows: 1200, bytes: 98304 });
  assert.deepEqual(orders.primaryKey, ['id']);
  assert.equal(orders.columns.length, 4);
  const idCol = orders.columns.find((c) => c.name === 'id');
  assert.equal(idCol.primaryKey, true);
  assert.equal(idCol.nullable, false);
  assert.equal(idCol.default, 'gen_random_uuid()');
  assert.equal(orders.columns.find((c) => c.name === 'status').enum, 'order_status');
  assert.deepEqual(orders.foreignKeys, [
    { name: 'orders_customer_fk', columns: ['customer_id'], refTable: 'auth.users', refColumns: ['id'], onDelete: 'cascade', onUpdate: 'no action' },
  ]);
  assert.deepEqual(orders.checks, [{ name: 'orders_total_check', expression: '(total >= 0)' }]);
  assert.deepEqual(orders.indexes, [
    { name: 'orders_total_idx', columns: ['total'], unique: false, where: null, method: 'btree' },
  ]);
  assert.deepEqual(orders.policies, [
    { name: 'orders_select', command: 'select', permissive: true, roles: ['authenticated'], using: '(auth.uid() = customer_id)', check: null, file: null, line: null },
  ]);
  assert.deepEqual(orders.triggers, [
    { name: 'orders_touch', timing: 'before', events: ['insert'], function: 'touch_updated_at' },
  ]);

  const view = s.tables.find((x) => x.id === 'order_summary');
  assert.equal(view.kind, 'view');
  assert.deepEqual(view.options, { security_invoker: true });
  assert.deepEqual(view.dependsOn, ['orders']);

  // auth.users is a Supabase internal schema: external stub only, because the FK references it
  const authUsers = s.tables.find((x) => x.id === 'auth.users');
  assert.equal(authUsers.external, true);
  // bookkeeping table filtered out
  assert.equal(s.tables.some((x) => x.id === 'schema_migrations'), false);

  assert.deepEqual(s.enums, [{ id: 'order_status', name: 'order_status', values: ['pending', 'paid'], file: null, line: null }]);
  assert.equal(s.functions.length, 1);
  assert.deepEqual(
    (({ id, name, language, securityDefiner, searchPathSet, returns, tables }) => ({ id, name, language, securityDefiner, searchPathSet, returns, tables }))(s.functions[0]),
    { id: 'touch_updated_at', name: 'touch_updated_at', language: 'plpgsql', securityDefiner: false, searchPathSet: false, returns: 'trigger', tables: [] }
  );
});

test('readLive postgres: schemas option includes Supabase internals on request', async (t) => {
  const fake = makeFakeBin(t, ['psql']);
  fake.setResponses(pgResponses());
  const s = await readLive(PG_URL, { schemas: ['auth'] });
  assert.deepEqual(s.tables.map((x) => x.id), ['auth.users']);
  assert.equal(s.tables[0].external, false);
  assert.equal(s.tables[0].columns.length, 1);
});

test('readLive postgres: wrong password, unreachable host, generic error', async (t) => {
  const fake = makeFakeBin(t, ['psql']);
  fake.setResponses([
    { match: 'relrowsecurity', code: 2, stderr: 'psql: error: FATAL:  password authentication failed for user "bob"\n' },
  ]);
  await assert.rejects(readLive(PG_URL), {
    message: 'The database rejected the password for user "bob" at db.example.com:5433. Check the password in the URL.',
  });

  fake.setResponses([
    { match: 'relrowsecurity', code: 2, stderr: 'psql: error: connection to server at "db.example.com", port 5433 failed: Connection refused\n' },
  ]);
  await assert.rejects(readLive(PG_URL), {
    message: 'Cannot reach the database at db.example.com:5433. Check that the host name is right and that the database allows connections from this machine.',
  });

  // a chatty client that echoes the password: the error must still redact it
  fake.setResponses([
    { match: 'relrowsecurity', code: 2, stderr: 'psql: weird failure s3cret happened\n' },
  ]);
  await assert.rejects(readLive(PG_URL), (e) => {
    assert.equal(e.message.includes('s3cret'), false);
    assert.ok(e.message.includes('***'));
    return true;
  });
});

test('readLive postgres: missing psql gives an install hint', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbplan-nopath-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const oldPath = process.env.PATH;
  process.env.PATH = dir; // no psql here
  t.after(() => { process.env.PATH = oldPath; });
  await assert.rejects(readLive(PG_URL), {
    message: 'The psql program is not installed. Install the PostgreSQL client tools (Ubuntu: sudo apt install postgresql-client, macOS: brew install libpq) and try again.',
  });
});

test('readLive postgres: a connection attempt gives up after 10 seconds', async (t) => {
  const fake = makeFakeBin(t, ['psql']);
  fake.setResponses([{ match: 'relrowsecurity', sleep: 60000 }]);
  const start = Date.now();
  await assert.rejects(readLive(PG_URL), {
    message: 'The connection to db.example.com:5433 gave up after 10 seconds. Check the host and port, and that the database is reachable from this machine.',
  });
  const elapsed = Date.now() - start;
  // room on slow machines: the give-up is 10 s, the bound is not tight
  assert.ok(elapsed >= 9000 && elapsed < 30000, `elapsed ${elapsed}ms`);
});

// ---------------------------------------------------------------------------
// MySQL through a fake mysql / mariadb
// ---------------------------------------------------------------------------

const MY_URL = 'mysql://alice:pw99@mysql.example.com:3307/shop';

function myResponses() {
  return [
    {
      match: 'information_schema.TABLES',
      stdout:
        'orders\tBASE TABLE\t1200\t98304\t0\tCustomer orders\n' +
        'customers\tBASE TABLE\t50\t8192\t0\t\n' +
        'order_summary\tVIEW\tNULL\tNULL\tNULL\tNULL\n' +
        'schema_migrations\tBASE TABLE\t3\t8192\t0\t\n',
    },
    {
      match: 'information_schema.COLUMNS',
      stdout:
        'orders\tid\tbigint(20)\tNO\tNULL\tauto_increment\t\n' +
        'orders\tcustomer_id\tbigint(20)\tNO\tNULL\t\t\n' +
        "orders\tstatus\tenum('pending','paid')\tNO\tpending\t\t\n" +
        'orders\ttotal\tdecimal(10,2)\tYES\tNULL\t\t\n' +
        'customers\tid\tbigint(20)\tNO\tNULL\tauto_increment\t\n' +
        'order_summary\tid\tbigint(20)\tNO\tNULL\t\t\n',
    },
    {
      match: 'information_schema.STATISTICS',
      stdout:
        'orders\tPRIMARY\t0\t1\tid\n' +
        'customers\tPRIMARY\t0\t1\tid\n' +
        'orders\torders_customer_idx\t1\t1\tcustomer_id\n' +
        'orders\torders_status_uniq\t0\t1\tstatus\n',
    },
    {
      match: 'information_schema.KEY_COLUMN_USAGE',
      stdout: 'orders\torders_customer_fk\tcustomer_id\tcustomers\tid\t1\n',
    },
    {
      match: 'information_schema.REFERENTIAL_CONSTRAINTS',
      stdout: 'orders_customer_fk\torders\tCASCADE\tRESTRICT\n',
    },
    {
      match: 'information_schema.TRIGGERS',
      stdout: 'orders\torders_touch\tINSERT\tBEFORE\n',
    },
    {
      match: 'information_schema.VIEWS',
      stdout: 'order_summary\tselect orders.id from orders\tDEFINER\n',
    },
    {
      match: 'information_schema.ROUTINES',
      stdout: 'orders_total\tFUNCTION\tDEFINER\tselect 1\n',
    },
  ];
}

test('readLive mysql: args and env carry no password in arguments', async (t) => {
  const fake = makeFakeBin(t, ['mysql']);
  fake.setResponses(myResponses());
  await readLive(MY_URL);
  const log = fake.readLog();
  assert.equal(log.length, 8);
  for (const rec of log) {
    assert.equal(rec.argv.length, 12);
    assert.deepEqual(rec.argv.slice(0, 9), [
      '-h', 'mysql.example.com',
      '-P', '3307',
      '-u', 'alice',
      '--connect-timeout=10',
      '-B', '-N',
    ]);
    assert.equal(rec.argv[9], '-e');
    assert.ok(rec.argv[10].startsWith('START TRANSACTION READ ONLY; '));
    assert.equal(rec.argv[11], 'shop');
    assert.equal(JSON.stringify(rec.argv).includes('pw99'), false, 'password in args');
  }
  assert.equal(log[0].env.MYSQL_PWD, 'pw99');
  assert.ok(log[0].argv[10].includes('information_schema.TABLES'));
});

test('readLive mysql: result matches the contract', async (t) => {
  const fake = makeFakeBin(t, ['mysql']);
  fake.setResponses(myResponses());
  const s = await readLive(MY_URL);
  assert.equal(s.dialect, 'mysql');
  assert.equal(s.source, 'live');
  assert.deepEqual(s.warnings, []);
  assert.deepEqual(s.tables.map((x) => x.id).sort(), ['customers', 'order_summary', 'orders']);

  const orders = s.tables.find((x) => x.id === 'orders');
  assert.equal(orders.schema, null);
  assert.equal(orders.kind, 'table');
  assert.equal(orders.comment, 'Customer orders');
  assert.deepEqual(orders.stats, { rows: 1200, bytes: 98304 });
  assert.deepEqual(orders.primaryKey, ['id']);
  assert.deepEqual(orders.uniques, [{ name: 'orders_status_uniq', columns: ['status'] }]);
  assert.deepEqual(orders.indexes, [
    { name: 'orders_customer_idx', columns: ['customer_id'], unique: false, where: null, method: null },
  ]);
  assert.deepEqual(orders.foreignKeys, [
    { name: 'orders_customer_fk', columns: ['customer_id'], refTable: 'customers', refColumns: ['id'], onDelete: 'cascade', onUpdate: 'restrict' },
  ]);
  assert.deepEqual(orders.triggers, [
    { name: 'orders_touch', timing: 'before', events: ['insert'], function: null },
  ]);
  const idCol = orders.columns.find((c) => c.name === 'id');
  assert.equal(idCol.type, 'bigint(20)');
  assert.equal(idCol.nullable, false);
  assert.equal(idCol.generated, true);
  assert.equal(idCol.primaryKey, true);
  const status = orders.columns.find((c) => c.name === 'status');
  assert.equal(status.type, "enum('pending','paid')");
  assert.equal(status.enum, 'orders.status');
  assert.equal(status.default, 'pending');
  assert.equal(orders.columns.find((c) => c.name === 'total').nullable, true);

  const view = s.tables.find((x) => x.id === 'order_summary');
  assert.equal(view.kind, 'view');
  assert.deepEqual(view.options, { security_invoker: false });
  assert.equal(view.definition, 'select orders.id from orders');
  assert.deepEqual(view.dependsOn, ['orders']);
  assert.equal(view.stats, null);

  assert.deepEqual(s.enums, [
    { id: 'orders.status', name: 'orders.status', values: ['pending', 'paid'], file: null, line: null },
  ]);
  assert.equal(s.functions.length, 1);
  assert.equal(s.functions[0].id, 'orders_total');
  assert.equal(s.functions[0].securityDefiner, true);
  assert.equal(s.tables.some((x) => x.id === 'schema_migrations'), false);
});

test('readLive mysql: falls back to mariadb when mysql is missing', async (t) => {
  // PATH holds only the fake bin, so a real mysql installed on the machine
  // cannot answer instead of the missing one
  const fake = makeFakeBin(t, ['mariadb'], { path: 'replace' });
  fake.setResponses(myResponses());
  const s = await readLive(MY_URL);
  assert.deepEqual(s.tables.map((x) => x.id).sort(), ['customers', 'order_summary', 'orders']);
  const log = fake.readLog();
  assert.equal(log.length, 8);
  // the fake started is the mariadb one, whatever the platform calls it
  const started = String(log[0].cmd).split(/[\\/]/).pop();
  assert.ok(/^mariadb(\.js)?$/.test(started), `expected the mariadb fake, got ${log[0].cmd}`);
});

test('readLive mysql: wrong password and missing client', async (t) => {
  const fake = makeFakeBin(t, ['mysql']);
  fake.setResponses([
    { match: 'information_schema.TABLES', code: 1, stderr: "ERROR 1045 (28000): Access denied for user 'alice'@'host' (using password: YES)\n" },
  ]);
  await assert.rejects(readLive(MY_URL), {
    message: 'The database rejected the password for user "alice" at mysql.example.com:3307. Check the password in the URL.',
  });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbplan-nopath-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const oldPath = process.env.PATH;
  process.env.PATH = dir;
  t.after(() => { process.env.PATH = oldPath; });
  await assert.rejects(readLive(MY_URL), {
    message: 'The mysql program is not installed. Install the MySQL or MariaDB client tools (Ubuntu: sudo apt install mariadb-client, macOS: brew install mariadb) and try again.',
  });
});
