import test from 'node:test';
import assert from 'node:assert/strict';
import { previewMigration } from '../skills/dbplan/scripts/lib/preview.mjs';
import { emptySchema, finalize } from '../skills/dbplan/scripts/lib/model.mjs';
import { applySql } from '../skills/dbplan/scripts/lib/sql-schema.mjs';

function brewlineSchema() {
  const schema = emptySchema('postgres');
  applySql(schema, `
create table customers (
  id uuid primary key
);
create table orders (
  id uuid primary key,
  customer_id uuid not null references customers(id) on delete cascade,
  total_cents integer not null default 0,
  note text,
  constraint orders_total_check check (total_cents >= 0)
);
create table order_items (
  id uuid primary key,
  order_id uuid not null references orders(id) on delete cascade
);
create view customer_order_summary as
  select customer_id, total_cents from orders;
create function touch_updated_at() returns trigger language plpgsql as $$
begin
  update orders set note = null;
  return new;
end;
$$;
`, { file: 'baseline.sql', dialect: 'postgres' });
  finalize(schema);
  schema.usage.push(
    { table: 'orders', file: 'src/checkout.ts', line: 18, op: 'write', how: 'supabase', columns: ['total_cents'] },
    { table: 'orders', file: 'src/account/orders.ts', line: 12, op: 'read', how: 'supabase', columns: [] },
  );
  schema.warnings.push({ file: 'baseline.sql', line: 99, message: 'Baseline warning stays out of the preview.' });
  return schema;
}

const ordersDependencies = [
  { kind: 'view', name: 'customer_order_summary' },
  { kind: 'fk', name: 'order_items' },
  { kind: 'function', name: 'touch_updated_at' },
];

const ordersUsage = [
  { file: 'src/checkout.ts', line: 18, op: 'write' },
  { file: 'src/account/orders.ts', line: 12, op: 'read' },
];

const SKIPPED_WARNING = 'Skipped unsupported or ambiguous DDL; its effects are not included.';
const PARSER_WARNING = 'The SQL parser could not fully read this statement; its effects may be incomplete.';
const DROP_WARNING = 'The database may reject this DROP because the target has dependencies; dependent effects are not modeled.';

test('preview: Brewline-style orders.total addition is exact and preserves the baseline', () => {
  const schema = brewlineSchema();
  const baseline = structuredClone(schema);
  const result = previewMigration(
    schema,
    '-- draft only\nalter table orders add column total integer not null default 0;',
  );

  assert.deepEqual(result, {
    changes: [{
      table: 'orders',
      change: 'changed',
      details: ['Added column total'],
      columns: [
        { before: null, after: { name: 'total', type: 'integer' } },
      ],
      dependencies: ordersDependencies,
      usage: ordersUsage,
    }],
    warnings: [],
    partial: false,
  });
  assert.deepEqual(schema, baseline);
  assert.equal(JSON.stringify(result).includes('alter table orders'), false);
  assert.equal(JSON.stringify(result).includes('Baseline warning'), false);
});

test('preview: rename and drop report structural diffs with table-level impact only', () => {
  const schema = brewlineSchema();
  const renamed = previewMigration(schema, 'alter table orders rename column note to memo;');
  assert.deepEqual(renamed.changes, [{
    table: 'orders',
    change: 'changed',
    details: ['Added column memo', 'Removed column note'],
    columns: [
      { before: null, after: { name: 'memo', type: 'text' } },
      { before: { name: 'note', type: 'text' }, after: null },
    ],
    dependencies: ordersDependencies,
    usage: ordersUsage,
  }]);
  assert.equal(renamed.partial, false);

  const dropped = previewMigration(schema, 'alter table orders drop column note;');
  assert.deepEqual(dropped.changes, [{
    table: 'orders',
    change: 'changed',
    details: ['Removed column note'],
    columns: [
      { before: { name: 'note', type: 'text' }, after: null },
    ],
    dependencies: ordersDependencies,
    usage: ordersUsage,
  }]);
  assert.deepEqual(dropped.warnings, [{ line: 1, message: DROP_WARNING }]);
  assert.equal(dropped.partial, true);
});

