// Tests for skills/dbplan/scripts/lib/model.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { emptySchema, tableId, findTable, findColumn, matchEnum, finalize, mergeSchemas } from '../skills/dbplan/scripts/lib/model.mjs';

function table(over = {}) {
  return {
    id: 't', schema: 'public', name: 't', kind: 'table', external: false, comment: null,
    columns: [], primaryKey: [], foreignKeys: [], uniques: [], indexes: [], checks: [],
    rls: { enabled: false, forced: false }, policies: [], triggers: [],
    definition: null, dependsOn: [], stats: null, file: 'a.sql', line: 1,
    ...over,
  };
}

function column(over = {}) {
  return {
    name: 'c', type: 'text', nullable: true, default: null,
    primaryKey: false, unique: false, generated: false, enum: null, comment: null,
    ...over,
  };
}

function foreignKey(refTable) {
  return { name: null, columns: ['c'], refTable, refColumns: [], onDelete: null, onUpdate: null };
}

test('emptySchema has the contract shape', () => {
  assert.deepEqual(emptySchema('postgres'), {
    version: 1, dialect: 'postgres', source: 'code', sources: [],
    tables: [], enums: [], functions: [], usage: [], warnings: [],
  });
  assert.equal(emptySchema('mysql').dialect, 'mysql');
  assert.equal(emptySchema().dialect, 'postgres');
});

test('tableId: bare name for public, main, dbo and absent schema', () => {
  assert.equal(tableId(null, 'orders'), 'orders');
  assert.equal(tableId(undefined, 'orders'), 'orders');
  assert.equal(tableId('', 'orders'), 'orders');
  assert.equal(tableId('public', 'orders'), 'orders');
  assert.equal(tableId('PUBLIC', 'orders'), 'orders');
  assert.equal(tableId('main', 'orders'), 'orders');
  assert.equal(tableId('dbo', 'orders'), 'orders');
});

test('tableId: schema.name otherwise, case kept', () => {
  assert.equal(tableId('auth', 'users'), 'auth.users');
  assert.equal(tableId('Auth', 'Users'), 'Auth.Users');
  assert.equal(tableId(null, 'Users'), 'Users');
  assert.equal(tableId('auth', null), null);
});

test('findTable: exact, case-insensitive, unique name, ambiguous, missing', () => {
  const schema = emptySchema();
  schema.tables = [
    table({ id: 'orders', name: 'orders' }),
    table({ id: 'auth.users', schema: 'auth', name: 'users' }),
  ];
  assert.equal(findTable(schema, 'orders').id, 'orders');
  assert.equal(findTable(schema, 'ORDERS').id, 'orders');
  assert.equal(findTable(schema, 'auth.users').id, 'auth.users');
  assert.equal(findTable(schema, 'AUTH.USERS').id, 'auth.users');
  // unique bare-name match
  assert.equal(findTable(schema, 'users').id, 'auth.users');
  assert.equal(findTable(schema, 'nope'), null);
  assert.equal(findTable(schema, null), null);
  // an id case-insensitive match wins over a name match
  const withCase = emptySchema();
  withCase.tables = [table({ id: 'Users', name: 'Users' }), table({ id: 'auth.users', schema: 'auth', name: 'users' })];
  assert.equal(findTable(withCase, 'users').id, 'Users');
  // ambiguous bare name: two schemas, same table name
  const ambiguous = emptySchema();
  ambiguous.tables = [table({ id: 'a.x', schema: 'a', name: 'x' }), table({ id: 'b.x', schema: 'b', name: 'x' })];
  assert.equal(findTable(ambiguous, 'x'), null);
});

test('findColumn: exact then case-insensitive', () => {
  const t = table({ columns: [column({ name: 'id' }), column({ name: 'Email' })] });
  assert.equal(findColumn(t, 'id').name, 'id');
  assert.equal(findColumn(t, 'email').name, 'Email');
  assert.equal(findColumn(t, 'nope'), null);
});

test('matchEnum: strips schema, parens and array markers', () => {
  const schema = emptySchema();
  schema.enums = [
    { id: 'order_status', name: 'order_status', values: ['a'], file: null, line: 1 },
    { id: 'auth.role', name: 'role', values: ['b'], file: null, line: 2 },
  ];
  assert.equal(matchEnum(schema, 'order_status').id, 'order_status');
  assert.equal(matchEnum(schema, 'ORDER_STATUS').id, 'order_status');
  assert.equal(matchEnum(schema, 'public.order_status').id, 'order_status');
  assert.equal(matchEnum(schema, 'order_status[]').id, 'order_status');
  assert.equal(matchEnum(schema, 'role').id, 'auth.role');
  assert.equal(matchEnum(schema, 'text'), null);
  assert.equal(matchEnum(schema, ''), null);
  assert.equal(matchEnum(schema, null), null);
});

