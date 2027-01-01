#!/usr/bin/env node
// scan.mjs — read the project's database schema and code usage into
// dbplan/.cache/schema.json.
//
// Usage: node scan.mjs [root] [--source path] [--help]
//   root         project folder (default: the current folder)
//   --source     only read schema sources under this path
//   --help       show this help

import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listFiles, readSchema, ormUsageMaps } from './lib/files.mjs';
import { findUsage } from './lib/usage.mjs';
import { finalize } from './lib/model.mjs';

const SCRIPT_DIR = dirname(realpathSync(fileURLToPath(import.meta.url)));

const HELP = `Usage: node scan.mjs [root] [--source path] [--help]

Reads the database schema (SQL migrations, Prisma, Drizzle) and the code that
uses the tables, and writes dbplan/.cache/schema.json plus dbplan/.gitignore.

Options:
  root         project folder (default: the current folder)
  --source p   only read schema sources under path p
  --help       show this help
`;

// Same code extensions usage.mjs looks at; findUsage applies its own skip
// rules on top.
const CODE_EXT = new Set([
  '.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.mts', '.cts',
  '.py', '.go', '.rb', '.php', '.java', '.kt', '.kts', '.cs',
  '.rs', '.vue', '.svelte', '.astro',
]);
const MAX_FILE_SIZE = 1024 * 1024;

// The places findSources looks at, for the "no schema found" message.
const LOOKED_AT = [
  'supabase/migrations/*.sql and supabase/schemas/*.sql',
  'prisma/schema.prisma and prisma/migrations/*/migration.sql',
  'drizzle/*.sql and Drizzle schema files (TS/JS using pgTable, mysqlTable or sqliteTable)',
  'migrations/*.sql and db/migrate/*.sql',
  '*.up.sql (golang-migrate) and dbmate/goose files with a migrate:up or +goose Up marker',
  'Flyway files (V1__*.sql, R__*.sql)',
  'full dumps: schema.sql, structure.sql, dump.sql, init.sql',
];

export function quotePath(p) {
  return String(p).includes(' ') ? `"${p}"` : String(p);
}

// ---------------------------------------------------------------------------
// codeHints: what the code suggests about how passwords and secrets are
// stored. Plain regexes over the code text, anchored on import/require and
// call shapes so comments do not match. A hint only ever silences or lowers
// a "check that" finding, never raises one.
// ---------------------------------------------------------------------------

