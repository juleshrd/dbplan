import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDrizzle, drizzleTableNames } from '../skills/dbplan/scripts/lib/drizzle.mjs';

test('drizzle: empty files', () => {
  const schema = parseDrizzle([]);
  assert.equal(schema.dialect, 'postgres');
  assert.equal(schema.tables.length, 0);
});

test('drizzle: simple pgTable with columns', () => {
  const files = [{
    file: 'src/db/schema.ts',
    text: `
import { pgTable, serial, text, varchar } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  email: varchar('email', { length: 255 }).notNull().unique(),
});
`,
  }];
  const schema = parseDrizzle(files);
  assert.equal(schema.dialect, 'postgres');
  assert.equal(schema.tables.length, 1);
  const t = schema.tables[0];
  assert.equal(t.name, 'users');
  assert.equal(t.columns.length, 3);
  assert.equal(t.columns[0].name, 'id');
  assert.equal(t.columns[0].type, 'serial');
  assert.equal(t.columns[0].primaryKey, true);
  assert.equal(t.columns[1].name, 'name');
  assert.equal(t.columns[1].type, 'text');
  assert.equal(t.columns[1].nullable, false);
  assert.equal(t.columns[2].name, 'email');
  assert.equal(t.columns[2].type, 'varchar(255)');
  assert.equal(t.columns[2].unique, true);
  assert.deepEqual(t.primaryKey, ['id']);
});

test('drizzle: column name inferred from key when not given', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { pgTable, integer, text } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: integer().primaryKey(),
  name: text().notNull(),
});
`,
  }];
  const schema = parseDrizzle(files);
  const t = schema.tables[0];
  assert.equal(t.columns[0].name, 'id');
  assert.equal(t.columns[1].name, 'name');
});

test('drizzle: mysqlTable', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { mysqlTable, int, varchar, text } from 'drizzle-orm/mysql-core';

export const users = mysqlTable('users', {
  id: int('id').primaryKey().autoincrement(),
  name: varchar('name', { length: 255 }).notNull(),
  bio: text('bio'),
});
`,
  }];
  const schema = parseDrizzle(files);
  assert.equal(schema.dialect, 'mysql');
  const t = schema.tables[0];
  assert.equal(t.columns[0].type, 'int');
  assert.equal(t.columns[1].type, 'varchar(255)');
  assert.equal(t.columns[2].type, 'text');
});

test('drizzle: sqliteTable', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { sqliteTable, integer, text } from 'drizzle-orm/sqlite-core';

export const users = sqliteTable('users', {
  id: integer('id').primaryKey(),
  name: text('name').notNull(),
});
`,
  }];
  const schema = parseDrizzle(files);
  assert.equal(schema.dialect, 'sqlite');
  const t = schema.tables[0];
  assert.equal(t.columns[0].type, 'integer');
  assert.equal(t.columns[1].type, 'text');
});

test('drizzle: pgSchema with schema name', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { pgSchema, integer, text } from 'drizzle-orm/pg-core';

export const authSchema = pgSchema('auth');
export const users = authSchema.table('users', {
  id: integer('id').primaryKey(),
  name: text('name'),
});
`,
  }];
  const schema = parseDrizzle(files);
  const t = schema.tables[0];
  assert.equal(t.schema, 'auth');
  assert.equal(t.id, 'auth.users');
});

test('drizzle: .references() creates foreign key', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { pgTable, integer, text } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: integer('id').primaryKey(),
});

export const posts = pgTable('posts', {
  id: integer('id').primaryKey(),
  authorId: integer('author_id').references(() => users.id),
});
`,
  }];
  const schema = parseDrizzle(files);
  const posts = schema.tables.find(t => t.name === 'posts');
  assert.equal(posts.foreignKeys.length, 1);
  assert.deepEqual(posts.foreignKeys[0].columns, ['author_id']);
  assert.equal(posts.foreignKeys[0].refTable, 'users');
  assert.deepEqual(posts.foreignKeys[0].refColumns, ['id']);
});

test('drizzle: .references() with onDelete', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { pgTable, integer } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: integer('id').primaryKey(),
});

export const posts = pgTable('posts', {
  id: integer('id').primaryKey(),
  authorId: integer('author_id').references(() => users.id, { onDelete: 'cascade' }),
});
`,
  }];
  const schema = parseDrizzle(files);
  const posts = schema.tables.find(t => t.name === 'posts');
  assert.equal(posts.foreignKeys[0].onDelete, 'cascade');
});

