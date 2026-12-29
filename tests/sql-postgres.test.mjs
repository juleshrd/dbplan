// Tests for the SQL side: tokenizer, splitter, Postgres DDL reader.
import test from 'node:test';
import assert from 'node:assert/strict';
import { emptySchema, finalize, findTable } from '../skills/dbplan/scripts/lib/model.mjs';
import { tokenize, splitStatements } from '../skills/dbplan/scripts/lib/sql-tokens.mjs';
import { applySql, detectDialect } from '../skills/dbplan/scripts/lib/sql-schema.mjs';

function pg(sql, file = 'm.sql') {
  const schema = emptySchema('postgres');
  applySql(schema, sql, { file, dialect: 'postgres' });
  finalize(schema);
  return schema;
}

function cols(schema, id) {
  const t = findTable(schema, id);
  return Object.fromEntries(t.columns.map((c) => [c.name, c]));
}

// ---------------------------------------------------------------------------
// tokenizer
// ---------------------------------------------------------------------------

test('tokenize: words, numbers, punct, strings with positions and lines', () => {
  const tokens = tokenize("SELECT a, 42, 'it''s' FROM t;\n-- comment\nWHERE x >= 1", 'postgres');
  assert.deepEqual(
    tokens.map((t) => [t.type, t.value]),
    [
      ['word', 'select'], ['word', 'a'], ['punct', ','], ['number', '42'], ['punct', ','],
      ['string', "it's"], ['word', 'from'], ['word', 't'], ['punct', ';'],
      ['word', 'where'], ['word', 'x'], ['punct', '>='], ['number', '1'],
    ]
  );
  assert.equal(tokens[0].line, 1);
  assert.equal(tokens[0].start, 0);
  assert.equal(tokens[0].end, 6);
  assert.equal(tokens[9].line, 3); // WHERE after the comment line
  assert.equal(tokens[5].raw, "'it''s'");
});

test('tokenize: postgres folds unquoted words, quoted identifiers keep case', () => {
  const tokens = tokenize('CREATE TABLE "MyTable" (SomeCol INT)', 'postgres');
  assert.deepEqual(tokens.map((t) => [t.type, t.value]), [
    ['word', 'create'], ['word', 'table'], ['quoted', 'MyTable'], ['punct', '('],
    ['word', 'somecol'], ['word', 'int'], ['punct', ')'],
  ]);
  assert.equal(tokens[2].raw, '"MyTable"');
});

test('tokenize: dollar quotes are one string token, $1 is a param', () => {
  const tokens = tokenize('DO $$ BEGIN NULL; END $$; SELECT $1', 'postgres');
  assert.deepEqual(tokens.map((t) => [t.type, t.value]), [
    ['word', 'do'], ['string', ' BEGIN NULL; END '], ['punct', ';'],
    ['word', 'select'], ['param', '$1'],
  ]);
  const tagged = tokenize('SELECT $func$body$func$', 'postgres');
  assert.deepEqual(tagged.map((t) => [t.type, t.value]), [['word', 'select'], ['string', 'body']]);
});

test('tokenize: E strings, nested block comments, :: cast', () => {
  const tokens = tokenize("SELECT E'a\\nb', 1::int /* outer /* inner */ done */ FROM t", 'postgres');
  assert.deepEqual(tokens.map((t) => [t.type, t.value]), [
    ['word', 'select'], ['string', 'a\nb'], ['punct', ','], ['number', '1'],
    ['punct', '::'], ['word', 'int'], ['word', 'from'], ['word', 't'],
  ]);
});

test('tokenize: mysql backticks, # comments, conditional comments applied', () => {
  const tokens = tokenize('SELECT `a` # comment\nFROM t /*!40101 WHERE x = 1 */', 'mysql');
  assert.deepEqual(tokens.map((t) => [t.type, t.value]), [
    ['word', 'SELECT'], ['quoted', 'a'], ['word', 'FROM'], ['word', 't'],
    ['word', 'WHERE'], ['word', 'x'], ['punct', '='], ['number', '1'],
  ]);
  // mysql words keep their case
  assert.equal(tokens[0].value, 'SELECT');
});

test('tokenize: sqlite brackets and params', () => {
  const tokens = tokenize('SELECT [a b], :name, ? FROM t', 'sqlite');
  assert.deepEqual(tokens.map((t) => [t.type, t.value]), [
    ['word', 'SELECT'], ['quoted', 'a b'], ['punct', ','], ['param', ':name'],
    ['punct', ','], ['param', '?'], ['word', 'FROM'], ['word', 't'],
  ]);
});

// ---------------------------------------------------------------------------
// splitStatements
// ---------------------------------------------------------------------------

test('splitStatements: splits on ;, skips comments, keeps line numbers', () => {
  const sts = splitStatements('-- c\nCREATE TABLE a (id int);\n\nCREATE TABLE b (id int);', 'postgres');
  assert.equal(sts.length, 2);
  assert.equal(sts[0].line, 2);
  assert.equal(sts[1].line, 4);
  assert.equal(sts[0].tokens[0].value, 'create');
  assert.equal(sts[0].tokens[0].line, 2);
});

