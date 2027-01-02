// health.mjs — checks that find risky shapes in a schema.
// Signatures: docs/contract.md. Zero dependencies, Node 18+, ES modules.
//
// checkHealth(schema, { codeScanned, supabase }) -> Finding[]
// runChecks(schema, options) -> { findings, checks }
// CHECKS: [{ id, name, dialects, needs }]

import { createTableRefIndex, findColumn, sameName, idEq } from './model.mjs';
import { isBookkeepingTable, normalizeType } from './drift.mjs';
import { isJoinTable } from './plan.mjs';
import { tokenize } from './sql-tokens.mjs';

export const CHECKS = [
  { id: 'rls-off', name: 'Row level security is off', dialects: ['postgres'], needs: 'supabase' },
  { id: 'policy-open-write', name: 'Write policies open to everyone', dialects: ['postgres'], needs: null },
  { id: 'policy-loose-check', name: 'Update policies that let a row change hands', dialects: ['postgres'], needs: null },
  { id: 'policy-open-read', name: 'Read policies open on personal data', dialects: ['postgres'], needs: null },
  { id: 'rls-no-policy', name: 'Row level security on without policies', dialects: ['postgres'], needs: 'supabase' },
  { id: 'plain-password', name: 'Password columns that may hold plain text', dialects: ['postgres', 'mysql', 'sqlite'], needs: null },
  { id: 'plain-secret', name: 'Columns that look like secrets', dialects: ['postgres', 'mysql', 'sqlite'], needs: null },
  { id: 'definer-view', name: 'Views that bypass row level security', dialects: ['postgres'], needs: 'supabase' },
  { id: 'definer-function', name: 'Functions that run with their owner\'s rights', dialects: ['postgres'], needs: null },
  { id: 'no-primary-key', name: 'Tables without a primary key', dialects: ['postgres', 'mysql', 'sqlite'], needs: null },
  { id: 'fk-no-index', name: 'Foreign keys without an index', dialects: ['postgres', 'sqlite'], needs: null },
  { id: 'unused-index', name: 'Indexes that duplicate another index', dialects: ['postgres', 'mysql', 'sqlite'], needs: null },
  { id: 'money-float', name: 'Money stored as a floating point number', dialects: ['postgres', 'mysql', 'sqlite'], needs: null },
  { id: 'missing-foreign-key', name: 'Likely links without a foreign key', dialects: ['postgres', 'mysql', 'sqlite'], needs: null },
  { id: 'time-no-zone', name: 'Timestamps without a time zone', dialects: ['postgres'], needs: null },
  { id: 'unused-table', name: 'Tables nothing uses', dialects: ['postgres', 'mysql', 'sqlite'], needs: 'codeScanned' },
  { id: 'fk-type-mismatch', name: 'Foreign keys whose types do not match', dialects: ['postgres', 'mysql', 'sqlite'], needs: null },
  { id: 'wide-table', name: 'Tables with many columns', dialects: ['postgres', 'mysql', 'sqlite'], needs: null },
];

const SEV_RANK = { high: 0, medium: 1, low: 2 };

// ---------------------------------------------------------------------------
// small helpers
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

