// model.mjs — empty schema, ids, merge, normalise.
// Shapes and signatures: docs/contract.md. Zero dependencies, Node 18+, ES modules.

const DEFAULT_SCHEMAS = new Set(['', 'public', 'main', 'dbo']);

export function defaultSchema(dialect) {
  if (dialect === 'sqlite') return 'main';
  if (dialect === 'mysql') return null;
  return 'public';
}

export function emptySchema(dialect = 'postgres') {
  return {
    version: 1,
    dialect: dialect || 'postgres',
    source: 'code',
    sources: [],
    tables: [],
    enums: [],
    functions: [],
    usage: [],
    warnings: [],
  };
}

// Bare name when the schema is public/main/dbo or absent, else schema.name.
// Case is kept as given: readers fold unquoted Postgres identifiers themselves.
export function tableId(schema, name) {
  if (name === null || name === undefined) return null;
  const s = schema === null || schema === undefined ? '' : String(schema);
  if (DEFAULT_SCHEMAS.has(s.toLowerCase())) return String(name);
  return `${s}.${name}`;
}

export function idEq(a, b) {
  if (a === b) return true;
  if (a === null || a === undefined || b === null || b === undefined) return false;
  return String(a).toLowerCase() === String(b).toLowerCase();
}

export function sameName(a, b) {
  if (a === b) return true;
  if (a === null || a === undefined || b === null || b === undefined) return false;
  return String(a).toLowerCase() === String(b).toLowerCase();
}

// Exact id, then case-insensitive id, then a unique bare-name match.
export function findTable(schema, id) {
  if (id === null || id === undefined) return null;
  const tables = (schema && schema.tables) || [];
  const exact = tables.find((t) => t.id === id);
  if (exact) return exact;
  const lower = String(id).toLowerCase();
  const ci = tables.find((t) => String(t.id).toLowerCase() === lower);
  if (ci) return ci;
  if (!String(id).includes('.')) {
    const byName = tables.filter((t) => String(t.name).toLowerCase() === lower);
    if (byName.length === 1) return byName[0];
  }
  return null;
}

export function findColumn(table, name) {
  if (!table || !Array.isArray(table.columns)) return null;
  return (
    table.columns.find((c) => c.name === name) ||
    table.columns.find((c) => sameName(c.name, name)) ||
    null
  );
}

// The enum a column type refers to, if any. Type text may carry a schema,
// parentheses (numeric(10,2)) and array markers (text[]).
export function matchEnum(schema, type) {
  if (!type || !schema || !Array.isArray(schema.enums)) return null;
  let base = String(type).trim();
  while (base.endsWith('[]')) base = base.slice(0, -2).trim();
  const paren = base.indexOf('(');
  if (paren >= 0) base = base.slice(0, paren).trim();
  const last = base.includes('.') ? base.slice(base.lastIndexOf('.') + 1) : base;
  const lower = last.toLowerCase();
  if (!lower) return null;
  return (
    schema.enums.find((e) => {
      const id = String(e.id ?? '').toLowerCase();
      const name = String(e.name ?? '').toLowerCase();
      const idLast = id.includes('.') ? id.slice(id.lastIndexOf('.') + 1) : id;
      return id === lower || name === lower || idLast === lower;
    }) || null
  );
}

function dedupeBy(arr, keyFn) {
  const seen = new Set();
  const out = [];
  for (const x of arr) {
    if (x === null || x === undefined) continue;
    const k = keyFn(x);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(x);
  }
  return out;
}

function deepCopy(x) {
  if (x === undefined) return undefined;
  return JSON.parse(JSON.stringify(x));
}

function indexKey(i) {
  if (i.name !== null && i.name !== undefined) return `n:${i.name}`;
  return JSON.stringify([i.columns, i.unique, i.where, i.method]);
}

