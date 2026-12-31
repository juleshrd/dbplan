// Tests for the Brewline demo: run the full pipeline (make.mjs) on a temp
// copy of the demo and the skill, so nothing is written inside the
// repository, and check the exact shape of the resulting plan.json: table
// counts, relation counts, findings by check, coverage and a clean build.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');

// A temp copy of demo/ plus the skill (scripts and assets), keeping the
// relative layout make.mjs expects. demo/brewline/dbplan is left out: it is
// generated output, not part of a fresh clone.
const WORK = mkdtempSync(join(tmpdir(), 'dbplan demo test '));
after(() => rmSync(WORK, { recursive: true, force: true }));

const DEMO = join(WORK, 'demo');
const BREWLINE = join(DEMO, 'brewline');
const DBPLAN_DIR = join(BREWLINE, 'dbplan');

const GENERATED = join(REPO, 'demo', 'brewline', 'dbplan');
cpSync(join(REPO, 'demo'), DEMO, {
  recursive: true,
  filter: (src) => src !== GENERATED && !src.startsWith(GENERATED + sep),
});
cpSync(join(REPO, 'skills', 'dbplan'), join(WORK, 'skills', 'dbplan'), { recursive: true });

// A minimal environment for the scripts: no engine markers, but the
// variables a Windows process needs to start at all.
function cleanEnv() {
  const env = { PATH: process.env.PATH || process.env.Path || '' };
  for (const k of ['HOME', 'USERPROFILE', 'SYSTEMROOT', 'TEMP', 'TMP']) {
    if (process.env[k]) env[k] = process.env[k];
  }
  return env;
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf-8'));
}

// Run make.mjs once for all tests in this file.
let plan = null;
let buildOutput = '';

function ensureBuilt() {
  if (plan) return;
  const r = spawnSync(process.execPath, [join(DEMO, 'make.mjs')], {
    encoding: 'utf-8',
    cwd: WORK,
    env: cleanEnv(),
  });
  assert.equal(r.status, 0, `make.mjs failed:\n${r.stdout}\n${r.stderr}`);
  buildOutput = r.stdout + r.stderr;
  plan = readJson(join(DBPLAN_DIR, 'plan.json'));
}

test('demo: make.mjs runs the full pipeline', () => {
  ensureBuilt();
  assert.ok(existsSync(join(DBPLAN_DIR, 'plan.json')), 'plan.json written');
  assert.ok(existsSync(join(DBPLAN_DIR, 'index.html')), 'index.html written');
  assert.ok(existsSync(join(DBPLAN_DIR, 'notes.json')), 'notes.json copied');
  assert.ok(existsSync(join(DBPLAN_DIR, 'recent.json')), 'recent.json copied');
});

test('demo: build output has no ✗ errors', () => {
  ensureBuilt();
  assert.ok(!buildOutput.includes('✗'), `no ✗ in build output:\n${buildOutput}`);
});

test('demo: 18 real tables, 1 view, 1 external, 20 in the plan', () => {
  ensureBuilt();
  const real = plan.tables.filter((t) => !t.external && t.kind === 'table');
  const views = plan.tables.filter((t) => t.kind === 'view');
  const external = plan.tables.filter((t) => t.external);
  assert.equal(real.length, 18, '18 real tables');
  assert.equal(views.length, 1, '1 view');
  assert.equal(external.length, 1, '1 external table (auth.users)');
  assert.equal(plan.tables.length, 20, '20 tables in the plan');
  assert.equal(external[0].id, 'auth.users');
  assert.equal(views[0].id, 'customer_order_summary');
});

test('demo: exact table ids', () => {
  ensureBuilt();
  const ids = plan.tables.map((t) => t.id).sort();
  assert.deepEqual(ids, [
    'addresses',
    'audit_log',
    'auth.users',
    'coffees',
    'customer_order_summary',
    'customers',
    'deliveries',
    'grinds',
    'order_items',
    'orders',
    'pauses',
    'payments',
    'plans',
    'refunds',
    'roast_batches',
    'shipments',
    'subscription_items',
    'subscriptions',
    'support_tickets',
    'tastes',
  ]);
});

test('demo: exact relation counts', () => {
  ensureBuilt();
  assert.equal(plan.relations.length, 31, '31 relations total');
  const fk = plan.relations.filter((r) => r.kind !== 'reads');
  const reads = plan.relations.filter((r) => r.kind === 'reads');
  const inferred = plan.relations.filter((r) => r.inferred);
  const oneToOne = plan.relations.filter((r) => r.kind === 'one-to-one');
  const manyToOne = plan.relations.filter((r) => r.kind === 'many-to-one');
  assert.equal(fk.length, 29, '29 foreign key relations');
  assert.equal(reads.length, 2, '2 view read relations');
  assert.equal(inferred.length, 1, '1 inferred relation');
  assert.equal(oneToOne.length, 3, '3 one-to-one relations');
  assert.equal(manyToOne.length, 26, '26 many-to-one relations');
  // The inferred relation is deliveries.customer_id -> customers.
  assert.equal(inferred[0].id, 'deliveries.customer_id');
  assert.equal(inferred[0].to, 'customers');
  // The view reads customers and orders.
  assert.deepEqual(
    reads.map((r) => r.to).sort(),
    ['customers', 'orders']
  );
});

