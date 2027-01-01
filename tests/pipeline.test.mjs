// End-to-end tests for the dbplan scripts: scan, describe, build, recent,
// live, open, status on small temporary projects (Supabase SQL, Prisma,
// Drizzle + SQLite), in folders with spaces, with hostile names, git facts,
// and rebuilds that keep the AI's notes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { detectEngine } from '../skills/dbplan/scripts/build.mjs';
import { maskSecrets } from '../skills/dbplan/scripts/describe.mjs';
import { readEnvFile, redactForPrint } from '../skills/dbplan/scripts/live.mjs';
import { detectCodeHints, scanSchema } from '../skills/dbplan/scripts/scan.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPTS = join(REPO, 'skills', 'dbplan', 'scripts');
const ASSETS = join(REPO, 'skills', 'dbplan', 'assets');

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function run(script, args, opts = {}) {
  return spawnSync(process.execPath, [join(SCRIPTS, script), ...args], {
    encoding: 'utf-8',
    timeout: 120000,
    ...opts,
  });
}

function out(r) {
  return (r.stdout || '') + (r.stderr || '');
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf-8'));
}

function newDir(t, prefix = 'dbplan pipe test ') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A minimal environment for the scripts: no engine markers (VIBE_*, CODEX_*,
// CLAUDECODE), but the variables a Windows process needs to start at all.
function cleanEnv() {
  const env = { PATH: process.env.PATH || process.env.Path || '' };
  for (const k of ['HOME', 'USERPROFILE', 'SYSTEMROOT', 'TEMP', 'TMP']) {
    if (process.env[k]) env[k] = process.env[k];
  }
  return env;
}

// The live tests below create a real SQLite file through the sqlite3
// command-line tool. When it is not installed (minimal Windows machines),
// those tests skip with this reason instead of failing.
const HAS_SQLITE3 = (() => {
  try {
    execFileSync('sqlite3', ['--version'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
})();
const NO_SQLITE3 = !HAS_SQLITE3 && 'the sqlite3 command-line tool is not installed';

const SUPABASE_SQL = `create table customers (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  created_at timestamptz not null default now()
);
comment on table customers is 'People </script><img src=x onerror=alert(1)> and $& stuff';
create table "odd</script><img onerror=y>" (
  id uuid primary key,
  note text
);
create table orders (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references customers(id) on delete cascade,
  total_cents integer not null default 0,
  status text not null default 'pending',
  created_at timestamptz not null default now()
);
create table order_items (
  order_id uuid not null references orders(id) on delete cascade,
  product_id uuid not null,
  quantity integer not null,
  primary key (order_id, product_id)
);
alter table orders enable row level security;
create policy "read own orders" on orders for select using (true);
`;

const CHECKOUT_TS = `import { createClient } from '@supabase/supabase-js';
const supabase = createClient(process.env.URL, process.env.KEY);
const password = "hunter2";
export async function checkout(customerId: string) {
  const { data } = await supabase.from('orders').insert({ customer_id: customerId, total_cents: 100 });
  const { data: c } = await supabase.from('customers').select('*');
  return data;
}
`;

function makeSupabaseProject(t) {
  const dir = newDir(t);
  mkdirSync(join(dir, 'supabase/migrations'), { recursive: true });
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'supabase/migrations/001_init.sql'), SUPABASE_SQL);
  writeFileSync(join(dir, 'src/checkout.ts'), CHECKOUT_TS);
  return dir;
}

const PRISMA_SCHEMA = `datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

generator client {
  provider = "prisma-client-js"
}

model Customer {
  id     String  @id @default(uuid())
  email  String  @unique
  orders Order[]
}

model Order {
  id         String   @id @default(uuid())
  customer   Customer @relation(fields: [customerId], references: [id])
  customerId String
  total      Int      @default(0)
}
`;

function makePrismaProject(t) {
  const dir = newDir(t);
  mkdirSync(join(dir, 'prisma'), { recursive: true });
  writeFileSync(join(dir, 'prisma/schema.prisma'), PRISMA_SCHEMA);
  return dir;
}

const DRIZZLE_SCHEMA = `import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';

export const users = sqliteTable('users', {
  id: integer('id').primaryKey(),
  email: text('email').notNull(),
});

export const posts = sqliteTable('posts', {
  id: integer('id').primaryKey(),
  userId: integer('user_id').notNull().references(() => users.id),
  title: text('title'),
});
`;

function makeDrizzleProject(t) {
  const dir = newDir(t);
  mkdirSync(join(dir, 'drizzle'), { recursive: true });
  writeFileSync(join(dir, 'drizzle/schema.ts'), DRIZZLE_SCHEMA);
  return dir;
}

function git(cwd, args, env = {}) {
  return execFileSync('git', args, { cwd, encoding: 'utf-8', env: { ...process.env, ...env } });
}

// ---------------------------------------------------------------------------
// small units of script logic
// ---------------------------------------------------------------------------

test('detectEngine: environment markers, most specific first', () => {
  assert.equal(detectEngine({}), null);
  assert.equal(detectEngine({ CLAUDECODE: '1' }), 'claude');
  assert.equal(detectEngine({ CODEX_SANDBOX: '1' }), 'codex');
  assert.equal(detectEngine({ VIBE_SESSION: '1' }), 'vibe');
  // Vibe also sets CLAUDECODE for compatibility; vibe must win
  assert.equal(detectEngine({ CLAUDECODE: '1', VIBE_SESSION: '1' }), 'vibe');
});

test('maskSecrets: passwords, connection strings and bearer tokens are masked', () => {
  assert.equal(maskSecrets('const password = "hunter2";'), 'const password = "***";');
  assert.equal(maskSecrets('postgres://user:pw@host/db'), '***');
  assert.equal(maskSecrets('Authorization: Bearer abcdef123456'), 'Authorization: Bearer ***');
  assert.equal(maskSecrets('const x = 1;'), 'const x = 1;');
});

test('redactForPrint: only host and database, never user or password', () => {
  assert.equal(redactForPrint('postgres://user:pw@db.example.com:5432/mydb'), 'postgres://db.example.com:5432/mydb');
  assert.equal(redactForPrint('/tmp/x.db'), 'a SQLite file');
  assert.equal(redactForPrint('sqlite:/tmp/x.db'), 'a SQLite file');
});

test('readEnvFile: reads KEY=VALUE without printing anything', (t) => {
  const dir = newDir(t);
  const p = join(dir, '.env');
  writeFileSync(p, '# comment\nDATABASE_URL="postgres://u:p@h/d"\nOTHER=1\n');
  assert.equal(readEnvFile(p, 'DATABASE_URL'), 'postgres://u:p@h/d');
  assert.equal(readEnvFile(p, 'MISSING'), null);
  assert.equal(readEnvFile(join(dir, 'nope'), 'DATABASE_URL'), null);
});

// ---------------------------------------------------------------------------
// scan
// ---------------------------------------------------------------------------

test('scan: supabase project in a folder with a space, exact table lines', (t) => {
  const dir = makeSupabaseProject(t);
  const r = run('scan.mjs', [dir]);
  assert.equal(r.status, 0, out(r));
  assert.ok(r.stdout.includes('Schema: postgres, 4 tables, 0 views, 0 enums, 0 functions, 2 usage entries in 1 code file'), r.stdout);
  assert.ok(r.stdout.includes('  supabase/migrations/001_init.sql (sql)'), r.stdout);
  assert.ok(r.stdout.includes('  customers: 3 columns, used in 1 file'), r.stdout);
  assert.ok(r.stdout.includes('  orders: 5 columns, → customers, used in 1 file'), r.stdout);
  assert.ok(r.stdout.includes('  order_items: 3 columns, → orders, not used in code'), r.stdout);
  assert.ok(r.stdout.includes('NEXT:'), r.stdout);
  assert.equal(readFileSync(join(dir, 'dbplan/.gitignore'), 'utf-8'), '*\n');
  const schema = readJson(join(dir, 'dbplan/.cache/schema.json'));
  assert.deepEqual(schema.tables.map((x) => x.id), ['customers', 'odd</script><img onerror=y>', 'orders', 'order_items']);
  assert.equal(schema.tables[0].comment, 'People </script><img src=x onerror=alert(1)> and $& stuff');
});

test('scan: no schema found lists the places looked at and exits 1', (t) => {
  const dir = newDir(t);
  writeFileSync(join(dir, 'README.md'), 'nothing here\n');
  const r = run('scan.mjs', [dir]);
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes('No database schema found'), r.stderr);
  assert.ok(r.stderr.includes('Looked at:'), r.stderr);
  assert.ok(r.stderr.includes('supabase/migrations/*.sql'), r.stderr);
  assert.ok(r.stderr.includes('prisma/schema.prisma'), r.stderr);
  assert.equal(existsSync(join(dir, 'dbplan/.cache/schema.json')), false);
});

test('scan: works when started from another folder', (t) => {
  const dir = makeSupabaseProject(t);
  const r = run('scan.mjs', [dir], { cwd: tmpdir() });
  assert.equal(r.status, 0, out(r));
  assert.equal(existsSync(join(dir, 'dbplan/.cache/schema.json')), true);
});

test('scan: works through a symlinked root', { skip: process.platform === 'win32' && 'creating a directory symlink needs extra privileges on Windows' }, (t) => {
  const dir = makeSupabaseProject(t);
  const link = join(newDir(t), 'link to proj');
  symlinkSync(dir, link, 'dir');
  const r = run('scan.mjs', [link]);
  assert.equal(r.status, 0, out(r));
  assert.equal(existsSync(join(dir, 'dbplan/.cache/schema.json')), true);
});

test('scan: unknown option exits 1 with a plain message', (t) => {
  const dir = makeSupabaseProject(t);
  const r = run('scan.mjs', [dir, '--bogus']);
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes('Unknown option --bogus'), r.stderr);
  assert.ok(!r.stderr.includes('\n    at '), 'no stack trace');
});