test('splitStatements: semicolons inside strings and dollar quotes do not split', () => {
  const sts = splitStatements("INSERT INTO t VALUES ('a;b'); DO $$ BEGIN x; END $$; SELECT 1;", 'postgres');
  assert.equal(sts.length, 3);
  assert.equal(sts[1].tokens[1].type, 'string');
});

test('splitStatements: pg_dump COPY data blocks and backslash commands are skipped', () => {
  const sql = [
    '\\connect template1',
    'COPY public.orders (id, name) FROM stdin;',
    '1\tfoo',
    '2\tbar;baz',
    '\\.',
    '',
    'CREATE TABLE after_copy (id int);',
    '\\dt',
  ].join('\n');
  const sts = splitStatements(sql, 'postgres');
  assert.equal(sts.length, 2);
  assert.equal(sts[0].tokens[0].value, 'copy');
  assert.equal(sts[1].tokens[1].value, 'table');
  assert.equal(sts[1].tokens[2].value, 'after_copy');
  assert.equal(sts[1].line, 7);
});

test('splitStatements: mysql DELIMITER switches the terminator', () => {
  const sql = 'DELIMITER ;;\nCREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END ;;\nDELIMITER ;\nCREATE TABLE t (id int);';
  const sts = splitStatements(sql, 'mysql');
  assert.equal(sts.length, 2);
  assert.equal(sts[0].tokens[0].value, 'CREATE');
  assert.equal(sts[0].tokens[1].value, 'PROCEDURE');
  assert.equal(sts[1].tokens[2].value, 't');
});

// ---------------------------------------------------------------------------
// detectDialect
// ---------------------------------------------------------------------------

test('detectDialect: scores typical syntax, defaults to postgres', () => {
  assert.equal(detectDialect([]), 'postgres');
  assert.equal(detectDialect(['']), 'postgres');
  assert.equal(detectDialect(['SELECT 1']), 'postgres');
  assert.equal(detectDialect(['CREATE TABLE t (id serial primary key, data jsonb default \'{}\'::jsonb);']), 'postgres');
  assert.equal(detectDialect(['CREATE TABLE `t` (`id` int auto_increment primary key) ENGINE=InnoDB;']), 'mysql');
  assert.equal(detectDialect(['/*!40101 SET NAMES utf8 */; CREATE TABLE `t` (id int) ENGINE=InnoDB;']), 'mysql');
  assert.equal(detectDialect(['CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT);']), 'sqlite');
  assert.equal(detectDialect(['CREATE VIRTUAL TABLE f USING fts5(a, b);']), 'sqlite');
  assert.equal(detectDialect(['CREATE TABLE t (id int);', 'CREATE TABLE `u` (`id` int auto_increment) ENGINE=x;']), 'mysql');
});

// ---------------------------------------------------------------------------
// CREATE TABLE
// ---------------------------------------------------------------------------

test('postgres: CREATE TABLE with inline and table-level constraints', () => {
  const schema = pg(`
CREATE TABLE customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  name text,
  CONSTRAINT customers_email_key UNIQUE (email)
);
CREATE TABLE orders (
  id serial,
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  total numeric(10,2) NOT NULL DEFAULT 0,
  note text DEFAULT 'a ''quoted'' value',
  PRIMARY KEY (id),
  CONSTRAINT orders_total_check CHECK (total >= 0),
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON UPDATE CASCADE
);
`);
  const customers = findTable(schema, 'customers');
  assert.equal(customers.file, 'm.sql');
  assert.equal(customers.line, 2);
  assert.deepEqual(customers.primaryKey, ['id']);
  assert.deepEqual(customers.uniques, [{ name: 'customers_email_key', columns: ['email'] }]);
  const cc = cols(schema, 'customers');
  assert.equal(cc.id.type, 'uuid');
  assert.equal(cc.id.nullable, false);
  assert.equal(cc.id.primaryKey, true);
  assert.equal(cc.id.default, 'gen_random_uuid()');
  assert.equal(cc.email.nullable, false);
  assert.equal(cc.email.unique, true);
  assert.equal(cc.name.nullable, true);

  const orders = findTable(schema, 'orders');
  assert.deepEqual(orders.primaryKey, ['id']);
  assert.equal(orders.foreignKeys.length, 2);
  assert.deepEqual(orders.foreignKeys[0], {
    name: null, columns: ['customer_id'], refTable: 'customers', refColumns: ['id'],
    onDelete: 'cascade', onUpdate: null,
  });
  assert.deepEqual(orders.foreignKeys[1], {
    name: null, columns: ['customer_id'], refTable: 'customers', refColumns: ['id'],
    onDelete: null, onUpdate: 'cascade',
  });
  assert.deepEqual(orders.checks, [{ name: 'orders_total_check', expression: 'total >= 0' }]);
  const oc = cols(schema, 'orders');
  assert.equal(oc.id.type, 'serial');
  assert.equal(oc.total.type, 'numeric(10,2)');
  assert.equal(oc.total.default, '0');
  assert.equal(oc.note.default, "'a ''quoted'' value'");
  assert.deepEqual(schema.warnings, []);
});

