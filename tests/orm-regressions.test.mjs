import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePrisma, prismaModelNames, prismaRelationMap } from '../skills/dbplan/scripts/lib/prisma.mjs';
import { parseDrizzle, drizzleTableNames } from '../skills/dbplan/scripts/lib/drizzle.mjs';
import { findUsage } from '../skills/dbplan/scripts/lib/usage.mjs';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeSchema(tables) {
  return {
    version: 1,
    dialect: 'postgres',
    source: 'code',
    sources: [],
    tables: tables.map(t => ({
      id: t.id || t.name,
      schema: 'public',
      name: t.name,
      kind: 'table',
      external: false,
      comment: null,
      columns: [],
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
      stats: null,
      file: 'schema.sql',
      line: 1,
    })),
    enums: [],
    functions: [],
    usage: [],
    warnings: [],
  };
}

const PG = 'datasource db { provider = "postgresql" }\n';

// ---------------------------------------------------------------------------
// Prisma 1: Relation fields are never columns
// ---------------------------------------------------------------------------

test('prisma: relation field with fields/references is not a column', () => {
  const schema = parsePrisma([{
    file: 'schema.prisma',
    text: PG + `
model User {
  id    Int    @id
  posts Post[]
}

model Post {
  id       Int  @id
  userId   Int
  user     User @relation(fields: [userId], references: [id])
}
`,
  }]);
  const post = schema.tables.find(t => t.name === 'Post');
  const colNames = post.columns.map(c => c.name);
  assert.deepEqual(colNames, ['id', 'userId'], 'relation field "user" must not be a column');
});

test('prisma: optional relation field is not a column', () => {
  const schema = parsePrisma([{
    file: 'schema.prisma',
    text: PG + `
model User {
  id    Int    @id
  posts Post[]
}

model Post {
  id       Int  @id
  userId   Int?
  user     User? @relation(fields: [userId], references: [id])
}
`,
  }]);
  const post = schema.tables.find(t => t.name === 'Post');
  assert.deepEqual(post.columns.map(c => c.name), ['id', 'userId']);
});

test('prisma: relation field without fields attr is not a column', () => {
  const schema = parsePrisma([{
    file: 'schema.prisma',
    text: PG + `
model User {
  id      Int      @id
  profile Profile?
}

model Profile {
  id     Int  @id
  userId Int  @unique
  user   User @relation(fields: [userId], references: [id])
}
`,
  }]);
  const user = schema.tables.find(t => t.name === 'User');
  assert.deepEqual(user.columns.map(c => c.name), ['id'], 'profile relation must not be a column');
  const profile = schema.tables.find(t => t.name === 'Profile');
  assert.deepEqual(profile.columns.map(c => c.name), ['id', 'userId'], 'user relation must not be a column');
});

test('prisma: list relation field is not a column', () => {
  const schema = parsePrisma([{
    file: 'schema.prisma',
    text: PG + `
model User {
  id    Int    @id
  posts Post[]
}

model Post {
  id       Int  @id
  userId   Int
  user     User @relation(fields: [userId], references: [id])
}
`,
  }]);
  const user = schema.tables.find(t => t.name === 'User');
  assert.deepEqual(user.columns.map(c => c.name), ['id'], 'posts list must not be a column');
});

// ---------------------------------------------------------------------------
// Prisma 2: onDelete/onUpdate contract values
// ---------------------------------------------------------------------------

test('prisma: onDelete SetNull maps to "set null"', () => {
  const schema = parsePrisma([{
    file: 'schema.prisma',
    text: PG + `
model User {
  id    Int    @id
  posts Post[]
}

model Post {
  id     Int  @id
  userId Int?
  user   User? @relation(fields: [userId], references: [id], onDelete: SetNull)
}
`,
  }]);
  const post = schema.tables.find(t => t.name === 'Post');
  assert.equal(post.foreignKeys[0].onDelete, 'set null');
});

test('prisma: onDelete NoAction maps to "no action"', () => {
  const schema = parsePrisma([{
    file: 'schema.prisma',
    text: PG + `
model User {
  id    Int    @id
  posts Post[]
}

model Post {
  id     Int  @id
  userId Int
  user   User @relation(fields: [userId], references: [id], onDelete: NoAction)
}
`,
  }]);
  const post = schema.tables.find(t => t.name === 'Post');
  assert.equal(post.foreignKeys[0].onDelete, 'no action');
});

