// Tests for lib/changes.mjs: diffSchemas and gitFacts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { diffSchemas, gitFacts } from '../skills/dbplan/scripts/lib/changes.mjs';

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function col(name, type, extra = {}) {
  return { name, type, nullable: true, default: null, primaryKey: false, unique: false, generated: false, enum: null, comment: null, ...extra };
}

function table(id, extra = {}) {
  return {
    id,
    schema: 'public',
    name: id,
    kind: 'table',
    external: false,
    comment: null,
    columns: [col('id', 'uuid', { primaryKey: true, nullable: false })],
    primaryKey: ['id'],
    foreignKeys: [],
    uniques: [],
    indexes: [],
    checks: [],
    rls: { enabled: false, forced: false },
    policies: [],
    triggers: [],
    definition: null,
    dependsOn: [],
    options: null,
    partitions: 0,
    stats: null,
    file: 'm.sql',
    line: 1,
    ...extra,
  };
}

function schemaOf(tables) {
  return { version: 1, dialect: 'postgres', source: 'code', sources: [], tables, enums: [], functions: [], usage: [], warnings: [] };
}

// ---------------------------------------------------------------------------
// diffSchemas
// ---------------------------------------------------------------------------

test('diffSchemas: no previous schema means no changes', () => {
  assert.deepEqual(diffSchemas(null, schemaOf([table('orders')])), []);
  assert.deepEqual(diffSchemas(undefined, schemaOf([table('orders')])), []);
});

test('diffSchemas: a new table is reported with its creation', () => {
  const before = schemaOf([table('customers')]);
  const after = schemaOf([table('customers'), table('refunds')]);
  assert.deepEqual(diffSchemas(before, after), [
    { table: 'refunds', change: 'new', details: ['Created table refunds'] },
  ]);
});

test('diffSchemas: a removed table is reported', () => {
  const before = schemaOf([table('customers'), table('refunds')]);
  const after = schemaOf([table('customers')]);
  assert.deepEqual(diffSchemas(before, after), [
    { table: 'refunds', change: 'removed', details: ['Removed table refunds'] },
  ]);
});

test('diffSchemas: an added column is reported', () => {
  const before = schemaOf([table('payments')]);
  const after = schemaOf([
    table('payments', { columns: [col('id', 'uuid', { primaryKey: true, nullable: false }), col('refunded_at', 'timestamptz')] }),
  ]);
  assert.deepEqual(diffSchemas(before, after), [
    { table: 'payments', change: 'changed', details: ['Added column refunded_at'] },
  ]);
});

test('diffSchemas: a removed column is reported', () => {
  const before = schemaOf([
    table('payments', { columns: [col('id', 'uuid', { primaryKey: true, nullable: false }), col('refunded_at', 'timestamptz')] }),
  ]);
  const after = schemaOf([table('payments')]);
  assert.deepEqual(diffSchemas(before, after), [
    { table: 'payments', change: 'changed', details: ['Removed column refunded_at'] },
  ]);
});

test('diffSchemas: a type change is reported with both types', () => {
  const before = schemaOf([table('payments', { columns: [col('id', 'uuid', { primaryKey: true, nullable: false }), col('total', 'integer')] })]);
  const after = schemaOf([table('payments', { columns: [col('id', 'uuid', { primaryKey: true, nullable: false }), col('total', 'bigint')] })]);
  assert.deepEqual(diffSchemas(before, after), [
    { table: 'payments', change: 'changed', details: ['Changed column total from integer to bigint'] },
  ]);
});

test('diffSchemas: type aliases that mean the same thing are not a change', () => {
  const before = schemaOf([table('t', { columns: [col('id', 'int4', { primaryKey: true, nullable: false })] })]);
  const after = schemaOf([table('t', { columns: [col('id', 'integer', { primaryKey: true, nullable: false })] })]);
  assert.deepEqual(diffSchemas(before, after), []);
});

test('diffSchemas: nullability changes are reported', () => {
  const before = schemaOf([table('t', { columns: [col('id', 'uuid', { primaryKey: true, nullable: false }), col('note', 'text', { nullable: true })] })]);
  const after = schemaOf([table('t', { columns: [col('id', 'uuid', { primaryKey: true, nullable: false }), col('note', 'text', { nullable: false })] })]);
  assert.deepEqual(diffSchemas(before, after), [
    { table: 't', change: 'changed', details: ['Column note is now required'] },
  ]);
  assert.deepEqual(diffSchemas(after, before), [
    { table: 't', change: 'changed', details: ['Column note is now optional'] },
  ]);
});

test('diffSchemas: a primary key change is reported', () => {
  const before = schemaOf([table('t')]);
  const after = schemaOf([
    table('t', {
      columns: [col('id', 'uuid', { primaryKey: true, nullable: false }), col('tenant_id', 'uuid', { primaryKey: true, nullable: false })],
      primaryKey: ['id', 'tenant_id'],
    }),
  ]);
  assert.deepEqual(diffSchemas(before, after), [
    { table: 't', change: 'changed', details: ['Added column tenant_id', 'Primary key is now (id, tenant_id)'] },
  ]);
});

