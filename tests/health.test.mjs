// Tests for skills/dbplan/scripts/lib/health.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { CHECKS, runChecks, checkHealth } from '../skills/dbplan/scripts/lib/health.mjs';
import { emptySchema, finalize } from '../skills/dbplan/scripts/lib/model.mjs';
import { applySql } from '../skills/dbplan/scripts/lib/sql-schema.mjs';

const FILE = 'migrations/001_init.sql';

function schemaFrom(sql, dialect = 'postgres', sources = []) {
  const s = emptySchema(dialect);
  s.sources = sources;
  applySql(s, sql, { file: FILE, dialect });
  return finalize(s);
}

function byCheck(findings, check) {
  return findings.filter((f) => f.check === check);
}

const SUPA = { supabase: true, codeScanned: true };

test('CHECKS: shape and exact ids', () => {
  assert.equal(CHECKS.length, 18);
  assert.deepEqual(
    CHECKS.map((c) => c.id),
    [
      'rls-off', 'policy-open-write', 'policy-loose-check', 'policy-open-read', 'rls-no-policy',
      'plain-password', 'plain-secret', 'definer-view', 'definer-function',
      'no-primary-key', 'fk-no-index', 'unused-index', 'money-float',
      'missing-foreign-key', 'time-no-zone', 'unused-table', 'fk-type-mismatch',
      'wide-table',
    ]
  );
  for (const c of CHECKS) {
    assert.equal(typeof c.name, 'string');
    assert.ok(Array.isArray(c.dialects) && c.dialects.length > 0);
    assert.ok(c.needs === null || c.needs === 'codeScanned' || c.needs === 'supabase');
  }
  assert.equal(new Set(CHECKS.map((c) => c.id)).size, CHECKS.length);
});

test('runChecks: clean schema runs every check and finds nothing', () => {
  const s = schemaFrom(`
    create table orders (id integer primary key, customer_id integer);
    alter table orders enable row level security;
    create policy p on orders for select to authenticated using (true);
  `);
  const { findings, checks } = runChecks(s, SUPA);
  assert.deepEqual(findings, []);
  assert.equal(checks.length, CHECKS.length);
  for (const c of checks) {
    assert.deepEqual(c, { id: c.id, name: c.name, ran: true, found: 0, note: null });
  }
});

test('runChecks: postgres-only checks do not run on mysql', () => {
  const s = schemaFrom('create table orders (id integer primary key);', 'mysql');
  const { findings, checks } = runChecks(s, SUPA);
  assert.deepEqual(findings, []);
  const rlsOff = checks.find((c) => c.id === 'rls-off');
  assert.equal(rlsOff.ran, false);
  assert.equal(rlsOff.found, 0);
  assert.equal(rlsOff.note, 'Only runs on postgres; this schema is mysql.');
  const noPk = checks.find((c) => c.id === 'no-primary-key');
  assert.equal(noPk.ran, true);
});

test('runChecks: unused-table needs a code scan', () => {
  const s = schemaFrom('create table orders (id integer primary key);');
  const { checks } = runChecks(s, { supabase: true });
  const c = checks.find((x) => x.id === 'unused-table');
  assert.equal(c.ran, false);
  assert.equal(c.note, 'Only runs when the project code was scanned for table usage.');
});

test('runChecks: supabase checks do not run outside Supabase', () => {
  const s = schemaFrom('create table orders (id integer primary key);');
  const { findings, checks } = runChecks(s, { codeScanned: true });
  assert.deepEqual(findings, []);
  const c = checks.find((x) => x.id === 'rls-off');
  assert.equal(c.ran, false);
  assert.equal(c.note, 'Only runs for Supabase projects; this one does not look like Supabase.');
  // policies or auth references make a schema look like Supabase
  const s2 = schemaFrom(`
    create table orders (id integer primary key);
    create policy p on orders for select to anon using (true);
  `);
  assert.equal(runChecks(s2, { codeScanned: true }).checks.find((x) => x.id === 'rls-off').ran, true);
});

test('rls-off: high finding with exact fields', () => {
  const s = schemaFrom('create table orders (id integer primary key, total numeric);');
  const findings = byCheck(checkHealth(s, SUPA), 'rls-off');
  assert.equal(findings.length, 1);
  const f = findings[0];
  assert.equal(f.id, 'rls-off:orders:');
  assert.equal(f.severity, 'high');
  assert.equal(f.title, 'Anyone can read and change Orders');
  assert.equal(f.detail, "Row level security is off on orders. Anyone holding the project's public key can read and change every row through the API.");
  assert.equal(f.table, 'orders');
  assert.deepEqual(f.columns, []);
  assert.equal(f.file, FILE);
  assert.equal(f.line, 1);
  assert.ok(f.fix.includes('NEW migration'));
  assert.ok(f.fix.includes(`never edit ${FILE}`));
  assert.ok(f.fix.includes('alter table public.orders enable row level security;'));
  assert.ok(f.fix.includes('Table orders'));
});

test('rls-off: negatives', () => {
  // RLS on
  let s = schemaFrom(`
    create table orders (id integer primary key);
    alter table orders enable row level security;
    create policy p on orders for select to authenticated using (true);
  `);
  assert.deepEqual(byCheck(checkHealth(s, SUPA), 'rls-off'), []);
  // views are not checked
  s = schemaFrom(`
    create table orders (id integer primary key);
    alter table orders enable row level security;
    create view v as select id from orders;
  `);
  assert.deepEqual(byCheck(checkHealth(s, SUPA), 'rls-off'), []);
  // not in schema public
  s = schemaFrom('create table private.notes (id integer primary key);');
  assert.deepEqual(byCheck(checkHealth(s, SUPA), 'rls-off'), []);
});

