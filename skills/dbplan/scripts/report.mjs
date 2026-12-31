#!/usr/bin/env node
// report.mjs — compare the database schema and table usage at two Git commits.
//
// Usage: node report.mjs <project-root> --base <git-ref> --head <git-ref> [--json]

import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMigrationReport, renderJson, renderMarkdown } from './lib/report.mjs';

const HELP = `Usage: node report.mjs <project-root> --base <git-ref> --head <git-ref> [--json]

Compares two committed snapshots without a checkout. Prints a Markdown migration
report by default, or deterministic JSON with --json. Reads only local Git
objects and project text. It does not fetch, contact a database or write to the
project.

Options:
  project-root   Git work tree to read
  --base ref     older commit, branch or tag
  --head ref     newer commit, branch or tag
  --json         print JSON instead of Markdown
  --help         show this help
`;

export function parseReportArgs(argv) {
  const out = { root: null, base: null, head: null, json: false, help: false };
  let positionalOnly = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!positionalOnly && arg === '--') {
      positionalOnly = true;
      continue;
    }
    if (!positionalOnly && (arg === '--help' || arg === '-h')) {
      out.help = true;
      continue;
    }
    if (!positionalOnly && arg === '--json') {
      if (out.json) throw new Error('Option --json was given more than once.');
      out.json = true;
      continue;
    }
    if (!positionalOnly && (arg === '--base' || arg === '--head' || arg.startsWith('--base=') || arg.startsWith('--head='))) {
      const eq = arg.indexOf('=');
      const name = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
      if (out[name] !== null) throw new Error(`Option --${name} was given more than once.`);
      const value = eq >= 0 ? arg.slice(eq + 1) : argv[++i];
      if (value === undefined || (eq < 0 && value.startsWith('--'))) {
        throw new Error(`Option --${name} needs a value.`);
      }
      out[name] = value;
      continue;
    }
    if (!positionalOnly && arg.startsWith('-') && arg.length > 1) {
      throw new Error(`Unknown option ${arg}. Run with --help.`);
    }
    if (out.root !== null) throw new Error(`Unexpected argument "${arg}": only one root folder is allowed.`);
    out.root = arg;
  }
  if (!out.help) {
    if (!out.root) throw new Error('Project root is required. Run with --help.');
    if (out.base === null) throw new Error('Option --base is required. Run with --help.');
    if (out.head === null) throw new Error('Option --head is required. Run with --help.');
  }
  return out;
}

async function main() {
  const args = parseReportArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(HELP);
    return;
  }
  const report = createMigrationReport(args.root, { base: args.base, head: args.head });
  process.stdout.write(args.json ? renderJson(report) : renderMarkdown(report));
}

const invokedDirectly = (() => {
  try {
    return !!process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  process.stdout.on('error', (error) => {
    if (error && error.code === 'EPIPE') process.exit(0);
    process.stderr.write(`Error: ${error && error.message ? error.message : String(error)}\n`);
    process.exit(1);
  });
  main().catch((error) => {
    process.stderr.write(`Error: ${error && error.message ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