test('scan: prisma project reads models with their case', (t) => {
  const dir = makePrismaProject(t);
  const r = run('scan.mjs', [dir]);
  assert.equal(r.status, 0, out(r));
  const schema = readJson(join(dir, 'dbplan/.cache/schema.json'));
  assert.equal(schema.dialect, 'postgres');
  assert.deepEqual(schema.tables.map((x) => x.id), ['Customer', 'Order']);
  const order = schema.tables.find((x) => x.id === 'Order');
  assert.deepEqual(order.foreignKeys[0].columns, ['customerId']);
  assert.equal(order.foreignKeys[0].refTable, 'Customer');
});

test('scan: drizzle + sqlite project reads tables and the reference', (t) => {
  const dir = makeDrizzleProject(t);
  const r = run('scan.mjs', [dir]);
  assert.equal(r.status, 0, out(r));
  const schema = readJson(join(dir, 'dbplan/.cache/schema.json'));
  assert.equal(schema.dialect, 'sqlite');
  assert.deepEqual(schema.tables.map((x) => x.id), ['users', 'posts']);
  const posts = schema.tables.find((x) => x.id === 'posts');
  assert.equal(posts.foreignKeys[0].refTable, 'users');
  assert.deepEqual(posts.foreignKeys[0].columns, ['user_id']);
});

test('scan: shares successful Drizzle and code reads with a custom reader', (t) => {
  const dir = newDir(t);
  const texts = new Map([
    ['drizzle/schema.ts', DRIZZLE_SCHEMA],
    ['src/app.ts', "import { users } from '../drizzle/schema';\ndb.select().from(users);\n"],
  ]);
  const reads = new Map();
  const { schema, codeFiles } = scanSchema(dir, {
    files: [...texts.keys()],
    readText: (file) => {
      reads.set(file, (reads.get(file) || 0) + 1);
      return texts.get(file);
    },
  });
  assert.equal(reads.get('drizzle/schema.ts'), 1);
  assert.equal(reads.get('src/app.ts'), 1);
  assert.equal(codeFiles, 2);
  assert.ok(schema.usage.some((u) => u.table === 'users' && u.how === 'drizzle'));
});

test('scan: custom reader rejections and the code byte limit are preserved', (t) => {
  const dir = newDir(t);
  const large = 'é'.repeat(1024 * 1024);
  const texts = new Map([
    ['drizzle/schema.ts', DRIZZLE_SCHEMA],
    ['src/exact.ts', 'x'.repeat(1024 * 1024)],
    ['src/large.ts', large],
  ]);
  const reads = new Map();
  const { schema, codeFiles } = scanSchema(dir, {
    files: [...texts.keys(), 'src/missing.ts'],
    readText: (file) => {
      reads.set(file, (reads.get(file) || 0) + 1);
      return texts.get(file);
    },
  });
  assert.equal(codeFiles, 2, 'exactly 1 MiB is accepted');
  assert.equal(schema.tables.length, 2);
  assert.equal(reads.get('src/exact.ts'), 1);
  assert.equal(reads.get('src/missing.ts'), 2, 'failed reads are not memoized');
  assert.equal(schema.codeHints.hashesPasswords, false);
  assert.equal(schema.codeHints.authLibrary, false);
});