// Lowercase words of an identifier: customerId -> [customer, id],
// order_items -> [order, items].
function words(name) {
  return String(name ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function looksLikeSupabase(schema, options) {
  if (options && options.supabase === true) return true;
  if (options && options.supabase === false) return false;
  for (const t of schema.tables || []) {
    if ((t.policies || []).length > 0) return true;
    if (String(t.schema ?? '').toLowerCase() === 'auth') return true;
    if (String(t.id ?? '').toLowerCase().startsWith('auth.')) return true;
    for (const fk of t.foreignKeys || []) {
      if (String(fk.refTable ?? '').toLowerCase().startsWith('auth.')) return true;
    }
  }
  return false;
}

function isRealTable(t) {
  return t && !t.external && t.kind === 'table' && !isBookkeepingTable(t.id ?? t.name);
}

function hasRlsUnknown(t, field) {
  return !!(t.rls && Array.isArray(t.rls.unknown) &&
    t.rls.unknown.some((u) => u && (!field || u.field === field)));
}

// A known true flag is enough only when dynamic SQL did not leave that same
// flag uncertain. This keeps field-specific uncertainty from hiding other facts.
function rlsOnCertain(t) {
  if (!t.rls) return false;
  return !!((t.rls.enabled && !hasRlsUnknown(t, 'enabled')) ||
    (t.rls.forced && !hasRlsUnknown(t, 'forced')));
}

// Tables an auth library's adapter (Auth.js / better-auth and friends) owns:
// user, account, session, verificationToken, jwks, passkey, oauth… . When the
// code imports such a library these tables are used by the adapter even when
// no code reads them directly.
const AUTH_ADAPTER_TABLE_NAMES = new Set([
  'user', 'users', 'account', 'accounts', 'session', 'sessions',
  'verificationtoken', 'verificationtokens', 'jwks', 'passkey', 'passkeys',
]);

function isAuthAdapterTable(t) {
  const n = String(t.name ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (AUTH_ADAPTER_TABLE_NAMES.has(n)) return true;
  return n.startsWith('oauth');
}

// True when the scan recorded that the code hashes passwords or uses an auth
// library (schema.codeHints, written by scan.mjs).
function codeHint(schema, key) {
  return !!(schema.codeHints && schema.codeHints[key]);
}

// ---------------------------------------------------------------------------
// finding and fix text
// ---------------------------------------------------------------------------

function finding(check, severity, table, columns, title, detail, fix, extra = {}) {
  const idPart = table ? table.id : extra.idPart ?? '';
  return {
    id: `${check}:${idPart}:${columns.join(',')}`,
    check,
    severity,
    title,
    detail,
    table: table ? table.id : null,
    columns,
    file: extra.file !== undefined ? extra.file : table ? table.file ?? null : null,
    line: extra.line !== undefined ? extra.line : table ? table.line ?? null : null,
    fix,
  };
}

// A complete request to paste to an AI: what to change, where, and a new
// migration (never an edit of an old one). Prisma and Drizzle sources change
// the schema file and generate the migration instead.
function buildFix({ sourceKinds }, table, columns, ask, example, extra = {}) {
  const parts = [];
  const target = table
    ? `Table ${table.name}${columns.length ? ` (columns: ${columns.join(', ')})` : ''}`
    : extra.target ?? '';
  const loc = table
    ? table.file
      ? ` in ${table.file}${table.line ? ` at line ${table.line}` : ''}`
      : ' in the live database'
    : extra.loc ?? '';
  parts.push(`${target}${loc}: ${ask}.`.replace(/\s+/g, ' ').trim());
  const kind = table ? sourceKinds.get(table.file) : extra.kind ?? null;
  if (kind === 'prisma' || kind === 'drizzle') {
    parts.push(
      `The schema comes from ${kind === 'prisma' ? 'Prisma' : 'Drizzle'}: change the schema file and generate a NEW migration. Never edit an existing migration.`
    );
  } else {
    parts.push(
      `Put the fix in a NEW migration file${table && table.file ? ` (never edit ${table.file})` : ' (never edit an existing migration)'}.`
    );
  }
  if (example) parts.push(`Example SQL: ${example}`);
  return parts.join(' ');
}

// ---------------------------------------------------------------------------
// shared predicates
// ---------------------------------------------------------------------------

const OPEN_ROLES = new Set(['public', 'anon', 'authenticated']);

function policyRoles(policy) {
  const roles = (policy.roles && policy.roles.length ? policy.roles : ['public']).map((r) =>
    String(r).toLowerCase()
  );
  return roles.filter((r) => OPEN_ROLES.has(r));
}

// True when the expression is literally TRUE, allowing wrapping parens and
// a ::boolean cast. Anything else is treated as a real condition.
function isTrueExpr(expr) {
  if (!expr) return false;
  let s = String(expr).trim().toLowerCase();
  for (;;) {
    if (!s.startsWith('(') || !s.endsWith(')')) break;
    let depth = 0;
    let wraps = true;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '(') depth++;
      else if (s[i] === ')') {
        depth--;
        if (depth === 0 && i < s.length - 1) { wraps = false; break; }
      }
    }
    if (!wraps || depth !== 0) break;
    s = s.slice(1, -1).trim();
  }
  s = s.replace(/::\s*boolean/g, '').trim();
  return s === 'true';
}

// True when the policy's own condition leaves the write open. For update
// and all the USING expression decides which rows the caller can reach, so
// a real USING condition means the policy is not open, whatever WITH CHECK
// says. INSERT has no USING: WITH CHECK decides.
function writeOpen(policy) {
  const cmd = policy.command || 'all';
  const using = isTrueExpr(policy.using);
  if (cmd === 'insert') return isTrueExpr(policy.check);
  if (cmd === 'update') return using && (!policy.check || isTrueExpr(policy.check));
  if (cmd === 'delete') return using;
  if (cmd === 'all') return using;
  return false;
}

// Who a policy's roles let in: visitors who are not signed in (anon, and
// public which includes everyone) and anyone who signs in (authenticated).
function policyAudience(roles) {
  return {
    anon: roles.some((r) => r === 'anon' || r === 'public'),
    auth: roles.some((r) => r === 'authenticated' || r === 'public'),
  };
}

function audienceDetail(a) {
  if (a.anon && a.auth) return 'visitors who are not signed in and anyone who signs in';
  if (a.anon) return 'visitors who are not signed in';
  return 'anyone who signs in';
}

function audienceTitle(a) {
  return a.auth && !a.anon ? 'Anyone who signs in' : 'Anyone';
}

function policyNameList(policies) {
  const names = policies.map((p) => `"${p.name}"`);
  if (names.length === 1) return `Policy ${names[0]}`;
  if (names.length === 2) return `Policies ${names[0]} and ${names[1]}`;
  return `Policies ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

// True when the expression compares the caller's identity (auth.uid() and
// friends) with a column of the table, so that column marks who owns a row.
const CALLER_IDENTITY_RE = /auth\s*\.\s*(uid|user)\s*\(|current_user|current_setting\s*\(\s*'request\.jwt/i;

function comparesOwnerColumn(table, expr) {
  const text = String(expr ?? '');
  if (!CALLER_IDENTITY_RE.test(text)) return false;
  let tokens;
  try {
    tokens = tokenize(text, 'postgres');
  } catch {
    return false;
  }
  return tokens.some(
    (tk) => (tk.type === 'word' || tk.type === 'quoted') && findColumn(table, tk.value)
  );
}

const SAFE_WORDS = new Set(['hash', 'hashed', 'digest', 'encrypted', 'encryption', 'reset', 'salt', 'ttl', 'expires', 'expiry']);

function hasSafeWord(w) {
  return w.some((x) => SAFE_WORDS.has(x)) || w[w.length - 1] === 'at';
}

function isTextType(type) {
  return /text|char|string/i.test(String(type ?? ''));
}

// ---------------------------------------------------------------------------
// checks
// ---------------------------------------------------------------------------

function checkRlsOff(schema, context) {
  const out = [];
  for (const t of schema.tables || []) {
    if (!isRealTable(t)) continue;
    if (String(t.schema ?? '').toLowerCase() !== 'public') continue;
    if (hasRlsUnknown(t)) continue;
    if (t.rls && (t.rls.enabled || t.rls.forced)) continue;
    const name = humanName(t.name);
    out.push(
      finding(
        'rls-off',
        'high',
        t,
        [],
        `Anyone can read and change ${name}`,
        `Row level security is off on ${t.name}. Anyone holding the project's public key can read and change every row through the API.`,
        buildFix(
          context,
          t,
          [],
          `switch row level security on and add policies that say who may read and change which rows`,
          `alter table public.${t.name} enable row level security;`
        )
      )
    );
  }
  return out;
}

const WRITE_TITLE = {
  insert: 'add rows to',
  update: 'change rows in',
  delete: 'delete rows from',
  all: 'read and change',
};
const WRITE_DETAIL = {
  insert: 'add rows to',
  update: 'change rows in',
  delete: 'delete rows from',
  all: 'read and change rows in',
};

