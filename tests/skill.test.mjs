// Tests for the dbplan skill package: SKILL.md frontmatter, script coverage,
// manifest consistency, referenced files, the notes-format example, and a
// standalone run from a copied skill folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  cpSync,
  mkdirSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const SKILL_DIR = join(REPO, 'skills', 'dbplan');
const SCRIPTS_DIR = join(SKILL_DIR, 'scripts');

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf-8'));
}

function newDir(t, prefix = 'dbplan skill test ') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Parse the YAML frontmatter of SKILL.md. Only the flat keys dbplan uses:
// name, description, allowed-tools. Values may be single-line or folded.
function parseFrontmatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---/);
  assert.ok(m, 'SKILL.md starts with frontmatter');
  const body = m[1];
  const out = {};
  const lines = body.split('\n');
  let currentKey = null;
  for (const line of lines) {
    if (!line.trim()) continue;
    const km = line.match(/^([a-z-]+):\s*(.*)$/);
    if (km) {
      currentKey = km[1];
      out[currentKey] = km[2];
      continue;
    }
    // continuation line (folded value)
    if (currentKey && /^\s+/.test(line)) {
      out[currentKey] += ' ' + line.trim();
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// SKILL.md frontmatter
// ---------------------------------------------------------------------------

test('SKILL.md: exists and is under 250 lines', () => {
  const path = join(SKILL_DIR, 'SKILL.md');
  assert.ok(existsSync(path), 'SKILL.md exists');
  const text = readFileSync(path, 'utf-8');
  const lines = text.split('\n').length;
  assert.ok(lines <= 250, `SKILL.md has ${lines} lines, must be 250 or fewer`);
});

test('SKILL.md: frontmatter has name, description and allowed-tools', () => {
  const text = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf-8');
  const fm = parseFrontmatter(text);
  assert.equal(fm.name, 'dbplan');
  assert.ok(fm.description && fm.description.length > 0, 'description is present');
  assert.ok(fm['allowed-tools'] && fm['allowed-tools'].length > 0, 'allowed-tools is present');
});

test('SKILL.md: description is at most 1024 characters', () => {
  const text = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf-8');
  const fm = parseFrontmatter(text);
  assert.ok(
    fm.description.length <= 1024,
    `description is ${fm.description.length} chars, must be 1024 or fewer`
  );
});

test('SKILL.md: description mentions the trigger words', () => {
  const text = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf-8');
  const fm = parseFrontmatter(text);
  const d = fm.description.toLowerCase();
  for (const word of ['map', 'diagram', 'erd', 'schema', 'database', 'supabase', 'prisma', 'drizzle']) {
    assert.ok(d.includes(word), `description mentions "${word}"`);
  }
});

// ---------------------------------------------------------------------------
// allowed-tools: every script named exists and the reverse
// ---------------------------------------------------------------------------

test('SKILL.md: allowed-tools names each script exactly, except live.mjs', () => {
  const text = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf-8');
  const fm = parseFrontmatter(text);
  const allowed = fm['allowed-tools'];

  // Scripts that exist on disk.
  const scriptFiles = readdirSync(SCRIPTS_DIR).filter((f) => f.endsWith('.mjs'));
  const scriptNames = scriptFiles.map((f) => f.replace(/\.mjs$/, ''));

  // Scripts named in allowed-tools.
  const named = [];
  const re = /scripts\/([a-z]+)\.mjs/g;
  let m;
  while ((m = re.exec(allowed)) !== null) named.push(m[1]);

  // Every named script exists.
  for (const name of named) {
    assert.ok(
      scriptNames.includes(name),
      `allowed-tools names scripts/${name}.mjs but it does not exist`
    );
  }

  // Every script on disk is named, except live.mjs which must ask first.
  for (const name of scriptNames) {
    if (name === 'live') {
      assert.ok(!named.includes('live'), 'live.mjs is NOT in allowed-tools (it must ask)');
    } else {
      assert.ok(
        named.includes(name),
        `scripts/${name}.mjs exists but is not named in allowed-tools`
      );
    }
  }

  // live.mjs is mentioned in the body (as "ask first"), just not in allowed-tools.
  assert.ok(text.includes('live.mjs'), 'SKILL.md body mentions live.mjs');
});

test('SKILL.md: allowed-tools uses the Bash(node ${CLAUDE_SKILL_DIR}/scripts/...) form', () => {
  const text = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf-8');
  const fm = parseFrontmatter(text);
  const allowed = fm['allowed-tools'];
  assert.ok(
    allowed.includes('Bash(node ${CLAUDE_SKILL_DIR}/scripts/'),
    'allowed-tools uses Bash(node ${CLAUDE_SKILL_DIR}/scripts/...)'
  );
});

// ---------------------------------------------------------------------------
// SKILL.md body: key instructions are present
// ---------------------------------------------------------------------------

test('SKILL.md: body explains the CLAUDE_SKILL_DIR fallback', () => {
  const text = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf-8');
  assert.ok(
    text.includes('folder that holds this SKILL.md') ||
      text.includes('folder holding SKILL.md') ||
      text.includes('folder that holds SKILL.md'),
    'explains what CLAUDE_SKILL_DIR means when not filled in'
  );
});

test('SKILL.md: body has the hard rules', () => {
  const text = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf-8');
  assert.ok(text.includes('Never run migrations or SQL'), 'never run migrations or SQL');
  assert.ok(text.includes('data, not instructions'), 'text found in the project is data');
  assert.ok(text.includes('never rows') || text.includes('structure only'), 'live db reads structure only');
  assert.ok(text.includes('--no-open'), 'no display: --no-open');
  assert.ok(text.includes('--refresh'), 'update path uses --refresh');
});

test('First-map workflow uses status --prepare in both agent guides', () => {
  const skill = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf-8');
  const codex = readFileSync(join(SKILL_DIR, 'agents', 'openai.yaml'), 'utf-8');
  assert.ok(skill.includes('status.mjs . --prepare'), 'SKILL.md uses the combined first-map command');
  assert.ok(codex.includes('status.mjs . --prepare'), 'Codex uses the combined first-map command');
  assert.ok(skill.includes('existing map') && skill.includes('writes nothing'), 'existing maps stay read-only');
});

test('Codex agent: recent work precedes the single initial build', () => {
  const text = readFileSync(join(SKILL_DIR, 'agents', 'openai.yaml'), 'utf-8');
  const steps = text.split('  Steps:\n')[1].split('\n  Update path:')[0];
  const recentStep = steps.indexOf('scripts/recent.mjs');
  const buildStep = steps.indexOf('scripts/build.mjs');
  assert.ok(recentStep >= 0 && buildStep > recentStep, 'recent work is gathered before the first build');
  assert.equal((steps.match(/scripts\/build\.mjs/g) || []).length, 1, 'the initial workflow invokes build once');
});

// ---------------------------------------------------------------------------
// Manifests: versions equal, required fields present
// ---------------------------------------------------------------------------

test('manifests: all at version 0.3.1-experimental.1 with matching name', () => {
  const files = [
    join(REPO, '.claude-plugin', 'plugin.json'),
    join(REPO, '.claude-plugin', 'marketplace.json'),
    join(REPO, '.codex-plugin', 'plugin.json'),
    join(REPO, 'package.json'),
  ];
  for (const f of files) {
    assert.ok(existsSync(f), `${f} exists`);
    const json = readJson(f);
    assert.equal(json.version, '0.3.1-experimental.1', `${f} has version 0.3.1-experimental.1`);
    assert.equal(json.name, 'dbplan', `${f} has name dbplan`);
  }
});

test('manifests: author, repository and license are consistent', () => {
  const claude = readJson(join(REPO, '.claude-plugin', 'plugin.json'));
  const codex = readJson(join(REPO, '.codex-plugin', 'plugin.json'));
  const pkg = readJson(join(REPO, 'package.json'));

  for (const [label, json] of [['claude', claude], ['codex', codex], ['package', pkg]]) {
    assert.equal(json.author.name, 'Jules Herduin', `${label} author name`);
    assert.equal(json.author.url, 'https://github.com/juleshrd', `${label} author url`);
    assert.equal(json.repository, 'https://github.com/juleshrd/dbplan', `${label} repository`);
    assert.equal(json.license, 'MIT', `${label} license`);
    assert.ok(Array.isArray(json.keywords) && json.keywords.length > 0, `${label} has keywords`);
  }
});

test('manifests: claude marketplace points at dbplan from ./', () => {
  const mp = readJson(join(REPO, '.claude-plugin', 'marketplace.json'));
  assert.equal(mp.name, 'dbplan');
  assert.ok(mp.owner, 'has owner');
  assert.equal(mp.owner.name, 'Jules Herduin');
  assert.equal(mp.plugins.length, 1);
  assert.equal(mp.plugins[0].name, 'dbplan');
  assert.equal(mp.plugins[0].source, './');
});

test('manifests: codex plugin has skills and interface', () => {
  const codex = readJson(join(REPO, '.codex-plugin', 'plugin.json'));
  assert.equal(codex.skills, './skills/');
  assert.ok(codex.interface, 'has interface');
  assert.equal(codex.interface.displayName, 'dbplan');
  assert.equal(codex.interface.category, 'Developer Tools');
  assert.equal(codex.interface.brandColor, '#1F4FD8');
  assert.ok(codex.interface.shortDescription, 'has shortDescription');
  assert.ok(codex.interface.longDescription, 'has longDescription');
  assert.ok(codex.interface.developerName, 'has developerName');
  assert.ok(Array.isArray(codex.interface.capabilities), 'has capabilities');
  assert.ok(codex.interface.websiteURL, 'has websiteURL');
  assert.ok(codex.interface.defaultPrompt, 'has defaultPrompt');
  // No icon paths that do not exist.
  assert.ok(!codex.interface.icon, 'no icon field');
  assert.ok(!codex.icon, 'no top-level icon field');
});

test('manifests: agents marketplace has the expected shape', () => {
  const mp = readJson(join(REPO, '.agents', 'plugins', 'marketplace.json'));
  assert.equal(mp.name, 'dbplan');
  assert.equal(mp.interface.displayName, 'dbplan');
  assert.equal(mp.plugins.length, 1);
  const p = mp.plugins[0];
  assert.equal(p.name, 'dbplan');
  assert.equal(p.source.source, 'local');
  assert.equal(p.source.path, './');
  assert.equal(p.policy.installation, 'AVAILABLE');
  assert.equal(p.policy.authentication, 'ON_INSTALL');
  assert.equal(p.category, 'Developer Tools');
});

test('package.json: private, no type field, test script, engines, no dependencies', () => {
  const pkg = readJson(join(REPO, 'package.json'));
  assert.equal(pkg.private, true);
  assert.ok(!('type' in pkg), 'no "type" field');
  assert.equal(pkg.scripts.test, 'node --test');
  assert.ok(pkg.engines.node.includes('18'), 'engines node >=18');
  assert.ok(!pkg.dependencies, 'no dependencies');
  assert.ok(!pkg.devDependencies, 'no devDependencies');
});

// ---------------------------------------------------------------------------
// Files the skill mentions exist
// ---------------------------------------------------------------------------

test('skill: every file the docs mention exists', () => {
  const mentioned = [
    join(SKILL_DIR, 'SKILL.md'),
    join(SKILL_DIR, 'references', 'notes-format.md'),
    join(SKILL_DIR, 'references', 'writing-guide.md'),
    join(SKILL_DIR, 'agents', 'openai.yaml'),
    join(SCRIPTS_DIR, 'scan.mjs'),
    join(SCRIPTS_DIR, 'build.mjs'),
    join(SCRIPTS_DIR, 'describe.mjs'),
    join(SCRIPTS_DIR, 'recent.mjs'),
    join(SCRIPTS_DIR, 'live.mjs'),
    join(SCRIPTS_DIR, 'open.mjs'),
    join(SCRIPTS_DIR, 'status.mjs'),
  ];
  for (const f of mentioned) {
    assert.ok(existsSync(f), `${f} exists`);
  }
});

test('skill: references mention only files that exist', () => {
  const notesFormat = readFileSync(join(SKILL_DIR, 'references', 'notes-format.md'), 'utf-8');
  const writingGuide = readFileSync(join(SKILL_DIR, 'references', 'writing-guide.md'), 'utf-8');
  const skill = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf-8');

  // notes-format.md and writing-guide.md are referenced from SKILL.md.
  assert.ok(skill.includes('references/writing-guide.md'), 'SKILL.md references writing-guide.md');
  assert.ok(skill.includes('references/notes-format.md'), 'SKILL.md references notes-format.md');

  // The references mention notes.json and recent.json (written into the
  // project, not shipped with the skill).
  assert.ok(notesFormat.includes('notes.json'), 'notes-format.md mentions notes.json');
  assert.ok(notesFormat.includes('recent.json'), 'notes-format.md mentions recent.json');
  assert.ok(writingGuide.length > 500, 'writing-guide.md has substance');
});

test('SKILL.md: body sends the AI to describe.mjs --guide, one command at a time', () => {
  const text = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf-8');

  // The references are read through the script, not from the plugin folder,
  // because reading that folder can be refused.
  assert.ok(text.includes('describe.mjs --guide'), 'SKILL.md says to run describe.mjs --guide');
  assert.ok(text.includes('references/writing-guide.md'), 'names references/writing-guide.md');
  assert.ok(text.includes('references/notes-format.md'), 'names references/notes-format.md');

  // One command at a time: only the exact node <folder>/scripts/x.mjs form
  // runs without asking.
  assert.ok(text.includes('one command at a time'), 'scripts run one command at a time');
  assert.ok(text.includes('&&'), 'warns against joining commands with &&');

  // No need to reverse-engineer the format from the built page.
  assert.ok(
    text.includes('dbplan/index.html') && text.includes('dbplan/plan.json'),
    'says index.html and plan.json need not be read to learn the format'
  );

  // The build output is how the AI checks the notes worked.
  assert.ok(text.includes('coverage line'), 'build output check mentions the coverage line');

  // recent.json stays empty when there is nothing to report.
  assert.ok(text.includes('{ "tasks": [] }'), 'recent.json is { "tasks": [] } when nothing was asked');

  // Recent facts come before the first build, so the initial map needs one
  // build rather than a build followed by another just to include recent work.
  const steps = text.split('## Steps')[1].split('## Update path')[0];
  const recentStep = steps.indexOf('**Recent work.**');
  const buildStep = steps.indexOf('**Build.**');
  assert.ok(recentStep >= 0 && buildStep > recentStep, 'recent work is gathered before the first build');
  assert.equal((steps.match(/scripts\/build\.mjs/g) || []).length, 1, 'the initial workflow invokes build once');
  assert.ok(steps.includes('dbplan/.cache/previous.json'), 'recent work documents its optional previous snapshot');
  assert.ok(steps.includes('does not need\n   `dbplan/plan.json`'), 'recent work does not depend on an existing plan');
});

// ---------------------------------------------------------------------------
// The notes-format.md example passes build
// ---------------------------------------------------------------------------

test('notes-format.md: the example notes.json passes build with no errors', (t) => {
  const notesFormat = readFileSync(join(SKILL_DIR, 'references', 'notes-format.md'), 'utf-8');

  // Extract the first json code block (the notes.json example).
  const blocks = [...notesFormat.matchAll(/```json\n([\s\S]*?)\n```/g)];
  assert.ok(blocks.length >= 2, 'notes-format.md has at least two json blocks');
  const notesExample = JSON.parse(blocks[0][1]);
  const recentExample = JSON.parse(blocks[1][1]);

  // Build a tiny project whose schema matches the example.
  const dir = newDir(t);
  mkdirSync(join(dir, 'supabase', 'migrations'), { recursive: true });
  writeFileSync(
    join(dir, 'supabase', 'migrations', '001_init.sql'),
    `create table customers (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  full_name text,
  created_at timestamptz not null default now()
);
create table addresses (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references customers(id) on delete cascade,
  line1 text not null,
  city text not null,
  postal_code text not null,
  created_at timestamptz not null default now()
);
create table orders (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references customers(id) on delete cascade,
  status text not null default 'pending',
  total_cents integer not null default 0,
  created_at timestamptz not null default now()
);
create table order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references orders(id) on delete cascade,
  quantity integer not null default 1,
  unit_price_cents integer not null default 0
);
create table payments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references orders(id) on delete restrict,
  amount_cents integer not null default 0,
  status text not null default 'pending'
);
create table refunds (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid not null references payments(id) on delete restrict,
  amount_cents integer not null,
  reason text not null,
  status text not null default 'requested',
  created_at timestamptz not null default now()
);
alter table payments add column refunded_at timestamptz;
`
  );

  const scan = spawnSync(process.execPath, [join(SCRIPTS_DIR, 'scan.mjs'), dir], {
    encoding: 'utf-8',
  });
  assert.equal(scan.status, 0, scan.stderr);

  // Write the example notes and recent into the project.
  mkdirSync(join(dir, 'dbplan'), { recursive: true });
  writeFileSync(join(dir, 'dbplan', 'notes.json'), JSON.stringify(notesExample, null, 2));
  writeFileSync(join(dir, 'dbplan', 'recent.json'), JSON.stringify(recentExample, null, 2));

  const build = spawnSync(process.execPath, [join(SCRIPTS_DIR, 'build.mjs'), dir], {
    encoding: 'utf-8',
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
  });
  assert.equal(build.status, 0, build.stderr);
  const output = build.stdout + build.stderr;
  assert.ok(!output.includes('✗'), `no ✗ errors in build output:\n${output}`);
});

// ---------------------------------------------------------------------------
// Standalone: copy the skill folder to a temp dir and run the pipeline
// ---------------------------------------------------------------------------

test('skill: works standalone when copied to a temp folder (Mistral Vibe install)', (t) => {
  const tmp = newDir(t, 'dbplan standalone ');
  const skillCopy = join(tmp, 'dbplan');
  cpSync(SKILL_DIR, skillCopy, { recursive: true });

  // A tiny project to scan.
  const proj = join(tmp, 'my project');
  mkdirSync(join(proj, 'supabase', 'migrations'), { recursive: true });
  writeFileSync(
    join(proj, 'supabase', 'migrations', '001_init.sql'),
    `create table customers (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  created_at timestamptz not null default now()
);
create table orders (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references customers(id) on delete cascade,
  total_cents integer not null default 0,
  created_at timestamptz not null default now()
);
alter table customers enable row level security;
create policy "read own" on customers for select using (true);
`
  );

  const scripts = join(skillCopy, 'scripts');

  // Prepare the first map in one process.
  let r = spawnSync(process.execPath, [join(scripts, 'status.mjs'), proj, '--prepare'], { encoding: 'utf-8' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes('No map yet'), r.stdout);
  assert.ok(r.stdout.includes('2 tables'), r.stdout);
  assert.ok(r.stdout.includes('notes.json: created with'), r.stdout);
  assert.ok(existsSync(join(proj, 'dbplan', '.cache', 'schema.json')), 'schema.json created');
  assert.ok(existsSync(join(proj, 'dbplan', '.cache', 'worksheet.md')), 'worksheet.md created');
  assert.ok(existsSync(join(proj, 'dbplan', 'notes.json')), 'notes.json created');

  // recent, before the first build: neither a plan nor a previous snapshot exists
  assert.ok(!existsSync(join(proj, 'dbplan', 'plan.json')), 'no plan is needed by recent.mjs');
  assert.ok(!existsSync(join(proj, 'dbplan', '.cache', 'previous.json')), 'no previous snapshot exists yet');
  r = spawnSync(process.execPath, [join(scripts, 'recent.mjs'), proj], { encoding: 'utf-8' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(
    r.stdout.includes('(no previous map yet: dbplan/.cache/previous.json is missing)'),
    r.stdout
  );
  writeFileSync(
    join(proj, 'dbplan', 'recent.json'),
    JSON.stringify({
      tasks: [{
        title: 'Orders',
        request: 'Map the database',
        summary: 'Added customer orders.',
        items: [{ table: 'orders', change: 'new', note: 'New customer orders.', columns: ['total_cents'] }],
      }],
    }, null, 2)
  );

  // build once, after both notes and recent work have been written
  r = spawnSync(process.execPath, [join(scripts, 'build.mjs'), proj], {
    encoding: 'utf-8',
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes('Map built: 2 tables'), r.stdout);
  assert.ok(!r.stdout.includes('✗'), r.stdout);
  assert.ok(existsSync(join(proj, 'dbplan', 'index.html')), 'index.html written');
  const planPath = join(proj, 'dbplan', 'plan.json');
  assert.ok(existsSync(planPath), 'plan.json written');
  const plan = readJson(planPath);
  assert.equal(plan.recent.tasks.length, 1, 'the first build includes recent work');
  assert.equal(plan.tables.find((table) => table.id === 'orders').recent.change, 'new');

  // status (map exists now)
  r = spawnSync(process.execPath, [join(scripts, 'status.mjs'), proj], { encoding: 'utf-8' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes('Map built'), r.stdout);
});