function normalizeTable(t, dialect) {
  if (t.id === null || t.id === undefined) t.id = tableId(t.schema, t.name);
  if (t.schema === undefined) t.schema = defaultSchema(dialect);
  t.kind = t.kind ?? 'table';
  t.external = !!t.external;
  t.comment = t.comment ?? null;
  t.columns = Array.isArray(t.columns) ? t.columns : [];
  for (const c of t.columns) {
    if (c.nullable === undefined) c.nullable = true;
    c.default = c.default ?? null;
    c.primaryKey = !!c.primaryKey;
    c.unique = !!c.unique;
    c.generated = !!c.generated;
    c.enum = c.enum ?? null;
    c.comment = c.comment ?? null;
  }
  t.columns = dedupeBy(t.columns, (c) => c.name);
  t.primaryKey = Array.isArray(t.primaryKey) ? [...t.primaryKey] : [];
  t.foreignKeys = dedupeBy(
    (Array.isArray(t.foreignKeys) ? t.foreignKeys : []).map((fk) => ({
      name: fk.name ?? null,
      columns: Array.isArray(fk.columns) ? [...fk.columns] : [],
      refTable: fk.refTable ?? null,
      refColumns: Array.isArray(fk.refColumns) ? [...fk.refColumns] : [],
      onDelete: fk.onDelete ?? null,
      onUpdate: fk.onUpdate ?? null,
    })),
    (fk) => JSON.stringify([fk.name, fk.columns, fk.refTable, fk.refColumns, fk.onDelete, fk.onUpdate])
  );
  t.uniques = dedupeBy(
    (Array.isArray(t.uniques) ? t.uniques : []).map((u) => ({
      name: u.name ?? null,
      columns: Array.isArray(u.columns) ? [...u.columns] : [],
    })),
    (u) => JSON.stringify([u.name, u.columns])
  );
  t.indexes = dedupeBy(
    (Array.isArray(t.indexes) ? t.indexes : []).map((i) => ({
      name: i.name ?? null,
      columns: Array.isArray(i.columns) ? [...i.columns] : [],
      unique: !!i.unique,
      where: i.where ?? null,
      method: i.method ?? null,
    })),
    indexKey
  );
  t.checks = dedupeBy(
    (Array.isArray(t.checks) ? t.checks : []).map((c) => ({ name: c.name ?? null, expression: c.expression ?? '' })),
    (c) => JSON.stringify([c.name, c.expression])
  );
  const rlsUnknown = t.rls && Array.isArray(t.rls.unknown)
    ? dedupeBy(
        t.rls.unknown.filter((u) => u && typeof u === 'object').map((u) => ({
          file: u.file ?? null,
          line: u.line ?? null,
          field: typeof u.field === 'string' ? u.field : 'unknown',
        })),
        (u) => JSON.stringify([u.file, u.line, u.field])
      )
    : [];
  t.rls = { enabled: !!(t.rls && t.rls.enabled), forced: !!(t.rls && t.rls.forced) };
  if (rlsUnknown.length) t.rls.unknown = rlsUnknown;
  t.policies = dedupeBy(Array.isArray(t.policies) ? t.policies : [], (p) => p.name);
  t.triggers = dedupeBy(Array.isArray(t.triggers) ? t.triggers : [], (tr) => tr.name);
  t.definition = t.definition ?? null;
  t.dependsOn = Array.isArray(t.dependsOn) ? [...t.dependsOn] : [];
  t.options = t.options ?? null;
  t.partitions = t.partitions ?? 0;
  t.stats = t.stats ?? null;
  t.file = t.file ?? null;
  t.line = t.line ?? null;
}

function resolveRefUsing(ref, find) {
  if (ref === null || ref === undefined || ref === '') return null;
  const direct = find(ref);
  if (direct) return direct;
  const s = String(ref);
  const dot = s.indexOf('.');
  if (dot > 0) {
    const viaId = find(tableId(s.slice(0, dot), s.slice(dot + 1)));
    if (viaId) return viaId;
  }
  return null;
}