test('preview: case-only quoted rename keeps exact column identity', () => {
  const schema = brewlineSchema();
  const result = previewMigration(schema, 'alter table orders rename column note to "Note";');

  assert.deepEqual(result.changes, [{
    table: 'orders',
    change: 'changed',
    details: ['Added column Note', 'Removed column note'],
    columns: [
      { before: null, after: { name: 'Note', type: 'text' } },
      { before: { name: 'note', type: 'text' }, after: null },
    ],
    dependencies: ordersDependencies,
    usage: ordersUsage,
  }]);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.partial, false);
});

test('preview: plain DROP COLUMN warns about dependencies without cascading incoming foreign keys', () => {
  const schema = brewlineSchema();
  const result = previewMigration(schema, 'alter table orders drop column id;');

  assert.deepEqual(result.changes, [{
    table: 'orders',
    change: 'changed',
    details: ['Removed column id', 'Primary key is now ()'],
    columns: [
      { before: { name: 'id', type: 'uuid' }, after: null },
    ],
    dependencies: ordersDependencies,
    usage: ordersUsage,
  }]);
  assert.equal(result.changes.some((change) => change.table === 'order_items'), false);
  assert.equal(JSON.stringify(result).includes('Removed foreign key'), false);
  assert.deepEqual(result.warnings, [{ line: 1, message: DROP_WARNING }]);
  assert.equal(result.partial, true);
});

test('preview: DROP TABLE warns about baseline dependents and CASCADE is skipped', () => {
  const schema = brewlineSchema();
  const dropped = previewMigration(schema, 'drop table orders;');
  assert.deepEqual(dropped, {
    changes: [{
      table: 'orders',
      change: 'removed',
      details: ['Removed table orders'],
      columns: [
        { before: { name: 'id', type: 'uuid' }, after: null },
        { before: { name: 'customer_id', type: 'uuid' }, after: null },
        { before: { name: 'total_cents', type: 'integer' }, after: null },
        { before: { name: 'note', type: 'text' }, after: null },
      ],
      dependencies: ordersDependencies,
      usage: ordersUsage,
    }],
    warnings: [{ line: 1, message: DROP_WARNING }],
    partial: true,
  });

  const cascaded = previewMigration(schema, 'drop table orders cascade;');
  assert.deepEqual(cascaded.changes, []);
  assert.equal(cascaded.partial, true);
  assert.deepEqual(cascaded.warnings.map((warning) => warning.line), [1]);
  assert.match(cascaded.warnings[0].message, /Skipped/);

  const columnCascade = previewMigration(schema, 'alter table orders drop column total_cents cascade;');
  assert.deepEqual(columnCascade.changes, []);
  assert.equal(columnCascade.partial, true);
});