test('drizzle: .default() and .defaultNow()', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { pgTable, integer, text, timestamp, boolean } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: integer('id').primaryKey(),
  role: text('role').default('user'),
  active: boolean('active').default(true),
  createdAt: timestamp('created_at').defaultNow(),
});
`,
  }];
  const schema = parseDrizzle(files);
  const t = schema.tables[0];
  assert.equal(t.columns[1].default, "'user'");
  assert.equal(t.columns[2].default, 'true');
  assert.equal(t.columns[3].default, 'now()');
});

test('drizzle: .defaultRandom()', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { pgTable, uuid } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
});
`,
  }];
  const schema = parseDrizzle(files);
  assert.equal(schema.tables[0].columns[0].default, 'gen_random_uuid()');
});

test('drizzle: .notNull() and nullable', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { pgTable, integer, text } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: integer('id').primaryKey(),
  name: text('name').notNull(),
  bio: text('bio'),
});
`,
  }];
  const schema = parseDrizzle(files);
  const t = schema.tables[0];
  assert.equal(t.columns[0].nullable, false);
  assert.equal(t.columns[1].nullable, false);
  assert.equal(t.columns[2].nullable, true);
});

test('drizzle: .unique()', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { pgTable, integer, text } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: integer('id').primaryKey(),
  email: text('email').notNull().unique(),
});
`,
  }];
  const schema = parseDrizzle(files);
  const t = schema.tables[0];
  assert.equal(t.columns[1].unique, true);
  assert.equal(t.uniques.length, 1);
  assert.deepEqual(t.uniques[0].columns, ['email']);
});

test('drizzle: callback-style columns (t) => ({...})', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { pgTable, uuid, text } from 'drizzle-orm/pg-core';

export const users = pgTable('users', (t) => ({
  id: t.uuid().primaryKey(),
  name: t.text().notNull(),
}));
`,
  }];
  const schema = parseDrizzle(files);
  const t = schema.tables[0];
  assert.equal(t.columns.length, 2);
  assert.equal(t.columns[0].name, 'id');
  assert.equal(t.columns[0].primaryKey, true);
  assert.equal(t.columns[1].name, 'name');
  assert.equal(t.columns[1].nullable, false);
});

test('drizzle: extra config as array with index()', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { pgTable, integer, text, index } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: integer('id').primaryKey(),
  name: text('name'),
  email: text('email'),
}, (t) => [
  index('name_idx').on(t.name),
  index('email_idx').on(t.email),
]);
`,
  }];
  const schema = parseDrizzle(files);
  const t = schema.tables[0];
  assert.equal(t.indexes.length, 2);
  assert.equal(t.indexes[0].name, 'name_idx');
  assert.deepEqual(t.indexes[0].columns, ['name']);
  assert.equal(t.indexes[1].name, 'email_idx');
});

test('drizzle: uniqueIndex in extra config', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { pgTable, integer, text, uniqueIndex } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: integer('id').primaryKey(),
  email: text('email'),
}, (t) => [
  uniqueIndex('email_unique_idx').on(t.email),
]);
`,
  }];
  const schema = parseDrizzle(files);
  const t = schema.tables[0];
  assert.equal(t.indexes.length, 1);
  assert.equal(t.indexes[0].unique, true);
  assert.equal(t.indexes[0].name, 'email_unique_idx');
});

test('drizzle: primaryKey in extra config', () => {
  const files = [{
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
  }];
  const schema = parseDrizzle(files);
  const t = schema.tables[0];
  assert.deepEqual(t.primaryKey, ['user_id', 'post_id']);
});

test('drizzle: foreignKey in extra config', () => {
  const files = [{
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
  }];
  const schema = parseDrizzle(files);
  const posts = schema.tables.find(t => t.name === 'posts');
  assert.equal(posts.foreignKeys.length, 1);
  assert.equal(posts.foreignKeys[0].name, 'posts_author_fk');
});

test('drizzle: check in extra config', () => {
  const files = [{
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
  }];
  const schema = parseDrizzle(files);
  const t = schema.tables[0];
  assert.equal(t.checks.length, 1);
  assert.equal(t.checks[0].name, 'price_positive');
});

test('drizzle: .enableRLS()', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { pgTable, integer, text } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: integer('id').primaryKey(),
  name: text('name'),
}).enableRLS();
`,
  }];
  const schema = parseDrizzle(files);
  assert.equal(schema.tables[0].rls.enabled, true);
});

