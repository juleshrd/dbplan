// Tests for skills/dbplan/scripts/lib/drift.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { compareSchemas, isBookkeepingTable, normalizeType } from '../skills/dbplan/scripts/lib/drift.mjs';
import { emptySchema } from '../skills/dbplan/scripts/lib/model.mjs';

function column(over = {}) {
  return {
    name: 'c', type: 'text', nullable: true, default: null,
    primaryKey: false, unique: false, generated: false, enum: null, comment: null,
    ...over,
  };
}

function table(over = {}) {
  return {
    id: 't', schema: 'public', name: 't', kind: 'table', external: false, comment: null,
    columns: [], primaryKey: [], foreignKeys: [], uniques: [], indexes: [], checks: [],
    rls: { enabled: false, forced: false }, policies: [], triggers: [],
    definition: null, dependsOn: [], stats: null, file: 'a.sql', line: 1,
    ...over,
  };
}

function policy(over = {}) {
  return {
    name: 'read_own', command: 'select', permissive: true, roles: ['public'],
    using: null, check: null, file: 'a.sql', line: 1,
    ...over,
  };
}

function schemaWith(tables, dialect = 'postgres') {
  const s = emptySchema(dialect);
  s.tables = tables;
  return s;
}

test('normalizeType: Postgres aliases compare equal', () => {
  assert.equal(normalizeType('int4'), 'integer');
  assert.equal(normalizeType('integer'), 'integer');
  assert.equal(normalizeType('INT'), 'integer');
  assert.equal(normalizeType('int8'), 'bigint');
  assert.equal(normalizeType('int2'), 'smallint');
  assert.equal(normalizeType('bool'), 'boolean');
  assert.equal(normalizeType('boolean'), 'boolean');
  assert.equal(normalizeType('varchar(255)'), 'character varying(255)');
  assert.equal(normalizeType('character varying(255)'), 'character varying(255)');
  assert.equal(normalizeType('VARCHAR'), 'character varying');
  assert.equal(normalizeType('timestamptz'), 'timestamp with time zone');
  assert.equal(normalizeType('timestamp with time zone'), 'timestamp with time zone');
  assert.equal(normalizeType('timestamp'), 'timestamp without time zone');
  assert.equal(normalizeType('timestamp without time zone'), 'timestamp without time zone');
  assert.equal(normalizeType('timestamp(3)'), 'timestamp(3) without time zone');
  assert.equal(normalizeType('timestamp(3) with time zone'), 'timestamp(3) with time zone');
  assert.equal(normalizeType('serial'), 'integer');
  assert.equal(normalizeType('bigserial'), 'bigint');
  assert.equal(normalizeType('smallserial'), 'smallint');
  assert.equal(normalizeType('float8'), 'double precision');
  assert.equal(normalizeType('double precision'), 'double precision');
  assert.equal(normalizeType('float4'), 'real');
  assert.equal(normalizeType('decimal(10, 2)'), 'numeric(10,2)');
  assert.equal(normalizeType('numeric(10,2)'), 'numeric(10,2)');
  assert.equal(normalizeType('text[]'), 'text[]');
  assert.equal(normalizeType(''), '');
  assert.equal(normalizeType(null), '');
});

test('normalizeType: MySQL aliases, display widths and tinyint(1)', () => {
  assert.equal(normalizeType('tinyint(1)', 'mysql'), 'boolean');
  assert.equal(normalizeType('boolean', 'mysql'), 'boolean');
  assert.equal(normalizeType('tinyint(4)', 'mysql'), 'smallint');
  assert.equal(normalizeType('int(11)', 'mysql'), 'integer');
  assert.equal(normalizeType('bigint(20)', 'mysql'), 'bigint');
  assert.equal(normalizeType('int unsigned', 'mysql'), 'integer unsigned');
  assert.equal(normalizeType('varchar(255)', 'mysql'), 'character varying(255)');
  assert.equal(normalizeType('double', 'mysql'), 'double precision');
  assert.equal(normalizeType('float', 'mysql'), 'real');
  assert.equal(normalizeType('datetime', 'mysql'), 'timestamp without time zone');
  assert.equal(normalizeType('decimal(10,2)', 'mysql'), 'numeric(10,2)');
  assert.equal(normalizeType("enum('a','b')", 'mysql'), "enum('a','b')");
  assert.equal(normalizeType("enum('a', 'b')", 'mysql'), "enum('a','b')");
  assert.equal(normalizeType('longtext', 'mysql'), 'text');
});