test('demo: exact findings by check, each deliberate mistake found once', () => {
  ensureBuilt();
  const byCheck = {};
  for (const f of plan.health) byCheck[f.check] = (byCheck[f.check] || 0) + 1;
  assert.deepEqual(byCheck, {
    'policy-open-write': 1,
    'rls-off': 1,
    'money-float': 1,
    'policy-open-read': 1,
    'fk-no-index': 1,
    'rls-no-policy': 1,
    'missing-foreign-key': 1,
    'unused-table': 1,
  });
});

test('demo: exact findings by severity', () => {
  ensureBuilt();
  const bySev = { high: 0, medium: 0, low: 0 };
  for (const f of plan.health) bySev[f.severity]++;
  assert.deepEqual(bySev, { high: 2, medium: 3, low: 3 });
});

test('demo: the two high findings are the open delete policy and the missing RLS', () => {
  ensureBuilt();
  const high = plan.health.filter((f) => f.severity === 'high');
  assert.equal(high.length, 2);
  const checks = high.map((f) => f.check).sort();
  assert.deepEqual(checks, ['policy-open-write', 'rls-off']);
  const tables = high.map((f) => f.table).sort();
  assert.deepEqual(tables, ['addresses', 'refunds']);
});

test('demo: 100% described, no gaps', () => {
  ensureBuilt();
  assert.deepEqual(plan.coverage.tables, { described: 20, total: 20 });
  assert.deepEqual(plan.coverage.columns, { described: 132, total: 132 });
});

test('demo: 5 areas, each table in exactly one', () => {
  ensureBuilt();
  assert.equal(plan.areas.length, 5);
  const allTables = plan.areas.flatMap((a) => a.tables);
  assert.equal(allTables.length, 20, 'all 20 tables are in an area');
  assert.equal(new Set(allTables).size, 20, 'each table in exactly one area');
  const areaIds = plan.areas.map((a) => a.id).sort();
  assert.deepEqual(areaIds, ['catalog', 'ops', 'people', 'sales', 'subscriptions']);
});

test('demo: 9 enums, 3 functions, 2 journeys, 5 tour stops, 3 recent tasks', () => {
  ensureBuilt();
  assert.equal(plan.enums.length, 9, '9 enums');
  assert.equal(plan.functions.length, 3, '3 functions');
  assert.equal(plan.journeys.length, 2, '2 journeys');
  assert.equal(plan.tour.length, 5, '5 tour stops');
  assert.equal(plan.recent.tasks.length, 3, '3 recent tasks');
});

test('demo: the rename migration worked (grinds, not grind_options)', () => {
  ensureBuilt();
  const ids = plan.tables.map((t) => t.id);
  assert.ok(ids.includes('grinds'), 'grinds exists');
  assert.ok(!ids.includes('grind_options'), 'grind_options was renamed away');
});

test('demo: the add-column migration worked (payments.refunded_at)', () => {
  ensureBuilt();
  const payments = plan.tables.find((t) => t.id === 'payments');
  assert.ok(payments.columns.some((c) => c.name === 'refunded_at'), 'payments has refunded_at');
});

test('demo: 8 dated migration files', () => {
  ensureBuilt();
  const sources = plan.meta.sources.filter((s) => s.kind === 'sql');
  assert.equal(sources.length, 8, '8 SQL migration files');
  for (const s of sources) {
    assert.ok(/^\d{8}_\d{4}_/.test(s.file.split('/').pop()), `${s.file} is dated`);
  }
});

test('demo: make.mjs --out writes a single file with no absolute path', (t) => {
  ensureBuilt();
  const outFile = join(WORK, 'test-out.html');
  t.after(() => rmSync(outFile, { force: true }));
  const r = spawnSync(process.execPath, [join(DEMO, 'make.mjs'), '--out', outFile], {
    encoding: 'utf-8',
    cwd: WORK,
    env: cleanEnv(),
  });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(outFile), 'output file written');
  const html = readFileSync(outFile, 'utf-8');
  assert.ok(!html.includes(WORK), 'no absolute temp path in the single file');
  assert.ok(!html.includes(REPO), 'no absolute repo path in the single file');
  const home = homedir();
  if (home && home.length > 1) {
    assert.ok(!html.includes(home), 'no home directory path in the single file');
  }
  // The embedded plan is still valid JSON.
  const m = html.match(/<script type="application\/json" id="plan">([\s\S]*?)<\/script>/);
  assert.ok(m, 'plan script element present');
  const embedded = JSON.parse(m[1]);
  assert.equal(embedded.meta.root, '', 'root is blanked');
  assert.equal(embedded.meta.exported, true, 'exported marker present');
  for (const key of ['areas', 'tables', 'relations', 'journeys', 'tour', 'health', 'checks', 'recent']) {
    assert.deepEqual(embedded[key], plan[key], `${key} preserved`);
  }
  assert.equal(embedded.tables.length, 20, 'all tables present');
});