test('detectCodeHints: stops only when both final booleans are true', () => {
  let reads = 0;
  const file = (text) => ({
    get text() {
      reads++;
      return text;
    },
  });
  const unused = () => ({
    get text() {
      throw new Error('hint scan did not stop');
    },
  });

  assert.deepEqual(detectCodeHints([
    file("import auth from 'lucia';"),
    file("import bcrypt from 'bcrypt';"),
    unused(),
  ]), { hashesPasswords: true, authLibrary: true });
  assert.equal(reads, 2, 'auth alone must not stop the scan');

  reads = 0;
  assert.deepEqual(detectCodeHints([
    file("import auth from 'better-auth';"),
    unused(),
  ]), { hashesPasswords: true, authLibrary: true });
  assert.equal(reads, 1, 'two final true results stop the scan');
});

// ---------------------------------------------------------------------------
// describe
// ---------------------------------------------------------------------------

test('describe: creates notes.json with areas covering each table once, and a worksheet', (t) => {
  const dir = makeSupabaseProject(t);
  assert.equal(run('scan.mjs', [dir]).status, 0);
  const r = run('describe.mjs', [dir]);
  assert.equal(r.status, 0, out(r));
  assert.ok(r.stdout.includes('notes.json: created with'), r.stdout);
  const notes = readJson(join(dir, 'dbplan/notes.json'));
  const inAreas = notes.areas.flatMap((a) => a.tables);
  assert.deepEqual([...inAreas].sort(), ['customers', 'odd</script><img onerror=y>', 'order_items', 'orders']);
  assert.equal(new Set(inAreas).size, inAreas.length, 'each table in exactly one area');
  assert.equal(notes.tables.orders.name, 'Orders');
  assert.equal(notes.tables.order_items.name, 'Order items');
  assert.equal(notes.tables.orders.summary, '');
  const ws = readFileSync(join(dir, 'dbplan/.cache/worksheet.md'), 'utf-8');
  assert.ok(ws.includes('## orders'), ws);
  assert.ok(ws.includes('- total_cents: integer (not null, default 0)'), ws);
  assert.ok(ws.includes('Already described by default: id, customer_id, created_at'), ws);
  assert.ok(!ws.includes('- created_at:'), 'obvious columns are left out');
  assert.ok(ws.includes('Links out: customer_id → customers.id'), ws);
  assert.ok(ws.includes('src/checkout.ts:5 (write, supabase)'), ws);
});

test('describe: keeps what the AI wrote, adds new tables, drops removed ones', (t) => {
  const dir = makeSupabaseProject(t);
  run('scan.mjs', [dir]);
  run('describe.mjs', [dir]);
  // the AI edits notes.json
  const notesPath = join(dir, 'dbplan/notes.json');
  const notes = readJson(notesPath);
  notes.tables.customers.summary = 'People who buy.';
  notes.tables.customers.columns.email = 'Their email address';
  notes.customKey = 'keep me';
  writeFileSync(notesPath, JSON.stringify(notes, null, 2));
  // the schema gains a table and loses one
  writeFileSync(
    join(dir, 'supabase/migrations/001_init.sql'),
    SUPABASE_SQL.replace(/create table "odd<\/script><img onerror=y>" \([\s\S]*?\);\n/, '') + '\ncreate table refunds (id uuid primary key, amount integer);\n'
  );
  assert.equal(run('scan.mjs', [dir]).status, 0);
  const r = run('describe.mjs', [dir]);
  assert.equal(r.status, 0, out(r));
  assert.ok(r.stdout.includes('kept everything you wrote'), r.stdout);
  assert.ok(r.stdout.includes('added 1 table'), r.stdout);
  assert.ok(r.stdout.includes('dropped removed table odd</script><img onerror=y>'), r.stdout);
  const after = readJson(notesPath);
  assert.equal(after.tables.customers.summary, 'People who buy.');
  assert.equal(after.tables.customers.columns.email, 'Their email address');
  assert.equal(after.customKey, 'keep me');
  assert.equal(after.tables.refunds.name, 'Refunds');
  assert.equal(after.tables.refunds.summary, '');
  assert.equal(after.tables['odd</script><img onerror=y>'], undefined);
});

test('describe: without a scan it exits 1 with a plain message', (t) => {
  const dir = newDir(t);
  const r = run('describe.mjs', [dir]);
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes('No schema yet. Run scan first'), r.stderr);
  assert.ok(!r.stderr.includes('\n    at '), 'no stack trace');
});

// ---------------------------------------------------------------------------
// build
// ---------------------------------------------------------------------------

test('build: works without notes.json, labels made from names', (t) => {
  const dir = makeSupabaseProject(t);
  run('scan.mjs', [dir]);
  const r = run('build.mjs', [dir], { env: cleanEnv() });
  assert.equal(r.status, 0, out(r));
  assert.ok(r.stdout.includes('Map built: 4 tables, postgres.'), r.stdout);
  assert.ok(r.stdout.includes('Coverage: 0/4 tables described'), r.stdout);
  assert.ok(r.stdout.includes('NEXT:'), r.stdout);
  const plan = readJson(join(dir, 'dbplan/plan.json'));
  assert.equal(plan.tables.find((x) => x.id === 'order_items').label, 'Order items');
  assert.equal(plan.meta.engine, null);
  assert.equal(plan.meta.project, dirname(dir) === dir ? '' : plan.meta.project); // project set below
  assert.ok(plan.meta.project.length > 0);
  assert.equal(existsSync(join(dir, 'dbplan/index.html')), true);
  assert.equal(existsSync(join(dir, 'dbplan/.cache/previous.json')), true);
});