function checkPolicyOpenWrite(schema, context) {
  const out = [];
  for (const t of schema.tables || []) {
    if (!isRealTable(t)) continue;
    // Group the open policies by command and audience, so every sentence
    // names only policies it is exactly true for.
    const groups = new Map();
    for (const p of t.policies || []) {
      if (p.permissive === false) continue;
      const roles = policyRoles(p);
      if (!roles.length) continue;
      if (!writeOpen(p)) continue;
      const cmd = p.command || 'all';
      const a = policyAudience(roles);
      const key = `${cmd}|${a.anon ? 'a' : ''}${a.auth ? 'u' : ''}`;
      if (!groups.has(key)) groups.set(key, { key, cmd, ...a, policies: [] });
      groups.get(key).policies.push(p);
    }
    if (!groups.size) continue;

    const list = [...groups.values()].sort((x, y) => cmpStr(x.key, y.key));
    const sevOf = (g) => (g.cmd === 'insert' && g.anon && !g.auth ? 'low' : g.anon ? 'high' : 'medium');
    let worst = list[0];
    for (const g of list) if (SEV_RANK[sevOf(g)] < SEV_RANK[sevOf(worst)]) worst = g;
    const severity = sevOf(worst);

    const name = humanName(t.name);
    const title =
      severity === 'low'
        ? `Should anyone be able to add rows to ${name}?`
        : `${audienceTitle(worst)} can ${WRITE_TITLE[worst.cmd] ?? WRITE_TITLE.all} ${name}`;

    const clauses = list.map((g) => {
      const many = g.policies.length > 1;
      const names = g.policies.map((p) => `"${p.name}"`);
      const nameText =
        names.length === 1
          ? names[0]
          : names.length === 2
            ? `${names[0]} and ${names[1]}`
            : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
      const what = WRITE_DETAIL[g.cmd] ?? WRITE_DETAIL.all;
      const suffix = g.cmd === 'all' ? ' with no condition on which rows' : ' with no condition';
      let clause =
        `${many ? 'Policies' : 'Policy'} ${nameText} on ${t.name} ${many ? 'let' : 'lets'} ` +
        `${audienceDetail(g)} ${what} ${t.name}${suffix}.`;
      if (sevOf(g) === 'low') {
        clause +=
          ' That is often right for contact forms and waitlists, but anyone holding the public key can add rows, so check that it is intended.';
      }
      return clause;
    });
    const detail = clauses.join(' ');

    const first = worst.policies[0];
    const allNames = list.flatMap((g) => g.policies.map((p) => `"${p.name}"`)).join(', ');
    out.push(
      finding(
        'policy-open-write',
        severity,
        t,
        [],
        title,
        detail,
        buildFix(
          context,
          t,
          [],
          `replace the open policy ${allNames} with one that checks the row belongs to the caller`,
          `drop policy ${first.name} on public.${t.name}; create policy ${first.name} on public.${t.name} for ${worst.cmd} to authenticated using (auth.uid() = <column that owns the row>) with check (auth.uid() = <column that owns the row>);`,
          { file: first.file ?? t.file, line: first.line ?? t.line }
        )
      )
    );
  }
  return out;
}

// An update (or all) policy with a real USING that compares an owner column
// but WITH CHECK (true): the caller may reach only their own rows, yet
// nothing stops them changing the owner column, so they can hand their row
// to somebody else.
function checkPolicyLooseCheck(schema, context) {
  const out = [];
  for (const t of schema.tables || []) {
    if (!isRealTable(t)) continue;
    const hits = [];
    for (const p of t.policies || []) {
      if (p.permissive === false) continue;
      const cmd = p.command || 'all';
      if (cmd !== 'update' && cmd !== 'all') continue;
      if (!p.using || isTrueExpr(p.using)) continue; // a real USING condition
      if (!isTrueExpr(p.check)) continue; // WITH CHECK (true)
      if (!comparesOwnerColumn(t, p.using)) continue;
      hits.push(p);
    }
    if (!hits.length) continue;
    const name = humanName(t.name);
    const first = hits[0];
    const cmd = first.command || 'all';
    out.push(
      finding(
        'policy-loose-check',
        'low',
        t,
        [],
        `A person can hand their row in ${name} to somebody else`,
        `${policyNameList(hits)} on ${t.name} for ${cmd} checks which rows belong to the caller, but with check (true) the new row is not checked, so a person could change the owner column and hand their row to somebody else.`,
        buildFix(
          context,
          t,
          [],
          `add a with check condition to the policy ${hits.map((p) => `"${p.name}"`).join(', ')} that keeps the row with its owner`,
          `drop policy ${first.name} on public.${t.name}; create policy ${first.name} on public.${t.name} for ${cmd} to authenticated using (auth.uid() = <column that owns the row>) with check (auth.uid() = <column that owns the row>);`,
          { file: first.file ?? t.file, line: first.line ?? t.line }
        )
      )
    );
  }
  return out;
}

const PERSONAL_WORDS = new Set(['email', 'phone', 'mobile', 'address', 'birth', 'birthday', 'dob', 'token']);

function personalColumns(t) {
  return (t.columns || [])
    .filter((c) => words(c.name).some((w) => PERSONAL_WORDS.has(w)))
    .map((c) => c.name);
}

function checkPolicyOpenRead(schema, context) {
  const out = [];
  for (const t of schema.tables || []) {
    if (!isRealTable(t)) continue;
    const personal = personalColumns(t);
    if (!personal.length) continue;
    const hits = [];
    for (const p of t.policies || []) {
      if (p.permissive === false) continue;
      const cmd = p.command || 'all';
      if (cmd !== 'select' && cmd !== 'all') continue;
      if (!isTrueExpr(p.using)) continue;
      const roles = policyRoles(p);
      if (!roles.some((r) => r === 'anon' || r === 'public')) continue;
      hits.push({ policy: p, roles });
    }
    if (!hits.length) continue;
    const name = humanName(t.name);
    const policyNames = hits.map((h) => `"${h.policy.name}"`).join(', ');
    const first = hits[0].policy;
    out.push(
      finding(
        'policy-open-read',
        'medium',
        t,
        personal,
        `Anyone can read personal data in ${name}`,
        `Policy ${policyNames} lets the anon or public role read every row of ${t.name} with no condition, and the table has columns that look personal (${personal.join(', ')}). Anyone holding the public key could read them.`,
        buildFix(
          context,
          t,
          personal,
          `restrict the read policy ${policyNames} so people only read their own rows`,
          `drop policy ${first.name} on public.${t.name}; create policy ${first.name} on public.${t.name} for select to authenticated using (auth.uid() = <column that owns the row>);`,
          { file: first.file ?? t.file, line: first.line ?? t.line }
        )
      )
    );
  }
  return out;
}

