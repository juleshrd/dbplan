// live.mjs — reads structure from a real database through the client program
// already on the machine (psql, mysql/mariadb, sqlite3), started with an
// argument array, never through a shell. Passwords travel in the child's
// environment, never in arguments or error messages. Strictly read-only.
// Signatures: docs/contract.md. Zero dependencies, Node 18+, ES modules.

import { spawn } from 'node:child_process';
import { accessSync, constants, existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, delimiter, dirname, extname, isAbsolute, join, resolve, sep } from 'node:path';
import { emptySchema, tableId, finalize } from './model.mjs';
import { applySql } from './sql-schema.mjs';
import { tokenize, splitStatements } from './sql-tokens.mjs';
import { isBookkeepingTable, isSupabaseInternalSchema } from './drift.mjs';

const CONNECT_TIMEOUT_MS = 10000;

// ---------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------

// Query parameter names that hold secrets: the exact names below and anything
// ending in key, secret, password or token, whatever the case.
const SECRET_PARAM_EXACT = new Set(['password', 'sslpassword', 'sslkey', 'passfile', 'token', 'authtoken']);
const SECRET_PARAM_SUFFIXES = ['key', 'secret', 'password', 'token'];

function isSecretParam(name) {
  const n = String(name ?? '').toLowerCase();
  if (!n) return false;
  if (SECRET_PARAM_EXACT.has(n)) return true;
  return SECRET_PARAM_SUFFIXES.some((s) => n.endsWith(s));
}

export function redactUrl(url) {
  let s = String(url ?? '');
  // user:password@ in the authority, with or without the // (libsql URLs)
  s = s.replace(
    /^([a-zA-Z][a-zA-Z0-9+.-]*:\/{0,2})([^:/@]*):([^@]*)@/,
    (m, scheme, user) => `${scheme}${user}:***@`
  );
  // secret query parameters: password=..., authToken=..., apiKey=...
  s = s.replace(/([?&])([^=&#]+)=([^&#]*)/g, (m, sep, name) =>
    isSecretParam(name) ? `${sep}${name}=***` : m
  );
  return s;
}

function fail(message) {
  return new Error(message);
}

function firstLine(s) {
  const line = String(s ?? '').split('\n').find((l) => l.trim().length > 0);
  return line ? line.trim() : '';
}

// ---------------------------------------------------------------------------
// finding and starting the client programs
//
// The clients live on PATH. On Windows they are .exe files, or .cmd shims
// written by npm, and a .cmd cannot be started without a shell since the
// Node security fix (EINVAL): the shim is read to find the .js or .exe it
// starts, and that target is started directly with an argument array.
// Never a shell, never text from outside in one.
// ---------------------------------------------------------------------------

function pathDirs(env) {
  // Windows environment variables are case-insensitive, but a copied env
  // object keeps the original casing of its keys.
  const raw = env.PATH ?? env.Path ?? env.path ?? '';
  return String(raw).split(delimiter).filter(Boolean);
}

function programCandidates(name, env) {
  if (extname(name)) return [name];
  if (process.platform !== 'win32') return [name];
  const raw = env.PATHEXT ?? env.Pathext ?? env.pathext ?? '.COM;.EXE;.BAT;.CMD';
  const exts = [...new Set(String(raw).split(';').map((e) => e.trim().toUpperCase()).filter(Boolean))];
  // prefer a real .exe over a .cmd or .bat shim
  const ordered = exts.includes('.EXE') ? ['.EXE', ...exts.filter((e) => e !== '.EXE')] : exts;
  return ordered.map((e) => name + e);
}

function isProgramFile(full) {
  try {
    if (process.platform !== 'win32') accessSync(full, constants.X_OK);
    return statSync(full).isFile();
  } catch {
    return false;
  }
}

// The file a program name resolves to on PATH, or null when it is not there.
// Directory entries are matched case-insensitively on Windows, and the name
// as it is on disk is returned.
function findProgram(name, env) {
  if (name.includes('/') || name.includes('\\') || isAbsolute(name)) {
    return isProgramFile(name) ? name : null;
  }
  const win32 = process.platform === 'win32';
  for (const dir of pathDirs(env)) {
    const found = findInDir(dir, programCandidates(name, env), win32);
    if (found) return found;
  }
  return null;
}

function findInDir(dir, candidates, win32) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return null;
  }
  const byKey = new Map();
  for (const e of entries) byKey.set(win32 ? e.toLowerCase() : e, e);
  for (const c of candidates) {
    const actual = byKey.get(win32 ? c.toLowerCase() : c);
    if (actual === undefined) continue;
    const full = join(dir, actual);
    if (isProgramFile(full)) return full;
  }
  return null;
}

// Reads an npm-style .cmd shim to find what it starts: the .js file it runs
// with node (started with this process's own node), or another .exe.
// Returns { command, args } for spawn, or null when the shim cannot be
// understood (then the program counts as not startable, not as found).
function shimTarget(cmdPath) {
  let text;
  try {
    text = readFileSync(cmdPath, 'utf8');
  } catch {
    return null;
  }
  const dir = dirname(cmdPath);
  // %~dp0 is the shim's own folder in batch syntax (no trailing %)
  const expanded = text.replace(/%~?dp0%?/gi, dir + sep);
  const clean = (s) => String(s ?? '').trim().replace(/^[@"']+/, '').replace(/["'\s]+$/, '');
  const js = /"([^"\r\n]+?\.js)"|(\S+?\.js)/i.exec(expanded);
  if (js) {
    const p = resolve(dir, clean(js[1] ?? js[2]));
    if (isProgramFile(p)) return { command: process.execPath, args: [p] };
  }
  const exeRe = /"([^"\r\n]+?\.exe)"|(\S+?\.exe)/gi;
  let m;
  while ((m = exeRe.exec(expanded)) !== null) {
    const p = resolve(dir, clean(m[1] ?? m[2]));
    if (basename(p).toLowerCase() === 'node.exe') continue;
    if (isProgramFile(p)) return { command: p, args: [] };
  }
  return null;
}