test('build: NEXT names the columns still without a description', (t) => {
  const dir = makeSupabaseProject(t);
  run('scan.mjs', [dir]);
  const r = run('build.mjs', [dir], { env: cleanEnv() });
  assert.equal(r.status, 0, out(r));
  // 13 columns in total. id, created_at and the plain foreign key
  // orders.customer_id are obvious and get default text, so 6 count as
  // described; the other 7 still need AI text.
  assert.ok(r.stdout.includes('Coverage: 0/4 tables described, 6/13 columns described.'), r.stdout);
  assert.ok(
    r.stdout.includes('Describe 7 more columns (list: dbplan/.cache/worksheet.md after running describe.mjs)'),
    r.stdout
  );
  const plan = readJson(join(dir, 'dbplan/plan.json'));
  assert.deepEqual(plan.coverage.columns, { described: 6, total: 13 });
  // Once the AI has written text for the remaining columns, the line is gone.
  assert.equal(run('describe.mjs', [dir]).status, 0);
  const notesPath = join(dir, 'dbplan/notes.json');
  const notes = readJson(notesPath);
  notes.tables.customers.columns.email = 'Their email address';
  notes.tables['odd</script><img onerror=y>'].columns.note = 'A free-form note';
  notes.tables.orders.columns.total_cents = 'The order total in cents';
  notes.tables.orders.columns.status = 'Where the order is in its lifecycle';
  notes.tables.order_items.columns.order_id = 'The order this line belongs to';
  notes.tables.order_items.columns.product_id = 'The product being bought';
  notes.tables.order_items.columns.quantity = 'How many units';
  writeFileSync(notesPath, JSON.stringify(notes, null, 2));
  const r2 = run('build.mjs', [dir], { env: cleanEnv() });
  assert.equal(r2.status, 0, out(r2));
  assert.ok(r2.stdout.includes('13/13 columns described'), r2.stdout);
  assert.ok(!r2.stdout.includes('more columns'), r2.stdout);
});

test('build: validation problems are marked ✗ and ! and the build still runs', (t) => {
  const dir = makeSupabaseProject(t);
  run('scan.mjs', [dir]);
  writeFileSync(
    join(dir, 'dbplan/notes.json'),
    JSON.stringify({
      areas: [
        { id: 'sales', name: 'Sales', tables: ['orders'] },
        { id: 'ops', name: 'Ops', tables: ['orders'] },
      ],
      tables: {
        orderss: { name: 'Nope', summary: '', columns: {} },
        orders: { name: 'Orders', summary: '', columns: { total_cent: 'y' } },
      },
    })
  );
  const r = run('build.mjs', [dir], { env: cleanEnv() });
  assert.equal(r.status, 0, out(r));
  assert.ok(r.stdout.includes('✗ notes.json: table "orders" is in two areas: "sales" and "ops".'), r.stdout);
  assert.ok(r.stdout.includes('! notes.json: table "orderss" is not in the schema; did you mean "orders"?'), r.stdout);
  assert.ok(r.stdout.includes('! notes.json: "orders" has no column "total_cent"; did you mean "total_cents"?'), r.stdout);
  assert.equal(existsSync(join(dir, 'dbplan/plan.json')), true);
});

test('build: prints health by severity with one line each for high', (t) => {
  const dir = makeSupabaseProject(t);
  run('scan.mjs', [dir]);
  const r = run('build.mjs', [dir], { env: cleanEnv() });
  assert.equal(r.status, 0, out(r));
  assert.ok(/Health: \d+ high, \d+ medium, \d+ low\./.test(r.stdout), r.stdout);
  assert.ok(r.stdout.includes('  HIGH rls-off customers: '), r.stdout);
});

test('build: index.html escapes hostile names and keeps $ sequences literal', (t) => {
  const dir = makeSupabaseProject(t);
  run('scan.mjs', [dir]);
  const r = run('build.mjs', [dir], { env: cleanEnv() });
  assert.equal(r.status, 0, out(r));
  const html = readFileSync(join(dir, 'dbplan/index.html'), 'utf-8');
  assert.ok(!html.includes('</script><img'), 'no raw hostile markup');
  assert.ok(html.includes('\\u003c/script'), 'escaped < in plan data');
  assert.ok(html.includes('$& stuff'), '$& survives the replacement');
  assert.ok(/script-src 'sha256-[A-Za-z0-9+/=]+' 'sha256-[A-Za-z0-9+/=]+'/.test(html), 'CSP hashes');
  assert.ok(html.includes("default-src 'none'"), 'CSP default-src');
  assert.ok(html.includes("connect-src 'self'"), 'CSP connect-src');
  assert.equal((html.match(/data:font\/woff2;base64,/g) || []).length, 3, 'three fonts inlined');
  // the embedded plan is still valid JSON
  const m = html.match(/<script type="application\/json" id="plan">([\s\S]*?)<\/script>/);
  assert.ok(m, 'plan script element');
  const plan = JSON.parse(m[1]);
  assert.equal(plan.tables.length, 4);
  assert.equal(plan.tables[0].comment, 'People </script><img src=x onerror=alert(1)> and $& stuff');
});

test('build: a rebuild keeps the AI notes and reflects them in the plan', (t) => {
  const dir = makeSupabaseProject(t);
  run('scan.mjs', [dir]);
  run('describe.mjs', [dir]);
  const notesPath = join(dir, 'dbplan/notes.json');
  const notes = readJson(notesPath);
  notes.tables.customers.summary = 'People who buy coffee.';
  notes.tables.customers.name = 'Coffee drinkers';
  notes.project.name = 'Brewline';
  writeFileSync(notesPath, JSON.stringify(notes, null, 2) + '\n');
  const before = readFileSync(notesPath, 'utf-8');
  const r = run('build.mjs', [dir], { env: cleanEnv() });
  assert.equal(r.status, 0, out(r));
  assert.equal(readFileSync(notesPath, 'utf-8'), before, 'notes.json untouched by build');
  const plan = readJson(join(dir, 'dbplan/plan.json'));
  const customers = plan.tables.find((x) => x.id === 'customers');
  assert.equal(customers.summary, 'People who buy coffee.');
  assert.equal(customers.label, 'Coffee drinkers');
  assert.equal(plan.meta.project, 'Brewline');
  assert.deepEqual(plan.coverage.tables, { described: 1, total: 4 });
  // and a second rebuild still keeps them
  const r2 = run('build.mjs', [dir], { env: cleanEnv() });
  assert.equal(r2.status, 0, out(r2));
  assert.equal(readFileSync(notesPath, 'utf-8'), before);
});

