// Tests for skills/dbplan/assets/query.mjs: every command, exact output,
// run against a temp copy of tests/fixtures/plan-brewline.json so the file
// proves it runs alone, next to its plan.json.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ASSET = path.join(REPO, 'skills', 'dbplan', 'assets', 'query.mjs');
const FIXTURE = path.join(REPO, 'tests', 'fixtures', 'plan-brewline.json');

// a temp project: query.mjs beside plan.json, nothing else
function makeProject(t, { withPlan = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbplan-query-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.copyFileSync(ASSET, path.join(dir, 'query.mjs'));
  if (withPlan) fs.copyFileSync(FIXTURE, path.join(dir, 'plan.json'));
  return dir;
}

function run(dir, args) {
  const res = spawnSync(process.execPath, [path.join(dir, 'query.mjs'), ...args], {
    encoding: 'utf8',
    env: { ...process.env, HOME: dir },
  });
  return { stdout: res.stdout, stderr: res.stderr, code: res.status };
}

test('overview: exact output', (t) => {
  const dir = makeProject(t);
  const r = run(dir, ['overview']);
  assert.equal(r.code, 0);
  assert.equal(r.stderr, '');
  assert.equal(r.stdout, `Brewline
A coffee subscription shop. Customers pick a plan, the roastery roasts to order, and every bag is tracked from roast to doorstep.

20 tables, 1 view, 1 external, 5 areas, 31 relations. Dialect: postgres. Built 2026-12-29T18:04:00Z.
Live database read 2026-12-29T18:01:00Z.

Areas:
- People and accounts (4): Customers, Addresses, Taste profiles, Sign-in accounts
  Who buys the coffee and where it goes.
- The coffee catalog (3): Coffees, Subscription plans, Grind options
  What the roastery offers and how it is ground.
- Orders and payments (5): Orders, Order items, Payments, Shipments, Order summary per customer
  One-off orders, what was in them, and the money.
- Subscriptions (4): Subscriptions, Subscription items, Deliveries, Subscription pauses
  Recurring deliveries, pauses and changes.
- Roastery and support (4): Roast batches, Refunds, Support tickets, Audit log
  Roast batches, refunds, tickets and the audit log.

Health: 8 issues (2 high, 3 medium, 3 low). See: node dbplan/query.mjs health
Drift: 2 differences from the live database.
Described: 20 of 20 tables, 135 of 135 columns.
Recent work: 2 tasks since the last map.
`);
});

test('overview --json: exact shape', (t) => {
  const dir = makeProject(t);
  const r = run(dir, ['overview', '--json']);
  assert.equal(r.code, 0);
  const j = JSON.parse(r.stdout);
  assert.equal(j.project, 'Brewline');
  assert.equal(j.audience, 'everyone');
  assert.equal(j.dialect, 'postgres');
  assert.deepEqual(j.counts, { tables: 20, views: 1, external: 1, areas: 5, relations: 31, enums: 9, functions: 3 });
  assert.deepEqual(j.health, { total: 8, high: 2, medium: 3, low: 3 });
  assert.equal(j.drift, 2);
  assert.equal(j.warnings, 1);
  assert.equal(j.recentTasks, 2);
  assert.deepEqual(j.coverage, { tables: { described: 20, total: 20 }, columns: { described: 135, total: 135 } });
  assert.equal(j.areas.length, 5);
  assert.equal(j.areas[0].id, 'people');
});

test('--json works in any position', (t) => {
  const dir = makeProject(t);
  const a = run(dir, ['--json', 'overview']);
  const b = run(dir, ['overview', '--json']);
  assert.equal(a.stdout, b.stdout);
  assert.equal(a.code, 0);
});

test('table orders: exact output', (t) => {
  const dir = makeProject(t);
  const r = run(dir, ['table', 'orders']);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, `Orders (orders)
One row for each checkout, one-off or renewed from a subscription.
Table defined in supabase/migrations/001_init.sql:210 · area Orders and payments · about 4821 rows
Comment in the schema: Checkouts, one-off or from a subscription.

Columns (10):
  id: uuid, primary key, default gen_random_uuid() - The order id
  customer_id: uuid, references customers.id, required - Who placed the order
  subscription_id: uuid, references subscriptions.id - Set when the order comes from a subscription
  shipping_address_id: uuid, references addresses.id - Where the order ships
  status: order_status, required, enum order_status, default 'pending' - Where the order is: pending, paid, packing, shipped, delivered, cancelled
  total_cents: integer, required - Total in cents
  placed_at: timestamptz, required, default now() - When the order was placed
  note: text - Gift message or delivery note
  created_at: timestamptz, required, default now() - When the row was created
  updated_at: timestamptz, required, default now() - When the row last changed

Points at:
  customer_id -> customers.id (Customers) - placed by [many-to-one, on delete restrict]
  subscription_id -> subscriptions.id (Subscriptions) - renews [many-to-one, optional, on delete set null]
  shipping_address_id -> addresses.id (Addresses) - ships to [many-to-one, optional, on delete set null]

Pointed at by:
  order_items.order_id (Order items) - line of
  payments.order_id (Payments) - pays for
  shipments.order_id (Shipments) - ships
  deliveries.order_id (Deliveries) - becomes
  support_tickets.order_id (Support tickets) - about

Read by views: Order summary per customer (customer_order_summary)

Indexes: orders_customer_idx (customer_id), orders_status_idx (status), orders_placed_at_idx (placed_at), orders_subscription_idx (subscription_id), orders_address_idx (shipping_address_id)
Checks: orders_total_nonneg: total_cents >= 0
Row security: on. Policies: orders_read_own (select), orders_insert_own (insert)
Triggers: orders_touch (before update) calls touch_updated_at

Used by:
  src/checkout.ts: write line 140
  src/account/orders.ts: read line 15
  app/routes/account/orders.tsx: read line 22
  supabase/functions/renew-subscriptions/index.ts: write line 44
`);
});

