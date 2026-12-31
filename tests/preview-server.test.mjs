// Scoped tests for the generated migration-preview server and its runtime copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applySql } from '../skills/dbplan/scripts/lib/sql-schema.mjs';
import { emptySchema, finalize } from '../skills/dbplan/scripts/lib/model.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKILL = path.join(REPO, 'skills', 'dbplan');
const SERVE_ASSET = path.join(SKILL, 'assets', 'serve.mjs');
const PAGE = '<!doctype html><html><head><meta name="dbplan-token" content=""></head><body>map</body></html>';
const RUNTIME_FILES = ['preview.mjs', 'sql-schema.mjs', 'sql-tokens.mjs', 'model.mjs', 'changes.mjs', 'drift.mjs'];
const PREVIEW_FIXTURE = `export function previewMigration(schema, sql) {
  if (sql.includes('THROW_DRAFT')) throw new Error('engine echoed ' + sql);
  return {
    changes: [{ table: schema.tables[0].id, change: 'changed', details: ['sql length ' + sql.length] }],
    warnings: [{ message: 'preview warning' }],
    partial: false,
  };
}
`;

function schemaFixture() {
  const schema = emptySchema('postgres');
  applySql(schema, 'create table orders (id integer primary key);', { file: 'schema.sql', dialect: 'postgres' });
  finalize(schema);
  return schema;
}