test('build: changes persist across rebuilds and previous.json advances on real changes', (t) => {
  const dir = makeSupabaseProject(t);
  run('scan.mjs', [dir]);
  const env = cleanEnv();
  assert.equal(run('build.mjs', [dir], { env }).status, 0);
  // no change yet: no changes, and a rebuild keeps it that way
  let plan = readJson(join(dir, 'dbplan/plan.json'));
  assert.deepEqual(plan.changes, []);
  assert.equal(run('build.mjs', [dir], { env }).status, 0);
  plan = readJson(join(dir, 'dbplan/plan.json'));
  assert.deepEqual(plan.changes, []);
  // real schema change
  writeFileSync(
    join(dir, 'supabase/migrations/001_init.sql'),
    readFileSync(join(dir, 'supabase/migrations/001_init.sql'), 'utf-8') + '\nalter table orders add column refunded_at timestamptz;\n'
  );
  assert.equal(run('scan.mjs', [dir]).status, 0);
  const r = run('build.mjs', [dir], { env });
  assert.equal(r.status, 0, out(r));
  assert.ok(r.stdout.includes('Changes since the previous map: 1.'), r.stdout);
  assert.ok(r.stdout.includes('  orders: changed (Added column refunded_at)'), r.stdout);
  plan = readJson(join(dir, 'dbplan/plan.json'));
  assert.deepEqual(plan.changes, [{ table: 'orders', change: 'changed', details: ['Added column refunded_at'] }]);
  // previous.json advanced to the new schema
  const previous = readJson(join(dir, 'dbplan/.cache/previous.json'));
  assert.ok(previous.tables.find((x) => x.id === 'orders').columns.some((c) => c.name === 'refunded_at'));
  // a rebuild does not erase the changes
  const r2 = run('build.mjs', [dir], { env });
  assert.equal(r2.status, 0, out(r2));
  assert.ok(r2.stdout.includes('Changes since the previous map: 1.'), r2.stdout);
  plan = readJson(join(dir, 'dbplan/plan.json'));
  assert.deepEqual(plan.changes, [{ table: 'orders', change: 'changed', details: ['Added column refunded_at'] }]);
});

test('build: engine from --engine, from the environment, and invalid values', (t) => {
  const dir = makeSupabaseProject(t);
  run('scan.mjs', [dir]);
  const clean = cleanEnv();
  let r = run('build.mjs', [dir, '--engine', 'codex'], { env: clean });
  assert.equal(r.status, 0, out(r));
  assert.equal(readJson(join(dir, 'dbplan/plan.json')).meta.engine, 'codex');
  r = run('build.mjs', [dir], { env: { ...clean, CLAUDECODE: '1' } });
  assert.equal(readJson(join(dir, 'dbplan/plan.json')).meta.engine, 'claude');
  r = run('build.mjs', [dir], { env: { ...clean, VIBE_SESSION: '1' } });
  assert.equal(readJson(join(dir, 'dbplan/plan.json')).meta.engine, 'vibe');
  r = run('build.mjs', [dir, '--engine', 'bogus'], { env: clean });
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes('Unknown engine "bogus"'), r.stderr);
  assert.ok(!r.stderr.includes('\n    at '), 'no stack trace');
});

test('build: --refresh re-scans and summarizes', (t) => {
  const dir = makeSupabaseProject(t);
  const env = cleanEnv();
  const r = run('build.mjs', [dir, '--refresh'], { env });
  assert.equal(r.status, 0, out(r));
  assert.ok(r.stdout.includes('Re-scanned: 4 tables.'), r.stdout);
  assert.ok(r.stdout.includes('Map built: 4 tables'), r.stdout);
  assert.equal(existsSync(join(dir, 'dbplan/.cache/schema.json')), true);
  assert.equal(existsSync(join(dir, 'dbplan/plan.json')), true);
});

test('build: without a scan it exits 1 with a plain message', (t) => {
  const dir = newDir(t);
  const r = run('build.mjs', [dir]);
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes('No schema yet. Run scan first'), r.stderr);
  assert.ok(!r.stderr.includes('\n    at '), 'no stack trace');
});

test('build: copies serve.mjs and query.mjs when the assets exist', (t) => {
  const dir = makeSupabaseProject(t);
  run('scan.mjs', [dir]);
  const r = run('build.mjs', [dir], { env: cleanEnv() });
  assert.equal(r.status, 0, out(r));
  if (existsSync(join(ASSETS, 'serve.mjs'))) {
    assert.equal(existsSync(join(dir, 'dbplan/serve.mjs')), true);
    assert.equal(existsSync(join(dir, 'dbplan/query.mjs')), true);
  } else {
    assert.ok(r.stdout.includes('! serve.mjs is missing from the skill assets'), r.stdout);
  }
});

test('build: prisma and drizzle projects build end to end', (t) => {
  const env = cleanEnv();
  const pdir = makePrismaProject(t);
  assert.equal(run('scan.mjs', [pdir]).status, 0);
  let r = run('build.mjs', [pdir], { env });
  assert.equal(r.status, 0, out(r));
  let plan = readJson(join(pdir, 'dbplan/plan.json'));
  assert.equal(plan.meta.dialect, 'postgres');
  assert.deepEqual(plan.tables.map((x) => x.id), ['Customer', 'Order']);
  assert.equal(plan.relations.length, 1);
  assert.equal(plan.relations[0].from, 'Order');
  assert.equal(plan.relations[0].to, 'Customer');

  const ddir = makeDrizzleProject(t);
  assert.equal(run('scan.mjs', [ddir]).status, 0);
  r = run('build.mjs', [ddir], { env });
  assert.equal(r.status, 0, out(r));
  plan = readJson(join(ddir, 'dbplan/plan.json'));
  assert.equal(plan.meta.dialect, 'sqlite');
  assert.deepEqual(plan.tables.map((x) => x.id), ['users', 'posts']);
  assert.equal(plan.relations[0].from, 'posts');
  assert.equal(plan.relations[0].to, 'users');
  assert.equal(plan.relations[0].kind, 'many-to-one');
});

// ---------------------------------------------------------------------------
// recent
// ---------------------------------------------------------------------------

test('recent: works without git and shows schema changes', (t) => {
  const dir = makeSupabaseProject(t);
  const env = cleanEnv();
  run('scan.mjs', [dir]);
  run('build.mjs', [dir], { env });
  writeFileSync(
    join(dir, 'supabase/migrations/001_init.sql'),
    readFileSync(join(dir, 'supabase/migrations/001_init.sql'), 'utf-8') + '\nalter table orders add column note text;\n'
  );
  run('scan.mjs', [dir]);
  const r = run('recent.mjs', [dir], { env });
  assert.equal(r.status, 0, out(r));
  assert.ok(r.stdout.includes('Schema changes since the previous map:'), r.stdout);
  assert.ok(r.stdout.includes('  orders: changed (Added column note)'), r.stdout);
  assert.ok(r.stdout.includes('not a git repository'), r.stdout);
  assert.ok(r.stdout.includes('NEXT:'), r.stdout);
});

