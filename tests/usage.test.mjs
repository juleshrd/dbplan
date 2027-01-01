import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findUsage } from '../skills/dbplan/scripts/lib/usage.mjs';

// ---------------------------------------------------------------------------
// Minimal schema stub for testing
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

// ---------------------------------------------------------------------------
// SQL in strings
// ---------------------------------------------------------------------------

test('usage: SQL SELECT in template literal', () => {
  const schema = makeSchema([{ name: 'users' }, { name: 'orders' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const result = await db.query(\`SELECT * FROM users WHERE id = \${userId}\`);
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 1);
  assert.equal(usage[0].table, 'users');
  assert.equal(usage[0].op, 'read');
  assert.equal(usage[0].how, 'sql');
  assert.equal(usage[0].file, 'src/app.ts');
});

test('usage: SQL INSERT detection', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
await db.query("INSERT INTO users (name, email) VALUES ($1, $2)", [name, email]);
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 1);
  assert.equal(usage[0].op, 'write');
});

test('usage: SQL UPDATE detection', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
await db.query("UPDATE users SET name = $1 WHERE id = $2", [name, id]);
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage[0].op, 'write');
});

test('usage: SQL DELETE detection', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
await db.query("DELETE FROM users WHERE id = $1", [id]);
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage[0].op, 'delete');
});

test('usage: SQL with JOIN detects both tables', () => {
  const schema = makeSchema([{ name: 'users' }, { name: 'orders' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const rows = await db.query(\`
  SELECT u.name, o.total
  FROM users u
  JOIN orders o ON o.user_id = u.id
  WHERE u.id = $1
\`);
`,
  }];
  const usage = findUsage(schema, files);
  const tables = usage.map(u => u.table).sort();
  assert.deepEqual(tables, ['orders', 'users']);
});

test('usage: English sentence "Select a plan from the list" gives nothing', () => {
  const schema = makeSchema([{ name: 'users' }, { name: 'plans' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const label = "Select a plan from the list";
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 0);
});

test('usage: English sentence "update users about this" gives nothing', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const msg = "Please update users about this change";
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 0);
});

test('usage: SQL in Python triple-quoted string', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'app.py',
    text: `
query = """
SELECT id, name FROM users WHERE active = true
"""
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 1);
  assert.equal(usage[0].table, 'users');
});

test('usage: SQL with schema-qualified table name', () => {
  const schema = makeSchema([{ name: 'users', id: 'auth.users' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const rows = await db.query("SELECT * FROM auth.users");
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 1);
  assert.equal(usage[0].table, 'auth.users');
});

// ---------------------------------------------------------------------------
// Supabase
// ---------------------------------------------------------------------------

test('usage: Supabase .from().select()', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const { data } = await supabase.from('users').select('*');
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 1);
  assert.equal(usage[0].table, 'users');
  assert.equal(usage[0].how, 'supabase');
  assert.equal(usage[0].op, 'read');
});

test('usage: Supabase .from().insert()', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const { data } = await supabase.from('users').insert({ name: 'Alice' });
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage[0].op, 'write');
});

test('usage: Supabase .from().update()', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
await supabase.from('users').update({ name: 'Bob' }).eq('id', 1);
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage[0].op, 'write');
});

test('usage: Supabase .from().delete()', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
await supabase.from('users').delete().eq('id', 1);
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage[0].op, 'delete');
});

test('usage: Supabase .from().upsert()', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
await supabase.from('users').upsert({ id: 1, name: 'Alice' });
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage[0].op, 'write');
});

test('usage: Supabase .storage.from() is not a table', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const { data } = await supabase.storage.from('avatars').upload('file.png', file);
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 0);
});

test('usage: Supabase multi-line chain', () => {
  const schema = makeSchema([{ name: 'orders' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const { data } = await supabase
  .from('orders')
  .select('*')
  .eq('user_id', userId);
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 1);
  assert.equal(usage[0].table, 'orders');
});

test('usage: Supabase .schema().from()', () => {
  const schema = makeSchema([{ name: 'users', id: 'auth.users' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const { data } = await supabase.schema('auth').from('users').select('*');
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 1);
});

// ---------------------------------------------------------------------------
// Prisma
// ---------------------------------------------------------------------------

test('usage: Prisma findMany', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const prismaModels = new Map([['User', 'users']]);
  const files = [{
    file: 'src/app.ts',
    text: `
const users = await prisma.user.findMany();
`,
  }];
  const usage = findUsage(schema, files, { prismaModels });
  assert.equal(usage.length, 1);
  assert.equal(usage[0].table, 'users');
  assert.equal(usage[0].how, 'prisma');
  assert.equal(usage[0].op, 'read');
});

test('usage: Prisma create', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const prismaModels = new Map([['User', 'users']]);
  const files = [{
    file: 'src/app.ts',
    text: `
const user = await prisma.user.create({ data: { name: 'Alice' } });
`,
  }];
  const usage = findUsage(schema, files, { prismaModels });
  assert.equal(usage[0].op, 'write');
});

test('usage: Prisma update', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const prismaModels = new Map([['User', 'users']]);
  const files = [{
    file: 'src/app.ts',
    text: `
await prisma.user.update({ where: { id: 1 }, data: { name: 'Bob' } });
`,
  }];
  const usage = findUsage(schema, files, { prismaModels });
  assert.equal(usage[0].op, 'write');
});

test('usage: Prisma delete', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const prismaModels = new Map([['User', 'users']]);
  const files = [{
    file: 'src/app.ts',
    text: `
await prisma.user.delete({ where: { id: 1 } });
`,
  }];
  const usage = findUsage(schema, files, { prismaModels });
  assert.equal(usage[0].op, 'delete');
});

test('usage: Prisma with db as client variable', () => {
  const schema = makeSchema([{ name: 'orders' }]);
  const prismaModels = new Map([['Order', 'orders']]);
  const files = [{
    file: 'src/app.ts',
    text: `
const orders = await db.order.findMany({ where: { userId } });
`,
  }];
  const usage = findUsage(schema, files, { prismaModels });
  assert.equal(usage.length, 1);
  assert.equal(usage[0].table, 'orders');
});

test('usage: Prisma with tx as client variable', () => {
  const schema = makeSchema([{ name: 'orders' }]);
  const prismaModels = new Map([['Order', 'orders']]);
  const files = [{
    file: 'src/app.ts',
    text: `
await tx.order.create({ data: { total: 100 } });
`,
  }];
  const usage = findUsage(schema, files, { prismaModels });
  assert.equal(usage[0].op, 'write');
});

test('usage: Prisma with ctx.prisma as client', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const prismaModels = new Map([['User', 'users']]);
  const files = [{
    file: 'src/app.ts',
    text: `
const user = await ctx.prisma.user.findUnique({ where: { id } });
`,
  }];
  const usage = findUsage(schema, files, { prismaModels });
  assert.equal(usage.length, 1);
});

test('usage: Prisma model maps to @@map table name', () => {
  const schema = makeSchema([{ name: 'app_users' }]);
  const prismaModels = new Map([['User', 'app_users']]);
  const files = [{
    file: 'src/app.ts',
    text: `
const users = await prisma.user.findMany();
`,
  }];
  const usage = findUsage(schema, files, { prismaModels });
  assert.equal(usage[0].table, 'app_users');
});

test('usage: Prisma unknown model gives nothing', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const prismaModels = new Map([['User', 'users']]);
  const files = [{
    file: 'src/app.ts',
    text: `
const x = await prisma.unknownModel.findMany();
`,
  }];
  const usage = findUsage(schema, files, { prismaModels });
  assert.equal(usage.length, 0);
});

// ---------------------------------------------------------------------------
// Drizzle
// ---------------------------------------------------------------------------

test('usage: Drizzle db.select().from()', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const drizzleTables = new Map([['users', 'users']]);
  const files = [{
    file: 'src/app.ts',
    text: `
import { users } from './schema';
const result = await db.select().from(users);
`,
  }];
  const usage = findUsage(schema, files, { drizzleTables });
  assert.equal(usage.length, 1);
  assert.equal(usage[0].table, 'users');
  assert.equal(usage[0].how, 'drizzle');
  assert.equal(usage[0].op, 'read');
});

test('usage: Drizzle db.insert()', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const drizzleTables = new Map([['users', 'users']]);
  const files = [{
    file: 'src/app.ts',
    text: `
import { users } from './schema';
await db.insert(users).values({ name: 'Alice' });
`,
  }];
  const usage = findUsage(schema, files, { drizzleTables });
  assert.equal(usage[0].op, 'write');
});

test('usage: Drizzle db.update()', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const drizzleTables = new Map([['users', 'users']]);
  const files = [{
    file: 'src/app.ts',
    text: `
import { users } from './schema';
await db.update(users).set({ name: 'Bob' }).where(eq(users.id, 1));
`,
  }];
  const usage = findUsage(schema, files, { drizzleTables });
  assert.equal(usage[0].op, 'write');
});

test('usage: Drizzle db.delete()', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const drizzleTables = new Map([['users', 'users']]);
  const files = [{
    file: 'src/app.ts',
    text: `
import { users } from './schema';
await db.delete(users).where(eq(users.id, 1));
`,
  }];
  const usage = findUsage(schema, files, { drizzleTables });
  assert.equal(usage[0].op, 'delete');
});

test('usage: Drizzle db.query.table.findMany()', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const drizzleTables = new Map([['users', 'users']]);
  const files = [{
    file: 'src/app.ts',
    text: `
const result = await db.query.users.findMany();
`,
  }];
  const usage = findUsage(schema, files, { drizzleTables });
  assert.equal(usage.length, 1);
  assert.equal(usage[0].op, 'read');
});

test('usage: Drizzle join', () => {
  const schema = makeSchema([{ name: 'users' }, { name: 'orders' }]);
  const drizzleTables = new Map([['users', 'users'], ['orders', 'orders']]);
  const files = [{
    file: 'src/app.ts',
    text: `
import { users, orders } from './schema';
const result = await db.select().from(users).leftJoin(orders, eq(users.id, orders.userId));
`,
  }];
  const usage = findUsage(schema, files, { drizzleTables });
  const tables = usage.map(u => u.table).sort();
  assert.deepEqual(tables, ['orders', 'users']);
});

test('usage: Drizzle import alias counts', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const drizzleTables = new Map([['users', 'users']]);
  const files = [{
    file: 'src/app.ts',
    text: `
import { users as usersTable } from './schema';
const result = await db.select().from(usersTable);
`,
  }];
  const usage = findUsage(schema, files, { drizzleTables });
  assert.equal(usage.length, 1);
  assert.equal(usage[0].table, 'users');
});

test('usage: Drizzle namespace import counts (schema.users)', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const drizzleTables = new Map([['users', 'users']]);
  const files = [{
    file: 'src/app.ts',
    text: `
import * as schema from './schema';
await db.delete(schema.users);
`,
  }];
  const usage = findUsage(schema, files, { drizzleTables });
  assert.equal(usage.length, 1);
  assert.equal(usage[0].table, 'users');
  assert.equal(usage[0].op, 'delete');
});

test('usage: Drizzle multi-line named import counts', () => {
  const schema = makeSchema([{ name: 'users' }, { name: 'orders' }]);
  const drizzleTables = new Map([['users', 'users'], ['orders', 'orders']]);
  const files = [{
    file: 'src/app.ts',
    text: `
import {
  users,
  orders,
} from '@app/db/schema';
const result = await db.select().from(orders);
`,
  }];
  const usage = findUsage(schema, files, { drizzleTables });
  assert.deepEqual(usage.map((u) => u.table), ['orders']);
});

test('usage: Drizzle local variable with a table name but no import does not count', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const drizzleTables = new Map([['users', 'users']]);
  const files = [{
    file: 'src/app.ts',
    text: `
const users = [{ id: 1 }];
const result = await db.select().from(users);
`,
  }];
  const usage = findUsage(schema, files, { drizzleTables });
  assert.equal(usage.length, 0);
});

test('usage: Drizzle with: relation names resolve through drizzleRelationMap', () => {
  const schema = makeSchema([{ name: 'users' }, { name: 'posts' }]);
  const drizzleTables = new Map([['users', 'users'], ['posts', 'posts']]);
  const drizzleRelations = new Map([['users.posts', { table: 'posts', var: 'posts' }]]);
  const files = [{
    file: 'src/app.ts',
    text: `
const result = await db.query.users.findMany({ with: { posts: true } });
`,
  }];
  const usage = findUsage(schema, files, { drizzleTables, drizzleRelations });
  const tables = usage.map(u => u.table).sort();
  assert.deepEqual(tables, ['posts', 'users']);
});

// ---------------------------------------------------------------------------
// Knex
// ---------------------------------------------------------------------------

test('usage: Knex knex("table")', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/app.js',
    text: `
const rows = await knex('users').select('*');
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 1);
  assert.equal(usage[0].table, 'users');
  assert.equal(usage[0].how, 'knex');
});