test('prisma: onDelete SetDefault maps to "set default"', () => {
  const schema = parsePrisma([{
    file: 'schema.prisma',
    text: PG + `
model User {
  id    Int    @id
  posts Post[]
}

model Post {
  id     Int  @id
  userId Int
  user   User @relation(fields: [userId], references: [id], onDelete: SetDefault)
}
`,
  }]);
  const post = schema.tables.find(t => t.name === 'Post');
  assert.equal(post.foreignKeys[0].onDelete, 'set default');
});

test('prisma: onDelete Cascade and Restrict stay lower-case single words', () => {
  const schema = parsePrisma([{
    file: 'schema.prisma',
    text: PG + `
model User {
  id    Int    @id
  posts Post[]
}

model Post {
  id     Int  @id
  userId Int
  user   User @relation(fields: [userId], references: [id], onDelete: Cascade, onUpdate: Restrict)
}
`,
  }]);
  const post = schema.tables.find(t => t.name === 'Post');
  assert.equal(post.foreignKeys[0].onDelete, 'cascade');
  assert.equal(post.foreignKeys[0].onUpdate, 'restrict');
});

test('prisma: onUpdate SetNull maps to "set null"', () => {
  const schema = parsePrisma([{
    file: 'schema.prisma',
    text: PG + `
model User {
  id    Int    @id
  posts Post[]
}

model Post {
  id     Int  @id
  userId Int
  user   User @relation(fields: [userId], references: [id], onUpdate: SetNull)
}
`,
  }]);
  const post = schema.tables.find(t => t.name === 'Post');
  assert.equal(post.foreignKeys[0].onUpdate, 'set null');
});

// ---------------------------------------------------------------------------
// Prisma 3: Self-relations and many-to-many join tables
// ---------------------------------------------------------------------------

test('prisma: self one-to-many does not create a join table', () => {
  const schema = parsePrisma([{
    file: 'schema.prisma',
    text: PG + `
model User {
  id     Int   @id
  bossId Int?
  boss   User? @relation("B", fields: [bossId], references: [id])
  team   User[] @relation("B")
}
`,
  }]);
  const names = schema.tables.map(t => t.name);
  assert.deepEqual(names, ['User'], 'no join table for a self one-to-many');
  const user = schema.tables[0];
  assert.equal(user.foreignKeys.length, 1);
  assert.equal(user.foreignKeys[0].refTable, 'User');
});

test('prisma: real self many-to-many with relation name gives _Name', () => {
  const schema = parsePrisma([{
    file: 'schema.prisma',
    text: PG + `
model User {
  id       Int    @id
  friends  User[] @relation("F")
  friendOf User[] @relation("F")
}
`,
  }]);
  const join = schema.tables.find(t => t.name === '_F');
  assert.ok(join, 'join table _F should exist');
  assert.deepEqual(join.columns.map(c => c.name), ['A', 'B']);
  assert.deepEqual(join.primaryKey, ['A', 'B']);
  assert.equal(join.foreignKeys.length, 2);
  assert.equal(join.foreignKeys[0].refTable, 'User');
  assert.equal(join.foreignKeys[1].refTable, 'User');
});

test('prisma: named many-to-many between two models uses _Name', () => {
  const schema = parsePrisma([{
    file: 'schema.prisma',
    text: PG + `
model Post {
  id         Int        @id
  categories Category[] @relation("PostCategories")
}

model Category {
  id    Int    @id
  posts Post[] @relation("PostCategories")
}
`,
  }]);
  const join = schema.tables.find(t => t.name === '_PostCategories');
  assert.ok(join, 'join table _PostCategories should exist');
  assert.deepEqual(join.columns.map(c => c.name), ['A', 'B']);
});

test('prisma: unnamed many-to-many between two models uses _AToB', () => {
  const schema = parsePrisma([{
    file: 'schema.prisma',
    text: PG + `
model Post {
  id         Int        @id
  categories Category[]
}

model Category {
  id    Int    @id
  posts Post[]
}
`,
  }]);
  const join = schema.tables.find(t => t.name === '_CategoryToPost');
  assert.ok(join, 'join table _CategoryToPost should exist');
  assert.deepEqual(join.columns.map(c => c.name), ['A', 'B']);
});

