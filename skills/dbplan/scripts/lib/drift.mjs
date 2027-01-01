// drift.mjs — code schema vs live schema.
// Signatures: docs/contract.md. Zero dependencies, Node 18+, ES modules.

import { findColumn, idEq } from './model.mjs';
import { tokenize } from './sql-tokens.mjs';

// Schemas a default Postgres read leaves out: the Supabase internal ones.
// drift.mjs owns the list so live.mjs can import it without a cycle.
const SUPABASE_SCHEMAS = new Set([
  'auth', 'storage', 'realtime', 'vault', 'extensions', 'graphql',
  'pgsodium', 'net', 'pgbouncer',
]);

export function isSupabaseInternalSchema(name) {
  const s = String(name ?? '').toLowerCase();
  return SUPABASE_SCHEMAS.has(s) || s.startsWith('supabase_');
}

// Migration bookkeeping tables are noise on the map and in drift reports.
const BOOKKEEPING_TABLES = new Set([
  '_prisma_migrations',
  'schema_migrations',
  '__drizzle_migrations',
  'd1_migrations',
  'sqlite_sequence',
  'sqlite_stat1',
  'sqlite_stat4',
  'knex_migrations',
  'knex_migrations_lock',
  'flyway_schema_history',
  'goose_db_version',
  'alembic_version',
  'ar_internal_metadata',
]);
const BOOKKEEPING_SCHEMAS = new Set(['supabase_migrations']);

// Accepts a bare name or a dotted "schema.name" id, case-insensitive.
export function isBookkeepingTable(name) {
  if (name === null || name === undefined) return false;
  let s = String(name).trim().toLowerCase();
  if (!s) return false;
  const dot = s.indexOf('.');
  if (dot >= 0) {
    if (BOOKKEEPING_SCHEMAS.has(s.slice(0, dot))) return true;
    s = s.slice(dot + 1);
  }
  return BOOKKEEPING_TABLES.has(s);
}

// ---------------------------------------------------------------------------
// type normalisation
// ---------------------------------------------------------------------------

const PG_ALIASES = new Map([
  ['int2', 'smallint'], ['smallint', 'smallint'],
  ['int4', 'integer'], ['int', 'integer'], ['integer', 'integer'],
  ['int8', 'bigint'], ['bigint', 'bigint'],
  ['float4', 'real'], ['real', 'real'],
  ['float8', 'double precision'], ['double precision', 'double precision'],
  ['double', 'double precision'], ['float', 'double precision'],
  ['bool', 'boolean'], ['boolean', 'boolean'],
  ['varchar', 'character varying'], ['character varying', 'character varying'],
  ['char', 'character'], ['character', 'character'],
  ['decimal', 'numeric'], ['numeric', 'numeric'],
  ['serial', 'integer'], ['serial4', 'integer'],
  ['bigserial', 'bigint'], ['serial8', 'bigint'],
  ['smallserial', 'smallint'], ['serial2', 'smallint'],
  ['datetime', 'timestamp'],
]);

const MYSQL_ALIASES = new Map([
  ['tinyint', 'smallint'], ['smallint', 'smallint'], ['mediumint', 'integer'],
  ['int', 'integer'], ['integer', 'integer'], ['bigint', 'bigint'],
  ['bool', 'boolean'], ['boolean', 'boolean'],
  ['float', 'real'], ['real', 'real'],
  ['double', 'double precision'], ['double precision', 'double precision'],
  ['decimal', 'numeric'], ['dec', 'numeric'], ['numeric', 'numeric'], ['fixed', 'numeric'],
  ['varchar', 'character varying'], ['character varying', 'character varying'],
  ['char', 'character'], ['character', 'character'],
  ['tinytext', 'text'], ['text', 'text'], ['mediumtext', 'text'], ['longtext', 'text'],
  ['datetime', 'timestamp'], ['timestamp', 'timestamp'],
]);

// Types where a parenthesised size or precision is part of the identity.
// Integer display widths (int(11)) and float precision are dropped.
const KEEP_PARAMS = new Set(['character varying', 'character', 'numeric', 'timestamp', 'time', 'bit']);

function sqliteAffinity(t) {
  if (t.includes('int')) return 'integer';
  if (t.includes('char') || t.includes('clob') || t.includes('text')) return 'text';
  if (t.includes('blob') || t === '') return 'blob';
  if (t.includes('real') || t.includes('floa') || t.includes('doub')) return 'real';
  return 'numeric';
}