test('usage: Knex .table()', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/app.js',
    text: `
const rows = await knex.select('*').table('users');
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 1);
  assert.equal(usage[0].how, 'knex');
});

test('usage: Knex insert detection', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/app.js',
    text: `
await knex('users').insert({ name: 'Alice' });
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage[0].op, 'write');
});

test('usage: qualified and ambiguous names preserve matching and result order', () => {
  const schema = makeSchema([
    { name: 'auth_users', id: 'auth.users' },
    { name: 'public_users', id: 'public.users' },
  ]);
  const prismaModels = new Map([
    ['AuthUser', 'auth.users'],
    ['PublicUser', 'public.users'],
  ]);
  const drizzleTables = new Map([
    ['authUsers', 'auth.users'],
    ['publicUsers', 'public.users'],
  ]);
  const files = [
    {
      file: 'src/qualified.ts',
      text: `
const qualifiedSql = await db.query("SELECT * FROM public.users");
const bareSql = await db.query("SELECT * FROM users");
await supabase.from('public.users').select('*');
await supabase.from('users').select('*');
await prisma.authUser.findMany();
await prisma.publicUser.findMany();
await db.query.publicUsers.findMany();
await db.query.authUsers.findMany();
await knex('public.users').select('*');
await knex('users').select('*');
`,
    },
    {
      file: 'src/second.ts',
      text: `const rows = await db.query("SELECT * FROM auth.users");`,
    },
  ];

  const usage = findUsage(schema, files, { prismaModels, drizzleTables });
  assert.deepEqual(usage.map(u => [u.file, u.how, u.table]), [
    ['src/qualified.ts', 'sql', 'public.users'],
    ['src/qualified.ts', 'sql', 'auth.users'],
    ['src/qualified.ts', 'supabase', 'public.users'],
    ['src/qualified.ts', 'supabase', 'auth.users'],
    ['src/qualified.ts', 'prisma', 'auth.users'],
    ['src/qualified.ts', 'prisma', 'public.users'],
    ['src/qualified.ts', 'drizzle', 'auth.users'],
    ['src/qualified.ts', 'drizzle', 'public.users'],
    ['src/qualified.ts', 'knex', 'public.users'],
    ['src/qualified.ts', 'knex', 'auth.users'],
    ['src/second.ts', 'sql', 'auth.users'],
  ]);
});

