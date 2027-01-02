// Tests for lib/plan.mjs: makePlan, validateNotes, proposeAreas, helpers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { emptySchema, finalize } from '../skills/dbplan/scripts/lib/model.mjs';
import {
  DBPLAN_VERSION,
  didYouMean,
  humanize,
  isJoinTable,
  isObviousColumn,
  makePlan,
  proposeAreas,
  validateNotes,
} from '../skills/dbplan/scripts/lib/plan.mjs';

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function col(name, type, extra = {}) {
  return {
    name,
    type,
    nullable: true,
    default: null,
    primaryKey: false,
    unique: false,
    generated: false,
    enum: null,
    comment: null,
    ...extra,
  };
}

function table(id, columns, extra = {}) {
  return {
    id,
    schema: 'public',
    name: id,
    kind: 'table',
    external: false,
    comment: null,
    columns,
    primaryKey: [],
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

function schemaOf(tables, extra = {}) {
  const s = emptySchema('postgres');
  s.tables = tables;
  Object.assign(s, extra);
  return finalize(s);
}

function planOf(schema, options = {}) {
  return makePlan(schema, { meta: { root: '/x/myproj', builtAt: '2026-01-01T00:00:00.000Z' }, ...options });
}

// A small shop schema used by many tests.
function shopSchema() {
  return schemaOf([
    table('customers', [
      col('id', 'uuid', { primaryKey: true, nullable: false }),
      col('email', 'text', { nullable: false, unique: true }),
      col('created_at', 'timestamptz', { nullable: false }),
    ], { primaryKey: ['id'] }),
    table('orders', [
      col('id', 'uuid', { primaryKey: true, nullable: false }),
      col('customer_id', 'uuid', { nullable: false }),
      col('total_cents', 'integer', { nullable: false }),
      col('created_at', 'timestamptz', { nullable: false }),
    ], {
      primaryKey: ['id'],
      foreignKeys: [
        { name: null, columns: ['customer_id'], refTable: 'customers', refColumns: ['id'], onDelete: 'cascade', onUpdate: null },
      ],
    }),
  ]);
}

// ---------------------------------------------------------------------------
// humanize
// ---------------------------------------------------------------------------

test('humanize: order_items -> Order items', () => {
  assert.equal(humanize('order_items'), 'Order items');
});

test('humanize: customerId -> Customer id', () => {
  assert.equal(humanize('customerId'), 'Customer id');
});

test('humanize: auth.users -> Users (bare name)', () => {
  assert.equal(humanize('auth.users'), 'Users');
});

test('humanize: single word keeps its case shape', () => {
  assert.equal(humanize('orders'), 'Orders');
});

// ---------------------------------------------------------------------------
// obvious columns and join tables
// ---------------------------------------------------------------------------

test('isObviousColumn: id, created_at, updated_at and plain foreign keys', () => {
  const s = shopSchema();
  const orders = s.tables.find((t) => t.id === 'orders');
  const byName = Object.fromEntries(orders.columns.map((c) => [c.name, c]));
  assert.equal(isObviousColumn(orders, byName.id), true);
  assert.equal(isObviousColumn(orders, byName.created_at), true);
  assert.equal(isObviousColumn(orders, byName.customer_id), true);
  assert.equal(isObviousColumn(orders, byName.total_cents), false);
});

test('isObviousColumn: a column of a composite primary key is not obvious', () => {
  const t = table('order_items', [
    col('order_id', 'uuid', { primaryKey: true, nullable: false }),
    col('product_id', 'uuid', { primaryKey: true, nullable: false }),
  ], {
    primaryKey: ['order_id', 'product_id'],
    foreignKeys: [
      { name: null, columns: ['order_id'], refTable: 'orders', refColumns: ['id'], onDelete: null, onUpdate: null },
    ],
  });
  assert.equal(isObviousColumn(t, t.columns[0]), false);
});

test('isJoinTable: primary key made of exactly two foreign keys', () => {
  const t = table('order_items', [
    col('order_id', 'uuid', { primaryKey: true, nullable: false }),
    col('product_id', 'uuid', { primaryKey: true, nullable: false }),
  ], {
    primaryKey: ['order_id', 'product_id'],
    foreignKeys: [
      { name: null, columns: ['order_id'], refTable: 'orders', refColumns: ['id'], onDelete: null, onUpdate: null },
      { name: null, columns: ['product_id'], refTable: 'products', refColumns: ['id'], onDelete: null, onUpdate: null },
    ],
  });
  assert.equal(isJoinTable(t), true);
});

test('isJoinTable: unique made of the two foreign keys also counts', () => {
  const t = table('likes', [
    col('id', 'uuid', { primaryKey: true, nullable: false }),
    col('user_id', 'uuid', { nullable: false }),
    col('post_id', 'uuid', { nullable: false }),
  ], {
    primaryKey: ['id'],
    uniques: [{ name: null, columns: ['user_id', 'post_id'] }],
    foreignKeys: [
      { name: null, columns: ['user_id'], refTable: 'users', refColumns: ['id'], onDelete: null, onUpdate: null },
      { name: null, columns: ['post_id'], refTable: 'posts', refColumns: ['id'], onDelete: null, onUpdate: null },
    ],
  });
  assert.equal(isJoinTable(t), true);
});

test('isJoinTable: an extra telling column breaks it', () => {
  const t = table('order_items', [
    col('order_id', 'uuid', { primaryKey: true, nullable: false }),
    col('product_id', 'uuid', { primaryKey: true, nullable: false }),
    col('quantity', 'integer', { nullable: false }),
  ], {
    primaryKey: ['order_id', 'product_id'],
    foreignKeys: [
      { name: null, columns: ['order_id'], refTable: 'orders', refColumns: ['id'], onDelete: null, onUpdate: null },
      { name: null, columns: ['product_id'], refTable: 'products', refColumns: ['id'], onDelete: null, onUpdate: null },
    ],
  });
  assert.equal(isJoinTable(t), false);
});

test('isJoinTable: two foreign keys to the same table is not many-to-many', () => {
  const t = table('friendships', [
    col('user_id', 'uuid', { primaryKey: true, nullable: false }),
    col('friend_id', 'uuid', { primaryKey: true, nullable: false }),
  ], {
    primaryKey: ['user_id', 'friend_id'],
    foreignKeys: [
      { name: null, columns: ['user_id'], refTable: 'users', refColumns: ['id'], onDelete: null, onUpdate: null },
      { name: null, columns: ['friend_id'], refTable: 'users', refColumns: ['id'], onDelete: null, onUpdate: null },
    ],
  });
  assert.equal(isJoinTable(t), false);
});

// ---------------------------------------------------------------------------
// makePlan: labels and column descriptions
// ---------------------------------------------------------------------------

test('makePlan: label comes from notes, else from the name', () => {
  const plan = planOf(shopSchema(), {
    notes: { tables: { orders: { name: 'Customer orders', summary: '', columns: {} } } },
  });
  assert.equal(plan.tables.find((t) => t.id === 'orders').label, 'Customer orders');
  assert.equal(plan.tables.find((t) => t.id === 'customers').label, 'Customers');
});

test('makePlan: order_items gets the label "Order items" without notes', () => {
  const s = schemaOf([
    table('orders', [col('id', 'uuid', { primaryKey: true, nullable: false })], { primaryKey: ['id'] }),
    table('order_items', [col('id', 'uuid', { primaryKey: true, nullable: false })], { primaryKey: ['id'] }),
  ]);
  const plan = planOf(s);
  assert.equal(plan.tables.find((t) => t.id === 'order_items').label, 'Order items');
});

test('makePlan: default description for id is "The row id"', () => {
  const plan = planOf(shopSchema());
  const customers = plan.tables.find((t) => t.id === 'customers');
  assert.equal(customers.columns.find((c) => c.name === 'id').description, 'The row id');
});

test('makePlan: default descriptions for created_at and updated_at', () => {
  const s = schemaOf([
    table('t', [
      col('id', 'uuid', { primaryKey: true, nullable: false }),
      col('created_at', 'timestamptz', { nullable: false }),
      col('updated_at', 'timestamptz', { nullable: true }),
    ], { primaryKey: ['id'] }),
  ]);
  const plan = planOf(s);
  const t = plan.tables[0];
  assert.equal(t.columns.find((c) => c.name === 'created_at').description, 'When the row was created');
  assert.equal(t.columns.find((c) => c.name === 'updated_at').description, 'When the row was last updated');
});

test('makePlan: default description for a plain foreign key references the target label', () => {
  const plan = planOf(shopSchema());
  const orders = plan.tables.find((t) => t.id === 'orders');
  assert.equal(orders.columns.find((c) => c.name === 'customer_id').description, 'References Customers');
});

test('makePlan: notes column text wins over defaults and comments', () => {
  const s = shopSchema();
  s.tables.find((t) => t.id === 'orders').columns.find((c) => c.name === 'total_cents').comment = 'SQL comment';
  const plan = planOf(s, {
    notes: { tables: { orders: { name: '', summary: '', columns: { total_cents: 'What was paid' } } } },
  });
  const orders = plan.tables.find((t) => t.id === 'orders');
  assert.equal(orders.columns.find((c) => c.name === 'total_cents').description, 'What was paid');
});

test('makePlan: an SQL comment beats the default text', () => {
  const s = shopSchema();
  s.tables.find((t) => t.id === 'customers').columns.find((c) => c.name === 'created_at').comment = 'When they signed up';
  const plan = planOf(s);
  const customers = plan.tables.find((t) => t.id === 'customers');
  assert.equal(customers.columns.find((c) => c.name === 'created_at').description, 'When they signed up');
});

test('makePlan: a column with no notes and no comment gets description null', () => {
  const plan = planOf(shopSchema());
  const orders = plan.tables.find((t) => t.id === 'orders');
  assert.equal(orders.columns.find((c) => c.name === 'total_cents').description, null);
});

test('makePlan: column foreignKey points at the referenced table and column', () => {
  const plan = planOf(shopSchema());
  const orders = plan.tables.find((t) => t.id === 'orders');
  assert.deepEqual(orders.columns.find((c) => c.name === 'customer_id').foreignKey, {
    table: 'customers',
    column: 'id',
  });
  assert.equal(orders.columns.find((c) => c.name === 'total_cents').foreignKey, null);
});

test('makePlan: table summary comes from notes, else the SQL comment', () => {
  const s = shopSchema();
  s.tables.find((t) => t.id === 'customers').comment = 'People who buy.';
  const plan = planOf(s, {
    notes: { tables: { orders: { name: '', summary: 'One row per checkout.', columns: {} } } },
  });
  assert.equal(plan.tables.find((t) => t.id === 'orders').summary, 'One row per checkout.');
  assert.equal(plan.tables.find((t) => t.id === 'customers').summary, 'People who buy.');
});

// ---------------------------------------------------------------------------
// makePlan: relations
// ---------------------------------------------------------------------------

test('makePlan: a plain foreign key is a many-to-one relation', () => {
  const plan = planOf(shopSchema());
  assert.deepEqual(plan.relations, [
    {
      id: 'orders.customer_id',
      from: 'orders',
      fromColumns: ['customer_id'],
      to: 'customers',
      toColumns: ['id'],
      label: 'belongs to',
      kind: 'many-to-one',
      optional: false,
      onDelete: 'cascade',
      inferred: false,
    },
  ]);
});

test('makePlan: a foreign key that is unique is one-to-one', () => {
  const s = schemaOf([
    table('users', [col('id', 'uuid', { primaryKey: true, nullable: false })], { primaryKey: ['id'] }),
    table('profiles', [
      col('id', 'uuid', { primaryKey: true, nullable: false }),
      col('user_id', 'uuid', { nullable: false, unique: true }),
    ], {
      primaryKey: ['id'],
      uniques: [{ name: null, columns: ['user_id'] }],
      foreignKeys: [
        { name: null, columns: ['user_id'], refTable: 'users', refColumns: ['id'], onDelete: null, onUpdate: null },
      ],
    }),
  ]);
  const plan = planOf(s);
  assert.equal(plan.relations[0].kind, 'one-to-one');
  assert.equal(plan.relations[0].id, 'profiles.user_id');
});

test('makePlan: a foreign key that is the primary key is one-to-one', () => {
  const s = schemaOf([
    table('users', [col('id', 'uuid', { primaryKey: true, nullable: false })], { primaryKey: ['id'] }),
    table('profiles', [col('user_id', 'uuid', { primaryKey: true, nullable: false })], {
      primaryKey: ['user_id'],
      foreignKeys: [
        { name: null, columns: ['user_id'], refTable: 'users', refColumns: ['id'], onDelete: null, onUpdate: null },
      ],
    }),
  ]);
  const plan = planOf(s);
  assert.equal(plan.relations[0].kind, 'one-to-one');
});

test('makePlan: a nullable foreign key column makes the relation optional', () => {
  const s = shopSchema();
  s.tables.find((t) => t.id === 'orders').columns.find((c) => c.name === 'customer_id').nullable = true;
  const plan = planOf(s);
  assert.equal(plan.relations[0].optional, true);
});

test('makePlan: the relation label comes from notes.relations', () => {
  const plan = planOf(shopSchema(), { notes: { relations: { 'orders.customer_id': 'placed by' } } });
  assert.equal(plan.relations[0].label, 'placed by');
});

test('makePlan: a view gets a "reads" relation to each table it depends on', () => {
  const s = schemaOf([
    table('orders', [col('id', 'uuid', { primaryKey: true, nullable: false })], { primaryKey: ['id'] }),
    table('order_summary', [col('order_id', 'uuid')], {
      kind: 'view',
      definition: 'select id from orders',
      dependsOn: ['orders'],
    }),
  ]);
  const plan = planOf(s);
  assert.deepEqual(plan.relations, [
    {
      id: 'order_summary.orders',
      from: 'order_summary',
      fromColumns: [],
      to: 'orders',
      toColumns: [],
      label: 'reads',
      kind: 'reads',
      optional: false,
      onDelete: null,
      inferred: false,
    },
  ]);
});

// ---------------------------------------------------------------------------
// makePlan: inferred relations
// ---------------------------------------------------------------------------

function inferredSchema(columnType = 'uuid', extraTables = []) {
  return schemaOf([
    table('customers', [col('id', 'uuid', { primaryKey: true, nullable: false })], { primaryKey: ['id'] }),
    table('deliveries', [
      col('id', 'uuid', { primaryKey: true, nullable: false }),
      col('customer_id', columnType, { nullable: true }),
    ], { primaryKey: ['id'] }),
    ...extraTables,
  ]);
}

test('makePlan: grouped findings reach each table once and preserve finding order', () => {
  const grouped = { id: 'grouped', table: 'customers', tables: ['customers', 'deliveries', 'deliveries'] };
  const single = { id: 'single', table: 'deliveries' };
  const plan = planOf(inferredSchema(), { health: [grouped, single, grouped] });
  assert.deepEqual(plan.tables.map((t) => [t.id, t.health]), [
    ['customers', ['grouped', 'grouped']],
    ['deliveries', ['grouped', 'single', 'grouped']],
  ]);
});

test('makePlan: a customer_id column with a matching type infers a relation', () => {
  const plan = planOf(inferredSchema());
  assert.deepEqual(plan.relations, [
    {
      id: 'deliveries.customer_id',
      from: 'deliveries',
      fromColumns: ['customer_id'],
      to: 'customers',
      toColumns: ['id'],
      label: 'belongs to',
      kind: 'many-to-one',
      optional: true,
      onDelete: null,
      inferred: true,
    },
  ]);
});

test('makePlan: no inferred relation when the types do not match', () => {
  const plan = planOf(inferredSchema('text'));
  assert.deepEqual(plan.relations, []);
});

test('makePlan: no inferred relation when two tables could match', () => {
  const plan = planOf(
    inferredSchema('uuid', [table('customer', [col('id', 'uuid', { primaryKey: true, nullable: false })], { primaryKey: ['id'] })])
  );
  assert.deepEqual(plan.relations, []);
});

test('makePlan: source table exclusion leaves a unique inferred target', () => {
  const plan = planOf(schemaOf([
    table('customer', [
      col('id', 'uuid', { primaryKey: true, nullable: false }),
      col('customer_id', 'uuid'),
    ], { primaryKey: ['id'] }),
    table('customers', [col('id', 'uuid', { primaryKey: true, nullable: false })], { primaryKey: ['id'] }),
  ]));
  assert.equal(plan.relations.length, 1);
  assert.equal(plan.relations[0].id, 'customer.customer_id');
  assert.equal(plan.relations[0].to, 'customers');
});

test('makePlan: external tables do not make an inferred target ambiguous', () => {
  const plan = planOf(inferredSchema('uuid', [
    table('customer', [col('id', 'uuid', { primaryKey: true, nullable: false })], { primaryKey: ['id'], external: true }),
  ]));
  assert.equal(plan.relations.length, 1);
  assert.equal(plan.relations[0].to, 'customers');
});

test('makePlan: source exclusion does not hide remaining inferred ambiguity', () => {
  const plan = planOf(schemaOf([
    table('customer', [
      col('id', 'uuid', { primaryKey: true, nullable: false }),
      col('customer_id', 'uuid'),
    ], { primaryKey: ['id'] }),
    table('customers', [col('id', 'uuid', { primaryKey: true, nullable: false })], { primaryKey: ['id'] }),
    table('archive.customers', [col('id', 'uuid', { primaryKey: true, nullable: false })], {
      schema: 'archive',
      name: 'customers',
      primaryKey: ['id'],
    }),
  ]));
  assert.deepEqual(plan.relations, []);
});

test('makePlan: no inferred relation when a real foreign key covers the column', () => {
  const s = inferredSchema();
  s.tables.find((t) => t.id === 'deliveries').foreignKeys = [
    { name: null, columns: ['customer_id'], refTable: 'customers', refColumns: ['id'], onDelete: null, onUpdate: null },
  ];
  finalize(s);
  const plan = planOf(s);
  assert.equal(plan.relations.length, 1);
  assert.equal(plan.relations[0].inferred, false);
});

// ---------------------------------------------------------------------------
// makePlan: join flag, areas, usedBy, health, recent, coverage, meta
// ---------------------------------------------------------------------------

test('makePlan: a many-to-many join table is marked join: true', () => {
  const s = schemaOf([
    table('orders', [col('id', 'uuid', { primaryKey: true, nullable: false })], { primaryKey: ['id'] }),
    table('products', [col('id', 'uuid', { primaryKey: true, nullable: false })], { primaryKey: ['id'] }),
    table('order_items', [
      col('order_id', 'uuid', { primaryKey: true, nullable: false }),
      col('product_id', 'uuid', { primaryKey: true, nullable: false }),
    ], {
      primaryKey: ['order_id', 'product_id'],
      foreignKeys: [
        { name: null, columns: ['order_id'], refTable: 'orders', refColumns: ['id'], onDelete: null, onUpdate: null },
        { name: null, columns: ['product_id'], refTable: 'products', refColumns: ['id'], onDelete: null, onUpdate: null },
      ],
    }),
  ]);
  const plan = planOf(s);
  assert.equal(plan.tables.find((t) => t.id === 'order_items').join, true);
  assert.equal(plan.tables.find((t) => t.id === 'orders').join, undefined);
});

test('makePlan: areas come from notes and each table gets its area id', () => {
  const plan = planOf(shopSchema(), {
    notes: { areas: [{ id: 'sales', name: 'Sales', summary: 'Money.', tables: ['orders', 'customers'] }] },
  });
  assert.deepEqual(plan.areas, [{ id: 'sales', name: 'Sales', summary: 'Money.', tables: ['orders', 'customers'] }]);
  assert.equal(plan.tables.find((t) => t.id === 'orders').area, 'sales');
});

test('makePlan: tables without an area go to "Everything else"', () => {
  const plan = planOf(shopSchema(), {
    notes: { areas: [{ id: 'sales', name: 'Sales', summary: '', tables: ['orders'] }] },
  });
  assert.deepEqual(plan.areas[1], { id: 'other', name: 'Everything else', summary: '', tables: ['customers'] });
  assert.equal(plan.tables.find((t) => t.id === 'customers').area, 'other');
});

test('makePlan: usedBy lists the code files that use the table, deduplicated', () => {
  const s = shopSchema();
  s.usage = [
    { table: 'orders', file: 'src/a.ts', line: 1, op: 'write', how: 'supabase', columns: [] },
    { table: 'orders', file: 'src/a.ts', line: 1, op: 'write', how: 'supabase', columns: [] },
    { table: 'orders', file: 'src/b.ts', line: 9, op: 'read', how: 'sql', columns: [] },
  ];
  const plan = planOf(s);
  assert.deepEqual(plan.tables.find((t) => t.id === 'orders').usedBy, [
    { file: 'src/a.ts', line: 1, op: 'write', how: 'supabase' },
    { file: 'src/b.ts', line: 9, op: 'read', how: 'sql' },
  ]);
});

test('makePlan: usedBy dedup keys cannot collide', () => {
  const s = shopSchema();
  s.usage = [
    { table: 'orders', file: 'src/a.ts', line: 1, op: 'read', how: 'sql:write', columns: [] },
    { table: 'orders', file: 'src/a.ts', line: 1, op: 'read:sql', how: 'write', columns: [] },
    { table: 'orders', file: 'src/a.ts', line: 1, op: 'read', how: 'sql:write', columns: [] },
  ];
  const plan = planOf(s);
  assert.deepEqual(plan.tables.find((t) => t.id === 'orders').usedBy, [
    { file: 'src/a.ts', line: 1, op: 'read', how: 'sql:write' },
    { file: 'src/a.ts', line: 1, op: 'read:sql', how: 'write' },
  ]);
});

test('makePlan: usedBy dedup distinguishes null from missing or undefined fields', () => {
  const s = shopSchema();
  s.usage = [
    { table: 'orders', file: null, line: 1, op: 'read', how: 'sql', columns: [] },
    { table: 'orders', line: 1, op: 'read', how: 'sql', columns: [] },
    { table: 'orders', file: null, line: 1, op: 'read', how: 'sql', columns: [] },
    { table: 'orders', file: undefined, line: 1, op: 'read', how: 'sql', columns: [] },
  ];
  const plan = planOf(s);
  assert.deepEqual(plan.tables.find((t) => t.id === 'orders').usedBy, [
    { file: null, line: 1, op: 'read', how: 'sql' },
    { file: undefined, line: 1, op: 'read', how: 'sql' },
  ]);
});

test('makePlan: usedBy dedup compares nonprimitives by identity', () => {
  const sharedFile = { name: 'src/a.ts' };
  const equalButDistinctFile = { name: 'src/a.ts' };
  const s = shopSchema();
  s.usage = [
    { table: 'orders', file: sharedFile, line: 1, op: 'read', how: 'sql', columns: [] },
    { table: 'orders', file: sharedFile, line: 1, op: 'read', how: 'sql', columns: [] },
    { table: 'orders', file: equalButDistinctFile, line: 1, op: 'read', how: 'sql', columns: [] },
  ];
  const usedBy = planOf(s).tables.find((t) => t.id === 'orders').usedBy;
  assert.equal(usedBy.length, 2);
  assert.strictEqual(usedBy[0].file, sharedFile);
  assert.strictEqual(usedBy[1].file, equalButDistinctFile);
});

test('makePlan: usedBy dedup retains NaN entries that strict equality cannot match', () => {
  const s = shopSchema();
  s.usage = [
    { table: 'orders', file: 'src/a.ts', line: NaN, op: 'read', how: 'sql', columns: [] },
    { table: 'orders', file: 'src/a.ts', line: NaN, op: 'read', how: 'sql', columns: [] },
  ];
  const usedBy = planOf(s).tables.find((t) => t.id === 'orders').usedBy;
  assert.equal(usedBy.length, 2);
  assert.ok(usedBy.every((entry) => Number.isNaN(entry.line)));
});

test('makePlan: health ids are attached per table', () => {
  const findings = [
    { id: 'rls-off:orders:', check: 'rls-off', severity: 'high', title: 't', detail: 'd', table: 'orders', columns: [], file: null, line: null, fix: 'f' },
    { id: 'rls-off:customers:', check: 'rls-off', severity: 'high', title: 't', detail: 'd', table: 'customers', columns: [], file: null, line: null, fix: 'f' },
  ];
  const plan = planOf(shopSchema(), { health: { findings, checks: [{ id: 'rls-off', name: 'n', ran: true, found: 2, note: null }] } });
  assert.deepEqual(plan.tables.find((t) => t.id === 'orders').health, ['rls-off:orders:']);
  assert.deepEqual(plan.health, findings);
  assert.equal(plan.checks.length, 1);
});

test('makePlan: recent work is attached per table from recent.tasks', () => {
  const recent = {
    tasks: [
      {
        title: 'Refunds',
        request: 'r',
        summary: 's',
        items: [{ table: 'orders', change: 'changed', note: 'Added refunded_at.', columns: ['refunded_at'] }],
      },
    ],
  };
  const plan = planOf(shopSchema(), { recent });
  assert.deepEqual(plan.tables.find((t) => t.id === 'orders').recent, {
    change: 'changed',
    note: 'Added refunded_at.',
    columns: ['refunded_at'],
  });
  assert.equal(plan.tables.find((t) => t.id === 'customers').recent, null);
  assert.equal(plan.recent.tasks[0].items[0].table, 'orders');
});

test('makePlan: coverage counts AI text plus the obvious columns that get default text', () => {
  const plan = planOf(shopSchema(), {
    notes: {
      tables: {
        customers: { name: 'Customers', summary: 'People who buy.', columns: { email: 'Their email' } },
        orders: { name: 'Orders', summary: '', columns: {} },
      },
    },
  });
  // 7 columns: email has AI text; id, created_at (both tables) and
  // orders.customer_id are obvious and get default text; total_cents has nothing
  assert.deepEqual(plan.coverage, {
    tables: { described: 1, total: 2 },
    columns: { described: 6, total: 7 },
  });
});

test('makePlan: meta defaults (project, audience, engine, version, sources)', () => {
  const s = shopSchema();
  s.sources = [{ file: 'supabase/migrations/001.sql', kind: 'sql' }];
  const plan = planOf(s, { meta: { root: '/x/myproj', builtAt: '2026-01-01T00:00:00.000Z', engine: 'vibe' } });
  assert.equal(plan.meta.project, 'myproj');
  assert.equal(plan.meta.audience, 'everyone');
  assert.equal(plan.meta.engine, 'vibe');
  assert.equal(plan.meta.dialect, 'postgres');
  assert.equal(plan.meta.builtAt, '2026-01-01T00:00:00.000Z');
  assert.equal(plan.meta.root, '/x/myproj');
  assert.equal(plan.meta.dbplanVersion, DBPLAN_VERSION);
  assert.deepEqual(plan.meta.sources, [{ file: 'supabase/migrations/001.sql', kind: 'sql' }]);
  assert.equal(plan.meta.live, null);
});

test('makePlan: project name and audience come from notes', () => {
  const plan = planOf(shopSchema(), {
    notes: { project: { name: 'Brewline', summary: 'Coffee.' }, audience: 'developers' },
    meta: { root: '/x/myproj', builtAt: '2026-01-01T00:00:00.000Z' },
  });
  assert.equal(plan.meta.project, 'Brewline');
  assert.equal(plan.meta.summary, 'Coffee.');
  assert.equal(plan.meta.audience, 'developers');
});

test('makePlan: journeys keep only real tables and sanitize the action', () => {
  const plan = planOf(shopSchema(), {
    notes: {
      journeys: [
        {
          id: 'checkout',
          name: 'Checkout',
          summary: '',
          steps: [
            { table: 'orders', title: 'Created', note: '', action: 'write' },
            { table: 'ghost', title: 'Nope', note: '', action: 'read' },
            { table: 'customers', title: 'Known', note: '', action: 'merge' },
          ],
        },
        { id: 'empty', name: 'Empty', summary: '', steps: [{ table: 'ghost' }] },
      ],
    },
  });
  assert.equal(plan.journeys.length, 1);
  assert.deepEqual(
    plan.journeys[0].steps.map((s) => [s.table, s.action]),
    [
      ['orders', 'write'],
      ['customers', 'read'],
    ]
  );
});

test('makePlan: the tour keeps only real tables', () => {
  const plan = planOf(shopSchema(), {
    notes: { tour: [{ table: 'orders', title: 'Start', note: '' }, { table: 'ghost', title: 'Nope', note: '' }] },
  });
  assert.deepEqual(plan.tour, [{ table: 'orders', title: 'Start', note: '' }]);
});

test('makePlan: bookkeeping tables are left out of the plan', () => {
  const s = shopSchema();
  s.tables.push(table('_prisma_migrations', [col('id', 'text')]));
  const plan = planOf(s);
  assert.deepEqual(plan.tables.map((t) => t.id), ['customers', 'orders']);
});

test('makePlan: recent tasks keep only real tables and columns', () => {
  const plan = planOf(shopSchema(), {
    recent: {
      tasks: [
        {
          title: 'T',
          items: [
            { table: 'orders', change: 'changed', note: '', columns: ['total_cents', 'ghost_col'] },
            { table: 'ghost', change: 'new', note: '', columns: [] },
          ],
        },
      ],
    },
  });
  assert.deepEqual(plan.recent.tasks[0].items, [
    { table: 'orders', change: 'changed', note: '', columns: ['total_cents'] },
  ]);
});

// ---------------------------------------------------------------------------
// validateNotes
// ---------------------------------------------------------------------------

test('validateNotes: clean notes produce no problems', () => {
  const problems = validateNotes(shopSchema(), {
    areas: [{ id: 'sales', name: 'Sales', tables: ['orders', 'customers'] }],
    tables: { orders: { name: 'Orders', summary: 'x', columns: { total_cents: 'y' } } },
    relations: { 'orders.customer_id': 'placed by' },
  }, null);
  assert.deepEqual(problems, []);
});

test('validateNotes: unknown table warns with a did-you-mean', () => {
  const problems = validateNotes(shopSchema(), { tables: { orderss: { name: 'x', summary: '', columns: {} } } }, null);
  assert.deepEqual(problems, [
    { level: 'warning', message: 'notes.json: table "orderss" is not in the schema; did you mean "orders"?' },
  ]);
});

test('validateNotes: unknown table without a close match warns without suggestion', () => {
  const problems = validateNotes(shopSchema(), { tables: { zzz: { name: 'x', summary: '', columns: {} } } }, null);
  assert.deepEqual(problems, [{ level: 'warning', message: 'notes.json: table "zzz" is not in the schema' }]);
});

test('validateNotes: unknown column warns with a did-you-mean', () => {
  const problems = validateNotes(
    shopSchema(),
    { tables: { orders: { name: 'Orders', summary: '', columns: { total_cent: 'y' } } } },
    null
  );
  assert.deepEqual(problems, [
    { level: 'warning', message: 'notes.json: "orders" has no column "total_cent"; did you mean "total_cents"?' },
  ]);
});

test('validateNotes: a table in two areas is an error', () => {
  const problems = validateNotes(
    shopSchema(),
    { areas: [
      { id: 'sales', name: 'Sales', tables: ['orders'] },
      { id: 'ops', name: 'Ops', tables: ['orders'] },
    ] },
    null
  );
  assert.deepEqual(problems, [
    { level: 'error', message: 'notes.json: table "orders" is in two areas: "sales" and "ops".' },
  ]);
});

test('validateNotes: an area without a name is an error', () => {
  const problems = validateNotes(shopSchema(), { areas: [{ id: 'sales', name: '', tables: [] }] }, null);
  assert.deepEqual(problems, [{ level: 'error', message: 'notes.json: area "sales" has no name.' }]);
});

test('validateNotes: two areas with the same id are an error', () => {
  const problems = validateNotes(
    shopSchema(),
    { areas: [
      { id: 'sales', name: 'One', tables: [] },
      { id: 'sales', name: 'Two', tables: [] },
    ] },
    null
  );
  assert.deepEqual(problems, [{ level: 'error', message: 'notes.json: two areas have the id "sales".' }]);
});

test('validateNotes: a journey step to an unknown table warns', () => {
  const problems = validateNotes(
    shopSchema(),
    { journeys: [{ id: 'checkout', steps: [{ table: 'orderss', action: 'write' }] }] },
    null
  );
  assert.deepEqual(problems, [
    {
      level: 'warning',
      message: 'notes.json: journey "checkout" has a step for table "orderss" which is not in the schema; did you mean "orders"?',
    },
  ]);
});

test('validateNotes: an invalid journey action warns', () => {
  const problems = validateNotes(
    shopSchema(),
    { journeys: [{ id: 'checkout', steps: [{ table: 'orders', action: 'merge' }] }] },
    null
  );
  assert.deepEqual(problems, [
    {
      level: 'warning',
      message: 'notes.json: journey "checkout" step on "orders" has action "merge"; use read, write or delete.',
    },
  ]);
});

test('validateNotes: recent.json items to unknown tables warn', () => {
  const problems = validateNotes(shopSchema(), null, {
    tasks: [{ title: 'Refunds', items: [{ table: 'orderss', change: 'new', columns: [] }] }],
  });
  assert.deepEqual(problems, [
    {
      level: 'warning',
      message: 'recent.json: task "Refunds" mentions table "orderss" which is not in the schema; did you mean "orders"?',
    },
  ]);
});

test('validateNotes: null notes and null recent produce no problems', () => {
  assert.deepEqual(validateNotes(shopSchema(), null, null), []);
});

test('didYouMean: picks the closest name within the limit', () => {
  assert.equal(didYouMean('orderss', ['customers', 'orders']), 'orders');
  assert.equal(didYouMean('zzzzzz', ['customers', 'orders']), null);
});

// ---------------------------------------------------------------------------
// proposeAreas
// ---------------------------------------------------------------------------

test('proposeAreas: shared prefixes group tables, singletons go to Everything else', () => {
  const s = schemaOf([
    table('orders', [col('id', 'uuid')]),
    table('order_items', [col('id', 'uuid')]),
    table('customers', [col('id', 'uuid')]),
    table('audit_log', [col('id', 'uuid')]),
  ]);
  assert.deepEqual(proposeAreas(s), [
    { id: 'orders', name: 'Orders', summary: '', tables: ['orders', 'order_items'] },
    { id: 'other', name: 'Everything else', summary: '', tables: ['customers', 'audit_log'] },
  ]);
});

test('proposeAreas: foreign key closeness merges different prefixes', () => {
  const s = schemaOf([
    table('orders', [col('id', 'uuid', { primaryKey: true, nullable: false })], { primaryKey: ['id'] }),
    table('payments', [
      col('id', 'uuid', { primaryKey: true, nullable: false }),
      col('order_id', 'uuid', { nullable: false }),
    ], {
      primaryKey: ['id'],
      foreignKeys: [
        { name: null, columns: ['order_id'], refTable: 'orders', refColumns: ['id'], onDelete: null, onUpdate: null },
      ],
    }),
  ]);
  assert.deepEqual(proposeAreas(s), [
    { id: 'orders-and-payments', name: 'Orders and payments', summary: '', tables: ['orders', 'payments'] },
  ]);
});

test('proposeAreas: one giant foreign-key component falls back to prefixes', () => {
  const tables = [];
  // four tables sharing the "order" prefix
  for (const name of ['orders', 'order_items', 'order_logs', 'order_archive']) {
    tables.push(table(name, [col('id', 'uuid', { primaryKey: true, nullable: false })], { primaryKey: ['id'] }));
  }
  // six tables with unique prefixes, all chained by foreign keys
  const names = ['customers', 'payments', 'shipments', 'refunds', 'tickets', 'invoices'];
  names.forEach((name, i) => {
    const t = table(name, [
      col('id', 'uuid', { primaryKey: true, nullable: false }),
      col('ref_id', 'uuid', { nullable: true }),
    ], { primaryKey: ['id'] });
    if (i > 0) {
      t.foreignKeys = [
        { name: null, columns: ['ref_id'], refTable: names[i - 1], refColumns: ['id'], onDelete: null, onUpdate: null },
      ];
    }
    tables.push(t);
  });
  // link the order group into the chain too
  tables[0].foreignKeys = [
    { name: null, columns: ['id'], refTable: 'customers', refColumns: ['id'], onDelete: null, onUpdate: null },
  ];
  const s = schemaOf(tables);
  const areas = proposeAreas(s);
  // 10 tables, one component of 10 -> prefix-only grouping
  assert.deepEqual(areas[0], {
    id: 'orders',
    name: 'Orders',
    summary: '',
    tables: ['orders', 'order_items', 'order_logs', 'order_archive'],
  });
  assert.deepEqual(areas[1], {
    id: 'other',
    name: 'Everything else',
    summary: '',
    tables: ['customers', 'payments', 'shipments', 'refunds', 'tickets', 'invoices'],
  });
  assert.equal(areas.length, 2);
});

test('proposeAreas: an empty schema gives no areas', () => {
  assert.deepEqual(proposeAreas(schemaOf([])), []);
});
