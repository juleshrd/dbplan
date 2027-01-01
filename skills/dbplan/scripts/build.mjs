#!/usr/bin/env node
// build.mjs — validate notes, run health and drift, diff against the previous
// map, then write dbplan/plan.json and dbplan/index.html.
//
// Usage: node build.mjs [root] [--engine claude|codex|vibe] [--refresh] [--help]

import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runChecks } from './lib/health.mjs';
import { compareSchemas } from './lib/drift.mjs';
import { diffSchemas } from './lib/changes.mjs';
import { makePlan, validateNotes } from './lib/plan.mjs';
import { renderPage } from './lib/render.mjs';
import { quotePath, resolveRoot, runScan } from './scan.mjs';

const SCRIPT_DIR = dirname(realpathSync(fileURLToPath(import.meta.url)));
const ASSETS_DIR = realpathSync(join(SCRIPT_DIR, '..', 'assets'));
// preview.mjs uses sql-schema.mjs and changes.mjs. Their relative imports
// add sql-tokens.mjs, model.mjs and drift.mjs; no other lib files are needed
// by the generated server.
const PREVIEW_RUNTIME_FILES = [
  'preview.mjs',
  'sql-schema.mjs',
  'sql-tokens.mjs',
  'model.mjs',
  'changes.mjs',
  'drift.mjs',
];

const HELP = `Usage: node build.mjs [root] [--engine claude|codex|vibe] [--refresh] [--help]

Builds the map: validates dbplan/notes.json and dbplan/recent.json, runs the
health checks, compares with the live database when dbplan/.cache/live.json
exists, diffs against dbplan/.cache/previous.json, and writes dbplan/plan.json
and dbplan/index.html (plus copies of serve.mjs and query.mjs).

Options:
  root              project folder (default: the current folder)
  --engine e        claude, codex or vibe (default: detected from the environment)
  --refresh         re-scan the schema first, then build, with a summary
  --help            show this help
`;

// ---------------------------------------------------------------------------
// engine detection
// ---------------------------------------------------------------------------

// The environment markers overlap in practice (Vibe also sets CLAUDECODE for
// compatibility), so the most specific one wins.
export function detectEngine(env = process.env) {
  for (const k of Object.keys(env)) if (k.startsWith('VIBE_')) return 'vibe';
  for (const k of Object.keys(env)) if (k.startsWith('CODEX_')) return 'codex';
  if (env.CLAUDECODE) return 'claude';
  return null;
}

// ---------------------------------------------------------------------------
// build (exported for tests)
// ---------------------------------------------------------------------------

function readJsonFile(path, label, problems, withText = false) {
  let text;
  try {
    text = readFileSync(path, 'utf-8');
  } catch {
    throw new Error(`Cannot read ${label}.`);
  }
  try {
    const value = JSON.parse(text);
    return withText ? { value, text } : value;
  } catch (e) {
    if (problems) {
      problems.push({ level: 'warning', message: `${label} is not valid JSON (${e.message}); ignoring it.` });
      return withText ? { value: null, text } : null;
    }
    throw new Error(`${label} is not valid JSON: ${e.message}`);
  }
}

