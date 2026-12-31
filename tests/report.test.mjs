// Integration tests for the read-only Git migration report.
// The repositories and all Git mutations exist only inside temporary test folders.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseReportArgs } from '../skills/dbplan/scripts/report.mjs';
import {
  REPORT_LIMITS,
  renderMarkdown,
} from '../skills/dbplan/scripts/lib/report.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(REPO, 'skills', 'dbplan', 'scripts', 'report.mjs');

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf-8' });
}

function newDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeRepo(t) {
  const dir = newDir(t, 'dbplan report repo ');
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.email', 'report@example.com']);
  git(dir, ['config', 'user.name', 'Report Test']);
  return dir;
}

function write(root, path, content) {
  const full = join(root, ...path.split('/'));
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function commitAll(root, message) {
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', message]);
  return git(root, ['rev-parse', 'HEAD']).trim();
}

function runReport(args, env = process.env) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf-8',
    timeout: 120000,
    env,
  });
}

function output(result) {
  return (result.stdout || '') + (result.stderr || '');
}

const BASE_SQL = `create table customers (
  id uuid primary key
);
`;

const HEAD_SQL = `${BASE_SQL}alter table customers add column email text;
create table refunds (
  id uuid primary key
);
`;

test('report: exact deterministic JSON, table-level usage, touched files and no project writes', (t) => {
  const repo = makeRepo(t);
  write(repo, 'supabase/migrations/001_init.sql', BASE_SQL);
  write(repo, 'src/app.ts', "db.from('customers').select('*');\n");
  write(repo, 'README.md', 'base\n');
  write(repo, 'old.txt', 'remove me\n');
  write(repo, '.env', 'PASSWORD=base-secret\n');
  const base = commitAll(repo, 'Base');

  write(repo, 'supabase/migrations/001_init.sql', HEAD_SQL);
  write(repo, 'src/app.ts', "db.from('customers').insert({ email: 'a@example.com' });\n");
  write(repo, 'README.md', 'head\n');
  write(repo, 'docs/new.md', '# New\n');
  write(repo, '.env', 'PASSWORD=head-secret\n');
  write(
    repo,
    'supabase/migrations/credentials.sql',
    'create table should_not_appear (id uuid primary key);\n-- password=sql-secret\n'
  );
  rmSync(join(repo, 'old.txt'));
  const head = commitAll(repo, 'Head');

  const temporary = newDir(t, 'dbplan report temporary ');
  const env = { ...process.env, TMPDIR: temporary, TMP: temporary, TEMP: temporary };
  const args = [repo, '--base', base, '--head', 'HEAD', '--json'];
  const first = runReport(args, env);
  assert.equal(first.status, 0, output(first));
  assert.equal(first.stderr, '');

  const expected = {
    version: 1,
    base: { ref: base, commit: base },
    head: { ref: 'HEAD', commit: head },
    changes: [
      {
        table: 'customers',
        change: 'changed',
        details: ['Added column email'],
        impact: {
          level: 'table',
          usageTotal: 2,
          usage: [
            { file: 'src/app.ts', line: 1, op: 'read', how: 'supabase', snapshot: 'base' },
            { file: 'src/app.ts', line: 1, op: 'write', how: 'supabase', snapshot: 'head' },
          ],
        },
      },
      {
        table: 'refunds',
        change: 'new',
        details: ['Created table refunds'],
        impact: { level: 'table', usageTotal: 0, usage: [] },
      },
    ],
    files: [
      { file: 'README.md', status: 'modified' },
      { file: 'docs/new.md', status: 'added' },
      { file: 'old.txt', status: 'deleted' },
      { file: 'src/app.ts', status: 'modified' },
      { file: 'supabase/migrations/001_init.sql', status: 'modified' },
    ],
    warnings: [
      {
        snapshot: 'report',
        file: null,
        line: null,
        message: 'Skipped 2 touched paths that were sensitive, links, submodules or unsafe.',
      },
    ],
    notes: [],
  };
  assert.deepEqual(JSON.parse(first.stdout), expected);
  assert.equal(first.stdout, JSON.stringify(expected, null, 2) + '\n');

  const second = runReport(args, env);
  assert.equal(second.status, 0, output(second));
  assert.equal(second.stdout, first.stdout);
  assert.deepEqual(readdirSync(temporary), []);
  assert.equal(existsSync(join(repo, 'dbplan')), false);
  for (const secret of ['base-secret', 'head-secret', 'sql-secret', 'should_not_appear', '.env', 'credentials.sql']) {
    assert.equal(first.stdout.includes(secret), false, `report leaked ${secret}`);
  }
});