test('policy-open-write: insert open to anon is low and worded as a question', () => {
  const s = schemaFrom(`
    create table orders (id integer primary key);
    alter table orders enable row level security;
    create policy p on orders for insert to anon with check (true);
  `);
  const findings = byCheck(checkHealth(s, SUPA), 'policy-open-write');
  assert.equal(findings.length, 1);
  const f = findings[0];
  assert.equal(f.id, 'policy-open-write:orders:');
  assert.equal(f.severity, 'low');
  assert.equal(f.title, 'Should anyone be able to add rows to Orders?');
  assert.ok(f.detail.includes('contact forms and waitlists'));
});

test('policy-open-write: update open to public is high', () => {
  const s = schemaFrom(`
    create table orders (id integer primary key);
    alter table orders enable row level security;
    create policy p on orders for update to public using (true);
  `);
  const f = byCheck(checkHealth(s, SUPA), 'policy-open-write')[0];
  assert.equal(f.severity, 'high');
  assert.equal(f.title, 'Anyone can change rows in Orders');
});

test('policy-open-write: delete open to authenticated is medium', () => {
  const s = schemaFrom(`
    create table orders (id integer primary key);
    alter table orders enable row level security;
    create policy p on orders for delete to authenticated using (true);
  `);
  const f = byCheck(checkHealth(s, SUPA), 'policy-open-write')[0];
  assert.equal(f.severity, 'medium');
  assert.equal(f.title, 'Anyone who signs in can delete rows from Orders');
});

test('policy-open-write: all open to public is high', () => {
  const s = schemaFrom(`
    create table orders (id integer primary key);
    alter table orders enable row level security;
    create policy p on orders for all to public using (true);
  `);
  const f = byCheck(checkHealth(s, SUPA), 'policy-open-write')[0];
  assert.equal(f.severity, 'high');
  assert.equal(f.title, 'Anyone can read and change Orders');
});

test('policy-open-write: negatives', () => {
  // a real condition
  let s = schemaFrom(`
    create table orders (id integer primary key, customer_id uuid);
    alter table orders enable row level security;
    create policy p on orders for update to public using (auth.uid() = customer_id);
  `);
  assert.deepEqual(byCheck(checkHealth(s, SUPA), 'policy-open-write'), []);
  // restrictive policies grant nothing
  s = schemaFrom(`
    create table orders (id integer primary key);
    alter table orders enable row level security;
    create policy p on orders for update to public as restrictive using (true);
  `);
  assert.deepEqual(byCheck(checkHealth(s, SUPA), 'policy-open-write'), []);
  // a named role that is not public/anon/authenticated
  s = schemaFrom(`
    create table orders (id integer primary key);
    alter table orders enable row level security;
    create policy p on orders for update to admin using (true);
  `);
  assert.deepEqual(byCheck(checkHealth(s, SUPA), 'policy-open-write'), []);
  // insert with a real check
  s = schemaFrom(`
    create table orders (id integer primary key, customer_id uuid);
    alter table orders enable row level security;
    create policy p on orders for insert to anon with check (auth.uid() = customer_id);
  `);
  assert.deepEqual(byCheck(checkHealth(s, SUPA), 'policy-open-write'), []);
});

test('policy-open-read: medium on personal columns, with negatives', () => {
  const s = schemaFrom(`
    create table customers (id integer primary key, email text, full_name text);
    alter table customers enable row level security;
    create policy p on customers for select to anon using (true);
  `);
  const findings = byCheck(checkHealth(s, SUPA), 'policy-open-read');
  assert.equal(findings.length, 1);
  const f = findings[0];
  assert.equal(f.id, 'policy-open-read:customers:email');
  assert.equal(f.severity, 'medium');
  assert.equal(f.title, 'Anyone can read personal data in Customers');
  assert.deepEqual(f.columns, ['email']);

  // no personal-looking columns
  let s2 = schemaFrom(`
    create table orders (id integer primary key, total numeric);
    alter table orders enable row level security;
    create policy p on orders for select to anon using (true);
  `);
  assert.deepEqual(byCheck(checkHealth(s2, SUPA), 'policy-open-read'), []);
  // authenticated only
  s2 = schemaFrom(`
    create table customers (id integer primary key, email text);
    alter table customers enable row level security;
    create policy p on customers for select to authenticated using (true);
  `);
  assert.deepEqual(byCheck(checkHealth(s2, SUPA), 'policy-open-read'), []);
  // a real condition
  s2 = schemaFrom(`
    create table customers (id integer primary key, email text, owner uuid);
    alter table customers enable row level security;
    create policy p on customers for select to anon using (auth.uid() = owner);
  `);
  assert.deepEqual(byCheck(checkHealth(s2, SUPA), 'policy-open-read'), []);
});

test('rls-no-policy: low finding and negatives', () => {
  const s = schemaFrom(`
    create table orders (id integer primary key);
    alter table orders enable row level security;
  `);
  const findings = byCheck(checkHealth(s, SUPA), 'rls-no-policy');
  assert.equal(findings.length, 1);
  const f = findings[0];
  assert.equal(f.id, 'rls-no-policy:orders:');
  assert.equal(f.severity, 'low');
  assert.equal(f.title, 'Nobody can read Orders through the API');
  // a policy exists
  const s2 = schemaFrom(`
    create table orders (id integer primary key);
    alter table orders enable row level security;
    create policy p on orders for select to authenticated using (true);
  `);
  assert.deepEqual(byCheck(checkHealth(s2, SUPA), 'rls-no-policy'), []);
});