test('drizzle: pgEnum', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { pgTable, integer, pgEnum } from 'drizzle-orm/pg-core';

export const roleEnum = pgEnum('role', ['user', 'admin']);

export const users = pgTable('users', {
  id: integer('id').primaryKey(),
  role: roleEnum('role'),
});
`,
  }];
  const schema = parseDrizzle(files);
  assert.equal(schema.enums.length, 1);
  assert.equal(schema.enums[0].name, 'role');
  assert.deepEqual(schema.enums[0].values, ['user', 'admin']);
});

test('drizzle: mysqlEnum', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { mysqlTable, int, mysqlEnum } from 'drizzle-orm/mysql-core';

export const statusEnum = mysqlEnum('status', ['pending', 'active', 'done']);

export const tasks = mysqlTable('tasks', {
  id: int('id').primaryKey(),
  status: statusEnum('status'),
});
`,
  }];
  const schema = parseDrizzle(files);
  assert.equal(schema.dialect, 'mysql');
  assert.equal(schema.enums.length, 1);
  assert.equal(schema.enums[0].name, 'status');
  assert.deepEqual(schema.enums[0].values, ['pending', 'active', 'done']);
});

test('drizzle: pgView', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { pgView, integer, text } from 'drizzle-orm/pg-core';

export const userView = pgView('user_view').as((qb) =>
  qb.select({ id: integer('id'), name: text('name') }).from('users')
);
`,
  }];
  const schema = parseDrizzle(files);
  // pgView uses .as() which is complex; at minimum it should not crash
  assert.ok(schema);
});

test('drizzle: spread of shared columns object', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { pgTable, integer, text, timestamp } from 'drizzle-orm/pg-core';

const timestamps = {
  createdAt: timestamp('created_at').defaultNow(),
  updatedAt: timestamp('updated_at').defaultNow(),
};

export const users = pgTable('users', {
  id: integer('id').primaryKey(),
  name: text('name'),
  ...timestamps,
});

export const posts = pgTable('posts', {
  id: integer('id').primaryKey(),
  title: text('title'),
  ...timestamps,
});
`,
  }];
  const schema = parseDrizzle(files);
  const users = schema.tables.find(t => t.name === 'users');
  assert.equal(users.columns.length, 4);
  assert.equal(users.columns[2].name, 'created_at');
  assert.equal(users.columns[3].name, 'updated_at');

  const posts = schema.tables.find(t => t.name === 'posts');
  assert.equal(posts.columns.length, 4);
});

test('drizzle: casing snake_case from drizzle.config', () => {
  const files = [
    {
      file: 'drizzle.config.ts',
      text: `
import { defineConfig } from 'drizzle-kit';
export default defineConfig({
  dialect: 'postgresql',
  casing: 'snake_case',
});
`,
    },
    {
      file: 'schema.ts',
      text: `
import { pgTable, integer, text } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: integer().primaryKey(),
  firstName: text().notNull(),
  lastName: text(),
});
`,
    },
  ];
  const schema = parseDrizzle(files);
  const t = schema.tables[0];
  assert.equal(t.columns[1].name, 'first_name');
  assert.equal(t.columns[2].name, 'last_name');
});

test('drizzle: pgTableCreator with prefix', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { pgTableCreator, integer, text } from 'drizzle-orm/pg-core';

export const createTable = pgTableCreator((name) => \`app_\${name}\`);

export const users = createTable('users', {
  id: integer('id').primaryKey(),
  name: text('name'),
});
`,
  }];
  const schema = parseDrizzle(files);
  const t = schema.tables[0];
  assert.equal(t.name, 'app_users');
});

test('drizzle: .array() for postgres array columns', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { pgTable, integer, text } from 'drizzle-orm/pg-core';

export const posts = pgTable('posts', {
  id: integer('id').primaryKey(),
  tags: text('tags').array(),
});
`,
  }];
  const schema = parseDrizzle(files);
  assert.equal(schema.tables[0].columns[1].type, 'text[]');
});

test('drizzle: relations() is not a table', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { pgTable, integer, text, relations } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: integer('id').primaryKey(),
});

export const usersRelations = relations(users, ({ many }) => ({
  posts: many(posts),
}));

export const posts = pgTable('posts', {
  id: integer('id').primaryKey(),
});
`,
  }];
  const schema = parseDrizzle(files);
  assert.equal(schema.tables.length, 2);
  assert.ok(!schema.tables.find(t => t.name === 'usersRelations'));
});