test('table auth.users: external table, exact output', (t) => {
  const dir = makeProject(t);
  const r = run(dir, ['table', 'auth.users']);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, `Sign-in accounts (auth.users)
Kept by Supabase, not by Brewline. We only store the link to them.
Table (external, kept outside this project) · area People and accounts

Columns (3):
  id: uuid, primary key - The auth account id
  email: text - Sign-in email
  created_at: timestamptz - When the account was made

Pointed at by:
  customers.auth_user_id (Customers) - signs in with
  support_tickets.assigned_to (Support tickets) - handled by

Row security: off
`);
});

test('table accepts a plain label, case-insensitive', (t) => {
  const dir = makeProject(t);
  const r = run(dir, ['table', 'taste profiles']);
  assert.equal(r.code, 0);
  assert.ok(r.stdout.startsWith('Taste profiles (tastes)\n'));
  const r2 = run(dir, ['table', 'AUTH.USERS']);
  assert.equal(r2.code, 0);
  assert.ok(r2.stdout.startsWith('Sign-in accounts (auth.users)\n'));
});

test('table a view: shows what it reads', (t) => {
  const dir = makeProject(t);
  const r = run(dir, ['table', 'customer_order_summary']);
  assert.equal(r.code, 0);
  assert.ok(r.stdout.includes('View defined in supabase/migrations/001_init.sql:370'));
  assert.ok(r.stdout.includes('Reads: Customers (customers), Orders (orders)'));
  assert.ok(r.stdout.includes('Definition: select c.id as customer_id'));
});

test('table unknown name: did you mean, exit 1', (t) => {
  const dir = makeProject(t);
  const r = run(dir, ['table', 'orderr']);
  assert.equal(r.code, 1);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, 'No table matches "orderr". Did you mean: orders?\n');
});

test('table without a name: usage error', (t) => {
  const dir = makeProject(t);
  const r = run(dir, ['table']);
  assert.equal(r.code, 1);
  assert.equal(r.stderr, 'Usage: node dbplan/query.mjs table <name>\n');
});

test('table --json: table plus resolved relations', (t) => {
  const dir = makeProject(t);
  const r = run(dir, ['table', 'orders', '--json']);
  assert.equal(r.code, 0);
  const j = JSON.parse(r.stdout);
  assert.equal(j.table.id, 'orders');
  assert.equal(j.area.name, 'Orders and payments');
  assert.deepEqual(j.relationsOut.map(x => x.to), ['customers', 'subscriptions', 'addresses']);
  assert.deepEqual(j.readByViews, ['customer_order_summary']);
  assert.equal(j.findings.length, 0);
});