test('prisma: one-to-many (list on one side only) creates no join table', () => {
  const schema = parsePrisma([{
    file: 'schema.prisma',
    text: PG + `
model User {
  id    Int    @id
  posts Post[]
}

model Post {
  id     Int  @id
  userId Int
  user   User @relation(fields: [userId], references: [id])
}
`,
  }]);
  const names = schema.tables.map(t => t.name).sort();
  assert.deepEqual(names, ['Post', 'User'], 'no join table for one-to-many');
});

// ---------------------------------------------------------------------------
// Prisma 4: Index/unique/id columns with sort, ops, length
// ---------------------------------------------------------------------------

test('prisma: @@index with sort argument keeps all columns', () => {
  const schema = parsePrisma([{
    file: 'schema.prisma',
    text: PG + `
model Post {
  id     Int    @id
  userId Int
  status String
  @@index([userId, status(sort: Desc)])
}
`,
  }]);
  assert.deepEqual(schema.tables[0].indexes[0].columns, ['userId', 'status']);
});

test('prisma: @@id with sort argument keeps all columns', () => {
  const schema = parsePrisma([{
    file: 'schema.prisma',
    text: PG + `
model Like {
  userId Int
  postId Int
  @@id([userId, postId(sort: Desc)])
}
`,
  }]);
  assert.deepEqual(schema.tables[0].primaryKey, ['userId', 'postId']);
});

test('prisma: @@unique with length argument keeps all columns', () => {
  const schema = parsePrisma([{
    file: 'schema.prisma',
    text: PG + `
model Post {
  id     Int    @id
  userId Int
  title  String
  @@unique([userId, title(length: 10)])
}
`,
  }]);
  assert.deepEqual(schema.tables[0].uniques[0].columns, ['userId', 'title']);
});

test('prisma: @@index with ops argument keeps the column', () => {
  const schema = parsePrisma([{
    file: 'schema.prisma',
    text: PG + `
model Post {
  id    Int    @id
  title String
  @@index([title(ops: raw("gin_trgm_ops"))])
}
`,
  }]);
  assert.deepEqual(schema.tables[0].indexes[0].columns, ['title']);
});

test('prisma: @@index with map and sort keeps columns and name', () => {
  const schema = parsePrisma([{
    file: 'schema.prisma',
    text: PG + `
model Post {
  id     Int    @id
  userId Int
  status String
  @@index([userId, status(sort: Desc)], map: "post_user_status_idx")
}
`,
  }]);
  const idx = schema.tables[0].indexes[0];
  assert.equal(idx.name, 'post_user_status_idx');
  assert.deepEqual(idx.columns, ['userId', 'status']);
});

test('prisma: @@index columns respect @map field names', () => {
  const schema = parsePrisma([{
    file: 'schema.prisma',
    text: PG + `
model Post {
  id     Int    @id
  userId Int    @map("user_id")
  status String @map("st")
  @@index([userId, status(sort: Desc)])
}
`,
  }]);
  assert.deepEqual(schema.tables[0].indexes[0].columns, ['user_id', 'st']);
});

// ---------------------------------------------------------------------------
// Prisma 5: Trailing comments with quotes and braces
// ---------------------------------------------------------------------------

test('prisma: trailing comment with quotes and braces after field', () => {
  const schema = parsePrisma([{
    file: 'schema.prisma',
    text: PG + `
model User {
  id   Int    @id // comment with "quotes" and {braces} and [brackets]
  name String // another "comment" {here} (parens)
}
`,
  }]);
  assert.equal(schema.tables.length, 1);
  assert.deepEqual(schema.tables[0].columns.map(c => c.name), ['id', 'name']);
});

test('prisma: trailing comment with quotes and braces after @@index', () => {
  const schema = parsePrisma([{
    file: 'schema.prisma',
    text: PG + `
model User {
  id   Int    @id
  name String
  @@index([name]) // comment with ) ] } and "quotes"
}
`,
  }]);
  assert.equal(schema.tables[0].indexes.length, 1);
  assert.deepEqual(schema.tables[0].indexes[0].columns, ['name']);
});

test('prisma: trailing comment after @relation attribute', () => {
  const schema = parsePrisma([{
    file: 'schema.prisma',
    text: PG + `
model User {
  id    Int    @id
  posts Post[]
}

model Post {
  id     Int  @id
  userId Int
  user   User @relation(fields: [userId], references: [id]) // comment with "q" {b} [b] (p)
}
`,
  }]);
  const post = schema.tables.find(t => t.name === 'Post');
  assert.equal(post.foreignKeys.length, 1);
  assert.deepEqual(post.foreignKeys[0].columns, ['userId']);
  assert.deepEqual(post.columns.map(c => c.name), ['id', 'userId']);
});