// Canonical form of a type so that aliases compare equal:
// int4 = integer, varchar = character varying, bool = boolean,
// timestamptz = timestamp with time zone, serial = integer,
// MySQL tinyint(1) = boolean, display widths dropped, SQLite affinities.
export function normalizeType(type, dialect = 'postgres') {
  if (type === null || type === undefined) return '';
  let t = String(type).toLowerCase().replace(/\s+/g, ' ').trim();
  if (!t) return '';
  let arraySuffix = '';
  while (t.endsWith('[]')) {
    arraySuffix += '[]';
    t = t.slice(0, -2).trim();
  }
  if (dialect === 'sqlite') return sqliteAffinity(t) + arraySuffix;

  let tz = '';
  if (t.endsWith(' with time zone')) {
    tz = ' with time zone';
    t = t.slice(0, -' with time zone'.length).trim();
  } else if (t.endsWith(' without time zone')) {
    tz = ' without time zone';
    t = t.slice(0, -' without time zone'.length).trim();
  }
  if (t === 'timestamptz') { t = 'timestamp'; tz = tz || ' with time zone'; }
  if (t === 'timetz') { t = 'time'; tz = tz || ' with time zone'; }

  if (/^enum\s*\(/.test(t)) {
    const values = [];
    const re = /'((?:[^']|'')*)'/g;
    let m;
    while ((m = re.exec(t)) !== null) values.push(m[1].replace(/''/g, "'"));
    return `enum(${values.map((v) => `'${v}'`).join(',')})${tz}${arraySuffix}`;
  }

  let params = '';
  if (t.endsWith(')')) {
    const open = t.indexOf('(');
    if (open > 0) {
      params = t.slice(open + 1, -1).replace(/\s+/g, '');
      t = t.slice(0, open).trim();
    }
  }

  let unsigned = '';
  if (t.endsWith(' unsigned')) {
    unsigned = ' unsigned';
    t = t.slice(0, -' unsigned'.length).trim();
  }

  const aliases = dialect === 'mysql' ? MYSQL_ALIASES : PG_ALIASES;
  let base = aliases.get(t) ?? t;
  if (dialect === 'mysql' && t === 'tinyint' && params === '1') base = 'boolean';
  if ((base === 'timestamp' || base === 'time') && !tz) tz = ' without time zone';

  const withParams = KEEP_PARAMS.has(base) && params ? `(${params})` : '';
  return `${base}${withParams}${tz}${unsigned}${arraySuffix}`;
}

// ---------------------------------------------------------------------------
// compare
// ---------------------------------------------------------------------------

function humanName(name) {
  const s = String(name ?? '').replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function cmpStr(a, b) {
  const x = String(a ?? '');
  const y = String(b ?? '');
  return x < y ? -1 : x > y ? 1 : 0;
}

const KIND_ORDER = {
  'missing-in-db': 0,
  'missing-in-code': 1,
  'column-missing-in-db': 2,
  'column-missing-in-code': 3,
  'type-differs': 4,
  'nullable-differs': 5,
  'index-missing-in-db': 6,
  'rls-differs': 7,
  'policy-missing-in-db': 8,
  'policy-missing-in-code': 9,
  'policy-differs': 10,
};

function usableTables(schema) {
  return (schema.tables || []).filter(
    (t) => t && !t.external && !isBookkeepingTable(t.id ?? t.name)
  );
}

// Match the old sameName lookup's key, including its null/undefined behavior.
function tableKey(id) {
  return id === null || id === undefined ? id : String(id).toLowerCase();
}

// Keep every entry, including external and bookkeeping tables, and keep the
// first entry for duplicate ids just like the former linear find did.
function indexTablesById(schema) {
  const byId = new Map();
  for (const table of schema.tables || []) {
    if (!table) continue;
    const key = tableKey(table.id);
    if (!byId.has(key)) byId.set(key, table);
  }
  return byId;
}

// True when every entry is a plain column name of the table, so the
// column list can be compared reliably (expression indexes are skipped).
function simpleColumns(table, columns) {
  if (!Array.isArray(columns) || columns.length === 0) return false;
  const names = new Set((table.columns || []).map((c) => String(c.name).toLowerCase()));
  return columns.every((c) => names.has(String(c).toLowerCase()));
}

function columnsKey(columns) {
  return columns.map((c) => String(c).toLowerCase()).join(',');
}

// ---------------------------------------------------------------------------
// Postgres policies
// ---------------------------------------------------------------------------

// True only when the first and last tokens are one pair of parentheses around
// the whole expression. Parentheses around just one operand are left alone.
function hasOuterParens(tokens) {
  if (tokens.length < 2) return false;
  const first = tokens[0];
  const last = tokens[tokens.length - 1];
  if (!first || first.type !== 'punct' || first.value !== '(' ||
      !last || last.type !== 'punct' || last.value !== ')') return false;
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type !== 'punct') continue;
    if (token.value === '(') depth++;
    else if (token.value === ')') {
      depth--;
      if (depth < 0) return false;
      if (depth === 0 && i !== tokens.length - 1) return false;
    }
  }
  return depth === 0;
}