test('plain-password: medium "check that", never high, code hints silence it', () => {
  const s = schemaFrom('create table users (id integer primary key, password text);');
  const findings = byCheck(checkHealth(s, SUPA), 'plain-password');
  assert.equal(findings.length, 1);
  const f = findings[0];
  assert.equal(f.id, 'plain-password:users:password');
  assert.equal(f.severity, 'medium');
  assert.deepEqual(f.columns, ['password']);
  assert.ok(f.title.startsWith('Check that'));
  assert.ok(f.detail.includes('Check that it holds a hash'));

  // the code hashes passwords: not reported at all
  const s2 = schemaFrom('create table users (id integer primary key, password text);');
  s2.codeHints = { hashesPasswords: true, authLibrary: false };
  assert.deepEqual(byCheck(checkHealth(s2, SUPA), 'plain-password'), []);

  // names that hold a hash or are not the password itself
  for (const name of ['password_hash', 'password_digest', 'password_encrypted', 'password_reset_token', 'password_updated_at', 'hash']) {
    const s3 = schemaFrom(`create table users (id integer primary key, ${name} text);`);
    assert.deepEqual(byCheck(checkHealth(s3, SUPA), 'plain-password'), [], name);
  }
  // not a text type
  const s4 = schemaFrom('create table users (id integer primary key, password integer);');
  assert.deepEqual(byCheck(checkHealth(s4, SUPA), 'plain-password'), []);
  // other spellings do fire
  for (const name of ['passwd', 'pwd']) {
    const s5 = schemaFrom(`create table users (id integer primary key, ${name} varchar(50));`);
    assert.equal(byCheck(checkHealth(s5, SUPA), 'plain-password').length, 1, name);
  }
});

test('plain-secret: medium findings and negatives', () => {
  const s = schemaFrom(`
    create table integrations (
      id integer primary key,
      api_key text,
      secret text,
      access_token text,
      refresh_token text,
      card_number text,
      cvv text,
      ssn text
    );
  `);
  const findings = byCheck(checkHealth(s, SUPA), 'plain-secret');
  assert.equal(findings.length, 1);
  const f = findings[0];
  assert.equal(f.severity, 'medium');
  assert.deepEqual(f.columns, ['api_key', 'secret', 'access_token', 'refresh_token', 'card_number', 'cvv', 'ssn']);
  assert.equal(f.title, 'Integrations has a column that looks like a secret');

  for (const name of ['api_key_hash', 'token', 'name', 'secret_encrypted', 'key']) {
    const s2 = schemaFrom(`create table t (id integer primary key, ${name} text);`);
    assert.deepEqual(byCheck(checkHealth(s2, SUPA), 'plain-secret'), [], name);
  }
  // durations, expiries, hashes and references are not the secret itself
  for (const name of ['access_token_ttl', 'refreshTokenTtl', 'token_expires_in', 'hashedClientSecret', 'accessTokenId', 'hashedRefreshToken']) {
    const s2 = schemaFrom(`create table t (id integer primary key, ${name} text);`);
    assert.deepEqual(byCheck(checkHealth(s2, SUPA), 'plain-secret'), [], name);
  }
});

test('definer-view: high when security_invoker is known to be off', () => {
  const s = schemaFrom(`
    create table orders (id integer primary key, customer_id uuid);
    alter table orders enable row level security;
    create policy p on orders for select to authenticated using (auth.uid() = customer_id);
    create view order_summary as select id from orders;
  `);
  const view = s.tables.find((t) => t.id === 'order_summary');
  view.options = { security_invoker: false }; // as read from a live database
  const findings = byCheck(checkHealth(s, SUPA), 'definer-view');
  assert.equal(findings.length, 1);
  const f = findings[0];
  assert.equal(f.id, 'definer-view:order_summary:');
  assert.equal(f.severity, 'high');
  assert.equal(f.title, 'View Order summary bypasses row level security');
  assert.ok(f.detail.includes('security_invoker'));
  assert.ok(f.fix.includes('alter view public.order_summary set (security_invoker = true);'));

  // security_invoker set: fine
  view.options = { security_invoker: true };
  assert.deepEqual(byCheck(checkHealth(s, SUPA), 'definer-view'), []);
  // unknown: skip rather than guess
  view.options = null;
  assert.deepEqual(byCheck(checkHealth(s, SUPA), 'definer-view'), []);
  // reads a table without RLS
  const s2 = schemaFrom(`
    create table orders (id integer primary key);
    create view order_summary as select id from orders;
  `);
  s2.tables.find((t) => t.id === 'order_summary').options = { security_invoker: false };
  assert.deepEqual(byCheck(checkHealth(s2, SUPA), 'definer-view'), []);
  // not in public
  const s3 = schemaFrom(`
    create table orders (id integer primary key);
    alter table orders enable row level security;
    create view private.order_summary as select id from orders;
  `);
  s3.tables.find((t) => t.id === 'private.order_summary').options = { security_invoker: false };
  assert.deepEqual(byCheck(checkHealth(s3, SUPA), 'definer-view'), []);
});