test('finalize fills refColumns from the target primary key', () => {
  const schema = emptySchema();
  schema.tables = [
    table({ id: 'customers', name: 'customers', primaryKey: ['id'], columns: [column({ name: 'id', primaryKey: true, nullable: false })] }),
    table({
      id: 'orders', name: 'orders',
      foreignKeys: [{ name: null, columns: ['customer_id'], refTable: 'customers', refColumns: [], onDelete: 'cascade', onUpdate: null }],
    }),
  ];
  finalize(schema);
  assert.deepEqual(schema.tables[1].foreignKeys[0].refColumns, ['id']);
  assert.equal(schema.tables[1].foreignKeys[0].refTable, 'customers');
});

test('finalize adds an external table for an unknown ref, with the referrer file and line', () => {
  const schema = emptySchema();
  schema.tables = [
    table({
      id: 'orders', name: 'orders', file: 'm1.sql', line: 7,
      foreignKeys: [{ name: null, columns: ['user_id'], refTable: 'auth.users', refColumns: ['id'], onDelete: null, onUpdate: null }],
    }),
  ];
  finalize(schema);
  assert.equal(schema.tables.length, 2);
  const ext = schema.tables[1];
  assert.equal(ext.id, 'auth.users');
  assert.equal(ext.schema, 'auth');
  assert.equal(ext.name, 'users');
  assert.equal(ext.external, true);
  assert.equal(ext.kind, 'table');
  assert.deepEqual(ext.columns, []);
  assert.equal(ext.file, 'm1.sql');
  assert.equal(ext.line, 7);
});

test('finalize sets column flags: primaryKey, nullable, unique from constraint and full unique index only', () => {
  const schema = emptySchema();
  schema.tables = [
    table({
      id: 't', name: 't',
      columns: [
        column({ name: 'id' }),
        column({ name: 'email' }),
        column({ name: 'slug' }),
        column({ name: 'code' }),
        column({ name: 'tmp' }),
      ],
      primaryKey: ['id'],
      uniques: [{ name: null, columns: ['email'] }],
      indexes: [
        { name: 'i1', columns: ['slug'], unique: true, where: null, method: null },
        { name: 'i2', columns: ['code'], unique: true, where: 'code is not null', method: null },
        { name: 'i3', columns: ['tmp', 'id'], unique: true, where: null, method: null },
      ],
    }),
  ];
  finalize(schema);
  const cols = Object.fromEntries(schema.tables[0].columns.map((c) => [c.name, c]));
  assert.equal(cols.id.primaryKey, true);
  assert.equal(cols.id.nullable, false);
  assert.equal(cols.email.unique, true);
  assert.equal(cols.slug.unique, true); // full unique index
  assert.equal(cols.code.unique, false); // partial unique index does not count
  assert.equal(cols.tmp.unique, false); // multi-column index does not count
});

test('finalize matches column types to enums', () => {
  const schema = emptySchema();
  schema.enums = [{ id: 'order_status', name: 'order_status', values: ['pending'], file: 'a.sql', line: 1 }];
  schema.tables = [table({ id: 'orders', name: 'orders', columns: [column({ name: 'status', type: 'order_status' }), column({ name: 'note', type: 'text' })] })];
  finalize(schema);
  assert.equal(schema.tables[0].columns[0].enum, 'order_status');
  assert.equal(schema.tables[0].columns[1].enum, null);
});

test('finalize removes duplicate tables, columns, foreign keys and warnings', () => {
  const schema = emptySchema();
  schema.tables = [
    table({ id: 't', name: 't', columns: [column({ name: 'a' }), column({ name: 'a' })] }),
    table({ id: 't', name: 't' }),
  ];
  schema.tables[0].foreignKeys = [
    { name: null, columns: ['a'], refTable: 't', refColumns: [], onDelete: null, onUpdate: null },
    { name: null, columns: ['a'], refTable: 't', refColumns: [], onDelete: null, onUpdate: null },
  ];
  schema.warnings = [
    { file: 'a.sql', line: 1, message: 'm' },
    { file: 'a.sql', line: 1, message: 'm' },
  ];
  finalize(schema);
  assert.equal(schema.tables.length, 1);
  assert.equal(schema.tables[0].columns.length, 1);
  assert.equal(schema.tables[0].foreignKeys.length, 1);
  assert.equal(schema.warnings.length, 1);
});

test('finalize resolves view dependsOn to ids and externalizes unknown refs', () => {
  const schema = emptySchema();
  schema.tables = [
    table({ id: 'orders', name: 'orders' }),
    table({ id: 'v', name: 'v', kind: 'view', dependsOn: ['orders', 'ORDERS', 'missing_table'], definition: 'select 1' }),
  ];
  finalize(schema);
  const v = schema.tables[1];
  assert.deepEqual(v.dependsOn, ['orders', 'missing_table']);
  const ext = schema.tables.find((t) => t.id === 'missing_table');
  assert.equal(ext.external, true);
});

