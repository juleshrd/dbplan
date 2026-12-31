// Conservative, in-memory migration preview.
// Only the statement forms below are applied to a clone. Other SQL is skipped
// with a warning, so the result never claims to describe the whole draft.
//
// previewMigration(schema, sql) -> { changes, warnings, partial }
// No SQL is executed and the input schema is never mutated.

import { applySql } from './sql-schema.mjs';
import { diffSchemas } from './changes.mjs';
import { splitStatements } from './sql-tokens.mjs';
import { findColumn, findTable, idEq, tableId } from './model.mjs';

const SKIPPED_MESSAGE = 'Skipped unsupported or ambiguous DDL; its effects are not included.';

const PARSER_MESSAGE = 'The SQL parser could not fully read this statement; its effects may be incomplete.';
const DROP_DEPENDENCY_MESSAGE = 'The database may reject this DROP because the target has dependencies; dependent effects are not modeled.';

// These words end a type or default. Anything beyond NULL/NOT NULL and
// DEFAULT is rejected by validColumnDefinition.
const CONSTRAINT_WORDS = new Set([
  'primary', 'not', 'null', 'default', 'references', 'unique', 'check',
  'collate', 'constraint', 'generated', 'auto_increment', 'autoincrement',
  'comment', 'on', 'key', 'as', 'storage', 'column_format', 'exclude',
  'fulltext', 'spatial', 'index', 'partition', 'period', 'using',
]);

const CONSTRAINT_ACTIONS = new Set([
  'constraint', 'primary', 'foreign', 'unique', 'check', 'exclude', 'key',
  'index', 'fulltext', 'spatial', 'partition', 'period',
]);

// Multiword types are limited to common forms. Numeric modifiers must follow
// the complete type name and are accepted only for names and varying types.
const TYPE_PHRASES = new Set([
  'double precision',
  'character varying', 'char varying', 'bit varying', 'binary varying',
  'timestamp with time zone', 'timestamp without time zone',
  'time with time zone', 'time without time zone',
  'int unsigned', 'integer unsigned', 'bigint unsigned',
  'smallint unsigned', 'tinyint unsigned',
]);
const MODIFIABLE_TYPE_PHRASES = new Set([
  'character varying', 'char varying', 'bit varying', 'binary varying',
]);
const SCALAR_WORDS = new Set([
  'null', 'true', 'false', 'current_date', 'current_time', 'current_timestamp',
]);

function word(token) {
  return token && token.type === 'word' ? token.value.toLowerCase() : null;
}

function isWord(token, value) {
  return word(token) === value;
}

function isPunct(token, value) {
  return !!token && token.type === 'punct' && token.value === value;
}

function isName(token) {
  return !!token && (token.type === 'word' || token.type === 'quoted');
}

// Return the token after IF [NOT] EXISTS, or -1 for a malformed clause.
function afterIfExists(tokens, at, allowNot = false) {
  if (!isWord(tokens[at], 'if')) return at;
  let i = at + 1;
  if (allowNot) {
    if (!isWord(tokens[i], 'not')) return -1;
    i++;
  } else if (isWord(tokens[i], 'not')) {
    return -1;
  }
  if (!isWord(tokens[i], 'exists')) return -1;
  return i + 1;
}

// Read one identifier, optionally schema-qualified. Three-part names and
// trailing dots are deliberately outside the preview's recognized grammar.
function readIdentifier(tokens, at) {
  if (!isName(tokens[at])) return null;
  const first = tokens[at++].value;
  if (!isPunct(tokens[at], '.')) return { next: at, name: first, schema: null };
  if (!isName(tokens[at + 1])) return null;
  const second = tokens[at + 1].value;
  const next = at + 2;
  if (isPunct(tokens[next], '.')) return null;
  return { next, name: second, schema: first };
}

function readColumnName(tokens, at) {
  return isName(tokens[at]) ? { next: at + 1, name: tokens[at].value } : null;
}