test('normalizeType: SQLite affinities', () => {
  assert.equal(normalizeType('INTEGER', 'sqlite'), 'integer');
  assert.equal(normalizeType('INT', 'sqlite'), 'integer');
  assert.equal(normalizeType('UNSIGNED BIG INT', 'sqlite'), 'integer');
  assert.equal(normalizeType('varchar(255)', 'sqlite'), 'text');
  assert.equal(normalizeType('TEXT', 'sqlite'), 'text');
  assert.equal(normalizeType('CLOB', 'sqlite'), 'text');
  assert.equal(normalizeType('REAL', 'sqlite'), 'real');
  assert.equal(normalizeType('FLOAT', 'sqlite'), 'real');
  assert.equal(normalizeType('DOUBLE PRECISION', 'sqlite'), 'real');
  assert.equal(normalizeType('BLOB', 'sqlite'), 'blob');
  assert.equal(normalizeType('BOOLEAN', 'sqlite'), 'numeric');
  assert.equal(normalizeType('DATETIME', 'sqlite'), 'numeric');
  assert.equal(normalizeType('numeric(10,2)', 'sqlite'), 'numeric');
});

test('isBookkeepingTable: exact answers', () => {
  assert.equal(isBookkeepingTable('_prisma_migrations'), true);
  assert.equal(isBookkeepingTable('schema_migrations'), true);
  assert.equal(isBookkeepingTable('__drizzle_migrations'), true);
  assert.equal(isBookkeepingTable('d1_migrations'), true);
  assert.equal(isBookkeepingTable('sqlite_sequence'), true);
  assert.equal(isBookkeepingTable('sqlite_stat1'), true);
  assert.equal(isBookkeepingTable('knex_migrations'), true);
  assert.equal(isBookkeepingTable('knex_migrations_lock'), true);
  assert.equal(isBookkeepingTable('flyway_schema_history'), true);
  assert.equal(isBookkeepingTable('goose_db_version'), true);
  assert.equal(isBookkeepingTable('alembic_version'), true);
  assert.equal(isBookkeepingTable('ar_internal_metadata'), true);
  assert.equal(isBookkeepingTable('supabase_migrations.schema'), true);
  assert.equal(isBookkeepingTable('supabase_migrations.anything'), true);
  assert.equal(isBookkeepingTable('public.schema_migrations'), true);
  assert.equal(isBookkeepingTable('SCHEMA_MIGRATIONS'), true);
  assert.equal(isBookkeepingTable('orders'), false);
  assert.equal(isBookkeepingTable('public.orders'), false);
  assert.equal(isBookkeepingTable('migrations'), false);
  assert.equal(isBookkeepingTable('schema_migrations_archive'), false);
  assert.equal(isBookkeepingTable(null), false);
  assert.equal(isBookkeepingTable(''), false);
});

test('compareSchemas: identical schemas give no drift', () => {
  const tables = [
    table({
      id: 'orders', name: 'orders',
      columns: [column({ name: 'id', type: 'integer', nullable: false, primaryKey: true })],
      primaryKey: ['id'],
      indexes: [{ name: 'orders_id_idx', columns: ['id'], unique: false, where: null, method: null }],
      rls: { enabled: true, forced: false },
    }),
  ];
  assert.deepEqual(compareSchemas(schemaWith(tables), schemaWith(tables)), []);
});

test('compareSchemas: missing-in-db exact drift', () => {
  const code = schemaWith([table({ id: 'orders', name: 'orders' })]);
  const live = schemaWith([]);
  assert.deepEqual(compareSchemas(code, live), [
    {
      id: 'missing-in-db:orders',
      kind: 'missing-in-db',
      table: 'orders',
      column: null,
      title: 'Orders is missing in the database',
      detail: 'The code creates the table orders, but the live database does not have it.',
    },
  ]);
});

