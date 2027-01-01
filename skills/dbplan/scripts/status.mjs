#!/usr/bin/env node
// status.mjs — one or two lines: is there a map, when was it built, how many
// tables, and have the schema files changed since then.
//
// Usage: node status.mjs [root] [--prepare] [--help]

import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listFiles, readSchema } from './lib/files.mjs';
import { diffSchemas } from './lib/changes.mjs';
import { formatNoSchema, formatScanSuccess, quotePath, resolveRoot, runScan } from './scan.mjs';

const SCRIPT_DIR = dirname(realpathSync(fileURLToPath(import.meta.url)));

const HELP = `Usage: node status.mjs [root] [--prepare] [--help]

Prints whether a map exists, when it was built, how many tables it has, and
whether the schema files changed since then. With --prepare and no existing
map, also scans and describes in this process. An existing map is only reported
and never rewritten.

Options:
  root       project folder (default: the current folder)
  --prepare  prepare a first map with status, scan and describe in one process
  --help     show this help
`;

// Name-only match for the common source patterns, used to notice NEW source
// files without reading their contents.
const SOURCE_PATTERNS = [
  /^supabase\/migrations\/[^/]+\.sql$/,
  /^supabase\/schemas\/[^/]+\.sql$/,
  /(^|\/)schema\.prisma$/,
  /^prisma\/migrations\/[^/]+\/migration\.sql$/,
  /^drizzle\/[^/]+\.sql$/,
  /drizzle\.config\.(ts|js)$/,
  /^migrations\/[^/]+\.sql$/,
  /^db\/migrate\/[^/]+\.sql$/,
  /\.up\.sql$/,
  /(^|\/)V\d+(__|_).*\.sql$/i,
  /(^|\/)(schema|structure|dump|init)\.sql$/,
];

function looksLikeSourceFile(f) {
  return SOURCE_PATTERNS.some((re) => re.test(f));
}

// 0 when nothing changed, otherwise the number of differences. Fast path:
// mtimes of the known sources plus a name-only check for new source files.
// When anything looks suspicious, the schema is re-read and diffed exactly.
export function schemaChangesSince(root, plan) {
  const meta = plan.meta || {};
  const builtMs = meta.builtAt ? Date.parse(meta.builtAt) : 0;
  const sources = Array.isArray(meta.sources) ? meta.sources : [];
  let suspicious = !builtMs;
  if (!suspicious) {
    for (const s of sources) {
      const full = join(root, s.file);
      if (!existsSync(full)) {
        suspicious = true;
        break;
      }
      try {
        if (statSync(full).mtimeMs > builtMs) {
          suspicious = true;
          break;
        }
      } catch {
        suspicious = true;
        break;
      }
    }
  }
  if (!suspicious) {
    let files;
    try {
      files = listFiles(root);
    } catch {
      files = [];
    }
    const known = new Set(sources.map((s) => s.file));
    for (const f of files) {
      if (looksLikeSourceFile(f) && !known.has(f)) {
        suspicious = true;
        break;
      }
    }
  }
  if (!suspicious) return 0;
  let fresh;
  try {
    fresh = readSchema(root);
  } catch {
    return -1; // could not re-read: say "changed" rather than "unchanged"
  }
  const oldSchema = { dialect: meta.dialect, tables: Array.isArray(plan.tables) ? plan.tables : [] };
  return diffSchemas(oldSchema, fresh).length;
}

async function main() {
  const argv = process.argv.slice(2);
  let rootArg = null;
  let prepare = false;
  for (const a of argv) {
    if (a === '--help' || a === '-h') {
      process.stdout.write(HELP);
      return;
    }
    if (a === '--prepare') {
      prepare = true;
      continue;
    }
    if (a.startsWith('-')) throw new Error(`Unknown option ${a}. Run with --help.`);
    if (rootArg !== null) throw new Error(`Unexpected argument "${a}": only one root folder is allowed.`);
    rootArg = a;
  }
  const root = resolveRoot(rootArg);
  const planPath = join(root, 'dbplan', 'plan.json');
  if (!existsSync(planPath)) {
    process.stdout.write(`No map yet for ${root}.\n`);
    if (!prepare) {
      process.stdout.write('NEXT:\n');
      process.stdout.write(`  - node ${quotePath(join(SCRIPT_DIR, 'scan.mjs'))} ${quotePath(root)}\n`);
      process.stdout.write(`  - node ${quotePath(join(SCRIPT_DIR, 'describe.mjs'))} ${quotePath(root)}\n`);
      process.stdout.write(`  - node ${quotePath(join(SCRIPT_DIR, 'build.mjs'))} ${quotePath(root)}\n`);
      return;
    }
    const { schema, written, codeFiles } = runScan(root);
    if (!written) {
      process.stderr.write(formatNoSchema(root, { sourceOption: false }) + '\n');
      process.exitCode = 1;
      return;
    }
    process.stdout.write(formatScanSuccess(root, schema, codeFiles, false));
    const { runDescribe } = await import('./describe.mjs');
    process.stdout.write(runDescribe(root, schema));
    return;
  }
  let plan;
  try {
    plan = JSON.parse(readFileSync(planPath, 'utf-8'));
  } catch (e) {
    throw new Error(`dbplan/plan.json is not valid JSON: ${e.message}`);
  }
  const meta = plan.meta || {};
  const nTables = Array.isArray(plan.tables) ? plan.tables.length : 0;
  process.stdout.write(
    `Map built ${meta.builtAt || 'at an unknown time'}: ${nTables} table${nTables === 1 ? '' : 's'}${meta.dialect ? ` (${meta.dialect})` : ''}.\n`
  );
  const changed = schemaChangesSince(root, plan);
  if (changed === 0) {
    process.stdout.write('Schema files unchanged since the map was built.\n');
  } else if (changed < 0) {
    process.stdout.write(`Schema files may have changed since the map was built (could not re-read them). Rebuild: node ${quotePath(join(SCRIPT_DIR, 'build.mjs'))} ${quotePath(root)} --refresh\n`);
  } else {
    process.stdout.write(
      `Schema files changed since the map was built (${changed} difference${changed === 1 ? '' : 's'}). Rebuild: node ${quotePath(join(SCRIPT_DIR, 'build.mjs'))} ${quotePath(root)} --refresh\n`
    );
  }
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