test('finalize reference index preserves lookup priority and updates after foreign-key stubs', () => {
  const schema = emptySchema();
  schema.tables = [
    table({ id: 'Users', name: 'Users' }),
    table({ id: 'users', name: 'users' }),
    table({ id: 'auth.users', schema: 'auth', name: 'users' }),
    table({ id: 'a.item', schema: 'a', name: 'item' }),
    table({ id: 'b.item', schema: 'b', name: 'item' }),
    table({ id: 'solo', name: 'unique_name' }),
    table({
      id: 'refs', name: 'refs', file: 'refs.sql', line: 9,
      foreignKeys: [
        foreignKey('users'), foreignKey('USERS'), foreignKey('unique_name'),
        foreignKey('item'), foreignKey('ITEM'), foreignKey('public.solo'),
      ],
    }),
    table({ id: 'v', name: 'v', kind: 'view', dependsOn: ['USERS', 'unique_name', 'public.solo', 'item'] }),
  ];
  schema.functions = [{
    id: 'f', name: 'f', language: 'plpgsql', securityDefiner: false, searchPathSet: false,
    returns: 'trigger', tables: ['users', 'USERS', 'unique_name', 'item', 'missing'], file: 'a.sql', line: 1,
  }];

  finalize(schema);

  const refs = schema.tables.find((t) => t.id === 'refs');
  assert.deepEqual(refs.foreignKeys.map((fk) => fk.refTable), ['users', 'Users', 'solo', 'item', 'item', 'solo']);
  assert.deepEqual(refs.foreignKeys.map((fk) => fk.refColumns), [[], [], [], ['id'], ['id'], []]);
  assert.deepEqual(schema.tables.find((t) => t.id === 'v').dependsOn, ['Users', 'solo', 'item']);
  assert.deepEqual(schema.functions[0].tables, ['users', 'Users', 'solo', 'item']);
  assert.deepEqual(schema.tables.map((t) => t.id), [
    'Users', 'users', 'auth.users', 'a.item', 'b.item', 'solo', 'refs', 'v', 'item',
  ]);
  const stub = schema.tables.at(-1);
  assert.equal(stub.external, true);
  assert.equal(stub.file, 'refs.sql');
  assert.equal(stub.line, 9);
});

test('finalize reference index sees view-created stubs in later views and functions', () => {
  const schema = emptySchema();
  schema.tables = [
    table({
      id: 'v1', name: 'v1', kind: 'view', file: 'view1.sql', line: 4,
      dependsOn: ['auth.external', 'AUTH.EXTERNAL'],
    }),
    table({ id: 'v2', name: 'v2', kind: 'view', dependsOn: ['auth.external'] }),
  ];
  schema.functions = [{
    id: 'f', name: 'f', language: 'plpgsql', securityDefiner: false, searchPathSet: false,
    returns: 'trigger', tables: ['external', 'auth.external', 'unknown'], file: 'a.sql', line: 1,
  }];

  finalize(schema);

  assert.deepEqual(schema.tables.map((t) => t.id), ['v1', 'v2', 'auth.external']);
  assert.deepEqual(schema.tables[0].dependsOn, ['auth.external']);
  assert.deepEqual(schema.tables[1].dependsOn, ['auth.external']);
  assert.deepEqual(schema.functions[0].tables, ['auth.external']);
  assert.equal(schema.tables[2].file, 'view1.sql');
  assert.equal(schema.tables[2].line, 4);
});

test('finalize reference index preserves default-schema qualified behavior', () => {
  const schema = emptySchema();
  schema.tables = [
    table({ id: 'users', name: 'users' }),
    table({ id: 'auth.users', schema: 'auth', name: 'users' }),
    table({ id: 'missing', name: 'missing' }),
    table({
      id: 'refs', name: 'refs',
      foreignKeys: [foreignKey('public.users'), foreignKey('PUBLIC.users'), foreignKey('auth.users'), foreignKey('auth.missing')],
    }),
  ];

  finalize(schema);

  assert.deepEqual(schema.tables[3].foreignKeys.map((fk) => fk.refTable), [
    'users', 'users', 'auth.users', 'auth.missing',
  ]);
  assert.deepEqual(schema.tables.map((t) => t.id), ['users', 'auth.users', 'missing', 'refs', 'auth.missing']);
  assert.equal(schema.tables.at(-1).external, true);
});