test('find refund: exact ranked output', (t) => {
  const dir = makeProject(t);
  const r = run(dir, ['find', 'refund']);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, `7 matches for "refund":
- Refunds (refunds) - table. Money given back to a customer, tied to the original payment. New this week. [label]
- refunded_at - column in Payments (payments). When it was refunded, if it was [column]
- supabase/functions/process-refunds/index.ts - file. touches Refunds [file]
- supabase/migrations/003_refunds.sql - file. touches Subscription pauses, Refunds [file]
- id - column in Refunds (refunds). The refund id [description]
- payment_id - column in Refunds (refunds). The payment being refunded [description]
- status - column in Payments (payments). pending, succeeded, failed or refunded [description]
`);
});

test('find grind: exact ranked output', (t) => {
  const dir = makeProject(t);
  const r = run(dir, ['find', 'grind']);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, `7 matches for "grind":
- Grind options (grinds) - table. How the coffee is ground before shipping: whole bean, filter, espresso. [label]
- grind_id - column in Order items (order_items). How it is ground [column]
- grind_id - column in Subscription items (subscription_items). How it is ground [column]
- grind_preference - column in Taste profiles (tastes). Usual grind, in their own words [column]
- Order items (order_items) - table. The lines inside an order: which coffee, which grind, how many bags. [summary]
- Taste profiles (tastes) - table. What each customer likes: roast level, grind and notes for the roastery. One per customer. [summary]
- id - column in Grind options (grinds). The grind id [description]
`);
});

test('find with several words: all must match', (t) => {
  const dir = makeProject(t);
  const r = run(dir, ['find', 'refund payment']);
  assert.equal(r.code, 0);
  const lines = r.stdout.trim().split('\n');
  assert.ok(lines[0].endsWith('for "refund payment":'));
  assert.ok(r.stdout.includes('Refunds (refunds)'));
  assert.ok(!r.stdout.includes('Grind options'));
});

test('find with no match: says so, exit 1', (t) => {
  const dir = makeProject(t);
  const r = run(dir, ['find', 'zzz']);
  assert.equal(r.code, 1);
  assert.equal(r.stdout, 'No matches for "zzz".\n');
  assert.equal(r.stderr, '');
});

test('find --json: ranked entries', (t) => {
  const dir = makeProject(t);
  const r = run(dir, ['find', 'refund', '--json']);
  assert.equal(r.code, 0);
  const j = JSON.parse(r.stdout);
  assert.equal(j[0].kind, 'table');
  assert.equal(j[0].id, 'refunds');
  assert.equal(j[0].match, 'label');
  assert.ok(j.some(e => e.kind === 'column' && e.id === 'payments.refunded_at'));
  assert.ok(j.some(e => e.kind === 'file'));
});

test('path orders to auth.users: exact output', (t) => {
  const dir = makeProject(t);
  const r = run(dir, ['path', 'orders', 'auth.users']);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, `Shortest chain from Orders (orders) to Sign-in accounts (auth.users):
  Orders -> Customers -> Sign-in accounts
  1. orders.customer_id -> customers.id: placed by
  2. customers.auth_user_id -> auth.users.id: signs in with
`);
});

test('path to the same table', (t) => {
  const dir = makeProject(t);
  const r = run(dir, ['path', 'orders', 'Orders']);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, 'Both names point at Orders (orders).\n');
});

test('path with no chain: says so, exit 1', (t) => {
  const dir = makeProject(t);
  const r = run(dir, ['path', 'orders', 'audit_log']);
  assert.equal(r.code, 1);
  assert.equal(r.stdout, 'No chain of relations connects Orders (orders) and Audit log (audit_log).\n');
  assert.equal(r.stderr, '');
});

test('path with an unknown table: did you mean', (t) => {
  const dir = makeProject(t);
  const r = run(dir, ['path', 'orders', 'customrs']);
  assert.equal(r.code, 1);
  assert.equal(r.stderr, 'No table matches "customrs". Did you mean: customers?\n');
});