test('recent: git facts list commits and uncommitted changes with tables', (t) => {
  const dir = makeSupabaseProject(t);
  const env = cleanEnv();
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.email', 't@example.com']);
  git(dir, ['config', 'user.name', 'T']);
  git(dir, ['add', '-A']);
  const old = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 19);
  git(dir, ['commit', '-q', '-m', 'Initial schema'], { GIT_AUTHOR_DATE: old, GIT_COMMITTER_DATE: old });
  run('scan.mjs', [dir], { env });
  run('build.mjs', [dir], { env });
  // a recent commit touching the schema file
  writeFileSync(
    join(dir, 'supabase/migrations/001_init.sql'),
    readFileSync(join(dir, 'supabase/migrations/001_init.sql'), 'utf-8') + '\nalter table orders add column note text;\n'
  );
  git(dir, ['add', '-A']);
  const recent = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 19);
  git(dir, ['commit', '-q', '-m', 'Add note column'], { GIT_AUTHOR_DATE: recent, GIT_COMMITTER_DATE: recent });
  // an uncommitted change to a file that uses tables
  writeFileSync(join(dir, 'src/checkout.ts'), CHECKOUT_TS + '// touched\n');
  run('scan.mjs', [dir], { env });

  const r = run('recent.mjs', [dir], { env });
  assert.equal(r.status, 0, out(r));
  assert.ok(r.stdout.includes('Add note column'), r.stdout);
  assert.ok(/→ tables: .*orders/.test(r.stdout), r.stdout);
  assert.ok(r.stdout.includes('src/checkout.ts: modified → tables: orders, customers'), r.stdout);
  assert.ok(!r.stdout.includes('Initial schema'), 'the 30-day-old commit is outside the window');
});

// ---------------------------------------------------------------------------
// live
// ---------------------------------------------------------------------------

test('live: reads a real SQLite database, writes live.json, never the URL', { skip: NO_SQLITE3 }, (t) => {
  const dir = makeSupabaseProject(t);
  const env = cleanEnv();
  run('scan.mjs', [dir], { env });
  const dbPath = join(dir, 'shop.db');
  execFileSync('sqlite3', [dbPath, 'create table customers (id integer primary key, email text not null); create table orders (id integer primary key, customer_id integer not null references customers(id), total_cents integer not null default 0, status text not null default \'pending\', created_at text);']);
  const r = run('live.mjs', [dir, '--url', dbPath], { env });
  assert.equal(r.status, 0, out(r));
  assert.ok(r.stdout.includes('Live database: a SQLite file'), r.stdout);
  assert.ok(r.stdout.includes('Tables: 2'), r.stdout);
  assert.ok(r.stdout.includes('Differences from the code schema:'), r.stdout);
  assert.ok(!out(r).includes(dbPath), 'the path is not printed');
  const livePath = join(dir, 'dbplan/.cache/live.json');
  assert.equal(existsSync(livePath), true);
  const liveRaw = readFileSync(livePath, 'utf-8');
  assert.ok(!liveRaw.includes(dbPath), 'the path is not stored');
  assert.ok(!liveRaw.includes('shop.db'));
  const live = JSON.parse(liveRaw);
  assert.equal(live.source, 'live');
  assert.equal(typeof live.readAt, 'string');
  // build now shows the drift
  const b = run('build.mjs', [dir], { env });
  assert.equal(b.status, 0, out(b));
  assert.ok(/Drift: \d+ difference/.test(b.stdout), b.stdout);
  assert.ok(b.stdout.includes('odd</script><img onerror=y>: missing-in-db'), b.stdout);
});

test('live: --forget removes live.json', { skip: NO_SQLITE3 }, (t) => {
  const dir = makeSupabaseProject(t);
  const env = cleanEnv();
  run('scan.mjs', [dir], { env });
  const dbPath = join(dir, 'shop.db');
  execFileSync('sqlite3', [dbPath, 'create table t (id integer primary key);']);
  assert.equal(run('live.mjs', [dir, '--url', dbPath], { env }).status, 0);
  const livePath = join(dir, 'dbplan/.cache/live.json');
  assert.equal(existsSync(livePath), true);
  const r = run('live.mjs', [dir, '--forget'], { env });
  assert.equal(r.status, 0, out(r));
  assert.ok(r.stdout.includes('Forgot the live database'), r.stdout);
  assert.equal(existsSync(livePath), false);
  const r2 = run('live.mjs', [dir, '--forget'], { env });
  assert.equal(r2.status, 0);
  assert.ok(r2.stdout.includes('No live database was remembered'), r2.stdout);
});

test('live: no URL anywhere exits 1 with a plain message', (t) => {
  const dir = makeSupabaseProject(t);
  const r = run('live.mjs', [dir], { env: cleanEnv() });
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes('No database URL found. Set DATABASE_URL'), r.stderr);
  assert.ok(!r.stderr.includes('\n    at '), 'no stack trace');
});

test('live: a URL with a password never leaks the password', (t) => {
  const dir = makeSupabaseProject(t);
  const r = run('live.mjs', [dir, '--url', 'bogus://user:secretpw@host/db'], {
    env: cleanEnv(),
  });
  assert.equal(r.status, 1);
  assert.ok(!out(r).includes('secretpw'), 'password must not appear');
  assert.ok(!out(r).includes('\n    at '), 'no stack trace');
});

test('live: the URL can come from .env.local', { skip: NO_SQLITE3 }, (t) => {
  const dir = makeSupabaseProject(t);
  const env = cleanEnv();
  run('scan.mjs', [dir], { env });
  const dbPath = join(dir, 'shop.db');
  execFileSync('sqlite3', [dbPath, 'create table t (id integer primary key);']);
  writeFileSync(join(dir, '.env.local'), `DATABASE_URL=${dbPath}\n`);
  const r = run('live.mjs', [dir], { env });
  assert.equal(r.status, 0, out(r));
  assert.ok(r.stdout.includes('Live database: a SQLite file'), r.stdout);
});

// ---------------------------------------------------------------------------
// open
// ---------------------------------------------------------------------------

