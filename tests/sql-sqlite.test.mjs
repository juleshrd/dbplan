// Tests for the SQLite side of the SQL reader.
import test from 'node:test';
import assert from 'node:assert/strict';
import { emptySchema, finalize, findTable } from '../skills/dbplan/scripts/lib/model.mjs';
import { applySql, detectDialect } from '../skills/dbplan/scripts/lib/sql-schema.mjs';

function lite(sql, file = 's.sql') {
  const schema = emptySchema('sqlite');
  applySql(schema, sql, { file, dialect: 'sqlite' });
  finalize(schema);
  return schema;
}

function cols(schema, id) {
  const t = findTable(schema, id);
  return Object.fromEntries(t.columns.map((c) => [c.name, c]));
}

test('sqlite: bracket and double-quote identifiers, columns with no type', () => {
  const schema = lite(`
CREATE TABLE [order items] ([id] INTEGER PRIMARY KEY, [item name] TEXT, [note], "quoted col" BLOB);
`);
  const t = findTable(schema, 'order items');
  assert.ok(t);
  assert.deepEqual(t.columns.map((c) => c.name), ['id', 'item name', 'note', 'quoted col']);
  assert.equal(cols(schema, 'order items').note.type, '');
  assert.equal(cols(schema, 'order items')['item name'].type, 'TEXT');
  assert.deepEqual(schema.warnings, []);
});

test('sqlite: INTEGER PRIMARY KEY AUTOINCREMENT, WITHOUT ROWID, STRICT', () => {
  const schema = lite(`
CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE s (id INTEGER PRIMARY KEY, x TEXT) STRICT;
CREATE TABLE u (a, b) WITHOUT ROWID, STRICT;
`);
  const c = cols(schema, 't');
  assert.equal(c.id.type, 'INTEGER');
  assert.equal(c.id.primaryKey, true);
  assert.equal(c.id.generated, false); // AUTOINCREMENT is implied, not generated
  assert.equal(c.id.default, null);
  assert.equal(c.id.nullable, false);
  assert.deepEqual(findTable(schema, 't').primaryKey, ['id']);
  assert.deepEqual(findTable(schema, 's').columns.map((x) => x.name), ['id', 'x']);
  assert.deepEqual(findTable(schema, 'u').columns.map((x) => x.name), ['a', 'b']);
  assert.deepEqual(schema.warnings, []);
});

test('sqlite: table-level constraints, defaults with parens, checks', () => {
  const schema = lite(`
CREATE TABLE t (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  age INTEGER DEFAULT (18 + 1) CHECK (age >= 0),
  parent_id INTEGER REFERENCES t(id) ON DELETE SET NULL,
  CONSTRAINT uq UNIQUE (email, age)
);
`);
  const t = findTable(schema, 't');
  assert.deepEqual(t.uniques, [
    { name: null, columns: ['email'] },
    { name: 'uq', columns: ['email', 'age'] },
  ]);
  assert.deepEqual(t.checks, [{ name: null, expression: 'age >= 0' }]);
  assert.equal(cols(schema, 't').age.default, '(18 + 1)');
  assert.deepEqual(t.foreignKeys, [{
    name: null, columns: ['parent_id'], refTable: 't', refColumns: ['id'],
    onDelete: 'set null', onUpdate: null,
  }]);
  assert.equal(cols(schema, 't').email.unique, true);
});

test('sqlite: the rebuild pattern keeps the name and foreign keys pointing at it', () => {
  const schema = lite(`
PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL);
CREATE TABLE posts (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, title TEXT);
CREATE TABLE new_users (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL, name TEXT DEFAULT 'anon');
INSERT INTO new_users (id, email, name) SELECT id, email, 'anon' FROM users;
DROP TABLE users;
ALTER TABLE new_users RENAME TO users;
COMMIT;
PRAGMA foreign_keys=ON;
`);
  assert.deepEqual(schema.tables.map((t) => t.id).sort(), ['posts', 'users']);
  const users = findTable(schema, 'users');
  assert.deepEqual(users.columns.map((c) => c.name), ['id', 'email', 'name']);
  assert.equal(users.name, 'users');
  const posts = findTable(schema, 'posts');
  assert.equal(posts.foreignKeys.length, 1);
  assert.deepEqual(posts.foreignKeys[0], {
    name: null, columns: ['user_id'], refTable: 'users', refColumns: ['id'],
    onDelete: 'cascade', onUpdate: null,
  });
  assert.deepEqual(schema.warnings, []);
});

test('sqlite: the __new_ prefix variant of the rebuild pattern', () => {
  const schema = lite(`
CREATE TABLE t (id INTEGER PRIMARY KEY, a TEXT);
CREATE TABLE r (id INTEGER PRIMARY KEY, t_id INTEGER REFERENCES t(id));
CREATE TABLE __new_t (id INTEGER PRIMARY KEY, a TEXT, b TEXT);
INSERT INTO __new_t SELECT id, a, NULL FROM t;
DROP TABLE t;
ALTER TABLE __new_t RENAME TO t;
`);
  const t = findTable(schema, 't');
  assert.deepEqual(t.columns.map((c) => c.name), ['id', 'a', 'b']);
  assert.equal(findTable(schema, 'r').foreignKeys[0].refTable, 't');
  assert.deepEqual(schema.warnings, []);
});