// A comma at the top level means multiple actions or tables. Commas inside a
// type modifier or a default function call are fine.
function oneAction(tokens, at) {
  let depth = 0;
  for (let i = at; i < tokens.length; i++) {
    const token = tokens[i];
    if (isPunct(token, '(') || isPunct(token, '[')) depth++;
    else if (isPunct(token, ')') || isPunct(token, ']')) {
      if (depth === 0) return false;
      depth--;
    } else if (depth === 0 && isPunct(token, ',')) return false;
  }
  return depth === 0;
}

function numericModifier(tokens, at) {
  if (!isPunct(tokens[at], '(')) return -1;
  let i = at + 1;
  for (let count = 1; count <= 2; count++) {
    const token = tokens[i];
    if (!token || token.type !== 'number' || !/^\d+$/.test(token.raw)) return -1;
    i++;
    if (isPunct(tokens[i], ')')) return i + 1;
    if (count === 2 || !isPunct(tokens[i], ',')) return -1;
    i++;
  }
  return -1;
}

function validType(tokens) {
  const ident = readIdentifier(tokens, 0);
  if (!ident) return false;
  if (ident.next === tokens.length) return true;

  if (ident.schema) {
    return isPunct(tokens[ident.next], '(') &&
      numericModifier(tokens, ident.next) === tokens.length;
  }

  for (let i = 1; i < tokens.length; i++) {
    if (!isPunct(tokens[i], '(')) continue;
    if (numericModifier(tokens, i) !== tokens.length) return false;
    if (i === 1) return true;
    const parts = tokens.slice(0, i).map((token) => word(token));
    if (parts.some((part) => !part)) return false;
    return MODIFIABLE_TYPE_PHRASES.has(parts.join(' '));
  }

  const parts = tokens.map((token) => word(token));
  return parts.every(Boolean) && TYPE_PHRASES.has(parts.join(' '));
}

// Find the next constraint at the top level. DEFAULT NULL is one value, not
// the start of a separate NULL constraint.
function constraintEnd(tokens, at, isDefault = false) {
  let depth = 0;
  for (let i = at; i < tokens.length; i++) {
    const token = tokens[i];
    if (isPunct(token, '(') || isPunct(token, '[')) {
      depth++;
      continue;
    }
    if (isPunct(token, ')') || isPunct(token, ']')) {
      if (depth === 0) return -1;
      depth--;
      continue;
    }
    if (depth === 0 && CONSTRAINT_WORDS.has(word(token)) &&
        !(isDefault && i === at && isWord(token, 'null'))) return i;
  }
  return depth === 0 ? tokens.length : -1;
}

function scalarDefault(tokens) {
  if (tokens.length === 1) {
    const token = tokens[0];
    return token.type === 'number' || token.type === 'string' || SCALAR_WORDS.has(word(token));
  }
  return tokens.length === 2 &&
    (isPunct(tokens[0], '-') || isPunct(tokens[0], '+')) &&
    tokens[1].type === 'number';
}

// Function defaults take scalar arguments only. Casts, nested calls, operators,
// parameters, and parenthesized expressions are deliberately not previewed.
function validDefault(tokens) {
  if (scalarDefault(tokens)) return true;
  const name = readIdentifier(tokens, 0);
  if (!name || !isPunct(tokens[name.next], '(') ||
      !isPunct(tokens[tokens.length - 1], ')')) return false;

  const open = name.next;
  const args = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open; i < tokens.length; i++) {
    const token = tokens[i];
    if (isPunct(token, '(')) {
      depth++;
      continue;
    }
    if (isPunct(token, ')')) {
      depth--;
      if (depth < 0) return false;
      if (depth === 0) {
        if (i !== tokens.length - 1) return false;
        args.push(tokens.slice(start, i));
      }
      continue;
    }
    if (depth === 1 && isPunct(token, ',')) {
      args.push(tokens.slice(start, i));
      start = i + 1;
    }
  }
  if (depth !== 0) return false;
  if (args.length === 1 && args[0].length === 0) return true;
  return args.length > 0 && args.every((arg) => scalarDefault(arg));
}

