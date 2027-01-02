// Project file discovery and schema source resolution.
// Zero dependencies, Node 18+, never throws on bad input.

import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, relative, sep, dirname, basename } from 'node:path';
import { execFileSync } from 'node:child_process';
import { emptySchema, finalize, mergeSchemas } from './model.mjs';
import { createSqlReader, detectDialect } from './sql-schema.mjs';
import { parsePrisma, prismaModelNames, prismaRelationMap } from './prisma.mjs';
import { parseDrizzle, drizzleTableNames } from './drizzle.mjs';
import { drizzleRelationMap } from './usage.mjs';

function readProjectText(root, file, readText) {
  const text = typeof readText === 'function'
    ? readText(file)
    : readFileSync(join(root, file), 'utf-8');
  if (typeof text !== 'string') throw new Error('File did not return text.');
  return text;
}

// ---------------------------------------------------------------------------
// listFiles: walk the project, skip node_modules, dist, .git, etc.
// ---------------------------------------------------------------------------

const SKIP_DIRS = new Set([
  'node_modules', 'dist', 'build', '.git', 'vendor', 'dbplan',
  '.next', '.nuxt', '.svelte-kit', '.cache', 'coverage', '.turbo',
  '__pycache__', '.venv', 'venv', '.tox', '.mypy_cache',
]);

const SKIP_EXT = new Set([
  '.lock', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.svg',
  '.woff', '.woff2', '.ttf', '.eot', '.mp4', '.webm', '.mp3', '.wav',
  '.zip', '.tar', '.gz', '.bz2', '.xz', '.7z', '.rar',
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.wasm', '.pyc', '.pyo', '.class', '.o', '.so', '.dylib', '.dll',
  '.exe', '.bin', '.dat', '.map',
]);

export function listFiles(root) {
  // Try git ls-files first
  try {
    const out = execFileSync('git', ['ls-files'], {
      cwd: root,
      encoding: 'utf-8',
      timeout: 10000,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const files = out.split('\n').filter(Boolean).map(f => f.replace(/\\/g, '/'));
    if (files.length > 0) return files;
  } catch {
    // Fall through to walk
  }

  // Walk the directory
  const files = [];
  walkDir(root, root, files);
  return files;
}

function walkDir(root, dir, files) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    const rel = relative(root, full).split(sep).join('/');
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      if (entry.name.startsWith('.') && entry.name !== '.') continue;
      walkDir(root, full, files);
    } else if (entry.isFile()) {
      const ext = entry.name.includes('.') ? '.' + entry.name.split('.').pop().toLowerCase() : '';
      if (SKIP_EXT.has(ext)) continue;
      files.push(rel);
    }
  }
}

// ---------------------------------------------------------------------------
// upPart: extract the "up" portion of dbmate/goose migration files
// ---------------------------------------------------------------------------

export function upPart(text) {
  // dbmate: -- migrate:up ... -- migrate:down
  const dbmateMatch = text.match(/--\s*migrate:up\b([\s\S]*?)(?:--\s*migrate:down\b|$)/i);
  if (dbmateMatch) return dbmateMatch[1];

  // goose: -- +goose Up ... -- +goose Down
  const gooseMatch = text.match(/--\s*\+goose\s+Up\b([\s\S]*?)(?:--\s*\+goose\s+Down\b|$)/i);
  if (gooseMatch) return gooseMatch[1];

  // No markers found, return the whole text
  return text;
}

// ---------------------------------------------------------------------------
// findSources: classify files into SQL, Prisma, Drizzle sources
// ---------------------------------------------------------------------------