test('definer-view: code migrations that set the option are read', () => {
  const base = `
    create table orders (id integer primary key, customer_id uuid);
    alter table orders enable row level security;
    create policy p on orders for select to authenticated using (auth.uid() = customer_id);
  `;
  // explicit off in the migration: flagged
  const off = schemaFrom(`${base} create view v_off with (security_invoker=off) as select id from orders;`);
  assert.equal(byCheck(checkHealth(off, SUPA), 'definer-view').length, 1);
  // explicit on: fine
  const on = schemaFrom(`${base} create view v_on with (security_invoker=on) as select id from orders;`);
  assert.deepEqual(byCheck(checkHealth(on, SUPA), 'definer-view'), []);
  // no option written: unknown, skipped
  const none = schemaFrom(`${base} create view v_none as select id from orders;`);
  assert.deepEqual(byCheck(checkHealth(none, SUPA), 'definer-view'), []);
});

test('definer-function: medium without search_path, negatives', () => {
  const s = schemaFrom(`
    create table orders (id integer primary key);
    create function touch() returns trigger language plpgsql security definer as $$ begin return new; end $$;
    create function with_path() returns trigger language plpgsql security definer set search_path = public as $$ begin return new; end $$;
    create function plain() returns trigger language plpgsql as $$ begin return new; end $$;
  `);
  const findings = byCheck(checkHealth(s, SUPA), 'definer-function');
  assert.equal(findings.length, 1);
  const f = findings[0];
  assert.equal(f.id, 'definer-function:fn:touch:');
  assert.equal(f.severity, 'medium');
  assert.equal(f.table, null);
  assert.equal(f.title, "Function touch runs with its owner's rights");
  assert.equal(f.file, FILE);
  assert.ok(f.fix.includes('alter function touch set search_path'));
});

test('no-primary-key: medium finding and negatives', () => {
  const s = schemaFrom('create table logs (id integer, message text);');
  const findings = byCheck(checkHealth(s, SUPA), 'no-primary-key');
  assert.equal(findings.length, 1);
  const f = findings[0];
  assert.equal(f.id, 'no-primary-key:logs:');
  assert.equal(f.severity, 'medium');
  assert.equal(f.title, 'Logs has no primary key');
  assert.ok(f.fix.includes('alter table logs add primary key (id);'));

  // has a primary key
  const s2 = schemaFrom('create table logs (id integer primary key, message text);');
  assert.deepEqual(byCheck(checkHealth(s2, SUPA), 'no-primary-key'), []);
  // views are not checked
  const s3 = schemaFrom(`
    create table logs (id integer primary key, message text);
    create view v as select id from logs;
  `);
  assert.deepEqual(byCheck(checkHealth(s3, SUPA), 'no-primary-key'), []);
  // bookkeeping tables are not checked
  const s4 = schemaFrom('create table schema_migrations (version text);');
  assert.deepEqual(byCheck(checkHealth(s4, SUPA), 'no-primary-key'), []);
});

test('fk-no-index: medium finding and negatives', () => {
  const s = schemaFrom(`
    create table customers (id integer primary key);
    create table orders (id integer primary key, customer_id integer references customers(id));
  `);
  const findings = byCheck(checkHealth(s, SUPA), 'fk-no-index');
  assert.equal(findings.length, 1);
  const f = findings[0];
  assert.equal(f.id, 'fk-no-index:orders:customer_id');
  assert.equal(f.severity, 'medium');
  assert.equal(f.title, 'Foreign key in Orders has no index');
  assert.deepEqual(f.columns, ['customer_id']);
  assert.ok(f.fix.includes('create index orders_customer_id_idx on orders (customer_id);'));

  // an index on the column
  const s2 = schemaFrom(`
    create table customers (id integer primary key);
    create table orders (id integer primary key, customer_id integer references customers(id));
    create index orders_customer_idx on orders(customer_id);
  `);
  assert.deepEqual(byCheck(checkHealth(s2, SUPA), 'fk-no-index'), []);
  // an index whose leading columns cover it
  const s3 = schemaFrom(`
    create table customers (id integer primary key);
    create table orders (id integer primary key, customer_id integer references customers(id), created_at timestamp);
    create index orders_customer_created_idx on orders(customer_id, created_at);
  `);
  assert.deepEqual(byCheck(checkHealth(s3, SUPA), 'fk-no-index'), []);
  // not run on mysql
  const s4 = schemaFrom(`
    create table customers (id integer primary key);
    create table orders (id integer primary key, customer_id integer references customers(id));
  `, 'mysql');
  assert.equal(runChecks(s4, SUPA).checks.find((c) => c.id === 'fk-no-index').ran, false);
});

test('unused-index: low finding and negatives', () => {
  const s = schemaFrom(`
    create table orders (id integer primary key, customer_id integer, created_at timestamp);
    create index orders_customer_idx on orders(customer_id);
    create index orders_customer_created_idx on orders(customer_id, created_at);
  `);
  const findings = byCheck(checkHealth(s, SUPA), 'unused-index');
  assert.equal(findings.length, 1);
  const f = findings[0];
  assert.equal(f.id, 'unused-index:orders:customer_id');
  assert.equal(f.severity, 'low');
  assert.deepEqual(f.columns, ['customer_id']);
  assert.ok(f.detail.includes('orders_customer_idx'));
  assert.ok(f.fix.includes('drop index orders_customer_idx;'));

  // a single index is fine
  const s2 = schemaFrom(`
    create table orders (id integer primary key, customer_id integer);
    create index orders_customer_idx on orders(customer_id);
  `);
  assert.deepEqual(byCheck(checkHealth(s2, SUPA), 'unused-index'), []);
  // a partial index is not a duplicate
  const s3 = schemaFrom(`
    create table orders (id integer primary key, customer_id integer, total numeric);
    create index orders_customer_idx on orders(customer_id);
    create index orders_customer_partial_idx on orders(customer_id) where total > 0;
  `);
  assert.deepEqual(byCheck(checkHealth(s3, SUPA), 'unused-index'), []);
  // exact duplicates: one finding
  const s4 = schemaFrom(`
    create table orders (id integer primary key, customer_id integer);
    create index idx_a on orders(customer_id);
    create index idx_b on orders(customer_id);
  `);
  assert.equal(byCheck(checkHealth(s4, SUPA), 'unused-index').length, 1);
});