test('compareSchemas: missing-in-code exact drift', () => {
  const code = schemaWith([]);
  const live = schemaWith([table({ id: 'orders', name: 'orders' })]);
  assert.deepEqual(compareSchemas(code, live), [
    {
      id: 'missing-in-code:orders',
      kind: 'missing-in-code',
      table: 'orders',
      column: null,
      title: 'Orders is missing in the code',
      detail: 'The live database has the table orders, but the code does not create it.',
    },
  ]);
});

test('compareSchemas: column missing on either side', () => {
  const code = schemaWith([
    table({ id: 'orders', name: 'orders', columns: [column({ name: 'id', type: 'integer' }), column({ name: 'total', type: 'numeric' })] }),
  ]);
  const live = schemaWith([
    table({ id: 'orders', name: 'orders', columns: [column({ name: 'id', type: 'integer' }), column({ name: 'note', type: 'text' })] }),
  ]);
  assert.deepEqual(compareSchemas(code, live), [
    {
      id: 'column-missing-in-db:orders:total',
      kind: 'column-missing-in-db',
      table: 'orders',
      column: 'total',
      title: 'Column total is missing in the database',
      detail: 'The code has column total on orders, but the live database does not.',
    },
    {
      id: 'column-missing-in-code:orders:note',
      kind: 'column-missing-in-code',
      table: 'orders',
      column: 'note',
      title: 'Column note is missing in the code',
      detail: 'The live database has column note on orders, but the code does not.',
    },
  ]);
});

test('compareSchemas: type-differs exact drift', () => {
  const code = schemaWith([
    table({ id: 'orders', name: 'orders', columns: [column({ name: 'id', type: 'integer' })] }),
  ]);
  const live = schemaWith([
    table({ id: 'orders', name: 'orders', columns: [column({ name: 'id', type: 'bigint' })] }),
  ]);
  assert.deepEqual(compareSchemas(code, live), [
    {
      id: 'type-differs:orders:id',
      kind: 'type-differs',
      table: 'orders',
      column: 'id',
      title: 'Column id has a different type in the database',
      detail: 'The code says integer for orders.id, the live database has bigint.',
    },
  ]);
});

test('compareSchemas: type aliases produce no drift', () => {
  const pairs = [
    ['int4', 'integer', 'postgres'],
    ['varchar(255)', 'character varying(255)', 'postgres'],
    ['bool', 'boolean', 'postgres'],
    ['timestamptz', 'timestamp with time zone', 'postgres'],
    ['serial', 'integer', 'postgres'],
    ['timestamp', 'timestamp without time zone', 'postgres'],
    ['tinyint(1)', 'boolean', 'mysql'],
    ['int(11)', 'integer', 'mysql'],
    ['datetime', 'timestamp without time zone', 'mysql'],
  ];
  for (const [a, b, dialect] of pairs) {
    const code = schemaWith([table({ id: 't', name: 't', columns: [column({ name: 'c', type: a })] })], dialect);
    const live = schemaWith([table({ id: 't', name: 't', columns: [column({ name: 'c', type: b })] })], dialect);
    assert.deepEqual(compareSchemas(code, live), [], `${a} vs ${b} (${dialect})`);
  }
  // SQLite affinities
  const code = schemaWith([table({ id: 't', name: 't', columns: [column({ name: 'c', type: 'INTEGER' }), column({ name: 'd', type: 'varchar(255)' })] })], 'sqlite');
  const live = schemaWith([table({ id: 't', name: 't', columns: [column({ name: 'c', type: 'INT' }), column({ name: 'd', type: 'TEXT' })] })], 'sqlite');
  assert.deepEqual(compareSchemas(code, live), []);
});