test('drizzle: references across files by exported variable name', () => {
  const files = [
    {
      file: 'schema/users.ts',
      text: `
import { pgTable, integer, text } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: integer('id').primaryKey(),
  name: text('name'),
});
`,
    },
    {
      file: 'schema/posts.ts',
      text: `
import { pgTable, integer, text } from 'drizzle-orm/pg-core';
import { users } from './users';

export const posts = pgTable('posts', {
  id: integer('id').primaryKey(),
  authorId: integer('author_id').references(() => users.id),
});
`,
    },
  ];
  const schema = parseDrizzle(files);
  const posts = schema.tables.find(t => t.name === 'posts');
  assert.equal(posts.foreignKeys.length, 1);
  assert.equal(posts.foreignKeys[0].refTable, 'users');
});

test('drizzle: drizzleTableNames returns var name to table id map', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { pgTable, integer, text } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: integer('id').primaryKey(),
});

export const posts = pgTable('blog_posts', {
  id: integer('id').primaryKey(),
});
`,
  }];
  const names = drizzleTableNames(files);
  assert.equal(names.get('users'), 'users');
  assert.equal(names.get('posts'), 'blog_posts');
});

test('drizzle: drizzleTableNames with pgSchema', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { pgSchema, integer } from 'drizzle-orm/pg-core';

export const authSchema = pgSchema('auth');
export const users = authSchema.table('users', {
  id: integer('id').primaryKey(),
});
`,
  }];
  const names = drizzleTableNames(files);
  assert.equal(names.get('users'), 'auth.users');
});

test('drizzle: extra config as object (not array)', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { pgTable, integer, text, index, uniqueIndex } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: integer('id').primaryKey(),
  name: text('name'),
  email: text('email'),
}, (t) => ({
  nameIdx: index('name_idx').on(t.name),
  emailIdx: uniqueIndex('email_idx').on(t.email),
}));
`,
  }];
  const schema = parseDrizzle(files);
  const t = schema.tables[0];
  assert.equal(t.indexes.length, 2);
});

test('drizzle: .generatedAlwaysAs()', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { pgTable, integer, text } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

export const users = pgTable('users', {
  id: integer('id').primaryKey(),
  firstName: text('first_name'),
  lastName: text('last_name'),
  fullName: text('full_name').generatedAlwaysAs(sql\`\${'first_name'} || ' ' || \${'last_name'}\`),
});
`,
  }];
  const schema = parseDrizzle(files);
  const col = schema.tables[0].columns.find(c => c.name === 'full_name');
  assert.equal(col.generated, true);
});

test('drizzle: T3 app sample with next-auth tables', () => {
  const files = [{
    file: 'src/server/db/schema.ts',
    text: `
import { pgTable, serial, text, varchar, timestamp, integer, primaryKey } from 'drizzle-orm/pg-core';

export const users = pgTable('user', {
  id: varchar('id', { length: 255 }).primaryKey(),
  name: varchar('name', { length: 255 }),
  email: varchar('email', { length: 255 }).notNull().unique(),
  emailVerified: timestamp('emailVerified', { mode: 'date' }),
  image: varchar('image', { length: 255 }),
});

export const accounts = pgTable('account', {
  userId: varchar('userId', { length: 255 }).notNull().references(() => users.id, { onDelete: 'cascade' }),
  type: varchar('type', { length: 255 }).notNull(),
  provider: varchar('provider', { length: 255 }).notNull(),
  providerAccountId: varchar('providerAccountId', { length: 255 }).notNull(),
}, (t) => ({
  pk: primaryKey({ columns: [t.provider, t.providerAccountId] }),
}));

export const posts = pgTable('post', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 256 }),
  createdById: varchar('createdById', { length: 255 }).notNull().references(() => users.id),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updatedAt'),
});
`,
  }];
  const schema = parseDrizzle(files);
  assert.equal(schema.dialect, 'postgres');
  assert.equal(schema.tables.length, 3);

  const users = schema.tables.find(t => t.name === 'user');
  assert.ok(users);
  assert.equal(users.columns.find(c => c.name === 'email').unique, true);

  const accounts = schema.tables.find(t => t.name === 'account');
  assert.ok(accounts);
  assert.equal(accounts.foreignKeys.length, 1);
  assert.equal(accounts.foreignKeys[0].onDelete, 'cascade');
  assert.deepEqual(accounts.primaryKey, ['provider', 'providerAccountId']);

  const posts = schema.tables.find(t => t.name === 'post');
  assert.ok(posts);
  assert.equal(posts.foreignKeys.length, 1);
});