test('prisma: comment containing @ and @@ does not create attributes', () => {
  const schema = parsePrisma([{
    file: 'schema.prisma',
    text: PG + `
model User {
  id   Int    @id // mention of @unique and @@index in comment
  name String
}
`,
  }]);
  const user = schema.tables[0];
  assert.equal(user.columns.length, 2);
  assert.equal(user.columns[1].unique, false);
  assert.equal(user.indexes.length, 0);
});

// ---------------------------------------------------------------------------
// Prisma 6: Implicit join table structure
// ---------------------------------------------------------------------------

test('prisma: implicit join table has PK (A,B) and index on B', () => {
  const schema = parsePrisma([{
    file: 'schema.prisma',
    text: PG + `
model Post {
  id         Int        @id
  categories Category[]
}

model Category {
  id    Int    @id
  posts Post[]
}
`,
  }]);
  const join = schema.tables.find(t => t.name === '_CategoryToPost');
  assert.ok(join);
  assert.deepEqual(join.primaryKey, ['A', 'B']);
  const bIndex = join.indexes.find(i => i.columns.length === 1 && i.columns[0] === 'B');
  assert.ok(bIndex, 'index on B should exist');
  assert.equal(bIndex.unique, false);
});

// ---------------------------------------------------------------------------
// Drizzle 7: Index/unique/pk/fk columns use database names
// ---------------------------------------------------------------------------

test('drizzle: index .on() uses database column names', () => {
  const schema = parseDrizzle([{
    file: 'schema.ts',
    text: `
import { pgTable, integer, text, index } from 'drizzle-orm/pg-core';

export const posts = pgTable('posts', {
  id: integer('id').primaryKey(),
  authorId: integer('author_id'),
  category: text('category'),
}, (t) => [
  index('posts_author_idx').on(t.authorId),
]);
`,
  }]);
  assert.deepEqual(schema.tables[0].indexes[0].columns, ['author_id']);
});

test('drizzle: multi-column index .on() uses database column names', () => {
  const schema = parseDrizzle([{
    file: 'schema.ts',
    text: `
import { pgTable, integer, text, index } from 'drizzle-orm/pg-core';

export const posts = pgTable('posts', {
  id: integer('id').primaryKey(),
  authorId: integer('author_id'),
  category: text('category'),
}, (t) => [
  index('idx').on(t.authorId, t.category),
]);
`,
  }]);
  assert.deepEqual(schema.tables[0].indexes[0].columns, ['author_id', 'category']);
});

test('drizzle: index .on() with .desc() uses database column name', () => {
  const schema = parseDrizzle([{
    file: 'schema.ts',
    text: `
import { pgTable, integer, text, index } from 'drizzle-orm/pg-core';

export const posts = pgTable('posts', {
  id: integer('id').primaryKey(),
  authorId: integer('author_id'),
}, (t) => [
  index('idx').on(t.authorId.desc()),
]);
`,
  }]);
  assert.deepEqual(schema.tables[0].indexes[0].columns, ['author_id']);
});

test('drizzle: uniqueIndex .on() uses database column names', () => {
  const schema = parseDrizzle([{
    file: 'schema.ts',
    text: `
import { pgTable, integer, text, uniqueIndex } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: integer('id').primaryKey(),
  emailAddress: text('email_address'),
}, (t) => [
  uniqueIndex('email_idx').on(t.emailAddress),
]);
`,
  }]);
  assert.deepEqual(schema.tables[0].indexes[0].columns, ['email_address']);
});

test('drizzle: primaryKey config uses database column names', () => {
  const schema = parseDrizzle([{
    file: 'schema.ts',
    text: `
import { pgTable, integer, primaryKey } from 'drizzle-orm/pg-core';

export const likes = pgTable('likes', {
  userId: integer('user_id'),
  postId: integer('post_id'),
}, (t) => [
  primaryKey({ columns: [t.userId, t.postId] }),
]);
`,
  }]);
  assert.deepEqual(schema.tables[0].primaryKey, ['user_id', 'post_id']);
});