test('compareSchemas: nullable-differs exact drift', () => {
  const code = schemaWith([
    table({ id: 'orders', name: 'orders', columns: [column({ name: 'note', type: 'text', nullable: true })] }),
  ]);
  const live = schemaWith([
    table({ id: 'orders', name: 'orders', columns: [column({ name: 'note', type: 'text', nullable: false })] }),
  ]);
  assert.deepEqual(compareSchemas(code, live), [
    {
      id: 'nullable-differs:orders:note',
      kind: 'nullable-differs',
      table: 'orders',
      column: 'note',
      title: 'Column note allows NULL in one place only',
      detail: 'The code allows NULL in orders.note, the live database forbids it.',
    },
  ]);
});

test('compareSchemas: index-missing-in-db, names ignored, uniques and pk count', () => {
  const code = schemaWith([
    table({
      id: 'orders', name: 'orders',
      columns: [column({ name: 'id', type: 'integer' }), column({ name: 'customer_id', type: 'integer' })],
      primaryKey: ['id'],
      indexes: [{ name: 'code_idx_name', columns: ['customer_id'], unique: false, where: null, method: null }],
    }),
  ]);
  // same columns under a different name: no drift
  const liveSame = schemaWith([
    table({
      id: 'orders', name: 'orders',
      columns: [column({ name: 'id', type: 'integer' }), column({ name: 'customer_id', type: 'integer' })],
      primaryKey: ['id'],
      indexes: [{ name: 'live_idx_name', columns: ['customer_id'], unique: false, where: null, method: null }],
    }),
  ]);
  assert.deepEqual(compareSchemas(code, liveSame), []);
  // unique constraint on the live side covers the code index
  const liveUnique = schemaWith([
    table({
      id: 'orders', name: 'orders',
      columns: [column({ name: 'id', type: 'integer' }), column({ name: 'customer_id', type: 'integer' })],
      primaryKey: ['id'],
      uniques: [{ name: 'u', columns: ['customer_id'] }],
    }),
  ]);
  assert.deepEqual(compareSchemas(code, liveUnique), []);
  // no index at all on the live side: one drift, primary key covered
  const liveNone = schemaWith([
    table({
      id: 'orders', name: 'orders',
      columns: [column({ name: 'id', type: 'integer' }), column({ name: 'customer_id', type: 'integer' })],
      primaryKey: ['id'],
    }),
  ]);
  assert.deepEqual(compareSchemas(code, liveNone), [
    {
      id: 'index-missing-in-db:orders:customer_id',
      kind: 'index-missing-in-db',
      table: 'orders',
      column: null,
      title: 'Index on customer_id is missing in the database',
      detail: 'The code has an index on orders (customer_id), but the live database has no index on those columns.',
    },
  ]);
});

test('compareSchemas: rls-differs exact drift', () => {
  const code = schemaWith([table({ id: 'orders', name: 'orders', rls: { enabled: true, forced: false } })]);
  const live = schemaWith([table({ id: 'orders', name: 'orders', rls: { enabled: false, forced: false } })]);
  assert.deepEqual(compareSchemas(code, live), [
    {
      id: 'rls-differs:orders',
      kind: 'rls-differs',
      table: 'orders',
      column: null,
      title: 'Row level security differs for Orders',
      detail: 'The code enables row level security on orders, the live database has it switched off.',
    },
  ]);
});


test('compareSchemas: forced RLS has an exact drift with both sides', () => {
  const code = schemaWith([table({ id: 'orders', name: 'orders', rls: { enabled: true, forced: true } })]);
  const live = schemaWith([table({ id: 'orders', name: 'orders', rls: { enabled: true, forced: false } })]);
  assert.deepEqual(compareSchemas(code, live), [
    {
      id: 'rls-differs:orders:forced',
      kind: 'rls-differs',
      table: 'orders',
      column: null,
      title: 'FORCE ROW LEVEL SECURITY differs for Orders',
      detail: 'The code forces row level security on orders, the live database does not force it.',
    },
  ]);
});