function validColumnDefinition(tokens, at) {
  const end = constraintEnd(tokens, at);
  if (end <= at || !validType(tokens.slice(at, end))) return false;
  let i = end;
  let sawDefault = false;
  let sawNullability = false;

  while (i < tokens.length) {
    if (isWord(tokens[i], 'not')) {
      if (sawNullability || !isWord(tokens[i + 1], 'null')) return false;
      sawNullability = true;
      i += 2;
      continue;
    }
    if (isWord(tokens[i], 'null')) {
      if (sawNullability) return false;
      sawNullability = true;
      i++;
      continue;
    }
    if (!isWord(tokens[i], 'default') || sawDefault) return false;
    sawDefault = true;
    const start = i + 1;
    const defaultEnd = constraintEnd(tokens, start, true);
    if (defaultEnd <= start || !validDefault(tokens.slice(start, defaultEnd))) return false;
    i = defaultEnd;
  }
  return true;
}

function validAddColumn(tokens, at) {
  let i = at + 1;
  if (isWord(tokens[i], 'column')) i++;
  if (CONSTRAINT_ACTIONS.has(word(tokens[i]))) return false;
  i = afterIfExists(tokens, i, true);
  if (i < 0 || CONSTRAINT_ACTIONS.has(word(tokens[i]))) return false;
  const name = readColumnName(tokens, i);
  if (!name) return false;
  return validColumnDefinition(tokens, name.next);
}

function validDropColumn(tokens, at) {
  let i = at + 1;
  if (isWord(tokens[i], 'column')) i++;
  i = afterIfExists(tokens, i, false);
  if (i < 0 || CONSTRAINT_ACTIONS.has(word(tokens[i]))) return false;
  const name = readColumnName(tokens, i);
  return !!name && name.next === tokens.length;
}

function validRenameColumn(tokens, at) {
  let i = at + 1;
  if (isWord(tokens[i], 'column')) i++;
  if (isWord(tokens[i], 'to') || CONSTRAINT_ACTIONS.has(word(tokens[i]))) return false;
  const oldName = readColumnName(tokens, i);
  if (!oldName || !isWord(tokens[oldName.next], 'to')) return false;
  const newName = readColumnName(tokens, oldName.next + 1);
  return !!newName && newName.next === tokens.length;
}

function validAlterTable(tokens) {
  if (!isWord(tokens[0], 'alter') || !isWord(tokens[1], 'table')) return null;
  let i = afterIfExists(tokens, 2, false);
  if (i < 0) return null;
  if (isWord(tokens[i], 'only')) i++;
  const table = readIdentifier(tokens, i);
  if (!table || table.next >= tokens.length || !oneAction(tokens, table.next)) return null;
  const action = table.next;
  if (isWord(tokens[action], 'add')) return validAddColumn(tokens, action) ? 'add-column' : null;
  if (isWord(tokens[action], 'drop')) return validDropColumn(tokens, action) ? 'drop-column' : null;
  if (isWord(tokens[action], 'rename')) return validRenameColumn(tokens, action) ? 'rename-column' : null;
  return null;
}

function validDropTable(tokens) {
  if (!isWord(tokens[0], 'drop') || !isWord(tokens[1], 'table')) return null;
  const i = afterIfExists(tokens, 2, false);
  if (i < 0) return null;
  const table = readIdentifier(tokens, i);
  // In particular, CASCADE, RESTRICT, and lists of tables are not previewed.
  return table && table.next === tokens.length ? 'drop-table' : null;
}

function recognized(tokens) {
  return validAlterTable(tokens) || validDropTable(tokens);
}