test('drizzle: foreignKey config uses database column names', () => {
  const schema = parseDrizzle([{
    file: 'schema.ts',
    text: `
import { pgTable, integer, foreignKey } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: integer('id').primaryKey(),
});

export const posts = pgTable('posts', {
  id: integer('id').primaryKey(),
  authorId: integer('author_id'),
}, (t) => [
  foreignKey({
    columns: [t.authorId],
    foreignColumns: [users.id],
    name: 'posts_author_fk',
  }),
]);
`,
  }]);
  const posts = schema.tables.find(t => t.name === 'posts');
  assert.deepEqual(posts.foreignKeys[0].columns, ['author_id']);
});

test('drizzle: index .on() with table.column (not callback param)', () => {
  const schema = parseDrizzle([{
    file: 'schema.ts',
    text: `
import { pgTable, integer, text, index } from 'drizzle-orm/pg-core';

export const posts = pgTable('posts', {
  id: integer('id').primaryKey(),
  authorId: integer('author_id'),
}, (t) => [
  index('idx').on(posts.authorId),
]);
`,
  }]);
  assert.deepEqual(schema.tables[0].indexes[0].columns, ['author_id']);
});

// ---------------------------------------------------------------------------
// Drizzle 8: Column types with timezone, precision, length
// ---------------------------------------------------------------------------

test('drizzle: timestamp withTimezone gives "timestamp with time zone"', () => {
  const schema = parseDrizzle([{
    file: 'schema.ts',
    text: `
import { pgTable, integer, timestamp } from 'drizzle-orm/pg-core';

export const events = pgTable('events', {
  id: integer('id').primaryKey(),
  createdAt: timestamp('created_at', { withTimezone: true }),
});
`,
  }]);
  assert.equal(schema.tables[0].columns[1].type, 'timestamp with time zone');
});

test('drizzle: time withTimezone gives "time with time zone"', () => {
  const schema = parseDrizzle([{
    file: 'schema.ts',
    text: `
import { pgTable, integer, time } from 'drizzle-orm/pg-core';

export const events = pgTable('events', {
  id: integer('id').primaryKey(),
  alarmAt: time('alarm_at', { withTimezone: true }),
});
`,
  }]);
  assert.equal(schema.tables[0].columns[1].type, 'time with time zone');
});

test('drizzle: timestamp without withTimezone gives "timestamp"', () => {
  const schema = parseDrizzle([{
    file: 'schema.ts',
    text: `
import { pgTable, integer, timestamp } from 'drizzle-orm/pg-core';

export const events = pgTable('events', {
  id: integer('id').primaryKey(),
  createdAt: timestamp('created_at'),
});
`,
  }]);
  assert.equal(schema.tables[0].columns[1].type, 'timestamp');
});

test('drizzle: timestamp withTimezone and precision', () => {
  const schema = parseDrizzle([{
    file: 'schema.ts',
    text: `
import { pgTable, integer, timestamp } from 'drizzle-orm/pg-core';

export const events = pgTable('events', {
  id: integer('id').primaryKey(),
  createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }),
});
`,
  }]);
  assert.equal(schema.tables[0].columns[1].type, 'timestamp(3) with time zone');
});

test('drizzle: varchar with length', () => {
  const schema = parseDrizzle([{
    file: 'schema.ts',
    text: `
import { pgTable, integer, varchar } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: integer('id').primaryKey(),
  name: varchar('name', { length: 20 }),
});
`,
  }]);
  assert.equal(schema.tables[0].columns[1].type, 'varchar(20)');
});

test('drizzle: numeric with precision and scale', () => {
  const schema = parseDrizzle([{
    file: 'schema.ts',
    text: `
import { pgTable, integer, numeric } from 'drizzle-orm/pg-core';

export const products = pgTable('products', {
  id: integer('id').primaryKey(),
  price: numeric('price', { precision: 10, scale: 2 }),
});
`,
  }]);
  assert.equal(schema.tables[0].columns[1].type, 'numeric(10,2)');
});

// ---------------------------------------------------------------------------
// Drizzle 9: sql template column references
// ---------------------------------------------------------------------------

test('drizzle: check sql template replaces \${t.col} with db name', () => {
  const schema = parseDrizzle([{
    file: 'schema.ts',
    text: `
import { pgTable, integer, check } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

export const products = pgTable('products', {
  id: integer('id').primaryKey(),
  price: integer('price'),
}, (t) => [
  check('price_positive', sql\`\${t.price} > 0\`),
]);
`,
  }]);
  assert.equal(schema.tables[0].checks[0].expression, 'price > 0');
});