test('drizzle: bad input does not throw', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { pgTable } from 'drizzle-orm/pg-core';

export const broken = pgTable(
`,
  }];
  const schema = parseDrizzle(files);
  assert.ok(schema);
});

test('drizzle: non-drizzle file is ignored', () => {
  const files = [{
    file: 'utils.ts',
    text: `
export function hello() {
  return 'world';
}
`,
  }];
  const schema = parseDrizzle(files);
  assert.equal(schema.tables.length, 0);
});

test('drizzle: Supabase-style schema with RLS and policy', () => {
  const files = [{
    file: 'supabase/schema.ts',
    text: `
import { pgTable, uuid, text, timestamp, pgPolicy } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { authenticatedRole, authUsers } from 'drizzle-orm/supabase';

export const profiles = pgTable('profiles', {
  id: uuid('id').primaryKey().references(() => authUsers.id, { onDelete: 'cascade' }),
  fullName: text('full_name'),
  avatarUrl: text('avatar_url'),
  updatedAt: timestamp('updated_at').defaultNow(),
}).enableRLS();
`,
  }];
  const schema = parseDrizzle(files);
  const profiles = schema.tables.find(t => t.name === 'profiles');
  assert.ok(profiles);
  assert.equal(profiles.rls.enabled, true);
  assert.equal(profiles.foreignKeys.length, 1);
});

test('drizzle: D1 worker sample (sqlite)', () => {
  const files = [{
    file: 'src/db/schema.ts',
    text: `
import { sqliteTable, integer, text } from 'drizzle-orm/sqlite-core';

export const users = sqliteTable('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  email: text('email').notNull().unique(),
  name: text('name'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
});

export const posts = sqliteTable('posts', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  title: text('title').notNull(),
  content: text('content'),
  authorId: integer('author_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
});
`,
  }];
  const schema = parseDrizzle(files);
  assert.equal(schema.dialect, 'sqlite');
  assert.equal(schema.tables.length, 2);

  const posts = schema.tables.find(t => t.name === 'posts');
  assert.ok(posts);
  assert.equal(posts.foreignKeys.length, 1);
  assert.equal(posts.foreignKeys[0].refTable, 'users');
  assert.equal(posts.foreignKeys[0].onDelete, 'cascade');
});

test('drizzle: multi-column index with .on()', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { pgTable, integer, text, index } from 'drizzle-orm/pg-core';

export const posts = pgTable('posts', {
  id: integer('id').primaryKey(),
  authorId: integer('author_id'),
  category: text('category'),
  title: text('title'),
}, (t) => [
  index('author_category_idx').on(t.authorId, t.category),
]);
`,
  }];
  const schema = parseDrizzle(files);
  const t = schema.tables[0];
  assert.equal(t.indexes.length, 1);
  assert.deepEqual(t.indexes[0].columns, ['author_id', 'category']);
});

test('drizzle: uuid type', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { pgTable, uuid, text } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name'),
});
`,
  }];
  const schema = parseDrizzle(files);
  assert.equal(schema.tables[0].columns[0].type, 'uuid');
});

test('drizzle: jsonb type', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { pgTable, integer, jsonb } from 'drizzle-orm/pg-core';

export const events = pgTable('events', {
  id: integer('id').primaryKey(),
  metadata: jsonb('metadata'),
});
`,
  }];
  const schema = parseDrizzle(files);
  assert.equal(schema.tables[0].columns[1].type, 'jsonb');
});

test('drizzle: boolean type', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { pgTable, integer, boolean } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: integer('id').primaryKey(),
  active: boolean('active').default(true),
});
`,
  }];
  const schema = parseDrizzle(files);
  assert.equal(schema.tables[0].columns[1].type, 'boolean');
  assert.equal(schema.tables[0].columns[1].default, 'true');
});

test('drizzle: numeric with precision and scale', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { pgTable, integer, numeric } from 'drizzle-orm/pg-core';

export const products = pgTable('products', {
  id: integer('id').primaryKey(),
  price: numeric('price', { precision: 10, scale: 2 }),
});
`,
  }];
  const schema = parseDrizzle(files);
  assert.equal(schema.tables[0].columns[1].type, 'numeric(10,2)');
});

test('drizzle: timestamp with mode', () => {
  const files = [{
    file: 'schema.ts',
    text: `
import { pgTable, integer, timestamp } from 'drizzle-orm/pg-core';

export const events = pgTable('events', {
  id: integer('id').primaryKey(),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow(),
});
`,
  }];
  const schema = parseDrizzle(files);
  assert.equal(schema.tables[0].columns[1].type, 'timestamp');
  assert.equal(schema.tables[0].columns[1].default, 'now()');
});