test('compareSchemas: uncertain code RLS fields suppress only those comparisons', () => {
  const live = schemaWith([table({
    id: 'orders', name: 'orders', rls: { enabled: false, forced: false },
  })]);
  const codeWithUnknown = (field, enabled, forced) => schemaWith([table({
    id: 'orders', name: 'orders',
    rls: { enabled, forced, unknown: [{ file: 'a.sql', line: 1, field }] },
  })]);
  assert.deepEqual(compareSchemas(codeWithUnknown('enabled', true, false), live), []);
  assert.deepEqual(compareSchemas(codeWithUnknown('forced', false, true), live), []);
  assert.deepEqual(compareSchemas(codeWithUnknown('unknown', true, true), live), []);
  assert.deepEqual(
    compareSchemas(codeWithUnknown('enabled', true, true), live).map((d) => d.id),
    ['rls-differs:orders:forced']
  );
  assert.deepEqual(
    compareSchemas(codeWithUnknown('forced', true, true), live).map((d) => d.id),
    ['rls-differs:orders']
  );
});

test('compareSchemas: known policies are compared when code RLS is unknown', () => {
  const code = schemaWith([table({
    id: 'orders', name: 'orders',
    rls: { enabled: true, forced: true, unknown: [{ file: 'a.sql', line: 1, field: 'unknown' }] },
    policies: [policy({ using: 'true' })],
  })]);
  const live = schemaWith([table({
    id: 'orders', name: 'orders', rls: { enabled: false, forced: false },
    policies: [policy({ using: 'false' })],
  })]);
  assert.deepEqual(compareSchemas(code, live).map((d) => d.id), [
    'policy-differs:orders:read_own',
  ]);
});

test('compareSchemas: same RLS with a different USING reports both policies', () => {
  const code = schemaWith([table({
    id: 'orders', name: 'orders', rls: { enabled: true, forced: true },
    policies: [policy({ using: 'auth.uid() = customer_id' })],
  })]);
  const live = schemaWith([table({
    id: 'orders', name: 'orders', rls: { enabled: true, forced: true },
    policies: [policy({ using: 'auth.uid() = other_id' })],
  })]);
  assert.deepEqual(compareSchemas(code, live), [
    {
      id: 'policy-differs:orders:read_own',
      kind: 'policy-differs',
      table: 'orders',
      column: null,
      title: 'Policy read_own differs on Orders',
      detail: 'Code: command select, permissive, roles public, USING auth.uid() = customer_id, CHECK none. Live database: command select, permissive, roles public, USING auth.uid() = other_id, CHECK none.',
    },
  ]);
});

test('compareSchemas: policy role order and SQL formatting do not create drift', () => {
  const code = schemaWith([table({
    id: 'orders', name: 'orders',
    policies: [policy({
      roles: ['authenticated', 'anon'],
      using: '((auth.uid() = customer_id))',
      check: "(status = 'in  progress')",
    })],
  })]);
  const live = schemaWith([table({
    id: 'orders', name: 'orders',
    policies: [policy({
      roles: ['anon', 'authenticated'],
      using: 'auth.uid()=customer_id',
      check: "status='in  progress'",
    })],
  })]);
  assert.deepEqual(compareSchemas(code, live), []);
});

test('compareSchemas: whitespace inside a policy literal remains significant', () => {
  const code = schemaWith([table({
    id: 'orders', name: 'orders', policies: [policy({ using: "status = 'in  progress'" })],
  })]);
  const live = schemaWith([table({
    id: 'orders', name: 'orders', policies: [policy({ using: "status = 'in progress'" })],
  })]);
  assert.deepEqual(compareSchemas(code, live), [
    {
      id: 'policy-differs:orders:read_own',
      kind: 'policy-differs',
      table: 'orders',
      column: null,
      title: 'Policy read_own differs on Orders',
      detail: "Code: command select, permissive, roles public, USING status = 'in  progress', CHECK none. Live database: command select, permissive, roles public, USING status = 'in progress', CHECK none.",
    },
  ]);
});