// Capture the DROP target and, for DROP COLUMN, incoming foreign keys before
// changing the clone. A plain DROP does not prove that a database cascaded.
function dropState(schema, tokens, kind) {
  let i = afterIfExists(tokens, 2, false);
  if (isWord(tokens[i], 'only')) i++;
  const ident = readIdentifier(tokens, i);
  if (!ident) return null;
  const table = findTable(schema, tableId(ident.schema, ident.name));
  if (!table) return null;
  if (kind === 'drop-table') return { table: table.id, foreignKeys: null };

  i = ident.next + 1; // the recognized DROP action
  if (isWord(tokens[i], 'column')) i++;
  i = afterIfExists(tokens, i, false);
  const column = readColumnName(tokens, i);
  if (!column || !findColumn(table, column.name)) return null;
  const foreignKeys = new Map();
  for (const candidate of schema.tables || []) {
    foreignKeys.set(String(candidate.id).toLowerCase(), structuredClone(candidate.foreignKeys || []));
  }
  return { table: table.id, column: column.name, foreignKeys };
}

function restoreIncomingForeignKeys(draft, state) {
  if (!state) return;
  for (const table of draft.tables || []) {
    const key = String(table.id).toLowerCase();
    if (idEq(table.id, state.table) || !state.foreignKeys.has(key)) continue;
    table.foreignKeys = structuredClone(state.foreignKeys.get(key));
  }
}

function dependenciesFor(schema, table) {
  const dependencies = [];
  const seen = new Set();
  const add = (kind, name) => {
    if (typeof name !== 'string' || !name) return;
    const key = `${kind}\0${name.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    dependencies.push({ kind, name });
  };

  // These are possible table-level dependents, not proof that a particular
  // changed column is read. View and function readers store table ids only.
  for (const candidate of schema.tables || []) {
    if ((candidate.kind === 'view' || candidate.kind === 'materialized_view') &&
        (candidate.dependsOn || []).some((dependency) => idEq(dependency, table))) {
      add('view', candidate.id);
    }
  }
  for (const candidate of schema.tables || []) {
    for (const fk of candidate.foreignKeys || []) {
      if (idEq(fk.refTable, table)) add('fk', candidate.id);
    }
  }
  for (const fn of schema.functions || []) {
    if ((fn.tables || []).some((dependency) => idEq(dependency, table))) add('function', fn.id);
  }
  return dependencies;
}

function usageFor(schema, table) {
  const usage = [];
  const seen = new Set();
  for (const item of schema.usage || []) {
    if (!idEq(item.table, table)) continue;
    const entry = { file: item.file, line: item.line, op: item.op };
    const key = JSON.stringify(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    usage.push(entry);
  }
  return usage;
}

export function previewMigration(schema, sql) {
  const dialect = schema.dialect || 'postgres';
  const draft = structuredClone(schema);
  if (!Array.isArray(draft.warnings)) draft.warnings = [];
  const warnings = [];
  let partial = false;
  let statements;
  try {
    statements = splitStatements(sql, dialect);
  } catch {
    return { changes: [], warnings: [{ line: 1, message: PARSER_MESSAGE }], partial: true };
  }

  for (const statement of statements) {
    const kind = recognized(statement.tokens);
    if (!kind) {
      warnings.push({ line: statement.line, message: SKIPPED_MESSAGE });
      partial = true;
      continue;
    }
    const state = kind === 'drop-column' || kind === 'drop-table'
      ? dropState(draft, statement.tokens, kind)
      : null;
    if (state && dependenciesFor(draft, state.table).length > 0) {
      warnings.push({ line: statement.line, message: DROP_DEPENDENCY_MESSAGE });
      partial = true;
    }
    const warningStart = draft.warnings.length;
    applySql(draft, statement.text, { file: null, dialect });
    if (kind === 'drop-column') restoreIncomingForeignKeys(draft, state);
    for (const warning of draft.warnings.slice(warningStart)) {
      const relativeLine = Number.isInteger(warning.line) && warning.line > 0 ? warning.line - 1 : 0;
      warnings.push({ line: statement.line + relativeLine, message: PARSER_MESSAGE });
      partial = true;
    }
  }

  const changes = diffSchemas(schema, draft).map((change) => ({
    ...change,
    dependencies: dependenciesFor(schema, change.table),
    usage: usageFor(schema, change.table),
  }));
  return { changes, warnings, partial };
}