test('report: needs no temporary directory and leaves scanned source unchanged', (t) => {
  const repo = makeRepo(t);
  write(repo, 'schema.sql', BASE_SQL);
  write(repo, 'src/app.ts', "db.from('customers').select('*');\n");
  const base = commitAll(repo, 'Base');
  write(repo, 'schema.sql', HEAD_SQL);
  const head = commitAll(repo, 'Head');
  const sourcePath = join(repo, 'src/app.ts');
  const sourceBefore = readFileSync(sourcePath, 'utf8');
  const temporaryFile = join(repo, 'temporary-file');
  write(repo, 'temporary-file', 'keep this file unchanged\n');
  const env = { ...process.env, TMPDIR: temporaryFile, TMP: temporaryFile, TEMP: temporaryFile };

  const result = runReport([repo, '--base', base, '--head', head, '--json'], env);
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(JSON.parse(result.stdout).changes.map((change) => change.table), ['customers', 'refunds']);
  assert.equal(readFileSync(sourcePath, 'utf8'), sourceBefore);
  assert.equal(readFileSync(temporaryFile, 'utf8'), 'keep this file unchanged\n');
  assert.equal(existsSync(join(repo, 'dbplan')), false);
});

test('report: Markdown escapes project text and masks common secret shapes', () => {
  const report = {
    version: 1,
    base: { ref: 'main', commit: 'a'.repeat(40) },
    head: { ref: 'feature', commit: 'b'.repeat(40) },
    changes: [
      {
        table: 'odd](https://evil.example)\n<script>alert(1)</script>',
        change: 'changed',
        details: ['Added column `x` [link](https://evil.example)'],
        impact: {
          level: 'table',
          usageTotal: 1,
          usage: [
            { file: 'src/<img>.ts', line: 2, op: 'read', how: 'sql', snapshot: 'head' },
          ],
        },
      },
    ],
    files: [{ file: 'bad](x).md', status: 'modified' }],
    warnings: [
      {
        snapshot: 'head',
        file: null,
        line: null,
        message: 'password=hunter2\n[click](https://evil.example)',
      },
    ],
    notes: [],
  };
  const markdown = renderMarkdown(report);
  assert.equal(markdown, renderMarkdown(report));
  assert.ok(markdown.includes('Usage is matched at table level only. It does not prove column-level impact.'));
  assert.ok(markdown.includes('&lt;script&gt;alert\\(1\\)&lt;/script&gt;'));
  assert.equal(markdown.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), false);
  assert.ok(markdown.includes('src/&lt;img&gt;.ts'));
  assert.ok(markdown.includes('\\[click\\]\\(https://evil.example\\)'));
  assert.ok(markdown.includes('password=\\*\\*\\*'));
  assert.equal(markdown.includes('<script>'), false);
  assert.equal(markdown.includes('<img>'), false);
  assert.equal(markdown.includes(']('), false);
  assert.equal(markdown.includes('hunter2'), false);
});

test('report: argument parsing and help are exact', () => {
  assert.deepEqual(
    parseReportArgs(['repo', '--base', 'main', '--head=HEAD', '--json']),
    { root: 'repo', base: 'main', head: 'HEAD', json: true, help: false }
  );
  assert.throws(
    () => parseReportArgs(['repo', '--base', 'main']),
    { message: 'Option --head is required. Run with --help.' }
  );
  assert.throws(
    () => parseReportArgs(['repo', '--base', '--head', 'HEAD']),
    { message: 'Option --base needs a value.' }
  );
  assert.throws(
    () => parseReportArgs(['repo', '--base', 'main', '--head', 'HEAD', '--json', '--json']),
    { message: 'Option --json was given more than once.' }
  );
  const help = runReport(['--help']);
  assert.equal(help.status, 0, output(help));
  assert.ok(help.stdout.startsWith('Usage: node report.mjs <project-root> --base <git-ref> --head <git-ref> [--json]\n'));
  assert.equal(help.stderr, '');
});

