#!/usr/bin/env node
// describe.mjs — create or update dbplan/notes.json and write the worksheet
// dbplan/.cache/worksheet.md with everything needed to describe the tables
// that still have no summary. --guide prints the two reference files and
// stops: no schema needed, nothing written.
//
// Usage: node describe.mjs [root] [--guide] [--help]

import { existsSync, readFileSync, realpathSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findColumn } from './lib/model.mjs';
import { isBookkeepingTable } from './lib/drift.mjs';
import { humanize, isObviousColumn, proposeAreas } from './lib/plan.mjs';
import { quotePath, resolveRoot } from './scan.mjs';

const SCRIPT_DIR = dirname(realpathSync(fileURLToPath(import.meta.url)));

const HELP = `Usage: node describe.mjs [root] [--guide] [--help]

Creates dbplan/notes.json (with proposed areas) when it is missing, adds empty
entries for tables and columns that are not described yet, keeps everything
already written, and drops entries for removed tables. Writes
dbplan/.cache/worksheet.md with the facts needed to describe each table that
still has no summary.

Options:
  root     project folder (default: the current folder)
  --guide  print the writing guide and the notes format (the same text as the
           files in references/), then stop. Needs no schema and writes nothing.
  --help   show this help
`;

// ---------------------------------------------------------------------------
// secret masking for code lines shown in the worksheet
// ---------------------------------------------------------------------------