function checkRlsNoPolicy(schema, context) {
  const out = [];
  for (const t of schema.tables || []) {
    if (!isRealTable(t)) continue;
    if (!rlsOnCertain(t)) continue;
    if ((t.policies || []).length > 0) continue;
    const name = humanName(t.name);
    out.push(
      finding(
        'rls-no-policy',
        'low',
        t,
        [],
        `Nobody can read ${name} through the API`,
        `Row level security is on for ${t.name} but there is no policy, so no role can read or change rows through the API. That is fine when only the server uses the table.`,
        buildFix(
          context,
          t,
          [],
          `add a policy that says who may read and change rows, or confirm that only the server uses this table`,
          `create policy "read own rows" on public.${t.name} for select to authenticated using (auth.uid() = <column that owns the row>);`
        )
      )
    );
  }
  return out;
}

const PASSWORD_WORDS = new Set(['password', 'passwd', 'pwd']);

function checkPlainPassword(schema, context) {
  // The code imports a hashing library or an auth library that hashes:
  // the column holds a hash, there is nothing to ask.
  if (codeHint(schema, 'hashesPasswords')) return [];
  const out = [];
  for (const t of schema.tables || []) {
    if (!isRealTable(t)) continue;
    const cols = (t.columns || []).filter((c) => {
      if (!isTextType(c.type)) return false;
      const w = words(c.name);
      return w.some((x) => PASSWORD_WORDS.has(x)) && !hasSafeWord(w);
    });
    if (!cols.length) continue;
    const names = cols.map((c) => c.name);
    const name = humanName(t.name);
    out.push(
      finding(
        'plain-password',
        'medium',
        t,
        names,
        `Check that passwords in ${name} are hashed`,
        `The column ${names.join(', ')} in ${t.name} is a text column named like a password, and nothing in the code shows passwords being hashed before they are written. Check that it holds a hash, not the plain password: if it holds plain text, anyone who can read the database sees every user's password.`,
        buildFix(
          context,
          t,
          names,
          `check that the code hashes passwords before writing them, and rename the column to something like password_hash if it holds a hash`,
          null
        )
      )
    );
  }
  return out;
}

function isSecretName(name) {
  const w = words(name);
  if (hasSafeWord(w)) return false;
  // a column ending in _id references a secret row, it does not hold the secret
  if (w[w.length - 1] === 'id') return false;
  const has = (x) => w.includes(x);
  const pair = (a, b) => w.some((x, i) => x === a && w[i + 1] === b);
  if (has('secret') || has('cvv') || has('cvc') || has('ssn')) return true;
  if (pair('api', 'key') || w.join('') === 'apikey') return true;
  if (pair('access', 'token') || pair('refresh', 'token')) return true;
  if (pair('card', 'number')) return true;
  return false;
}

function checkPlainSecret(schema, context) {
  const out = [];
  for (const t of schema.tables || []) {
    if (!isRealTable(t)) continue;
    const cols = (t.columns || []).filter((c) => isSecretName(c.name));
    if (!cols.length) continue;
    const names = cols.map((c) => c.name);
    const name = humanName(t.name);
    // Tokens in an auth library's own tables (the account table of Auth.js /
    // better-auth) are handled by the library: low, not medium.
    const severity = codeHint(schema, 'authLibrary') && isAuthAdapterTable(t) ? 'low' : 'medium';
    out.push(
      finding(
        'plain-secret',
        severity,
        t,
        names,
        `${name} has a column that looks like a secret`,
        `The column ${names.join(', ')} in ${t.name} looks like it holds an API key, token, card number or other secret. Check that it is encrypted or kept outside the database, because plain secrets leak through backups, logs and read replicas.`,
        buildFix(
          context,
          t,
          names,
          `check how these columns are stored and move the secrets to encrypted storage or a secrets vault if they are held in plain text`,
          null
        )
      )
    );
  }
  return out;
}

function checkDefinerView(schema, context) {
  const out = [];
  for (const t of schema.tables || []) {
    if (t.external || t.kind !== 'view') continue;
    if (isBookkeepingTable(t.id ?? t.name)) continue;
    if (String(t.schema ?? '').toLowerCase() !== 'public') continue;
    let invoker = t.options && typeof t.options === 'object' ? t.options.security_invoker : undefined;
    if (invoker === undefined || invoker === null) {
      if (t.definition && /security_invoker/i.test(String(t.definition))) invoker = true;
      else continue; // unknown: skip rather than guess
    }
    if (invoker === true) continue;
    const rlsTables = [];
    for (const d of t.dependsOn || []) {
      const dt = context.lookupTable(d);
      if (dt && isRealTable(dt) && rlsOnCertain(dt)) {
        if (!rlsTables.some((x) => idEq(x, dt.id))) rlsTables.push(dt.id);
      }
    }
    if (!rlsTables.length) continue;
    const name = humanName(t.name);
    out.push(
      finding(
        'definer-view',
        'high',
        t,
        [],
        `View ${name} bypasses row level security`,
        `${t.name} is a view in public that reads ${rlsTables.join(', ')}, which have row level security on. The view does not set security_invoker, so it runs with its owner's rights and the row policies do not apply: anyone holding the public key can read every row through the view.`,
        buildFix(
          context,
          t,
          [],
          `recreate the view with security_invoker so the row policies of the tables it reads apply to the caller`,
          `alter view public.${t.name} set (security_invoker = true);`
        )
      )
    );
  }
  return out;
}