test('postgres: multi-word types, arrays, identity, generated columns', () => {
  const schema = pg(`
CREATE TABLE types (
  a timestamp with time zone,
  b timestamp without time zone,
  c double precision,
  d character varying(20),
  e numeric(10,2),
  f integer[],
  g text[] NOT NULL DEFAULT '{}',
  h bigint GENERATED ALWAYS AS IDENTITY,
  i bigint GENERATED BY DEFAULT AS IDENTITY,
  j text GENERATED ALWAYS AS (lower(email)) STORED,
  k int DEFAULT (1 + (2 * 3))
);
`);
  const c = cols(schema, 'types');
  assert.equal(c.a.type, 'timestamp with time zone');
  assert.equal(c.b.type, 'timestamp without time zone');
  assert.equal(c.c.type, 'double precision');
  assert.equal(c.d.type, 'character varying(20)');
  assert.equal(c.e.type, 'numeric(10,2)');
  assert.equal(c.f.type, 'integer[]');
  assert.equal(c.g.type, 'text[]');
  assert.equal(c.g.default, "'{}'");
  assert.equal(c.h.generated, true);
  assert.equal(c.h.nullable, true);
  assert.equal(c.i.generated, true);
  assert.equal(c.j.generated, true);
  assert.equal(c.j.default, 'lower(email)');
  assert.equal(c.k.default, '(1 + (2 * 3))');
  assert.deepEqual(schema.warnings, []);
});

test('postgres: schemas and quoted identifiers', () => {
  const schema = pg(`
CREATE TABLE auth.users (id int PRIMARY KEY, email text);
CREATE TABLE "Auth"."OrderItems" ("Id" int PRIMARY KEY, "UserId" int REFERENCES auth.users(id));
CREATE TABLE public.plain (id int);
`);
  assert.deepEqual(schema.tables.map((t) => t.id).sort(), ['Auth.OrderItems', 'auth.users', 'plain'].sort());
  const auth = findTable(schema, 'auth.users');
  assert.equal(auth.schema, 'auth');
  assert.equal(auth.name, 'users');
  const quoted = findTable(schema, 'Auth.OrderItems');
  assert.equal(quoted.name, 'OrderItems');
  assert.equal(quoted.schema, 'Auth');
  assert.deepEqual(quoted.columns.map((c) => c.name), ['Id', 'UserId']);
  assert.equal(quoted.foreignKeys[0].refTable, 'auth.users');
  const plain = findTable(schema, 'plain');
  assert.equal(plain.id, 'plain');
  assert.equal(plain.schema, 'public');
});

test('postgres: IF NOT EXISTS on an existing table changes nothing', () => {
  const schema = pg(`
CREATE TABLE t (id int PRIMARY KEY, a text);
CREATE TABLE IF NOT EXISTS t (id int PRIMARY KEY, b text);
CREATE TABLE IF NOT EXISTS u (id int);
`);
  const t = findTable(schema, 't');
  assert.deepEqual(t.columns.map((c) => c.name), ['id', 'a']);
  assert.ok(findTable(schema, 'u'));
  assert.deepEqual(schema.warnings, []);
});

test('postgres: CREATE TABLE without IF NOT EXISTS on an existing table warns and skips', () => {
  const schema = pg(`
CREATE TABLE t (id int);
CREATE TABLE t (id int, x text);
`);
  assert.deepEqual(findTable(schema, 't').columns.map((c) => c.name), ['id']);
  assert.equal(schema.warnings.length, 1);
  assert.equal(schema.warnings[0].file, 'm.sql');
  assert.equal(schema.warnings[0].line, 3);
});

test('postgres: CREATE TABLE AS gives a columns-unknown warning', () => {
  const schema = pg('CREATE TABLE t AS SELECT 1 AS id, 2 AS val;');
  const t = findTable(schema, 't');
  assert.deepEqual(t.columns, []);
  assert.equal(schema.warnings.length, 1);
  assert.match(schema.warnings[0].message, /columns of table "t" are not known/);
  assert.equal(schema.warnings[0].line, 1);
});

test('postgres: CREATE TABLE LIKE and PARTITION OF copy columns from the parent', () => {
  const schema = pg(`
CREATE TABLE base (id int PRIMARY KEY, name text NOT NULL DEFAULT 'x');
CREATE TABLE copy1 (LIKE base INCLUDING DEFAULTS);
CREATE TABLE child PARTITION OF base FOR VALUES IN ('a');
CREATE TABLE copy2 LIKE missing_parent;
`);
  assert.deepEqual(cols(schema, 'copy1') && findTable(schema, 'copy1').columns.map((c) => c.name), ['id', 'name']);
  assert.deepEqual(findTable(schema, 'copy1').primaryKey, ['id']);
  const child = findTable(schema, 'child');
  assert.deepEqual(child.columns.map((c) => c.name), ['id', 'name']);
  assert.deepEqual(child.primaryKey, ['id']);
  assert.equal(findTable(schema, 'copy2').columns.length, 0);
  assert.equal(schema.warnings.length, 1);
  assert.match(schema.warnings[0].message, /LIKE "missing_parent"/);
});