// The table a written reference points at, or null. Accepts a canonical id, a
// bare name and schema.name text (public.profiles resolves to the table whose
// id is "profiles"). No bare-name fallback for dotted refs: auth.users must
// not link to a public.users.
export function resolveTableRef(schema, ref) {
  return resolveRefUsing(ref, (id) => findTable(schema, id));
}

// Finalize-only lookup state. Nothing is retained on the schema or module, so
// later external mutations cannot inherit a stale index.
function createTableRefIndex(tables) {
  const exactIds = new Map();
  const caseInsensitiveIds = new Map();
  const bareNames = new Map();

  function add(t) {
    if (!exactIds.has(t.id)) exactIds.set(t.id, t);
    const lowerId = String(t.id).toLowerCase();
    if (!caseInsensitiveIds.has(lowerId)) caseInsensitiveIds.set(lowerId, t);
    const lowerName = String(t.name).toLowerCase();
    const named = bareNames.get(lowerName);
    if (named) named.count++;
    else bareNames.set(lowerName, { table: t, count: 1 });
  }

  function find(id) {
    if (id === null || id === undefined) return null;
    const exact = exactIds.get(id);
    if (exact !== undefined && exact.id === id) return exact;
    const text = String(id);
    const lower = text.toLowerCase();
    const ci = caseInsensitiveIds.get(lower);
    if (ci) return ci;
    if (!text.includes('.')) {
      const named = bareNames.get(lower);
      if (named && named.count === 1) return named.table;
    }
    return null;
  }

  for (const t of tables) add(t);
  return { add, resolve: (ref) => resolveRefUsing(ref, find) };
}

function createExternalTable(schema, refId, referrer) {
  const s = String(refId);
  const dot = s.indexOf('.');
  const schemaName = dot >= 0 ? s.slice(0, dot) : defaultSchema(schema.dialect);
  const name = dot >= 0 ? s.slice(dot + 1) : s;
  return {
    id: tableId(schemaName, name),
    schema: schemaName,
    name,
    kind: 'table',
    external: true,
    comment: null,
    columns: [],
    primaryKey: [],
    foreignKeys: [],
    uniques: [],
    indexes: [],
    checks: [],
    rls: { enabled: false, forced: false },
    policies: [],
    triggers: [],
    definition: null,
    dependsOn: [],
    options: null,
    partitions: 0,
    stats: null,
    file: referrer ? referrer.file ?? null : null,
    line: referrer ? referrer.line ?? null : null,
  };
}

function insertExternal(schema, refId, referrer, index) {
  const table = createExternalTable(schema, refId, referrer);
  schema.tables.push(table);
  if (index) index.add(table);
  return table;
}

// Finds the table a reference points at, or adds an external stub for it.
// Returns the table (existing or new), or null when the ref is empty.
export function ensureExternal(schema, refId, referrer) {
  if (refId === null || refId === undefined || refId === '') return null;
  const found = resolveTableRef(schema, refId);
  if (found) return found;
  return insertExternal(schema, refId, referrer);
}

function ensureExternalIndexed(schema, refId, referrer, index) {
  if (refId === null || refId === undefined || refId === '') return null;
  const found = index.resolve(refId);
  if (found) return found;
  return insertExternal(schema, refId, referrer, index);
}