test('money-float: medium finding and negatives', () => {
  const s = schemaFrom('create table orders (id integer primary key, price float, total double precision, amount real);');
  const findings = byCheck(checkHealth(s, SUPA), 'money-float');
  assert.equal(findings.length, 1);
  const f = findings[0];
  assert.equal(f.id, 'money-float:orders:price,total,amount');
  assert.equal(f.severity, 'medium');
  assert.deepEqual(f.columns, ['price', 'total', 'amount']);
  assert.equal(f.title, 'Money in Orders is stored as a floating point number');

  // exact numeric types are fine
  const s2 = schemaFrom('create table orders (id integer primary key, price numeric(10,2), total decimal(10,2));');
  assert.deepEqual(byCheck(checkHealth(s2, SUPA), 'money-float'), []);
  // word boundaries: subtotal is not the word total
  const s3 = schemaFrom('create table orders (id integer primary key, subtotal float, price_usd integer);');
  assert.deepEqual(byCheck(checkHealth(s3, SUPA), 'money-float'), []);
});

test('missing-foreign-key: low finding and negatives', () => {
  const s = schemaFrom(`
    create table customers (id integer primary key, email text);
    create table orders (id integer primary key, customer_id integer, note text);
  `);
  const findings = byCheck(checkHealth(s, SUPA), 'missing-foreign-key');
  assert.equal(findings.length, 1);
  const f = findings[0];
  assert.equal(f.id, 'missing-foreign-key:orders:customer_id');
  assert.equal(f.severity, 'low');
  assert.equal(f.title, 'Orders probably links to Customers but has no foreign key');
  assert.deepEqual(f.columns, ['customer_id']);
  assert.ok(f.fix.includes('foreign key (customer_id) references customers (id)'));

  // a real foreign key exists
  const s2 = schemaFrom(`
    create table customers (id integer primary key);
    create table orders (id integer primary key, customer_id integer references customers(id));
  `);
  assert.deepEqual(byCheck(checkHealth(s2, SUPA), 'missing-foreign-key'), []);
  // types do not match
  const s3 = schemaFrom(`
    create table customers (id bigint primary key);
    create table orders (id integer primary key, customer_id integer);
  `);
  assert.deepEqual(byCheck(checkHealth(s3, SUPA), 'missing-foreign-key'), []);
  // ambiguous: two tables match the name
  const s4 = schemaFrom(`
    create table customer (id integer primary key);
    create table customers (id integer primary key);
    create table orders (id integer primary key, customer_id integer);
  `);
  assert.deepEqual(byCheck(checkHealth(s4, SUPA), 'missing-foreign-key'), []);
  // not an id column
  const s5 = schemaFrom(`
    create table customers (id integer primary key);
    create table orders (id integer primary key, description text);
  `);
  assert.deepEqual(byCheck(checkHealth(s5, SUPA), 'missing-foreign-key'), []);
});

test('time-no-zone: low finding and negatives', () => {
  const s = schemaFrom('create table events (id integer primary key, created_at timestamp, happened_at timestamptz);');
  const findings = byCheck(checkHealth(s, SUPA), 'time-no-zone');
  assert.equal(findings.length, 1);
  const f = findings[0];
  assert.equal(f.id, 'time-no-zone:events:created_at');
  assert.equal(f.severity, 'low');
  assert.deepEqual(f.columns, ['created_at']);
  assert.equal(f.title, 'Events stores times without a time zone');

  const s2 = schemaFrom('create table events (id integer primary key, created_at timestamptz);');
  assert.deepEqual(byCheck(checkHealth(s2, SUPA), 'time-no-zone'), []);
  // postgres only
  const s3 = schemaFrom('create table events (id integer primary key, created_at datetime);', 'mysql');
  assert.equal(runChecks(s3, SUPA).checks.find((c) => c.id === 'time-no-zone').ran, false);
});

