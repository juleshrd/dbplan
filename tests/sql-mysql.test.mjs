// Tests for the MySQL side of the SQL reader.
import test from 'node:test';
import assert from 'node:assert/strict';
import { emptySchema, finalize, findTable } from '../skills/dbplan/scripts/lib/model.mjs';
import { applySql, detectDialect } from '../skills/dbplan/scripts/lib/sql-schema.mjs';

function my(sql, file = 'm.sql') {
  const schema = emptySchema('mysql');
  applySql(schema, sql, { file, dialect: 'mysql' });
  finalize(schema);
  return schema;
}

function cols(schema, id) {
  const t = findTable(schema, id);
  return Object.fromEntries(t.columns.map((c) => [c.name, c]));
}

test('mysql: backticks, # comments and /*! conditional comments', () => {
  const schema = my(`
# a mysqldump style comment
/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;
/*!40101 SET NAMES utf8mb4 */;
CREATE TABLE \`users\` (
  \`id\` int NOT NULL,
  \`name\` varchar(50) DEFAULT NULL
) ENGINE=InnoDB;
`);
  const t = findTable(schema, 'users');
  assert.deepEqual(t.columns.map((c) => c.name), ['id', 'name']);
  assert.equal(cols(schema, 'users').name.type, 'varchar(50)');
  assert.equal(cols(schema, 'users').name.default, null); // DEFAULT NULL is no default
  assert.deepEqual(schema.warnings, []);
});

test('mysql: conditional comment contents are applied, not skipped', () => {
  const schema = my('/*!40101 CREATE TABLE t (id int) */;');
  assert.ok(findTable(schema, 't'));
  assert.deepEqual(findTable(schema, 't').columns.map((c) => c.name), ['id']);
});

test('mysql: CREATE TABLE with keys, auto_increment, unsigned, comments and table options', () => {
  const schema = my(`
CREATE TABLE \`orders\` (
  \`id\` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  \`customer_id\` bigint(20) unsigned NOT NULL,
  \`status\` varchar(20) NOT NULL DEFAULT 'new' COMMENT 'order status',
  \`total\` decimal(10,2) unsigned DEFAULT 0.00,
  \`created_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`orders_customer_unique\` (\`customer_id\`, \`status\`),
  KEY \`orders_status_idx\` (\`status\`) USING BTREE,
  FULLTEXT KEY \`orders_ft\` (\`status\`),
  CONSTRAINT \`orders_customer_fk\` FOREIGN KEY (\`customer_id\`) REFERENCES \`customers\` (\`id\`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=42 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='customer orders';
`);
  const t = findTable(schema, 'orders');
  const c = cols(schema, 'orders');
  assert.equal(c.id.type, 'bigint(20) unsigned');
  assert.equal(c.id.default, 'auto_increment'); // a default, not a generated column
  assert.equal(c.id.generated, false);
  assert.equal(c.id.nullable, false);
  assert.equal(c.id.primaryKey, true);
  assert.equal(c.status.comment, 'order status');
  assert.equal(c.status.default, "'new'");
  assert.equal(c.total.type, 'decimal(10,2) unsigned');
  assert.equal(c.created_at.default, 'CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP');
  assert.deepEqual(t.primaryKey, ['id']);
  assert.deepEqual(t.uniques, [{ name: 'orders_customer_unique', columns: ['customer_id', 'status'] }]);
  assert.deepEqual(t.indexes, [
    { name: 'orders_status_idx', columns: ['status'], unique: false, where: null, method: 'btree' },
    { name: 'orders_ft', columns: ['status'], unique: false, where: null, method: 'fulltext' },
  ]);
  assert.deepEqual(t.foreignKeys, [{
    name: 'orders_customer_fk', columns: ['customer_id'], refTable: 'customers', refColumns: ['id'],
    onDelete: 'cascade', onUpdate: null,
  }]);
  assert.equal(t.comment, 'customer orders');
  // the referenced table does not exist here: external stub
  const ext = findTable(schema, 'customers');
  assert.equal(ext.external, true);
  assert.deepEqual(schema.warnings, []);
});