test('postgres: INHERITS is parsed without breaking', () => {
  const schema = pg(`
CREATE TABLE parent (id int PRIMARY KEY, name text);
CREATE TABLE child (extra text) INHERITS (parent);
`);
  assert.deepEqual(findTable(schema, 'child').columns.map((c) => c.name), ['extra']);
  assert.deepEqual(schema.warnings, []);
});

// ---------------------------------------------------------------------------
// indexes
// ---------------------------------------------------------------------------

test('postgres: CREATE INDEX with expressions, partial WHERE, USING, INCLUDE', () => {
  const schema = pg(`
CREATE TABLE t (id int PRIMARY KEY, email text, lower_email text, created_at timestamp);
CREATE INDEX t_email_idx ON t (email);
CREATE UNIQUE INDEX t_lower_idx ON t (lower(email));
CREATE INDEX t_created_idx ON t USING btree (created_at DESC) INCLUDE (email) WHERE created_at > now() - interval '1 day';
CREATE INDEX IF NOT EXISTS t_email_idx ON t (email);
`);
  const t = findTable(schema, 't');
  assert.deepEqual(t.indexes, [
    { name: 't_email_idx', columns: ['email'], unique: false, where: null, method: null },
    { name: 't_lower_idx', columns: ['lower(email)'], unique: true, where: null, method: null },
    {
      name: 't_created_idx', columns: ['created_at'], unique: false,
      where: "created_at > now() - interval '1 day'", method: 'btree',
    },
  ]);
  // IF NOT EXISTS on an existing index changes nothing
  assert.equal(t.indexes.length, 3);
  assert.deepEqual(schema.warnings, []);
});

test('postgres: unique index sets column.unique only when full and single-column', () => {
  const schema = pg(`
CREATE TABLE t (a int, b int, c int);
CREATE UNIQUE INDEX uq_a ON t (a);
CREATE UNIQUE INDEX uq_b ON t (b) WHERE b > 0;
CREATE UNIQUE INDEX uq_c ON t (c, a);
`);
  const c = cols(schema, 't');
  assert.equal(c.a.unique, true);
  assert.equal(c.b.unique, false);
  assert.equal(c.c.unique, false);
});

test('postgres: DROP INDEX and index on unknown table', () => {
  const schema = pg(`
CREATE TABLE t (id int, a int);
CREATE INDEX t_a_idx ON t (a);
DROP INDEX t_a_idx;
DROP INDEX IF EXISTS missing_idx;
CREATE INDEX bad_idx ON nope (id);
`);
  assert.deepEqual(findTable(schema, 't').indexes, []);
  assert.equal(schema.warnings.length, 1);
  assert.match(schema.warnings[0].message, /index "bad_idx" on unknown table "nope"/);
});

// ---------------------------------------------------------------------------
// ALTER TABLE
// ---------------------------------------------------------------------------

test('postgres: ALTER TABLE with several comma-separated actions', () => {
  const schema = pg(`
CREATE TABLE t (id int PRIMARY KEY, a text, b int DEFAULT 1, c text);
ALTER TABLE t
  ADD COLUMN d text DEFAULT 'x',
  ADD COLUMN IF NOT EXISTS a text,
  DROP COLUMN c,
  ALTER COLUMN a SET NOT NULL,
  ALTER COLUMN b DROP DEFAULT,
  ALTER COLUMN b SET DEFAULT 5,
  ALTER COLUMN b TYPE bigint,
  RENAME COLUMN a TO a2,
  ADD CONSTRAINT t_d_check CHECK (d <> ''),
  DROP CONSTRAINT t_d_check;
`);
  const t = findTable(schema, 't');
  assert.deepEqual(t.columns.map((c) => c.name), ['id', 'a2', 'b', 'd']);
  const c = cols(schema, 't');
  assert.equal(c.a2.nullable, false);
  assert.equal(c.b.default, '5');
  assert.equal(c.b.type, 'bigint');
  assert.equal(c.d.default, "'x'");
  assert.deepEqual(t.checks, []);
  assert.deepEqual(schema.warnings, []);
});

test('postgres: ALTER TABLE ADD CONSTRAINT foreign key, unique, primary key', () => {
  const schema = pg(`
CREATE TABLE a (id int PRIMARY KEY);
CREATE TABLE b (id int, a_id int, email text);
ALTER TABLE b ADD CONSTRAINT b_a_fk FOREIGN KEY (a_id) REFERENCES a(id) ON DELETE SET NULL;
ALTER TABLE b ADD CONSTRAINT b_email_key UNIQUE (email);
ALTER TABLE b ADD PRIMARY KEY (id);
ALTER TABLE b DROP CONSTRAINT b_email_key;
`);
  const b = findTable(schema, 'b');
  assert.deepEqual(b.primaryKey, ['id']);
  assert.deepEqual(b.foreignKeys, [{
    name: 'b_a_fk', columns: ['a_id'], refTable: 'a', refColumns: ['id'],
    onDelete: 'set null', onUpdate: null,
  }]);
  assert.deepEqual(b.uniques, []);
});

