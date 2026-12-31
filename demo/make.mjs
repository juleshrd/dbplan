#!/usr/bin/env node
// make.mjs — build the Brewline demo map.
//
// Copies demo/notes.json and demo/recent.json into demo/brewline/dbplan/,
// runs scan and build, and optionally writes a single self-contained HTML
// file with no absolute path in it.
//
// Usage: node make.mjs [--out file.html] [--help]

import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEMO_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(DEMO_DIR, '..');
const BREWLINE = join(DEMO_DIR, 'brewline');
const SCRIPTS = join(ROOT, 'skills', 'dbplan', 'scripts');

const HELP = `Usage: node make.mjs [--out file.html] [--help]

Copies demo/notes.json and demo/recent.json into demo/brewline/dbplan/,
runs scan and build, and optionally writes a single self-contained HTML
file (--out) with no absolute path in it.

Options:
  --out file   write a single self-contained HTML file to this path
  --help       show this help
`;

function parseArgs(argv) {
  const out = { flags: {}, values: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') {
      out.flags.help = true;
      continue;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const name = eq >= 0 ? a.slice(2, eq) : a.slice(2);
      if (name === 'out') {
        const v = eq >= 0 ? a.slice(eq + 1) : argv[++i];
        if (v === undefined) throw new Error('Option --out needs a value.');
        out.values.out = v;
      } else {
        throw new Error(`Unknown option --${name}. Run with --help.`);
      }
      continue;
    }
    throw new Error(`Unexpected argument "${a}". Run with --help.`);
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.flags.help) {
    process.stdout.write(HELP);
    return;
  }

  // 1. Copy the notes and recent work into the demo project.
  const dbplanDir = join(BREWLINE, 'dbplan');
  mkdirSync(dbplanDir, { recursive: true });
  copyFileSync(join(DEMO_DIR, 'notes.json'), join(dbplanDir, 'notes.json'));
  copyFileSync(join(DEMO_DIR, 'recent.json'), join(dbplanDir, 'recent.json'));
  process.stdout.write('Copied demo/notes.json and demo/recent.json into demo/brewline/dbplan/.\n');

  // 2. Run scan and build through the real scripts.
  const { spawnSync } = await import('node:child_process');
  const scan = spawnSync(process.execPath, [join(SCRIPTS, 'scan.mjs'), BREWLINE], {
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (scan.status !== 0) {
    process.stderr.write(scan.stdout || '');
    process.stderr.write(scan.stderr || '');
    throw new Error('scan failed');
  }
  process.stdout.write('Scanned demo/brewline.\n');

  const build = spawnSync(process.execPath, [join(SCRIPTS, 'build.mjs'), BREWLINE], {
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (build.status !== 0) {
    process.stderr.write(build.stdout || '');
    process.stderr.write(build.stderr || '');
    throw new Error('build failed');
  }
  process.stdout.write(build.stdout);

  // 3. Optional single-file output with no absolute path.
  if (args.values.out) {
    // a file: URL: a bare absolute path is not a valid ESM specifier on Windows
    const { renderPage } = await import(pathToFileURL(join(SCRIPTS, 'lib', 'render.mjs')).href);
    const plan = JSON.parse(readFileSync(join(dbplanDir, 'plan.json'), 'utf-8'));
    // Blank the absolute root so the single file can be shared anywhere.
    plan.meta.root = '';
    plan.meta.exported = true;
    const assetsDir = join(ROOT, 'skills', 'dbplan', 'assets');
    const html = renderPage({ plan, assetsDir });
    const outPath = resolve(process.cwd(), args.values.out);
    writeFileSync(outPath, html);
    process.stdout.write(`Wrote single-file map to ${args.values.out} (no absolute path inside).\n`);
  }
}

main().catch((e) => {
  process.stderr.write(`Error: ${e && e.message ? e.message : String(e)}\n`);
  process.exit(1);
});
