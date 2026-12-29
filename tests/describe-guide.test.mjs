// Tests for describe.mjs --guide (prints the two reference files and nothing
// else, needs no schema, writes nothing) and for the example shapes at the end
// of the worksheet (a relation label, a journey step and a tour stop using the
// project's own table ids), plus the empty notes.json skeleton.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const SKILL_DIR = join(REPO, 'skills', 'dbplan');
const SCRIPTS = join(SKILL_DIR, 'scripts');
const DESCRIBE = join(SCRIPTS, 'describe.mjs');

const GUIDE = readFileSync(join(SKILL_DIR, 'references', 'writing-guide.md'), 'utf-8');
const FORMAT = readFileSync(join(SKILL_DIR, 'references', 'notes-format.md'), 'utf-8');

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function run(args, opts = {}) {
  return spawnSync(process.execPath, [DESCRIBE, ...args], { encoding: 'utf-8', ...opts });
}

function out(r) {
  return (r.stdout || '') + (r.stderr || '');
}

function newDir(t, prefix = 'dbplan guide test ') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf-8'));
}

const SQL = `create table authors (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);
create table books (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references authors(id) on delete cascade,
  title text not null,
  created_at timestamptz not null default now()
);
`;

// Scan and describe a small project, return its root folder.
function makeProject(t, sql = SQL) {
  const dir = newDir(t);
  mkdirSync(join(dir, 'supabase', 'migrations'), { recursive: true });
  writeFileSync(join(dir, 'supabase', 'migrations', '001_init.sql'), sql);
  let r = spawnSync(process.execPath, [join(SCRIPTS, 'scan.mjs'), dir], { encoding: 'utf-8' });
  assert.equal(r.status, 0, out(r));
  r = run([dir]);
  assert.equal(r.status, 0, out(r));
  return dir;
}

// ---------------------------------------------------------------------------
// --guide
// ---------------------------------------------------------------------------

test('--guide: prints both reference files and nothing else', (t) => {
  // Run from an empty folder: no project, no schema.
  const dir = newDir(t);
  const r = run(['--guide'], { cwd: dir });
  assert.equal(r.status, 0, out(r));
  assert.equal(r.stdout, GUIDE + FORMAT, 'stdout is exactly the two reference files');
  assert.equal(r.stderr, '', 'nothing on stderr');
});

test('--guide: needs no schema and writes nothing, even with a root argument', (t) => {
  const dir = newDir(t);
  const r = run([dir, '--guide']);
  assert.equal(r.status, 0, out(r));
  assert.equal(r.stdout, GUIDE + FORMAT);
  assert.deepEqual(readdirSync(dir), [], 'nothing written into the project folder');
});

test('--guide: is listed in --help', () => {
  const r = run(['--help']);
  assert.equal(r.status, 0, out(r));
  assert.ok(r.stdout.includes('--guide'), r.stdout);
});

// ---------------------------------------------------------------------------
// notes.json skeleton stays valid and empty
// ---------------------------------------------------------------------------

test('describe: the notes.json skeleton stays valid and empty', (t) => {
  const dir = makeProject(t);
  const notes = readJson(join(dir, 'dbplan', 'notes.json'));

  assert.equal(notes.audience, 'everyone');
  assert.deepEqual(notes.relations, {}, 'no relation labels invented');
  assert.deepEqual(notes.journeys, [], 'no journeys invented');
  assert.deepEqual(notes.tour, [], 'no tour invented');
  assert.deepEqual(Object.keys(notes.tables).sort(), ['authors', 'books']);
  for (const id of ['authors', 'books']) {
    assert.equal(notes.tables[id].summary, '', `${id} summary stays empty`);
    for (const [col, text] of Object.entries(notes.tables[id].columns)) {
      assert.equal(text, '', `${id}.${col} text stays empty`);
    }
  }
  const inAreas = notes.areas.flatMap((a) => a.tables);
  assert.deepEqual([...inAreas].sort(), ['authors', 'books'], 'each table in exactly one area');
  assert.equal(new Set(inAreas).size, inAreas.length);
});

// ---------------------------------------------------------------------------
// worksheet example shapes
// ---------------------------------------------------------------------------

test('worksheet: ends with an example using this project\'s own table ids', (t) => {
  const dir = makeProject(t);
  const ws = readFileSync(join(dir, 'dbplan', '.cache', 'worksheet.md'), 'utf-8');

  // The example section is the last section of the worksheet.
  const headers = ws.split('\n').filter((l) => l.startsWith('## '));
  assert.equal(headers[headers.length - 1], '## Example shapes', 'example section comes last');

  const tail = ws.slice(ws.indexOf('## Example shapes'));
  assert.ok(
    tail.includes('"relations": { "books.author_id": "belongs to" }'),
    `relation label uses this project's foreign key:\n${tail}`
  );
  assert.ok(
    tail.includes('{ "table": "books", "title": "What happens at this step", "note": "One short sentence.", "action": "write" }'),
    `journey step uses this project's table id:\n${tail}`
  );
  assert.ok(
    tail.includes('{ "table": "authors", "title": "Start here", "note": "One short sentence." }'),
    `tour stop uses this project's table id:\n${tail}`
  );

  // The ids come from the scanned schema, not from the docs example.
  assert.ok(!ws.includes('order_items'), 'no hardcoded docs example ids');
  assert.ok(!ws.includes('Brewline'), 'no hardcoded docs example project');
});

test('worksheet: example still appears when the schema has no foreign keys', (t) => {
  const dir = makeProject(
    t,
    'create table solo (id uuid primary key, note text);\n'
  );
  const ws = readFileSync(join(dir, 'dbplan', '.cache', 'worksheet.md'), 'utf-8');
  const headers = ws.split('\n').filter((l) => l.startsWith('## '));
  assert.equal(headers[headers.length - 1], '## Example shapes', 'example section comes last');
  const tail = ws.slice(ws.indexOf('## Example shapes'));
  assert.ok(tail.includes('(this schema has no foreign keys)'), tail);
  assert.ok(tail.includes('"table": "solo"'), tail);
});