test('preview: unsupported and ambiguous statements are skipped without partial impacts', () => {
  const schema = brewlineSchema();
  const baseline = structuredClone(schema);
  const sql = [
    'alter table orders add column total integer;',
    'alter table orders add constraint orders_total_positive check (total > 0);',
    'create index orders_total_idx on orders (total);',
    'drop table orders cascade;',
    'alter table orders alter column total_cents type bigint;',
    'alter table orders add column another_note text, add column third_note text;',
    'alter table orders add column customer_snapshot uuid references customers(id);',
    'alter table orders add column ambiguous integer nonsense;',
    'select * from orders;',
  ].join('\n');
  const result = previewMigration(schema, sql);

  assert.deepEqual(result.changes, [{
    table: 'orders',
    change: 'changed',
    details: ['Added column total'],
    columns: [
      { before: null, after: { name: 'total', type: 'integer' } },
    ],
    dependencies: ordersDependencies,
    usage: ordersUsage,
  }]);
  assert.deepEqual(result.warnings.map((warning) => warning.line), [2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(result.warnings.every((warning) => warning.message.includes('Skipped unsupported or ambiguous DDL')), true);
  assert.equal(result.partial, true);
  assert.equal(JSON.stringify(result).includes('orders_total_idx'), false);
  assert.equal(JSON.stringify(result).includes('orders_total_positive'), false);
  assert.equal(JSON.stringify(result).includes('bigint'), false);
  assert.deepEqual(schema, baseline);
});

test('preview: empty and recognized no-op drafts are not partial', () => {
  const schema = brewlineSchema();
  const empty = { changes: [], warnings: [], partial: false };
  assert.deepEqual(previewMigration(schema, ''), empty);
  assert.deepEqual(previewMigration(schema, '-- no statements\n'), empty);
  assert.deepEqual(
    previewMigration(schema, 'alter table orders add column if not exists total_cents integer;'),
    empty,
  );
  assert.deepEqual(
    previewMigration(schema, 'alter table orders drop column if exists missing_column;'),
    empty,
  );
  assert.deepEqual(previewMigration(schema, 'drop table if exists missing_table;'), empty);
});

test('preview: parser warnings make the result partial and keep draft line numbers', () => {
  const schema = brewlineSchema();
  const result = previewMigration(
    schema,
    'alter table orders add column total integer;\nalter table missing_table\n  add column value integer;',
  );

  assert.deepEqual(result.changes.map((change) => change.details), [['Added column total']]);
  assert.deepEqual(result.changes[0].columns, [
    { before: null, after: { name: 'total', type: 'integer' } },
  ]);
  assert.deepEqual(result.warnings, [{ line: 2, message: PARSER_WARNING }]);
  assert.equal(result.partial, true);
});

test('preview: parser warnings do not echo secret draft text', () => {
  const schema = brewlineSchema();
  const tableSecret = 'draft_table_secret_7f3a';
  const valueSecret = 'draft_value_secret_9b2c';
  const result = previewMigration(
    schema,
    `alter table "${tableSecret}"\n  add column value integer default '${valueSecret}';`,
  );

  assert.deepEqual(result.changes, []);
  assert.deepEqual(result.warnings, [{ line: 1, message: PARSER_WARNING }]);
  assert.equal(result.partial, true);
  assert.equal(JSON.stringify(result).includes(tableSecret), false);
  assert.equal(JSON.stringify(result).includes(valueSecret), false);
});

test('preview: ADD accepts the explicit type, nullability, and default subset', () => {
  const schema = brewlineSchema();
  const result = previewMigration(schema, [
    'alter table orders add column amount numeric(10, 2) not null default 0;',
    "alter table orders add column label character varying(80) default 'new';",
    'alter table orders add column external_id public.uuid default public.gen_random_uuid();',
    'alter table orders add column created_at timestamp with time zone default current_timestamp;',
    'alter table orders add column ratio double precision default -1.5;',
    'alter table orders add column optional_note text null;',
    "alter table orders add column normalized text default upper('New');",
  ].join('\n'));

  assert.deepEqual(result.changes.map((change) => change.details), [[
    'Added column amount',
    'Added column label',
    'Added column external_id',
    'Added column created_at',
    'Added column ratio',
    'Added column optional_note',
    'Added column normalized',
  ]]);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.partial, false);
});

test('preview: ADD conservatively skips complex types and defaults', () => {
  const schema = brewlineSchema();
  const result = previewMigration(schema, [
    'alter table orders add column tags text[];',
    'alter table orders add column code varchar(max);',
    "alter table orders add column choice enum('a', 'b');",
    'alter table orders add column cached integer default (0);',
    'alter table orders add column casted integer default 0::integer;',
    "alter table orders add column computed integer default now() + interval '1 day';",
    'alter table orders add column nested integer default coalesce(now(), 0);',
    'alter table orders add column identified integer default some_value;',
    'alter table orders add column constrained integer primary key;',
  ].join('\n'));

  assert.deepEqual(result.changes, []);
  assert.deepEqual(
    result.warnings,
    [1, 2, 3, 4, 5, 6, 7, 8, 9].map((line) => ({ line, message: SKIPPED_WARNING })),
  );
  assert.equal(result.partial, true);
  assert.equal(JSON.stringify(result).includes('some_value'), false);
});