// How to start a resolved program file: { command, args } for spawn.
function startCommand(found) {
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(found)) {
    return shimTarget(found);
  }
  return { command: found, args: [] };
}

function runProgram(command, args, { env, timeoutMs = CONNECT_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const effectiveEnv = env ?? process.env;
    const found = findProgram(command, effectiveEnv);
    const start = found ? startCommand(found) : null;
    if (!start) {
      const err = new Error(`The program "${command}" was not found on PATH.`);
      err.code = 'ENOENT';
      reject(err);
      return;
    }
    let child;
    try {
      child = spawn(start.command, [...start.args, ...args], { env: effectiveEnv, shell: false });
    } catch (e) {
      reject(e);
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      const err = new Error('timeout');
      err.code = 'DBPLAN_TIMEOUT';
      reject(err);
    }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

// Table references after FROM / JOIN in a view or function body. Returns
// ids as written (schema-qualified when written); finalize resolves them.
const REF_GUARD = new Set(['extract', 'trim', 'overlay', 'position', 'substring']);

function scanRefs(sqlText, currentSchema, dialect) {
  const out = [];
  let tokens;
  try {
    tokens = tokenize(String(sqlText ?? ''), dialect);
  } catch {
    return out;
  }
  const isName = (t) => !!t && (t.type === 'word' || t.type === 'quoted');
  const wordOf = (t) => (t && t.type === 'word' ? t.value.toLowerCase() : null);
  for (let i = 0; i < tokens.length; i++) {
    const w = wordOf(tokens[i]);
    if (w !== 'from' && w !== 'join') continue;
    if (w === 'from' && tokens[i - 1] && tokens[i - 1].type === 'punct' && tokens[i - 1].value === '(' &&
        REF_GUARD.has(wordOf(tokens[i - 2]) ?? '')) continue;
    let j = i + 1;
    if (wordOf(tokens[j]) === 'only' || wordOf(tokens[j]) === 'lateral') j++;
    if (!isName(tokens[j])) continue;
    const parts = [tokens[j].value];
    let k = j + 1;
    while (tokens[k] && tokens[k].type === 'punct' && tokens[k].value === '.' && isName(tokens[k + 1])) {
      parts.push(tokens[k + 1].value);
      k += 2;
    }
    if (tokens[k] && tokens[k].type === 'punct' && tokens[k].value === '(') continue; // table function
    const name = parts[parts.length - 1];
    const sch = parts.length > 1 ? parts[parts.length - 2] : currentSchema;
    const id = tableId(sch, name);
    if (id && !out.some((x) => x.toLowerCase() === id.toLowerCase())) out.push(id);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Postgres
// ---------------------------------------------------------------------------

const PG_QUERIES = {
  tables: `SELECT coalesce(json_agg(row_to_json(t)), '[]'::json) FROM (
  SELECT n.nspname AS "schema", c.relname AS "name", c.relkind AS "kind",
         c.relrowsecurity AS "rls", c.relforcerowsecurity AS "rls_forced",
         c.reltuples AS "rows", pg_total_relation_size(c.oid) AS "bytes",
         obj_description(c.oid, 'pg_class') AS "comment",
         c.reloptions AS "options",
         c.relispartition AS "is_partition",
         (SELECT json_build_object('schema', pn.nspname, 'name', pc.relname)
          FROM pg_inherits inh
          JOIN pg_class pc ON pc.oid = inh.inhparent
          JOIN pg_namespace pn ON pn.oid = pc.relnamespace
          WHERE inh.inhrelid = c.oid LIMIT 1) AS "partition_of",
         CASE WHEN c.relkind IN ('v','m') THEN pg_get_viewdef(c.oid) ELSE NULL END AS "definition",
         CASE WHEN c.relkind IN ('v','m') THEN (
           SELECT coalesce(json_agg(json_build_object('schema', q.rs, 'name', q.rn) ORDER BY q.rs, q.rn), '[]'::json)
           FROM (
             SELECT DISTINCT rn.nspname AS rs, rc.relname AS rn
             FROM pg_rewrite r
             JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.objid = r.oid
               AND d.deptype = 'n' AND d.refclassid = 'pg_class'::regclass
             JOIN pg_class rc ON rc.oid = d.refobjid
             JOIN pg_namespace rn ON rn.oid = rc.relnamespace
             WHERE r.ev_class = c.oid AND rc.oid <> c.oid
               AND rc.relkind IN ('r','p','v','m','f')
               AND left(rn.nspname, 3) <> 'pg_' AND rn.nspname <> 'information_schema'
           ) q
         ) ELSE NULL END AS "depends_on"
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r','p','v','m','f')
    AND left(n.nspname, 3) <> 'pg_' AND n.nspname <> 'information_schema'
) t`,
  columns: `SELECT coalesce(json_agg(row_to_json(x)), '[]'::json) FROM (
  SELECT n.nspname AS "schema", c.relname AS "table_name", a.attname AS "name",
         a.attnum AS "attnum",
         format_type(a.atttypid, a.atttypmod) AS "type",
         a.attnotnull AS "not_null",
         pg_get_expr(d.adbin, d.adrelid) AS "default",
         col_description(c.oid, a.attnum) AS "comment",
         a.attidentity AS "identity", a.attgenerated AS "generated"
  FROM pg_attribute a
  JOIN pg_class c ON c.oid = a.attrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
  WHERE a.attnum > 0 AND NOT a.attisdropped
    AND c.relkind IN ('r','p','v','m','f')
    AND left(n.nspname, 3) <> 'pg_' AND n.nspname <> 'information_schema'
  ORDER BY n.nspname, c.relname, a.attnum
) x`,
  constraints: `SELECT coalesce(json_agg(row_to_json(x)), '[]'::json) FROM (
  SELECT n.nspname AS "schema", c.relname AS "table_name", con.conname AS "name",
         con.contype AS "type",
         (SELECT json_agg(a.attname ORDER BY k.ord)
          FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
          JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum) AS "columns",
         fn.nspname AS "ref_schema", fc.relname AS "ref_table",
         (SELECT json_agg(a.attname ORDER BY k.ord)
          FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
          JOIN pg_attribute a ON a.attrelid = fc.oid AND a.attnum = k.attnum) AS "ref_columns",
         con.confdeltype AS "on_delete", con.confupdtype AS "on_update",
         pg_get_expr(con.conbin, con.conrelid) AS "expression"
  FROM pg_constraint con
  JOIN pg_class c ON c.oid = con.conrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_class fc ON fc.oid = con.confrelid
  LEFT JOIN pg_namespace fn ON fn.oid = fc.relnamespace
  WHERE c.relkind IN ('r','p')
    AND left(n.nspname, 3) <> 'pg_' AND n.nspname <> 'information_schema'
) x`,
  indexes: `SELECT coalesce(json_agg(row_to_json(x)), '[]'::json) FROM (
  SELECT n.nspname AS "schema", c.relname AS "table_name", ic.relname AS "name",
         i.indisunique AS "unique",
         pg_get_expr(i.indpred, i.indrelid) AS "where",
         am.amname AS "method",
         (SELECT coalesce(json_agg(pg_get_indexdef(i.indexrelid, k.n, false) ORDER BY k.n), '[]'::json)
          FROM generate_series(1, i.indnkeyatts) AS k(n)) AS "columns"
  FROM pg_index i
  JOIN pg_class c ON c.oid = i.indrelid
  JOIN pg_class ic ON ic.oid = i.indexrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_am am ON am.oid = ic.relam
  WHERE c.relkind IN ('r','p','m')
    AND NOT EXISTS (SELECT 1 FROM pg_constraint con WHERE con.conindid = i.indexrelid)
    AND left(n.nspname, 3) <> 'pg_' AND n.nspname <> 'information_schema'
) x`,
  policies: `SELECT coalesce(json_agg(row_to_json(x)), '[]'::json) FROM (
  SELECT n.nspname AS "schema", c.relname AS "table_name", p.polname AS "name",
         p.polcmd AS "command", p.polpermissive AS "permissive",
         (SELECT json_agg(CASE WHEN k.roleid = 0 THEN 'public' ELSE r.rolname END ORDER BY k.ord)
          FROM unnest(p.polroles) WITH ORDINALITY AS k(roleid, ord)
          LEFT JOIN pg_roles r ON r.oid = k.roleid) AS "roles",
         pg_get_expr(p.polqual, p.polrelid) AS "using",
         pg_get_expr(p.polwithcheck, p.polrelid) AS "check"
  FROM pg_policy p
  JOIN pg_class c ON c.oid = p.polrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE left(n.nspname, 3) <> 'pg_' AND n.nspname <> 'information_schema'
) x`,
  triggers: `SELECT coalesce(json_agg(row_to_json(x)), '[]'::json) FROM (
  SELECT n.nspname AS "schema", c.relname AS "table_name", t.tgname AS "name",
         t.tgtype AS "tgtype", p.proname AS "function"
  FROM pg_trigger t
  JOIN pg_class c ON c.oid = t.tgrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_proc p ON p.oid = t.tgfoid
  WHERE NOT t.tgisinternal
    AND left(n.nspname, 3) <> 'pg_' AND n.nspname <> 'information_schema'
) x`,
  functions: `SELECT coalesce(json_agg(row_to_json(x)), '[]'::json) FROM (
  SELECT n.nspname AS "schema", p.proname AS "name",
         l.lanname AS "language", p.prosecdef AS "security_definer",
         p.proconfig AS "config",
         format_type(p.prorettype, NULL) AS "returns",
         pg_get_functiondef(p.oid) AS "definition"
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  JOIN pg_language l ON l.oid = p.prolang
  WHERE left(n.nspname, 3) <> 'pg_' AND n.nspname <> 'information_schema'
) x`,
  enums: `SELECT coalesce(json_agg(row_to_json(x)), '[]'::json) FROM (
  SELECT n.nspname AS "schema", t.typname AS "name",
         (SELECT json_agg(e.enumlabel ORDER BY e.enumsortorder)
          FROM pg_enum e WHERE e.enumtypid = t.oid) AS "values"
  FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
  WHERE t.typtype = 'e'
    AND left(n.nspname, 3) <> 'pg_' AND n.nspname <> 'information_schema'
) x`,
};

const PG_ON_ACTION = { a: 'no action', r: 'restrict', c: 'cascade', n: 'set null', d: 'set default' };
const PG_POL_CMD = { r: 'select', a: 'insert', w: 'update', d: 'delete', '*': 'all' };

// A host starting with '-' would be read as an option by the client program.
function checkHost(host) {
  if (String(host ?? '').startsWith('-')) {
    throw fail('The host name in the URL starts with "-", so the client program would read it as an option. Check the URL.');
  }
  return host;
}

function parsePgUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw fail(`Cannot read "${redactUrl(url)}": it is not a valid Postgres URL.`);
  }
  return {
    host: checkHost(u.hostname.replace(/^\[|\]$/g, '')),
    port: u.port || '5432',
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: decodeURIComponent(u.pathname.replace(/^\//, '')),
    sslmode: u.searchParams.get('sslmode'),
  };
}

function pgError(stderr, info) {
  const text = String(stderr ?? '');
  if (/password authentication failed/i.test(text)) {
    return fail(`The database rejected the password for user "${info.user}" at ${info.host}:${info.port}. Check the password in the URL.`);
  }
  if (/could not connect to server|connection refused|no route to host|could not translate host name|timeout expired|network is unreachable/i.test(text)) {
    return fail(`Cannot reach the database at ${info.host}:${info.port}. Check that the host name is right and that the database allows connections from this machine.`);
  }
  const line = firstLine(text);
  return fail(`psql failed${line ? `: ${line}` : '.'}`);
}

function viewSecurityInvoker(options) {
  if (!Array.isArray(options)) return false;
  return options.some((o) => /^security_invoker\s*=\s*(true|on|yes|1)/i.test(String(o)));
}

async function readPostgres(url, options) {
  const info = parsePgUrl(url);
  const env = {
    ...process.env,
    PGHOST: info.host,
    PGPORT: info.port,
    PGUSER: info.user,
    PGPASSWORD: info.password,
    PGDATABASE: info.database,
    PGOPTIONS: '-c default_transaction_read_only=on -c statement_timeout=15000',
    PGCONNECT_TIMEOUT: '10',
    PGSSLMODE: info.sslmode ?? 'prefer',
  };
  const timeoutMs = options.timeoutMs ?? CONNECT_TIMEOUT_MS;

  const run = async (sql) => {
    let res;
    try {
      res = await runProgram('psql', ['-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', sql], { env, timeoutMs });
    } catch (e) {
      if (e.code === 'ENOENT') {
        throw fail('The psql program is not installed. Install the PostgreSQL client tools (Ubuntu: sudo apt install postgresql-client, macOS: brew install libpq) and try again.');
      }
      if (e.code === 'DBPLAN_TIMEOUT') {
        throw fail(`The connection to ${info.host}:${info.port} gave up after ${Math.round(timeoutMs / 1000)} seconds. Check the host and port, and that the database is reachable from this machine.`);
      }
      throw e;
    }
    if (res.code !== 0) throw pgError(res.stderr, info);
    const text = res.stdout.trim();
    try {
      return JSON.parse(text);
    } catch {
      const line = firstLine(res.stderr);
      throw fail(`Could not read the answer from psql${line ? `: ${line}` : '.'}`);
    }
  };

  const tables = await run(PG_QUERIES.tables);
  const columns = await run(PG_QUERIES.columns);
  const constraints = await run(PG_QUERIES.constraints);
  const indexes = await run(PG_QUERIES.indexes);
  const policies = await run(PG_QUERIES.policies);
  const triggers = await run(PG_QUERIES.triggers);
  const functions = await run(PG_QUERIES.functions);
  const enums = await run(PG_QUERIES.enums);

  const schema = emptySchema('postgres');
  schema.source = 'live';

  const allSchemas = [...new Set((tables || []).map((r) => r.schema))];
  const wanted =
    Array.isArray(options.schemas) && options.schemas.length
      ? allSchemas.filter((s) => options.schemas.some((w) => String(w).toLowerCase() === String(s).toLowerCase()))
      : allSchemas.filter((s) => !isSupabaseInternalSchema(s));
  const wantedSet = new Set(wanted.map((s) => String(s).toLowerCase()));
  const inScope = (row) => wantedSet.has(String(row.schema ?? '').toLowerCase());
  // What this read was asked to look at, so drift knows which schemas it
  // never read. null: the default read (everything but the internal schemas).
  schema.schemasRead =
    Array.isArray(options.schemas) && options.schemas.length
      ? options.schemas.map((s) => String(s))
      : null;
  schema.partitionChildren = [];

  const byKey = new Map();
  const keyOf = (schemaName, tableName) => `${schemaName}.${tableName}`.toLowerCase();

  const partitionRows = [];
  for (const r of tables || []) {
    if (!inScope(r)) continue;
    if (isBookkeepingTable(`${r.schema}.${r.name}`)) continue;
    // Partitions are not tables of their own: the parent stands for them.
    if (r.is_partition) {
      partitionRows.push(r);
      continue;
    }
    const kind = r.kind === 'v' ? 'view' : r.kind === 'm' ? 'materialized_view' : 'table';
    const t = {
      id: tableId(r.schema, r.name),
      schema: r.schema,
      name: r.name,
      kind,
      external: false,
      comment: r.comment ?? null,
      columns: [],
      primaryKey: [],
      foreignKeys: [],
      uniques: [],
      indexes: [],
      checks: [],
      rls: { enabled: !!r.rls, forced: !!r.rls_forced },
      policies: [],
      triggers: [],
      definition: kind === 'table' ? null : r.definition ?? null,
      dependsOn: [],
      options: null,
      partitions: 0,
      stats: null,
      file: null,
      line: null,
    };
    if (kind === 'table') {
      const rows = typeof r.rows === 'number' && r.rows >= 0 ? Math.round(r.rows) : null;
      const bytes = typeof r.bytes === 'number' ? r.bytes : null;
      t.stats = { rows, bytes };
    } else {
      // reloptions always tell whether security_invoker is set on a live
      // view; a materialized view has no options of its own.
      if (kind === 'view') t.options = { security_invoker: viewSecurityInvoker(r.options) };
      // All tables the view reads, from pg_depend/pg_rewrite. Rows without
      // the catalog answer (older canned data) fall back to reading the
      // definition text.
      t.dependsOn = Array.isArray(r.depends_on)
        ? r.depends_on.map((d) => tableId(d && d.schema, d && d.name)).filter(Boolean)
        : r.definition
          ? scanRefs(r.definition, r.schema, 'postgres')
          : [];
    }
    schema.tables.push(t);
    byKey.set(keyOf(r.schema, r.name), t);
  }

  for (const r of partitionRows) {
    schema.partitionChildren.push(tableId(r.schema, r.name));
    const po = r.partition_of;
    if (!po || !po.name) continue;
    const parent = byKey.get(keyOf(po.schema, po.name));
    if (parent) parent.partitions = (parent.partitions || 0) + 1;
  }

  // Columns in the table's real order (attnum), whatever order the rows
  // arrived in. Rows without attnum (canned data) keep their arrival order.
  const colRows = new Map();
  for (const r of columns || []) {
    if (!inScope(r)) continue;
    const key = keyOf(r.schema, r.table_name);
    if (!byKey.has(key)) continue;
    if (!colRows.has(key)) colRows.set(key, []);
    colRows.get(key).push(r);
  }
  for (const [key, rows] of colRows) {
    const t = byKey.get(key);
    const att = (r) => (typeof r.attnum === 'number' ? r.attnum : null);
    const ordered = rows.every((r) => att(r) !== null)
      ? [...rows].sort((a, b) => att(a) - att(b))
      : rows;
    for (const r of ordered) {
      t.columns.push({
        name: r.name,
        type: r.type ?? '',
        nullable: !r.not_null,
        default: r.default ?? null,
        primaryKey: false,
        unique: false,
        generated: r.identity === 'a' || r.identity === 'd' || r.generated === 's',
        enum: null,
        comment: r.comment ?? null,
      });
    }
  }

  for (const r of constraints || []) {
    if (!inScope(r)) continue;
    const t = byKey.get(keyOf(r.schema, r.table_name));
    if (!t) continue;
    const cols = Array.isArray(r.columns) ? r.columns : [];
    if (r.type === 'p') {
      t.primaryKey = cols;
    } else if (r.type === 'u') {
      t.uniques.push({ name: r.name, columns: cols });
    } else if (r.type === 'f') {
      t.foreignKeys.push({
        name: r.name,
        columns: cols,
        refTable: r.ref_table ? tableId(r.ref_schema, r.ref_table) : null,
        refColumns: Array.isArray(r.ref_columns) ? r.ref_columns : [],
        onDelete: PG_ON_ACTION[r.on_delete] ?? null,
        onUpdate: PG_ON_ACTION[r.on_update] ?? null,
      });
    } else if (r.type === 'c') {
      t.checks.push({ name: r.name, expression: r.expression ?? '' });
    }
  }

  for (const r of indexes || []) {
    if (!inScope(r)) continue;
    const t = byKey.get(keyOf(r.schema, r.table_name));
    if (!t) continue;
    t.indexes.push({
      name: r.name,
      columns: Array.isArray(r.columns) ? r.columns : [],
      unique: !!r.unique,
      where: r.where ?? null,
      method: r.method ?? null,
    });
  }

  for (const r of policies || []) {
    if (!inScope(r)) continue;
    const t = byKey.get(keyOf(r.schema, r.table_name));
    if (!t) continue;
    t.policies.push({
      name: r.name,
      command: PG_POL_CMD[r.command] ?? 'all',
      permissive: r.permissive !== false,
      roles: Array.isArray(r.roles) && r.roles.length ? r.roles : ['public'],
      using: r.using ?? null,
      check: r.check ?? null,
      file: null,
      line: null,
    });
  }

  for (const r of triggers || []) {
    if (!inScope(r)) continue;
    const t = byKey.get(keyOf(r.schema, r.table_name));
    if (!t) continue;
    const tg = Number(r.tgtype) || 0;
    const timing = tg & 64 ? 'instead of' : tg & 2 ? 'before' : 'after';
    const events = [];
    if (tg & 4) events.push('insert');
    if (tg & 16) events.push('update');
    if (tg & 8) events.push('delete');
    if (tg & 32) events.push('truncate');
    t.triggers.push({ name: r.name, timing, events, function: r.function ?? null });
  }

  for (const r of functions || []) {
    if (!inScope(r)) continue;
    const config = Array.isArray(r.config) ? r.config.map(String) : [];
    schema.functions.push({
      id: tableId(r.schema, r.name),
      name: r.name,
      language: r.language ?? null,
      securityDefiner: !!r.security_definer,
      searchPathSet: config.some((c) => /^search_path\s*=/i.test(c)),
      returns: r.returns ?? null,
      tables: r.definition ? scanRefs(r.definition, r.schema, 'postgres') : [],
      file: null,
      line: null,
    });
  }

  for (const r of enums || []) {
    if (!inScope(r)) continue;
    schema.enums.push({
      id: tableId(r.schema, r.name),
      name: r.name,
      values: Array.isArray(r.values) ? r.values : [],
      file: null,
      line: null,
    });
  }

  return finalize(schema);
}

// ---------------------------------------------------------------------------
// MySQL
// ---------------------------------------------------------------------------

function parseMysqlUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw fail(`Cannot read "${redactUrl(url)}": it is not a valid MySQL URL.`);
  }
  return {
    host: checkHost(u.hostname.replace(/^\[|\]$/g, '')),
    port: u.port || '3306',
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: decodeURIComponent(u.pathname.replace(/^\//, '')),
  };
}

function mysqlError(stderr, info) {
  const text = String(stderr ?? '');
  if (/access denied|using password/i.test(text)) {
    return fail(`The database rejected the password for user "${info.user}" at ${info.host}:${info.port}. Check the password in the URL.`);
  }
  if (/can't connect|connection refused|no route to host|unknown host|timed out|network is unreachable/i.test(text)) {
    return fail(`Cannot reach the database at ${info.host}:${info.port}. Check that the host name is right and that the database allows connections from this machine.`);
  }
  const line = firstLine(text);
  return fail(`mysql failed${line ? `: ${line}` : '.'}`);
}

// Batch output: one row per line, fields separated by tabs, backslash
// escapes, NULL printed as the word NULL.
function unescapeBatch(s) {
  return s.replace(/\\(.)/gs, (m, ch) => {
    switch (ch) {
      case 'n': return '\n';
      case 't': return '\t';
      case 'r': return '\r';
      case '0': return '\0';
      case 'Z': return '\x1a';
      case '\\': return '\\';
      default: return ch;
    }
  });
}

function parseBatch(stdout) {
  const lines = String(stdout).split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines
    .filter((l) => l.length > 0)
    .map((l) =>
      l.split('\t').map((f) => {
        const v = unescapeBatch(f);
        return v === 'NULL' ? null : v;
      })
    );
}

function mysqlQueries(db) {
  const d = String(db).replace(/'/g, "''");
  return {
    tables: `SELECT TABLE_NAME, TABLE_TYPE, TABLE_ROWS, DATA_LENGTH, INDEX_LENGTH, TABLE_COMMENT FROM information_schema.TABLES WHERE TABLE_SCHEMA = '${d}'`,
    columns: `SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, EXTRA, COLUMN_COMMENT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = '${d}' ORDER BY TABLE_NAME, ORDINAL_POSITION`,
    stats: `SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, SEQ_IN_INDEX, COLUMN_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = '${d}' ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`,
    fks: `SELECT TABLE_NAME, CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME, ORDINAL_POSITION FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = '${d}' AND REFERENCED_TABLE_NAME IS NOT NULL ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION`,
    fkRules: `SELECT CONSTRAINT_NAME, TABLE_NAME, DELETE_RULE, UPDATE_RULE FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = '${d}'`,
    triggers: `SELECT EVENT_OBJECT_TABLE, TRIGGER_NAME, EVENT_MANIPULATION, ACTION_TIMING FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = '${d}'`,
    views: `SELECT TABLE_NAME, VIEW_DEFINITION, SECURITY_TYPE FROM information_schema.VIEWS WHERE TABLE_SCHEMA = '${d}'`,
    routines: `SELECT ROUTINE_NAME, ROUTINE_TYPE, SECURITY_TYPE, ROUTINE_DEFINITION FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = '${d}'`,
  };
}

const MYSQL_RULE = {
  CASCADE: 'cascade',
  'SET NULL': 'set null',
  RESTRICT: 'restrict',
  'NO ACTION': 'no action',
  'SET DEFAULT': 'set default',
};

async function readMysql(url, options) {
  const info = parseMysqlUrl(url);
  const env = { ...process.env };
  if (info.password) env.MYSQL_PWD = info.password;
  const timeoutMs = options.timeoutMs ?? CONNECT_TIMEOUT_MS;
  const Q = mysqlQueries(info.database);

  const run = async (sql) => {
    const full = `START TRANSACTION READ ONLY; ${sql}`;
    const args = [
      '-h', info.host,
      '-P', info.port,
      '-u', info.user,
      '--connect-timeout=10',
      '-B', '-N',
      '-e', full,
      info.database,
    ];
    let res = null;
    for (const cmd of ['mysql', 'mariadb']) {
      try {
        res = await runProgram(cmd, args, { env, timeoutMs });
        break;
      } catch (e) {
        if (e.code === 'ENOENT') continue;
        if (e.code === 'DBPLAN_TIMEOUT') {
          throw fail(`The connection to ${info.host}:${info.port} gave up after ${Math.round(timeoutMs / 1000)} seconds. Check the host and port, and that the database is reachable from this machine.`);
        }
        throw e;
      }
    }
    if (!res) {
      throw fail('The mysql program is not installed. Install the MySQL or MariaDB client tools (Ubuntu: sudo apt install mariadb-client, macOS: brew install mariadb) and try again.');
    }
    if (res.code !== 0) throw mysqlError(res.stderr, info);
    return parseBatch(res.stdout);
  };

  const tables = await run(Q.tables);
  const columns = await run(Q.columns);
  const stats = await run(Q.stats);
  const fks = await run(Q.fks);
  const fkRules = await run(Q.fkRules);
  const triggers = await run(Q.triggers);
  const views = await run(Q.views);
  const routines = await run(Q.routines);

  const schema = emptySchema('mysql');
  schema.source = 'live';
  const byName = new Map();

  const viewInfo = new Map();
  for (const v of views) {
    viewInfo.set(String(v[0]).toLowerCase(), { definition: v[1], securityType: v[2] });
  }

  for (const r of tables) {
    const name = r[0];
    if (isBookkeepingTable(name)) continue;
    const type = String(r[1] ?? '');
    const isView = /view/i.test(type);
    const vi = viewInfo.get(String(name).toLowerCase());
    const t = {
      id: tableId(null, name),
      schema: null,
      name,
      kind: isView ? 'view' : 'table',
      external: false,
      comment: r[5] ? String(r[5]) : null,
      columns: [],
      primaryKey: [],
      foreignKeys: [],
      uniques: [],
      indexes: [],
      checks: [],
      rls: { enabled: false, forced: false },
      policies: [],
      triggers: [],
      definition: isView && vi ? vi.definition ?? null : null,
      dependsOn: [],
      stats: null,
      file: null,
      line: null,
    };
    if (isView) {
      t.options = { security_invoker: vi ? String(vi.securityType).toUpperCase() === 'INVOKER' : false };
      t.dependsOn = vi && vi.definition ? scanRefs(vi.definition, null, 'mysql') : [];
    } else {
      const rows = r[2] === null ? null : Number(r[2]);
      const data = r[3] === null ? 0 : Number(r[3]);
      const idx = r[4] === null ? 0 : Number(r[4]);
      t.stats = { rows: Number.isFinite(rows) ? rows : null, bytes: data + idx };
    }
    schema.tables.push(t);
    byName.set(String(name).toLowerCase(), t);
  }

  for (const r of columns) {
    const t = byName.get(String(r[0]).toLowerCase());
    if (!t) continue;
    const colType = String(r[2] ?? '');
    const col = {
      name: r[1],
      type: colType,
      nullable: String(r[3]).toUpperCase() === 'YES',
      default: r[4] === null ? null : String(r[4]),
      primaryKey: false,
      unique: false,
      generated: /auto_increment/i.test(String(r[5] ?? '')),
      enum: null,
      comment: r[6] ? String(r[6]) : null,
    };
    const em = /^enum\((.*)\)$/i.exec(colType);
    if (em) {
      const values = [];
      const re = /'((?:[^']|'')*)'/g;
      let m;
      while ((m = re.exec(em[1])) !== null) values.push(m[1].replace(/''/g, "'"));
      if (values.length) {
        const enumId = `${t.id}.${col.name}`;
        schema.enums.push({ id: enumId, name: enumId, values, file: null, line: null });
        col.enum = enumId;
      }
    }
    t.columns.push(col);
  }

  // indexes, primary keys and unique constraints from STATISTICS
  const statGroups = new Map();
  for (const r of stats) {
    const key = `${String(r[0]).toLowerCase()}${String(r[1])}`;
    if (!statGroups.has(key)) {
      statGroups.set(key, { table: r[0], name: r[1], nonUnique: Number(r[2]), columns: [] });
    }
    statGroups.get(key).columns.push(r[4]);
  }
  for (const g of statGroups.values()) {
    const t = byName.get(String(g.table).toLowerCase());
    if (!t) continue;
    if (String(g.name).toUpperCase() === 'PRIMARY') {
      t.primaryKey = g.columns;
    } else if (g.nonUnique === 0) {
      t.uniques.push({ name: g.name, columns: g.columns });
    } else {
      t.indexes.push({ name: g.name, columns: g.columns, unique: false, where: null, method: null });
    }
  }

  const ruleMap = new Map();
  for (const r of fkRules) {
    ruleMap.set(`${String(r[1]).toLowerCase()}${String(r[0])}`, { onDelete: r[2], onUpdate: r[3] });
  }
  const fkGroups = new Map();
  for (const r of fks) {
    const key = `${String(r[0]).toLowerCase()}${String(r[1])}`;
    if (!fkGroups.has(key)) {
      fkGroups.set(key, { table: r[0], name: r[1], columns: [], refTable: r[3], refColumns: [] });
    }
    const g = fkGroups.get(key);
    g.columns.push(r[2]);
    g.refColumns.push(r[4]);
  }
  for (const g of fkGroups.values()) {
    const t = byName.get(String(g.table).toLowerCase());
    if (!t) continue;
    const rule = ruleMap.get(`${String(g.table).toLowerCase()}${String(g.name)}`);
    t.foreignKeys.push({
      name: g.name,
      columns: g.columns,
      refTable: tableId(null, g.refTable),
      refColumns: g.refColumns,
      onDelete: rule ? MYSQL_RULE[String(rule.onDelete).toUpperCase()] ?? null : null,
      onUpdate: rule ? MYSQL_RULE[String(rule.onUpdate).toUpperCase()] ?? null : null,
    });
  }

  for (const r of triggers) {
    const t = byName.get(String(r[0]).toLowerCase());
    if (!t) continue;
    t.triggers.push({
      name: r[1],
      timing: String(r[3] ?? '').toLowerCase() || null,
      events: [String(r[2] ?? '').toLowerCase()].filter(Boolean),
      function: null,
    });
  }

  for (const r of routines) {
    schema.functions.push({
      id: tableId(null, r[0]),
      name: r[0],
      language: 'sql',
      securityDefiner: String(r[2] ?? '').toUpperCase() === 'DEFINER',
      searchPathSet: false,
      returns: null,
      tables: r[3] ? scanRefs(r[3], null, 'mysql') : [],
      file: null,
      line: null,
    });
  }

  return finalize(schema);
}

// ---------------------------------------------------------------------------
// SQLite
// ---------------------------------------------------------------------------

function sqlitePathFromUrl(url) {
  const raw = String(url ?? '');
  if (/^[a-zA-Z]:[\\/]/.test(raw)) return raw; // Windows drive path
  let p = raw.replace(/^(sqlite|file):/i, '');
  p = p.split('?')[0];
  if (p.startsWith('///')) p = p.slice(2);
  else if (p.startsWith('//')) p = p.slice(2);
  return p;
}

function parseSqliteRows(stdout) {
  const rows = [];
  for (const rec of String(stdout).split('\u001e')) {
    if (!rec || !rec.trim()) continue;
    const fields = rec.split('\u001f');
    rows.push({
      type: String(fields[0] ?? '').replace(/^\n/, ''),
      name: fields[1] ?? '',
      tbl_name: fields[2] ?? '',
      sql: fields[3] ?? '',
    });
  }
  return rows;
}

async function readSqliteViaNode(path) {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    throw fail('Neither the sqlite3 program nor node:sqlite is available. Install sqlite3 (Ubuntu: sudo apt install sqlite3, macOS: brew install sqlite3) and try again.');
  }
  let db;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    return db
      .prepare('SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid')
      .all();
  } catch (e) {
    // the same plain words as the sqlite3 program gives for this file
    if (/not a database/i.test(String((e && e.message) ?? e))) {
      throw fail(`"${path}" is not a SQLite database.`);
    }
    throw fail(`Could not read "${path}" as a SQLite database: ${e.message}`);
  } finally {
    if (db) {
      try { db.close(); } catch { /* ignore */ }
    }
  }
}

