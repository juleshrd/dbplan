// changes.mjs — what changed since the last map, and read-only git facts.
// Signatures: docs/contract.md. Zero dependencies, Node 18+, ES modules.
//
// diffSchemas(before, after) -> [{ table, change: "new|changed|removed", details: [...] }]
// gitFacts(root, schema, { days, maxCommits }) -> { available, reason, uncommitted, commits }

import { execFileSync } from 'node:child_process';
import { isBookkeepingTable, normalizeType } from './drift.mjs';

// ---------------------------------------------------------------------------
// diffSchemas
// ---------------------------------------------------------------------------

// Tables that never belong on a map or in a change list: external stubs and
// migration bookkeeping.
function usableTables(schema) {
  return (schema.tables || []).filter(
    (t) => t && !t.external && !isBookkeepingTable(t.id ?? t.name)
  );
}

function lowerSet(list) {
  return (list || []).map((x) => String(x).toLowerCase()).sort().join(',');
}

function fkKey(fk) {
  return [
    lowerSet(fk.columns),
    String(fk.refTable ?? '').toLowerCase(),
    lowerSet(fk.refColumns),
    String(fk.onDelete ?? '').toLowerCase(),
  ].join('|');
}

function indexKey(ix) {
  if (ix.name !== null && ix.name !== undefined) return `n:${String(ix.name).toLowerCase()}`;
  return `c:${lowerSet(ix.columns)}:${ix.unique ? 1 : 0}:${String(ix.where ?? '').toLowerCase()}`;
}

function diffTable(before, after, dialect) {
  const details = [];
  const beforeCols = new Map((before.columns || []).map((c) => [String(c.name).toLowerCase(), c]));
  const afterCols = new Map((after.columns || []).map((c) => [String(c.name).toLowerCase(), c]));

  for (const [key, c] of afterCols) {
    const b = beforeCols.get(key);
    if (!b) {
      details.push(`Added column ${c.name}`);
      continue;
    }
    const a = normalizeType(c.type, dialect);
    const bb = normalizeType(b.type, dialect);
    if (a !== bb) details.push(`Changed column ${c.name} from ${b.type} to ${c.type}`);
    if (!!c.nullable !== !!b.nullable) {
      details.push(c.nullable ? `Column ${c.name} is now optional` : `Column ${c.name} is now required`);
    }
  }
  for (const [key, c] of beforeCols) {
    if (!afterCols.has(key)) details.push(`Removed column ${c.name}`);
  }

  if (lowerSet(before.primaryKey) !== lowerSet(after.primaryKey)) {
    details.push(`Primary key is now (${(after.primaryKey || []).join(', ')})`);
  }

  const beforeFks = new Map((before.foreignKeys || []).map((f) => [fkKey(f), f]));
  const afterFks = new Map((after.foreignKeys || []).map((f) => [fkKey(f), f]));
  for (const [k, f] of afterFks) {
    if (!beforeFks.has(k)) details.push(`Added foreign key (${f.columns.join(', ')}) to ${f.refTable}`);
  }
  for (const [k, f] of beforeFks) {
    if (!afterFks.has(k)) details.push(`Removed foreign key (${f.columns.join(', ')}) to ${f.refTable}`);
  }

  const beforeUniques = new Set((before.uniques || []).map((u) => lowerSet(u.columns)));
  const afterUniques = new Set((after.uniques || []).map((u) => lowerSet(u.columns)));
  for (const u of after.uniques || []) {
    if (!beforeUniques.has(lowerSet(u.columns))) details.push(`Added unique constraint on (${u.columns.join(', ')})`);
  }
  for (const u of before.uniques || []) {
    if (!afterUniques.has(lowerSet(u.columns))) details.push(`Removed unique constraint on (${u.columns.join(', ')})`);
  }

  const beforeIdx = new Set((before.indexes || []).map(indexKey));
  const afterIdx = new Set((after.indexes || []).map(indexKey));
  for (const ix of after.indexes || []) {
    if (!beforeIdx.has(indexKey(ix))) {
      details.push(`Added index ${ix.name || '(unnamed)'} on (${(ix.columns || []).join(', ')})`);
    }
  }
  for (const ix of before.indexes || []) {
    if (!afterIdx.has(indexKey(ix))) details.push(`Removed index ${ix.name || '(unnamed)'}`);
  }

  const beforeChecks = new Set((before.checks || []).map((c) => `${c.name}|${c.expression}`));
  const afterChecks = new Set((after.checks || []).map((c) => `${c.name}|${c.expression}`));
  for (const c of after.checks || []) {
    if (!beforeChecks.has(`${c.name}|${c.expression}`)) details.push(`Added check (${c.expression})`);
  }
  for (const c of before.checks || []) {
    if (!afterChecks.has(`${c.name}|${c.expression}`)) details.push(`Removed check (${c.expression})`);
  }

  const bRls = before.rls || { enabled: false, forced: false };
  const aRls = after.rls || { enabled: false, forced: false };
  if (!!bRls.enabled !== !!aRls.enabled) {
    details.push(aRls.enabled ? 'Enabled row level security' : 'Disabled row level security');
  }
  if (!!bRls.forced !== !!aRls.forced) {
    details.push(aRls.forced ? 'Row level security is now forced' : 'Row level security is no longer forced');
  }

  const beforePolicies = new Set((before.policies || []).map((p) => String(p.name).toLowerCase()));
  const afterPolicies = new Set((after.policies || []).map((p) => String(p.name).toLowerCase()));
  for (const p of after.policies || []) {
    if (!beforePolicies.has(String(p.name).toLowerCase())) details.push(`Added policy ${p.name}`);
  }
  for (const p of before.policies || []) {
    if (!afterPolicies.has(String(p.name).toLowerCase())) details.push(`Removed policy ${p.name}`);
  }

  const beforeTriggers = new Set((before.triggers || []).map((t) => String(t.name).toLowerCase()));
  const afterTriggers = new Set((after.triggers || []).map((t) => String(t.name).toLowerCase()));
  for (const t of after.triggers || []) {
    if (!beforeTriggers.has(String(t.name).toLowerCase())) details.push(`Added trigger ${t.name}`);
  }
  for (const t of before.triggers || []) {
    if (!afterTriggers.has(String(t.name).toLowerCase())) details.push(`Removed trigger ${t.name}`);
  }

  if ((before.kind || 'table') !== (after.kind || 'table')) {
    details.push(`Changed from ${before.kind || 'table'} to ${after.kind || 'table'}`);
  }
  if ((before.definition ?? null) !== (after.definition ?? null) && after.definition != null) {
    details.push('Changed the view definition');
  }
  return details;
}