test('usage: ORM relation targets keep their qualified table ids', () => {
  const schema = makeSchema([
    { name: 'auth_users', id: 'auth.users' },
    { name: 'public_users', id: 'public.users' },
    { name: 'auth_posts', id: 'auth.posts' },
    { name: 'public_posts', id: 'public.posts' },
  ]);
  const prismaModels = new Map([
    ['AuthUser', 'auth.users'],
    ['PublicUser', 'public.users'],
    ['AuthPost', 'auth.posts'],
    ['PublicPost', 'public.posts'],
  ]);
  const prismaRelations = new Map([
    ['AuthUser.posts', 'auth.posts'],
    ['AuthUser.publicPosts', 'public.posts'],
  ]);
  const drizzleTables = new Map([
    ['authUsers', 'auth.users'],
    ['authPosts', 'auth.posts'],
    ['publicPosts', 'public.posts'],
  ]);
  const drizzleRelations = new Map([
    ['authUsers.posts', { table: 'auth.posts', var: 'authPosts' }],
    ['authUsers.publicPosts', { table: 'public.posts', var: 'publicPosts' }],
  ]);
  const files = [{
    file: 'src/relations.ts',
    text: `
await prisma.authUser.findMany({ include: { posts: true, publicPosts: true } });
await db.query.authUsers.findMany({ with: { posts: true, publicPosts: true } });
`,
  }];

  const usage = findUsage(schema, files, {
    prismaModels,
    prismaRelations,
    drizzleTables,
    drizzleRelations,
  });
  assert.deepEqual(usage.map(u => [u.how, u.table]), [
    ['prisma', 'auth.users'],
    ['prisma', 'auth.posts'],
    ['prisma', 'public.posts'],
    ['drizzle', 'auth.users'],
    ['drizzle', 'auth.posts'],
    ['drizzle', 'public.posts'],
  ]);
});