test('drizzle: check sql template replaces \${table.col} with table.dbname', () => {
  const schema = parseDrizzle([{
    file: 'schema.ts',
    text: `
import { pgTable, integer, text, check } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

export const users = pgTable('users', {
  id: integer('id').primaryKey(),
  emailAddress: text('email_address'),
}, (t) => [
  check('email_check', sql\`\${users.emailAddress} IS NOT NULL\`),
]);
`,
  }]);
  assert.equal(schema.tables[0].checks[0].expression, 'users.email_address IS NOT NULL');
});

test('drizzle: index where sql template replaces column refs', () => {
  const schema = parseDrizzle([{
    file: 'schema.ts',
    text: `
import { pgTable, integer, text, index } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

export const users = pgTable('users', {
  id: integer('id').primaryKey(),
  deletedAt: timestamp('deleted_at'),
}, (t) => [
  index('active_idx').on(t.id).where(sql\`\${t.deletedAt} IS NULL\`),
]);
`,
  }]);
  assert.equal(schema.tables[0].indexes[0].where, 'deleted_at IS NULL');
});

// ---------------------------------------------------------------------------
// Drizzle 10: View dependsOn
// ---------------------------------------------------------------------------

test('drizzle: pgView with query builder fills dependsOn', () => {
  const schema = parseDrizzle([{
    file: 'schema.ts',
    text: `
import { pgTable, pgView, integer, text } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

export const orders = pgTable('orders', {
  id: integer('id').primaryKey(),
});

export const users = pgTable('users', {
  id: integer('id').primaryKey(),
});

export const orderView = pgView('order_view').as((qb) =>
  qb.select().from(orders).leftJoin(users, sql\`true\`)
);
`,
  }]);
  const view = schema.tables.find(t => t.kind === 'view');
  assert.ok(view);
  assert.deepEqual([...view.dependsOn].sort(), ['orders', 'users']);
});

test('drizzle: pgView with sql template fills dependsOn', () => {
  const schema = parseDrizzle([{
    file: 'schema.ts',
    text: `
import { pgTable, pgView, integer } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

export const orders = pgTable('orders', {
  id: integer('id').primaryKey(),
});

export const v = pgView('v').as(sql\`select * from \${orders}\`);
`,
  }]);
  const view = schema.tables.find(t => t.kind === 'view');
  assert.ok(view);
  assert.deepEqual(view.dependsOn, ['orders']);
});

// ---------------------------------------------------------------------------
// Usage 11: Code in comments gives nothing
// ---------------------------------------------------------------------------

test('usage: line comment with code gives nothing', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
// await db.user.delete({})
const x = 1;
`,
  }];
  const usage = findUsage(schema, files, { prismaModels: new Map([['User', 'users']]) });
  assert.equal(usage.length, 0);
});

test('usage: block comment with code gives nothing', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
/* supabase.from('users').select() */
const x = 1;
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 0);
});

test('usage: trailing line comment with code gives nothing', () => {
  const schema = makeSchema([{ name: 'orders' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const x = 1; // supabase.from('orders').delete()
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 0);
});

test('usage: Python # comment with code gives nothing', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'app.py',
    text: `
# cursor.execute("SELECT * FROM users")
x = 1
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 0);
});

test('usage: Ruby # comment with code gives nothing', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'app.rb',
    text: `
# db.execute("SELECT * FROM users")
x = 1
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 0);
});

test('usage: JSX comment with code gives nothing', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/app.tsx',
    text: `
{/* supabase.from('users').select() */}
<div />
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 0);
});

test('usage: // inside a string is not a comment', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const url = "https://example.com/users";
const query = "SELECT * FROM users";
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 1);
  assert.equal(usage[0].table, 'users');
  assert.equal(usage[0].how, 'sql');
});