function filesUnder(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function makeProject(t, { preview = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbplan-preview-'));
  const dbplan = path.join(dir, 'dbplan');
  fs.mkdirSync(path.join(dbplan, '.cache'), { recursive: true });
  fs.copyFileSync(SERVE_ASSET, path.join(dbplan, 'serve.mjs'));
  fs.writeFileSync(path.join(dbplan, 'index.html'), PAGE);
  fs.writeFileSync(path.join(dbplan, 'plan.json'), JSON.stringify({
    meta: { builtAt: '2026-12-31T00:00:00Z' },
    tables: [{ id: 'plan_only', name: 'plan_only' }],
    relations: [], areas: [], health: [],
  }));
  const schema = schemaFixture();
  const schemaPath = path.join(dbplan, '.cache', 'schema.json');
  const previewSchemaPath = path.join(dbplan, '.cache', 'preview-schema.json');
  fs.writeFileSync(schemaPath, JSON.stringify(schema, null, 2));
  fs.writeFileSync(previewSchemaPath, JSON.stringify(schema, null, 2));
  if (preview) {
    fs.mkdirSync(path.join(dbplan, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(dbplan, 'lib', 'preview.mjs'), PREVIEW_FIXTURE);
  }
  const proj = { dir, dbplan, schemaPath, previewSchemaPath, child: null };
  t.after(async () => {
    const child = proj.child;
    if (child && child.exitCode == null && child.signalCode == null) {
      child.kill('SIGTERM');
      await Promise.race([
        once(child, 'exit'),
        new Promise((resolve) => setTimeout(resolve, 5000)),
      ]);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return proj;
}

async function startServer(t, proj) {
  const child = spawn(process.execPath, [path.join(proj.dbplan, 'serve.mjs'), '--port', '0', '--no-ask'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proj.child = child;
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server did not start: ' + output)), 5000);
    const check = () => {
      const match = /127\.0\.0\.1:(\d+)/.exec(output);
      if (match) {
        clearTimeout(timer);
        resolve(Number(match[1]));
      } else if (child.exitCode != null) {
        clearTimeout(timer);
        reject(new Error('server exited: ' + output));
      }
    };
    child.stdout.on('data', check);
    child.stderr.on('data', check);
    child.once('exit', check);
    check();
  });
  return { port, output: () => output };
}

function request(port, { method = 'GET', route = '/', token = '', body = null } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { Host: '127.0.0.1:' + port };
    if (token) headers['x-dbplan-token'] = token;
    if (body != null) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = Buffer.byteLength(body);
    }
    const req = http.request({ host: '127.0.0.1', port, method, path: route, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    req.end(body == null ? undefined : body);
  });
}

async function pageToken(port) {
  const page = await request(port);
  assert.equal(page.status, 200);
  return /name="dbplan-token" content="([^"]+)"/.exec(page.body)[1];
}

function postPreview(port, token, body) {
  return request(port, {
    method: 'POST', route: '/api/preview', token,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

test('preview uses the built schema, returns the engine result, and does not persist the draft', async (t) => {
  const proj = makeProject(t);
  const { port } = await startServer(t, proj);
  const token = await pageToken(port);
  const before = fs.readFileSync(proj.previewSchemaPath, 'utf8');
  const scanBefore = fs.readFileSync(proj.schemaPath, 'utf8');
  const sql = 'alter table orders add column note text;';
  const res = await postPreview(port, token, { sql });
  assert.equal(res.status, 200, res.body);
  assert.deepEqual(JSON.parse(res.body), {
    changes: [{ table: 'orders', change: 'changed', details: ['sql length ' + sql.length] }],
    warnings: [{ message: 'preview warning' }],
    partial: false,
  });
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(fs.readFileSync(proj.previewSchemaPath, 'utf8'), before);
  assert.equal(fs.readFileSync(proj.schemaPath, 'utf8'), scanBefore);
  const hiddenDraft = 'draft-that-must-not-be-served-7f3a';
  const notFound = await postPreview(port, token, { sql: hiddenDraft });
  assert.equal(notFound.status, 200);
  const staticRes = await request(port, { route: '/draft.sql', token });
  assert.equal(staticRes.status, 404);
  assert.ok(!staticRes.body.includes(hiddenDraft));
  for (const name of filesUnder(proj.dbplan)) {
    assert.ok(!fs.readFileSync(name, 'utf8').includes(hiddenDraft), name);
  }
});

test('preview keeps the build baseline when the scan cache is replaced without a rebuild', async (t) => {
  const proj = makeProject(t);
  const { port } = await startServer(t, proj);
  const token = await pageToken(port);
  const baselineBefore = fs.readFileSync(proj.previewSchemaPath, 'utf8');
  const replacement = emptySchema('postgres');
  applySql(replacement, 'create table scan_only (id integer primary key);', { file: 'scan.sql', dialect: 'postgres' });
  finalize(replacement);
  fs.writeFileSync(proj.schemaPath, JSON.stringify(replacement, null, 2));

  const sql = 'alter table orders add column note text;';
  const res = await postPreview(port, token, { sql });
  assert.equal(res.status, 200, res.body);
  assert.deepEqual(JSON.parse(res.body), {
    changes: [{ table: 'orders', change: 'changed', details: ['sql length ' + sql.length] }],
    warnings: [{ message: 'preview warning' }],
    partial: false,
  });
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(fs.readFileSync(proj.previewSchemaPath, 'utf8'), baselineBefore);
  assert.equal(JSON.parse(fs.readFileSync(proj.schemaPath, 'utf8')).tables[0].id, 'scan_only');
});

test('preview keeps authentication and bounds input, with JSON errors that do not echo SQL', async (t) => {
  const proj = makeProject(t);
  const { port } = await startServer(t, proj);
  const token = await pageToken(port);
  const noToken = await postPreview(port, '', { sql: 'select 1' });
  assert.equal(noToken.status, 403);
  assert.deepEqual(Object.keys(JSON.parse(noToken.body)), ['message']);

  const malformed = await postPreview(port, token, '{"sql":"raw-draft-7f3a"');
  assert.equal(malformed.status, 400);
  assert.deepEqual(Object.keys(JSON.parse(malformed.body)), ['message']);
  assert.ok(!malformed.body.includes('raw-draft-7f3a'));

  const missing = await postPreview(port, token, {});
  assert.equal(missing.status, 400);
  assert.deepEqual(Object.keys(JSON.parse(missing.body)), ['message']);

  const tooBig = await postPreview(port, token, { sql: 'x'.repeat(70 * 1024) });
  assert.equal(tooBig.status, 413);
  assert.deepEqual(Object.keys(JSON.parse(tooBig.body)), ['message']);

  const secret = 'THROW_DRAFT raw-draft-7f3a';
  const failed = await postPreview(port, token, { sql: secret });
  assert.equal(failed.status, 500);
  assert.deepEqual(JSON.parse(failed.body), { message: 'The migration could not be previewed.' });
  assert.ok(!failed.body.includes(secret));
});

test('preview reports unavailable without optional runtime and leaves existing status behavior intact', async (t) => {
  const proj = makeProject(t, { preview: false });
  const { port } = await startServer(t, proj);
  const token = await pageToken(port);
  const res = await postPreview(port, token, { sql: 'select 1' });
  assert.equal(res.status, 503);
  assert.match(JSON.parse(res.body).message, /unavailable/i);
  const status = await request(port, { route: '/api/status', token });
  assert.equal(status.status, 200);
  assert.deepEqual(JSON.parse(status.body), { ask: false, engine: null, builtAt: '2026-12-31T00:00:00Z' });
});

test('build writes the preview baseline and copies only the preview runtime dependency closure', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbplan-preview-build-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const skillCopy = path.join(dir, 'skill');
  fs.cpSync(SKILL, skillCopy, { recursive: true });
  fs.writeFileSync(path.join(skillCopy, 'scripts', 'lib', 'preview.mjs'), PREVIEW_FIXTURE);
  const project = path.join(dir, 'project');
  fs.mkdirSync(path.join(project, 'dbplan', '.cache'), { recursive: true });
  const schema = schemaFixture();
  fs.writeFileSync(path.join(project, 'dbplan', '.cache', 'schema.json'), JSON.stringify(schema));
  const built = spawnSync(process.execPath, [path.join(skillCopy, 'scripts', 'build.mjs'), project], {
    encoding: 'utf8',
  });
  assert.equal(built.status, 0, built.stdout + built.stderr);
  const baseline = JSON.parse(fs.readFileSync(path.join(project, 'dbplan', '.cache', 'preview-schema.json'), 'utf8'));
  assert.deepEqual(baseline, schema);
  for (const name of RUNTIME_FILES) {
    assert.equal(fs.existsSync(path.join(project, 'dbplan', 'lib', name)), true, name);
  }
  for (const name of ['files.mjs', 'health.mjs', 'plan.mjs', 'live.mjs']) {
    assert.equal(fs.existsSync(path.join(project, 'dbplan', 'lib', name)), false, name);
  }
});