test('postgres: ALTER TABLE RENAME TO follows through to foreign keys and views, keeps file and line', () => {
  const schema = pg(`
CREATE TABLE old_name (id int PRIMARY KEY);
CREATE TABLE refs (id int PRIMARY KEY, old_id int REFERENCES old_name(id));
CREATE VIEW v AS SELECT id FROM old_name;
ALTER TABLE old_name RENAME TO new_name;
`, 'mig/001.sql');
  const t = findTable(schema, 'new_name');
  assert.ok(t);
  assert.equal(findTable(schema, 'old_name'), null);
  assert.equal(t.file, 'mig/001.sql');
  assert.equal(t.line, 2); // still where it was created
  const refs = findTable(schema, 'refs');
  assert.equal(refs.foreignKeys[0].refTable, 'new_name');
  const v = findTable(schema, 'v');
  assert.deepEqual(v.dependsOn, ['new_name']);
});

test('postgres: RENAME COLUMN follows through to keys, indexes, checks, policies and other tables', () => {
  const schema = pg(`
CREATE TABLE t (id int PRIMARY KEY, old_col int, other int);
CREATE TABLE r (id int PRIMARY KEY, t_id int REFERENCES t(id));
ALTER TABLE t ADD CONSTRAINT t_old_key UNIQUE (old_col);
CREATE INDEX t_old_idx ON t (old_col);
ALTER TABLE t ADD CONSTRAINT t_check CHECK (old_col > 0);
ALTER TABLE t ENABLE ROW LEVEL SECURITY;
CREATE POLICY p ON t USING (old_col > 0);
ALTER TABLE r ADD CONSTRAINT r_fk FOREIGN KEY (t_id) REFERENCES t(old_col);
ALTER TABLE t RENAME COLUMN old_col TO new_col;
`);
  const t = findTable(schema, 't');
  assert.deepEqual(t.columns.map((c) => c.name), ['id', 'new_col', 'other']);
  assert.deepEqual(t.uniques, [{ name: 't_old_key', columns: ['new_col'] }]);
  assert.deepEqual(t.indexes.map((i) => i.columns), [['new_col']]);
  assert.deepEqual(t.checks, [{ name: 't_check', expression: 'new_col > 0' }]);
  assert.equal(t.policies[0].using, 'new_col > 0');
  const r = findTable(schema, 'r');
  // the inline FK references t(id) and is untouched; the named one follows the rename
  assert.deepEqual(r.foreignKeys[0].refColumns, ['id']);
  assert.deepEqual(r.foreignKeys.find((fk) => fk.name === 'r_fk').refColumns, ['new_col']);
});

test('postgres: DROP COLUMN follows through to indexes, uniques, checks and foreign keys', () => {
  const schema = pg(`
CREATE TABLE t (id int PRIMARY KEY, doomed int, keep int);
CREATE TABLE r (id int PRIMARY KEY, t_id int REFERENCES t(doomed), keep_id int REFERENCES t(keep));
CREATE INDEX t_doomed_idx ON t (doomed);
ALTER TABLE t ADD CONSTRAINT uq UNIQUE (doomed);
ALTER TABLE t ADD CONSTRAINT ck CHECK (doomed > 0);
ALTER TABLE t DROP COLUMN doomed;
`);
  const t = findTable(schema, 't');
  assert.deepEqual(t.columns.map((c) => c.name), ['id', 'keep']);
  assert.deepEqual(t.indexes, []);
  assert.deepEqual(t.uniques, []);
  assert.deepEqual(t.checks, []);
  const r = findTable(schema, 'r');
  assert.equal(r.foreignKeys.length, 1);
  assert.deepEqual(r.foreignKeys[0].refColumns, ['keep']);
});

test('postgres: ALTER TABLE SET SCHEMA moves the table and its references', () => {
  const schema = pg(`
CREATE TABLE t (id int PRIMARY KEY);
CREATE TABLE r (id int PRIMARY KEY, t_id int REFERENCES t(id));
ALTER TABLE t SET SCHEMA auth;
`);
  const t = findTable(schema, 'auth.t');
  assert.ok(t);
  assert.equal(t.schema, 'auth');
  assert.equal(findTable(schema, 'r').foreignKeys[0].refTable, 'auth.t');
});

test('postgres: ALTER TABLE ONLY (pg_dump style) and ALTER TABLE IF EXISTS', () => {
  const schema = pg(`
CREATE TABLE public.t (id int);
ALTER TABLE ONLY public.t ADD COLUMN x text;
ALTER TABLE ONLY public.t ALTER COLUMN id SET DEFAULT 42;
ALTER TABLE IF EXISTS missing ADD COLUMN y int;
ALTER TABLE missing2 ADD COLUMN y int;
`);
  const t = findTable(schema, 't');
  assert.deepEqual(t.columns.map((c) => c.name), ['id', 'x']);
  assert.equal(cols(schema, 't').id.default, '42');
  assert.equal(schema.warnings.length, 1);
  assert.match(schema.warnings[0].message, /unknown table "missing2"/);
});

// ---------------------------------------------------------------------------
// DROP TABLE
// ---------------------------------------------------------------------------