// ---------------------------------------------------------------------------
// File skipping
// ---------------------------------------------------------------------------

test('usage: skips migration files', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'supabase/migrations/001_init.sql',
    text: 'SELECT * FROM users;',
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 0);
});

test('usage: skips test files', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/app.test.ts',
    text: `const rows = await db.query("SELECT * FROM users");`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 0);
});

test('usage: skips node_modules', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'node_modules/pkg/index.js',
    text: `const rows = await db.query("SELECT * FROM users");`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 0);
});

test('usage: skips lockfiles', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'package-lock.json',
    text: `{"query": "SELECT * FROM users"}`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 0);
});

test('usage: skips minified files', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'dist/bundle.min.js',
    text: `const x="SELECT * FROM users";`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 0);
});

test('usage: skips files over 1 MB', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const bigText = 'x'.repeat(1024 * 1024 + 1) + 'SELECT * FROM users';
  const files = [{
    file: 'src/big.ts',
    text: bigText,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 0);
});

test('usage: skips .d.ts files', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/types.d.ts',
    text: `declare const q: "SELECT * FROM users";`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 0);
});

// ---------------------------------------------------------------------------
// Deduplication
// ---------------------------------------------------------------------------

test('usage: one entry per table+file+op+how, keeps first line', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const a = await db.query("SELECT * FROM users");
const b = await db.query("SELECT * FROM users");
const c = await db.query("SELECT * FROM users");
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 1);
  assert.equal(usage[0].line, 2);
});