test('sqlite: virtual tables: fts5 columns from arguments, shadow tables hidden', () => {
  const schema = lite(`
CREATE VIRTUAL TABLE email_fts USING fts5(sender, subject, body, tokenize='porter unicode61');
CREATE TABLE email_fts_data (id INTEGER PRIMARY KEY, block BLOB);
CREATE TABLE email_fts_idx (segid INTEGER, term TEXT);
CREATE TABLE email_fts_content (id INTEGER PRIMARY KEY, c0 TEXT);
CREATE TABLE email_fts_docsize (id INTEGER PRIMARY KEY, sz BLOB);
CREATE TABLE email_fts_config (k PRIMARY KEY, v);
CREATE TABLE real_table (id INTEGER PRIMARY KEY);
`);
  assert.deepEqual(schema.tables.map((t) => t.id).sort(), ['email_fts', 'real_table']);
  const fts = findTable(schema, 'email_fts');
  assert.deepEqual(fts.columns.map((c) => c.name), ['sender', 'subject', 'body']);
  assert.deepEqual(schema.warnings, []);
});

test('sqlite: shadow tables created before the virtual table are hidden too', () => {
  const schema = lite(`
CREATE TABLE fts_data (id INTEGER PRIMARY KEY, block BLOB);
CREATE VIRTUAL TABLE fts USING fts5(a, b);
`);
  assert.deepEqual(schema.tables.map((t) => t.id), ['fts']);
});

test('sqlite: non-fts5 virtual tables get no columns but no warning', () => {
  const schema = lite('CREATE VIRTUAL TABLE coords USING rtree(id, minX, maxX, minY, maxY);');
  const t = findTable(schema, 'coords');
  assert.ok(t);
  assert.deepEqual(t.columns, []);
  assert.deepEqual(schema.warnings, []);
});

test('sqlite: CREATE INDEX with WHERE, DROP INDEX, ALTER TABLE ADD COLUMN and RENAME', () => {
  const schema = lite(`
CREATE TABLE t (id INTEGER PRIMARY KEY, a TEXT, b INTEGER);
CREATE INDEX t_a_idx ON t (a) WHERE b > 0;
CREATE UNIQUE INDEX t_b_idx ON t (b);
ALTER TABLE t ADD COLUMN c TEXT DEFAULT 'x';
ALTER TABLE t RENAME COLUMN a TO a2;
DROP INDEX t_b_idx;
`);
  const t = findTable(schema, 't');
  assert.deepEqual(t.columns.map((c) => c.name), ['id', 'a2', 'b', 'c']);
  assert.deepEqual(t.indexes, [
    { name: 't_a_idx', columns: ['a2'], unique: false, where: 'b > 0', method: null },
  ]);
  assert.equal(cols(schema, 't').c.default, "'x'");
  assert.equal(cols(schema, 't').b.unique, false); // index dropped
  assert.deepEqual(schema.warnings, []);
});

test('sqlite: DROP COLUMN follows through', () => {
  const schema = lite(`
CREATE TABLE t (id INTEGER PRIMARY KEY, a TEXT, b INTEGER);
CREATE INDEX t_a_idx ON t (a);
ALTER TABLE t DROP COLUMN a;
`);
  const t = findTable(schema, 't');
  assert.deepEqual(t.columns.map((c) => c.name), ['id', 'b']);
  assert.deepEqual(t.indexes, []);
});

test('sqlite: INSERT, PRAGMA, BEGIN/COMMIT are silent; broken SQL warns and continues', () => {
  const schema = lite(`
PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE ok (id INTEGER PRIMARY KEY);
INSERT INTO ok VALUES (1);
CREATE TABLE broken (id INTEGER, ;
CREATE TABLE ok2 (id INTEGER PRIMARY KEY);
COMMIT;
`);
  assert.ok(findTable(schema, 'ok'));
  assert.ok(findTable(schema, 'ok2'));
  assert.equal(findTable(schema, 'broken'), null);
  assert.equal(schema.warnings.length, 1);
  assert.equal(schema.warnings[0].file, 's.sql');
  assert.equal(schema.warnings[0].line, 6);
});

test('sqlite: detectDialect picks sqlite', () => {
  assert.equal(detectDialect(['CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT) WITHOUT ROWID;']), 'sqlite');
  assert.equal(detectDialect(['PRAGMA foreign_keys=OFF; CREATE VIRTUAL TABLE f USING fts5(a);']), 'sqlite');
  assert.equal(detectDialect(['CREATE TABLE t (id int);']), 'postgres'); // no signal: default
});

test('sqlite: CREATE TABLE AS leaves no table behind, views work with dependsOn', () => {
  const schema = lite(`
CREATE TABLE a (id INTEGER PRIMARY KEY, x TEXT);
CREATE TABLE b (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a(id));
CREATE VIEW v AS SELECT a.id FROM a JOIN b ON b.a_id = a.id;
CREATE TABLE c AS SELECT 1 AS id;
`);
  const v = findTable(schema, 'v');
  assert.equal(v.kind, 'view');
  assert.deepEqual(v.dependsOn.sort(), ['a', 'b']);
  assert.equal(findTable(schema, 'c'), null);
  assert.deepEqual(schema.warnings, []);
});