async function readSqlite(url, options) {
  let path = sqlitePathFromUrl(url);
  // A leading '-' would be read as an option by sqlite3: pass ./-x instead.
  if (path.startsWith('-')) path = `./${path}`;
  if (!path) {
    throw fail(`Cannot read "${redactUrl(url)}": use a postgres://, postgresql:// or mysql:// URL, a sqlite: URL, or the path of a SQLite file.`);
  }
  if (!existsSync(path)) {
    throw fail(`There is no file at "${path}". Check the path and try again.`);
  }
  const timeoutMs = options.timeoutMs ?? CONNECT_TIMEOUT_MS;
  const sql = 'SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid';
  let rows;
  try {
    const res = await runProgram(
      'sqlite3',
      ['-readonly', '-separator', '\u001f', '-newline', '\u001e', path, sql],
      { timeoutMs }
    );
    if (res.code !== 0) {
      if (/not a database/i.test(res.stderr)) {
        throw fail(`"${path}" is not a SQLite database.`);
      }
      const line = firstLine(res.stderr);
      throw fail(`sqlite3 could not read "${path}"${line ? `: ${line}` : '.'}`);
    }
    rows = parseSqliteRows(res.stdout);
  } catch (e) {
    if (e && e.code === 'ENOENT') {
      rows = await readSqliteViaNode(path);
    } else {
      throw e;
    }
  }

  const schema = emptySchema('sqlite');
  schema.source = 'live';
  for (const r of rows) {
    if (!r.sql) continue;
    if (r.type === 'table' && isBookkeepingTable(r.name)) continue;
    if (r.type === 'index' && isBookkeepingTable(r.tbl_name)) continue;
    if (r.type === 'trigger') {
      // The statement splitter cannot see past the semicolons inside a
      // SQLite trigger body, so only the header (up to the first inner
      // semicolon) is applied: it carries name, timing, events and table.
      const stmts = splitStatements(r.sql, 'sqlite');
      if (stmts.length) applySql(schema, stmts[0].text, { file: null, dialect: 'sqlite' });
      continue;
    }
    applySql(schema, r.sql, { file: null, dialect: 'sqlite' });
  }
  schema.tables = schema.tables.filter((t) => !isBookkeepingTable(t.id ?? t.name));
  return finalize(schema);
}

// ---------------------------------------------------------------------------
// public API
// ---------------------------------------------------------------------------

export async function readLive(url, options = {}) {
  const raw = String(url ?? '');
  let password = '';
  try {
    const u = new URL(raw);
    password = decodeURIComponent(u.password || '');
  } catch {
    // not a URL (a plain file path): nothing to redact
  }
  try {
    if (/^postgres(ql)?:\/\//i.test(raw)) return await readPostgres(raw, options);
    if (/^mysql:\/\//i.test(raw)) return await readMysql(raw, options);
    if (/^(sqlite|file):/i.test(raw)) return await readSqlite(raw, options);
    if (/^[a-zA-Z]:[\\/]/.test(raw) && existsSync(raw)) return await readSqlite(raw, options);
    if (!/^[a-z][a-z0-9+.-]*:/i.test(raw) && existsSync(raw)) return await readSqlite(raw, options);
    throw fail(`Cannot read "${redactUrl(raw)}": use a postgres://, postgresql:// or mysql:// URL, a sqlite: URL, or the path of a SQLite file.`);
  } catch (e) {
    if (password && e && typeof e.message === 'string' && e.message.includes(password)) {
      e.message = e.message.split(password).join('***');
    }
    throw e;
  }
}