// The code reader removes the parentheses around USING and WITH CHECK,
// while pg_get_expr commonly adds them back. Token comparison also makes
// formatting outside literals irrelevant. Raw token text is intentional:
// whitespace and escapes inside strings, dollar quotes and quoted names stay
// significant, and we do not pretend to prove arbitrary SQL expressions equal.
function policyExpressionKey(value) {
  if (value === null || value === undefined) return null;
  const text = String(value);
  if (!text.trim()) return null;
  try {
    let tokens = tokenize(text, 'postgres');
    if (!tokens.length) return text.trim();
    while (hasOuterParens(tokens)) tokens = tokens.slice(1, -1);
    return tokens.map((token) => token.raw).join(' ');
  } catch {
    return text.trim();
  }
}

function policyRoles(policy) {
  const supplied = Array.isArray(policy.roles) ? policy.roles : ['public'];
  const roles = (supplied.length ? supplied : ['public'])
    .filter((role) => role !== null && role !== undefined)
    .map((role) => String(role));
  return [...new Set(roles)].sort(cmpStr);
}

function policyCommand(policy) {
  const command = String(policy.command ?? 'all').toLowerCase();
  const aliases = { r: 'select', a: 'insert', w: 'update', d: 'delete', '*': 'all' };
  return aliases[command] ?? command;
}

function policySignature(policy) {
  return JSON.stringify([
    policyCommand(policy),
    policy.permissive !== false,
    policyRoles(policy),
    policyExpressionKey(policy.using),
    policyExpressionKey(policy.check),
  ]);
}

function policyExpressionText(value) {
  if (value === null || value === undefined || !String(value).trim()) return 'none';
  return String(value).trim();
}

function describePolicy(policy) {
  const roles = policyRoles(policy);
  return 'command ' + policyCommand(policy) + ', ' +
    (policy.permissive !== false ? 'permissive' : 'restrictive') +
    ', roles ' + (roles.length ? roles.join(', ') : 'none') +
    ', USING ' + policyExpressionText(policy.using) +
    ', CHECK ' + policyExpressionText(policy.check);
}

function policyEntries(table) {
  return (table.policies || [])
    .map((policy, index) => ({ policy, index }))
    .filter((entry) => entry.policy && entry.policy.name !== null &&
      entry.policy.name !== undefined && String(entry.policy.name).length > 0)
    .sort((a, b) =>
      cmpStr(a.policy.name, b.policy.name) ||
      cmpStr(describePolicy(a.policy), describePolicy(b.policy)) ||
      a.index - b.index
    );
}

function comparePolicies(codeTable, liveTable, push) {
  // An old or partial cache without policy metadata is not evidence that the
  // database has no policies.
  if (!Array.isArray(codeTable.policies) || !Array.isArray(liveTable.policies)) return;
  const codePolicies = policyEntries(codeTable);
  const livePolicies = policyEntries(liveTable);
  const usedLive = new Set();
  const table = codeTable.id ?? liveTable.id;

  for (const codeEntry of codePolicies) {
    const codePolicy = codeEntry.policy;
    const name = String(codePolicy.name);
    let liveEntry = livePolicies.find(
      (entry) => !usedLive.has(entry.index) && String(entry.policy.name) === name
    );
    // Policy names are exact; readers have already folded unquoted names.
    if (!liveEntry) {
      push({
        id: 'policy-missing-in-db:' + table + ':' + name,
        kind: 'policy-missing-in-db',
        table,
        title: 'Policy ' + name + ' is missing in the database',
        detail: 'The code has policy ' + name + ' on ' + codeTable.name +
          ', but the live database does not. Code: ' + describePolicy(codePolicy) +
          '. Live database: no policy with this name.',
      });
      continue;
    }
    usedLive.add(liveEntry.index);
    if (policySignature(codePolicy) !== policySignature(liveEntry.policy)) {
      push({
        id: 'policy-differs:' + table + ':' + name,
        kind: 'policy-differs',
        table,
        title: 'Policy ' + name + ' differs on ' + humanName(codeTable.name),
        detail: 'Code: ' + describePolicy(codePolicy) + '. Live database: ' +
          describePolicy(liveEntry.policy) + '.',
      });
    }
  }

  for (const liveEntry of livePolicies) {
    if (usedLive.has(liveEntry.index)) continue;
    const livePolicy = liveEntry.policy;
    const name = String(livePolicy.name);
    push({
      id: 'policy-missing-in-code:' + table + ':' + name,
      kind: 'policy-missing-in-code',
      table,
      title: 'Policy ' + name + ' is missing in the code',
      detail: 'The live database has policy ' + name + ' on ' + liveTable.name +
        ', but the code does not. Code: no policy with this name. Live database: ' +
        describePolicy(livePolicy) + '.',
    });
  }
}