test('postgres: DROP TABLE IF EXISTS a, b CASCADE removes tables and dependent foreign keys', () => {
  const schema = pg(`
CREATE TABLE a (id int PRIMARY KEY);
CREATE TABLE b (id int PRIMARY KEY);
CREATE TABLE r (id int PRIMARY KEY, a_id int REFERENCES a(id), b_id int REFERENCES b(id));
CREATE VIEW va AS SELECT id FROM a;
DROP TABLE IF EXISTS a, b CASCADE;
DROP TABLE IF EXISTS never_existed;
`);
  assert.deepEqual(schema.tables.map((t) => t.id).sort(), ['r', 'va']);
  assert.deepEqual(findTable(schema, 'r').foreignKeys, []);
  assert.deepEqual(findTable(schema, 'va').dependsOn, []);
  assert.deepEqual(schema.warnings, []);
});

test('postgres: DROP TABLE without CASCADE leaves refs that finalize resolves or externalizes', () => {
  const schema = pg(`
CREATE TABLE a (id int PRIMARY KEY);
CREATE TABLE r (id int PRIMARY KEY, a_id int REFERENCES a(id));
DROP TABLE a;
`);
  // the reference dangles: finalize makes a an external table
  const ext = findTable(schema, 'a');
  assert.equal(ext.external, true);
  assert.equal(findTable(schema, 'r').foreignKeys[0].refTable, 'a');
});

test('postgres: DROP TABLE on a missing table without IF EXISTS warns', () => {
  const schema = pg('DROP TABLE nope;');
  assert.equal(schema.warnings.length, 1);
  assert.match(schema.warnings[0].message, /table "nope" not found/);
});

// ---------------------------------------------------------------------------
// views
// ---------------------------------------------------------------------------

test('postgres: CREATE VIEW dependsOn: FROM, JOIN, comma joins, subqueries, CTEs excluded', () => {
  const schema = pg(`
CREATE TABLE a (id int);
CREATE TABLE b (id int);
CREATE TABLE c (id int);
CREATE TABLE d (id int);
CREATE VIEW v AS
WITH cte AS (SELECT id FROM d)
SELECT a.id FROM a
JOIN b ON b.id = a.id
, c
WHERE EXISTS (SELECT 1 FROM cte) AND a.id IN (SELECT id FROM b);
`);
  const v = findTable(schema, 'v');
  assert.equal(v.kind, 'view');
  assert.deepEqual(v.dependsOn.sort(), ['a', 'b', 'c', 'd'].sort());
  assert.match(v.definition, /^WITH cte AS/);
});

test('postgres: CREATE OR REPLACE VIEW, materialized views, DROP VIEW', () => {
  const schema = pg(`
CREATE TABLE a (id int);
CREATE TABLE b (id int);
CREATE VIEW v AS SELECT id FROM a;
CREATE OR REPLACE VIEW v AS SELECT id FROM b;
CREATE MATERIALIZED VIEW mv AS SELECT id FROM a WITH NO DATA;
DROP VIEW v;
DROP MATERIALIZED VIEW IF EXISTS mv;
`);
  assert.equal(findTable(schema, 'v'), null);
  assert.equal(findTable(schema, 'mv'), null);
  assert.deepEqual(schema.warnings, []);

  const schema2 = pg(`
CREATE TABLE a (id int);
CREATE TABLE b (id int);
CREATE VIEW v AS SELECT id FROM a;
CREATE OR REPLACE VIEW v AS SELECT id FROM b;
CREATE MATERIALIZED VIEW mv AS SELECT id FROM a;
`);
  const v = findTable(schema2, 'v');
  assert.deepEqual(v.dependsOn, ['b']);
  const mv = findTable(schema2, 'mv');
  assert.equal(mv.kind, 'materialized_view');
  assert.deepEqual(mv.dependsOn, ['a']);
});

test('postgres: CREATE VIEW with a column list', () => {
  const schema = pg('CREATE TABLE a (id int); CREATE VIEW v (x, y) AS SELECT id, id FROM a;');
  const v = findTable(schema, 'v');
  assert.deepEqual(v.columns.map((c) => c.name), ['x', 'y']);
});

// ---------------------------------------------------------------------------
// enums
// ---------------------------------------------------------------------------

test('postgres: CREATE TYPE AS ENUM, ALTER TYPE ADD VALUE BEFORE/AFTER, RENAME VALUE', () => {
  const schema = pg(`
CREATE TYPE order_status AS ENUM ('pending', 'paid');
CREATE TABLE orders (id int PRIMARY KEY, status order_status DEFAULT 'pending');
ALTER TYPE order_status ADD VALUE 'shipped' AFTER 'paid';
ALTER TYPE order_status ADD VALUE 'cancelled' BEFORE 'pending';
ALTER TYPE order_status ADD VALUE IF NOT EXISTS 'paid';
ALTER TYPE order_status RENAME VALUE 'pending' TO 'new';
`);
  const e = schema.enums.find((x) => x.id === 'order_status');
  assert.deepEqual(e.values, ['cancelled', 'new', 'paid', 'shipped']);
  assert.equal(e.file, 'm.sql');
  assert.equal(e.line, 2);
  assert.equal(cols(schema, 'orders').status.enum, 'order_status');
  assert.equal(cols(schema, 'orders').status.default, "'pending'");
});