// What changed between two schemas. External stubs and bookkeeping tables are
// ignored. `before` may be null (no previous map): then there is nothing to
// compare and the result is empty.
export function diffSchemas(before, after) {
  if (!before || !after) return [];
  const dialect = after.dialect || before.dialect || 'postgres';
  const out = [];
  const beforeTables = usableTables(before);
  const afterTables = usableTables(after);
  const beforeById = new Map(beforeTables.map((t) => [String(t.id).toLowerCase(), t]));
  const afterById = new Map(afterTables.map((t) => [String(t.id).toLowerCase(), t]));

  for (const t of afterTables) {
    const b = beforeById.get(String(t.id).toLowerCase());
    if (!b) {
      out.push({ table: t.id, change: 'new', details: [`Created table ${t.name}`] });
      continue;
    }
    const details = diffTable(b, t, dialect);
    if (details.length) out.push({ table: t.id, change: 'changed', details });
  }
  for (const t of beforeTables) {
    if (!afterById.has(String(t.id).toLowerCase())) {
      out.push({ table: t.id, change: 'removed', details: [`Removed table ${t.name}`] });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// gitFacts: read-only git commands only (status, log, rev-parse)
// ---------------------------------------------------------------------------

function git(root, args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf-8',
    timeout: 15000,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

// file -> Set of table ids, from table source files, usage files and
// function files.
function fileTableMap(schema) {
  const map = new Map();
  const add = (file, table) => {
    if (!file || !table) return;
    const f = String(file).replace(/\\/g, '/');
    if (!map.has(f)) map.set(f, new Set());
    map.get(f).add(table);
  };
  for (const t of schema.tables || []) add(t.file, t.id);
  for (const u of schema.usage || []) add(u.file, u.table);
  for (const f of schema.functions || []) {
    for (const t of f.tables || []) add(f.file, t);
  }
  return map;
}

function statusWord(xy) {
  if (xy === '??') return 'untracked';
  if (xy.includes('A')) return 'added';
  if (xy.includes('D')) return 'deleted';
  if (xy.includes('R')) return 'renamed';
  if (xy.includes('C')) return 'copied';
  if (xy.includes('M')) return 'modified';
  return 'changed';
}

// Facts about uncommitted changes and recent commits that touch schema files
// or files that use tables. Never throws: without git (or outside a
// repository) it returns { available: false }.
export function gitFacts(root, schema, options = {}) {
  const days = options.days ?? 14;
  const maxCommits = options.maxCommits ?? 20;
  const empty = { available: false, reason: 'not a git repository or git is not installed', uncommitted: [], commits: [] };
  const fileTables = fileTableMap(schema || {});

  try {
    git(root, ['rev-parse', '--is-inside-work-tree']);
  } catch {
    return empty;
  }

  const result = { available: true, reason: null, uncommitted: [], commits: [] };

  // Uncommitted changes: porcelain -z, entries are "XY path\0" (renames carry
  // a second path, which we skip).
  try {
    const out = git(root, ['status', '--porcelain', '-z', '-uall']);
    const parts = out.split('\0');
    for (let i = 0; i < parts.length; i++) {
      const entry = parts[i];
      if (!entry || entry.length < 4) continue;
      const xy = entry.slice(0, 2);
      const path = entry.slice(3).replace(/\\/g, '/');
      if (xy.includes('R') || xy.includes('C')) i++; // skip the "from" path
      const tables = fileTables.get(path);
      if (!tables) continue;
      result.uncommitted.push({ file: path, status: statusWord(xy), tables: [...tables] });
    }
  } catch {
    // status failed; leave the list empty
  }

  // Recent commits: one log pass, headers marked with \x01 so file lines can
  // never be mistaken for a commit.
  try {
    const out = git(root, [
      'log',
      `--since=${days} days ago`,
      '--max-count=500',
      '--name-only',
      '--format=%x01%H%x09%h%x09%ci%x09%s',
    ]);
    let current = null;
    for (const line of out.split('\n')) {
      if (line.startsWith('\x01')) {
        if (current && current.files.length && result.commits.length < maxCommits) {
          result.commits.push(current);
        }
        const [hash, short, date, subject] = line.slice(1).split('\t');
        current = { hash, short, date, subject, files: [], tables: [] };
        continue;
      }
      if (!current) continue;
      const file = line.trim().replace(/\\/g, '/');
      if (!file) continue;
      const tables = fileTables.get(file);
      if (!tables) continue;
      current.files.push(file);
      for (const t of tables) if (!current.tables.includes(t)) current.tables.push(t);
    }
    if (current && current.files.length && result.commits.length < maxCommits) {
      result.commits.push(current);
    }
  } catch {
    // log failed; leave the list empty
  }

  return result;
}