test('mysql: inline ENUM creates an enum with id table.column', () => {
  const schema = my(`
CREATE TABLE \`users\` (
  \`id\` int NOT NULL AUTO_INCREMENT,
  \`status\` enum('active','blocked','pending') NOT NULL DEFAULT 'active',
  PRIMARY KEY (\`id\`)
);
`);
  const e = schema.enums.find((x) => x.id === 'users.status');
  assert.ok(e);
  assert.deepEqual(e.values, ['active', 'blocked', 'pending']);
  assert.equal(e.file, 'm.sql');
  assert.equal(cols(schema, 'users').status.enum, 'users.status');
  assert.equal(cols(schema, 'users').status.type, "enum('active','blocked','pending')");
});

test('mysql: ALTER TABLE MODIFY, CHANGE, ADD KEY, DROP FOREIGN KEY, DROP INDEX', () => {
  const schema = my(`
CREATE TABLE \`t\` (
  \`id\` int NOT NULL AUTO_INCREMENT,
  \`a\` varchar(10) DEFAULT NULL,
  \`b\` int DEFAULT NULL,
  PRIMARY KEY (\`id\`),
  KEY \`t_a_idx\` (\`a\`),
  CONSTRAINT \`t_fk\` FOREIGN KEY (\`b\`) REFERENCES \`other\` (\`id\`)
);
CREATE TABLE \`other\` (\`id\` int NOT NULL, PRIMARY KEY (\`id\`));
ALTER TABLE \`t\`
  MODIFY COLUMN \`a\` varchar(255) NOT NULL,
  CHANGE COLUMN \`b\` \`b2\` bigint unsigned NOT NULL AFTER \`id\`,
  ADD KEY \`t_b2_idx\` (\`b2\`),
  ADD UNIQUE KEY \`t_a_key\` (\`a\`),
  DROP FOREIGN KEY \`t_fk\`,
  DROP INDEX \`t_a_idx\`;
`);
  const t = findTable(schema, 't');
  assert.deepEqual(t.columns.map((c) => c.name), ['id', 'b2', 'a']);
  const c = cols(schema, 't');
  assert.equal(c.a.type, 'varchar(255)');
  assert.equal(c.a.nullable, false);
  assert.equal(c.b2.type, 'bigint unsigned');
  assert.deepEqual(t.indexes.map((i) => i.name), ['t_b2_idx']); // t_a_idx dropped; UNIQUE KEY lives in uniques
  assert.deepEqual(t.uniques, [{ name: 't_a_key', columns: ['a'] }]);
  assert.deepEqual(t.foreignKeys, []);
  assert.deepEqual(schema.warnings, []);
});

test('mysql: RENAME TABLE a TO b, c TO d follows through to foreign keys and enum ids', () => {
  const schema = my(`
CREATE TABLE \`a\` (\`id\` int NOT NULL, \`s\` enum('x','y'), PRIMARY KEY (\`id\`));
CREATE TABLE \`r\` (\`id\` int NOT NULL, \`a_id\` int, CONSTRAINT \`r_fk\` FOREIGN KEY (\`a_id\`) REFERENCES \`a\` (\`id\`));
RENAME TABLE \`a\` TO \`a2\`;
`);
  assert.equal(findTable(schema, 'a'), null);
  const a2 = findTable(schema, 'a2');
  assert.ok(a2);
  assert.equal(findTable(schema, 'r').foreignKeys[0].refTable, 'a2');
  // the inline enum id follows the table rename
  assert.deepEqual(schema.enums.map((e) => e.id), ['a2.s']);
  assert.equal(cols(schema, 'a2').s.enum, 'a2.s');
});

test('mysql: DELIMITER and stored procedures with bodies', () => {
  const schema = my(`
DELIMITER ;;
CREATE DEFINER=\`root\`@\`localhost\` PROCEDURE \`p\`()
BEGIN
  SELECT id FROM \`orders\`;
  UPDATE \`users\` SET seen = 1;
END ;;
DELIMITER ;
CREATE TABLE \`orders\` (\`id\` int);
CREATE TABLE \`users\` (\`id\` int, \`seen\` int);
`);
  assert.equal(schema.functions.length, 1);
  const f = schema.functions[0];
  assert.equal(f.id, 'p');
  assert.deepEqual(f.tables.sort(), ['orders', 'users']);
  assert.ok(findTable(schema, 'orders'));
  assert.deepEqual(schema.warnings, []);
});

