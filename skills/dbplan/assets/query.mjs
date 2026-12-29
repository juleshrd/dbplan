#!/usr/bin/env node
// dbplan query: look things up in the plan.json beside this file, from a
// terminal or from an AI that can run commands. Runs alone, no imports from
// the skill: build.mjs copies this file into the project as dbplan/query.mjs.
//
//   node dbplan/query.mjs overview
//   node dbplan/query.mjs table orders
//   node dbplan/query.mjs find refund
//   node dbplan/query.mjs path orders customers
//   node dbplan/query.mjs impact orders
//   node dbplan/query.mjs file src/checkout.ts
//   node dbplan/query.mjs health
//   any command takes --json anywhere in the arguments.

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLAN_PATH = join(HERE, 'plan.json');

/* ---------------------------------------------------------------- helpers */

export function humanize(name) {
  const s = String(name).replace(/^.*\./, '').replace(/[_-]+/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function labelOf(t) {
  return t.label || humanize(t.name);
}

export function realName(t) {
  const schema = t.schema;
  return schema && schema !== 'public' && schema !== 'main' && schema !== 'dbo'
    ? schema + '.' + t.name
    : t.name;
}

export function lev(a, b) {
  a = String(a); b = String(b);
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}

function kindWord(t) {
  if (t.kind === 'view') return 'View';
  if (t.kind === 'materialized_view') return 'Materialized view';
  return 'Table';
}

function plural(n, one, many) {
  return n + ' ' + (n === 1 ? one : (many || one + 's'));
}

function sevCount(findings) {
  const c = { high: 0, medium: 0, low: 0 };
  for (const f of findings) if (c[f.severity] != null) c[f.severity]++;
  return c;
}

/* ---------------------------------------------------------------- plan */

export function loadPlan(path = PLAN_PATH) {
  let raw;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (e) {
    return { error: 'plan.json is missing beside query.mjs. Run node dbplan/build.mjs first.' };
  }
  try {
    const plan = JSON.parse(raw);
    if (!plan || !Array.isArray(plan.tables)) throw new Error('bad shape');
    // skip what is broken instead of throwing on it later
    plan.tables = plan.tables.filter(t => t && typeof t === 'object' && t.id && t.name);
    plan.relations = (plan.relations || []).filter(r => r && r.from && r.to);
    plan.areas = (plan.areas || []).filter(a => a && a.id);
    plan.health = (plan.health || []).filter(f => f && f.id);
    return { plan };
  } catch (e) {
    return { error: 'plan.json beside query.mjs could not be read. Run node dbplan/build.mjs again.' };
  }
}

/* Resolves a written word to a table: id, real name or plain label,
   case-insensitive. Returns { table } or { suggestions }. */
export function resolveTable(plan, word) {
  const w = String(word).trim().toLowerCase();
  if (!w) return { suggestions: [] };
  const tables = (plan.tables || []).filter(t => t && t.id && t.name);
  const exact = tables.filter(t =>
    t.id.toLowerCase() === w ||
    t.name.toLowerCase() === w ||
    realName(t).toLowerCase() === w ||
    labelOf(t).toLowerCase() === w);
  if (exact.length) {
    return { table: exact.find(t => t.id.toLowerCase() === w) || exact[0] };
  }
  // one word may still be the unqualified name of a schema table
  const byName = tables.filter(t => t.name.toLowerCase() === w);
  if (byName.length === 1) return { table: byName[0] };
  const scored = [];
  for (const t of tables) {
    for (const cand of [t.id, t.name, realName(t), labelOf(t)]) {
      const d = lev(w, cand.toLowerCase());
      if (d <= Math.max(2, Math.floor(w.length / 3))) scored.push({ t, d });
    }
  }
  scored.sort((a, b) => a.d - b.d);
  const seen = new Set();
  const suggestions = [];
  for (const s of scored) {
    if (seen.has(s.t.id)) continue;
    seen.add(s.t.id);
    suggestions.push(s.t.id);
    if (suggestions.length >= 3) break;
  }
  return { suggestions };
}

function notFound(kind, word, suggestions) {
  let msg = 'No ' + kind + ' matches "' + word + '".';
  if (suggestions && suggestions.length) msg += ' Did you mean: ' + suggestions.join(', ') + '?';
  return msg;
}

/* ---------------------------------------------------------------- overview */

export function cmdOverview(plan) {
  const meta = plan.meta || {};
  const tables = plan.tables || [];
  const views = tables.filter(t => t.kind === 'view' || t.kind === 'materialized_view').length;
  const external = tables.filter(t => t.external).length;
  const areas = plan.areas || [];
  const relations = plan.relations || [];
  const findings = plan.health || [];
  const sev = sevCount(findings);
  const byId = new Map(tables.map(t => [t.id, t]));

  const lines = [];
  lines.push(meta.project || 'This project');
  if (meta.summary) lines.push(meta.summary);
  lines.push('');
  const counts = [];
  counts.push(plural(tables.length, 'table'));
  if (views) counts.push(plural(views, 'view'));
  if (external) counts.push(external + ' external');
  counts.push(plural(areas.length, 'area'));
  counts.push(plural(relations.length, 'relation'));
  let line = counts.join(', ') + '.';
  if (meta.dialect) line += ' Dialect: ' + meta.dialect + '.';
  if (meta.builtAt) line += ' Built ' + meta.builtAt + '.';
  lines.push(line);
  if (meta.live && meta.live.readAt) lines.push('Live database read ' + meta.live.readAt + '.');

  if (areas.length) {
    lines.push('');
    lines.push('Areas:');
    for (const a of areas) {
      const labels = (a.tables || []).map(id => byId.get(id)).filter(Boolean).map(labelOf);
      lines.push('- ' + a.name + ' (' + (a.tables || []).length + '): ' + labels.join(', '));
      if (a.summary) lines.push('  ' + a.summary);
    }
  }

  lines.push('');
  if (findings.length) {
    lines.push('Health: ' + plural(findings.length, 'issue') +
      ' (' + sev.high + ' high, ' + sev.medium + ' medium, ' + sev.low + ' low).' +
      ' See: node dbplan/query.mjs health');
  } else {
    lines.push('Health: no issues found.');
  }
  if ((plan.drift || []).length) lines.push('Drift: ' + plural(plan.drift.length, 'difference') + ' from the live database.');
  if (plan.coverage) {
    lines.push('Described: ' + plan.coverage.tables.described + ' of ' + plan.coverage.tables.total +
      ' tables, ' + plan.coverage.columns.described + ' of ' + plan.coverage.columns.total + ' columns.');
  }
  const tasks = (plan.recent && plan.recent.tasks) || [];
  if (tasks.length) lines.push('Recent work: ' + plural(tasks.length, 'task') + ' since the last map.');

  const json = {
    project: meta.project || null,
    summary: meta.summary || null,
    audience: meta.audience || null,
    dialect: meta.dialect || null,
    builtAt: meta.builtAt || null,
    counts: {
      tables: tables.length, views, external,
      areas: areas.length, relations: relations.length,
      enums: (plan.enums || []).length, functions: (plan.functions || []).length,
    },
    areas: areas.map(a => ({ id: a.id, name: a.name, summary: a.summary || null, tables: a.tables || [] })),
    health: { total: findings.length, high: sev.high, medium: sev.medium, low: sev.low },
    drift: (plan.drift || []).length,
    warnings: (plan.warnings || []).length,
    coverage: plan.coverage || null,
    recentTasks: tasks.length,
  };
  return { text: lines.join('\n'), json };
}

/* ---------------------------------------------------------------- table */

export function cmdTable(plan, word) {
  const res = resolveTable(plan, word);
  if (!res.table) return { error: notFound('table', word, res.suggestions), code: 1 };
  const t = res.table;
  const tables = plan.tables || [];
  const byId = new Map(tables.map(x => [x.id, x]));
  const relations = (plan.relations || []).filter(r => r.kind !== 'reads');
  const out = relations.filter(r => r.from === t.id);
  const inn = relations.filter(r => r.to === t.id);
  const readsOut = (plan.relations || []).filter(r => r.kind === 'reads' && r.from === t.id);
  const readViews = (plan.relations || []).filter(r => r.kind === 'reads' && r.to === t.id);
  const findings = (plan.health || []).filter(f => f.table === t.id);
  const area = (plan.areas || []).find(a => (a.tables || []).includes(t.id));

  const lines = [];
  lines.push(labelOf(t) + ' (' + t.id + ')');
  if (t.summary) lines.push(t.summary);
  const bits = [];
  let first = kindWord(t);
  if (t.external) first += ' (external, kept outside this project)';
  if (t.file) first += ' defined in ' + t.file + (t.line ? ':' + t.line : '');
  bits.push(first);
  if (area) bits.push('area ' + area.name);
  if (t.stats && t.stats.rows != null) bits.push('about ' + t.stats.rows + ' rows');
  lines.push(bits.join(' · '));
  if (t.comment && t.comment !== t.summary) lines.push('Comment in the schema: ' + t.comment);

  const cols = t.columns || [];
  if (cols.length) {
    lines.push('');
    lines.push('Columns (' + cols.length + '):');
    for (const c of cols) {
      const flags = [];
      if (c.primaryKey) flags.push('primary key');
      if (c.foreignKey) flags.push('references ' + c.foreignKey.table + '.' + c.foreignKey.column);
      if (!c.nullable && !c.primaryKey) flags.push('required');
      if (c.unique && !c.primaryKey) flags.push('unique');
      if (c.generated) flags.push('generated');
      if (c.enum) flags.push('enum ' + c.enum);
      if (c.default != null) flags.push('default ' + c.default);
      let line = '  ' + c.name + ': ' + c.type;
      if (flags.length) line += ', ' + flags.join(', ');
      const desc = c.description || c.comment;
      if (desc) line += ' - ' + desc;
      lines.push(line);
    }
  }

  if (out.length) {
    lines.push('');
    lines.push('Points at:');
    for (const r of out) {
      const target = byId.get(r.to);
      let line = '  ' + (r.fromColumns || []).join(', ') + ' -> ' + r.to + (r.toColumns && r.toColumns.length ? '.' + r.toColumns.join(', ') : '');
      line += ' (' + labelOf(target || { name: r.to }) + ')';
      if (r.label) line += ' - ' + r.label;
      const extra = [r.kind, r.optional ? 'optional' : null, r.onDelete ? 'on delete ' + r.onDelete : null, r.inferred ? 'inferred' : null].filter(Boolean);
      if (extra.length) line += ' [' + extra.join(', ') + ']';
      lines.push(line);
    }
  }
  if (inn.length) {
    lines.push('');
    lines.push('Pointed at by:');
    for (const r of inn) {
      const source = byId.get(r.from);
      let line = '  ' + r.from + (r.fromColumns && r.fromColumns.length ? '.' + r.fromColumns.join(', ') : '') +
        ' (' + labelOf(source || { name: r.from }) + ')';
      if (r.label) line += ' - ' + r.label;
      lines.push(line);
    }
  }
  if (readViews.length) {
    lines.push('');
    lines.push('Read by views: ' + readViews.map(r => {
      const v = byId.get(r.from);
      return labelOf(v || { name: r.from }) + ' (' + r.from + ')';
    }).join(', '));
  }
  if (readsOut.length) {
    lines.push('');
    lines.push('Reads: ' + readsOut.map(r => {
      const target = byId.get(r.to);
      return labelOf(target || { name: r.to }) + ' (' + r.to + ')';
    }).join(', '));
  }

  const extras = [];
  if ((t.indexes || []).length) {
    extras.push('Indexes: ' + t.indexes.map(i =>
      (i.name || '(unnamed)') + ' (' + i.columns.join(', ') + ')' + (i.unique ? ' unique' : '')).join(', '));
  }
  if ((t.uniques || []).length) {
    extras.push('Unique: ' + t.uniques.map(u => '(' + u.columns.join(', ') + ')').join(', '));
  }
  if ((t.checks || []).length) {
    extras.push('Checks: ' + t.checks.map(c => (c.name ? c.name + ': ' : '') + c.expression).join('; '));
  }
  if (t.rls && t.rls.enabled) {
    const pols = (t.policies || []).map(p => p.name + ' (' + p.command + ')');
    extras.push('Row security: on' + (pols.length ? '. Policies: ' + pols.join(', ') : '. No policies'));
  } else if (t.rls) {
    extras.push('Row security: off');
  }
  if ((t.triggers || []).length) {
    extras.push('Triggers: ' + t.triggers.map(tr =>
      tr.name + ' (' + tr.timing + ' ' + (tr.events || []).join(', ') + ') calls ' + tr.function).join('; '));
  }
  if (t.definition) extras.push('Definition: ' + t.definition.replace(/\s+/g, ' ').trim());
  if (extras.length) {
    lines.push('');
    for (const e of extras) lines.push(e);
  }

  if ((t.usedBy || []).length) {
    lines.push('');
    lines.push('Used by:');
    const byFile = new Map();
    for (const u of t.usedBy) {
      if (!byFile.has(u.file)) byFile.set(u.file, []);
      byFile.get(u.file).push(u.op + ' line ' + u.line);
    }
    for (const [file, ops] of byFile) lines.push('  ' + file + ': ' + ops.join(', '));
  }
  if (findings.length) {
    lines.push('');
    lines.push('Health: ' + plural(findings.length, 'issue') + ':');
    for (const f of findings) {
      lines.push('  [' + f.severity + '] ' + f.title + ' (' + f.check + ')' +
        (f.file ? ' - ' + f.file + (f.line ? ':' + f.line : '') : ''));
    }
  }
  if (t.recent) {
    lines.push('');
    lines.push('Recent: ' + t.recent.change + (t.recent.note ? ' - ' + t.recent.note : ''));
  }

  const json = {
    table: t,
    area: area ? { id: area.id, name: area.name } : null,
    relationsOut: out,
    relationsIn: inn,
    reads: readsOut.map(r => r.to),
    readByViews: readViews.map(r => r.from),
    findings,
  };
  return { text: lines.join('\n'), json };
}

/* ---------------------------------------------------------------- find */

function findItems(plan) {
  const items = [];
  const tables = (plan.tables || []).filter(t => t && t.id && t.name);
  for (const t of tables) {
    items.push({
      kind: 'table', id: t.id, label: labelOf(t), table: t.id,
      fields: [
        { text: labelOf(t), weight: 100, tag: 'label' },
        { text: t.id, weight: 90, tag: 'name' },
        { text: realName(t), weight: 90, tag: 'name' },
        { text: t.summary || '', weight: 30, tag: 'summary' },
        { text: t.comment || '', weight: 25, tag: 'comment' },
      ],
      note: t.summary || t.comment || '',
    });
    for (const c of (t.columns || [])) {
      items.push({
        kind: 'column', id: t.id + '.' + c.name, label: c.name, table: t.id,
        fields: [
          { text: c.name, weight: 80, tag: 'column' },
          { text: c.description || c.comment || '', weight: 25, tag: 'description' },
        ],
        note: (c.description || c.comment || '') + '',
        parent: labelOf(t),
      });
    }
  }
  const files = new Map();
  const addFile = (f, tableId) => {
    if (!f) return;
    if (!files.has(f)) files.set(f, new Set());
    if (tableId) files.get(f).add(tableId);
  };
  for (const t of tables) {
    addFile(t.file, t.id);
    for (const u of (t.usedBy || [])) addFile(u.file, t.id);
    for (const p of (t.policies || [])) addFile(p.file, t.id);
  }
  for (const s of ((plan.meta || {}).sources || [])) addFile(s.file, null);
  for (const f of (plan.functions || [])) addFile(f.file, null);
  const byId = new Map(tables.map(t => [t.id, t]));
  for (const [f, tset] of files) {
    const labels = Array.from(tset).map(id => byId.get(id)).filter(Boolean).map(labelOf);
    items.push({
      kind: 'file', id: f, label: f,
      fields: [{ text: f, weight: 70, tag: 'file' }],
      note: labels.length ? 'touches ' + labels.join(', ') : 'schema source',
    });
  }
  return items;
}

export function rankFind(plan, words) {
  const ws = String(words).toLowerCase().split(/\s+/).filter(Boolean);
  if (!ws.length) return [];
  const scored = [];
  for (const item of findItems(plan)) {
    let score = 0;
    let bestTag = null;
    let bestWeight = -1;
    let all = true;
    for (const w of ws) {
      let wordBest = 0;
      let wordTag = null;
      for (const f of item.fields) {
        const text = f.text.toLowerCase();
        if (!text) continue;
        let weight = 0;
        if (text === w) weight = f.weight;
        else if (text.startsWith(w)) weight = Math.round(f.weight * 0.7);
        else if (text.includes(w)) weight = Math.round(f.weight * 0.5);
        if (weight > wordBest) { wordBest = weight; wordTag = f.tag; }
      }
      if (!wordBest) { all = false; break; }
      score += wordBest;
      if (wordBest > bestWeight) { bestWeight = wordBest; bestTag = wordTag; }
    }
    if (!all) continue;
    scored.push({ item, score, tag: bestTag });
  }
  const kindOrder = { table: 0, column: 1, file: 2 };
  scored.sort((a, b) =>
    b.score - a.score ||
    kindOrder[a.item.kind] - kindOrder[b.item.kind] ||
    a.item.label.localeCompare(b.item.label));
  return scored.slice(0, 15);
}

export function cmdFind(plan, words) {
  const ranked = rankFind(plan, words);
  if (!ranked.length) return { text: 'No matches for "' + words + '".', code: 1 };
  const lines = [plural(ranked.length, 'match', 'matches') + ' for "' + words + '":'];
  for (const r of ranked) {
    const it = r.item;
    let line = '- ' + it.label;
    if (it.kind === 'table') line += ' (' + it.id + ') - table';
    else if (it.kind === 'column') line += ' - column in ' + it.parent + ' (' + it.table + ')';
    else line += ' - file';
    if (it.note) line += '. ' + it.note;
    line += ' [' + r.tag + ']';
    lines.push(line);
  }
  const json = ranked.map(r => ({
    kind: r.item.kind, id: r.item.id, label: r.item.label,
    table: r.item.table || null, score: r.score, match: r.tag, note: r.item.note || null,
  }));
  return { text: lines.join('\n'), json };
}

/* ---------------------------------------------------------------- path */

export function shortestPath(plan, aId, bId) {
  const relations = (plan.relations || []).filter(r => r && r.from && r.to);
  const adj = new Map();
  const push = (k, v) => { if (!adj.has(k)) adj.set(k, []); adj.get(k).push(v); };
  for (const r of relations) {
    push(r.from, { to: r.to, rel: r });
    push(r.to, { to: r.from, rel: r });
  }
  if (aId === bId) return { chain: [aId], steps: [] };
  const prev = new Map([[aId, null]]);
  const queue = [aId];
  while (queue.length) {
    const cur = queue.shift();
    if (cur === bId) break;
    for (const edge of (adj.get(cur) || [])) {
      if (prev.has(edge.to)) continue;
      prev.set(edge.to, { from: cur, rel: edge.rel });
      queue.push(edge.to);
    }
  }
  if (!prev.has(bId)) return { chain: null, steps: [] };
  const chain = [];
  const steps = [];
  let cur = bId;
  while (cur !== aId) {
    chain.unshift(cur);
    const p = prev.get(cur);
    steps.unshift({ from: p.from, to: cur, relation: p.rel });
    cur = p.from;
  }
  chain.unshift(aId);
  return { chain, steps };
}

export function cmdPath(plan, wordA, wordB) {
  const ra = resolveTable(plan, wordA);
  if (!ra.table) return { error: notFound('table', wordA, ra.suggestions), code: 1 };
  const rb = resolveTable(plan, wordB);
  if (!rb.table) return { error: notFound('table', wordB, rb.suggestions), code: 1 };
  const a = ra.table, b = rb.table;
  const byId = new Map((plan.tables || []).map(t => [t.id, t]));
  const lab = id => labelOf(byId.get(id) || { name: id });
  if (a.id === b.id) {
    return {
      text: 'Both names point at ' + labelOf(a) + ' (' + a.id + ').',
      json: { from: a.id, to: b.id, found: true, chain: [a.id], steps: [] },
    };
  }
  const res = shortestPath(plan, a.id, b.id);
  if (!res.chain) {
    return {
      text: 'No chain of relations connects ' + labelOf(a) + ' (' + a.id + ') and ' + labelOf(b) + ' (' + b.id + ').',
      json: { from: a.id, to: b.id, found: false, chain: null, steps: [] },
      code: 1,
    };
  }
  const lines = [];
  lines.push('Shortest chain from ' + labelOf(a) + ' (' + a.id + ') to ' + labelOf(b) + ' (' + b.id + '):');
  lines.push('  ' + res.chain.map(id => lab(id)).join(' -> '));
  res.steps.forEach((s, i) => {
    const r = s.relation;
    let line = '  ' + (i + 1) + '. ' + s.from + (r.fromColumns && r.fromColumns.length ? '.' + r.fromColumns.join(',') : '') +
      ' -> ' + s.to + (r.toColumns && r.toColumns.length ? '.' + r.toColumns.join(',') : '');
    if (r.label && r.label !== 'reads') line += ': ' + r.label;
    if (r.kind === 'reads') line += ' (view reads)';
    lines.push(line);
  });
  const json = {
    from: a.id, to: b.id, found: true, chain: res.chain,
    steps: res.steps.map(s => ({
      from: s.from, to: s.to, relation: s.relation.id,
      label: s.relation.label || null, kind: s.relation.kind,
    })),
  };
  return { text: lines.join('\n'), json };
}

/* ---------------------------------------------------------------- impact */

export function cmdImpact(plan, word) {
  const res = resolveTable(plan, word);
  if (!res.table) return { error: notFound('table', word, res.suggestions), code: 1 };
  const t = res.table;
  const tables = plan.tables || [];
  const byId = new Map(tables.map(x => [x.id, x]));
  const lab = id => labelOf(byId.get(id) || { name: id });
  const relations = plan.relations || [];
  const pointedAtBy = relations.filter(r => r.to === t.id && r.kind !== 'reads');
  const pointsAt = relations.filter(r => r.from === t.id && r.kind !== 'reads');
  const readsOut = relations.filter(r => r.kind === 'reads' && r.from === t.id).map(r => r.to);
  const views = relations.filter(r => r.kind === 'reads' && r.to === t.id).map(r => r.from);
  const functions = (plan.functions || []).filter(f => (f.tables || []).includes(t.id)).map(f => f.id);
  const files = [];
  const seenFiles = new Set();
  for (const u of (t.usedBy || [])) {
    if (!seenFiles.has(u.file)) { seenFiles.add(u.file); files.push(u.file); }
  }

  const lines = ['Changing ' + labelOf(t) + ' (' + t.id + ') would touch:'];
  if (pointedAtBy.length) {
    lines.push('- Pointed at by: ' + pointedAtBy.map(r =>
      lab(r.from) + ' (' + r.from + (r.fromColumns && r.fromColumns.length ? '.' + r.fromColumns.join(',') : '') + ')').join(', '));
  }
  if (pointsAt.length) {
    lines.push('- Points at: ' + pointsAt.map(r =>
      lab(r.to) + ' (' + (r.fromColumns || []).join(',') + ')').join(', '));
  }
  if (views.length) lines.push('- Read by views: ' + views.map(id => lab(id) + ' (' + id + ')').join(', '));
  if (readsOut.length) lines.push('- Reads: ' + readsOut.map(id => lab(id) + ' (' + id + ')').join(', '));
  if (functions.length) lines.push('- Used by functions: ' + functions.join(', '));
  if (files.length) lines.push('- Files that touch it: ' + files.join(', '));
  if (!pointedAtBy.length && !pointsAt.length && !views.length && !readsOut.length && !functions.length && !files.length) {
    lines.push('- Nothing: no relation, view, function or file touches it.');
  }
  const json = {
    table: t.id,
    pointedAtBy: pointedAtBy.map(r => ({ table: r.from, via: r.fromColumns || [], relation: r.id })),
    pointsAt: pointsAt.map(r => ({ table: r.to, via: r.fromColumns || [], relation: r.id })),
    views, reads: readsOut, functions, files,
  };
  return { text: lines.join('\n'), json };
}

/* ---------------------------------------------------------------- file */

function normPath(p) {
  return String(p).replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
}

export function knownFiles(plan) {
  const files = new Set();
  for (const t of (plan.tables || [])) {
    if (t.file) files.add(t.file);
    for (const u of (t.usedBy || [])) files.add(u.file);
    for (const p of (t.policies || [])) if (p.file) files.add(p.file);
  }
  for (const s of ((plan.meta || {}).sources || [])) if (s.file) files.add(s.file);
  for (const f of (plan.functions || [])) if (f.file) files.add(f.file);
  for (const w of (plan.warnings || [])) if (w.file) files.add(w.file);
  return Array.from(files).sort();
}

export function cmdFile(plan, word) {
  const want = normPath(word);
  const files = knownFiles(plan);
  const match = files.filter(f => f === want || f.endsWith('/' + want) || want.endsWith('/' + f));
  if (!match.length) {
    const scored = files.map(f => ({ f, d: lev(want.toLowerCase(), f.toLowerCase()) }))
      .filter(x => x.d <= Math.max(2, Math.floor(want.length / 3)))
      .sort((a, b) => a.d - b.d).slice(0, 3).map(x => x.f);
    return { error: notFound('file', word, scored), code: 1 };
  }
  const file = match[0];
  const byId = new Map((plan.tables || []).map(t => [t.id, t]));
  const touches = [];
  const defines = [];
  const functions = [];
  for (const t of (plan.tables || [])) {
    if (t.file === file) defines.push(t.id);
    for (const u of (t.usedBy || [])) {
      if (u.file === file) touches.push({ id: t.id, label: labelOf(t), op: u.op, line: u.line, how: u.how || null });
    }
  }
  for (const f of (plan.functions || [])) if (f.file === file) functions.push(f.id);
  touches.sort((a, b) => a.line - b.line || a.id.localeCompare(b.id));

  const lines = [];
  if (touches.length) {
    lines.push(file + ' touches ' + plural(touches.length, 'table') + ':');
    for (const u of touches) lines.push('- ' + u.label + ' (' + u.id + '): ' + u.op + ' line ' + u.line);
  }
  if (defines.length) {
    if (lines.length) lines.push('');
    lines.push('Defined in this file: ' + defines.map(id => labelOf(byId.get(id)) + ' (' + id + ')').join(', '));
  }
  if (functions.length) {
    if (lines.length) lines.push('');
    lines.push('Functions defined here: ' + functions.join(', '));
  }
  if (!lines.length) lines.push('Nothing in the map links to ' + file + '.');
  const json = { file, tables: touches, defines, functions };
  return { text: lines.join('\n'), json };
}

/* ---------------------------------------------------------------- health */

export function cmdHealth(plan) {
  const findings = plan.health || [];
  const drift = plan.drift || [];
  const warnings = plan.warnings || [];
  const sev = sevCount(findings);
  const byId = new Map((plan.tables || []).map(t => [t.id, t]));
  const lines = [];
  if (findings.length) {
    lines.push('Health: ' + plural(findings.length, 'issue') +
      ' (' + sev.high + ' high, ' + sev.medium + ' medium, ' + sev.low + ' low)');
    for (const sevName of ['high', 'medium', 'low']) {
      const group = findings.filter(f => f.severity === sevName);
      if (!group.length) continue;
      lines.push('');
      lines.push(sevName.charAt(0).toUpperCase() + sevName.slice(1) + ':');
      for (const f of group) {
        const t = f.table ? byId.get(f.table) : null;
        let line = '- ';
        if (t) line += labelOf(t) + ': ';
        line += f.title + ' [' + f.check + ']';
        if (f.file) line += ' - ' + f.file + (f.line ? ':' + f.line : '');
        lines.push(line);
      }
    }
  } else {
    lines.push('Health: no issues found.');
  }
  if (drift.length) {
    lines.push('');
    lines.push('Drift: ' + plural(drift.length, 'difference') + ' from the live database:');
    for (const d of drift) {
      const t = d.table ? byId.get(d.table) : null;
      lines.push('- ' + (t ? labelOf(t) + ': ' : '') + d.title);
    }
  }
  if (warnings.length) {
    lines.push('');
    lines.push('Warnings: ' + plural(warnings.length, 'warning'));
    for (const w of warnings) lines.push('- ' + (w.file || '') + (w.line ? ':' + w.line : '') + ': ' + w.message);
  }
  const json = {
    counts: { total: findings.length, high: sev.high, medium: sev.medium, low: sev.low },
    findings, drift, warnings,
  };
  return { text: lines.join('\n'), json };
}

/* ---------------------------------------------------------------- main */

const USAGE = [
  'Usage: node dbplan/query.mjs <command> [args] [--json]',
  '',
  'Commands:',
  '  overview            the project at a glance',
  '  table <name>        everything about one table (id, name or label)',
  '  find <words>        search labels, summaries, columns and files, ranked',
  '  path <a> <b>        shortest chain of relations between two tables',
  '  impact <table>      what a change to a table would touch',
  '  file <path>         the tables a file touches',
  '  health              issues, drift and warnings',
  '',
  'Table names can be ids (orders), real names (auth.users) or labels (Customer orders).',
].join('\n');

export function runCommand(plan, argv) {
  const args = argv.filter(a => a !== '--json');
  const wantJson = argv.includes('--json');
  const cmd = args[0];
  let res;
  switch (cmd) {
    case 'overview': res = cmdOverview(plan); break;
    case 'table':
      if (!args[1]) return { error: 'Usage: node dbplan/query.mjs table <name>', code: 1 };
      res = cmdTable(plan, args.slice(1).join(' '));
      break;
    case 'find':
      if (!args[1]) return { error: 'Usage: node dbplan/query.mjs find <words>', code: 1 };
      res = cmdFind(plan, args.slice(1).join(' '));
      break;
    case 'path':
      if (!args[1] || !args[2]) return { error: 'Usage: node dbplan/query.mjs path <a> <b>', code: 1 };
      res = cmdPath(plan, args[1], args[2]);
      break;
    case 'impact':
      if (!args[1]) return { error: 'Usage: node dbplan/query.mjs impact <table>', code: 1 };
      res = cmdImpact(plan, args.slice(1).join(' '));
      break;
    case 'file':
      if (!args[1]) return { error: 'Usage: node dbplan/query.mjs file <path>', code: 1 };
      res = cmdFile(plan, args.slice(1).join(' '));
      break;
    case 'health': res = cmdHealth(plan); break;
    default:
      return { error: cmd ? 'Unknown command "' + cmd + '".\n\n' + USAGE : USAGE, code: 1 };
  }
  if (res.error) return res;
  return { out: wantJson ? JSON.stringify(res.json, null, 2) : res.text, code: res.code || 0 };
}

function main() {
  const loaded = loadPlan();
  if (loaded.error) {
    process.stderr.write(loaded.error + '\n');
    process.exit(1);
  }
  const res = runCommand(loaded.plan, process.argv.slice(2));
  if (res.error) {
    process.stderr.write(res.error + '\n');
    process.exit(res.code || 1);
  }
  process.stdout.write(res.out + '\n');
  process.exit(res.code || 0);
}

const invokedDirectly = process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1]);

if (invokedDirectly) main();