// Adds external tables for unknown refs, fills refColumns from the target's
// primary key, sets column flags, removes duplicates. Mutates and returns schema.
export function finalize(schema) {
  if (!schema || typeof schema !== 'object') return schema;
  schema.version = schema.version ?? 1;
  schema.dialect = schema.dialect ?? 'postgres';
  schema.source = schema.source ?? 'code';
  schema.sources = Array.isArray(schema.sources) ? schema.sources : [];
  schema.tables = Array.isArray(schema.tables) ? schema.tables : [];
  schema.enums = Array.isArray(schema.enums) ? schema.enums : [];
  schema.functions = Array.isArray(schema.functions) ? schema.functions : [];
  schema.usage = Array.isArray(schema.usage) ? schema.usage : [];
  schema.warnings = Array.isArray(schema.warnings) ? schema.warnings : [];

  // duplicate tables: first wins
  {
    const seen = new Set();
    schema.tables = schema.tables.filter((t) => {
      if (!t || t.id === null || t.id === undefined) return false;
      if (seen.has(t.id)) return false;
      seen.add(t.id);
      return true;
    });
  }

  for (const t of schema.tables) normalizeTable(t, schema.dialect);
  schema.enums = dedupeBy(schema.enums, (e) => e.id);
  schema.functions = dedupeBy(schema.functions, (f) => f.id);

  // resolve foreign keys and view dependencies; external stubs for unknown refs
  const tableRefs = createTableRefIndex(schema.tables);
  for (const t of [...schema.tables]) {
    for (const fk of t.foreignKeys) {
      if (fk.refTable === null || fk.refTable === undefined) continue;
      const target = tableRefs.resolve(fk.refTable);
      if (target) {
        fk.refTable = target.id;
        if (!fk.refColumns || fk.refColumns.length === 0) {
          fk.refColumns =
            target.primaryKey && target.primaryKey.length
              ? [...target.primaryKey]
              : target.external
                ? ['id']
                : [];
        }
      } else {
        const stub = ensureExternalIndexed(schema, fk.refTable, t, tableRefs);
        if (stub) {
          fk.refTable = stub.id;
          if (!fk.refColumns || fk.refColumns.length === 0) fk.refColumns = ['id'];
        }
      }
    }
    if (t.kind === 'view' || t.kind === 'materialized_view') {
      const deps = [];
      for (const d of t.dependsOn) {
        const target = tableRefs.resolve(d);
        if (target) {
          if (!idEq(target.id, t.id) && !deps.includes(target.id)) deps.push(target.id);
        } else {
          const stub = ensureExternalIndexed(schema, d, t, tableRefs);
          const id = stub ? stub.id : d;
          if (!deps.includes(id)) deps.push(id);
        }
      }
      t.dependsOn = deps;
    }
  }

  // Resolve each constraint to one column, preferring the exact SQL name.
  // Quoted columns that differ only by case must not share flags.
  for (const t of schema.tables) {
    for (const name of t.primaryKey) {
      const col = findColumn(t, name);
      if (col) {
        col.primaryKey = true;
        col.nullable = false;
      }
    }
    for (const unique of t.uniques) {
      if (unique.columns.length !== 1) continue;
      const col = findColumn(t, unique.columns[0]);
      if (col) col.unique = true;
    }
    for (const index of t.indexes) {
      if (!index.unique || index.where || index.columns.length !== 1) continue;
      const col = findColumn(t, index.columns[0]);
      if (col) col.unique = true;
    }
    for (const c of t.columns) {
      if (c.enum === null || c.enum === undefined) {
        const e = matchEnum(schema, c.type);
        if (e) c.enum = e.id;
      }
    }
  }

  // function table lists: only ids of tables in the schema survive. Words
  // that are not tables (column names, SELECT INTO variables, OLD./NEW.
  // references) are dropped here, at finalize, when the whole table set is
  // known and written refs resolve against it.
  for (const f of schema.functions) {
    const tabs = [];
    for (const d of f.tables || []) {
      const target = tableRefs.resolve(d);
      if (!target) continue;
      if (!tabs.includes(target.id)) tabs.push(target.id);
    }
    f.tables = tabs;
  }

  if (schema.codeHints === undefined) schema.codeHints = null;

  schema.warnings = dedupeBy(schema.warnings, (w) => JSON.stringify([w.file, w.line, w.message]));
  return schema;
}