test('open: --stop without a server record is fine', (t) => {
  const dir = makeSupabaseProject(t);
  const r = run('open.mjs', [dir, '--stop']);
  assert.equal(r.status, 0, out(r));
  assert.ok(r.stdout.includes('No server record for this map'), r.stdout);
});

test('open: without a map it exits 1 with a plain message', (t) => {
  const dir = newDir(t);
  const r = run('open.mjs', [dir]);
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes('No map yet. Build it first'), r.stderr);
  assert.ok(!r.stderr.includes('\n    at '), 'no stack trace');
});

test('open: a bad port exits 1', (t) => {
  const dir = makeSupabaseProject(t);
  const env = cleanEnv();
  run('scan.mjs', [dir], { env });
  run('build.mjs', [dir], { env });
  const r = run('open.mjs', [dir, '--port', 'abc'], { env });
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes('Bad port "abc"'), r.stderr);
});

test('open: starts the server, prints the URL, and --stop ends it', { skip: !existsSync(join(ASSETS, 'serve.mjs')) && 'serve.mjs not written yet' }, (t) => {
  const dir = makeSupabaseProject(t);
  const env = cleanEnv();
  run('scan.mjs', [dir], { env });
  run('build.mjs', [dir], { env });
  const port = 20000 + Math.floor(Math.random() * 20000);
  const r = run('open.mjs', [dir, '--no-open', '--port', String(port)], { env, timeout: 60000 });
  assert.equal(r.status, 0, out(r));
  assert.ok(r.stdout.includes('Map running at http://127.0.0.1:'), r.stdout);
  t.after(() => run('open.mjs', [dir, '--stop'], { env }));
  const r2 = run('open.mjs', [dir, '--stop'], { env });
  assert.equal(r2.status, 0, out(r2));
  assert.ok(r2.stdout.includes('Stopped the map server'), r2.stdout);
});

// ---------------------------------------------------------------------------
// status
// ---------------------------------------------------------------------------

test('status: no map yet', (t) => {
  const dir = newDir(t);
  const r = run('status.mjs', [dir]);
  assert.equal(r.status, 0, out(r));
  assert.ok(r.stdout.includes('No map yet for'), r.stdout);
  assert.ok(r.stdout.includes('NEXT:'), r.stdout);
});

test('status --prepare: first map matches separate scan and describe', (t) => {
  const dir = makeSupabaseProject(t);
  assert.equal(run('scan.mjs', [dir]).status, 0);
  assert.equal(run('describe.mjs', [dir]).status, 0);
  const files = [
    'dbplan/.gitignore',
    'dbplan/.cache/schema.json',
    'dbplan/.cache/worksheet.md',
    'dbplan/notes.json',
  ];
  const expected = new Map(files.map((file) => [file, readFileSync(join(dir, file), 'utf-8')]));
  rmSync(join(dir, 'dbplan'), { recursive: true, force: true });

  const r = run('status.mjs', [dir, '--prepare']);
  assert.equal(r.status, 0, out(r));
  assert.ok(r.stdout.includes('No map yet for'), r.stdout);
  assert.ok(r.stdout.includes('Schema: postgres, 4 tables'), r.stdout);
  assert.ok(r.stdout.includes('Wrote dbplan/.cache/schema.json and dbplan/.gitignore'), r.stdout);
  assert.ok(r.stdout.includes('notes.json: created with'), r.stdout);
  assert.ok(r.stdout.includes('Worksheet: dbplan/.cache/worksheet.md'), r.stdout);
  for (const file of files) {
    assert.equal(readFileSync(join(dir, file), 'utf-8'), expected.get(file), file);
  }
});

test('status --prepare: resumes authored notes when no plan exists', (t) => {
  const dir = makeSupabaseProject(t);
  assert.equal(run('scan.mjs', [dir]).status, 0);
  assert.equal(run('describe.mjs', [dir]).status, 0);
  const notesPath = join(dir, 'dbplan/notes.json');
  const notes = readJson(notesPath);
  notes.tables.customers.summary = 'People who buy.';
  notes.tables.customers.columns.email = 'Their email address';
  notes.customKey = 'keep me';
  writeFileSync(notesPath, JSON.stringify(notes, null, 2) + '\n');

  const r = run('status.mjs', [dir, '--prepare']);
  assert.equal(r.status, 0, out(r));
  assert.ok(r.stdout.includes('kept everything you wrote'), r.stdout);
  const after = readJson(notesPath);
  assert.equal(after.tables.customers.summary, 'People who buy.');
  assert.equal(after.tables.customers.columns.email, 'Their email address');
  assert.equal(after.customKey, 'keep me');
});

test('status --prepare: no schema exits nonzero with diagnostics and no notes', (t) => {
  const dir = newDir(t);
  writeFileSync(join(dir, 'README.md'), 'nothing here\n');
  const r = run('status.mjs', [dir, '--prepare']);
  assert.equal(r.status, 1);
  assert.ok(r.stdout.includes('No map yet for'), r.stdout);
  assert.ok(r.stderr.includes('No database schema found'), r.stderr);
  assert.ok(r.stderr.includes('Looked at:'), r.stderr);
  assert.ok(r.stderr.includes('Add a migration or schema file'), r.stderr);
  assert.ok(r.stderr.includes('--prepare'), r.stderr);
  assert.equal(existsSync(join(dir, 'dbplan/notes.json')), false);
  assert.equal(existsSync(join(dir, 'dbplan/.cache/schema.json')), false);
});

test('status --prepare: an existing unchanged or changed map is never rewritten', (t) => {
  const dir = makeSupabaseProject(t);
  const env = cleanEnv();
  assert.equal(run('scan.mjs', [dir], { env }).status, 0);
  assert.equal(run('describe.mjs', [dir], { env }).status, 0);
  assert.equal(run('build.mjs', [dir], { env }).status, 0);
  const files = [
    'dbplan/.gitignore',
    'dbplan/.cache/schema.json',
    'dbplan/.cache/worksheet.md',
    'dbplan/notes.json',
    'dbplan/plan.json',
    'dbplan/index.html',
  ];
  const old = new Date('2000-01-01T00:00:00Z');
  for (const file of files) utimesSync(join(dir, file), old, old);
  const snapshot = () => Object.fromEntries(files.map((file) => {
    const path = join(dir, file);
    return [file, { text: readFileSync(path, 'utf-8'), mtimeMs: statSync(path).mtimeMs }];
  }));
  const before = snapshot();

  let r = run('status.mjs', [dir, '--prepare'], { env });
  assert.equal(r.status, 0, out(r));
  assert.ok(r.stdout.includes('Map built'), r.stdout);
  assert.ok(r.stdout.includes('Schema files unchanged since the map was built.'), r.stdout);
  assert.deepEqual(snapshot(), before);

  writeFileSync(
    join(dir, 'supabase/migrations/001_init.sql'),
    readFileSync(join(dir, 'supabase/migrations/001_init.sql'), 'utf-8') + '\nalter table orders add column note text;\n'
  );
  r = run('status.mjs', [dir, '--prepare'], { env });
  assert.equal(r.status, 0, out(r));
  assert.ok(r.stdout.includes('Schema files changed since the map was built (1 difference).'), r.stdout);
  assert.ok(r.stdout.includes('--refresh'), r.stdout);
  assert.deepEqual(snapshot(), before);
});