test('usage: line numbers stay right with comments', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/app.ts',
    text: `// comment line 1
// comment line 2
const q = "SELECT * FROM users";
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 1);
  assert.equal(usage[0].line, 3);
});

// ---------------------------------------------------------------------------
// Usage 12: .from() with non-Supabase receivers
// ---------------------------------------------------------------------------

test('usage: Array.from gives nothing', () => {
  const schema = makeSchema([{ name: 'orders' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const a = Array.from('orders');
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 0);
});

test('usage: Buffer.from gives nothing', () => {
  const schema = makeSchema([{ name: 'orders' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const b = Buffer.from('orders');
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 0);
});

test('usage: storage.from gives nothing', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const c = storage.from('users').upload(x);
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 0);
});

test('usage: supabase.storage.from gives nothing', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const d = supabase.storage.from('users');
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 0);
});

test('usage: Object.fromEntries gives nothing', () => {
  const schema = makeSchema([{ name: 'orders' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const e = Object.fromEntries([['orders', 1]]);
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 0);
});

test('usage: Set.from gives nothing', () => {
  const schema = makeSchema([{ name: 'orders' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const f = Set.from('orders');
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 0);
});

test('usage: import from gives nothing', () => {
  const schema = makeSchema([{ name: 'orders' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
import x from 'orders';
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 0);
});

test('usage: real supabase.from still works', () => {
  const schema = makeSchema([{ name: 'orders' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const { data } = await supabase.from('orders').select('*');
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 1);
  assert.equal(usage[0].table, 'orders');
  assert.equal(usage[0].how, 'supabase');
});

// ---------------------------------------------------------------------------
// Usage 13: Operation from the same call chain
// ---------------------------------------------------------------------------

test('usage: op from a different statement is not picked up', () => {
  const schema = makeSchema([{ name: 'orders' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
supabase.from('orders').select()
const q = something.delete()
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 1);
  assert.equal(usage[0].op, 'read');
});

test('usage: insert().select() chain is a write', () => {
  const schema = makeSchema([{ name: 'orders' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
await supabase.from('orders').insert({ total: 100 }).select()
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 1);
  assert.equal(usage[0].op, 'write');
});

test('usage: from() with no operation is a read', () => {
  const schema = makeSchema([{ name: 'orders' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const q = supabase.from('orders')
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 1);
  assert.equal(usage[0].op, 'read');
});

test('usage: multi-line chain keeps the right op', () => {
  const schema = makeSchema([{ name: 'orders' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const { data } = await supabase
  .from('orders')
  .delete()
  .eq('id', 1)
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 1);
  assert.equal(usage[0].op, 'delete');
});

test('usage: update on next statement does not leak', () => {
  const schema = makeSchema([{ name: 'orders' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const a = supabase.from('orders').select()
const b = supabase.from('orders').update({ x: 1 })
`,
  }];
  const usage = findUsage(schema, files);
  const reads = usage.filter(u => u.op === 'read');
  const writes = usage.filter(u => u.op === 'write');
  assert.equal(reads.length, 1);
  assert.equal(writes.length, 1);
});

// ---------------------------------------------------------------------------
// Usage 14: SQL must have a plausible shape
// ---------------------------------------------------------------------------

test('usage: "Select a plan from orders you like" gives nothing', () => {
  const schema = makeSchema([{ name: 'orders' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const s = 'Select a plan from orders you like';
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 0);
});

test('usage: "delete from orders and start again" gives nothing', () => {
  const schema = makeSchema([{ name: 'orders' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const s = 'delete from orders and start again';
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 0);
});

test('usage: "update users about this" gives nothing', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const s = 'update users about this';
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 0);
});

test('usage: "UPDATE users SET" is SQL', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const s = 'UPDATE users SET name = $1';
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 1);
  assert.equal(usage[0].op, 'write');
});

test('usage: SELECT with column list before FROM is SQL', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const s = 'SELECT id, name FROM users';
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 1);
});

test('usage: SELECT * FROM users WHERE is SQL', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const s = 'SELECT * FROM users WHERE id = $1';
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 1);
});

test('usage: SELECT with function in column list is SQL', () => {
  const schema = makeSchema([{ name: 'orders' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const s = 'SELECT COUNT(*), SUM(total) FROM orders';
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 1);
});

test('usage: SELECT with alias after table is SQL', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const s = 'SELECT u.id FROM users u WHERE u.id = $1';
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 1);
});