export function runBuild(root, options = {}) {
  const dbplanDir = join(root, 'dbplan');
  const cacheDir = join(dbplanDir, '.cache');
  const schemaPath = join(cacheDir, 'schema.json');
  if (!existsSync(schemaPath)) {
    throw new Error(`No schema yet. Run scan first: node ${quotePath(join(SCRIPT_DIR, 'scan.mjs'))} ${quotePath(root)}`);
  }
  const { value: schema, text: schemaText } = readJsonFile(schemaPath, 'dbplan/.cache/schema.json', null, true);
  if (!schema || typeof schema !== 'object' || !Array.isArray(schema.tables)) {
    throw new Error('dbplan/.cache/schema.json does not look like a schema. Run scan again.');
  }

  // Keep snapshot writes in the existing canonical format. An identical
  // preview is already this build's schema, so avoid stringifying it again.
  let schemaJson;

  const problems = [];
  const notesPath = join(dbplanDir, 'notes.json');
  const notes = existsSync(notesPath) ? readJsonFile(notesPath, 'dbplan/notes.json') : null;
  const recentPath = join(dbplanDir, 'recent.json');
  const recent = existsSync(recentPath) ? readJsonFile(recentPath, 'dbplan/recent.json') : null;
  problems.push(...validateNotes(schema, notes, recent));

  // health
  const { findings, checks } = runChecks(schema, { codeScanned: true });

  // drift against the live database, when one was read
  let drift = [];
  let liveMeta = null;
  const livePath = join(cacheDir, 'live.json');
  if (existsSync(livePath)) {
    const live = readJsonFile(livePath, 'dbplan/.cache/live.json', problems);
    if (live && Array.isArray(live.tables)) {
      drift = compareSchemas(schema, live);
      liveMeta = { readAt: typeof live.readAt === 'string' ? live.readAt : null };
    }
  }

  // changes against the previous map
  const previousPath = join(cacheDir, 'previous.json');
  const planPath = join(dbplanDir, 'plan.json');
  const previous = existsSync(previousPath) ? readJsonFile(previousPath, 'dbplan/.cache/previous.json', problems) : null;
  const realChange = previous && Array.isArray(previous.tables) ? diffSchemas(previous, schema) : null;
  let changes = realChange || [];
  if (changes.length === 0) {
    // A rebuild with an unchanged schema keeps the changes the last build
    // showed, so rebuilding does not erase them. Guarded by checking that the
    // old plan was built from this same schema and this same root.
    // old plan, when readable
    let oldPlan = null;
    if (existsSync(planPath)) {
      try {
        oldPlan = JSON.parse(readFileSync(planPath, 'utf-8'));
      } catch {
        oldPlan = null;
      }
    }
    if (
      oldPlan &&
      Array.isArray(oldPlan.changes) &&
      oldPlan.changes.length > 0 &&
      oldPlan.meta &&
      oldPlan.meta.root === root &&
      Array.isArray(oldPlan.tables)
    ) {
      const oldSchema = { dialect: schema.dialect, tables: oldPlan.tables };
      if (diffSchemas(oldSchema, schema).length === 0) changes = oldPlan.changes;
    }
  }

  // engine
  const engine = options.engine !== undefined ? options.engine : detectEngine();
  if (engine !== null && !['claude', 'codex', 'vibe'].includes(engine)) {
    throw new Error(`Unknown engine "${engine}": use claude, codex or vibe.`);
  }

  const plan = makePlan(schema, {
    notes,
    recent,
    health: { findings, checks },
    drift,
    changes,
    meta: { engine, builtAt: new Date().toISOString(), root, live: liveMeta },
  });

  writeFileSync(planPath, JSON.stringify(plan, null, 2) + '\n');
  const html = renderPage({ plan, assetsDir: ASSETS_DIR });
  writeFileSync(join(dbplanDir, 'index.html'), html);
  // Preview must use this build's schema, not a later standalone scan. Compare
  // contents rather than mtimes so a changed cache can never leave a stale
  // baseline behind.
  const previewPath = join(cacheDir, 'preview-schema.json');
  let previewText = null;
  try {
    previewText = readFileSync(previewPath, 'utf-8');
  } catch {
    // A missing or unreadable preview is replaced below.
  }
  if (previewText !== schemaText) {
    if (schemaJson === undefined) schemaJson = JSON.stringify(schema, null, 2) + '\n';
    writeFileSync(previewPath, schemaJson);
  }

  const copied = [];
  for (const f of ['serve.mjs', 'query.mjs']) {
    const from = join(ASSETS_DIR, f);
    if (existsSync(from)) {
      copyFileSync(from, join(dbplanDir, f));
      copied.push(f);
    } else {
      problems.push({
        level: 'warning',
        message: `${f} is missing from the skill assets; the map page works, but the local server and the query tool were not copied.`,
      });
    }
  }

  // Keep the generated server standalone, but do not make preview a required
  // part of older skill installations.
  if (existsSync(join(SCRIPT_DIR, 'lib', 'preview.mjs'))) {
    const runtimeDir = join(dbplanDir, 'lib');
    mkdirSync(runtimeDir, { recursive: true });
    for (const f of PREVIEW_RUNTIME_FILES) {
      const from = join(SCRIPT_DIR, 'lib', f);
      if (!existsSync(from)) {
        problems.push({
          level: 'warning',
          message: `${f} is missing from the skill lib; migration preview will be unavailable.`,
        });
        continue;
      }
      copyFileSync(from, join(runtimeDir, f));
      copied.push(`lib/${f}`);
    }
  }

  // previous.json advances only when the schema really changed (or on the
  // first build), so a plain rebuild keeps showing the same changes
  let previousWritten = false;
  if (!previous || (realChange && realChange.length > 0)) {
    if (schemaJson === undefined) schemaJson = JSON.stringify(schema, null, 2) + '\n';
    writeFileSync(previousPath, schemaJson);
    previousWritten = true;
  }

  return { plan, problems, findings, checks, drift, changes, copied, previousWritten, schema };
}

// ---------------------------------------------------------------------------
// output
// ---------------------------------------------------------------------------