test('path --json: chain and steps', (t) => {
  const dir = makeProject(t);
  const r = run(dir, ['path', 'orders', 'auth.users', '--json']);
  assert.equal(r.code, 0);
  const j = JSON.parse(r.stdout);
  assert.equal(j.found, true);
  assert.deepEqual(j.chain, ['orders', 'customers', 'auth.users']);
  assert.deepEqual(j.steps.map(s => s.relation), ['orders.customer_id', 'customers.auth_user_id']);
});

test('impact orders: exact output', (t) => {
  const dir = makeProject(t);
  const r = run(dir, ['impact', 'orders']);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, `Changing Orders (orders) would touch:
- Pointed at by: Order items (order_items.order_id), Payments (payments.order_id), Shipments (shipments.order_id), Deliveries (deliveries.order_id), Support tickets (support_tickets.order_id)
- Points at: Customers (customer_id), Subscriptions (subscription_id), Addresses (shipping_address_id)
- Read by views: Order summary per customer (customer_order_summary)
- Used by functions: touch_updated_at
- Files that touch it: src/checkout.ts, src/account/orders.ts, app/routes/account/orders.tsx, supabase/functions/renew-subscriptions/index.ts
`);
});

test('impact of a view: lists what it reads', (t) => {
  const dir = makeProject(t);
  const r = run(dir, ['impact', 'customer_order_summary']);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, `Changing Order summary per customer (customer_order_summary) would touch:
- Reads: Customers (customers), Orders (orders)
- Files that touch it: app/routes/account/page.tsx
`);
});

test('impact --json', (t) => {
  const dir = makeProject(t);
  const r = run(dir, ['impact', 'orders', '--json']);
  assert.equal(r.code, 0);
  const j = JSON.parse(r.stdout);
  assert.equal(j.table, 'orders');
  assert.deepEqual(j.views, ['customer_order_summary']);
  assert.deepEqual(j.functions, ['touch_updated_at']);
  assert.equal(j.files.length, 4);
});

test('file src/checkout.ts: exact output', (t) => {
  const dir = makeProject(t);
  const r = run(dir, ['file', 'src/checkout.ts']);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, `src/checkout.ts touches 6 tables:
- Customers (customers): read line 18
- Addresses (addresses): write line 66
- Grind options (grinds): read line 102
- Orders (orders): write line 140
- Order items (order_items): write line 155
- Payments (payments): read line 170
`);
});

test('file accepts ./ and backslashes and suffixes', (t) => {
  const dir = makeProject(t);
  const a = run(dir, ['file', 'src/checkout.ts']);
  const b = run(dir, ['file', './src/checkout.ts']);
  const c = run(dir, ['file', 'src\\checkout.ts']);
  const d = run(dir, ['file', 'checkout.ts']);
  assert.equal(b.stdout, a.stdout);
  assert.equal(c.stdout, a.stdout);
  assert.equal(d.stdout, a.stdout);
});

test('file that defines tables: schema source', (t) => {
  const dir = makeProject(t);
  const r = run(dir, ['file', '001_init.sql']);
  assert.equal(r.code, 0);
  assert.ok(r.stdout.startsWith('Defined in this file: Customers (customers), Addresses (addresses)'));
  assert.ok(r.stdout.includes('Functions defined here: touch_updated_at, log_change, handle_new_user'));
});

test('file unknown: did you mean, exit 1', (t) => {
  const dir = makeProject(t);
  const r = run(dir, ['file', 'src/checkout.tss']);
  assert.equal(r.code, 1);
  assert.equal(r.stderr, 'No file matches "src/checkout.tss". Did you mean: src/checkout.ts?\n');
});

test('file --json', (t) => {
  const dir = makeProject(t);
  const r = run(dir, ['file', 'src/checkout.ts', '--json']);
  assert.equal(r.code, 0);
  const j = JSON.parse(r.stdout);
  assert.equal(j.file, 'src/checkout.ts');
  assert.equal(j.tables.length, 6);
  assert.deepEqual(j.tables[0], { id: 'customers', label: 'Customers', op: 'read', line: 18, how: 'supabase' });
});