function checkDefinerFunction(schema, context) {
  const fns = (schema.functions || []).filter((f) => f.securityDefiner && !f.searchPathSet);
  if (!fns.length) return [];
  if (fns.length === 1) {
    const f = fns[0];
    const extra = {
      idPart: `fn:${f.id}`,
      target: `Function ${f.name}`,
      loc: f.file ? ` in ${f.file}${f.line ? ` at line ${f.line}` : ''}` : ' in the live database',
      file: f.file ?? null,
      line: f.line ?? null,
    };
    return [
      finding(
        'definer-function',
        'medium',
        null,
        [],
        `Function ${f.name} runs with its owner's rights`,
        `${f.name} is SECURITY DEFINER without a fixed search_path. A caller who can create objects in a schema on the search path could shadow a table or function the body uses and run SQL as the function's owner.`,
        buildFix(
          context,
          null,
          [],
          `set a fixed search_path`,
          `alter function ${f.id} set search_path = pg_catalog, public;`,
          extra
        ),
        extra
      ),
    ];
  }
  // One finding for all of them, naming them, with one fix. Trigger
  // functions are included like any other.
  const names = fns.map((f) => f.name);
  const shown = names.slice(0, 8);
  const more = names.length - shown.length;
  const listText = shown.join(', ') + (more > 0 ? `, and ${more} more` : '');
  const first = fns[0];
  const alters = fns.map((f) => `alter function ${f.id} set search_path = pg_catalog, public;`).join(' ');
  return [
    {
      id: 'definer-function:many:',
      check: 'definer-function',
      severity: 'medium',
      title: `Functions ${listText} run with their owner's rights`,
      detail: `${listText} are SECURITY DEFINER without a fixed search_path. A caller who can create objects in a schema on the search path could shadow a table or function a body uses and run SQL as the function's owner.`,
      table: null,
      tables: [],
      columns: [],
      file: first.file ?? null,
      line: first.line ?? null,
      fix:
        `Set a fixed search_path on ${names.join(', ')}. ` +
        `Put the fix in a NEW migration file (never edit an existing migration). Example SQL: ${alters}`,
    },
  ];
}

function checkNoPrimaryKey(schema, context) {
  const out = [];
  for (const t of schema.tables || []) {
    if (!isRealTable(t)) continue;
    if (!(t.columns || []).length) continue;
    if ((t.primaryKey || []).length > 0) continue;
    const name = humanName(t.name);
    const idCol = (t.columns || []).find((c) => String(c.name).toLowerCase() === 'id');
    out.push(
      finding(
        'no-primary-key',
        'medium',
        t,
        [],
        `${name} has no primary key`,
        `No column identifies a row in ${t.name}. Updates and deletes can hit the wrong row, duplicates are easy to create, and some tools refuse to work with the table.`,
        buildFix(
          context,
          t,
          [],
          `add a primary key`,
          `alter table ${t.name} add primary key (${idCol ? idCol.name : '<unique column>'});`
        )
      )
    );
  }
  return out;
}

function checkFkNoIndex(schema, context) {
  const out = [];
  for (const t of schema.tables || []) {
    if (!isRealTable(t) || !t.foreignKeys?.length) continue;
    const colNames = t.indexes?.length
      ? new Set((t.columns || []).map((c) => String(c.name).toLowerCase()))
      : null;
    // An index covers a foreign key only when its first key is a plain
    // column of the table and it has no WHERE clause: an expression key or
    // a partial index does not serve the joins and deletes that use the link.
    const pool = [
      ...(t.primaryKey || []).length ? [{ columns: t.primaryKey }] : [],
      ...(t.uniques || []).map((u) => ({ columns: u.columns })),
      ...(t.indexes || [])
        .filter(
          (i) =>
            !i.where &&
            Array.isArray(i.columns) &&
            i.columns.length > 0 &&
            colNames.has(String(i.columns[0]).toLowerCase())
        )
        .map((i) => ({ columns: i.columns })),
    ];
    const uncovered = [];
    for (const fk of t.foreignKeys || []) {
      if (!fk.columns || !fk.columns.length) continue;
      const covered = pool.some(
        (e) =>
          e.columns &&
          e.columns.length >= fk.columns.length &&
          fk.columns.every((c, i) => sameName(e.columns[i], c))
      );
      if (!covered) uncovered.push(fk);
    }
    if (!uncovered.length) continue;
    const cols = [...new Set(uncovered.flatMap((fk) => fk.columns))];
    const name = humanName(t.name);
    const refs = [...new Set(uncovered.map((fk) => fk.refTable).filter(Boolean))];
    out.push(
      finding(
        'fk-no-index',
        'medium',
        t,
        cols,
        `Foreign key${uncovered.length > 1 ? 's' : ''} in ${name} ha${uncovered.length > 1 ? 've' : 's'} no index`,
        `${cols.join(', ')} reference${cols.length > 1 ? '' : 's'} ${refs.join(', ') || 'another table'}, but no index starts with those columns. Every join or delete that uses the link scans the whole table.`,
        buildFix(
          context,
          t,
          cols,
          `add an index on the foreign key columns`,
          `create index ${t.name}_${cols[0]}_idx on ${t.name} (${cols.join(', ')});`
        )
      )
    );
  }
  return out;
}

// The indexes of one table that really duplicate another index, unique
// constraint or primary key: same method, no WHERE on either side, the
// candidate is not unique, and its columns are the leading columns of the
// other one in the same order. A partial index cannot replace a full one,
// and a unique index enforces a rule, so neither is droppable.
function redundantIndexes(t) {
  const normMethod = (m) => (m ? String(m).toLowerCase() : 'btree');
  const others = [
    ...(t.primaryKey || []).length
      ? [{ columns: t.primaryKey, method: null, where: null, constraint: true }]
      : [],
    ...(t.uniques || []).map((u) => ({ columns: u.columns, method: null, where: null, constraint: true })),
    ...(t.indexes || []).map((i, idx) => ({
      columns: i.columns,
      method: i.method,
      where: i.where,
      unique: !!i.unique,
      idx,
    })),
  ];
  const out = [];
  (t.indexes || []).forEach((i, idx) => {
    if (i.unique) return;
    if (i.where) return;
    if (!Array.isArray(i.columns) || !i.columns.length) return;
    const dup = others.some((o) => {
      if (o.idx === idx) return false;
      if (!o.columns || !o.columns.length) return false;
      if (o.where) return false;
      if (normMethod(o.method) !== normMethod(i.method)) return false;
      if (o.columns.length < i.columns.length) return false;
      if (!i.columns.every((c, k) => sameName(o.columns[k], c))) return false;
      if (o.columns.length > i.columns.length) return true; // prefix: the longer one serves this lookup
      if (o.constraint || o.unique) return true; // a constraint always wins
      return o.idx < idx; // exact duplicate: the later one is redundant
    });
    if (dup) out.push(i);
  });
  return out;
}