test('diffSchemas: foreign key additions and removals are reported', () => {
  const fk = { name: null, columns: ['customer_id'], refTable: 'customers', refColumns: ['id'], onDelete: null, onUpdate: null };
  const before = schemaOf([table('orders', { columns: [col('id', 'uuid', { primaryKey: true, nullable: false }), col('customer_id', 'uuid')] })]);
  const after = schemaOf([table('orders', { columns: [col('id', 'uuid', { primaryKey: true, nullable: false }), col('customer_id', 'uuid')], foreignKeys: [fk] })]);
  assert.deepEqual(diffSchemas(before, after), [
    { table: 'orders', change: 'changed', details: ['Added foreign key (customer_id) to customers'] },
  ]);
  assert.deepEqual(diffSchemas(after, before), [
    { table: 'orders', change: 'changed', details: ['Removed foreign key (customer_id) to customers'] },
  ]);
});

test('diffSchemas: row level security changes are reported', () => {
  const before = schemaOf([table('orders')]);
  const after = schemaOf([table('orders', { rls: { enabled: true, forced: false } })]);
  assert.deepEqual(diffSchemas(before, after), [
    { table: 'orders', change: 'changed', details: ['Enabled row level security'] },
  ]);
});

test('diffSchemas: policy changes are reported', () => {
  const before = schemaOf([table('orders')]);
  const after = schemaOf([table('orders', { policies: [{ name: 'read_own', command: 'select' }] })]);
  assert.deepEqual(diffSchemas(before, after), [
    { table: 'orders', change: 'changed', details: ['Added policy read_own'] },
  ]);
});

test('diffSchemas: a changed view definition is reported', () => {
  const before = schemaOf([table('v', { kind: 'view', definition: 'select 1', primaryKey: [], columns: [] })]);
  const after = schemaOf([table('v', { kind: 'view', definition: 'select 2', primaryKey: [], columns: [] })]);
  assert.deepEqual(diffSchemas(before, after), [
    { table: 'v', change: 'changed', details: ['Changed the view definition'] },
  ]);
});

test('diffSchemas: identical schemas give no changes', () => {
  const s = schemaOf([table('orders')]);
  assert.deepEqual(diffSchemas(s, schemaOf([table('orders')])), []);
});

test('diffSchemas: external stubs are ignored', () => {
  const before = schemaOf([table('orders')]);
  const after = schemaOf([table('orders'), table('auth.users', { external: true, schema: 'auth', primaryKey: [], columns: [] })]);
  assert.deepEqual(diffSchemas(before, after), []);
});

test('diffSchemas: bookkeeping tables are ignored', () => {
  const before = schemaOf([table('orders')]);
  const after = schemaOf([table('orders'), table('_prisma_migrations')]);
  assert.deepEqual(diffSchemas(before, after), []);
});

test('diffSchemas: results follow the schema order, removed tables last', () => {
  const before = schemaOf([table('a'), table('b'), table('c')]);
  const after = schemaOf([
    table('b', { columns: [col('id', 'uuid', { primaryKey: true, nullable: false }), col('extra', 'text')] }),
    table('d'),
  ]);
  assert.deepEqual(
    diffSchemas(before, after).map((c) => [c.table, c.change]),
    [
      ['b', 'changed'],
      ['d', 'new'],
      ['a', 'removed'],
      ['c', 'removed'],
    ]
  );
});

// ---------------------------------------------------------------------------
// gitFacts
// ---------------------------------------------------------------------------

function git(cwd, args, env = {}) {
  return execFileSync('git', args, { cwd, encoding: 'utf-8', env: { ...process.env, ...env } });
}

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'dbplan changes test '));
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.email', 't@example.com']);
  git(dir, ['config', 'user.name', 'T']);
  return dir;
}

function commitAll(dir, message, daysAgo) {
  const d = new Date(Date.now() - daysAgo * 86400000);
  const iso = d.toISOString().slice(0, 19);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', message], {
    GIT_AUTHOR_DATE: iso,
    GIT_COMMITTER_DATE: iso,
  });
}

// A schema whose tables live in known files.
function watchSchema() {
  return {
    dialect: 'postgres',
    sources: [{ file: 'supabase/migrations/001.sql', kind: 'sql' }],
    tables: [
      { id: 'orders', name: 'orders', file: 'supabase/migrations/001.sql' },
      { id: 'customers', name: 'customers', file: 'supabase/migrations/001.sql' },
    ],
    usage: [{ table: 'orders', file: 'src/checkout.ts', line: 1, op: 'write', how: 'supabase', columns: [] }],
    functions: [],
  };
}

test('gitFacts: outside a repository it reports unavailable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbplan nogit '));
  const facts = gitFacts(dir, watchSchema());
  assert.equal(facts.available, false);
  assert.deepEqual(facts.uncommitted, []);
  assert.deepEqual(facts.commits, []);
  rmSync(dir, { recursive: true, force: true });
});

