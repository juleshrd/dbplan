// plan.mjs — schema + notes -> plan.json, plus notes validation and area
// proposals for describe.mjs. Signatures: docs/contract.md.
// Zero dependencies, Node 18+, ES modules.

import { basename } from 'node:path';
import { findTable, findColumn, sameName } from './model.mjs';
import { isBookkeepingTable, normalizeType } from './drift.mjs';

export const DBPLAN_VERSION = '0.3.1-experimental.1';

// ---------------------------------------------------------------------------
// small text helpers
// ---------------------------------------------------------------------------

// "order_items" -> "Order items", "customerId" -> "Customer id",
// "auth.users" -> "Users".
export function humanize(name) {
  const s = String(name ?? '');
  const bare = s.includes('.') ? s.slice(s.lastIndexOf('.') + 1) : s;
  const words = bare
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_\-]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
  if (!words.length) return s;
  const first = words[0];
  return first.charAt(0).toUpperCase() + first.slice(1) + (words.length > 1 ? ' ' + words.slice(1).join(' ') : '');
}

function singularize(w) {
  if (w.length <= 3) return w;
  if (w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (/(ses|xes|zes|ches|shes)$/.test(w)) return w.slice(0, -2);
  if (w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

function pluralize(w) {
  if (/(s|x|z|ch|sh)$/.test(w)) return w + 'es';
  if (/[^aeiou]y$/.test(w)) return w.slice(0, -1) + 'ies';
  return w + 's';
}

function cap(w) {
  return w.charAt(0).toUpperCase() + w.slice(1);
}

function slugify(name) {
  return String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// First word of a table name, singularized: "order_items" and "orders" both
// give "order", so shared prefixes group together.
function prefixOf(name) {
  const s = String(name ?? '');
  const bare = s.includes('.') ? s.slice(s.lastIndexOf('.') + 1) : s;
  const first = bare.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[_\-\s]+/)[0] || '';
  return singularize(first.toLowerCase());
}

// ---------------------------------------------------------------------------
// obvious columns: build fills these with default text, so describe.mjs
// leaves them out of the worksheet
// ---------------------------------------------------------------------------

export function isObviousColumn(table, column) {
  const n = String(column.name ?? '').toLowerCase();
  if (n === 'id' || n === 'created_at' || n === 'updated_at') return true;
  if (column.primaryKey && (table.primaryKey || []).length === 1) return true;
  const fk = (table.foreignKeys || []).find(
    (f) => (f.columns || []).length === 1 && sameName(f.columns[0], column.name)
  );
  if (fk && !column.primaryKey) return true;
  return false;
}

// The default text for an obvious column, or null. `labelOf` maps table ids
// to their plain labels.
function defaultDescription(table, column, labelOf) {
  if (!isObviousColumn(table, column)) return null;
  const n = String(column.name ?? '').toLowerCase();
  if (n === 'created_at') return 'When the row was created';
  if (n === 'updated_at') return 'When the row was last updated';
  const fk = (table.foreignKeys || []).find(
    (f) => (f.columns || []).length === 1 && sameName(f.columns[0], column.name)
  );
  if (fk && !column.primaryKey) {
    const target = String(fk.refTable ?? '');
    const label = labelOf.get(target) || humanize(target.includes('.') ? target.slice(target.lastIndexOf('.') + 1) : target);
    return `References ${label}`;
  }
  return 'The row id';
}

// ---------------------------------------------------------------------------
// join tables (many-to-many)
// ---------------------------------------------------------------------------

// True when the table is a pure many-to-many join: exactly two single-column
// foreign keys to two different tables, the primary key or a unique constraint
// made of exactly those two columns, and no other telling columns (only
// created_at / updated_at may ride along).
export function isJoinTable(t) {
  if (!t || (t.kind || 'table') !== 'table' || t.external) return false;
  const fks = t.foreignKeys || [];
  if (fks.length !== 2) return false;
  if (!fks.every((f) => (f.columns || []).length === 1)) return false;
  const fkCols = fks.map((f) => String(f.columns[0]).toLowerCase()).sort();
  if (fkCols[0] === fkCols[1]) return false;
  const refs = new Set(fks.map((f) => String(f.refTable ?? '').toLowerCase()));
  if (refs.size !== 2) return false;
  const pair = (arr) => {
    const s = (arr || []).map((x) => String(x).toLowerCase()).sort();
    return s.length === 2 && s[0] === fkCols[0] && s[1] === fkCols[1];
  };
  const pkOk = pair(t.primaryKey);
  const uniqueOk = (t.uniques || []).some((u) => pair(u.columns));
  if (!pkOk && !uniqueOk) return false;
  const fkSet = new Set(fkCols);
  for (const c of t.columns || []) {
    const n = String(c.name ?? '').toLowerCase();
    if (fkSet.has(n)) continue;
    // a surrogate id and timestamps carry no meaning of their own
    if (n === 'id' || n === 'created_at' || n === 'updated_at') continue;
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// relations
// ---------------------------------------------------------------------------

function colsKey(cols) {
  return (cols || []).map((c) => String(c).toLowerCase()).sort().join(',');
}

// A foreign key is one-to-one when its columns are exactly the primary key or
// exactly one unique constraint.
function isOneToOne(t, fk) {
  const k = colsKey(fk.columns);
  if (!k) return false;
  if ((t.primaryKey || []).length && colsKey(t.primaryKey) === k) return true;
  return (t.uniques || []).some((u) => colsKey(u.columns) === k);
}

function relationLabel(notesRelations, id) {
  const v = notesRelations[id];
  if (typeof v === 'string' && v.trim()) return v.trim();
  return 'belongs to';
}

// ---------------------------------------------------------------------------
// makePlan
// ---------------------------------------------------------------------------

export function makePlan(schema, options = {}) {
  const notes = options.notes && typeof options.notes === 'object' ? options.notes : null;
  const recent = options.recent && typeof options.recent === 'object' ? options.recent : null;
  const healthInput = options.health;
  const findings = Array.isArray(healthInput)
    ? healthInput
    : (healthInput && Array.isArray(healthInput.findings) ? healthInput.findings : []);
  const checks = !Array.isArray(healthInput) && healthInput && Array.isArray(healthInput.checks)
    ? healthInput.checks
    : (Array.isArray(options.checks) ? options.checks : []);
  const drift = Array.isArray(options.drift) ? options.drift : [];
  const changes = Array.isArray(options.changes) ? options.changes : [];
  const meta = options.meta && typeof options.meta === 'object' ? options.meta : {};
  const dialect = schema.dialect || 'postgres';

  const tables = (schema.tables || []).filter((t) => t && !isBookkeepingTable(t.id ?? t.name));
  const byId = new Map(tables.map((t) => [t.id, t]));
  const lookup = (id) => byId.get(id) || findTable({ tables }, id);

  const notesTables = notes && notes.tables && typeof notes.tables === 'object' ? notes.tables : {};
  const notesRelations = notes && notes.relations && typeof notes.relations === 'object' ? notes.relations : {};

  // labels first: column defaults refer to them
  const labelOf = new Map();
  for (const t of tables) {
    const entry = notesTables[t.id];
    const name = entry && typeof entry.name === 'string' ? entry.name.trim() : '';
    labelOf.set(t.id, name || humanize(t.name));
  }

  // areas: each table in exactly one; the first area wins on duplicates
  // (validateNotes reports the problem)
  const areaOf = new Map();
  const areas = [];
  const seenAreaIds = new Set();
  for (const a of (notes && Array.isArray(notes.areas) ? notes.areas : [])) {
    if (!a || typeof a !== 'object') continue;
    const id = String(a.id ?? '').trim();
    if (!id || seenAreaIds.has(id)) continue;
    seenAreaIds.add(id);
    const list = [];
    for (const tid of Array.isArray(a.tables) ? a.tables : []) {
      const t = lookup(tid);
      if (!t || areaOf.has(t.id)) continue;
      areaOf.set(t.id, id);
      list.push(t.id);
    }
    areas.push({
      id,
      name: String(a.name ?? '').trim() || id,
      summary: typeof a.summary === 'string' ? a.summary : '',
      tables: list,
    });
  }
  const unassigned = tables.filter((t) => !areaOf.has(t.id)).map((t) => t.id);
  if (unassigned.length) {
    for (const id of unassigned) areaOf.set(id, 'other');
    const existing = areas.find((a) => a.id === 'other');
    if (existing) existing.tables.push(...unassigned);
    else areas.push({ id: 'other', name: 'Everything else', summary: '', tables: unassigned });
  }

  // relations: real foreign keys
  const relations = [];
  const fkCovered = new Map();
  for (const t of tables) {
    if (t.kind === 'view' || t.kind === 'materialized_view') continue;
    const covered = new Set();
    for (const fk of t.foreignKeys || []) {
      const fromCols = fk.columns || [];
      if (!fromCols.length) continue;
      const target = lookup(fk.refTable);
      const toId = target ? target.id : fk.refTable;
      const id = fromCols.length === 1 ? `${t.id}.${fromCols[0]}` : `${t.id}.${fromCols.join('+')}`;
      for (const c of fromCols) covered.add(String(c).toLowerCase());
      const optional = fromCols.every((c) => {
        const col = findColumn(t, c);
        return col ? col.nullable !== false : true;
      });
      relations.push({
        id,
        from: t.id,
        fromColumns: [...fromCols],
        to: toId,
        toColumns: [...(fk.refColumns || [])],
        label: relationLabel(notesRelations, id),
        kind: isOneToOne(t, fk) ? 'one-to-one' : 'many-to-one',
        optional,
        onDelete: fk.onDelete ?? null,
        inferred: false,
      });
    }
    fkCovered.set(t.id, covered);
  }

  // views read the tables they depend on
  for (const t of tables) {
    if (t.kind !== 'view' && t.kind !== 'materialized_view') continue;
    for (const dep of t.dependsOn || []) {
      const target = lookup(dep);
      const toId = target ? target.id : dep;
      if (toId === t.id) continue;
      relations.push({
        id: `${t.id}.${toId}`,
        from: t.id,
        fromColumns: [],
        to: toId,
        toColumns: [],
        label: 'reads',
        kind: 'reads',
        optional: false,
        onDelete: null,
        inferred: false,
      });
    }
  }

  // inferred relations: a "customer_id"/"customerId" column whose type matches
  // the primary key of the one table named customer/customers, with no real
  // foreign key on the column. Index internal tables by singular name once;
  // source exclusion and ambiguity are still decided for each column below.
  const tablesBySingularName = new Map();
  for (const t of tables) {
    if (t.external) continue;
    const name = singularize(String(t.name ?? '').toLowerCase());
    if (!tablesBySingularName.has(name)) tablesBySingularName.set(name, []);
    tablesBySingularName.get(name).push(t);
  }
  for (const t of tables) {
    if (t.kind === 'view' || t.kind === 'materialized_view' || t.external) continue;
    const covered = fkCovered.get(t.id) || new Set();
    for (const c of t.columns || []) {
      const cn = String(c.name ?? '');
      if (covered.has(cn.toLowerCase())) continue;
      const m = cn.match(/^(.+?)(?:_id|Id)$/);
      if (!m) continue;
      const base = singularize(m[1].toLowerCase());
      if (!base || base === 'id') continue;
      const candidates = tablesBySingularName.get(base) || [];
      let target = null;
      for (const x of candidates) {
        if (x.id === t.id) continue;
        if (target) {
          target = null;
          break;
        }
        target = x;
      }
      if (!target) continue;
      if ((target.primaryKey || []).length !== 1) continue;
      const pkCol = findColumn(target, target.primaryKey[0]);
      if (!pkCol) continue;
      const colType = normalizeType(c.type, dialect);
      if (!colType || colType !== normalizeType(pkCol.type, dialect)) continue;
      relations.push({
        id: `${t.id}.${cn}`,
        from: t.id,
        fromColumns: [cn],
        to: target.id,
        toColumns: [target.primaryKey[0]],
        label: 'belongs to',
        kind: 'many-to-one',
        optional: c.nullable !== false,
        onDelete: null,
        inferred: true,
      });
    }
  }

  // recent work per table (first mention wins)
  const recentByTable = new Map();
  for (const task of recent && Array.isArray(recent.tasks) ? recent.tasks : []) {
    for (const item of task && Array.isArray(task.items) ? task.items : []) {
      if (!item || !item.table) continue;
      const t = lookup(item.table);
      if (!t || recentByTable.has(t.id)) continue;
      recentByTable.set(t.id, {
        change: item.change === 'new' ? 'new' : 'changed',
        note: typeof item.note === 'string' ? item.note : '',
        columns: Array.isArray(item.columns) ? item.columns.map(String) : [],
      });
    }
  }

  const findingsByTable = new Map();
  function addTableFinding(id, finding) {
    const list = findingsByTable.get(id);
    if (list) list.push(finding);
    else findingsByTable.set(id, [finding]);
  }
  for (const f of findings) {
    if (!f) continue;
    // a combined finding lists every table it concerns in `tables`; `table`
    // stays the first one
    if (f.table) addTableFinding(f.table, f);
    if (f.tables?.length) {
      for (const id of new Set(f.tables)) {
        if (id && id !== f.table) addTableFinding(id, f);
      }
    }
  }

  const usageByTable = new Map();
  const usageIndexByTable = new Map();
  for (const u of schema.usage || []) {
    if (!u || !u.table) continue;
    const t = lookup(u.table);
    if (!t) continue;
    if (!usageByTable.has(t.id)) {
      usageByTable.set(t.id, []);
      usageIndexByTable.set(t.id, new Map());
    }
    const list = usageByTable.get(t.id);
    const index = usageIndexByTable.get(t.id);
    const entry = { file: u.file, line: u.line, op: u.op, how: u.how };
    const values = [entry.file, entry.line, entry.op, entry.how];
    // Map keys use SameValueZero, which matches === except for NaN. An entry
    // containing NaN could never deduplicate under the old === comparison.
    if (values.some((value) => Number.isNaN(value))) {
      list.push(entry);
      continue;
    }
    let node = index;
    let duplicate = false;
    for (let i = 0; i < values.length; i++) {
      const value = values[i];
      if (i === values.length - 1) {
        if (node.has(value)) {
          duplicate = true;
          break;
        }
        node.set(value, true);
      } else {
        let next = node.get(value);
        if (next === undefined) {
          next = new Map();
          node.set(value, next);
        }
        node = next;
      }
    }
    if (!duplicate) list.push(entry);
  }

  // plan tables
  const planTables = tables.map((t) => {
    const entry = notesTables[t.id] && typeof notesTables[t.id] === 'object' ? notesTables[t.id] : {};
    const noteCols = entry.columns && typeof entry.columns === 'object' ? entry.columns : {};
    const columns = (t.columns || []).map((c) => {
      const noteText = typeof noteCols[c.name] === 'string' ? noteCols[c.name].trim() : '';
      const fk = (t.foreignKeys || []).find((f) => (f.columns || []).some((x) => sameName(x, c.name)));
      let foreignKey = null;
      if (fk) {
        const idx = fk.columns.findIndex((x) => sameName(x, c.name));
        foreignKey = { table: fk.refTable, column: (fk.refColumns || [])[idx] ?? null };
      }
      const comment = typeof c.comment === 'string' ? c.comment.trim() : '';
      const description = noteText || comment || defaultDescription(t, c, labelOf) || null;
      return { ...c, description, foreignKey };
    });
    const noteSummary = typeof entry.summary === 'string' ? entry.summary.trim() : '';
    const comment = typeof t.comment === 'string' ? t.comment.trim() : '';
    const planTable = {
      ...t,
      columns,
      label: labelOf.get(t.id),
      summary: noteSummary || comment || '',
      area: areaOf.get(t.id),
      usedBy: usageByTable.get(t.id) || [],
      health: (findingsByTable.get(t.id) || []).map((f) => f.id),
      recent: recentByTable.get(t.id) || null,
    };
    if (isJoinTable(t)) planTable.join = true;
    return planTable;
  });

  // journeys and tour: keep only steps that point at real tables
  const journeys = [];
  for (const j of notes && Array.isArray(notes.journeys) ? notes.journeys : []) {
    if (!j || typeof j !== 'object') continue;
    const steps = [];
    for (const s of Array.isArray(j.steps) ? j.steps : []) {
      if (!s || !s.table) continue;
      const t = lookup(s.table);
      if (!t) continue;
      steps.push({
        table: t.id,
        title: typeof s.title === 'string' ? s.title : '',
        note: typeof s.note === 'string' ? s.note : '',
        action: ['read', 'write', 'delete'].includes(s.action) ? s.action : 'read',
      });
    }
    if (!steps.length) continue;
    journeys.push({
      id: String(j.id ?? ''),
      name: typeof j.name === 'string' ? j.name : '',
      summary: typeof j.summary === 'string' ? j.summary : '',
      steps,
    });
  }
  const tour = [];
  for (const s of notes && Array.isArray(notes.tour) ? notes.tour : []) {
    if (!s || !s.table) continue;
    const t = lookup(s.table);
    if (!t) continue;
    tour.push({ table: t.id, title: typeof s.title === 'string' ? s.title : '', note: typeof s.note === 'string' ? s.note : '' });
  }

  // recent tasks: keep only items that point at real tables and columns
  const recentTasks = [];
  for (const task of recent && Array.isArray(recent.tasks) ? recent.tasks : []) {
    if (!task || typeof task !== 'object') continue;
    const items = [];
    for (const item of Array.isArray(task.items) ? task.items : []) {
      if (!item || !item.table) continue;
      const t = lookup(item.table);
      if (!t) continue;
      items.push({
        table: t.id,
        change: item.change === 'new' ? 'new' : 'changed',
        note: typeof item.note === 'string' ? item.note : '',
        columns: Array.isArray(item.columns)
          ? item.columns.map(String).filter((c) => findColumn(t, c))
          : [],
      });
    }
    recentTasks.push({
      title: typeof task.title === 'string' ? task.title : '',
      request: typeof task.request === 'string' ? task.request : '',
      summary: typeof task.summary === 'string' ? task.summary : '',
      items,
    });
  }

  // coverage: a table counts when the AI wrote a summary. A column counts
  // when the AI wrote text for it or when it is an obvious column (id,
  // created_at, updated_at, a plain foreign key), because build fills those
  // with default text and describe.mjs leaves them out of the worksheet.
  let tablesDescribed = 0;
  let colsDescribed = 0;
  let colsTotal = 0;
  for (const t of tables) {
    const entry = notesTables[t.id] && typeof notesTables[t.id] === 'object' ? notesTables[t.id] : {};
    if (typeof entry.summary === 'string' && entry.summary.trim()) tablesDescribed++;
    const noteCols = entry.columns && typeof entry.columns === 'object' ? entry.columns : {};
    for (const c of t.columns || []) {
      colsTotal++;
      const noteText = typeof noteCols[c.name] === 'string' ? noteCols[c.name].trim() : '';
      if (noteText || isObviousColumn(t, c)) colsDescribed++;
    }
  }
  const coverage = {
    tables: { described: tablesDescribed, total: tables.length },
    columns: { described: colsDescribed, total: colsTotal },
  };

  // meta
  const root = typeof meta.root === 'string' ? meta.root : '';
  const notesProject = notes && notes.project && typeof notes.project === 'object' ? notes.project : {};
  const projectName =
    (typeof notesProject.name === 'string' && notesProject.name.trim()) ||
    (typeof meta.project === 'string' && meta.project.trim()) ||
    (root ? basename(root) : '') ||
    'Database';
  const planMeta = {
    project: projectName,
    summary: (typeof notesProject.summary === 'string' ? notesProject.summary : '') || (typeof meta.summary === 'string' ? meta.summary : ''),
    audience: notes && notes.audience === 'developers' ? 'developers' : 'everyone',
    dialect,
    builtAt: typeof meta.builtAt === 'string' ? meta.builtAt : new Date().toISOString(),
    engine: meta.engine ?? null,
    sources: (schema.sources || []).map((s) => ({ file: s.file, kind: s.kind })),
    live: meta.live ?? null,
    root,
    dbplanVersion: DBPLAN_VERSION,
  };

  return {
    version: 1,
    meta: planMeta,
    areas,
    tables: planTables,
    relations,
    enums: (schema.enums || []).map((e) => ({
      id: e.id,
      name: e.name,
      values: [...(e.values || [])],
      file: e.file ?? null,
      line: e.line ?? null,
    })),
    functions: (schema.functions || []).map((f) => ({ ...f })),
    journeys,
    tour,
    health: findings,
    checks,
    drift,
    recent: { tasks: recentTasks },
    changes,
    warnings: (schema.warnings || []).map((w) => ({
      file: w.file ?? null,
      line: w.line ?? null,
      message: String(w.message ?? ''),
    })),
    coverage,
  };
}

// ---------------------------------------------------------------------------
// validateNotes: problems in notes.json / recent.json. Errors (✗) are
// structural mistakes, warnings (!) are references to things that do not
// exist. Nothing here stops a build.
// ---------------------------------------------------------------------------

function levenshtein(a, b) {
  const s = String(a).toLowerCase();
  const t = String(b).toLowerCase();
  const m = s.length;
  const n = t.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (s[i - 1] === t[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}

// The closest candidate within a small edit distance, or null.
export function didYouMean(name, candidates) {
  const s = String(name ?? '');
  if (!s) return null;
  let best = null;
  let bestD = Infinity;
  for (const c of candidates) {
    const d = levenshtein(s, String(c));
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  const limit = Math.max(2, Math.floor(s.length / 3));
  return bestD <= limit ? best : null;
}

function suggest(name, candidates) {
  const d = didYouMean(name, candidates);
  return d ? `; did you mean "${d}"?` : '';
}

export function validateNotes(schema, notes, recent) {
  const problems = [];
  const err = (message) => problems.push({ level: 'error', message });
  const warn = (message) => problems.push({ level: 'warning', message });
  const tables = (schema.tables || []).filter((t) => t && !isBookkeepingTable(t.id ?? t.name));
  const byId = new Map(tables.map((t) => [t.id, t]));
  const lookup = (id) => byId.get(id) || findTable({ tables }, id);
  const tableIds = tables.map((t) => t.id);

  if (notes && typeof notes === 'object') {
    const notesTables = notes.tables && typeof notes.tables === 'object' ? notes.tables : {};
    for (const [id, entry] of Object.entries(notesTables)) {
      const t = lookup(id);
      if (!t) {
        warn(`notes.json: table "${id}" is not in the schema${suggest(id, tableIds)}`);
        continue;
      }
      if (!entry || typeof entry !== 'object') continue;
      if (typeof entry.name === 'string' && !entry.name.trim()) {
        warn(`notes.json: table "${t.id}" has an empty name.`);
      }
      const cols = entry.columns && typeof entry.columns === 'object' ? entry.columns : {};
      const colNames = (t.columns || []).map((c) => c.name);
      for (const cn of Object.keys(cols)) {
        if (!findColumn(t, cn)) {
          warn(`notes.json: "${t.id}" has no column "${cn}"${suggest(cn, colNames)}`);
        }
      }
    }

    const notesRelations = notes.relations && typeof notes.relations === 'object' ? notes.relations : {};
    for (const key of Object.keys(notesRelations)) {
      const dot = String(key).indexOf('.');
      const tid = dot >= 0 ? String(key).slice(0, dot) : String(key);
      const cn = dot >= 0 ? String(key).slice(dot + 1) : '';
      const t = lookup(tid);
      if (!t) {
        warn(`notes.json: relation "${key}" mentions table "${tid}" which is not in the schema${suggest(tid, tableIds)}`);
        continue;
      }
      if (cn && !findColumn(t, cn)) {
        warn(`notes.json: relation "${key}" mentions column "${cn}" which "${t.id}" does not have${suggest(cn, (t.columns || []).map((c) => c.name))}`);
      }
    }

    const areas = Array.isArray(notes.areas) ? notes.areas : [];
    const seenIds = new Map();
    const areaOfTable = new Map();
    for (const a of areas) {
      if (!a || typeof a !== 'object') continue;
      const id = String(a.id ?? '').trim();
      if (!id) {
        err('notes.json: an area has no id.');
        continue;
      }
      if (seenIds.has(id)) {
        err(`notes.json: two areas have the id "${id}".`);
      } else {
        seenIds.set(id, a);
      }
      if (typeof a.name !== 'string' || !a.name.trim()) {
        err(`notes.json: area "${id}" has no name.`);
      }
      for (const tid of Array.isArray(a.tables) ? a.tables : []) {
        const t = lookup(tid);
        if (!t) {
          warn(`notes.json: area "${id}" lists table "${tid}" which is not in the schema${suggest(tid, tableIds)}`);
          continue;
        }
        if (areaOfTable.has(t.id)) {
          err(`notes.json: table "${t.id}" is in two areas: "${areaOfTable.get(t.id)}" and "${id}".`);
        } else {
          areaOfTable.set(t.id, id);
        }
      }
    }

    for (const j of Array.isArray(notes.journeys) ? notes.journeys : []) {
      if (!j || typeof j !== 'object') continue;
      const jname = String(j.id ?? j.name ?? '?');
      for (const s of Array.isArray(j.steps) ? j.steps : []) {
        if (!s || typeof s !== 'object') continue;
        if (!s.table) {
          err(`notes.json: journey "${jname}" has a step with no table.`);
          continue;
        }
        const t = lookup(s.table);
        if (!t) {
          warn(`notes.json: journey "${jname}" has a step for table "${s.table}" which is not in the schema${suggest(s.table, tableIds)}`);
          continue;
        }
        if (s.action !== undefined && !['read', 'write', 'delete'].includes(s.action)) {
          warn(`notes.json: journey "${jname}" step on "${t.id}" has action "${s.action}"; use read, write or delete.`);
        }
      }
    }

    for (const s of Array.isArray(notes.tour) ? notes.tour : []) {
      if (!s || typeof s !== 'object' || !s.table) continue;
      if (!lookup(s.table)) {
        warn(`notes.json: the tour mentions table "${s.table}" which is not in the schema${suggest(s.table, tableIds)}`);
      }
    }
  }

  if (recent && typeof recent === 'object') {
    for (const task of Array.isArray(recent.tasks) ? recent.tasks : []) {
      if (!task || typeof task !== 'object') continue;
      const tname = String(task.title ?? '?');
      for (const item of Array.isArray(task.items) ? task.items : []) {
        if (!item || typeof item !== 'object' || !item.table) continue;
        const t = lookup(item.table);
        if (!t) {
          warn(`recent.json: task "${tname}" mentions table "${item.table}" which is not in the schema${suggest(item.table, tableIds)}`);
          continue;
        }
        for (const cn of Array.isArray(item.columns) ? item.columns : []) {
          if (!findColumn(t, cn)) {
            warn(`recent.json: task "${tname}" mentions column "${cn}" which "${t.id}" does not have${suggest(cn, (t.columns || []).map((c) => c.name))}`);
          }
        }
      }
    }
  }

  return problems;
}

// ---------------------------------------------------------------------------
// proposeAreas: a first grouping for a new notes.json. Tables are grouped by
// shared name prefixes and by foreign key closeness; tables that share
// neither go to "Everything else". If foreign keys glue most of the schema
// into one giant group, prefixes alone are used so the proposal stays
// editable.
// ---------------------------------------------------------------------------

export function proposeAreas(schema) {
  const tables = (schema.tables || []).filter(
    (t) => t && !t.external && (t.kind || 'table') === 'table' && !isBookkeepingTable(t.id ?? t.name)
  );
  const n = tables.length;
  if (!n) return [];
  const index = new Map(tables.map((t, i) => [t.id, i]));

  const prefixGroups = new Map();
  tables.forEach((t, i) => {
    const p = prefixOf(t.name);
    if (!p || p.length < 3) return;
    if (!prefixGroups.has(p)) prefixGroups.set(p, []);
    prefixGroups.get(p).push(i);
  });

  const fkEdges = [];
  for (const t of tables) {
    const i = index.get(t.id);
    for (const fk of t.foreignKeys || []) {
      const target = findTable(schema, fk.refTable);
      if (!target || target.external) continue;
      const j = index.get(target.id);
      if (j === undefined || j === i) continue;
      fkEdges.push([i, j]);
    }
  }

  const components = (useFk) => {
    const parent = tables.map((_, i) => i);
    const find = (i) => {
      while (parent[i] !== i) {
        parent[i] = parent[parent[i]];
        i = parent[i];
      }
      return i;
    };
    const union = (a, b) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[ra] = rb;
    };
    for (const idxs of prefixGroups.values()) {
      if (idxs.length > 1) for (let k = 1; k < idxs.length; k++) union(idxs[0], idxs[k]);
    }
    if (useFk) for (const [a, b] of fkEdges) union(a, b);
    const comps = new Map();
    tables.forEach((t, i) => {
      const r = find(i);
      if (!comps.has(r)) comps.set(r, []);
      comps.get(r).push(i);
    });
    return [...comps.values()];
  };

  let groups = components(true);
  const biggest = Math.max(...groups.map((g) => g.length));
  if (biggest > Math.max(6, Math.ceil(n * 0.6))) {
    groups = components(false);
  }

  const areas = [];
  const others = [];
  for (const g of groups) {
    if (g.length === 1) {
      others.push(tables[g[0]].id);
      continue;
    }
    const counts = new Map();
    for (const i of g) {
      const p = prefixOf(tables[i].name);
      if (p) counts.set(p, (counts.get(p) || 0) + 1);
    }
    const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    let name;
    if (sorted.length === 0) name = humanize(tables[g[0]].name);
    else if (sorted.length === 1) name = cap(pluralize(sorted[0][0]));
    else name = `${cap(pluralize(sorted[0][0]))} and ${pluralize(sorted[1][0])}`;
    areas.push({ id: '', name, summary: '', tables: g.map((i) => tables[i].id), first: Math.min(...g) });
  }
  areas.sort((a, b) => a.first - b.first);
  if (others.length) {
    areas.push({ id: 'other', name: 'Everything else', summary: '', tables: others, first: n });
  }

  const used = new Set();
  for (const a of areas) {
    let id = a.id || slugify(a.name) || 'area';
    if (used.has(id)) {
      let k = 2;
      while (used.has(`${id}-${k}`)) k++;
      id = `${id}-${k}`;
    }
    used.add(id);
    a.id = id;
    delete a.first;
  }
  return areas;
}