test('usage: different ops on same table are separate entries', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const a = await db.query("SELECT * FROM users");
const b = await db.query("INSERT INTO users (name) VALUES ($1)");
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 2);
  const ops = usage.map(u => u.op).sort();
  assert.deepEqual(ops, ['read', 'write']);
});

// ---------------------------------------------------------------------------
// Line numbers
// ---------------------------------------------------------------------------

test('usage: line numbers are correct', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/app.ts',
    text: `line1
line2
const q = "SELECT * FROM users";
line4
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage[0].line, 3);
});

// ---------------------------------------------------------------------------
// Multiple languages
// ---------------------------------------------------------------------------

test('usage: Go code with SQL string', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'main.go',
    text: `
rows, err := db.Query("SELECT id, name FROM users WHERE active = $1", true)
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 1);
  assert.equal(usage[0].table, 'users');
});

test('usage: Ruby code with SQL string', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'app.rb',
    text: `
rows = db.execute("SELECT * FROM users")
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 1);
});

test('usage: PHP code with SQL string', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'app.php',
    text: `
$stmt = $pdo->query("SELECT * FROM users");
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 1);
});

test('usage: Java code with SQL string', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'App.java',
    text: `
ResultSet rs = stmt.executeQuery("SELECT * FROM users");
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 1);
});

test('usage: Rust code with SQL string', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'main.rs',
    text: `
let rows = sqlx::query("SELECT * FROM users").fetch_all(&pool).await?;
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 1);
});

// ---------------------------------------------------------------------------
// Realistic samples
// ---------------------------------------------------------------------------

test('usage: T3 app with Prisma and SQL', () => {
  const schema = makeSchema([
    { name: 'User' },
    { name: 'Post' },
    { name: 'Account' },
  ]);
  const prismaModels = new Map([
    ['User', 'User'],
    ['Post', 'Post'],
    ['Account', 'Account'],
  ]);
  const files = [
    {
      file: 'src/server/api/routers/post.ts',
      text: `
export const postRouter = createTRPCRouter({
  all: publicProcedure.query(({ ctx }) => {
    return ctx.prisma.post.findMany({
      orderBy: { createdAt: 'desc' },
    });
  }),
  create: protectedProcedure
    .input(z.object({ name: z.string() }))
    .mutation(({ ctx, input }) => {
      return ctx.prisma.post.create({
        data: {
          name: input.name,
          createdById: ctx.session.user.id,
        },
      });
    }),
});
`,
    },
    {
      file: 'src/server/auth.ts',
      text: `
export const authOptions: NextAuthOptions = {
  callbacks: {
    session: ({ session, user }) => ({
      ...session,
      user: { ...session.user, id: user.id },
    }),
  },
  adapter: PrismaAdapter(prisma),
  providers: [
    DiscordProvider({
      clientId: env.DISCORD_CLIENT_ID,
      clientSecret: env.DISCORD_CLIENT_SECRET,
    }),
  ],
};
`,
    },
  ];
  const usage = findUsage(schema, files, { prismaModels });
  const postUsages = usage.filter(u => u.table === 'Post');
  assert.ok(postUsages.length >= 2);
  assert.ok(postUsages.some(u => u.op === 'read'));
  assert.ok(postUsages.some(u => u.op === 'write'));
});