test('compareSchemas: quoted policy names that differ by case stay distinct', () => {
  const code = schemaWith([table({
    id: 'orders', name: 'orders', policies: [policy({ name: 'ReadOwn' })],
  })]);
  const live = schemaWith([table({
    id: 'orders', name: 'orders', policies: [policy({ name: 'readown' })],
  })]);
  assert.deepEqual(compareSchemas(code, live).map((d) => d.id), [
    'policy-missing-in-db:orders:ReadOwn',
    'policy-missing-in-code:orders:readown',
  ]);
});

test('compareSchemas: policy additions and removals have exact details', () => {
  const code = schemaWith([table({
    id: 'orders', name: 'orders', policies: [policy({ name: 'z_added', using: 'true' })],
  })]);
  const live = schemaWith([table({
    id: 'orders', name: 'orders', policies: [policy({ name: 'a_removed', using: 'false' })],
  })]);
  assert.deepEqual(compareSchemas(code, live), [
    {
      id: 'policy-missing-in-db:orders:z_added',
      kind: 'policy-missing-in-db',
      table: 'orders',
      column: null,
      title: 'Policy z_added is missing in the database',
      detail: 'The code has policy z_added on orders, but the live database does not. Code: command select, permissive, roles public, USING true, CHECK none. Live database: no policy with this name.',
    },
    {
      id: 'policy-missing-in-code:orders:a_removed',
      kind: 'policy-missing-in-code',
      table: 'orders',
      column: null,
      title: 'Policy a_removed is missing in the code',
      detail: 'The live database has policy a_removed on orders, but the code does not. Code: no policy with this name. Live database: command select, permissive, roles public, USING false, CHECK none.',
    },
  ]);
});

test('compareSchemas: policy drift sorting is independent of input order', () => {
  const make = (policies) => schemaWith([table({ id: 'orders', name: 'orders', policies })]);
  const first = compareSchemas(
    make([policy({ name: 'z_added' }), policy({ name: 'a_added' })]),
    make([])
  );
  const second = compareSchemas(
    make([policy({ name: 'a_added' }), policy({ name: 'z_added' })]),
    make([])
  );
  assert.deepEqual(first.map((d) => d.id), [
    'policy-missing-in-db:orders:a_added',
    'policy-missing-in-db:orders:z_added',
  ]);
  assert.deepEqual(first, second);
});

test('compareSchemas: forced RLS and policies respect the live read scope', () => {
  const code = schemaWith([
    table({
      id: 'orders', name: 'orders', rls: { enabled: true, forced: true },
      policies: [policy({ using: 'true' })],
    }),
    table({
      id: 'auth.users', schema: 'auth', name: 'users', rls: { enabled: true, forced: true },
      policies: [policy({ name: 'auth_policy', using: 'true' })],
    }),
  ]);
  const live = schemaWith([
    table({
      id: 'orders', name: 'orders', rls: { enabled: true, forced: true },
      policies: [policy({ using: 'true' })],
    }),
    table({
      id: 'auth.users', schema: 'auth', name: 'users', rls: { enabled: true, forced: false },
      policies: [],
    }),
  ]);
  live.source = 'live';
  live.schemasRead = ['public'];
  assert.deepEqual(compareSchemas(code, live), []);

  const liveOnly = schemaWith([table({ id: 'auth.users', schema: 'auth', name: 'users' })]);
  liveOnly.source = 'live';
  liveOnly.schemasRead = ['public'];
  assert.deepEqual(compareSchemas(schemaWith([]), liveOnly), []);
});

test('compareSchemas: missing policy metadata is not treated as an empty policy list', () => {
  const code = schemaWith([table({
    id: 'orders', name: 'orders', policies: [policy({ using: 'true' })],
  })]);
  const live = schemaWith([table({ id: 'orders', name: 'orders', policies: undefined })]);
  assert.deepEqual(compareSchemas(code, live), []);
});