test('usage: JSX text is not code', () => {
  const schema = makeSchema([{ name: 'orders' }]);
  const files = [{
    file: 'src/app.tsx',
    text: `
export default function Page() {
  return <div>Select a plan from orders you like</div>
}
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 0);
});

// ---------------------------------------------------------------------------
// Usage 15: Nested include/select/with
// ---------------------------------------------------------------------------

test('usage: prisma findMany with include reads related table', () => {
  const schema = makeSchema([{ name: 'users' }, { name: 'orders' }]);
  const prismaModels = new Map([['User', 'users'], ['Order', 'orders']]);
  const prismaRelations = new Map([['User.orders', 'orders']]);
  const files = [{
    file: 'src/app.ts',
    text: `
const users = await db.user.findMany({ include: { orders: true } })
`,
  }];
  const usage = findUsage(schema, files, { prismaModels, prismaRelations });
  const tables = usage.map(u => u.table).sort();
  assert.deepEqual(tables, ['orders', 'users']);
});

test('usage: prisma nested include reads related table', () => {
  const schema = makeSchema([{ name: 'users' }, { name: 'orders' }, { name: 'items' }]);
  const prismaModels = new Map([['User', 'users'], ['Order', 'orders'], ['Item', 'items']]);
  const prismaRelations = new Map([['User.orders', 'orders'], ['Order.items', 'items']]);
  const files = [{
    file: 'src/app.ts',
    text: `
const users = await db.user.findMany({
  include: { orders: { include: { items: true } } }
})
`,
  }];
  const usage = findUsage(schema, files, { prismaModels, prismaRelations });
  const tables = usage.map(u => u.table).sort();
  assert.deepEqual(tables, ['items', 'orders', 'users']);
});

test('usage: prisma nested create counts as write on that table', () => {
  const schema = makeSchema([{ name: 'users' }, { name: 'orders' }]);
  const prismaModels = new Map([['User', 'users'], ['Order', 'orders']]);
  const prismaRelations = new Map([['User.orders', 'orders']]);
  const files = [{
    file: 'src/app.ts',
    text: `
await db.user.create({
  data: {
    name: 'Alice',
    orders: { create: { total: 100 } }
  }
})
`,
  }];
  const usage = findUsage(schema, files, { prismaModels, prismaRelations });
  const orderUsage = usage.find(u => u.table === 'orders');
  assert.ok(orderUsage);
  assert.equal(orderUsage.op, 'write');
});

test('usage: drizzle findMany with "with" reads related table', () => {
  const schema = makeSchema([{ name: 'users' }, { name: 'posts' }]);
  const drizzleTables = new Map([['users', 'users'], ['posts', 'posts']]);
  const files = [{
    file: 'src/app.ts',
    text: `
const result = await db.query.users.findMany({ with: { posts: true } })
`,
  }];
  const usage = findUsage(schema, files, { drizzleTables });
  const tables = usage.map(u => u.table).sort();
  assert.deepEqual(tables, ['posts', 'users']);
});

test('usage: prismaRelationMap exports Model.field to table id', () => {
  const files = [{
    file: 'schema.prisma',
    text: PG + `
model User {
  id    Int    @id
  posts Post[]
}

model Post {
  id     Int  @id
  userId Int
  user   User @relation(fields: [userId], references: [id])
}
`,
  }];
  const relMap = prismaRelationMap(files);
  assert.equal(relMap.get('User.posts'), 'Post');
  assert.equal(relMap.get('Post.user'), 'User');
});

// ---------------------------------------------------------------------------
// Usage 16: Performance
// ---------------------------------------------------------------------------

test('usage: 4000 files take less than 8x the time of 1000 files', () => {
  const schema = makeSchema([{ name: 'users' }, { name: 'orders' }, { name: 'products' }]);
  const line = 'const x = await db.query("SELECT * FROM users WHERE id = $1");\n';
  const text = line.repeat(Math.ceil(6000 / line.length)).slice(0, 6000);
  const makeFiles = (n) => {
    const files = [];
    for (let i = 0; i < n; i++) files.push({ file: `src/file${i}.ts`, text });
    return files;
  };
  // Best of 3 for each size, so a busy machine does not fail the test; the
  // ratio does not depend on how fast the machine is.
  const bestOf3 = (n) => {
    let best = Infinity;
    let usage = null;
    for (let i = 0; i < 3; i++) {
      const files = makeFiles(n);
      const start = Date.now();
      usage = findUsage(schema, files);
      best = Math.min(best, Date.now() - start);
    }
    return { ms: best, usage };
  };
  const small = bestOf3(1000);
  const large = bestOf3(4000);
  assert.ok(large.usage.length > 0);
  assert.ok(large.ms < 30000, `4000 files took ${large.ms}ms, over the 30s absolute limit`);
  assert.ok(
    large.ms < small.ms * 8,
    `4000 files took ${large.ms}ms but 1000 files took ${small.ms}ms (ratio ${(large.ms / Math.max(1, small.ms)).toFixed(1)}x, expected under 8x)`
  );
});