test('finalize builds fresh reference state after external table mutations', () => {
  const schema = emptySchema();
  schema.tables = [table({ id: 'before', name: 'before' })];
  finalize(schema);

  schema.tables.push(table({ id: 'after', name: 'after' }));
  schema.tables[0].foreignKeys = [foreignKey('after')];
  finalize(schema);

  assert.equal(schema.tables.length, 2);
  assert.equal(schema.tables[0].foreignKeys[0].refTable, 'after');
  assert.equal(schema.tables[0].foreignKeys[0].refTable, findTable(schema, 'after').id);

  schema.tables.push(table({ id: 'latest', name: 'latest' }));
  assert.equal(findTable(schema, 'latest').id, 'latest');
});

test('finalize normalizes missing fields on tables from other readers', () => {
  const schema = emptySchema();
  schema.tables = [{ id: 'x', name: 'x', columns: [{ name: 'a', type: 'int' }] }];
  finalize(schema);
  const t = schema.tables[0];
  assert.equal(t.kind, 'table');
  assert.equal(t.external, false);
  assert.deepEqual(t.rls, { enabled: false, forced: false });
  assert.deepEqual(t.primaryKey, []);
  assert.deepEqual(t.foreignKeys, []);
  assert.equal(t.columns[0].nullable, true);
  assert.equal(t.columns[0].default, null);
  assert.equal(t.file, null);
});

test('mergeSchemas: primary wins, others fill in missing tables, policies, indexes, comments', () => {
  const primary = emptySchema();
  primary.tables = [
    table({
      id: 'orders', name: 'orders', comment: null,
      columns: [column({ name: 'id', type: 'int' })],
      policies: [{ name: 'p1', command: 'all', permissive: true, roles: ['public'], using: null, check: null, file: 'a', line: 1 }],
      indexes: [{ name: 'i1', columns: ['id'], unique: false, where: null, method: null }],
    }),
  ];
  const other = emptySchema();
  other.tables = [
    table({
      id: 'orders', name: 'orders', comment: 'from other',
      columns: [column({ name: 'id', type: 'text' }), column({ name: 'extra', type: 'text' })], // columns must NOT merge
      policies: [
        { name: 'p1', command: 'select', permissive: true, roles: ['public'], using: null, check: null, file: 'b', line: 1 },
        { name: 'p2', command: 'all', permissive: true, roles: ['public'], using: 'x', check: null, file: 'b', line: 2 },
      ],
      indexes: [
        { name: 'i1', columns: ['id'], unique: true, where: null, method: null },
        { name: 'i2', columns: ['id'], unique: false, where: 'id > 0', method: null },
      ],
      triggers: [{ name: 'tr', timing: 'before', events: ['insert'], function: 'f' }],
      rls: { enabled: true, forced: false },
    }),
    table({ id: 'customers', name: 'customers' }),
  ];
  other.enums = [{ id: 'e1', name: 'e1', values: ['a'], file: 'b', line: 1 }];
  other.functions = [{ id: 'f1', name: 'f1', language: 'plpgsql', securityDefiner: false, searchPathSet: false, returns: 'trigger', tables: [], file: 'b', line: 1 }];
  other.sources = [{ file: 'b.sql', kind: 'sql' }];

  const out = mergeSchemas(primary, [other]);
  assert.equal(out, primary);
  const orders = primary.tables.find((t) => t.id === 'orders');
  assert.equal(orders.comment, 'from other');
  assert.equal(orders.columns.length, 1); // primary columns win
  assert.equal(orders.columns[0].type, 'int');
  assert.deepEqual(orders.policies.map((p) => p.name), ['p1', 'p2']);
  assert.equal(orders.policies[0].command, 'all'); // primary policy wins
  assert.deepEqual(orders.indexes.map((i) => i.name), ['i1', 'i2']);
  assert.equal(orders.indexes[0].unique, false); // primary index wins
  assert.deepEqual(orders.triggers.map((t) => t.name), ['tr']);
  assert.deepEqual(orders.rls, { enabled: true, forced: false });
  assert.ok(primary.tables.find((t) => t.id === 'customers'));
  assert.deepEqual(primary.enums.map((e) => e.id), ['e1']);
  assert.deepEqual(primary.functions.map((f) => f.id), ['f1']);
  assert.deepEqual(primary.sources, [{ file: 'b.sql', kind: 'sql' }]);
});

test('mergeSchemas accepts a single schema and does not duplicate sources or warnings', () => {
  const primary = emptySchema();
  primary.sources = [{ file: 'a.sql', kind: 'sql' }];
  primary.warnings = [{ file: 'a.sql', line: 1, message: 'm' }];
  const other = emptySchema();
  other.sources = [{ file: 'a.sql', kind: 'sql' }, { file: 'b.sql', kind: 'sql' }];
  other.warnings = [{ file: 'a.sql', line: 1, message: 'm' }, { file: 'b.sql', line: 2, message: 'n' }];
  mergeSchemas(primary, other);
  assert.deepEqual(primary.sources, [{ file: 'a.sql', kind: 'sql' }, { file: 'b.sql', kind: 'sql' }]);
  assert.equal(primary.warnings.length, 2);
});
