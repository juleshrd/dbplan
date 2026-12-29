#!/usr/bin/env node
// recent.mjs — facts only, for the AI to turn into dbplan/recent.json:
// schema changes since the previous map, uncommitted changes and recent
// commits (14 days, max 20) that touch schema files or files that use tables.
// Read-only git commands; works without git.
//
// Usage: node recent.mjs [root] [--help]

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { diffSchemas, gitFacts } from './lib/changes.mjs';
import { quotePath, resolveRoot } from './scan.mjs';

const SCRIPT_DIR = dirname(realpathSync(fileURLToPath(import.meta.url)));

const HELP = `Usage: node recent.mjs [root] [--help]

Prints facts about recent work: schema changes since the previous map,
uncommitted changes, and commits from the last 14 days (max 20) that touch
schema files or files that use tables, each with the tables concerned.
Uses read-only git commands and works without git.

Options:
  root     project folder (default: the current folder)
  --help   show this help
`;

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf-8'));
  } catch {
    return null;
  }
}

async function main() {
  const argv = process.argv.slice(2);
  let rootArg = null;
  for (const a of argv) {
    if (a === '--help' || a === '-h') {
      process.stdout.write(HELP);
      return;
    }
    if (a.startsWith('-')) throw new Error(`Unknown option ${a}. Run with --help.`);
    if (rootArg !== null) throw new Error(`Unexpected argument "${a}": only one root folder is allowed.`);
    rootArg = a;
  }
  const root = resolveRoot(rootArg);
  const cacheDir = join(root, 'dbplan', '.cache');
  const schemaPath = join(cacheDir, 'schema.json');
  if (!existsSync(schemaPath)) {
    throw new Error(`No schema yet. Run scan first: node ${quotePath(join(SCRIPT_DIR, 'scan.mjs'))} ${quotePath(root)}`);
  }
  const schema = readJson(schemaPath);
  if (!schema || !Array.isArray(schema.tables)) {
    throw new Error('dbplan/.cache/schema.json does not look like a schema. Run scan again.');
  }

  const out = [];

  // schema changes since the previous map
  const previousPath = join(cacheDir, 'previous.json');
  out.push('Schema changes since the previous map:');
  if (!existsSync(previousPath)) {
    out.push('  (no previous map yet: dbplan/.cache/previous.json is missing)');
  } else {
    const previous = readJson(previousPath);
    const changes = previous && Array.isArray(previous.tables) ? diffSchemas(previous, schema) : [];
    if (!changes.length) out.push('  (none)');
    for (const c of changes) out.push(`  ${c.table}: ${c.change} (${c.details.join('; ')})`);
  }

  // git facts
  const facts = gitFacts(root, schema, { days: 14, maxCommits: 20 });
  if (!facts.available) {
    out.push('Git: not a git repository (or git is not installed); no commit facts.');
  } else {
    out.push('Uncommitted changes:');
    if (!facts.uncommitted.length) out.push('  (none touch schema files or code that uses tables)');
    for (const u of facts.uncommitted) {
      out.push(`  ${u.file}: ${u.status} → tables: ${u.tables.join(', ')}`);
    }
    out.push('Recent commits (last 14 days, max 20):');
    if (!facts.commits.length) out.push('  (none touch schema files or code that uses tables)');
    for (const c of facts.commits) {
      out.push(`  ${c.date} ${c.short} ${c.subject} → tables: ${c.tables.join(', ')} (files: ${c.files.join(', ')})`);
    }
  }

  out.push('NEXT:');
  out.push('  - Turn these facts into dbplan/recent.json: { "tasks": [{ "title", "request", "summary", "items": [{ "table", "change": "new|changed", "note", "columns" }] }] }');
  out.push(`  - Then rebuild the map: node ${quotePath(join(SCRIPT_DIR, 'build.mjs'))} ${quotePath(root)}`);
  process.stdout.write(out.join('\n') + '\n');
}

const invokedDirectly = (() => {
  try {
    return !!process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  // a closed pipe (for example `| head`) is not an error
  process.stdout.on('error', (e) => {
    if (e && e.code === 'EPIPE') process.exit(0);
    process.stderr.write(`Error: ${e && e.message ? e.message : String(e)}\n`);
    process.exit(1);
  });
  main().catch((e) => {
    process.stderr.write(`Error: ${e && e.message ? e.message : String(e)}\n`);
    process.exit(1);
  });
}
