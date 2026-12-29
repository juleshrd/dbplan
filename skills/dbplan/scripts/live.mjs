#!/usr/bin/env node
// live.mjs — read the structure of the real database into
// dbplan/.cache/live.json. The URL and its password are never written to
// disk or printed; only the redacted host and database name are shown.
//
// Usage: node live.mjs [root] [--url-env NAME] [--url URL] [--forget] [--help]

import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readLive } from './lib/live.mjs';
import { compareSchemas } from './lib/drift.mjs';
import { quotePath, resolveRoot } from './scan.mjs';

const SCRIPT_DIR = dirname(realpathSync(fileURLToPath(import.meta.url)));

const HELP = `Usage: node live.mjs [root] [--url-env NAME] [--url URL] [--forget] [--help]

Reads the structure of the real database (through psql, mysql or sqlite3 on
this machine, read-only) into dbplan/.cache/live.json, so build.mjs can show
the drift between code and database. The URL and password are never written
or printed.

Options:
  root            project folder (default: the current folder)
  --url-env NAME  environment variable with the URL (default: DATABASE_URL);
                  also looked up in .env.local and .env in the root
  --url URL       the database URL directly
  --forget        remove dbplan/.cache/live.json
  --help          show this help
`;

// host + database only, never user or password
export function redactForPrint(url) {
  const raw = String(url ?? '');
  try {
    const u = new URL(raw);
    if (u.protocol === 'sqlite:' || u.protocol === 'file:') return 'a SQLite file';
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    // not a URL: a plain file path (SQLite). Show nothing of it.
    if (/^[a-zA-Z]:[\\/]/.test(raw) || raw.startsWith('/')) return 'a SQLite file';
    return 'an unreadable URL';
  }
}

// Reads KEY=VALUE lines without ever printing values.
export function readEnvFile(path, key) {
  let text;
  try {
    text = readFileSync(path, 'utf-8');
  } catch {
    return null;
  }
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m || m[1] !== key) continue;
    let v = m[2].trim();
    if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
      v = v.slice(1, -1);
    }
    return v || null;
  }
  return null;
}

function parseArgs(argv) {
  const out = { root: null, flags: {}, values: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') {
      out.flags.help = true;
      continue;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const name = eq >= 0 ? a.slice(2, eq) : a.slice(2);
      if (name === 'forget') {
        out.flags.forget = true;
      } else if (name === 'url' || name === 'url-env') {
        const v = eq >= 0 ? a.slice(eq + 1) : argv[++i];
        if (v === undefined) throw new Error(`Option --${name} needs a value.`);
        out.values[name] = v;
      } else {
        throw new Error(`Unknown option --${name}. Run with --help.`);
      }
      continue;
    }
    if (a.startsWith('-') && a.length > 1) throw new Error(`Unknown option ${a}. Run with --help.`);
    if (out.root !== null) throw new Error(`Unexpected argument "${a}": only one root folder is allowed.`);
    out.root = a;
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.flags.help) {
    process.stdout.write(HELP);
    return;
  }
  const root = resolveRoot(args.root);
  const cacheDir = join(root, 'dbplan', '.cache');
  const livePath = join(cacheDir, 'live.json');

  if (args.flags.forget) {
    if (existsSync(livePath)) {
      rmSync(livePath);
      process.stdout.write('Forgot the live database (removed dbplan/.cache/live.json).\n');
    } else {
      process.stdout.write('No live database was remembered.\n');
    }
    return;
  }

  const envName = args.values['url-env'] || 'DATABASE_URL';
  let url = args.values.url || null;
  if (!url) url = process.env[envName] || null;
  if (!url) url = readEnvFile(join(root, '.env.local'), envName) || readEnvFile(join(root, '.env'), envName) || null;
  if (!url) {
    throw new Error(`No database URL found. Set ${envName}, put ${envName}=... in .env.local or .env in the project root, or pass --url.`);
  }

  const schema = await readLive(url, {});
  schema.readAt = new Date().toISOString();
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(livePath, JSON.stringify(schema, null, 2) + '\n');

  const out = [];
  out.push(`Live database: ${redactForPrint(url)}`);
  const tables = (schema.tables || []).filter((t) => !t.external);
  out.push(`Tables: ${tables.length}`);
  const schemaPath = join(cacheDir, 'schema.json');
  if (existsSync(schemaPath)) {
    let code = null;
    try {
      code = JSON.parse(readFileSync(schemaPath, 'utf-8'));
    } catch {
      code = null;
    }
    if (code && Array.isArray(code.tables)) {
      const drift = compareSchemas(code, schema);
      if (drift.length) {
        out.push(`Differences from the code schema: ${drift.length}`);
        for (const d of drift) out.push(`  ${d.table}${d.column ? `.${d.column}` : ''}: ${d.kind}`);
      } else {
        out.push('Differences from the code schema: none.');
      }
    }
  } else {
    out.push(`Run node ${quotePath(join(SCRIPT_DIR, 'scan.mjs'))} ${quotePath(root)} to compare with the code schema.`);
  }
  out.push('Wrote dbplan/.cache/live.json (the URL and password are not stored).');
  out.push('NEXT:');
  out.push(`  - Build the map to show the drift: node ${quotePath(join(SCRIPT_DIR, 'build.mjs'))} ${quotePath(root)}`);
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