test('unused-table: low finding and negatives', () => {
  const base = `
    create table orders (id integer primary key, customer_id integer);
    create table logs (id integer primary key, message text);
  `;
  const s = schemaFrom(base);
  s.usage = [{ table: 'orders', file: 'src/checkout.ts', line: 42, op: 'read', how: 'sql', columns: [] }];
  const findings = byCheck(checkHealth(s, SUPA), 'unused-table');
  assert.equal(findings.length, 1);
  const f = findings[0];
  assert.equal(f.id, 'unused-table:logs:');
  assert.equal(f.severity, 'low');
  assert.equal(f.title, 'Logs is not used anywhere');

  // the used table is not flagged
  assert.deepEqual(byCheck(checkHealth(s, SUPA), 'unused-table').map((x) => x.table), ['logs']);
  // no usage at all: nothing to compare against
  const s2 = schemaFrom(base);
  assert.deepEqual(byCheck(checkHealth(s2, SUPA), 'unused-table'), []);
  // pointed at by a foreign key
  const s3 = schemaFrom(`
    create table orders (id integer primary key);
    create table logs (id integer primary key, order_id integer references orders(id));
  `);
  s3.usage = [{ table: 'logs', file: 'src/a.ts', line: 1, op: 'read', how: 'sql', columns: [] }];
  assert.deepEqual(byCheck(checkHealth(s3, SUPA), 'unused-table'), []);
  // read by a view
  const s4 = schemaFrom(`
    create table orders (id integer primary key);
    create table logs (id integer primary key, message text);
    create view log_view as select id from logs;
  `);
  s4.usage = [{ table: 'orders', file: 'src/a.ts', line: 1, op: 'read', how: 'sql', columns: [] }];
  assert.deepEqual(byCheck(checkHealth(s4, SUPA), 'unused-table'), []);
  // read by a function
  const s5 = schemaFrom(`
    create table orders (id integer primary key);
    create table logs (id integer primary key, message text);
    create function read_logs() returns void language sql as $$ select * from logs $$;
  `);
  s5.usage = [{ table: 'orders', file: 'src/a.ts', line: 1, op: 'read', how: 'sql', columns: [] }];
  assert.deepEqual(byCheck(checkHealth(s5, SUPA), 'unused-table'), []);
});

test('fk-type-mismatch: medium finding and negatives', () => {
  const s = schemaFrom(`
    create table customers (id bigint primary key);
    create table orders (id integer primary key, customer_id integer references customers(id));
  `);
  const findings = byCheck(checkHealth(s, SUPA), 'fk-type-mismatch');
  assert.equal(findings.length, 1);
  const f = findings[0];
  assert.equal(f.id, 'fk-type-mismatch:orders:customer_id');
  assert.equal(f.severity, 'medium');
  assert.equal(f.title, 'Foreign key types do not match in Orders');
  assert.deepEqual(f.columns, ['customer_id']);

  // same types
  const s2 = schemaFrom(`
    create table customers (id integer primary key);
    create table orders (id integer primary key, customer_id integer references customers(id));
  `);
  assert.deepEqual(byCheck(checkHealth(s2, SUPA), 'fk-type-mismatch'), []);
  // aliases compare equal
  const s3 = schemaFrom(`
    create table customers (id integer primary key);
    create table orders (id integer primary key, customer_id int4 references customers(id));
  `);
  assert.deepEqual(byCheck(checkHealth(s3, SUPA), 'fk-type-mismatch'), []);
});

test('wide-table: low over 40 columns, not at 40', () => {
  const cols = Array.from({ length: 41 }, (_, i) => `c${i} text`).join(', ');
  const s = schemaFrom(`create table wide (id integer primary key, ${cols});`);
  const findings = byCheck(checkHealth(s, SUPA), 'wide-table');
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, 'low');
  assert.equal(findings[0].title, 'Wide has 42 columns');

  const cols40 = Array.from({ length: 39 }, (_, i) => `c${i} text`).join(', ');
  const s2 = schemaFrom(`create table wide (id integer primary key, ${cols40});`);
  assert.deepEqual(byCheck(checkHealth(s2, SUPA), 'wide-table'), []);
});

test('findings are sorted by severity then table, ids are stable', () => {
  const s = schemaFrom(`
    create table zebra (id integer primary key, password text);
    create table apple (id integer primary key);
    create table mango (id integer, note text);
  `);
  const first = checkHealth(s, SUPA);
  const second = checkHealth(s, SUPA);
  assert.deepEqual(first.map((f) => f.id), second.map((f) => f.id));
  const ranks = { high: 0, medium: 1, low: 2 };
  for (let i = 1; i < first.length; i++) {
    const a = first[i - 1];
    const b = first[i];
    assert.ok(
      ranks[a.severity] < ranks[b.severity] ||
      (ranks[a.severity] === ranks[b.severity] && String(a.table ?? '\uffff') <= String(b.table ?? '\uffff')),
      `${a.id} before ${b.id}`
    );
  }
  // exact order for this schema: high first, sorted by table then check.
  // plain-password is medium now, never high.
  assert.deepEqual(
    first.map((f) => `${f.severity}:${f.check}:${f.table}`),
    [
      'high:rls-off:apple',
      'high:rls-off:mango',
      'high:rls-off:zebra',
      'medium:no-primary-key:mango',
      'medium:plain-password:zebra',
    ]
  );
});

test('fix asks for a new migration and names table, columns, file and line', () => {
  const s = schemaFrom('create table orders (id integer primary key, price float);');
  const f = byCheck(checkHealth(s, SUPA), 'money-float')[0];
  assert.ok(f.fix.includes('Table orders'));
  assert.ok(f.fix.includes('columns: price'));
  assert.ok(f.fix.includes(FILE));
  assert.ok(f.fix.includes('line 1'));
  assert.ok(f.fix.includes('NEW migration'));
  assert.ok(!f.fix.includes('—'));
});

test('fix for Prisma sources changes the schema file and generates the migration', () => {
  const s = schemaFrom('create table orders (id integer primary key, price float);', 'postgres', [
    { file: FILE, kind: 'prisma' },
  ]);
  const f = byCheck(checkHealth(s, SUPA), 'money-float')[0];
  assert.ok(f.fix.includes('Prisma'));
  assert.ok(f.fix.includes('change the schema file and generate a NEW migration'));
  assert.ok(f.fix.includes('Never edit an existing migration'));
});