test('compareSchemas: bookkeeping tables are ignored on both sides', () => {
  const code = schemaWith([table({ id: '_prisma_migrations', name: '_prisma_migrations' })]);
  const live = schemaWith([
    table({ id: 'schema_migrations', name: 'schema_migrations' }),
    table({ id: 'orders', name: 'orders' }),
  ]);
  assert.deepEqual(compareSchemas(code, live), [
    {
      id: 'missing-in-code:orders',
      kind: 'missing-in-code',
      table: 'orders',
      column: null,
      title: 'Orders is missing in the code',
      detail: 'The live database has the table orders, but the code does not create it.',
    },
  ]);
});

test('compareSchemas: external tables are skipped', () => {
  const code = schemaWith([table({ id: 'auth.users', schema: 'auth', name: 'users', external: true })]);
  const live = schemaWith([table({ id: 'auth.users', schema: 'auth', name: 'users', external: true })]);
  assert.deepEqual(compareSchemas(code, live), []);
  const liveOnly = schemaWith([table({ id: 'auth.users', schema: 'auth', name: 'users', external: true })]);
  assert.deepEqual(compareSchemas(schemaWith([]), liveOnly), []);
});

test('compareSchemas: a view without code columns does not flood column drift', () => {
  const code = schemaWith([
    table({ id: 'v', name: 'v', kind: 'view', columns: [], definition: 'select id from orders', dependsOn: ['orders'] }),
  ]);
  const live = schemaWith([
    table({ id: 'v', name: 'v', kind: 'view', columns: [column({ name: 'id', type: 'integer' })] }),
  ]);
  assert.deepEqual(compareSchemas(code, live), []);
});

test('compareSchemas: table ids match case-insensitively but not by bare name', () => {
  const code = schemaWith([table({ id: 'Orders', name: 'Orders' })]);
  const live = schemaWith([table({ id: 'orders', name: 'orders' })]);
  assert.deepEqual(compareSchemas(code, live), []);

  const strictCode = schemaWith([
    table({ id: 'auth.users', schema: 'auth', name: 'users' }),
  ]);
  const strictLive = schemaWith([table({ id: 'users', name: 'users' })]);
  assert.deepEqual(compareSchemas(strictCode, strictLive).map((d) => d.id), [
    'missing-in-db:auth.users',
    'missing-in-code:users',
  ]);
});

test('compareSchemas: duplicate table ids keep the first match including external stubs', () => {
  const code = schemaWith([
    table({ id: 'Orders', name: 'Orders', columns: [column({ name: 'shared' })] }),
  ]);
  const live = schemaWith([
    table({ id: 'orders', name: 'orders', external: true }),
    table({ id: 'Orders', name: 'Orders', columns: [column({ name: 'other' })] }),
  ]);
  assert.deepEqual(compareSchemas(code, live), []);

  const firstLive = schemaWith([
    table({ id: 'orders', name: 'orders', columns: [column({ name: 'shared' })] }),
    table({ id: 'Orders', name: 'Orders', columns: [column({ name: 'other' })] }),
  ]);
  assert.deepEqual(compareSchemas(code, firstLive), []);
});

test('compareSchemas: indexed lookup preserves partition and unread schema suppressions', () => {
  const code = schemaWith([
    table({ id: 'Private.Notes', schema: 'Private', name: 'Notes' }),
    table({ id: 'Parted_Child', name: 'Parted_Child' }),
    table({ id: 'Orders', name: 'Orders' }),
  ]);
  const live = schemaWith([table({ id: 'orders', name: 'orders' })]);
  live.source = 'live';
  live.schemasRead = ['public'];
  live.partitionChildren = ['parted_child'];
  assert.deepEqual(compareSchemas(code, live), []);
});

test('compareSchemas: results are sorted by table then kind', () => {
  const code = schemaWith([
    table({ id: 'b', name: 'b', rls: { enabled: true, forced: false } }),
    table({ id: 'a', name: 'a' }),
  ]);
  const live = schemaWith([
    table({ id: 'b', name: 'b', rls: { enabled: false, forced: false } }),
    table({ id: 'c', name: 'c' }),
  ]);
  const drifts = compareSchemas(code, live);
  assert.deepEqual(drifts.map((d) => d.id), [
    'missing-in-db:a',
    'rls-differs:b',
    'missing-in-code:c',
  ]);
});