function rlsFieldUnknown(table, field) {
  const entries = table.rls && table.rls.unknown;
  return Array.isArray(entries) && entries.some(
    (entry) => entry && (entry.field === field || entry.field === 'unknown')
  );
}

export function compareSchemas(code, live) {
  const drifts = [];
  const codeDialect = code.dialect || 'postgres';
  const liveDialect = live.dialect || 'postgres';
  const codeTables = usableTables(code);
  const liveTables = usableTables(live);

  const push = (d) => drifts.push({ column: null, ...d });

  // Strict id match (no bare-name fallback): auth.users must not stand in
  // for public.users when deciding whether a table is known on one side.
  const codeById = indexTablesById(code);
  const liveById = indexTablesById(live);

  // Schemas the live read did not look at. With an explicit schemas option
  // the live schema records the list it was asked to read; a default read
  // skips the Supabase internal schemas. Either way those tables are never
  // "missing": the read simply never looked at their schema.
  const schemasRead = Array.isArray(live.schemasRead)
    ? live.schemasRead.map((s) => String(s).toLowerCase())
    : null;
  const liveIsLive = live.source === 'live';
  const partitionChildren = Array.isArray(live.partitionChildren) ? live.partitionChildren : [];

  const unreadSchema = (t) => {
    const s = String(t.schema ?? '').toLowerCase();
    if (!s) return false;
    if (schemasRead) return !schemasRead.includes(s);
    return liveIsLive && isSupabaseInternalSchema(s);
  };
  const isPartitionChild = (t) => partitionChildren.some((id) => idEq(id, t.id));

  for (const ct of codeTables) {
    const seen = liveById.get(tableKey(ct.id)) ?? null;
    // Known on the live side only as an external reference: not missing.
    if (seen && seen.external) continue;
    const lt = seen && !seen.external ? seen : null;
    if (!lt) {
      if (unreadSchema(ct) || isPartitionChild(ct)) continue;
      push({
        id: `missing-in-db:${ct.id}`,
        kind: 'missing-in-db',
        table: ct.id,
        title: `${humanName(ct.name)} is missing in the database`,
        detail: `The code creates the table ${ct.name}, but the live database does not have it.`,
      });
      continue;
    }

    // columns: only compared when both sides know them (a view created
    // without a column list has none on the code side)
    if ((ct.columns || []).length > 0 && (lt.columns || []).length > 0) {
      for (const c of ct.columns) {
        const lc = findColumn(lt, c.name);
        if (!lc) {
          push({
            id: `column-missing-in-db:${ct.id}:${c.name}`,
            kind: 'column-missing-in-db',
            table: ct.id,
            column: c.name,
            title: `Column ${c.name} is missing in the database`,
            detail: `The code has column ${c.name} on ${ct.name}, but the live database does not.`,
          });
          continue;
        }
        const a = normalizeType(c.type, codeDialect);
        const b = normalizeType(lc.type, liveDialect);
        if (a && b && a !== b) {
          push({
            id: `type-differs:${ct.id}:${c.name}`,
            kind: 'type-differs',
            table: ct.id,
            column: c.name,
            title: `Column ${c.name} has a different type in the database`,
            detail: `The code says ${c.type} for ${ct.name}.${c.name}, the live database has ${lc.type}.`,
          });
        }
        if (!!c.nullable !== !!lc.nullable) {
          push({
            id: `nullable-differs:${ct.id}:${c.name}`,
            kind: 'nullable-differs',
            table: ct.id,
            column: c.name,
            title: `Column ${c.name} allows NULL in one place only`,
            detail: `The code ${c.nullable ? 'allows' : 'forbids'} NULL in ${ct.name}.${c.name}, the live database ${lc.nullable ? 'allows' : 'forbids'} it.`,
          });
        }
      }
      for (const lc of lt.columns) {
        if (!findColumn(ct, lc.name)) {
          push({
            id: `column-missing-in-code:${ct.id}:${lc.name}`,
            kind: 'column-missing-in-code',
            table: ct.id,
            column: lc.name,
            title: `Column ${lc.name} is missing in the code`,
            detail: `The live database has column ${lc.name} on ${lt.name}, but the code does not.`,
          });
        }
      }
    }

    // indexes: names are ignored, columns are compared. Primary keys and
    // unique constraints count as indexes on both sides.
    const liveKeys = new Set();
    for (const i of lt.indexes || []) if (simpleColumns(lt, i.columns)) liveKeys.add(columnsKey(i.columns));
    for (const u of lt.uniques || []) if (simpleColumns(lt, u.columns)) liveKeys.add(columnsKey(u.columns));
    if (simpleColumns(lt, lt.primaryKey)) liveKeys.add(columnsKey(lt.primaryKey));
    const codeEntries = [
      ...(ct.indexes || []).map((i) => ({ columns: i.columns, what: 'index' })),
      ...(ct.uniques || []).map((u) => ({ columns: u.columns, what: 'unique constraint' })),
      ...(ct.primaryKey || []).length ? [{ columns: ct.primaryKey, what: 'primary key' }] : [],
    ];
    for (const entry of codeEntries) {
      if (!simpleColumns(ct, entry.columns)) continue;
      if (liveKeys.has(columnsKey(entry.columns))) continue;
      push({
        id: `index-missing-in-db:${ct.id}:${columnsKey(entry.columns)}`,
        kind: 'index-missing-in-db',
        table: ct.id,
        title: `Index on ${entry.columns.join(', ')} is missing in the database`,
        detail: `The code has ${entry.what === 'index' ? 'an index' : `a ${entry.what}`} on ${ct.name} (${entry.columns.join(', ')}), but the live database has no index on those columns.`,
      });
    }

    const codeRls = !!(ct.rls && ct.rls.enabled);
    const liveRls = !!(lt.rls && lt.rls.enabled);
    const pairInScope = !unreadSchema(ct) && !unreadSchema(lt) &&
      !isPartitionChild(ct) && !isPartitionChild(lt);
    if (pairInScope && !rlsFieldUnknown(ct, 'enabled') && codeRls !== liveRls) {
      push({
        id: `rls-differs:${ct.id}`,
        kind: 'rls-differs',
        table: ct.id,
        title: `Row level security differs for ${humanName(ct.name)}`,
        detail: `The code ${codeRls ? 'enables' : 'does not enable'} row level security on ${ct.name}, the live database ${liveRls ? 'has it switched on' : 'has it switched off'}.`,
      });
    }
    if (pairInScope && codeDialect === 'postgres' && liveDialect === 'postgres') {
      const codeForced = !!(ct.rls && ct.rls.forced);
      const liveForced = !!(lt.rls && lt.rls.forced);
      if (!rlsFieldUnknown(ct, 'forced') && codeForced !== liveForced) {
        push({
          id: `rls-differs:${ct.id}:forced`,
          kind: 'rls-differs',
          table: ct.id,
          title: `FORCE ROW LEVEL SECURITY differs for ${humanName(ct.name)}`,
          detail: `The code ${codeForced ? 'forces' : 'does not force'} row level security on ${ct.name}, the live database ${liveForced ? 'forces' : 'does not force'} it.`,
        });
      }
      comparePolicies(ct, lt, push);
    }
  }

  for (const lt of liveTables) {
    if (unreadSchema(lt) || isPartitionChild(lt)) continue;
    // Present in the code, even as an external stub: not missing.
    if (codeById.has(tableKey(lt.id))) continue;
    push({
      id: `missing-in-code:${lt.id}`,
      kind: 'missing-in-code',
      table: lt.id,
      title: `${humanName(lt.name)} is missing in the code`,
      detail: `The live database has the table ${lt.name}, but the code does not create it.`,
    });
  }

  drifts.sort(
    (a, b) =>
      cmpStr(a.table, b.table) ||
      (KIND_ORDER[a.kind] ?? 99) - (KIND_ORDER[b.kind] ?? 99) ||
      cmpStr(a.column, b.column) ||
      cmpStr(a.id, b.id) ||
      cmpStr(a.detail, b.detail)
  );
  return drifts;
}