function checkUnusedIndex(schema, context) {
  const perTable = [];
  let total = 0;
  for (const t of schema.tables || []) {
    if (!isRealTable(t)) continue;
    const redundant = redundantIndexes(t);
    if (!redundant.length) continue;
    perTable.push({ table: t, redundant });
    total += redundant.length;
  }
  if (!perTable.length) return [];

  if (total > 3) {
    // One finding for the whole database.
    const tables = perTable.map((p) => p.table.id);
    const items = perTable.flatMap((p) => p.redundant.map((i) => ({ table: p.table, index: i })));
    const names = items.map((x) => `"${x.index.name ?? 'unnamed'}" on ${x.table.name}`);
    const shown = names.slice(0, 8);
    const more = names.length - shown.length;
    const listText = shown.join(', ') + (more > 0 ? `, and ${more} more` : '');
    const first = perTable[0].table;
    const dropNames = items.map((x) => x.index.name).filter(Boolean);
    const drops = items
      .map((x) => (x.index.name ? `drop index ${x.index.name};` : null))
      .filter(Boolean)
      .join(' ');
    return [
      {
        id: 'unused-index:many:',
        check: 'unused-index',
        severity: 'low',
        title: `${total} indexes duplicate another index or constraint`,
        detail: `Indexes ${listText} duplicate the leading columns of another index, unique constraint or primary key, with the same method and the same order. The database never needs them for lookups, so they only slow writes and take space.`,
        table: first.id,
        tables,
        columns: [],
        file: first.file ?? null,
        line: first.line ?? null,
        fix:
          `Drop the duplicate indexes (${dropNames.join(', ')}). ` +
          `Put the fix in a NEW migration file (never edit an existing migration). Example SQL: ${drops}`,
      },
    ];
  }

  const out = [];
  for (const { table: t, redundant } of perTable) {
    const cols = [...new Set(redundant.flatMap((e) => e.columns))];
    const name = humanName(t.name);
    const idxNames = redundant.map((e) => (e.name ? `"${e.name}"` : 'an unnamed index')).join(', ');
    out.push(
      finding(
        'unused-index',
        'low',
        t,
        cols,
        `${name} has an index that duplicates another`,
        `Index ${idxNames} on ${t.name} duplicates the leading columns of another index or constraint. The database never needs it for lookups, so it only slows writes and takes space.`,
        buildFix(
          context,
          t,
          cols,
          `drop the duplicate index ${idxNames}`,
          redundant[0].name ? `drop index ${redundant[0].name};` : null
        )
      )
    );
  }
  return out;
}

const MONEY_WORDS = new Set(['price', 'amount', 'total', 'cost', 'balance']);
const FLOAT_TYPE_RE = /(^|[^a-z])(float|real|double)([^a-z]|$)/i;

function checkMoneyFloat(schema, context) {
  const out = [];
  for (const t of schema.tables || []) {
    if (!isRealTable(t)) continue;
    const cols = (t.columns || []).filter(
      (c) => FLOAT_TYPE_RE.test(String(c.type ?? '')) && words(c.name).some((w) => MONEY_WORDS.has(w))
    );
    if (!cols.length) continue;
    const names = cols.map((c) => c.name);
    const name = humanName(t.name);
    out.push(
      finding(
        'money-float',
        'medium',
        t,
        names,
        `Money in ${name} is stored as a floating point number`,
        `The column ${names.join(', ')} in ${t.name} holds money as ${cols.map((c) => c.type).join(', ')}. Floating point rounds in binary, so sums come out wrong and totals can drift by cents.`,
        buildFix(
          context,
          t,
          names,
          `change the money columns to an exact numeric type, converting the existing values carefully`,
          `alter table ${t.name} alter column ${names[0]} type numeric(12,2);`
        )
      )
    );
  }
  return out;
}

function uniqueLinkTarget(tablesByName, base, source) {
  const names = [base, `${base}s`, `${base}es`];
  if (base.endsWith('s')) names.push(base.slice(0, -1));
  if (base.endsWith('es')) names.push(base.slice(0, -2));
  let target = null;
  for (const name of names) {
    const candidates = tablesByName.get(name);
    if (!candidates) continue;
    for (const t of candidates) {
      if (t === source) continue;
      if (target) return null;
      target = t;
    }
  }
  return target;
}

function checkMissingForeignKey(schema, context) {
  const out = [];
  const tablesByName = new Map();
  for (const t of schema.tables || []) {
    if (!isRealTable(t)) continue;
    const name = String(t.name).toLowerCase();
    const bucket = tablesByName.get(name);
    if (bucket) bucket.push(t);
    else tablesByName.set(name, [t]);
  }
  for (const t of schema.tables || []) {
    if (!isRealTable(t)) continue;
    const fkCols = new Set();
    for (const fk of t.foreignKeys || []) for (const c of fk.columns || []) fkCols.add(String(c).toLowerCase());
    const hits = [];
    for (const c of t.columns || []) {
      if (fkCols.has(String(c.name).toLowerCase())) continue;
      const w = words(c.name);
      if (w.length < 2 || w[w.length - 1] !== 'id') continue;
      const base = w.slice(0, -1).join('_');
      if (!base) continue;
      const target = uniqueLinkTarget(tablesByName, base, t);
      if (target?.primaryKey?.length !== 1) continue;
      const pkCol = findColumn(target, target.primaryKey[0]);
      if (!pkCol || !c.type || !pkCol.type) continue;
      if (c.type !== pkCol.type && normalizeType(c.type, schema.dialect) !== normalizeType(pkCol.type, schema.dialect)) continue;
      hits.push({ column: c.name, target, pk: pkCol.name });
    }
    if (!hits.length) continue;
    const name = humanName(t.name);
    const cols = hits.map((h) => h.column);
    const targets = [...new Set(hits.map((h) => h.target.name))];
    const title =
      targets.length === 1
        ? `${name} probably links to ${humanName(targets[0])} but has no foreign key`
        : `${name} has columns that look like links without foreign keys`;
    const detail = hits
      .map(
        (h) =>
          `${h.column} has the same type as the primary key of ${h.target.name} but no foreign key declares the link`
      )
      .join('; ');
    const h0 = hits[0];
    out.push(
      finding(
        'missing-foreign-key',
        'low',
        t,
        cols,
        title,
        `${detail}. Without the constraint the database cannot check the link, so rows can point at nothing.`,
        buildFix(
          context,
          t,
          cols,
          `add a foreign key to the table these columns point at, after checking that existing rows match`,
          `alter table ${t.name} add constraint ${t.name}_${h0.column}_fkey foreign key (${h0.column}) references ${h0.target.name} (${h0.pk});`
        )
      )
    );
  }
  return out;
}