test('health: exact output', (t) => {
  const dir = makeProject(t);
  const r = run(dir, ['health']);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, `Health: 8 issues (2 high, 3 medium, 3 low)

High:
- Refunds: Anyone can read and change refunds [rls-off] - supabase/migrations/003_refunds.sql:4
- Addresses: Anyone can delete any address [policy-open-write] - supabase/migrations/001_init.sql:90

Medium:
- Customers: Anyone can read customer emails and phone numbers [policy-open-read] - supabase/migrations/001_init.sql:33
- Coffees: A price is stored as a float [money-float] - supabase/migrations/001_init.sql:145
- Deliveries: Looking up deliveries by address is slow [fk-no-index] - supabase/migrations/002_subscriptions.sql:80

Low:
- Audit log: Nobody can read the audit log through the API [rls-no-policy] - supabase/migrations/001_init.sql:460
- Subscription pauses: Nothing in the code uses pauses yet [unused-table] - supabase/migrations/003_refunds.sql:40
- Deliveries: deliveries.customer_id looks like a link but has no foreign key [missing-foreign-key] - supabase/migrations/002_subscriptions.sql:84

Drift: 2 differences from the live database:
- Payments: refunded_at is missing in the real database
- Support tickets: A policy on support tickets is missing in the real database

Warnings: 1 warning
- supabase/migrations/002_subscriptions.sql:12: Could not read the comment on deliveries.status, skipped it.
`);
});

test('health --json: counts and arrays', (t) => {
  const dir = makeProject(t);
  const r = run(dir, ['health', '--json']);
  assert.equal(r.code, 0);
  const j = JSON.parse(r.stdout);
  assert.deepEqual(j.counts, { total: 8, high: 2, medium: 3, low: 3 });
  assert.equal(j.findings.length, 8);
  assert.equal(j.drift.length, 2);
  assert.equal(j.warnings.length, 1);
});

test('unknown command: usage, exit 1', (t) => {
  const dir = makeProject(t);
  const r = run(dir, ['frobnicate']);
  assert.equal(r.code, 1);
  assert.ok(r.stderr.startsWith('Unknown command "frobnicate".\n\nUsage: node dbplan/query.mjs <command>'));
});

test('no arguments: usage, exit 1', (t) => {
  const dir = makeProject(t);
  const r = run(dir, []);
  assert.equal(r.code, 1);
  assert.ok(r.stderr.startsWith('Usage: node dbplan/query.mjs <command>'));
});

test('missing plan.json: plain error, exit 1', (t) => {
  const dir = makeProject(t, { withPlan: false });
  const r = run(dir, ['overview']);
  assert.equal(r.code, 1);
  assert.equal(r.stderr, 'plan.json is missing beside query.mjs. Run node dbplan/build.mjs first.\n');
});

test('broken plan.json: plain error, exit 1', (t) => {
  const dir = makeProject(t, { withPlan: false });
  fs.writeFileSync(path.join(dir, 'plan.json'), '{ not json');
  const r = run(dir, ['overview']);
  assert.equal(r.code, 1);
  assert.equal(r.stderr, 'plan.json beside query.mjs could not be read. Run node dbplan/build.mjs again.\n');
});

test('broken plan entries are skipped, not thrown on', (t) => {
  const dir = makeProject(t, {
    planMutate: (p) => {
      p.tables.push({ name: 'broken' }); // no id
      p.tables.push(null);
      p.relations.push({ id: 'x' }); // no from/to
      p.relations.push(null);
      p.health.push(null);
    },
  });
  const commands = [
    ['overview'], ['table', 'orders'], ['find', 'refund'],
    ['path', 'orders', 'customers'], ['impact', 'orders'],
    ['file', 'src/checkout.ts'], ['health'],
  ];
  for (const args of commands) {
    const r = run(dir, args);
    assert.ok(!r.stderr.includes('TypeError'), args.join(' ') + ' threw: ' + r.stderr);
    assert.ok(r.code === 0 || r.code === 1, args.join(' '));
  }
  const ok = run(dir, ['table', 'orders']);
  assert.equal(ok.code, 0);
  assert.ok(ok.stdout.startsWith('Orders (orders)'));
});

test('runs alone: imports only node: built-ins', () => {
  const src = fs.readFileSync(ASSET, 'utf8');
  const imports = [...src.matchAll(/^import .*from '([^']+)'/gm)].map(m => m[1]);
  assert.ok(imports.length > 0);
  for (const spec of imports) assert.ok(spec.startsWith('node:'), 'unexpected import ' + spec);
  assert.ok(!src.includes('require('));
});
