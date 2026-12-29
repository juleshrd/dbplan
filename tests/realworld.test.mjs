// Real-world shape tests: small Prisma and Drizzle projects through
// scan.mjs, with exact usage. These failed before scan.mjs passed the ORM
// name maps to findUsage (usage came back empty for Prisma and Drizzle
// projects), and they pin the import-alias rules: an imported name counts,
// a local variable that merely has a table's name does not.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPTS = join(REPO, 'skills', 'dbplan', 'scripts');

function run(script, args) {
  return spawnSync(process.execPath, [join(SCRIPTS, script), ...args], {
    encoding: 'utf-8',
    timeout: 120000,
  });
}

function newDir(t, prefix = 'dbplan realworld ') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf-8'));
}

function scan(t, dir) {
  const r = run('scan.mjs', [dir]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return readJson(join(dir, 'dbplan/.cache/schema.json'));
}

// ---------------------------------------------------------------------------
// Prisma
// ---------------------------------------------------------------------------

const PRISMA_SCHEMA = `datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

generator client {
  provider = "prisma-client-js"
}

model User {
  id    Int    @id
  email String
  posts Post[]
}

model Post {
  id       Int    @id
  title    String
  authorId Int
  author   User   @relation(fields: [authorId], references: [id])
}
`;

function makePrismaProject(t) {
  const dir = newDir(t);
  mkdirSync(join(dir, 'prisma'), { recursive: true });
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'prisma/schema.prisma'), PRISMA_SCHEMA);
  writeFileSync(
    join(dir, 'src/app.ts'),
    `import { PrismaClient } from '@prisma/client';
import { hashSync } from 'bcryptjs';

const prisma = new PrismaClient();

export async function listUsers() {
  const users = await prisma.user.findMany({ include: { posts: true } });
  return users;
}

export async function createPost(title: string) {
  return prisma.post.create({ data: { title, authorId: 1 } });
}

export function hashPassword(pw: string) {
  return hashSync(pw, 10);
}
`
  );
  return dir;
}

test('realworld: Prisma project through scan.mjs has exact usage', (t) => {
  const dir = makePrismaProject(t);
  const schema = scan(t, dir);
  assert.deepEqual(schema.tables.map((x) => x.id), ['User', 'Post']);
  // exact usage: user read, post read through the nested include, post write
  const usage = schema.usage.map((u) => ({ table: u.table, file: u.file, op: u.op, how: u.how }));
  assert.deepEqual(usage, [
    { table: 'User', file: 'src/app.ts', op: 'read', how: 'prisma' },
    { table: 'Post', file: 'src/app.ts', op: 'read', how: 'prisma' },
    { table: 'Post', file: 'src/app.ts', op: 'write', how: 'prisma' },
  ]);
  // the code imports bcryptjs: passwords are hashed
  assert.deepEqual(schema.codeHints, { hashesPasswords: true, authLibrary: false });
});

// ---------------------------------------------------------------------------
// Drizzle
// ---------------------------------------------------------------------------

const DRIZZLE_SCHEMA = `import { relations } from 'drizzle-orm';
import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';

export const users = sqliteTable('users', {
  id: integer('id').primaryKey(),
  email: text('email').notNull(),
});

export const posts = sqliteTable('posts', {
  id: integer('id').primaryKey(),
  userId: integer('user_id').notNull().references(() => users.id),
  title: text('title'),
});

export const usersRelations = relations(users, ({ many }) => ({
  posts: many(posts),
}));

export const postsRelations = relations(posts, ({ one }) => ({
  author: one(users, { fields: [posts.userId], references: [users.id] }),
}));
`;

function makeDrizzleProject(t) {
  const dir = newDir(t);
  mkdirSync(join(dir, 'drizzle'), { recursive: true });
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'drizzle/schema.ts'), DRIZZLE_SCHEMA);
  writeFileSync(
    join(dir, 'src/app.ts'),
    `import { db } from './db';
import { users as usersTable, posts } from '../drizzle/schema';
import * as schema from '../drizzle/schema';

export async function list() {
  const all = await db.select().from(usersTable);
  const withAuthor = await db.query.posts.findMany({ with: { author: true } });
  return { all, withAuthor };
}

export async function remove() {
  await db.delete(schema.users);
  await db.insert(posts).values({ userId: 1, title: 'x' });
}
`
  );
  // a local variable that has a table's name but is not the import
  writeFileSync(
    join(dir, 'src/local.ts'),
    `export async function local() {
  const users = [{ id: 1 }];
  return db.select().from(users);
}
`
  );
  return dir;
}

test('realworld: Drizzle project through scan.mjs has exact usage', (t) => {
  const dir = makeDrizzleProject(t);
  const schema = scan(t, dir);
  assert.deepEqual(schema.tables.map((x) => x.id), ['users', 'posts']);
  const usage = schema.usage.map((u) => ({ table: u.table, file: u.file, op: u.op, how: u.how }));
  // entries are grouped by pattern, not by line: the alias read, the insert,
  // the namespace delete, then the db.query read (whose with: { author: true }
  // also reads users, deduplicated into the first entry)
  assert.deepEqual(usage, [
    { table: 'users', file: 'src/app.ts', op: 'read', how: 'drizzle' },
    { table: 'posts', file: 'src/app.ts', op: 'write', how: 'drizzle' },
    { table: 'users', file: 'src/app.ts', op: 'delete', how: 'drizzle' },
    { table: 'posts', file: 'src/app.ts', op: 'read', how: 'drizzle' },
  ]);
  // src/local.ts uses a local variable named users: no usage from it
  assert.ok(!schema.usage.some((u) => u.file === 'src/local.ts'));
  // no hashing library and no auth library in this project
  assert.deepEqual(schema.codeHints, { hashesPasswords: false, authLibrary: false });
});

test('realworld: auth library import sets the code hints', (t) => {
  const dir = makeDrizzleProject(t);
  writeFileSync(
    join(dir, 'src/auth.ts'),
    `import { betterAuth } from 'better-auth';
export const auth = betterAuth({});
`
  );
  const schema = scan(t, dir);
  assert.deepEqual(schema.codeHints, { hashesPasswords: true, authLibrary: true });
});