// Prisma's default DateTime type on Postgres renders as timestamp(3): the
// database default, not a choice the schema made. Only an explicit @db.
// attribute (which renders as a different type text) is worth reporting.
const PRISMA_DEFAULT_TIMESTAMP = 'timestamp(3) without time zone';

function checkTimeNoZone(schema, context) {
  const hits = [];
  for (const t of schema.tables || []) {
    if (!isRealTable(t)) continue;
    const prismaSource = context.sourceKinds.get(t.file) === 'prisma';
    const cols = (t.columns || []).filter((c) => {
      const n = normalizeType(c.type, 'postgres');
      if (!(n.startsWith('timestamp') && n.includes('without time zone'))) return false;
      if (prismaSource && n === PRISMA_DEFAULT_TIMESTAMP) return false;
      return true;
    });
    if (cols.length) hits.push({ table: t, columns: cols.map((c) => c.name) });
  }
  if (!hits.length) return [];

  if (hits.length === 1) {
    const t = hits[0].table;
    const names = hits[0].columns;
    const name = humanName(t.name);
    return [
      finding(
        'time-no-zone',
        'low',
        t,
        names,
        `${name} stores times without a time zone`,
        `The column ${names.join(', ')} in ${t.name} is timestamp without time zone. A time stored without its zone shifts when a reader sits in another zone, and daylight saving changes can move it by an hour.`,
        buildFix(
          context,
          t,
          names,
          `change the timestamp columns to timestamp with time zone, deciding how existing values should be interpreted`,
          `alter table ${t.name} alter column ${names[0]} type timestamptz;`
        )
      ),
    ];
  }

  // One finding for the whole database, not one per table.
  const tables = hits.map((h) => h.table.id);
  const pairs = hits.flatMap((h) => h.columns.map((c) => `${h.table.name}.${c}`));
  const shown = pairs.slice(0, 8);
  const more = pairs.length - shown.length;
  const listText = shown.join(', ') + (more > 0 ? `, and ${more} more` : '');
  const first = hits[0].table;
  return [
    {
      id: 'time-no-zone:many:',
      check: 'time-no-zone',
      severity: 'low',
      title: `${hits.length} tables store times without a time zone`,
      detail: `The columns ${listText} are timestamp without time zone. A time stored without its zone shifts when a reader sits in another zone, and daylight saving changes can move it by an hour.`,
      table: first.id,
      tables,
      columns: [],
      file: first.file ?? null,
      line: first.line ?? null,
      fix:
        `Change the timestamp columns (${pairs.join(', ')}) to timestamp with time zone, deciding how existing values should be interpreted. ` +
        `Put the fix in a NEW migration file (never edit an existing migration). ` +
        `Example SQL: alter table ${first.name} alter column ${hits[0].columns[0]} type timestamptz;`,
    },
  ];
}

function checkUnusedTable(schema, context) {
  const usage = schema.usage || [];
  if (!usage.length) return [];

  // Like idEq, fold case but keep null and undefined distinct from strings.
  const keyOf = (id) => id == null ? id : String(id).toLowerCase();
  const used = new Set();
  for (const u of usage) used.add(keyOf(u.table));
  const references = new Map();
  for (const t of schema.tables || []) {
    for (const fk of t.foreignKeys || []) {
      const key = keyOf(fk.refTable);
      const owner = references.get(key);
      // One owner is not enough to mark its self-reference as use.
      if (owner === undefined) references.set(key, t);
      else if (owner !== t) references.set(key, null);
    }
    if (t.kind === 'view' || t.kind === 'materialized_view') {
      for (const dep of t.dependsOn || []) references.set(keyOf(dep), null);
    }
  }
  for (const f of schema.functions || []) {
    for (const dep of f.tables || []) references.set(keyOf(dep), null);
  }

  const out = [];
  for (const t of schema.tables || []) {
    if (!isRealTable(t)) continue;
    // Join tables are used through the tables they join.
    if (isJoinTable(t)) continue;
    // Tables an auth library's adapter owns are used by the library even
    // when no code reads them directly.
    if (codeHint(schema, 'authLibrary') && isAuthAdapterTable(t)) continue;
    const key = keyOf(t.id);
    if (used.has(key)) continue;
    const owner = references.get(key);
    if (owner !== undefined && owner !== t) continue;
    const name = humanName(t.name);
    out.push(
      finding(
        'unused-table',
        'low',
        t,
        [],
        `${name} is not used anywhere`,
        `No code reads or writes ${t.name}, no other table points at it and no view or function reads it, while other tables are used. It may be left over from removed work.`,
        buildFix(
          context,
          t,
          [],
          `confirm that this table is really unused and drop it`,
          `drop table ${t.name};`
        )
      )
    );
  }
  return out;
}

function checkFkTypeMismatch(schema, context) {
  const out = [];
  for (const t of schema.tables || []) {
    if (!isRealTable(t)) continue;
    const hits = [];
    for (const fk of t.foreignKeys || []) {
      const target = context.lookupTable(fk.refTable);
      if (!target || target.external) continue;
      if (!fk.columns || !fk.refColumns || fk.columns.length !== fk.refColumns.length) continue;
      for (let i = 0; i < fk.columns.length; i++) {
        const a = findColumn(t, fk.columns[i]);
        const b = findColumn(target, fk.refColumns[i]);
        if (!a || !b || !a.type || !b.type) continue;
        if (a.type === b.type || normalizeType(a.type, schema.dialect) === normalizeType(b.type, schema.dialect)) continue;
        hits.push({ column: fk.columns[i], refColumn: fk.refColumns[i], target, aType: a.type, bType: b.type });
      }
    }
    if (!hits.length) continue;
    const name = humanName(t.name);
    const cols = [...new Set(hits.map((h) => h.column))];
    const h0 = hits[0];
    out.push(
      finding(
        'fk-type-mismatch',
        'medium',
        t,
        cols,
        `Foreign key types do not match in ${name}`,
        `Column ${h0.column} in ${t.name} is ${h0.aType} but ${h0.target.name}.${h0.refColumn} is ${h0.bType}. The database can refuse the constraint or compare values of different types, which can silently miss rows.`,
        buildFix(
          context,
          t,
          cols,
          `make the foreign key columns the same type as the columns they reference`,
          `alter table ${t.name} alter column ${h0.column} type ${h0.bType};`
        )
      )
    );
  }
  return out;
}