test('mysql: mysqldump output: lock tables, disable keys, inserts are silent', () => {
  const schema = my(`
/*!40101 SET @OLD_SQL_MODE=@@SQL_MODE */;
DROP TABLE IF EXISTS \`t\`;
CREATE TABLE \`t\` (\`id\` int NOT NULL, PRIMARY KEY (\`id\`)) ENGINE=InnoDB;
LOCK TABLES \`t\` WRITE;
ALTER TABLE \`t\` DISABLE KEYS;
INSERT INTO \`t\` VALUES (1),(2);
ALTER TABLE \`t\` ENABLE KEYS;
UNLOCK TABLES;
/*!40101 SET SQL_MODE=@OLD_SQL_MODE */;
`);
  assert.deepEqual(findTable(schema, 't').columns.map((c) => c.name), ['id']);
  assert.deepEqual(schema.warnings, []);
});

test('mysql: CREATE TABLE ... SELECT leaves no table behind', () => {
  const schema = my('CREATE TABLE t SELECT 1 AS id;');
  assert.equal(findTable(schema, 't'), null);
  assert.deepEqual(schema.warnings, []);
});

test('mysql: CREATE TABLE LIKE copies columns', () => {
  const schema = my(`
CREATE TABLE \`a\` (\`id\` int NOT NULL, \`x\` varchar(5), PRIMARY KEY (\`id\`));
CREATE TABLE \`b\` LIKE \`a\`;
`);
  assert.deepEqual(findTable(schema, 'b').columns.map((c) => c.name), ['id', 'x']);
  assert.deepEqual(findTable(schema, 'b').primaryKey, ['id']);
});

test('mysql: DROP TABLE IF EXISTS and broken statements warn and continue', () => {
  const schema = my(`
CREATE TABLE \`ok\` (\`id\` int);
DROP TABLE IF EXISTS \`gone\`;
CREATE TABLE \`broken\` (\`id\` int, ;
CREATE TABLE \`ok2\` (\`id\` int);
`);
  assert.ok(findTable(schema, 'ok'));
  assert.ok(findTable(schema, 'ok2'));
  assert.equal(findTable(schema, 'broken'), null);
  assert.equal(schema.warnings.length, 1);
  assert.equal(schema.warnings[0].line, 4);
});

test('mysql: detectDialect picks mysql for mysqldump output', () => {
  assert.equal(detectDialect(['CREATE TABLE `t` (`id` int(11) NOT NULL AUTO_INCREMENT, PRIMARY KEY (`id`)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;']), 'mysql');
  assert.equal(detectDialect(['DELIMITER ;;\nCREATE PROCEDURE p() BEGIN SELECT 1; END ;;']), 'mysql');
});

test('mysql: ALTER TABLE ADD COLUMN IF NOT EXISTS and RENAME COLUMN', () => {
  const schema = my(`
CREATE TABLE \`t\` (\`id\` int, \`a\` int);
ALTER TABLE \`t\` ADD COLUMN \`b\` int, RENAME COLUMN \`a\` TO \`a2\`;
ALTER TABLE \`t\` ADD COLUMN \`b\` int;
`);
  const t = findTable(schema, 't');
  assert.deepEqual(t.columns.map((c) => c.name), ['id', 'a2', 'b']);
  // the duplicate ADD COLUMN warns
  assert.equal(schema.warnings.length, 1);
  assert.match(schema.warnings[0].message, /already exists/);
});

test('mysql: generated columns AS (expr) STORED', () => {
  const schema = my(`
CREATE TABLE \`t\` (\`a\` int, \`b\` int AS (\`a\` * 2) STORED, \`c\` varchar(10) AS (upper(\`a\`)) VIRTUAL);
`);
  const c = cols(schema, 't');
  assert.equal(c.b.generated, true);
  assert.equal(c.b.default, '`a` * 2');
  assert.equal(c.c.generated, true);
});