const HASH_LIBRARY_RE = /(?:from|require\s*\()\s*['"](?:bcrypt|bcryptjs|argon2|passlib|@node-rs\/[a-z0-9/_-]+)['"]/i;
const HASH_CALL_RE = /\b(?:bcrypt[A-Za-z]*\.(?:hash|compare|genSalt)\w*|argon2\.\w+|scrypt(?:Sync)?\s*\(|pbkdf2(?:Sync)?\s*\(|password_hash\s*\(|password_verify\s*\(|hashlib\.(?:scrypt|pbkdf2)\w*)/i;
const BETTER_AUTH_RE = /(?:from|require\s*\()\s*['"](?:better-auth|@better-auth\/[a-z0-9/_-]+)['"]/i;
const NEXT_AUTH_RE = /(?:from|require\s*\()\s*['"](?:next-auth(?:\/[a-z0-9/_-]+)?|@auth\/[a-z0-9/_-]+|@next-auth\/[a-z0-9/_-]+)['"]/i;
const SUPABASE_AUTH_RE = /\bauth\.(?:signInWithPassword|signInWithOtp|signUp|getSession|getUser|updateUser|resetPasswordForEmail|verifyOtp|signOut|admin)\b/;
const DJANGO_AUTH_RE = /django\.contrib\.auth|from\s+django\.contrib/i;
const WERKZEUG_RE = /werkzeug\.security/i;
const LUCIA_RE = /(?:from|require\s*\()\s*['"]lucia['"]/i;

export function detectCodeHints(codeFiles) {
  let hashLibrary = false;
  let hashCall = false;
  let betterAuth = false;
  let nextAuth = false;
  let supabaseAuth = false;
  let django = false;
  let werkzeug = false;
  let lucia = false;
  let hashesPasswords = false;
  let authLibrary = false;
  for (const f of codeFiles) {
    const text = f.text;
    if (!hashLibrary && HASH_LIBRARY_RE.test(text)) hashLibrary = true;
    if (!hashCall && HASH_CALL_RE.test(text)) hashCall = true;
    if (!betterAuth && BETTER_AUTH_RE.test(text)) betterAuth = true;
    if (!nextAuth && NEXT_AUTH_RE.test(text)) nextAuth = true;
    if (!supabaseAuth && SUPABASE_AUTH_RE.test(text)) supabaseAuth = true;
    if (!django && DJANGO_AUTH_RE.test(text)) django = true;
    if (!werkzeug && WERKZEUG_RE.test(text)) werkzeug = true;
    if (!lucia && LUCIA_RE.test(text)) lucia = true;
    // next-auth only hashes when the code also calls a hash function.
    hashesPasswords =
      hashLibrary || hashCall || betterAuth || supabaseAuth || django || werkzeug || (nextAuth && hashCall);
    authLibrary = betterAuth || nextAuth || supabaseAuth || django || lucia;
    // Every flag only changes from false to true, so both results are final.
    if (hashesPasswords && authLibrary) break;
  }
  return { hashesPasswords, authLibrary };
}

// Reads schema + usage and finalizes. Does not write anything.
export function scanSchema(root, options = {}) {
  const files = Array.isArray(options.files) ? [...options.files] : listFiles(root);
  const { readText } = options;
  const textCache = new Map();
  const readCachedText = (file) => {
    if (textCache.has(file)) return textCache.get(file);
    const text = typeof readText === 'function'
      ? readText(file)
      : readFileSync(join(root, file), 'utf-8');
    // Failed and non-text custom reads stay uncached so every caller sees
    // the same rejection as it would without this scan-local cache.
    if (typeof text !== 'string') throw new Error('File did not return text.');
    textCache.set(file, text);
    return text;
  };
  const schema = readSchema(root, { source: options.source, files, readText: readCachedText });
  const mapSourceFiles = new Set(
    (schema.sources || []).filter((s) => s.kind === 'prisma' || s.kind === 'drizzle').map((s) => s.file)
  );

  // SQL and discovery-only JSON are finished with readSchema. Retain only
  // code candidates and the ORM sources needed to build usage maps; all
  // cached values are the original strings, not copies.
  for (const file of textCache.keys()) {
    if (!mapSourceFiles.has(file) && !CODE_EXT.has(extname(file).toLowerCase())) {
      textCache.delete(file);
    }
  }

  const codeFiles = [];
  for (const f of files) {
    if (!CODE_EXT.has(extname(f).toLowerCase())) continue;
    let text;
    try {
      if (typeof readText === 'function') {
        text = readCachedText(f);
        if (Buffer.byteLength(text, 'utf8') > MAX_FILE_SIZE) {
          if (!mapSourceFiles.has(f)) textCache.delete(f);
          continue;
        }
      } else {
        // Keep the filesystem type and byte-size checks even on a cache hit.
        const st = statSync(join(root, f));
        if (!st.isFile() || st.size > MAX_FILE_SIZE) {
          if (!mapSourceFiles.has(f)) textCache.delete(f);
          continue;
        }
        text = readCachedText(f);
      }
    } catch {
      continue;
    }
    codeFiles.push({ file: f, text });
  }
  schema.codeHints = detectCodeHints(codeFiles);
  // codeFiles owns the code strings now; only ORM map inputs remain cached.
  for (const file of textCache.keys()) {
    if (!mapSourceFiles.has(file)) textCache.delete(file);
  }
  const maps = ormUsageMaps(root, schema, readCachedText);
  textCache.clear();
  schema.usage = findUsage(schema, codeFiles, maps);
  finalize(schema);
  return { schema, codeFiles: codeFiles.length };
}

export function writeSchema(root, schema) {
  const dbplanDir = join(root, 'dbplan');
  mkdirSync(join(dbplanDir, '.cache'), { recursive: true });
  writeFileSync(join(dbplanDir, '.gitignore'), '*\n');
  writeFileSync(join(dbplanDir, '.cache', 'schema.json'), JSON.stringify(schema, null, 2) + '\n');
}

// Scans and writes when a schema was found. Returns { schema, written }.
export function runScan(root, options = {}) {
  const { schema, codeFiles } = scanSchema(root, options);
  const written = (schema.tables || []).length > 0;
  if (written) writeSchema(root, schema);
  return { schema, written, codeFiles };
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
      if (name === 'source') {
        const v = eq >= 0 ? a.slice(eq + 1) : argv[++i];
        if (v === undefined) throw new Error('Option --source needs a value.');
        out.values.source = v;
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

export function resolveRoot(arg) {
  const p = resolve(process.cwd(), arg || '.');
  let st;
  try {
    st = statSync(p);
  } catch {
    throw new Error(`Folder not found: ${p}`);
  }
  if (!st.isDirectory()) throw new Error(`Not a folder: ${p}`);
  return realpathSync(p);
}

function usageCountByFile(schema, tableId) {
  const files = new Set();
  for (const u of schema.usage || []) if (u.table === tableId) files.add(u.file);
  return files.size;
}

export function printScan(schema, codeFiles) {
  const out = [];
  const tables = (schema.tables || []).filter((t) => t.kind === 'table' || !t.kind);
  const views = (schema.tables || []).filter((t) => t.kind === 'view' || t.kind === 'materialized_view');
  const externals = tables.filter((t) => t.external);
  const real = tables.filter((t) => !t.external);
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  out.push(
    `Schema: ${schema.dialect}, ${plural(real.length, 'table')}, ${plural(views.length, 'view')}, ` +
      `${plural((schema.enums || []).length, 'enum')}, ${plural((schema.functions || []).length, 'function')}, ` +
      `${(schema.usage || []).length} usage entries in ${plural(codeFiles, 'code file')}`
  );
  out.push('Sources:');
  for (const s of schema.sources || []) out.push(`  ${s.file} (${s.kind})`);
  if (!(schema.sources || []).length) out.push('  (none found)');
  const notes = schema.notes || [];
  if (notes.length) {
    out.push('Notes:');
    for (const n of notes) out.push(`  - ${n}`);
  }
  out.push('Tables:');
  for (const t of real) {
    const refs = [...new Set((t.foreignKeys || []).map((f) => f.refTable).filter(Boolean))];
    const used = usageCountByFile(schema, t.id);
    const parts = [`${t.id}: ${(t.columns || []).length} columns`];
    if (refs.length) parts.push(`→ ${refs.join(', ')}`);
    parts.push(used ? `used in ${used} file${used === 1 ? '' : 's'}` : 'not used in code');
    out.push('  ' + parts.join(', '));
  }
  for (const t of externals) {
    out.push(`  ${t.id}: external (referenced, not defined here)`);
  }
  if (views.length) {
    out.push('Views:');
    for (const v of views) {
      const deps = (v.dependsOn || []).join(', ');
      out.push(`  ${v.id}${deps ? ` (reads ${deps})` : ''}`);
    }
  }
  if ((schema.enums || []).length) {
    out.push('Enums:');
    for (const e of schema.enums) out.push(`  ${e.id}: ${(e.values || []).join(', ')}`);
  }
  if ((schema.functions || []).length) {
    out.push('Functions:');
    for (const f of schema.functions) {
      out.push(`  ${f.id} (${f.language || 'sql'}${f.returns ? `, returns ${f.returns}` : ''})`);
    }
  }
  if ((schema.warnings || []).length) {
    out.push('Warnings:');
    for (const w of schema.warnings) {
      out.push(`  ${w.file || '?'}${w.line ? `:${w.line}` : ''}: ${w.message}`);
    }
  }
  return out.join('\n');
}

export function formatNoSchema(root, { sourceOption = true } = {}) {
  return [
    `No database schema found in ${root}.`,
    'Looked at:',
    ...LOOKED_AT.map((p) => `  - ${p}`),
    sourceOption
      ? 'Add a migration or schema file, or pass --source <path>.'
      : 'Add a migration or schema file, then run status.mjs with --prepare again.',
  ].join('\n');
}

export function formatScanSuccess(root, schema, codeFiles, includeNext = true) {
  const out = [
    printScan(schema, codeFiles),
    'Wrote dbplan/.cache/schema.json and dbplan/.gitignore',
  ];
  if (includeNext) {
    out.push('NEXT:');
    out.push(`  - Describe the tables: node ${quotePath(join(SCRIPT_DIR, 'describe.mjs'))} ${quotePath(root)}`);
    out.push(`  - Build the map: node ${quotePath(join(SCRIPT_DIR, 'build.mjs'))} ${quotePath(root)}`);
  }
  return out.join('\n') + '\n';
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.flags.help) {
    process.stdout.write(HELP);
    return;
  }
  const root = resolveRoot(args.root);
  const { schema, written, codeFiles } = runScan(root, { source: args.values.source });
  if (!written) {
    process.stderr.write(formatNoSchema(root) + '\n');
    process.exit(1);
  }
  process.stdout.write(formatScanSuccess(root, schema, codeFiles));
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