test('checkHealth returns the findings array of runChecks', () => {
  const s = schemaFrom('create table orders (id integer primary key, price float);');
  assert.deepEqual(checkHealth(s, SUPA), runChecks(s, SUPA).findings);
});

// ---------------------------------------------------------------------------
// real-world rules: auth hints, combined findings, merging
// ---------------------------------------------------------------------------

test('plain-secret: low in an auth library adapter table, medium elsewhere', () => {
  const sql = `
    create table account (id integer primary key, access_token text, refresh_token text);
    create table integrations (id integer primary key, api_key text);
  `;
  const s = schemaFrom(sql);
  s.codeHints = { hashesPasswords: true, authLibrary: true };
  const findings = byCheck(checkHealth(s, SUPA), 'plain-secret');
  assert.equal(findings.length, 2);
  const account = findings.find((f) => f.table === 'account');
  const integrations = findings.find((f) => f.table === 'integrations');
  assert.equal(account.severity, 'low');
  assert.equal(integrations.severity, 'medium');
  // without the auth library hint both are medium
  const s2 = schemaFrom(sql);
  for (const f of byCheck(checkHealth(s2, SUPA), 'plain-secret')) assert.equal(f.severity, 'medium');
});

test('definer-function: several functions become one finding naming them', () => {
  const s = schemaFrom(`
    create table orders (id integer primary key);
    create function f_one() returns trigger language plpgsql security definer as $$ begin return new; end $$;
    create function f_two() returns trigger language plpgsql security definer as $$ begin return new; end $$;
    create function f_three() returns void language plpgsql security definer as $$ begin null; end $$;
    create function f_ok() returns trigger language plpgsql security definer set search_path = public as $$ begin return new; end $$;
  `);
  const findings = byCheck(checkHealth(s, SUPA), 'definer-function');
  assert.equal(findings.length, 1);
  const f = findings[0];
  assert.equal(f.id, 'definer-function:many:');
  assert.equal(f.severity, 'medium');
  assert.equal(f.table, null);
  assert.ok(f.title.includes('f_one') && f.title.includes('f_two') && f.title.includes('f_three'));
  assert.ok(!f.title.includes('f_ok'));
  assert.ok(f.fix.includes('alter function f_one set search_path'));
  assert.ok(f.fix.includes('alter function f_three set search_path'));
});

test('time-no-zone: Prisma default timestamp(3) is skipped, explicit types are not', () => {
  const sources = [{ file: FILE, kind: 'prisma' }];
  // timestamp(3) is what Prisma renders for a plain DateTime: skipped
  const s = schemaFrom('create table events (id integer primary key, created_at timestamp(3));', 'postgres', sources);
  assert.deepEqual(byCheck(checkHealth(s, SUPA), 'time-no-zone'), []);
  // an explicit @db.Timestamp(6) renders as timestamp(6): reported
  const s2 = schemaFrom('create table events (id integer primary key, created_at timestamp(6));', 'postgres', sources);
  assert.equal(byCheck(checkHealth(s2, SUPA), 'time-no-zone').length, 1);
  // a plain SQL source is reported as before
  const s3 = schemaFrom('create table events (id integer primary key, created_at timestamp(3));');
  assert.equal(byCheck(checkHealth(s3, SUPA), 'time-no-zone').length, 1);
});

test('time-no-zone: several tables give one finding for the whole database', () => {
  const s = schemaFrom(`
    create table a (id integer primary key, happened_at timestamp);
    create table b (id integer primary key, happened_at timestamp);
    create table c (id integer primary key, happened_at timestamp);
  `);
  const findings = byCheck(checkHealth(s, SUPA), 'time-no-zone');
  assert.equal(findings.length, 1);
  const f = findings[0];
  assert.equal(f.id, 'time-no-zone:many:');
  assert.equal(f.table, 'a');
  assert.deepEqual(f.tables, ['a', 'b', 'c']);
  assert.ok(f.detail.includes('a.happened_at') && f.detail.includes('c.happened_at'));
  assert.ok(f.fix.includes('a.happened_at') && f.fix.includes('c.happened_at'));
});

test('unused-index: only real duplicates are reported', () => {
  // a partial index cannot replace a full one
  const s = schemaFrom(`
    create table orders (id integer primary key, customer_id integer, total numeric);
    create index full_idx on orders(customer_id);
    create index partial_idx on orders(customer_id) where total > 0;
  `);
  assert.deepEqual(byCheck(checkHealth(s, SUPA), 'unused-index'), []);
  // a unique index is not droppable
  const s2 = schemaFrom(`
    create table orders (id integer primary key, customer_id integer);
    create unique index uniq_idx on orders(customer_id);
    create index plain_idx on orders(customer_id);
  `);
  const f2 = byCheck(checkHealth(s2, SUPA), 'unused-index');
  assert.equal(f2.length, 1);
  assert.ok(f2[0].detail.includes('plain_idx'));
  assert.ok(!f2[0].detail.includes('uniq_idx"'));
  // a different method is not a duplicate
  const s3 = schemaFrom(`
    create table items (id integer primary key, embedding text);
    create index hnsw_idx on items using hnsw (embedding);
    create index btree_idx on items (embedding);
  `);
  assert.deepEqual(byCheck(checkHealth(s3, SUPA), 'unused-index'), []);
  // a different column order is not a duplicate
  const s4 = schemaFrom(`
    create table pairs (id integer primary key, a integer, b integer);
    create index ab_idx on pairs(a, b);
    create index ba_idx on pairs(b, a);
  `);
  assert.deepEqual(byCheck(checkHealth(s4, SUPA), 'unused-index'), []);
});