export function formatBuild(result, root) {
  const { plan, problems, findings, drift, changes, copied } = result;
  const out = [];
  const sev = { high: 0, medium: 0, low: 0 };
  for (const f of findings) sev[f.severity] = (sev[f.severity] || 0) + 1;
  out.push(
    `Map built: ${plan.tables.length} tables, ${plan.meta.dialect}` +
      (plan.meta.engine ? `, engine ${plan.meta.engine}` : '') +
      `.`
  );
  out.push(
    `Coverage: ${plan.coverage.tables.described}/${plan.coverage.tables.total} tables described, ` +
      `${plan.coverage.columns.described}/${plan.coverage.columns.total} columns described.`
  );
  out.push(`Health: ${sev.high} high, ${sev.medium} medium, ${sev.low} low.`);
  for (const f of findings) {
    if (f.severity !== 'high') continue;
    out.push(`  HIGH ${f.check}${f.table ? ` ${f.table}` : ''}: ${f.title}`);
  }
  if (drift.length) {
    out.push(`Drift: ${drift.length} difference${drift.length === 1 ? '' : 's'} with the live database${plan.meta.live && plan.meta.live.readAt ? ` (read ${plan.meta.live.readAt})` : ''}.`);
    for (const d of drift) {
      out.push(`  ${d.table}${d.column ? `.${d.column}` : ''}: ${d.kind}`);
    }
  } else if (plan.meta.live) {
    out.push('Drift: none, the live database matches the code.');
  }
  if (changes.length) {
    out.push(`Changes since the previous map: ${changes.length}.`);
    for (const c of changes) {
      out.push(`  ${c.table}: ${c.change} (${c.details.join('; ')})`);
    }
  } else {
    out.push('Changes since the previous map: none.');
  }
  const errors = problems.filter((p) => p.level === 'error');
  const warnings = problems.filter((p) => p.level === 'warning');
  if (problems.length) {
    out.push('Problems:');
    for (const p of errors) out.push(`  ✗ ${p.message}`);
    for (const p of warnings) out.push(`  ! ${p.message}`);
  }
  const wrote = ['dbplan/plan.json', 'dbplan/index.html', ...copied.map((f) => `dbplan/${f}`)];
  out.push(`Wrote ${wrote.join(', ')}.`);
  out.push('NEXT:');
  if (errors.length) out.push('  - Fix the ✗ problems in dbplan/notes.json, then rebuild.');
  else if (warnings.length) out.push('  - Check the ! notes above (unknown names, missing files).');
  if (plan.coverage.tables.described < plan.coverage.tables.total) {
    out.push(`  - Describe the remaining tables: node ${quotePath(join(SCRIPT_DIR, 'describe.mjs'))} ${quotePath(root)}, then edit dbplan/notes.json.`);
  }
  const colsLeft = plan.coverage.columns.total - plan.coverage.columns.described;
  if (colsLeft > 0) {
    out.push(`  - Describe ${colsLeft} more column${colsLeft === 1 ? '' : 's'} (list: dbplan/.cache/worksheet.md after running describe.mjs).`);
  }
  if (changes.length) {
    out.push(`  - Write what changed into dbplan/recent.json (node ${quotePath(join(SCRIPT_DIR, 'recent.mjs'))} ${quotePath(root)} lists the facts).`);
  }
  if (drift.length) {
    out.push(`  - The live database differs from the code: run the newest migrations there, or forget it with node ${quotePath(join(SCRIPT_DIR, 'live.mjs'))} ${quotePath(root)} --forget.`);
  }
  out.push(`  - Open the map: node ${quotePath(join(SCRIPT_DIR, 'open.mjs'))} ${quotePath(root)}`);
  return out.join('\n');
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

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
      if (name === 'refresh') {
        out.flags.refresh = true;
      } else if (name === 'engine') {
        const v = eq >= 0 ? a.slice(eq + 1) : argv[++i];
        if (v === undefined) throw new Error('Option --engine needs a value.');
        out.values.engine = v;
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
  if (args.flags.refresh) {
    const schemaPath = join(root, 'dbplan', '.cache', 'schema.json');
    let oldSchema = null;
    if (existsSync(schemaPath)) {
      try {
        oldSchema = JSON.parse(readFileSync(schemaPath, 'utf-8'));
      } catch {
        oldSchema = null;
      }
    }
    const { schema, written } = runScan(root, {});
    if (!written) {
      process.stderr.write(`Error: no database schema found in ${root}. Nothing was built.\n`);
      process.exit(1);
    }
    const out = [];
    out.push(`Re-scanned: ${(schema.tables || []).length} tables${oldSchema ? ` (was ${(oldSchema.tables || []).length})` : ''}.`);
    if (oldSchema) {
      const scanDiff = diffSchemas(oldSchema, schema);
      if (scanDiff.length) {
        out.push('Schema changes found by the re-scan:');
        for (const c of scanDiff) out.push(`  ${c.table}: ${c.change} (${c.details.join('; ')})`);
      } else {
        out.push('The schema is unchanged since the last scan.');
      }
    }
    process.stdout.write(out.join('\n') + '\n');
  }
  const result = runBuild(root, { engine: args.values.engine });
  process.stdout.write(formatBuild(result, root) + '\n');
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