function checkWideTable(schema, context) {
  const out = [];
  for (const t of schema.tables || []) {
    if (!isRealTable(t)) continue;
    const n = (t.columns || []).length;
    if (n <= 40) continue;
    const name = humanName(t.name);
    out.push(
      finding(
        'wide-table',
        'low',
        t,
        [],
        `${name} has ${n} columns`,
        `${t.name} has ${n} columns. Wide tables are hard to read and often mean several concerns share one table. Consider moving rarely used groups of columns into their own table.`,
        buildFix(
          context,
          t,
          [],
          `review these ${n} columns and split groups that belong together into their own tables`,
          null
        )
      )
    );
  }
  return out;
}

const CHECK_FNS = {
  'rls-off': checkRlsOff,
  'policy-open-write': checkPolicyOpenWrite,
  'policy-loose-check': checkPolicyLooseCheck,
  'policy-open-read': checkPolicyOpenRead,
  'rls-no-policy': checkRlsNoPolicy,
  'plain-password': checkPlainPassword,
  'plain-secret': checkPlainSecret,
  'definer-view': checkDefinerView,
  'definer-function': checkDefinerFunction,
  'no-primary-key': checkNoPrimaryKey,
  'fk-no-index': checkFkNoIndex,
  'unused-index': checkUnusedIndex,
  'money-float': checkMoneyFloat,
  'missing-foreign-key': checkMissingForeignKey,
  'time-no-zone': checkTimeNoZone,
  'unused-table': checkUnusedTable,
  'fk-type-mismatch': checkFkTypeMismatch,
  'wide-table': checkWideTable,
};

// ---------------------------------------------------------------------------
// public API
// ---------------------------------------------------------------------------

// More than 5 findings of the same check at medium or low become one finding
// that lists the tables. High findings are never merged.
function combineFindings(checkId, group) {
  const meta = CHECKS.find((c) => c.id === checkId);
  const name = meta ? meta.name : checkId;
  const tableIds = new Set();
  for (const f of group) {
    if (f.table) tableIds.add(f.table);
  }
  const tables = [...tableIds];
  const severity = group.some((f) => f.severity === 'medium') ? 'medium' : 'low';
  const shown = tables.slice(0, 8);
  const more = tables.length - shown.length;
  const listText = shown.join(', ') + (more > 0 ? `, and ${more} more` : '');
  const first = group[0];
  const lowerName = name.charAt(0).toLowerCase() + name.slice(1);
  return {
    id: `${checkId}:many:`,
    check: checkId,
    severity,
    title: `${tables.length} tables: ${lowerName}`,
    detail: `Tables: ${listText}. ${first.detail}`,
    table: first.table,
    tables,
    columns: [],
    file: first.file ?? null,
    line: first.line ?? null,
    fix: `${first.fix} The same applies to all the affected tables: ${tables.join(', ')}.`,
  };
}

function mergeFindings(findings) {
  const grouped = new Map();
  for (const f of findings) {
    if (!grouped.has(f.check)) grouped.set(f.check, []);
    grouped.get(f.check).push(f);
  }
  const out = [];
  for (const [checkId, group] of grouped) {
    const lowish = group.filter((f) => f.severity !== 'high');
    if (lowish.length > 5 && lowish.every((f) => f.table)) {
      for (const f of group) if (f.severity === 'high') out.push(f);
      out.push(combineFindings(checkId, lowish));
    } else {
      out.push(...group);
    }
  }
  return out;
}

export function runChecks(schema, options = {}) {
  const supabase = looksLikeSupabase(schema, options);
  const dialect = schema.dialect || 'postgres';
  let tableRefs;
  const sourceKinds = new Map();
  for (const { file, kind } of schema.sources || []) {
    if (file && !sourceKinds.has(file)) sourceKinds.set(file, kind);
  }
  const context = {
    sourceKinds,
    lookupTable: (id) => (tableRefs ??= createTableRefIndex(schema.tables || [])).find(id),
  };
  const raw = [];
  const checks = [];
  for (const c of CHECKS) {
    let note = null;
    if (!(c.dialects || []).includes(dialect)) {
      note = `Only runs on ${c.dialects.join(' or ')}; this schema is ${dialect}.`;
    } else if (c.needs === 'codeScanned' && !options.codeScanned) {
      note = 'Only runs when the project code was scanned for table usage.';
    } else if (c.needs === 'supabase' && !supabase) {
      note = 'Only runs for Supabase projects; this one does not look like Supabase.';
    }
    if (note) {
      checks.push({ id: c.id, name: c.name, ran: false, found: 0, note });
      continue;
    }
    const found = CHECK_FNS[c.id](schema, context);
    raw.push(...found);
    checks.push({ id: c.id, name: c.name, ran: true, found: found.length, note: null });
  }
  const findings = mergeFindings(raw);
  // the found counts reflect what is listed after merging
  const countByCheck = new Map();
  for (const f of findings) countByCheck.set(f.check, (countByCheck.get(f.check) || 0) + 1);
  for (const c of checks) {
    if (c.ran) c.found = countByCheck.get(c.id) || 0;
  }
  findings.sort(
    (a, b) =>
      SEV_RANK[a.severity] - SEV_RANK[b.severity] ||
      cmpStr(a.table ?? '\uffff', b.table ?? '\uffff') ||
      cmpStr(a.check, b.check) ||
      cmpStr(a.id, b.id)
  );
  return { findings, checks };
}

export function checkHealth(schema, options = {}) {
  return runChecks(schema, options).findings;
}