test('unused-index: more than 3 duplicates give one finding for the database', () => {
  const s = schemaFrom(`
    create table t1 (id integer, a integer, b integer, primary key (a, b));
    create table t2 (id integer, a integer, b integer, primary key (a, b));
    create table t3 (id integer, a integer, b integer, primary key (a, b));
    create table t4 (id integer, a integer, b integer, primary key (a, b));
    create index t1_a on t1(a);
    create index t2_a on t2(a);
    create index t3_a on t3(a);
    create index t4_a on t4(a);
  `);
  const findings = byCheck(checkHealth(s, SUPA), 'unused-index');
  assert.equal(findings.length, 1);
  const f = findings[0];
  assert.equal(f.id, 'unused-index:many:');
  assert.deepEqual(f.tables, ['t1', 't2', 't3', 't4']);
  assert.ok(f.fix.includes('drop index t1_a;') && f.fix.includes('drop index t4_a;'));
});

test('unused-table: join tables and auth adapter tables are not reported', () => {
  const base = `
    create table users (id integer primary key);
    create table orders (id integer primary key, user_id integer references users(id));
    create table tags (id integer primary key);
    create table order_tags (
      order_id integer not null references orders(id),
      tag_id integer not null references tags(id),
      primary key (order_id, tag_id)
    );
    create table session (id integer primary key, user_id integer references users(id));
    create table logs (id integer primary key, message text);
  `;
  const s = schemaFrom(base);
  s.usage = [{ table: 'orders', file: 'src/a.ts', line: 1, op: 'read', how: 'sql', columns: [] }];
  // the join table order_tags is skipped; without an auth library hint
  // session is reported like any other unused table
  assert.deepEqual(byCheck(checkHealth(s, SUPA), 'unused-table').map((x) => x.table).sort(), ['logs', 'session']);
  // with the auth library hint, the adapter table session is skipped too
  const s3 = schemaFrom(base);
  s3.usage = [{ table: 'orders', file: 'src/a.ts', line: 1, op: 'read', how: 'sql', columns: [] }];
  s3.codeHints = { hashesPasswords: true, authLibrary: true };
  assert.deepEqual(byCheck(checkHealth(s3, SUPA), 'unused-table').map((x) => x.table), ['logs']);
});

test('unused-table: only references from another table count as use', () => {
  const s = schemaFrom(`
    create table used (id integer primary key);
    create table lonely (id integer primary key, parent integer references lonely(id));
    create table shared (id integer primary key, parent integer references shared(id));
    create table caller (id integer primary key, other integer references shared(id));
    create table viewed (id integer primary key);
    create view report as select id from viewed;
    create table called (id integer primary key);
    create function lookup() returns integer language sql as $$ select id from called $$;
  `);
  s.usage = [{ table: 'USED' }, { table: 'CALLER' }];
  assert.deepEqual(byCheck(checkHealth(s, SUPA), 'unused-table').map((f) => f.table), ['lonely']);
});

test('missing-foreign-key: excludes the source before deciding plural ambiguity', () => {
  const s = schemaFrom(`
    create table category (id integer primary key);
    create table categories (id integer primary key);
    create table dish (id integer primary key);
    create table dishes (id integer primary key, dishes_id integer);
    create table orders (id integer primary key, dish_id integer, category_id integer);
  `);
  assert.deepEqual(byCheck(checkHealth(s, SUPA), 'missing-foreign-key').map((f) => [f.table, f.columns]), [
    ['dishes', ['dishes_id']], ['orders', ['category_id']],
  ]);
});

test('runChecks: more than 5 medium or low findings of one check become one', () => {
  const tables = Array.from({ length: 7 }, (_, i) => `create table t${i} (id integer primary key, customer_id integer references customers(id))`).join(';\n');
  const s = schemaFrom(`create table customers (id integer primary key);\n${tables};`);
  const { findings, checks } = runChecks(s, SUPA);
  const fk = findings.filter((f) => f.check === 'fk-no-index');
  assert.equal(fk.length, 1);
  const f = fk[0];
  assert.equal(f.id, 'fk-no-index:many:');
  assert.equal(f.severity, 'medium');
  assert.equal(f.table, 't0');
  assert.deepEqual(f.tables, ['t0', 't1', 't2', 't3', 't4', 't5', 't6']);
  assert.ok(f.detail.includes('t0') && f.detail.includes('t6'));
  assert.ok(f.fix.includes('t6'));
  // the checks list counts what is listed
  assert.equal(checks.find((c) => c.id === 'fk-no-index').found, 1);
  // five or fewer stay separate
  const five = Array.from({ length: 5 }, (_, i) => `create table t${i} (id integer primary key, customer_id integer references customers(id))`).join(';\n');
  const s2 = schemaFrom(`create table customers (id integer primary key);\n${five};`);
  assert.equal(runChecks(s2, SUPA).findings.filter((f) => f.check === 'fk-no-index').length, 5);
});

test('runChecks: high findings are never merged', () => {
  const tables = Array.from({ length: 7 }, (_, i) => `create table t${i} (id integer primary key)`).join(';\n');
  const s = schemaFrom(`${tables};`);
  const findings = runChecks(s, SUPA).findings.filter((f) => f.check === 'rls-off');
  assert.equal(findings.length, 7);
  for (const f of findings) assert.equal(f.severity, 'high');
});