export function maskSecrets(text) {
  let s = String(text ?? '');
  s = s.replace(/(postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^\s'"`)\]]+/gi, '***');
  s = s.replace(/Bearer\s+[A-Za-z0-9._~+/-]+/g, 'Bearer ***');
  s = s.replace(/\b(password|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credentials?|authorization)(\s*[:=]\s*)(["']?)(?!Bearer\b)[^\s,"')\]}]+/gi, '$1$2$3***');
  return s;
}

const lineCache = new Map();

function readCodeLine(root, file, line) {
  if (!file || !line) return '';
  let lines = lineCache.get(file);
  if (!lines) {
    try {
      const st = statSync(join(root, file));
      if (!st.isFile() || st.size > 1024 * 1024) return '';
      lines = readFileSync(join(root, file), 'utf-8').split('\n');
    } catch {
      return '';
    }
    lineCache.set(file, lines);
  }
  const text = (lines[line - 1] || '').trim();
  if (!text) return '';
  const capped = text.length > 200 ? text.slice(0, 200) + '...' : text;
  return maskSecrets(capped);
}

// ---------------------------------------------------------------------------
// notes.json update (pure: exported for tests)
// ---------------------------------------------------------------------------

export function updateNotes(schema, notes, rootName) {
  const tables = (schema.tables || []).filter((t) => t && !isBookkeepingTable(t.id ?? t.name));
  const byId = new Map(tables.map((t) => [t.id, t]));
  const created = !notes || typeof notes !== 'object';
  const out = created ? {} : JSON.parse(JSON.stringify(notes));
  const previousTableIds = new Set(created ? [] : Object.keys(out.tables && typeof out.tables === 'object' ? out.tables : {}));

  if (!out.project || typeof out.project !== 'object') out.project = {};
  if (typeof out.project.name !== 'string' || !out.project.name.trim()) out.project.name = rootName;
  if (typeof out.project.summary !== 'string') out.project.summary = '';
  if (out.audience !== 'developers' && out.audience !== 'everyone') out.audience = 'everyone';
  if (!out.tables || typeof out.tables !== 'object') out.tables = {};
  if (!out.relations || typeof out.relations !== 'object') out.relations = {};
  if (!Array.isArray(out.journeys)) out.journeys = [];
  if (!Array.isArray(out.tour)) out.tour = [];
  if (!Array.isArray(out.areas)) out.areas = [];

  const addedTables = [];
  const addedColumns = [];
  const droppedTables = [];
  const droppedColumns = [];

  for (const id of Object.keys(out.tables)) {
    if (!byId.has(id)) {
      droppedTables.push(id);
      delete out.tables[id];
    }
  }

  for (const t of tables) {
    let entry = out.tables[t.id];
    if (!entry || typeof entry !== 'object') {
      entry = {};
      out.tables[t.id] = entry;
      addedTables.push(t.id);
    }
    if (typeof entry.name !== 'string') entry.name = humanize(t.name);
    if (typeof entry.summary !== 'string') entry.summary = '';
    if (!entry.columns || typeof entry.columns !== 'object') entry.columns = {};
    for (const c of t.columns || []) {
      if (!(c.name in entry.columns)) {
        entry.columns[c.name] = '';
        addedColumns.push(`${t.id}.${c.name}`);
      }
    }
    for (const cn of Object.keys(entry.columns)) {
      if (!findColumn(t, cn)) {
        droppedColumns.push(`${t.id}.${cn}`);
        delete entry.columns[cn];
      }
    }
  }

  // areas: drop removed tables, then place only genuinely new tables into the
  // proposed areas (tables the AI deliberately left unassigned stay out)
  for (const a of out.areas) {
    if (!a || typeof a !== 'object') continue;
    if (!Array.isArray(a.tables)) a.tables = [];
    a.tables = a.tables.filter((id) => byId.has(id));
  }
  const assigned = new Set();
  for (const a of out.areas) for (const id of a.tables || []) assigned.add(id);
  for (const p of proposeAreas(schema)) {
    const fresh = p.tables.filter((id) => byId.has(id) && !assigned.has(id) && !previousTableIds.has(id));
    if (!fresh.length) continue;
    const existing = out.areas.find((a) => a && a.id === p.id);
    if (existing) {
      existing.tables = [...(existing.tables || []), ...fresh];
    } else {
      out.areas.push({ id: p.id, name: p.name, summary: '', tables: fresh });
    }
    for (const id of fresh) assigned.add(id);
  }

  return { notes: out, created, addedTables, addedColumns, droppedTables, droppedColumns };
}

// ---------------------------------------------------------------------------
// worksheet
// ---------------------------------------------------------------------------

export function buildWorksheet(schema, notes, root) {
  const tables = (schema.tables || []).filter((t) => t && !isBookkeepingTable(t.id ?? t.name));
  const notesTables = notes.tables && typeof notes.tables === 'object' ? notes.tables : {};
  const lines = [];
  lines.push('# Worksheet: tables still to describe');
  lines.push('');
  lines.push('Write the text into dbplan/notes.json. Columns like id, created_at,');
  lines.push('updated_at and plain foreign keys already get default text at build');
  lines.push('time, so they are left out below.');
  lines.push('');

  const todo = tables.filter((t) => {
    const e = notesTables[t.id];
    return !e || !String((e && e.summary) || '').trim();
  });

  if (!todo.length) {
    lines.push('Every table has a summary. Nothing left to describe.');
  }

  for (const t of todo) {
    const e = notesTables[t.id] && typeof notesTables[t.id] === 'object' ? notesTables[t.id] : {};
    const noteCols = e.columns && typeof e.columns === 'object' ? e.columns : {};
    lines.push(`## ${t.id}${t.external ? ' (external table, referenced but not defined here)' : ''}`);
    lines.push('');
    lines.push(`Label in notes: "${typeof e.name === 'string' && e.name.trim() ? e.name : humanize(t.name)}". Summary: still empty.`);
    if (t.comment) lines.push(`SQL comment: ${t.comment}`);
    const cols = (t.columns || []).filter(
      (c) => !isObviousColumn(t, c) && !String(noteCols[c.name] || '').trim()
    );
    if (cols.length) {
      lines.push('Columns to describe:');
      for (const c of cols) {
        const flags = [];
        if (c.primaryKey) flags.push('primary key');
        if (c.nullable === false) flags.push('not null');
        if (c.unique) flags.push('unique');
        if (c.enum) {
          const en = (schema.enums || []).find((x) => x.id === c.enum);
          flags.push(`enum ${c.enum}${en ? `: ${(en.values || []).join(', ')}` : ''}`);
        }
        if (c.default) flags.push(`default ${c.default}`);
        if (c.generated) flags.push('generated');
        lines.push(
          `  - ${c.name}: ${c.type}${flags.length ? ` (${flags.join(', ')})` : ''}${c.comment ? `, comment: ${c.comment}` : ''}`
        );
      }
    }
    const obvious = (t.columns || []).filter((c) => isObviousColumn(t, c)).map((c) => c.name);
    if (obvious.length) lines.push(`Already described by default: ${obvious.join(', ')}`);
    const outLinks = (t.foreignKeys || []).map(
      (fk) => `${(fk.columns || []).join(', ')} → ${fk.refTable}.${(fk.refColumns || []).join(', ')}`
    );
    if (outLinks.length) lines.push(`Links out: ${outLinks.join('; ')}`);
    const inLinks = [];
    for (const o of tables) {
      for (const fk of o.foreignKeys || []) {
        if (fk.refTable === t.id) inLinks.push(`${o.id}.${(fk.columns || []).join(', ')}`);
      }
    }
    if (inLinks.length) lines.push(`Links in: ${inLinks.join('; ')}`);
    if ((t.checks || []).length) lines.push(`Checks: ${t.checks.map((c) => c.expression).join('; ')}`);
    if ((t.policies || []).length) {
      lines.push(`Policies: ${t.policies.map((p) => `${p.name} (${p.command}${p.using ? `, using ${p.using}` : ''})`).join('; ')}`);
    }
    const uses = (schema.usage || []).filter((u) => u.table === t.id).slice(0, 3);
    if (uses.length) {
      lines.push('Used in code:');
      for (const u of uses) {
        const code = readCodeLine(root, u.file, u.line);
        lines.push(`  - ${u.file}:${u.line} (${u.op}, ${u.how})${code ? `: ${code}` : ''}`);
      }
    }
    lines.push('');
  }

  // compact list of undescribed columns in tables that do have a summary
  const rest = [];
  for (const t of tables) {
    const e = notesTables[t.id];
    if (!e || !String(e.summary || '').trim()) continue;
    const noteCols = e.columns && typeof e.columns === 'object' ? e.columns : {};
    const missing = (t.columns || [])
      .filter((c) => !isObviousColumn(t, c) && !String(noteCols[c.name] || '').trim())
      .map((c) => c.name);
    if (missing.length) rest.push(`  - ${t.id}: ${missing.join(', ')}`);
  }
  if (rest.length) {
    lines.push('Columns still to describe in tables that have a summary:');
    lines.push(...rest);
    lines.push('');
  }

  // Short example of the three shapes that are easy to guess wrong, using this
  // project's own table ids. JSON.stringify keeps hostile names valid JSON.
  const first = tables[0];
  if (first) {
    const q = (s) => JSON.stringify(String(s));
    const fkOwner = tables.find((t) => (t.foreignKeys || []).length > 0) || null;
    const fk = fkOwner ? fkOwner.foreignKeys[0] : null;
    lines.push('## Example shapes');
    lines.push('');
    lines.push(
      "A relation label, a journey step and a tour stop as they go in dbplan/notes.json, with this project's own table ids:"
    );
    lines.push('');
    if (fk) {
      const key = `${fkOwner.id}.${(fk.columns || []).join('+')}`;
      lines.push(`- Relation label: "relations": { ${q(key)}: "belongs to" }`);
    } else {
      lines.push('- Relation label: "relations": { "table.column": "belongs to" } (this schema has no foreign keys)');
    }
    const stepTable = fkOwner || first;
    lines.push(
      `- Journey step: { "table": ${q(stepTable.id)}, "title": "What happens at this step", "note": "One short sentence.", "action": "write" }`
    );
    lines.push(`- Tour stop: { "table": ${q(first.id)}, "title": "Start here", "note": "One short sentence." }`);
    lines.push('');
  }
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function readJsonFile(path, label) {
  let text;
  try {
    text = readFileSync(path, 'utf-8');
  } catch {
    throw new Error(`Cannot read ${label}.`);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`${label} is not valid JSON: ${e.message}`);
  }
}

// Writes notes and the worksheet from the supplied in-memory schema and
// returns the same feedback as the standalone command.
export function runDescribe(root, schema) {
  const notesPath = join(root, 'dbplan', 'notes.json');
  const existed = existsSync(notesPath);
  const notes = existed ? readJsonFile(notesPath, 'dbplan/notes.json') : null;

  const result = updateNotes(schema, notes, basename(root));
  mkdirSync(join(root, 'dbplan', '.cache'), { recursive: true });
  writeFileSync(notesPath, JSON.stringify(result.notes, null, 2) + '\n');
  const worksheet = buildWorksheet(schema, result.notes, root);
  writeFileSync(join(root, 'dbplan', '.cache', 'worksheet.md'), worksheet);

  const out = [];
  if (result.created) {
    out.push(`notes.json: created with ${result.notes.areas.length} proposed area${result.notes.areas.length === 1 ? '' : 's'}, ${result.addedTables.length} tables.`);
  } else {
    const parts = ['kept everything you wrote'];
    if (result.addedTables.length) parts.push(`added ${result.addedTables.length} table${result.addedTables.length === 1 ? '' : 's'}`);
    if (result.addedColumns.length) parts.push(`${result.addedColumns.length} column${result.addedColumns.length === 1 ? '' : 's'}`);
    let line = `notes.json: ${parts.join(', ')}`;
    if (result.droppedTables.length) line += `; dropped removed table${result.droppedTables.length === 1 ? '' : 's'} ${result.droppedTables.join(', ')}`;
    if (result.droppedColumns.length) line += `; dropped ${result.droppedColumns.length} column entr${result.droppedColumns.length === 1 ? 'y' : 'ies'} for removed columns`;
    out.push(line + '.');
  }
  const remaining = (schema.tables || []).filter((t) => {
    const e = result.notes.tables[t.id];
    return t && !isBookkeepingTable(t.id ?? t.name) && (!e || !String(e.summary || '').trim());
  }).length;
  out.push(`Worksheet: dbplan/.cache/worksheet.md (${remaining} table${remaining === 1 ? '' : 's'} still to describe)`);
  out.push('NEXT:');
  out.push('  - Fill in the summaries and column text in dbplan/notes.json (facts are in dbplan/.cache/worksheet.md)');
  out.push(`  - Then build the map: node ${quotePath(join(SCRIPT_DIR, 'build.mjs'))} ${quotePath(root)}`);
  return out.join('\n') + '\n';
}

async function main() {
  const argv = process.argv.slice(2);
  let rootArg = null;
  let guide = false;
  for (const a of argv) {
    if (a === '--help' || a === '-h') {
      process.stdout.write(HELP);
      return;
    }
    if (a === '--guide') {
      guide = true;
      continue;
    }
    if (a.startsWith('-')) throw new Error(`Unknown option ${a}. Run with --help.`);
    if (rootArg !== null) throw new Error(`Unexpected argument "${a}": only one root folder is allowed.`);
    rootArg = a;
  }
  if (guide) {
    // Print the two reference files and nothing else. No schema is needed and
    // nothing is written, so this works even when reading the plugin folder
    // directly is not allowed.
    const refDir = join(SCRIPT_DIR, '..', 'references');
    process.stdout.write(
      readFileSync(join(refDir, 'writing-guide.md'), 'utf-8') +
        readFileSync(join(refDir, 'notes-format.md'), 'utf-8')
    );
    return;
  }
  const root = resolveRoot(rootArg);
  const schemaPath = join(root, 'dbplan', '.cache', 'schema.json');
  if (!existsSync(schemaPath)) {
    throw new Error(`No schema yet. Run scan first: node ${quotePath(join(SCRIPT_DIR, 'scan.mjs'))} ${quotePath(root)}`);
  }
  const schema = readJsonFile(schemaPath, 'dbplan/.cache/schema.json');
  process.stdout.write(runDescribe(root, schema));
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