test('usage: Supabase app sample', () => {
  const schema = makeSchema([
    { name: 'profiles' },
    { name: 'posts' },
    { name: 'comments' },
  ]);
  const files = [
    {
      file: 'src/lib/posts.ts',
      text: `
export async function getPosts(supabase: SupabaseClient) {
  const { data } = await supabase
    .from('posts')
    .select('*, profiles(*)')
    .order('created_at', { ascending: false });
  return data;
}

export async function createPost(supabase: SupabaseClient, post: Post) {
  const { data } = await supabase
    .from('posts')
    .insert(post)
    .select()
    .single();
  return data;
}
`,
    },
    {
      file: 'src/lib/profile.ts',
      text: `
export async function getProfile(supabase: SupabaseClient, userId: string) {
  const { data } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', userId)
    .single();
  return data;
}
`,
    },
  ];
  const usage = findUsage(schema, files);
  const postUsages = usage.filter(u => u.table === 'posts');
  assert.ok(postUsages.length >= 2);
  assert.ok(postUsages.some(u => u.op === 'read'));
  assert.ok(postUsages.some(u => u.op === 'write'));

  const profileUsages = usage.filter(u => u.table === 'profiles');
  assert.ok(profileUsages.length >= 1);
});

test('usage: D1 worker sample', () => {
  const schema = makeSchema([
    { name: 'users' },
    { name: 'posts' },
  ]);
  const drizzleTables = new Map([
    ['users', 'users'],
    ['posts', 'posts'],
  ]);
  const files = [
    {
      file: 'src/index.ts',
      text: `
import { drizzle } from 'drizzle-orm/d1';
import { users, posts } from './db/schema';

export default {
  async fetch(request: Request, env: Env) {
    const db = drizzle(env.DB);
    
    const allUsers = await db.select().from(users);
    
    const newPost = await db.insert(posts).values({
      title: 'Hello',
      authorId: 1,
    });
    
    return Response.json({ allUsers, newPost });
  },
};
`,
    },
  ];
  const usage = findUsage(schema, files, { drizzleTables });
  assert.ok(usage.some(u => u.table === 'users' && u.op === 'read'));
  assert.ok(usage.some(u => u.table === 'posts' && u.op === 'write'));
});

test('usage: Vue SFC with Supabase', () => {
  const schema = makeSchema([{ name: 'tasks' }]);
  const files = [{
    file: 'src/components/TaskList.vue',
    text: `
<script setup>
const { data: tasks } = await supabase.from('tasks').select('*');
</script>

<template>
  <div v-for="task in tasks" :key="task.id">{{ task.title }}</div>
</template>
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 1);
  assert.equal(usage[0].table, 'tasks');
});

test('usage: performance with many files', () => {
  const schema = makeSchema([{ name: 'users' }, { name: 'orders' }, { name: 'products' }]);
  const files = [];
  for (let i = 0; i < 500; i++) {
    files.push({
      file: `src/file${i}.ts`,
      text: `
import { db } from './db';
export async function handler${i}() {
  const users = await db.query("SELECT * FROM users WHERE id = \${i}");
  const orders = await db.query("SELECT * FROM orders JOIN users ON orders.user_id = users.id");
  return { users, orders };
}
`,
    });
  }
  const start = Date.now();
  const usage = findUsage(schema, files);
  const elapsed = Date.now() - start;
  assert.ok(elapsed < 5000, `Expected < 5s, got ${elapsed}ms`);
  assert.ok(usage.length > 0);
});

test('usage: empty files array', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const usage = findUsage(schema, []);
  assert.equal(usage.length, 0);
});

test('usage: file with no database code', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/utils.ts',
    text: `
export function formatDate(date: Date): string {
  return date.toISOString();
}

export function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
`,
  }];
  const usage = findUsage(schema, files);
  assert.equal(usage.length, 0);
});

test('usage: UPSERT with ON CONFLICT', () => {
  const schema = makeSchema([{ name: 'users' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
await db.query(\`INSERT INTO users (id, name) VALUES ($1, $2)
  ON CONFLICT (id) DO UPDATE SET name = $2\`);
`,
  }];
  const usage = findUsage(schema, files);
  assert.ok(usage.length >= 1);
  assert.equal(usage[0].table, 'users');
});

test('usage: CTE (WITH) query', () => {
  const schema = makeSchema([{ name: 'users' }, { name: 'orders' }]);
  const files = [{
    file: 'src/app.ts',
    text: `
const rows = await db.query(\`
  WITH active_users AS (SELECT id FROM users WHERE active = true)
  SELECT * FROM orders WHERE user_id IN (SELECT id FROM active_users)
\`);
`,
  }];
  const usage = findUsage(schema, files);
  const tables = usage.map(u => u.table).sort();
  assert.ok(tables.includes('users'));
  assert.ok(tables.includes('orders'));
});