test('postgres: ALTER TYPE RENAME TO and DROP TYPE update column refs', () => {
  const schema = pg(`
CREATE TYPE status AS ENUM ('a');
CREATE TABLE t (id int, s status);
ALTER TYPE status RENAME TO order_status;
`);
  assert.deepEqual(schema.enums.map((e) => e.id), ['order_status']);
  assert.equal(cols(schema, 't').s.enum, 'order_status');

  const schema2 = pg(`
CREATE TYPE status AS ENUM ('a');
CREATE TABLE t (id int, s status);
DROP TYPE status;
`);
  assert.deepEqual(schema2.enums, []);
  assert.equal(cols(schema2, 't').s.enum, null);
});

// ---------------------------------------------------------------------------
// comments, RLS, policies, triggers, functions
// ---------------------------------------------------------------------------

test('postgres: COMMENT ON TABLE and COLUMN, IS NULL removes', () => {
  const schema = pg(`
CREATE TABLE t (id int PRIMARY KEY, note text);
COMMENT ON TABLE t IS 'the table';
COMMENT ON COLUMN t.note IS 'the note';
COMMENT ON COLUMN public.t.note IS NULL;
`);
  const t = findTable(schema, 't');
  assert.equal(t.comment, 'the table');
  assert.equal(cols(schema, 't').note.comment, null);
  assert.deepEqual(schema.warnings, []);
});

test('postgres: ROW LEVEL SECURITY enable, disable, force, no force', () => {
  const schema = pg(`
CREATE TABLE t (id int);
ALTER TABLE t ENABLE ROW LEVEL SECURITY;
ALTER TABLE t FORCE ROW LEVEL SECURITY;
`);
  assert.deepEqual(findTable(schema, 't').rls, { enabled: true, forced: true });
  const schema2 = pg(`
CREATE TABLE t (id int);
ALTER TABLE t ENABLE ROW LEVEL SECURITY;
ALTER TABLE t NO FORCE ROW LEVEL SECURITY;
ALTER TABLE t DISABLE ROW LEVEL SECURITY;
`);
  assert.deepEqual(findTable(schema2, 't').rls, { enabled: false, forced: false });
});

test('postgres: CREATE, ALTER and DROP POLICY', () => {
  const schema = pg(`
CREATE TABLE t (id int, owner int);
ALTER TABLE t ENABLE ROW LEVEL SECURITY;
CREATE POLICY p_all ON t AS PERMISSIVE FOR ALL TO public USING (true) WITH CHECK (owner = 1);
CREATE POLICY p_sel ON t FOR SELECT TO anon, authenticated USING (owner = 2);
ALTER POLICY p_sel ON t RENAME TO p_select;
ALTER POLICY p_select ON t TO authenticated USING (owner = 3);
DROP POLICY p_all ON t;
`);
  const t = findTable(schema, 't');
  assert.equal(t.policies.length, 1);
  assert.deepEqual(t.policies[0], {
    name: 'p_select', command: 'select', permissive: true, roles: ['authenticated'],
    using: 'owner = 3', check: null, file: 'm.sql', line: 5,
  });
});

test('postgres: CREATE TRIGGER and DROP TRIGGER', () => {
  const schema = pg(`
CREATE TABLE t (id int, updated_at timestamp);
CREATE FUNCTION touch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at := now(); RETURN NEW; END $$;
CREATE TRIGGER t_touch BEFORE INSERT OR UPDATE ON t FOR EACH ROW EXECUTE FUNCTION touch();
CREATE TRIGGER t_del AFTER DELETE ON t EXECUTE PROCEDURE touch();
DROP TRIGGER t_del ON t;
`);
  const t = findTable(schema, 't');
  assert.deepEqual(t.triggers, [
    { name: 't_touch', timing: 'before', events: ['insert', 'update'], function: 'touch' },
  ]);
});

test('postgres: CREATE FUNCTION with dollar quotes, SECURITY DEFINER, SET search_path, tables in body', () => {
  const schema = pg(`
CREATE TABLE orders (id int PRIMARY KEY, customer_id int);
CREATE TABLE customers (id int PRIMARY KEY);
CREATE OR REPLACE FUNCTION public.order_total(order_id int)
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $func$
BEGIN
  SELECT total INTO result FROM orders WHERE id = order_id;
  UPDATE customers SET seen = true WHERE id = 1;
  RETURN result;
END
$func$;
`);
  assert.equal(schema.functions.length, 1);
  const f = schema.functions[0];
  assert.equal(f.id, 'order_total');
  assert.equal(f.name, 'order_total');
  assert.equal(f.language, 'plpgsql');
  assert.equal(f.securityDefiner, true);
  assert.equal(f.searchPathSet, true);
  assert.equal(f.returns, 'numeric');
  assert.deepEqual(f.tables.sort(), ['customers', 'orders']);
  assert.equal(f.file, 'm.sql');
  assert.equal(f.line, 4);
});

test('postgres: DROP FUNCTION and CREATE OR REPLACE FUNCTION', () => {
  const schema = pg(`
CREATE FUNCTION f() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;
CREATE OR REPLACE FUNCTION f() RETURNS int LANGUAGE sql AS $$ SELECT 2 $$;
DROP FUNCTION f();
DROP FUNCTION IF EXISTS missing();
`);
  assert.deepEqual(schema.functions, []);
  assert.deepEqual(schema.warnings, []);
});