// primary wins; others fill in only what is missing: whole tables, and on
// existing tables comments, policies, indexes, uniques, checks, triggers and
// RLS, plus enums, functions, sources, warnings and usage at the top level.
// Mutates and returns primary.
export function mergeSchemas(primary, others) {
  if (!primary || typeof primary !== 'object') return primary;
  primary.sources = Array.isArray(primary.sources) ? primary.sources : [];
  primary.tables = Array.isArray(primary.tables) ? primary.tables : [];
  primary.enums = Array.isArray(primary.enums) ? primary.enums : [];
  primary.functions = Array.isArray(primary.functions) ? primary.functions : [];
  primary.usage = Array.isArray(primary.usage) ? primary.usage : [];
  primary.warnings = Array.isArray(primary.warnings) ? primary.warnings : [];
  const list = (Array.isArray(others) ? others : [others]).filter(Boolean);
  for (const other of list) {
    if (other === primary) continue;
    for (const s of other.sources || []) {
      if (!primary.sources.some((x) => x.file === s.file && x.kind === s.kind)) primary.sources.push({ ...s });
    }
    for (const t of other.tables || []) {
      if (!t) continue;
      const existing = findTable(primary, t.id);
      if (!existing) {
        primary.tables.push(deepCopy(t));
        continue;
      }
      if (!existing.comment && t.comment) existing.comment = t.comment;
      existing.policies = Array.isArray(existing.policies) ? existing.policies : [];
      existing.indexes = Array.isArray(existing.indexes) ? existing.indexes : [];
      existing.uniques = Array.isArray(existing.uniques) ? existing.uniques : [];
      existing.checks = Array.isArray(existing.checks) ? existing.checks : [];
      existing.triggers = Array.isArray(existing.triggers) ? existing.triggers : [];
      for (const p of t.policies || []) {
        if (!existing.policies.some((x) => x.name === p.name)) existing.policies.push(deepCopy(p));
      }
      for (const i of t.indexes || []) {
        if (!existing.indexes.some((x) => indexKey(x) === indexKey(i))) existing.indexes.push(deepCopy(i));
      }
      for (const u of t.uniques || []) {
        const k = JSON.stringify([u.name, u.columns]);
        if (!existing.uniques.some((x) => JSON.stringify([x.name, x.columns]) === k)) existing.uniques.push(deepCopy(u));
      }
      for (const c of t.checks || []) {
        if (!existing.checks.some((x) => x.name === c.name && x.expression === c.expression)) existing.checks.push(deepCopy(c));
      }
      for (const tr of t.triggers || []) {
        if (!existing.triggers.some((x) => x.name === tr.name)) existing.triggers.push(deepCopy(tr));
      }
      existing.rls = existing.rls || { enabled: false, forced: false };
      if (!existing.rls.enabled && !existing.rls.forced && t.rls && (t.rls.enabled || t.rls.forced)) {
        const unknown = existing.rls.unknown;
        existing.rls = { enabled: !!t.rls.enabled, forced: !!t.rls.forced };
        if (unknown) existing.rls.unknown = unknown;
      }
      if (t.rls && Array.isArray(t.rls.unknown)) {
        const unknown = Array.isArray(existing.rls.unknown) ? existing.rls.unknown : [];
        for (const u of t.rls.unknown) {
          if (!u || typeof u !== 'object') continue;
          const copy = {
            file: u.file ?? null,
            line: u.line ?? null,
            field: typeof u.field === 'string' ? u.field : 'unknown',
          };
          if (!unknown.some((x) => x.file === copy.file && x.line === copy.line && x.field === copy.field)) {
            unknown.push(copy);
          }
        }
        if (unknown.length) existing.rls.unknown = unknown;
      }
    }
    for (const e of other.enums || []) {
      if (!primary.enums.some((x) => x.id === e.id)) primary.enums.push(deepCopy(e));
    }
    for (const f of other.functions || []) {
      if (!primary.functions.some((x) => x.id === f.id)) primary.functions.push(deepCopy(f));
    }
    for (const w of other.warnings || []) {
      if (!primary.warnings.some((x) => x.file === w.file && x.line === w.line && x.message === w.message)) {
        primary.warnings.push({ ...w });
      }
    }
    for (const u of other.usage || []) {
      if (!primary.usage.some((x) => x.table === u.table && x.file === u.file && x.line === u.line && x.op === u.op)) {
        primary.usage.push({ ...u });
      }
    }
  }
  return primary;
}