test('report: rejects option-like refs and refs that do not resolve to commits', (t) => {
  const repo = makeRepo(t);
  write(repo, 'README.md', 'base\n');
  commitAll(repo, 'Base');

  const injectedPath = join(repo, 'should-not-exist');
  const injected = runReport([repo, `--base=--output=${injectedPath}`, '--head', 'HEAD']);
  assert.equal(injected.status, 1);
  assert.equal(injected.stdout, '');
  assert.equal(injected.stderr, 'Error: Invalid base ref.\n');
  assert.equal(existsSync(injectedPath), false);

  const tree = git(repo, ['rev-parse', 'HEAD^{tree}']).trim();
  const notCommit = runReport([repo, '--base', tree, '--head', 'HEAD', '--json']);
  assert.equal(notCommit.status, 1);
  assert.equal(notCommit.stdout, '');
  assert.equal(notCommit.stderr, 'Error: Cannot resolve base ref to a commit.\n');
});

test('report: ignores a symlinked schema without reading its target', {
  skip: process.platform === 'win32' && 'creating a file symlink needs extra privileges on Windows',
}, (t) => {
  const repo = makeRepo(t);
  write(repo, 'README.md', 'base\n');
  const base = commitAll(repo, 'Base');
  const outside = newDir(t, 'dbplan report outside ');
  const outsideSchema = join(outside, 'outside.sql');
  writeFileSync(outsideSchema, 'create table outside_secret (id uuid primary key);\n');
  symlinkSync(outsideSchema, join(repo, 'schema.sql'), 'file');
  commitAll(repo, 'Symlink');

  const result = runReport([repo, '--base', base, '--head', 'HEAD', '--json']);
  assert.equal(result.status, 0, output(result));
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.changes, []);
  assert.deepEqual(report.files, []);
  assert.deepEqual(report.warnings, [
    {
      snapshot: 'report',
      file: null,
      line: null,
      message: 'Skipped 1 touched paths that were sensitive, links, submodules or unsafe.',
    },
  ]);
  assert.deepEqual(report.notes, [
    { snapshot: 'base', message: 'No database schema sources found' },
    { snapshot: 'head', message: 'No database schema sources found' },
  ]);
  assert.equal(result.stdout.includes('outside_secret'), false);
});

test('report: skips a file over the size bound and reports the exact warning', (t) => {
  const repo = makeRepo(t);
  write(repo, 'README.md', 'base\n');
  const base = commitAll(repo, 'Base');
  write(repo, 'schema.sql', `-- ${'x'.repeat(REPORT_LIMITS.fileBytes)}\ncreate table too_big (id uuid primary key);\n`);
  commitAll(repo, 'Large schema');

  const result = runReport([repo, '--base', base, '--head', 'HEAD', '--json']);
  assert.equal(result.status, 0, output(result));
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.changes, []);
  assert.deepEqual(report.files, [{ file: 'schema.sql', status: 'added' }]);
  assert.deepEqual(report.warnings, [
    {
      snapshot: 'head',
      file: 'schema.sql',
      line: null,
      message: 'File exceeds the 1 MiB limit and was not scanned.',
    },
  ]);
  assert.equal(result.stdout.includes('too_big'), false);
});

test('report: scans a schema in a hidden directory', (t) => {
  const repo = makeRepo(t);
  write(repo, '.hidden/schema.sql', BASE_SQL);
  const base = commitAll(repo, 'Base');
  write(repo, '.hidden/schema.sql', `${BASE_SQL}alter table customers add column email text;\n`);
  commitAll(repo, 'Head');

  const result = runReport([repo, '--base', base, '--head', 'HEAD', '--json']);
  assert.equal(result.status, 0, output(result));
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.changes.map((change) => ({
    table: change.table,
    change: change.change,
    details: change.details,
  })), [
    { table: 'customers', change: 'changed', details: ['Added column email'] },
  ]);
  assert.deepEqual(report.files, [{ file: '.hidden/schema.sql', status: 'modified' }]);
});