// ---------------------------------------------------------------------------
// DO blocks, pg_dump, broken statements
// ---------------------------------------------------------------------------

test('postgres: DO block with simple DDL is applied; DO with logic warns', () => {
  const schema = pg(`
CREATE TABLE t (id int);
DO $$ BEGIN ALTER TABLE t ADD COLUMN x int; END $$;
DO $do$ BEGIN IF true THEN ALTER TABLE t ADD COLUMN y int; END IF; END $do$;
`);
  assert.deepEqual(findTable(schema, 't').columns.map((c) => c.name), ['id', 'x']);
  assert.equal(schema.warnings.length, 1);
  assert.match(schema.warnings[0].message, /DO block/);
  assert.equal(schema.warnings[0].line, 4);
});

test('postgres: pg_dump output: SET, SELECT set_config, sequences, COPY data, backslash commands', () => {
  const sql = [
    '-- PostgreSQL database dump',
    'SET statement_timeout = 0;',
    "SELECT pg_catalog.set_config('search_path', '', false);",
    'CREATE TABLE public.orders (id integer NOT NULL, name text);',
    'CREATE SEQUENCE public.orders_id_seq START WITH 1;',
    'ALTER SEQUENCE public.orders_id_seq OWNED BY public.orders.id;',
    "ALTER TABLE ONLY public.orders ALTER COLUMN id SET DEFAULT nextval('public.orders_id_seq'::regclass);",
    'ALTER TABLE ONLY public.orders ADD CONSTRAINT orders_pkey PRIMARY KEY (id);',
    'COPY public.orders (id, name) FROM stdin;',
    '1\tfoo',
    '2\tbar',
    '\\.',
    "SELECT pg_catalog.setval('public.orders_id_seq', 2, true);",
    '\\.', // stray backslash command
  ].join('\n');
  const schema = pg(sql, 'dump.sql');
  const t = findTable(schema, 'orders');
  assert.deepEqual(t.columns.map((c) => c.name), ['id', 'name']);
  assert.equal(cols(schema, 'orders').id.default, "nextval('public.orders_id_seq'::regclass)");
  assert.deepEqual(t.primaryKey, ['id']);
  assert.deepEqual(schema.warnings, []);
});

test('postgres: INSERT, GRANT, SELECT and other statements are ignored silently', () => {
  const schema = pg(`
CREATE TABLE t (id int);
INSERT INTO t VALUES (1);
GRANT ALL ON t TO public;
REVOKE ALL ON t FROM public;
SELECT * FROM t;
UPDATE t SET id = 1;
DELETE FROM t;
BEGIN;
COMMIT;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE SCHEMA auth;
SET search_path TO public;
`);
  assert.equal(findTable(schema, 't').columns.length, 1);
  assert.deepEqual(schema.warnings, []);
});

test('postgres: a broken statement gives one warning with file and line, the next statements still apply', () => {
  const schema = pg(`
CREATE TABLE ok1 (id int);
CREATE TABLE broken (id int, ;
CREATE TABLE ok2 (id int);
ALTER TABLE ok2 ADD COLUMN;
CREATE TABLE ok3 (id int);
`, 'mig/002.sql');
  assert.ok(findTable(schema, 'ok1'));
  assert.ok(findTable(schema, 'ok2'));
  assert.ok(findTable(schema, 'ok3'));
  assert.equal(findTable(schema, 'broken'), null);
  assert.equal(schema.warnings.length, 2);
  assert.equal(schema.warnings[0].file, 'mig/002.sql');
  assert.equal(schema.warnings[0].line, 3);
  assert.equal(schema.warnings[1].line, 5);
  assert.match(schema.warnings[0].message, /could not read statement/);
});

test('postgres: line numbers point at the CREATE TABLE statement', () => {
  const schema = pg('\n\nCREATE TABLE t (\n  id int\n);\n', 'f.sql');
  const t = findTable(schema, 't');
  assert.equal(t.line, 3);
  assert.equal(t.file, 'f.sql');
});

test('postgres: migrations replay in order and end with the final schema', () => {
  const schema = emptySchema('postgres');
  applySql(schema, 'CREATE TABLE t (id int PRIMARY KEY, a text);', { file: '001.sql', dialect: 'postgres' });
  applySql(schema, 'ALTER TABLE t ADD COLUMN b int; CREATE TABLE u (id int PRIMARY KEY, t_id int REFERENCES t(id));', { file: '002.sql', dialect: 'postgres' });
  applySql(schema, 'ALTER TABLE t DROP COLUMN a; ALTER TABLE t RENAME TO t2;', { file: '003.sql', dialect: 'postgres' });
  finalize(schema);
  const t = findTable(schema, 't2');
  assert.deepEqual(t.columns.map((c) => c.name), ['id', 'b']);
  assert.equal(t.file, '001.sql');
  assert.equal(t.line, 1);
  assert.equal(findTable(schema, 'u').foreignKeys[0].refTable, 't2');
  assert.deepEqual(schema.warnings, []);
});