test('gitFacts: a recent commit touching a usage file lists its tables', () => {
  const dir = makeRepo();
  mkdirSync(join(dir, 'src'), { recursive: true });
  mkdirSync(join(dir, 'supabase/migrations'), { recursive: true });
  writeFileSync(join(dir, 'src/checkout.ts'), '// v1\n');
  writeFileSync(join(dir, 'supabase/migrations/001.sql'), 'select 1;\n');
  writeFileSync(join(dir, 'README.md'), 'hi\n');
  commitAll(dir, 'Initial', 30);
  writeFileSync(join(dir, 'src/checkout.ts'), '// v2\n');
  commitAll(dir, 'Change checkout', 2);

  const facts = gitFacts(dir, watchSchema(), { days: 14, maxCommits: 20 });
  assert.equal(facts.available, true);
  assert.equal(facts.commits.length, 1);
  assert.equal(facts.commits[0].subject, 'Change checkout');
  assert.deepEqual(facts.commits[0].files, ['src/checkout.ts']);
  assert.deepEqual(facts.commits[0].tables, ['orders']);
  assert.match(facts.commits[0].short, /^[0-9a-f]{7,}$/);
  rmSync(dir, { recursive: true, force: true });
});

test('gitFacts: commits older than the window are excluded', () => {
  const dir = makeRepo();
  mkdirSync(join(dir, 'supabase/migrations'), { recursive: true });
  writeFileSync(join(dir, 'supabase/migrations/001.sql'), 'select 1;\n');
  commitAll(dir, 'Old schema work', 30);
  const facts = gitFacts(dir, watchSchema(), { days: 14, maxCommits: 20 });
  assert.equal(facts.available, true);
  assert.deepEqual(facts.commits, []);
  rmSync(dir, { recursive: true, force: true });
});

test('gitFacts: commits touching unrelated files are excluded', () => {
  const dir = makeRepo();
  writeFileSync(join(dir, 'README.md'), 'hi\n');
  commitAll(dir, 'Docs only', 1);
  const facts = gitFacts(dir, watchSchema(), { days: 14, maxCommits: 20 });
  assert.deepEqual(facts.commits, []);
  rmSync(dir, { recursive: true, force: true });
});

test('gitFacts: a commit touching the schema file lists every table it defines', () => {
  const dir = makeRepo();
  mkdirSync(join(dir, 'supabase/migrations'), { recursive: true });
  writeFileSync(join(dir, 'supabase/migrations/001.sql'), 'select 1;\n');
  commitAll(dir, 'Schema', 1);
  const facts = gitFacts(dir, watchSchema(), { days: 14, maxCommits: 20 });
  assert.equal(facts.commits.length, 1);
  assert.deepEqual(facts.commits[0].tables.sort(), ['customers', 'orders']);
  rmSync(dir, { recursive: true, force: true });
});

test('gitFacts: uncommitted modifications and untracked files are listed', () => {
  const dir = makeRepo();
  mkdirSync(join(dir, 'src'), { recursive: true });
  mkdirSync(join(dir, 'supabase/migrations'), { recursive: true });
  writeFileSync(join(dir, 'src/checkout.ts'), '// v1\n');
  writeFileSync(join(dir, 'supabase/migrations/001.sql'), 'select 1;\n');
  commitAll(dir, 'Initial', 1);
  writeFileSync(join(dir, 'src/checkout.ts'), '// v2\n');
  writeFileSync(join(dir, 'supabase/migrations/002.sql'), 'select 2;\n');

  const facts = gitFacts(dir, watchSchema(), { days: 14, maxCommits: 20 });
  const byFile = Object.fromEntries(facts.uncommitted.map((u) => [u.file, u]));
  assert.equal(byFile['src/checkout.ts'].status, 'modified');
  assert.deepEqual(byFile['src/checkout.ts'].tables, ['orders']);
  // 002.sql is not a file any table lives in, so it is not listed
  assert.equal(byFile['supabase/migrations/002.sql'], undefined);
  rmSync(dir, { recursive: true, force: true });
});

test('gitFacts: an untracked watch file is listed as untracked', () => {
  const dir = makeRepo();
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'README.md'), 'hi\n');
  commitAll(dir, 'Initial', 1);
  writeFileSync(join(dir, 'src/checkout.ts'), '// new\n');
  const facts = gitFacts(dir, watchSchema(), { days: 14, maxCommits: 20 });
  assert.deepEqual(facts.uncommitted, [{ file: 'src/checkout.ts', status: 'untracked', tables: ['orders'] }]);
  rmSync(dir, { recursive: true, force: true });
});

test('gitFacts: at most maxCommits commits are returned', () => {
  const dir = makeRepo();
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src/checkout.ts'), '// v0\n');
  commitAll(dir, 'c0', 10);
  for (let i = 1; i <= 25; i++) {
    writeFileSync(join(dir, 'src/checkout.ts'), `// v${i}\n`);
    commitAll(dir, `c${i}`, 10);
  }
  const facts = gitFacts(dir, watchSchema(), { days: 14, maxCommits: 20 });
  assert.equal(facts.commits.length, 20);
  assert.equal(facts.commits[0].subject, 'c25');
  rmSync(dir, { recursive: true, force: true });
});