test('status: --prepare retains option and root validation', (t) => {
  const dir = makeSupabaseProject(t);
  let r = run('status.mjs', [dir, '--prepare', '--bogus']);
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes('Unknown option --bogus'), r.stderr);
  r = run('status.mjs', [dir, newDir(t), '--prepare']);
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes('only one root folder is allowed'), r.stderr);
  r = run('status.mjs', ['--help']);
  assert.equal(r.status, 0, out(r));
  assert.ok(r.stdout.includes('--prepare'), r.stdout);
});

test('status: reports the build and notices schema file changes', (t) => {
  const dir = makeSupabaseProject(t);
  const env = cleanEnv();
  run('scan.mjs', [dir], { env });
  run('build.mjs', [dir], { env });
  let r = run('status.mjs', [dir], { env });
  assert.equal(r.status, 0, out(r));
  assert.ok(/Map built .+: 4 tables \(postgres\)\./.test(r.stdout), r.stdout);
  assert.ok(r.stdout.includes('Schema files unchanged since the map was built.'), r.stdout);
  // change a schema file
  writeFileSync(
    join(dir, 'supabase/migrations/001_init.sql'),
    readFileSync(join(dir, 'supabase/migrations/001_init.sql'), 'utf-8') + '\nalter table orders add column note text;\n'
  );
  r = run('status.mjs', [dir], { env });
  assert.equal(r.status, 0, out(r));
  assert.ok(r.stdout.includes('Schema files changed since the map was built (1 difference).'), r.stdout);
});

// ---------------------------------------------------------------------------
// help and errors on every script
// ---------------------------------------------------------------------------

for (const script of ['scan.mjs', 'describe.mjs', 'build.mjs', 'recent.mjs', 'live.mjs', 'open.mjs', 'status.mjs']) {
  test(`${script}: --help exits 0 and prints usage`, () => {
    const r = run(script, ['--help']);
    assert.equal(r.status, 0, out(r));
    assert.ok(r.stdout.includes('Usage:'), r.stdout);
  });
}

test('scan: --source limits the read to one source path', (t) => {
  const dir = newDir(t);
  mkdirSync(join(dir, 'supabase/migrations'), { recursive: true });
  writeFileSync(join(dir, 'supabase/migrations/001_a.sql'), 'create table alpha (id uuid primary key);\n');
  writeFileSync(join(dir, 'supabase/migrations/002_b.sql'), 'create table beta (id uuid primary key);\n');
  const r = run('scan.mjs', [dir, '--source', 'supabase/migrations/001_a.sql']);
  assert.equal(r.status, 0, out(r));
  const schema = readJson(join(dir, 'dbplan/.cache/schema.json'));
  assert.deepEqual(schema.tables.map((x) => x.id), ['alpha']);
  const r2 = run('scan.mjs', [dir]);
  assert.equal(r2.status, 0, out(r2));
  assert.deepEqual(readJson(join(dir, 'dbplan/.cache/schema.json')).tables.map((x) => x.id), ['alpha', 'beta']);
});

test('scan: prints views, enums and functions sections', (t) => {
  const dir = newDir(t);
  mkdirSync(join(dir, 'supabase/migrations'), { recursive: true });
  writeFileSync(
    join(dir, 'supabase/migrations/001.sql'),
    `create type order_status as enum ('pending', 'paid');
create table orders (id uuid primary key, status order_status not null default 'pending');
create or replace function touch_updated_at() returns trigger language plpgsql as $$ begin return new; end $$;
create view order_summary as select id, status from orders;
`
  );
  const r = run('scan.mjs', [dir]);
  assert.equal(r.status, 0, out(r));
  assert.ok(r.stdout.includes('Schema: postgres, 1 table, 1 view, 1 enum, 1 function,'), r.stdout);
  assert.ok(r.stdout.includes('Views:\n  order_summary (reads orders)'), r.stdout);
  assert.ok(r.stdout.includes('Enums:\n  order_status: pending, paid'), r.stdout);
  assert.ok(r.stdout.includes('Functions:\n  touch_updated_at (plpgsql, returns trigger)'), r.stdout);
  const plan = run('build.mjs', [dir], { env: cleanEnv() });
  assert.equal(plan.status, 0, out(plan));
  const p = readJson(join(dir, 'dbplan/plan.json'));
  assert.deepEqual(p.relations, [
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
  assert.equal(p.tables.find((x) => x.id === 'orders').columns.find((c) => c.name === 'status').enum, 'order_status');
});

test('scan + build: 300 tables finish in a few seconds', (t) => {
  const dir = newDir(t);
  mkdirSync(join(dir, 'supabase/migrations'), { recursive: true });
  const lines = [];
  for (let i = 0; i < 300; i++) {
    lines.push(
      `create table table_${i} (id uuid primary key, ref_id uuid references table_${(i + 299) % 300}(id), name text, created_at timestamptz not null default now(), value integer);`
    );
  }
  writeFileSync(join(dir, 'supabase/migrations/001_big.sql'), lines.join('\n') + '\n');
  const env = cleanEnv();
  const t0 = Date.now();
  const s = run('scan.mjs', [dir], { env });
  assert.equal(s.status, 0, out(s));
  const b = run('build.mjs', [dir], { env });
  assert.equal(b.status, 0, out(b));
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 20000, `took ${elapsed}ms`);
  const plan = readJson(join(dir, 'dbplan/plan.json'));
  assert.equal(plan.tables.length, 300);
  assert.equal(plan.relations.length, 300);
});