export function findSources(root, files, options = {}) {
  const readText = typeof options === 'function' ? options : options && options.readText;
  const notes = [];
  const sql = [];
  const prisma = [];
  const drizzle = [];

  const prismaMigrations = [];
  const drizzleSqlDir = [];
  let drizzleJournal;
  const supabaseMigrations = [];
  const supabaseSchemas = [];
  const d1Migrations = [];
  const dbMigrate = [];
  const genericMigrations = [];
  const golangUp = [];
  let hasGolangDown = false;
  const dbmateGoose = [];
  const flywayVersioned = [];
  const flywayRepeatable = [];
  const sqlCandidates = [];
  const dumpCandidates = [];
  const codeFiles = [];

  // Classify paths in one pass. Only candidates that need their contents read
  // are swept again below.
  for (const f of files) {
    if (/\.prisma$/.test(f) && !f.includes('node_modules')) {
      prisma.push({ file: f, kind: 'prisma' });
    }
    if (f === 'drizzle/meta/_journal.json' && drizzleJournal === undefined) {
      drizzleJournal = f;
    }

    const isSql = /\.sql$/.test(f);
    // Flyway's expressions are case-insensitive, unlike the other SQL checks.
    if (isSql || /\.sql$/i.test(f)) {
      if (/\/V\d+(__|_).*\.sql$/i.test(f) || /^V\d+(__|_).*\.sql$/i.test(f)) {
        flywayVersioned.push(f);
      }
      if (/\/R(__|_).*\.sql$/i.test(f) || /^R(__|_).*\.sql$/i.test(f)) {
        flywayRepeatable.push(f);
      }
    }

    if (isSql) {
      sqlCandidates.push(f);

      if (/^prisma\/migrations\/[^/]+\/migration\.sql$/.test(f)) {
        prismaMigrations.push(f);
      }
      if (/^drizzle\/[^/]+\.sql$/.test(f)) {
        drizzleSqlDir.push(f);
      }
      if (/^supabase\/migrations\/[^/]+\.sql$/.test(f)) {
        supabaseMigrations.push(f);
      }
      if (/^supabase\/schemas\/[^/]+\.sql$/.test(f)) {
        supabaseSchemas.push(f);
      }

      if (/^migrations\/[^/]+\.sql$/.test(f)) {
        const down = /\.down\.sql$/.test(f);
        const up = /\.up\.sql$/.test(f);
        const flyway = /^[VR]\d*__/i.test(basename(f));
        if (!down && !up && !flyway) {
          // These two lists partition the same candidates: D1 excludes paths
          // mentioning Prisma or Supabase, and the generic list takes the rest.
          if (!f.includes('prisma') && !f.includes('supabase')) {
            d1Migrations.push(f);
          } else {
            genericMigrations.push(f);
          }
        }
      }

      if (/^db\/migrate\/[^/]+\.sql$/.test(f) &&
          !/\.down\.sql$/.test(f) &&
          !/^[VR]\d*__/i.test(basename(f))) {
        dbMigrate.push(f);
      }
      if (/\.up\.sql$/.test(f) && !f.includes('node_modules')) {
        golangUp.push(f);
      }
      if (/\.down\.sql$/.test(f)) {
        hasGolangDown = true;
      }
      if (/(^|\/)(schema|structure|dump|init)\.sql$/.test(f)) {
        dumpCandidates.push(f);
      }
    }

    if (/\.(ts|js|mts|cts)$/.test(f) &&
        !f.includes('node_modules') &&
        !f.includes('.test.') &&
        !f.includes('.spec.')) {
      codeFiles.push(f);
    }
  }

  // Prisma migrations sort by directory name (timestamp order).
  prismaMigrations.sort((a, b) => {
    const dirA = a.split('/')[2];
    const dirB = b.split('/')[2];
    return dirA.localeCompare(dirB);
  });

  supabaseMigrations.sort(numericCompare);
  supabaseSchemas.sort();

  // --- SQL sources ---
  const sqlFiles = [];

  if (supabaseMigrations.length > 0) {
    sqlFiles.push(...supabaseMigrations);
  } else if (supabaseSchemas.length > 0) {
    sqlFiles.push(...supabaseSchemas);
    notes.push('Using supabase/schemas/ (no migrations folder found)');
  }

  if (prismaMigrations.length > 0) {
    sqlFiles.push(...prismaMigrations);
  }

  // Drizzle SQL migrations: drizzle/*.sql with meta/_journal.json
  if (drizzleSqlDir.length > 0) {
    if (drizzleJournal) {
      // Order by journal, retaining the first path match for each entry.
      try {
        const journalText = readProjectText(root, drizzleJournal, readText);
        const journal = JSON.parse(journalText);
        if (journal.entries && Array.isArray(journal.entries)) {
          const drizzleSqlByPath = new Map();
          for (const f of drizzleSqlDir) {
            if (!drizzleSqlByPath.has(f)) drizzleSqlByPath.set(f, f);
          }
          const ordered = [];
          const orderedSet = new Set();
          for (const entry of journal.entries) {
            const tag = entry.tag || '';
            const match = drizzleSqlByPath.get(`drizzle/${tag}.sql`);
            if (match) {
              ordered.push(match);
              orderedSet.add(match);
            }
          }
          // Add any not in journal.
          for (const f of drizzleSqlDir) {
            if (!orderedSet.has(f)) {
              ordered.push(f);
              orderedSet.add(f);
            }
          }
          sqlFiles.push(...ordered);
        } else {
          sqlFiles.push(...drizzleSqlDir.sort(numericCompare));
        }
      } catch {
        sqlFiles.push(...drizzleSqlDir.sort(numericCompare));
      }
    } else {
      sqlFiles.push(...drizzleSqlDir.sort(numericCompare));
    }
  }

  d1Migrations.sort(numericCompare);
  dbMigrate.sort(numericCompare);
  genericMigrations.sort(numericCompare);
  golangUp.sort(numericCompare);
  if (golangUp.length > 0 && hasGolangDown) {
    notes.push('Ignoring *.down.sql files (golang-migrate down migrations)');
  }

  // dbmate / goose: files with migrate:up or +goose Up markers
  const sqlFileSet = new Set(sqlFiles);
  const golangUpSet = new Set(golangUp);
  for (const f of sqlCandidates) {
    if (sqlFileSet.has(f) || golangUpSet.has(f)) continue;
    try {
      const text = readProjectText(root, f, readText);
      if (/--\s*migrate:up\b/i.test(text) || /--\s*\+goose\s+Up\b/i.test(text)) {
        dbmateGoose.push(f);
      }
    } catch {
      // Skip unreadable files.
    }
  }
  dbmateGoose.sort(numericCompare);

  // Flyway: V1__x.sql (numeric version order), then R__ (repeatable).
  flywayVersioned.sort((a, b) => {
    const va = parseFlywayVersion(a);
    const vb = parseFlywayVersion(b);
    return va - vb;
  });
  flywayRepeatable.sort();

  // Full dumps: db/schema.sql, schema.sql, structure.sql, dump.sql, init.sql
  const dbmateGooseSet = new Set(dbmateGoose);
  const flywayVersionedSet = new Set(flywayVersioned);
  const flywayRepeatableSet = new Set(flywayRepeatable);
  const dumps = dumpCandidates.filter(f =>
    !sqlFileSet.has(f) &&
    !golangUpSet.has(f) &&
    !dbmateGooseSet.has(f) &&
    !flywayVersionedSet.has(f) &&
    !flywayRepeatableSet.has(f)
  );

  // Assemble SQL files in priority order.
  const allSql = [
    ...sqlFiles,
    ...d1Migrations,
    ...dbMigrate,
    ...genericMigrations,
    ...golangUp,
    ...dbmateGoose,
    ...flywayVersioned,
    ...flywayRepeatable,
  ];

  // Deduplicate.
  const seen = new Set();
  const uniqueSql = [];
  for (const f of allSql) {
    if (!seen.has(f)) {
      seen.add(f);
      uniqueSql.push(f);
    }
  }

  // Check: dump beside migrations -> migrations win.
  const hasMigrations = uniqueSql.length > 0;
  if (hasMigrations && dumps.length > 0) {
    for (const d of dumps) {
      notes.push(`Ignoring ${d} (migrations take priority over full dumps)`);
    }
  } else if (!hasMigrations && dumps.length > 0) {
    dumps.sort();
    uniqueSql.push(...dumps);
  }

  // Skip seeds, tests, fixtures.
  const filteredSql = uniqueSql.filter(f => {
    const lower = f.toLowerCase();
    if (/(^|\/)seeds?\//.test(lower)) return false;
    if (/(^|\/)seed\.sql$/.test(lower)) return false;
    if (/(^|\/)(tests?|fixtures?|__tests__|spec)\//.test(lower)) {
      // Unless the root itself is a tests/fixtures folder.
      return false;
    }
    if (/\.(test|spec)\.sql$/.test(lower)) return false;
    return true;
  });

  for (const f of filteredSql) {
    sql.push({ file: f, kind: 'sql' });
  }

  // Look for files that import from drizzle-orm.
  for (const f of codeFiles) {
    if (f.endsWith('drizzle.config.ts') || f.endsWith('drizzle.config.js')) {
      drizzle.push({ file: f, kind: 'drizzle' });
      continue;
    }
    try {
      const text = readProjectText(root, f, readText);
      if (text.includes('drizzle-orm/') && (
        text.includes('pgTable') || text.includes('mysqlTable') || text.includes('sqliteTable') ||
        text.includes('pgSchema') || text.includes('pgEnum') || text.includes('mysqlEnum')
      )) {
        drizzle.push({ file: f, kind: 'drizzle' });
      }
    } catch {
      // Skip unreadable files.
    }
  }

  return { sql, prisma, drizzle, notes };
}

function numericCompare(a, b) {
  const na = extractLeadingNumber(a);
  const nb = extractLeadingNumber(b);
  if (na !== null && nb !== null && na !== nb) return na - nb;
  return a.localeCompare(b);
}

function extractLeadingNumber(path) {
  const name = basename(path);
  const m = name.match(/^(\d+)/);
  return m ? parseInt(m[1], 10) : null;
}

function parseFlywayVersion(path) {
  const name = basename(path);
  const m = name.match(/^V(\d+(?:\.\d+)*)/i);
  if (!m) return 0;
  return parseFloat(m[1]);
}

// ---------------------------------------------------------------------------
// readSchema: read all sources and produce a finalized Schema
// ---------------------------------------------------------------------------

function applySqlFiles(schema, files, dialect) {
  const readSql = createSqlReader(schema, dialect);
  for (const { file, text } of files) readSql(text, file);
}

export function readSchema(root, options = {}) {
  const { source, readText } = options;
  const notes = [];

  const files = Array.isArray(options.files) ? [...options.files] : listFiles(root);
  const sources = findSources(root, files, readText);
  notes.push(...sources.notes);

  // If --source is given, filter to that path
  let activeSources = sources;
  if (source) {
    const prefix = source.replace(/\\/g, '/').replace(/^\.\//, '');
    activeSources = {
      sql: sources.sql.filter(s => s.file.startsWith(prefix)),
      prisma: sources.prisma.filter(s => s.file.startsWith(prefix)),
      drizzle: sources.drizzle.filter(s => s.file.startsWith(prefix)),
      notes: sources.notes,
    };
    if (activeSources.sql.length === 0 && activeSources.prisma.length === 0 && activeSources.drizzle.length === 0) {
      notes.push(`No sources found under --source ${source}`);
    }
  }

  // Read file contents
  const prismaFiles = [];
  for (const p of activeSources.prisma) {
    try {
      const text = readProjectText(root, p.file, readText);
      prismaFiles.push({ file: p.file, text });
    } catch {
      notes.push(`Could not read ${p.file}`);
    }
  }

  const drizzleFiles = [];
  for (const d of activeSources.drizzle) {
    try {
      const text = readProjectText(root, d.file, readText);
      drizzleFiles.push({ file: d.file, text });
    } catch {
      notes.push(`Could not read ${d.file}`);
    }
  }

  const sqlFiles = [];
  for (const s of activeSources.sql) {
    try {
      let text = readProjectText(root, s.file, readText);
      // Apply upPart for dbmate/goose files
      if (/--\s*migrate:up\b/i.test(text) || /--\s*\+goose\s+Up\b/i.test(text)) {
        text = upPart(text);
      }
      sqlFiles.push({ file: s.file, text });
    } catch {
      notes.push(`Could not read ${s.file}`);
    }
  }

  // Determine primary source
  let schema = null;

  if (prismaFiles.length > 0) {
    schema = parsePrisma(prismaFiles);
    // Merge SQL migrations for what Prisma cannot express
    if (sqlFiles.length > 0) {
      const sqlSchema = emptySchema(schema.dialect);
      sqlSchema.source = 'code';
      applySqlFiles(sqlSchema, sqlFiles, schema.dialect);
      schema = mergeSchemas(schema, [sqlSchema]);
      notes.push('Merged SQL migrations into Prisma schema for policies, triggers, views, and other SQL-only features');
    }
  } else if (drizzleFiles.length > 0) {
    schema = parseDrizzle(drizzleFiles);
    if (sqlFiles.length > 0) {
      const sqlSchema = emptySchema(schema.dialect);
      sqlSchema.source = 'code';
      applySqlFiles(sqlSchema, sqlFiles, schema.dialect);
      schema = mergeSchemas(schema, [sqlSchema]);
      notes.push('Merged SQL migrations into Drizzle schema for policies, triggers, views, and other SQL-only features');
    }
  } else if (sqlFiles.length > 0) {
    // SQL alone
    const dialect = detectDialect(sqlFiles.map(f => f.text));
    schema = emptySchema(dialect);
    schema.source = 'code';
    for (const { file } of sqlFiles) schema.sources.push({ file, kind: 'sql' });
    applySqlFiles(schema, sqlFiles, dialect);
  } else {
    // No sources found
    schema = emptySchema('postgres');
    schema.source = 'code';
    notes.push('No database schema sources found');
  }

  // Check for multiple independent databases (monorepo)
  const dbGroups = detectDatabaseGroups(activeSources);
  if (dbGroups.length > 1) {
    // Pick the one with most tables
    let best = null;
    let bestCount = -1;
    for (const group of dbGroups) {
      const count = countTablesInGroup(root, group, readText);
      if (count > bestCount) {
        bestCount = count;
        best = group;
      }
    }
    const others = dbGroups.filter(g => g !== best);
    if (others.length > 0) {
      const otherNames = others.map(g => g.name).join(', ');
      notes.push(`Multiple databases detected. Using ${best.name} (${bestCount} tables). Others: ${otherNames}. Use --source <path> to pick one.`);
    }
  }

  finalize(schema);
  schema.notes = notes;
  return schema;
}

// ---------------------------------------------------------------------------
// ormUsageMaps: the ORM name maps findUsage needs, for the source kind the
// schema was read from. Reads the same source files readSchema used (they
// are recorded in schema.sources).
// ---------------------------------------------------------------------------

function readTexts(root, paths, readText) {
  const out = [];
  for (const p of paths) {
    try {
      out.push({ file: p, text: readProjectText(root, p, readText) });
    } catch {
      // Skip unreadable files
    }
  }
  return out;
}

export function ormUsageMaps(root, schema, options = {}) {
  const readText = typeof options === 'function' ? options : options && options.readText;
  const maps = {};
  const prismaPaths = [];
  const drizzlePaths = [];
  for (const s of schema.sources || []) {
    if (s.kind === 'prisma') prismaPaths.push(s.file);
    else if (s.kind === 'drizzle') drizzlePaths.push(s.file);
  }
  if (prismaPaths.length) {
    const files = readTexts(root, prismaPaths, readText);
    if (files.length) {
      maps.prismaModels = prismaModelNames(files);
      maps.prismaRelations = prismaRelationMap(files);
    }
  }
  if (drizzlePaths.length) {
    const files = readTexts(root, drizzlePaths, readText);
    if (files.length) {
      maps.drizzleTables = drizzleTableNames(files);
      maps.drizzleRelations = drizzleRelationMap(files, maps.drizzleTables);
    }
  }
  return maps;
}

// ---------------------------------------------------------------------------
// Detect independent database groups (e.g. apps/a/prisma, apps/b/prisma)
// ---------------------------------------------------------------------------

function detectDatabaseGroups(sources) {
  const groups = new Map(); // rootDir -> { name, sources: [] }

  for (const s of [...sources.prisma, ...sources.drizzle, ...sources.sql]) {
    // Find the "database root" - the directory containing the schema
    let dbRoot = dirname(s.file);
    // Go up to find a meaningful root
    if (dbRoot.endsWith('/prisma') || dbRoot.endsWith('/drizzle') ||
        dbRoot.endsWith('/migrations') || dbRoot.endsWith('/supabase')) {
      dbRoot = dirname(dbRoot);
    }
    if (dbRoot === '.') dbRoot = '(root)';

    if (!groups.has(dbRoot)) {
      groups.set(dbRoot, { name: dbRoot, sources: [] });
    }
    groups.get(dbRoot).sources.push(s);
  }

  return [...groups.values()];
}

function countTablesInGroup(root, group, readText) {
  // Rough count: count CREATE TABLE in SQL, model in prisma, pgTable in drizzle
  let count = 0;
  for (const s of group.sources) {
    try {
      const text = readProjectText(root, s.file, readText);
      if (s.kind === 'sql') {
        const matches = text.match(/create\s+table/gi);
        if (matches) count += matches.length;
      } else if (s.kind === 'prisma') {
        const matches = text.match(/^model\s+/gm);
        if (matches) count += matches.length;
      } else if (s.kind === 'drizzle') {
        const matches = text.match(/(pgTable|mysqlTable|sqliteTable)\s*\(/g);
        if (matches) count += matches.length;
      }
    } catch {
      // Skip
    }
  }
  return count;
}
