// sql-schema.mjs — applies DDL to a schema. A recursive, token-based reader:
// statements are split into tokens (sql-tokens.mjs), then read with a cursor
// over token ranges; parentheses become sub-ranges, DO blocks recurse into
// applyStatement. No regexes over raw SQL text for reading DDL.
// Signatures: docs/contract.md. Zero dependencies, Node 18+, ES modules.

import { tokenize, splitStatements } from './sql-tokens.mjs';
import { tableId, findTable, findColumn, matchEnum, defaultSchema, idEq, sameName } from './model.mjs';

// ---------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------

function wordOf(t) {
  return t && t.type === 'word' ? t.value.toLowerCase() : null;
}
function isWord(t, w) {
  return wordOf(t) === w;
}
function isPunct(t, p) {
  return !!t && t.type === 'punct' && t.value === p;
}
function isNameToken(t) {
  return !!t && (t.type === 'word' || t.type === 'quoted');
}

class Cur {
  constructor(tokens, text) {
    this.tokens = tokens;
    this.text = text;
    this.i = 0;
  }
  peek(k = 0) {
    return this.tokens[this.i + k] || null;
  }
  next() {
    return this.tokens[this.i++] || null;
  }
  eof() {
    return this.i >= this.tokens.length;
  }
  pos() {
    return this.i;
  }
}

// Original source text of tokens[from..to) — raw text as written.
function rawText(cur, from, to) {
  if (to <= from) return '';
  const a = cur.tokens[from];
  const b = cur.tokens[to - 1];
  if (!a || !b) return '';
  return cur.text.slice(a.start, b.end).trim();
}

function warn(schema, file, line, message) {
  schema.warnings.push({ file: file ?? null, line: line ?? null, message });
}

// Reads one identifier part (word or quoted). Value case is already correct:
// the tokenizer folds unquoted Postgres words, quoted ones keep their case.
function readNamePart(cur) {
  const t = cur.peek();
  if (!isNameToken(t)) return null;
  cur.next();
  return { name: t.value, quoted: t.type === 'quoted' };
}

// Dotted identifier: part (. part)*. Returns { name, schema, parts }.
function readIdent(cur) {
  const first = readNamePart(cur);
  if (!first) return null;
  const parts = [first.name];
  while (isPunct(cur.peek(), '.') && isNameToken(cur.peek(1))) {
    cur.next();
    parts.push(cur.next().value);
  }
  return {
    name: parts[parts.length - 1],
    schema: parts.length > 1 ? parts[parts.length - 2] : null,
    parts,
  };
}

function readIdentAt(tokens, j) {
  const first = tokens[j];
  if (!isNameToken(first)) return null;
  const parts = [first.value];
  let k = j + 1;
  while (isPunct(tokens[k], '.') && isNameToken(tokens[k + 1])) {
    parts.push(tokens[k + 1].value);
    k += 2;
  }
  return {
    ref: { name: parts[parts.length - 1], schema: parts.length > 1 ? parts[parts.length - 2] : null },
    next: k,
  };
}

// Consumes a (...) group and returns the tokens inside it.
function readParenTokens(cur) {
  if (!isPunct(cur.peek(), '(')) return null;
  cur.next();
  const start = cur.pos();
  let depth = 1;
  while (!cur.eof()) {
    const t = cur.peek();
    if (isPunct(t, '(')) depth++;
    else if (isPunct(t, ')')) {
      depth--;
      if (depth === 0) {
        const inside = cur.tokens.slice(start, cur.pos());
        cur.next();
        return inside;
      }
    }
    cur.next();
  }
  throw new Error('unbalanced parentheses');
}

function splitTopLevel(tokens, sep = ',') {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (isPunct(t, '(') || isPunct(t, '[')) depth++;
    else if (isPunct(t, ')') || isPunct(t, ']')) depth--;
    else if (depth === 0 && isPunct(t, sep)) {
      parts.push(tokens.slice(start, k));
      start = k + 1;
    }
  }
  parts.push(tokens.slice(start));
  return parts.filter((p) => p.length > 0);
}

// Words that start a column constraint, so the type ends where they begin.
const CONSTRAINT_WORDS = new Set([
  'primary', 'not', 'null', 'default', 'references', 'unique', 'check', 'collate',
  'constraint', 'generated', 'auto_increment', 'autoincrement', 'comment', 'on',
  'key', 'as', 'storage', 'column_format',
]);

function resolveRef(schema, ref, currentSchema) {
  const candidates = [];
  if (ref.schema) candidates.push(tableId(ref.schema, ref.name));
  else {
    if (currentSchema) candidates.push(tableId(currentSchema, ref.name));
    candidates.push(tableId(null, ref.name));
  }
  for (const c of candidates) {
    const t = findTable(schema, c);
    if (t) return t.id;
  }
  const lower = ref.name.toLowerCase();
  const matches = schema.tables.filter((t) => String(t.name).toLowerCase() === lower);
  if (matches.length === 1) return matches[0].id;
  return null;
}

function refText(ref) {
  return ref.schema ? `${ref.schema}.${ref.name}` : ref.name;
}

function newTable(schema, ident, file, line, dialect) {
  return {
    id: tableId(ident.schema, ident.name),
    schema: ident.schema ?? defaultSchema(dialect),
    name: ident.name,
    kind: 'table',
    external: false,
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
    stats: null,
    file: file ?? null,
    line: line ?? null,
  };
}

function newColumn(name) {
  return {
    name,
    type: '',
    nullable: true,
    default: null,
    primaryKey: false,
    unique: false,
    generated: false,
    enum: null,
    comment: null,
  };
}

function matchColumnEnums(schema, table) {
  for (const c of table.columns) {
    if (c.enum) continue;
    const e = matchEnum(schema, c.type);
    if (e) c.enum = e.id;
  }
}

function quoteIdent(name, dialect) {
  if (dialect === 'mysql') return `\`${name}\``;
  return `"${name}"`;
}

// Renames whole-word references to a column inside a raw expression
// (checks, policy expressions). Strings are never touched: the tokenizer
// keeps them apart from words.
function renameInExpr(expr, oldName, newName, dialect) {
  if (!expr) return expr;
  const tokens = tokenize(expr, dialect);
  if (!tokens.length) return expr;
  let out = '';
  let pos = 0;
  let changed = false;
  for (const t of tokens) {
    out += expr.slice(pos, t.start);
    pos = t.end;
    if (isNameToken(t) && String(t.value).toLowerCase() === oldName.toLowerCase()) {
      out += t.type === 'quoted' ? quoteIdent(newName, dialect) : newName;
      changed = true;
    } else {
      out += t.raw;
    }
  }
  out += expr.slice(pos);
  return changed ? out : expr;
}

function exprMentions(expr, colName, dialect) {
  if (!expr) return false;
  const tokens = tokenize(expr, dialect);
  return tokens.some((t) => isNameToken(t) && String(t.value).toLowerCase() === colName.toLowerCase());
}

// ---------------------------------------------------------------------------
// table references inside SELECT bodies (views, function bodies)
// ---------------------------------------------------------------------------

const FROM_KEYWORD_GUARD = new Set(['extract', 'trim', 'overlay', 'position', 'substring']);

// Clause keywords that end a FROM clause at the same parenthesis depth.
const FROM_CLAUSE_STOP = new Set([
  'where', 'group', 'order', 'having', 'limit', 'offset', 'fetch', 'union',
  'intersect', 'except', 'returning', 'into', 'set', 'values', 'for', 'window',
  'tablesample', 'connect', 'start',
]);

// INTO and UPDATE are only table references in statement position:
// INSERT INTO t, UPDATE t SET ... — not SELECT ... INTO var or a column
// named update.
function refKeywordAllowed(tokens, k, w) {
  if (w === 'into') {
    const prev = wordOf(tokens[k - 1]);
    return prev === 'insert' || prev === 'replace';
  }
  if (w === 'update') {
    const p = tokens[k - 1];
    if (!p) return true;
    if (p.type === 'punct' && p.value === ';') return true;
    return ['begin', 'end', 'then', 'else', 'loop', 'declare'].includes(wordOf(p) || '');
  }
  return true;
}

// All tables after FROM/JOIN (plus extra keywords), excluding CTE names,
// including subqueries and comma joins. Returns resolved ids, or the written
// name when the table is not known yet (finalize resolves it later).
function findTableRefs(schema, tokens, currentSchema, dialect, keywords = ['from', 'join']) {
  const ctes = new Set();
  for (let k = 0; k < tokens.length; k++) {
    if (!isWord(tokens[k], 'with')) continue;
    let j = k + 1;
    if (isWord(tokens[j], 'recursive')) j++;
    while (j < tokens.length) {
      const nm = tokens[j];
      if (!isNameToken(nm)) break;
      ctes.add(String(nm.value).toLowerCase());
      j++;
      if (isPunct(tokens[j], '(')) {
        let d = 1;
        j++;
        while (j < tokens.length && d > 0) {
          if (isPunct(tokens[j], '(')) d++;
          else if (isPunct(tokens[j], ')')) d--;
          j++;
        }
      }
      if (isWord(tokens[j], 'as')) {
        j++;
        if (isPunct(tokens[j], '(')) {
          let d = 1;
          j++;
          while (j < tokens.length && d > 0) {
            if (isPunct(tokens[j], '(')) d++;
            else if (isPunct(tokens[j], ')')) d--;
            j++;
          }
        }
      }
      if (isPunct(tokens[j], ',')) {
        j++;
        continue;
      }
      break;
    }
  }

  const refs = [];
  const push = (ref) => {
    if (!ref.schema && ctes.has(ref.name.toLowerCase())) return;
    const id = resolveRef(schema, ref, currentSchema) ?? refText(ref);
    if (!refs.some((r) => idEq(r, id))) refs.push(id);
  };

  // depth of each token, computed once
  const depths = new Array(tokens.length).fill(0);
  {
    let d = 0;
    for (let k = 0; k < tokens.length; k++) {
      depths[k] = d;
      if (isPunct(tokens[k], '(')) d++;
      else if (isPunct(tokens[k], ')')) d--;
    }
  }

  // Reads the table reference following position j (after FROM/JOIN/a comma).
  // Returns the position after the reference, or -1 when there is none.
  const readRefAfter = (j, depth) => {
    if (isWord(tokens[j], 'only') || isWord(tokens[j], 'lateral')) j++;
    if (isPunct(tokens[j], '(')) return -1; // subquery: inner refs found by the scan
    const r = readIdentAt(tokens, j);
    if (!r) return -1;
    if (isPunct(tokens[r.next], '(')) return -1; // table function: generate_series(...)
    if (depths[r.next - 1] !== depth) return -1;
    push(r.ref);
    return r.next;
  };

  for (let k = 0; k < tokens.length; k++) {
    const w = wordOf(tokens[k]);
    if (!w || !keywords.includes(w)) continue;
    if (!refKeywordAllowed(tokens, k, w)) continue;
    // EXTRACT(x FROM y) and friends: not a table reference
    if (w === 'from' && isPunct(tokens[k - 1], '(') && FROM_KEYWORD_GUARD.has(wordOf(tokens[k - 2]) || '')) continue;
    const depth = depths[k];
    // scan the whole FROM clause at this depth: refs after FROM/JOIN and
    // after commas (comma joins), until a clause keyword or the depth drops
    let j = k + 1;
    let next = readRefAfter(j, depth);
    if (next > 0) j = next;
    while (j < tokens.length) {
      const t = tokens[j];
      const dj = depths[j];
      if (dj < depth) break;
      if (dj > depth) {
        j++;
        continue;
      }
      if (isPunct(t, '(')) {
        j++;
        continue;
      }
      if (isPunct(t, ')')) break;
      const tw = wordOf(t);
      if (tw && FROM_CLAUSE_STOP.has(tw)) break;
      if (tw && keywords.includes(tw) && refKeywordAllowed(tokens, j, tw)) {
        const nx = readRefAfter(j + 1, depth);
        j = nx > 0 ? nx : j + 1;
        continue;
      }
      if (isPunct(t, ',')) {
        const nx = readRefAfter(j + 1, depth);
        j = nx > 0 ? nx : j + 1;
        continue;
      }
      j++;
    }
  }
  return refs;
}

// ---------------------------------------------------------------------------
// columns and table constraints
// ---------------------------------------------------------------------------

function readColumnList(cur) {
  if (!isPunct(cur.peek(), '(')) return [];
  const inside = readParenTokens(cur);
  return splitTopLevel(inside, ',').map((p) => {
    const c = new Cur(p, cur.text);
    const n = readNamePart(c);
    return n ? n.name : rawText(c, 0, p.length);
  });
}

// Index columns: plain names stay names, expressions keep their raw text.
function readIndexColumns(cur) {
  if (!isPunct(cur.peek(), '(')) return [];
  const inside = readParenTokens(cur);
  return splitTopLevel(inside, ',').map((p) => {
    const c = new Cur(p, cur.text);
    const first = c.peek();
    if (isNameToken(first)) {
      const second = c.peek(1);
      if (!second) return first.value;
      if (second.type === 'word') {
        // ASC/DESC/NULLS sort order, or an opclass/COLLATE after the column:
        // keep the plain column name
        return first.value;
      }
      if (isPunct(second, '(')) {
        const third = c.peek(2);
        if (third && third.type === 'number') return first.value; // MySQL prefix length col(10)
        return rawText(c, 0, p.length); // expression: lower(email)
      }
    }
    return rawText(c, 0, p.length);
  });
}

function readAction(cur) {
  const words = [];
  while (!cur.eof()) {
    const t = cur.peek();
    if (t.type === 'word' && ['cascade', 'restrict', 'no', 'action', 'set', 'null', 'default'].includes(t.value.toLowerCase())) {
      words.push(t.value.toLowerCase());
      cur.next();
      continue;
    }
    break;
  }
  const s = words.join(' ');
  if (['no action', 'set null', 'set default', 'cascade', 'restrict'].includes(s)) return s;
  return s || null;
}

// cur is at 'references'. Fills fk.refTable/refColumns/onDelete/onUpdate.
function readReferences(schema, st, cur, table, fk, file, dialect) {
  cur.next();
  const ref = readIdent(cur);
  if (!ref) throw new Error('REFERENCES without a table');
  fk.refTable = resolveRef(schema, ref, table.schema) ?? refText(ref);
  if (isPunct(cur.peek(), '(')) fk.refColumns = readColumnList(cur);
  while (!cur.eof() && isWord(cur.peek(), 'on')) {
    cur.next();
    const which = wordOf(cur.peek());
    if (which !== 'delete' && which !== 'update') {
      cur.i--;
      break;
    }
    cur.next();
    const action = readAction(cur);
    if (which === 'delete') fk.onDelete = action;
    else fk.onUpdate = action;
  }
}

// Parses one column definition from cur (all remaining tokens of the item).
// Applies inline constraints to the table and returns the column.
function parseColumnDef(schema, st, table, cur, file, dialect) {
  const nameTok = cur.peek();
  if (!isNameToken(nameTok)) throw new Error('column definition without a name');
  cur.next();
  const colName = nameTok.value;
  const col = newColumn(colName);
  const tokens = cur.tokens;
  let pendingName = null;
  let fk = null;

  // where the type ends and the constraints begin
  let split = tokens.length;
  {
    let depth = 0;
    for (let k = 1; k < tokens.length; k++) {
      const t = tokens[k];
      if (isPunct(t, '(') || isPunct(t, '[')) {
        depth++;
        continue;
      }
      if (isPunct(t, ')') || isPunct(t, ']')) {
        depth--;
        continue;
      }
      if (depth === 0 && t.type === 'word' && CONSTRAINT_WORDS.has(t.value.toLowerCase())) {
        split = k;
        break;
      }
    }
  }
  if (split > 1) col.type = rawText(cur, 1, split);

  let k = split;
  while (k < tokens.length) {
    const t = tokens[k];
    const w = wordOf(t);

    if (w === 'constraint') {
      k++;
      if (isNameToken(tokens[k])) {
        pendingName = tokens[k].value;
        k++;
      }
      continue;
    }
    if (w === 'primary') {
      k++;
      if (wordOf(tokens[k]) === 'key') k++;
      col.primaryKey = true;
      col.nullable = false;
      continue;
    }
    if (w === 'not') {
      k++;
      if (wordOf(tokens[k]) === 'null') {
        k++;
        col.nullable = false;
      }
      continue;
    }
    if (w === 'null') {
      k++;
      col.nullable = true;
      continue;
    }
    if (w === 'default') {
      k++;
      const start = k;
      let d = 0;
      while (k < tokens.length) {
        const t2 = tokens[k];
        if (isPunct(t2, '(') || isPunct(t2, '[')) {
          d++;
          k++;
          continue;
        }
        if (isPunct(t2, ')') || isPunct(t2, ']')) {
          d--;
          k++;
          continue;
        }
        if (d === 0 && t2.type === 'word' && CONSTRAINT_WORDS.has(t2.value.toLowerCase())) {
          // DEFAULT NULL: the NULL belongs to the default
          if (!(k === start && t2.value.toLowerCase() === 'null')) break;
        }
        k++;
      }
      if (k > start) col.default = rawText(cur, start, k);
      continue;
    }
    if (w === 'references') {
      fk = { name: pendingName, columns: [colName], refTable: null, refColumns: [], onDelete: null, onUpdate: null };
      const sub = new Cur(tokens.slice(k), st.text);
      readReferences(schema, st, sub, table, fk, file, dialect);
      k += sub.pos();
      pendingName = null;
      continue;
    }
    if (w === 'unique') {
      k++;
      if (wordOf(tokens[k]) === 'key') k++;
      table.uniques.push({ name: pendingName, columns: [colName] });
      pendingName = null;
      continue;
    }
    if (w === 'check') {
      k++;
      if (isPunct(tokens[k], '(')) {
        const sub = new Cur(tokens.slice(k), st.text);
        const inside = readParenTokens(sub);
        k += sub.pos();
        const c2 = new Cur(inside, st.text);
        table.checks.push({ name: pendingName, expression: rawText(c2, 0, inside.length) });
      }
      pendingName = null;
      continue;
    }
    if (w === 'generated') {
      k++;
      if (wordOf(tokens[k]) === 'always') k++;
      else if (wordOf(tokens[k]) === 'by') {
        k++;
        if (wordOf(tokens[k]) === 'default') k++;
      }
      if (wordOf(tokens[k]) === 'as') k++;
      if (wordOf(tokens[k]) === 'identity') {
        k++;
        col.generated = true;
        if (isPunct(tokens[k], '(')) {
          const sub = new Cur(tokens.slice(k), st.text);
          readParenTokens(sub);
          k += sub.pos();
        }
        continue;
      }
      if (isPunct(tokens[k], '(')) {
        const sub = new Cur(tokens.slice(k), st.text);
        const inside = readParenTokens(sub);
        k += sub.pos();
        col.generated = true;
        const c2 = new Cur(inside, st.text);
        col.default = rawText(c2, 0, inside.length);
        if (wordOf(tokens[k]) === 'stored' || wordOf(tokens[k]) === 'virtual') k++;
        continue;
      }
      continue;
    }
    if (w === 'as') {
      // MySQL generated column: AS (expr) [STORED|VIRTUAL]
      k++;
      if (isPunct(tokens[k], '(')) {
        const sub = new Cur(tokens.slice(k), st.text);
        const inside = readParenTokens(sub);
        k += sub.pos();
        col.generated = true;
        const c2 = new Cur(inside, st.text);
        col.default = rawText(c2, 0, inside.length);
        if (wordOf(tokens[k]) === 'stored' || wordOf(tokens[k]) === 'virtual') k++;
        continue;
      }
      continue;
    }
    if (w === 'auto_increment' || w === 'autoincrement') {
      k++;
      col.generated = true;
      continue;
    }
    if (w === 'comment') {
      k++;
      if (tokens[k] && tokens[k].type === 'string') {
        col.comment = tokens[k].value;
        k++;
      }
      continue;
    }
    if (w === 'on') {
      // MySQL ON UPDATE CURRENT_TIMESTAMP: kept with the default text
      k++;
      if (wordOf(tokens[k]) === 'update') {
        k++;
        const start = k;
        let d = 0;
        while (k < tokens.length) {
          const t2 = tokens[k];
          if (isPunct(t2, '(') || isPunct(t2, '[')) {
            d++;
            k++;
            continue;
          }
          if (isPunct(t2, ')') || isPunct(t2, ']')) {
            d--;
            k++;
            continue;
          }
          if (d === 0 && t2.type === 'word' && CONSTRAINT_WORDS.has(t2.value.toLowerCase())) break;
          k++;
        }
        const txt = rawText(cur, start - 2, k);
        col.default = col.default ? `${col.default} ${txt}` : txt;
        continue;
      }
      continue;
    }
    if (w === 'collate') {
      k++;
      if (isNameToken(tokens[k])) k++;
      continue;
    }
    if (w === 'key') {
      k++;
      continue;
    }
    if (w === 'storage' || w === 'column_format') {
      k++;
      if (tokens[k] && tokens[k].type === 'word') k++;
      continue;
    }
    k++;
  }

  if (fk) table.foreignKeys.push(fk);
  if (col.primaryKey && !table.primaryKey.some((c) => sameName(c, colName))) table.primaryKey.push(colName);

  // MySQL inline ENUM('a','b'): an enum with id table.column
  if (dialect === 'mysql' && split > 1 && wordOf(tokens[1]) === 'enum') {
    const e = 2;
    if (isPunct(tokens[e], '(')) {
      const sub = new Cur(tokens.slice(e), st.text);
      const inside = readParenTokens(sub);
      const values = [];
      for (const p of splitTopLevel(inside, ',')) {
        const c2 = new Cur(p, st.text);
        const s = c2.peek();
        if (s && s.type === 'string') values.push(s.value);
      }
      if (values.length) {
        const enumId = `${table.id}.${colName}`;
        const existing = schema.enums.find((x) => idEq(x.id, enumId));
        if (existing) existing.values = values;
        else schema.enums.push({ id: enumId, name: enumId, values, file: file ?? null, line: st.line });
        col.enum = enumId;
      }
    }
  }

  return col;
}

// cur is at a table constraint keyword (constraint/primary/foreign/unique/
// check/key/index/fulltext/spatial/like).
function parseTableConstraint(schema, st, table, cur, file, dialect) {
  let name = null;
  if (isWord(cur.peek(), 'constraint')) {
    cur.next();
    const n = readNamePart(cur);
    if (n) name = n.name;
  }
  const w = wordOf(cur.peek());

  if (w === 'primary') {
    cur.next();
    if (isWord(cur.peek(), 'key')) cur.next();
    const cols = readColumnList(cur);
    table.primaryKey = cols;
    for (const cn of cols) {
      const col = findColumn(table, cn);
      if (col) {
        col.primaryKey = true;
        col.nullable = false;
      }
    }
    return;
  }
  if (w === 'foreign') {
    cur.next();
    if (isWord(cur.peek(), 'key')) cur.next();
    const cols = readColumnList(cur);
    const fk = { name, columns: cols, refTable: null, refColumns: [], onDelete: null, onUpdate: null };
    if (isWord(cur.peek(), 'references')) readReferences(schema, st, cur, table, fk, file, dialect);
    table.foreignKeys.push(fk);
    return;
  }
  if (w === 'unique') {
    cur.next();
    if (isWord(cur.peek(), 'key') || isWord(cur.peek(), 'index')) cur.next();
    if (!isPunct(cur.peek(), '(')) {
      const n = readNamePart(cur);
      if (n && !name) name = n.name;
    }
    const cols = readIndexColumns(cur);
    table.uniques.push({ name, columns: cols });
    return;
  }
  if (w === 'check') {
    cur.next();
    if (isPunct(cur.peek(), '(')) {
      const inside = readParenTokens(cur);
      const c2 = new Cur(inside, st.text);
      table.checks.push({ name, expression: rawText(c2, 0, inside.length) });
    }
    return;
  }
  if (w === 'key' || w === 'index' || w === 'fulltext' || w === 'spatial') {
    const method = w === 'fulltext' || w === 'spatial' ? w : null;
    cur.next();
    if (isWord(cur.peek(), 'key') || isWord(cur.peek(), 'index')) cur.next();
    let idxName = null;
    if (!isPunct(cur.peek(), '(')) {
      const n = readNamePart(cur);
      if (n) idxName = n.name;
    }
    const cols = readIndexColumns(cur);
    let m = method;
    if (isWord(cur.peek(), 'using')) {
      cur.next();
      const u = readNamePart(cur);
      if (u) m = u.name.toLowerCase();
    }
    table.indexes.push({ name: idxName, columns: cols, unique: false, where: null, method: m });
    return;
  }
  if (w === 'like') {
    cur.next();
    const parent = readIdent(cur);
    copyColumnsFrom(schema, table, parent, st, file, 'LIKE');
    while (!cur.eof()) cur.next(); // INCLUDING ...
    return;
  }
  // unknown constraint form: skip silently
  while (!cur.eof()) cur.next();
}

function copyColumnsFrom(schema, table, parentIdent, st, file, how) {
  if (!parentIdent) return;
  const parent = findTable(schema, parentIdent.schema ? tableId(parentIdent.schema, parentIdent.name) : parentIdent.name);
  if (!parent) {
    warn(schema, file, st.line, `columns of table "${table.name}" are not known (created ${how} "${parentIdent.name}")`);
    return;
  }
  for (const c of parent.columns) {
    table.columns.push({ ...c, primaryKey: false, unique: false });
  }
  if (parent.primaryKey && parent.primaryKey.length) {
    table.primaryKey = [...parent.primaryKey];
    for (const cn of table.primaryKey) {
      const col = findColumn(table, cn);
      if (col) {
        col.primaryKey = true;
        col.nullable = false;
      }
    }
  }
}

function parseTableItems(schema, st, table, tokens, file, dialect) {
  for (const item of splitTopLevel(tokens, ',')) {
    const c = new Cur(item, st.text);
    const w = wordOf(c.peek());
    if (
      w === 'constraint' || w === 'primary' || w === 'foreign' || w === 'unique' ||
      w === 'check' || w === 'key' || w === 'index' || w === 'fulltext' ||
      w === 'spatial' || w === 'like' || w === 'period' || w === 'exclude'
    ) {
      parseTableConstraint(schema, st, table, c, file, dialect);
    } else {
      const col = parseColumnDef(schema, st, table, c, file, dialect);
      if (col) table.columns.push(col);
    }
  }
}

// Clauses after the CREATE TABLE body: INHERITS, WITH, table options, ...
function readTableTrailing(schema, st, cur, table, file, dialect) {
  const SKIP_OPTION = new Set([
    'engine', 'auto_increment', 'charset', 'collate', 'row_format', 'key_block_size',
    'union', 'insert_method', 'data', 'index', 'max_rows', 'min_rows', 'pack_keys',
    'delay_key_write', 'checksum', 'connection', 'compression', 'encrypt', 'engine_attribute',
  ]);
  while (!cur.eof()) {
    const w = wordOf(cur.peek());
    if (w === 'inherits') {
      cur.next();
      if (isPunct(cur.peek(), '(')) readParenTokens(cur); // parent columns not modeled
      continue;
    }
    if (w === 'with') {
      cur.next();
      if (isPunct(cur.peek(), '(')) readParenTokens(cur);
      continue;
    }
    if (w === 'without') {
      cur.next();
      if (isWord(cur.peek(), 'oids') || isWord(cur.peek(), 'rowid')) cur.next();
      continue;
    }
    if (w === 'strict') {
      cur.next();
      continue;
    }
    if (w === 'tablespace') {
      cur.next();
      readNamePart(cur);
      continue;
    }
    if (w === 'on') {
      cur.next();
      if (isNameToken(cur.peek())) cur.next(); // ON COMMIT ...
      continue;
    }
    if (w === 'comment') {
      cur.next();
      if (isPunct(cur.peek(), '=')) cur.next();
      const s = cur.peek();
      if (s && s.type === 'string') {
        table.comment = s.value;
        cur.next();
      }
      continue;
    }
    if (w === 'default') {
      cur.next();
      if (isWord(cur.peek(), 'charset') || isWord(cur.peek(), 'collate')) cur.next();
      if (isPunct(cur.peek(), '=')) cur.next();
      if (isNameToken(cur.peek())) cur.next();
      continue;
    }
    if (w && SKIP_OPTION.has(w)) {
      cur.next();
      if (isPunct(cur.peek(), '=')) cur.next();
      const v = cur.peek();
      if (v && (isNameToken(v) || v.type === 'number' || v.type === 'string')) cur.next();
      continue;
    }
    cur.next();
  }
}

// ---------------------------------------------------------------------------
// CREATE TABLE
// ---------------------------------------------------------------------------

const SHADOW_SUFFIXES = new Set(['data', 'idx', 'content', 'docsize', 'config', 'segments', 'segdir', 'stat', 'node', 'parent', 'rowid']);

function markVirtual(table) {
  // non-enumerable: stays out of JSON and key iteration, travels with the object
  Object.defineProperty(table, 'virtual', { value: true, enumerable: false, configurable: true, writable: true });
}

function isShadowName(schema, name) {
  for (const t of schema.tables) {
    if (!t.virtual) continue;
    const prefix = `${t.name}_`;
    if (name.startsWith(prefix) && SHADOW_SUFFIXES.has(name.slice(prefix.length))) return true;
  }
  return false;
}

function hideShadowTables(schema, vtable) {
  const prefix = `${vtable.name}_`;
  schema.tables = schema.tables.filter((t) => {
    if (t === vtable) return true;
    if (!t.name.startsWith(prefix)) return true;
    return !SHADOW_SUFFIXES.has(t.name.slice(prefix.length));
  });
}

function readIfNotExists(cur) {
  if (!isWord(cur.peek(), 'if')) return false;
  cur.next();
  if (isWord(cur.peek(), 'not')) {
    cur.next();
    if (isWord(cur.peek(), 'exists')) {
      cur.next();
      return true;
    }
  }
  return false;
}

function readIfExists(cur) {
  if (!isWord(cur.peek(), 'if')) return false;
  cur.next();
  if (isWord(cur.peek(), 'exists')) {
    cur.next();
    return true;
  }
  return false;
}

function createTable(schema, st, cur, file, dialect, opts) {
  cur.next(); // table
  const ifNotExists = readIfNotExists(cur);
  const ident = readIdent(cur);
  if (!ident) throw new Error('CREATE TABLE without a name');
  const id = tableId(ident.schema, ident.name);
  const existing = findTable(schema, id);
  if (existing) {
    if (ifNotExists) return; // changes nothing
    warn(schema, file, st.line, `table "${ident.name}" already exists, CREATE TABLE skipped`);
    return;
  }
  if (isShadowName(schema, ident.name)) return; // fts shadow table in a dump

  const table = newTable(schema, ident, file, st.line, dialect);
  const t = cur.peek();

  if (isPunct(t, '(')) {
    const inside = readParenTokens(cur);
    parseTableItems(schema, st, table, inside, file, dialect);
  } else if (isWord(t, 'as') || isWord(t, 'select')) {
    warn(schema, file, st.line, `columns of table "${ident.name}" are not known (CREATE TABLE AS)`);
    while (!cur.eof()) cur.next();
  } else if (isWord(t, 'like')) {
    cur.next();
    copyColumnsFrom(schema, table, readIdent(cur), st, file, 'LIKE');
  } else if (isWord(t, 'partition')) {
    cur.next();
    if (isWord(cur.peek(), 'of')) {
      cur.next();
      copyColumnsFrom(schema, table, readIdent(cur), st, file, 'PARTITION OF');
    }
    while (!cur.eof()) cur.next(); // FOR VALUES ...
  } else if (isWord(t, 'of')) {
    while (!cur.eof()) cur.next(); // typed table: not read
  }

  readTableTrailing(schema, st, cur, table, file, dialect);
  schema.tables.push(table);
  matchColumnEnums(schema, table);
}

function createVirtualTable(schema, st, cur, file, dialect) {
  cur.next(); // table
  const ifNotExists = readIfNotExists(cur);
  const ident = readIdent(cur);
  if (!ident) throw new Error('CREATE VIRTUAL TABLE without a name');
  const id = tableId(ident.schema, ident.name);
  if (findTable(schema, id)) {
    if (ifNotExists) return;
    warn(schema, file, st.line, `table "${ident.name}" already exists, CREATE VIRTUAL TABLE skipped`);
    return;
  }
  if (!isWord(cur.peek(), 'using')) throw new Error('CREATE VIRTUAL TABLE without USING');
  cur.next();
  const module = readNamePart(cur);
  const moduleName = module ? module.name.toLowerCase() : '';
  const table = newTable(schema, ident, file, st.line, dialect);
  markVirtual(table);
  if (isPunct(cur.peek(), '(')) {
    const inside = readParenTokens(cur);
    if (moduleName === 'fts5') {
      for (const p of splitTopLevel(inside, ',')) {
        const c = new Cur(p, st.text);
        const n = readNamePart(c);
        if (!n) continue;
        if (isPunct(c.peek(), '=')) continue; // option: tokenize='porter'
        table.columns.push(newColumn(n.name));
      }
    }
  }
  schema.tables.push(table);
  hideShadowTables(schema, table);
}

// ---------------------------------------------------------------------------
// indexes
// ---------------------------------------------------------------------------

function createIndex(schema, st, cur, file, dialect, opts) {
  cur.next(); // index
  if (isWord(cur.peek(), 'concurrently')) cur.next();
  const ifNotExists = readIfNotExists(cur);
  const nameIdent = readIdent(cur);
  if (!nameIdent) throw new Error('CREATE INDEX without a name');
  const idxName = nameIdent.name;
  if (!isWord(cur.peek(), 'on')) throw new Error('CREATE INDEX without ON');
  cur.next();
  if (isWord(cur.peek(), 'only')) cur.next();
  const tableIdent = readIdent(cur);
  if (!tableIdent) throw new Error('CREATE INDEX without a table');
  const table = findTable(schema, tableIdent.schema ? tableId(tableIdent.schema, tableIdent.name) : tableIdent.name);
  if (!table) {
    warn(schema, file, st.line, `index "${idxName}" on unknown table "${tableIdent.name}"`);
    while (!cur.eof()) cur.next();
    return;
  }
  const exists = table.indexes.some((i) => i.name === idxName) || table.uniques.some((u) => u.name === idxName);
  if (exists) {
    if (ifNotExists) return;
    warn(schema, file, st.line, `index "${idxName}" already exists`);
    return;
  }
  let method = opts.method ?? null;
  if (isWord(cur.peek(), 'using')) {
    cur.next();
    const u = readNamePart(cur);
    if (u) method = u.name.toLowerCase();
  }
  let columns = [];
  if (isPunct(cur.peek(), '(')) {
    columns = readIndexColumns(cur);
  }
  let where = null;
  while (!cur.eof()) {
    const w = wordOf(cur.peek());
    if (w === 'using') {
      cur.next();
      const u = readNamePart(cur);
      if (u) method = u.name.toLowerCase();
      continue;
    }
    if (w === 'include') {
      cur.next();
      if (isPunct(cur.peek(), '(')) readParenTokens(cur); // INCLUDE columns not modeled
      continue;
    }
    if (w === 'where') {
      cur.next();
      const start = cur.pos();
      let depth = 0;
      while (!cur.eof()) {
        const t2 = cur.peek();
        if (isPunct(t2, '(')) depth++;
        else if (isPunct(t2, ')')) depth--;
        else if (depth === 0 && t2.type === 'word' && ['with', 'tablespace'].includes(t2.value.toLowerCase())) break;
        cur.next();
      }
      where = rawText(cur, start, cur.pos());
      continue;
    }
    if (w === 'with') {
      cur.next();
      if (isPunct(cur.peek(), '(')) readParenTokens(cur);
      else readNamePart(cur);
      continue;
    }
    if (w === 'tablespace') {
      cur.next();
      readNamePart(cur);
      continue;
    }
    cur.next();
  }
  table.indexes.push({ name: idxName, columns, unique: !!opts.unique, where, method });
}

function dropIndex(schema, st, cur, file, dialect) {
  cur.next(); // index
  const ifExists = readIfExists(cur);
  const names = [];
  while (!cur.eof()) {
    const n = readIdent(cur);
    if (n) names.push(n.name);
    if (isPunct(cur.peek(), ',')) {
      cur.next();
      continue;
    }
    break;
  }
  let onTable = null;
  if (isWord(cur.peek(), 'on')) {
    cur.next();
    onTable = readIdent(cur);
  }
  while (!cur.eof()) cur.next(); // CASCADE / RESTRICT
  for (const name of names) {
    let removed = false;
    for (const t of schema.tables) {
      if (onTable && !idEq(t.id, tableId(onTable.schema, onTable.name)) && !idEq(t.name, onTable.name)) continue;
      const before = t.indexes.length + t.uniques.length;
      t.indexes = t.indexes.filter((i) => i.name !== name);
      if (dialect === 'mysql') t.uniques = t.uniques.filter((u) => u.name !== name);
      if (t.indexes.length + t.uniques.length < before) removed = true;
    }
    if (!removed && !ifExists) warn(schema, file, st.line, `index "${name}" not found`);
  }
}

// ---------------------------------------------------------------------------
// views
// ---------------------------------------------------------------------------

function createView(schema, st, cur, file, dialect, opts) {
  cur.next(); // view
  const ifNotExists = readIfNotExists(cur);
  const ident = readIdent(cur);
  if (!ident) throw new Error('CREATE VIEW without a name');
  const id = tableId(ident.schema, ident.name);
  const existing = findTable(schema, id);
  if (existing) {
    if (ifNotExists) return;
    if (existing.kind === 'table' && !existing.external) {
      warn(schema, file, st.line, `cannot create view "${ident.name}": a table with that name exists`);
      return;
    }
    if (!opts.orReplace) {
      warn(schema, file, st.line, `view "${ident.name}" already exists, CREATE VIEW skipped`);
      return;
    }
  }
  let colNames = null;
  if (isPunct(cur.peek(), '(')) {
    const inside = readParenTokens(cur);
    colNames = splitTopLevel(inside, ',')
      .map((p) => {
        const c = new Cur(p, st.text);
        const n = readNamePart(c);
        return n ? n.name : null;
      })
      .filter(Boolean);
  }
  if (!isWord(cur.peek(), 'as')) throw new Error('CREATE VIEW without AS');
  cur.next();
  const selectStart = cur.pos();
  let selectEnd = cur.tokens.length;
  {
    let depth = 0;
    for (let k = selectStart; k < cur.tokens.length; k++) {
      const t = cur.tokens[k];
      if (isPunct(t, '(')) depth++;
      else if (isPunct(t, ')')) depth--;
      else if (depth === 0 && t.type === 'word' && t.value.toLowerCase() === 'with') {
        const nx = cur.tokens[k + 1];
        if (nx && nx.type === 'word' && ['no', 'cascaded', 'local'].includes(nx.value.toLowerCase())) {
          selectEnd = k;
          break;
        }
      }
    }
  }
  const selectTokens = cur.tokens.slice(selectStart, selectEnd);
  const definition = rawText(cur, selectStart, selectEnd);
  const dependsOn = findTableRefs(schema, selectTokens, ident.schema ?? defaultSchema(dialect), dialect);
  const kind = opts.materialized ? 'materialized_view' : 'view';
  const columns = colNames ? colNames.map((n) => newColumn(n)) : [];

  if (existing) {
    existing.kind = kind;
    existing.definition = definition;
    existing.dependsOn = dependsOn;
    existing.file = file ?? null;
    existing.line = st.line;
    if (colNames) existing.columns = columns;
    return;
  }
  const table = newTable(schema, ident, file, st.line, dialect);
  table.kind = kind;
  table.definition = definition;
  table.dependsOn = dependsOn;
  table.columns = columns;
  schema.tables.push(table);
}

function dropView(schema, st, cur, file, dialect) {
  cur.next(); // view
  const ifExists = readIfExists(cur);
  const names = [];
  while (!cur.eof()) {
    const ident = readIdent(cur);
    if (ident) names.push(ident);
    if (isPunct(cur.peek(), ',')) {
      cur.next();
      continue;
    }
    break;
  }
  while (!cur.eof()) cur.next(); // CASCADE / RESTRICT
  for (const ident of names) {
    const table = findTable(schema, tableId(ident.schema, ident.name));
    if (!table || (table.kind !== 'view' && table.kind !== 'materialized_view')) {
      if (!ifExists) warn(schema, file, st.line, `view "${ident.name}" not found`);
      continue;
    }
    schema.tables = schema.tables.filter((t) => t !== table);
  }
}


// ---------------------------------------------------------------------------
// ALTER TABLE
// ---------------------------------------------------------------------------

const ACTION_WORDS = new Set([
  'add', 'drop', 'alter', 'rename', 'modify', 'change', 'enable', 'disable',
  'force', 'no', 'set', 'owner', 'validate', 'replica', 'cluster', 'convert',
  'discard', 'import', 'order', 'engine', 'algorithm', 'lock',
]);

function collectAction(cur) {
  const start = cur.pos();
  let depth = 0;
  while (!cur.eof()) {
    const t = cur.peek();
    if (isPunct(t, '(') || isPunct(t, '[')) depth++;
    else if (isPunct(t, ')') || isPunct(t, ']')) depth--;
    else if (depth === 0 && isPunct(t, ',')) break;
    cur.next();
  }
  return cur.tokens.slice(start, cur.pos());
}

function alterTable(schema, st, cur, file, dialect) {
  cur.next(); // table
  const ifExists = readIfExists(cur);
  if (isWord(cur.peek(), 'only')) cur.next(); // pg_dump style
  const first = readIdent(cur);
  if (!first) throw new Error('ALTER TABLE without a name');
  const idents = [first];
  // ALTER TABLE a, b ADD ... : more tables until an action word follows a comma
  while (isPunct(cur.peek(), ',')) {
    const aw = wordOf(cur.peek(1));
    if (aw && ACTION_WORDS.has(aw)) break;
    cur.next();
    const n = readIdent(cur);
    if (!n) break;
    idents.push(n);
  }
  const tables = [];
  for (const ident of idents) {
    const t = findTable(schema, ident.schema ? tableId(ident.schema, ident.name) : ident.name);
    if (!t) {
      if (!ifExists) warn(schema, file, st.line, `ALTER TABLE on unknown table "${ident.name}"`);
      continue;
    }
    tables.push(t);
  }
  while (!cur.eof()) {
    if (isPunct(cur.peek(), ',')) {
      cur.next();
      continue;
    }
    const actionTokens = collectAction(cur);
    if (actionTokens.length) {
      for (const t of tables) applyAction(schema, st, t, actionTokens, file, dialect);
    }
  }
}

function applyAction(schema, st, table, tokens, file, dialect) {
  const cur = new Cur(tokens, st.text);
  const w = wordOf(cur.peek());
  if (w === 'add') return actionAdd(schema, st, table, cur, file, dialect);
  if (w === 'drop') return actionDrop(schema, st, table, cur, file, dialect);
  if (w === 'alter') return actionAlter(schema, st, table, cur, file, dialect);
  if (w === 'rename') return actionRename(schema, st, table, cur, file, dialect);
  if (w === 'modify') return actionModify(schema, st, table, cur, file, dialect, false);
  if (w === 'change') return actionModify(schema, st, table, cur, file, dialect, true);
  if (w === 'enable' || w === 'disable') {
    cur.next();
    if (isWord(cur.peek(), 'row')) {
      cur.next();
      if (isWord(cur.peek(), 'level')) {
        cur.next();
        if (isWord(cur.peek(), 'security')) {
          cur.next();
          table.rls.enabled = w === 'enable';
        }
      }
    }
    return; // ENABLE/DISABLE KEYS and friends: ignored
  }
  if (w === 'force') {
    cur.next();
    if (isWord(cur.peek(), 'row')) {
      cur.next();
      if (isWord(cur.peek(), 'level')) {
        cur.next();
        if (isWord(cur.peek(), 'security')) {
          cur.next();
          table.rls.forced = true;
        }
      }
    }
    return;
  }
  if (w === 'no') {
    cur.next();
    if (isWord(cur.peek(), 'force')) {
      cur.next();
      if (isWord(cur.peek(), 'row')) {
        cur.next();
        if (isWord(cur.peek(), 'level')) {
          cur.next();
          if (isWord(cur.peek(), 'security')) {
            cur.next();
            table.rls.forced = false;
          }
        }
      }
    }
    return;
  }
  if (w === 'set') {
    cur.next();
    if (isWord(cur.peek(), 'schema')) {
      cur.next();
      const s = readNamePart(cur);
      if (s) setTableSchema(schema, table, s.name);
    }
    return; // SET (...) reloptions etc: ignored
  }
  // owner to, validate constraint, replica identity, cluster, convert to,
  // engine=, algorithm=, lock=: valid actions we do not model
  return;
}

function actionAdd(schema, st, table, cur, file, dialect) {
  cur.next(); // add
  let w = wordOf(cur.peek());
  if (
    w === 'constraint' || w === 'primary' || w === 'foreign' || w === 'unique' ||
    w === 'check' || w === 'exclude' || w === 'key' || w === 'index' ||
    w === 'fulltext' || w === 'spatial'
  ) {
    parseTableConstraint(schema, st, table, cur, file, dialect);
    return;
  }
  if (w === 'column') {
    cur.next();
    w = wordOf(cur.peek());
  }
  const ifNotExists = readIfNotExists(cur);
  if (w === 'partition' || w === 'period') return; // not modeled
  const col = parseColumnDef(schema, st, table, cur, file, dialect);
  if (!col) return;
  if (findColumn(table, col.name)) {
    if (!ifNotExists) warn(schema, file, st.line, `column "${col.name}" already exists on table "${table.name}"`);
    return;
  }
  table.columns.push(col);
  if (col.primaryKey && !table.primaryKey.some((c) => sameName(c, col.name))) table.primaryKey.push(col.name);
  matchColumnEnums(schema, table);
}

function dropColumn(schema, table, colName, dialect) {
  table.columns = table.columns.filter((c) => c.name !== colName);
  table.primaryKey = table.primaryKey.filter((c) => c !== colName);
  table.foreignKeys = table.foreignKeys.filter((fk) => !fk.columns.includes(colName));
  table.uniques = table.uniques.filter((u) => !u.columns.includes(colName));
  table.indexes = table.indexes.filter((i) => !i.columns.includes(colName));
  table.checks = table.checks.filter((c) => !exprMentions(c.expression, colName, dialect));
  for (const other of schema.tables) {
    if (other === table) continue;
    other.foreignKeys = other.foreignKeys.filter(
      (fk) => !(idEq(fk.refTable, table.id) && fk.refColumns.includes(colName))
    );
  }
}

function actionDrop(schema, st, table, cur, file, dialect) {
  cur.next(); // drop
  let ifExists = false;
  if (isWord(cur.peek(), 'if')) {
    ifExists = readIfExists(cur);
  }
  const w = wordOf(cur.peek());
  if (w === 'column') {
    cur.next();
    dropColumnByName(schema, st, table, cur, file, dialect, ifExists);
    return;
  }
  if (w === 'constraint') {
    cur.next();
    readIfExists(cur);
    const n = readNamePart(cur);
    if (n) dropConstraintByName(schema, table, n.name);
    return;
  }
  if (w === 'primary') {
    cur.next();
    if (isWord(cur.peek(), 'key')) cur.next();
    table.primaryKey = [];
    for (const c of table.columns) c.primaryKey = false;
    return;
  }
  if (w === 'foreign') {
    cur.next();
    if (isWord(cur.peek(), 'key')) cur.next();
    const n = readNamePart(cur);
    if (n) table.foreignKeys = table.foreignKeys.filter((fk) => fk.name !== n.name);
    return;
  }
  if (w === 'key' || w === 'index') {
    cur.next();
    const n = readNamePart(cur);
    if (n) {
      table.indexes = table.indexes.filter((i) => i.name !== n.name);
      if (dialect === 'mysql') table.uniques = table.uniques.filter((u) => u.name !== n.name);
    }
    return;
  }
  if (w === 'check') {
    cur.next();
    const n = readNamePart(cur);
    if (n) table.checks = table.checks.filter((c) => c.name !== n.name);
    return;
  }
  // bare column name
  dropColumnByName(schema, st, table, cur, file, dialect, ifExists);
}

function dropColumnByName(schema, st, table, cur, file, dialect, ifExists) {
  const n = readNamePart(cur);
  if (!n) throw new Error('DROP COLUMN without a name');
  const col = findColumn(table, n.name);
  if (!col) {
    if (!ifExists) warn(schema, file, st.line, `column "${n.name}" not found on table "${table.name}"`);
    return;
  }
  dropColumn(schema, table, col.name, dialect);
}

function dropConstraintByName(schema, table, name) {
  table.foreignKeys = table.foreignKeys.filter((fk) => fk.name !== name);
  table.uniques = table.uniques.filter((u) => u.name !== name);
  table.checks = table.checks.filter((c) => c.name !== name);
  // Postgres names the primary key constraint <table>_pkey by default
  if (table.primaryKey.length && sameName(name, `${table.name}_pkey`)) {
    table.primaryKey = [];
    for (const c of table.columns) c.primaryKey = false;
  }
}

function actionAlter(schema, st, table, cur, file, dialect) {
  cur.next(); // alter
  if (isWord(cur.peek(), 'column')) cur.next();
  const n = readNamePart(cur);
  if (!n) throw new Error('ALTER COLUMN without a name');
  const col = findColumn(table, n.name);
  if (!col) {
    warn(schema, file, st.line, `column "${n.name}" not found on table "${table.name}"`);
    return;
  }
  const w = wordOf(cur.peek());
  if (w === 'set') {
    cur.next();
    const w2 = wordOf(cur.peek());
    if (w2 === 'not') {
      cur.next();
      if (isWord(cur.peek(), 'null')) {
        cur.next();
        col.nullable = false;
      }
      return;
    }
    if (w2 === 'default') {
      cur.next();
      const start = cur.pos();
      while (!cur.eof()) cur.next();
      if (cur.pos() > start) col.default = rawText(cur, start, cur.pos());
      return;
    }
    if (w2 === 'data') {
      cur.next();
      if (isWord(cur.peek(), 'type')) {
        cur.next();
        setColumnType(schema, st, table, col, cur, file, dialect);
      }
      return;
    }
    return; // SET STATISTICS / STORAGE / (...): ignored
  }
  if (w === 'drop') {
    cur.next();
    const w2 = wordOf(cur.peek());
    if (w2 === 'not') {
      cur.next();
      if (isWord(cur.peek(), 'null')) {
        cur.next();
        col.nullable = true;
      }
      return;
    }
    if (w2 === 'default') {
      cur.next();
      col.default = null;
      return;
    }
    return;
  }
  if (w === 'type') {
    cur.next();
    setColumnType(schema, st, table, col, cur, file, dialect);
    return;
  }
}

function setColumnType(schema, st, table, col, cur, file, dialect) {
  const start = cur.pos();
  let depth = 0;
  while (!cur.eof()) {
    const t = cur.peek();
    if (isPunct(t, '(') || isPunct(t, '[')) depth++;
    else if (isPunct(t, ')') || isPunct(t, ']')) depth--;
    else if (depth === 0 && isWord(t, 'using')) break;
    cur.next();
  }
  if (cur.pos() > start) col.type = rawText(cur, start, cur.pos());
  while (!cur.eof()) cur.next(); // USING ...
  col.enum = null;
  matchColumnEnums(schema, table);
}

function renameTable(schema, table, newIdent, st, file) {
  const newId = tableId(newIdent.schema, newIdent.name);
  if (findTable(schema, newId) && !idEq(newId, table.id)) {
    warn(schema, file, st.line, `cannot rename "${table.name}" to "${newIdent.name}": a table with that name exists`);
    return;
  }
  const oldId = table.id;
  const oldName = table.name;
  table.name = newIdent.name;
  if (newIdent.schema) table.schema = newIdent.schema;
  table.id = newId;
  // MySQL inline enums are named table.column: follow the rename
  for (const e of schema.enums) {
    if (e.name === e.id && typeof e.id === 'string' && e.id.startsWith(`${oldName}.`)) {
      const oldEnumId = e.id;
      e.id = newIdent.name + e.id.slice(oldName.length);
      e.name = e.id;
      for (const t of schema.tables) {
        for (const c of t.columns) if (c.enum && idEq(c.enum, oldEnumId)) c.enum = e.id;
      }
    }
  }
  // follow through: foreign keys, view dependencies, function bodies.
  // file/line stay where the table was created.
  for (const other of schema.tables) {
    for (const fk of other.foreignKeys) {
      if (idEq(fk.refTable, oldId)) fk.refTable = newId;
    }
    if (other.dependsOn) other.dependsOn = other.dependsOn.map((d) => (idEq(d, oldId) ? newId : d));
  }
  for (const f of schema.functions) {
    if (f.tables) f.tables = f.tables.map((t) => (idEq(t, oldId) ? newId : t));
  }
}

function setTableSchema(schema, table, newSchema) {
  const oldId = table.id;
  const newId = tableId(newSchema, table.name);
  table.schema = newSchema;
  table.id = newId;
  for (const other of schema.tables) {
    for (const fk of other.foreignKeys) {
      if (idEq(fk.refTable, oldId)) fk.refTable = newId;
    }
    if (other.dependsOn) other.dependsOn = other.dependsOn.map((d) => (idEq(d, oldId) ? newId : d));
  }
  for (const f of schema.functions) {
    if (f.tables) f.tables = f.tables.map((t) => (idEq(t, oldId) ? newId : t));
  }
}

function renameColumn(schema, table, oldName, newName, st, file, dialect) {
  const col = findColumn(table, oldName);
  if (!col) {
    warn(schema, file, st.line, `column "${oldName}" not found on table "${table.name}"`);
    return;
  }
  if (findColumn(table, newName) && !sameName(oldName, newName)) {
    warn(schema, file, st.line, `cannot rename "${oldName}" to "${newName}": a column with that name exists`);
    return;
  }
  col.name = newName;
  table.primaryKey = table.primaryKey.map((c) => (c === oldName ? newName : c));
  for (const fk of table.foreignKeys) fk.columns = fk.columns.map((c) => (c === oldName ? newName : c));
  for (const u of table.uniques) u.columns = u.columns.map((c) => (c === oldName ? newName : c));
  for (const i of table.indexes) i.columns = i.columns.map((c) => (c === oldName ? newName : c));
  for (const c of table.checks) c.expression = renameInExpr(c.expression, oldName, newName, dialect);
  for (const p of table.policies) {
    if (p.using) p.using = renameInExpr(p.using, oldName, newName, dialect);
    if (p.check) p.check = renameInExpr(p.check, oldName, newName, dialect);
  }
  for (const other of schema.tables) {
    if (other === table) continue;
    for (const fk of other.foreignKeys) {
      if (idEq(fk.refTable, table.id)) fk.refColumns = fk.refColumns.map((c) => (c === oldName ? newName : c));
    }
  }
}

function actionRename(schema, st, table, cur, file, dialect) {
  cur.next(); // rename
  const w = wordOf(cur.peek());
  if (w === 'to') {
    cur.next();
    const n = readIdent(cur);
    if (n) renameTable(schema, table, n, st, file);
    return;
  }
  if (w === 'constraint') {
    cur.next();
    const a = readNamePart(cur);
    if (isWord(cur.peek(), 'to')) {
      cur.next();
      const b = readNamePart(cur);
      if (a && b) {
        for (const fk of table.foreignKeys) if (fk.name === a.name) fk.name = b.name;
        for (const u of table.uniques) if (u.name === a.name) u.name = b.name;
        for (const c of table.checks) if (c.name === a.name) c.name = b.name;
      }
    }
    return;
  }
  if (w === 'index' || w === 'key') {
    cur.next();
    const a = readNamePart(cur);
    if (isWord(cur.peek(), 'to')) {
      cur.next();
      const b = readNamePart(cur);
      if (a && b) {
        for (const i of table.indexes) if (i.name === a.name) i.name = b.name;
        if (dialect === 'mysql') for (const u of table.uniques) if (u.name === a.name) u.name = b.name;
      }
    }
    return;
  }
  if (w === 'column') cur.next();
  const a = readNamePart(cur);
  if (!a) throw new Error('RENAME without a name');
  if (isWord(cur.peek(), 'to')) {
    cur.next();
    const b = readNamePart(cur);
    if (b) renameColumn(schema, table, a.name, b.name, st, file, dialect);
  }
}

function actionModify(schema, st, table, cur, file, dialect, isChange) {
  cur.next(); // modify | change
  if (isWord(cur.peek(), 'column')) cur.next();
  let oldName = null;
  if (isChange) {
    const a = readNamePart(cur);
    if (!a) throw new Error('CHANGE without a column name');
    oldName = a.name;
  }
  // split off a trailing FIRST / AFTER x
  const rest = cur.tokens.slice(cur.pos());
  let cut = rest.length;
  {
    let depth = 0;
    for (let k = 0; k < rest.length; k++) {
      const t = rest[k];
      if (isPunct(t, '(')) depth++;
      else if (isPunct(t, ')')) depth--;
      else if (depth === 0 && t.type === 'word' && (t.value.toLowerCase() === 'first' || t.value.toLowerCase() === 'after')) {
        cut = k;
        break;
      }
    }
  }
  const col = parseColumnDef(schema, st, table, new Cur(rest.slice(0, cut), st.text), file, dialect);
  if (!col) return;

  if (isChange && oldName && !sameName(oldName, col.name)) {
    renameColumn(schema, table, oldName, col.name, st, file, dialect);
  }
  const target = findColumn(table, col.name);
  if (!target) {
    warn(schema, file, st.line, `column "${isChange ? oldName : col.name}" not found on table "${table.name}"`);
    return;
  }
  const idx = table.columns.indexOf(target);
  table.columns[idx] = col;
  if (col.primaryKey) {
    if (!table.primaryKey.some((c) => sameName(c, col.name))) table.primaryKey.push(col.name);
  } else {
    table.primaryKey = table.primaryKey.filter((c) => !sameName(c, col.name));
  }
  matchColumnEnums(schema, table);

  // FIRST / AFTER repositioning
  const tail = new Cur(rest.slice(cut), st.text);
  if (isWord(tail.peek(), 'first')) {
    tail.next();
    table.columns.splice(idx, 1);
    table.columns.unshift(col);
  } else if (isWord(tail.peek(), 'after')) {
    tail.next();
    const a = readNamePart(tail);
    if (a) {
      table.columns.splice(idx, 1);
      const at = table.columns.findIndex((c) => sameName(c.name, a.name));
      table.columns.splice(at < 0 ? table.columns.length : at + 1, 0, col);
    }
  }
}

// ---------------------------------------------------------------------------
// DROP TABLE / RENAME TABLE
// ---------------------------------------------------------------------------

function dropTable(schema, st, cur, file, dialect) {
  cur.next(); // table
  const ifExists = readIfExists(cur);
  const names = [];
  while (!cur.eof()) {
    const ident = readIdent(cur);
    if (ident) names.push(ident);
    if (isPunct(cur.peek(), ',')) {
      cur.next();
      continue;
    }
    break;
  }
  let cascade = false;
  if (isWord(cur.peek(), 'cascade')) {
    cur.next();
    cascade = true;
  } else if (isWord(cur.peek(), 'restrict')) {
    cur.next();
  }
  for (const ident of names) {
    const table = findTable(schema, tableId(ident.schema, ident.name));
    if (!table) {
      if (!ifExists) warn(schema, file, st.line, `table "${ident.name}" not found`);
      continue;
    }
    schema.tables = schema.tables.filter((t) => t !== table);
    if (cascade) {
      // dependent foreign keys and view dependencies go too
      for (const other of schema.tables) {
        other.foreignKeys = other.foreignKeys.filter((fk) => !idEq(fk.refTable, table.id));
        if (other.dependsOn) other.dependsOn = other.dependsOn.filter((d) => !idEq(d, table.id));
      }
      for (const f of schema.functions) {
        if (f.tables) f.tables = f.tables.filter((t) => !idEq(t, table.id));
      }
    }
    // Without CASCADE the references stay and resolve at finalize time:
    // a rebuilt table (SQLite pattern) takes them over, otherwise the ref
    // becomes an external table.
  }
}

function renameTableStatement(schema, st, cur, file, dialect) {
  cur.next(); // rename
  if (!isWord(cur.peek(), 'table')) throw new Error('RENAME without TABLE');
  cur.next();
  while (!cur.eof()) {
    const a = readIdent(cur);
    if (!a) break;
    if (!isWord(cur.peek(), 'to')) throw new Error('RENAME TABLE without TO');
    cur.next();
    const b = readIdent(cur);
    if (!b) throw new Error('RENAME TABLE without a new name');
    const table = findTable(schema, a.schema ? tableId(a.schema, a.name) : a.name);
    if (!table) warn(schema, file, st.line, `RENAME TABLE on unknown table "${a.name}"`);
    else renameTable(schema, table, b, st, file);
    if (isPunct(cur.peek(), ',')) {
      cur.next();
      continue;
    }
    break;
  }
}

// ---------------------------------------------------------------------------
// types (enums)
// ---------------------------------------------------------------------------

function findEnum(schema, ident) {
  const id = tableId(ident.schema, ident.name);
  return (
    schema.enums.find((e) => idEq(e.id, id)) ||
    (!ident.schema ? schema.enums.find((e) => idEq(e.name, ident.name) || idEq(e.id, ident.name)) : null) ||
    null
  );
}

function createType(schema, st, cur, file, dialect) {
  cur.next(); // type
  const ident = readIdent(cur);
  if (!ident) throw new Error('CREATE TYPE without a name');
  if (isWord(cur.peek(), 'as') && isWord(cur.peek(1), 'enum')) {
    cur.next();
    cur.next();
    const id = tableId(ident.schema, ident.name);
    if (schema.enums.some((e) => idEq(e.id, id))) {
      warn(schema, file, st.line, `type "${ident.name}" already exists, CREATE TYPE skipped`);
      return;
    }
    const values = [];
    if (isPunct(cur.peek(), '(')) {
      const inside = readParenTokens(cur);
      for (const p of splitTopLevel(inside, ',')) {
        const c = new Cur(p, st.text);
        const s = c.peek();
        if (s && s.type === 'string') values.push(s.value);
      }
    }
    schema.enums.push({ id, name: ident.name, values, file: file ?? null, line: st.line });
    for (const t of schema.tables) matchColumnEnums(schema, t);
    return;
  }
  // composite / base / shell types: not read
  while (!cur.eof()) cur.next();
}

function alterType(schema, st, cur, file, dialect) {
  cur.next(); // type
  const ident = readIdent(cur);
  if (!ident) throw new Error('ALTER TYPE without a name');
  const e = findEnum(schema, ident);
  const w = wordOf(cur.peek());
  if (!e) {
    while (!cur.eof()) cur.next();
    return;
  }
  if (w === 'add') {
    cur.next();
    if (isWord(cur.peek(), 'value')) cur.next();
    readIfNotExists(cur);
    const s = cur.peek();
    if (!s || s.type !== 'string') throw new Error('ALTER TYPE ADD VALUE without a value');
    cur.next();
    const value = s.value;
    if (e.values.includes(value)) return;
    let pos = e.values.length;
    if (isWord(cur.peek(), 'before') || isWord(cur.peek(), 'after')) {
      const where = wordOf(cur.peek());
      cur.next();
      const o = cur.peek();
      if (o && o.type === 'string') {
        cur.next();
        const idx = e.values.indexOf(o.value);
        if (idx >= 0) pos = where === 'before' ? idx : idx + 1;
      }
    }
    e.values.splice(pos, 0, value);
    return;
  }
  if (w === 'rename') {
    cur.next();
    if (isWord(cur.peek(), 'value')) {
      cur.next();
      const a = cur.peek();
      if (!a || a.type !== 'string') throw new Error('RENAME VALUE without a value');
      cur.next();
      if (isWord(cur.peek(), 'to')) cur.next();
      const b = cur.peek();
      if (!b || b.type !== 'string') throw new Error('RENAME VALUE without a new value');
      cur.next();
      const idx = e.values.indexOf(a.value);
      if (idx >= 0) e.values[idx] = b.value;
      return;
    }
    if (isWord(cur.peek(), 'to')) {
      cur.next();
      const n = readIdent(cur);
      if (n) {
        const oldId = e.id;
        e.id = tableId(n.schema ?? ident.schema, n.name);
        e.name = n.name;
        for (const t of schema.tables) {
          for (const c of t.columns) if (c.enum && idEq(c.enum, oldId)) c.enum = e.id;
        }
      }
      return;
    }
    return;
  }
  if (w === 'set') {
    cur.next();
    if (isWord(cur.peek(), 'schema')) {
      cur.next();
      const s = readNamePart(cur);
      if (s) {
        const oldId = e.id;
        e.id = tableId(s.name, e.name);
        for (const t of schema.tables) {
          for (const c of t.columns) if (c.enum && idEq(c.enum, oldId)) c.enum = e.id;
        }
      }
    }
    return;
  }
  while (!cur.eof()) cur.next(); // OWNER TO etc
}

function dropType(schema, st, cur, file, dialect) {
  cur.next(); // type
  const ifExists = readIfExists(cur);
  const ident = readIdent(cur);
  if (!ident) throw new Error('DROP TYPE without a name');
  const id = tableId(ident.schema, ident.name);
  const before = schema.enums.length;
  schema.enums = schema.enums.filter((e) => !idEq(e.id, id) && (ident.schema ? true : !idEq(e.name, ident.name)));
  if (schema.enums.length === before && !ifExists) warn(schema, file, st.line, `type "${ident.name}" not found`);
  for (const t of schema.tables) {
    for (const c of t.columns) if (c.enum && idEq(c.enum, id)) c.enum = null;
  }
}

// ---------------------------------------------------------------------------
// functions
// ---------------------------------------------------------------------------

const FUNCTION_CLAUSE_WORDS = new Set([
  'language', 'immutable', 'stable', 'volatile', 'security', 'set', 'as', 'cost',
  'rows', 'parallel', 'leakproof', 'strict', 'called', 'external', 'transform',
  'support', 'window', 'returns', 'deterministic', 'contains', 'no', 'reads',
  'modifies', 'comment', 'sql', 'binary',
]);

function createFunction(schema, st, cur, file, dialect, opts) {
  cur.next(); // function | procedure
  const ident = readIdent(cur);
  if (!ident) throw new Error('CREATE FUNCTION without a name');
  if (isPunct(cur.peek(), '(')) readParenTokens(cur); // arguments
  const id = tableId(ident.schema, ident.name);
  let language = null;
  let securityDefiner = false;
  let searchPathSet = false;
  let returns = null;
  let body = null;

  while (!cur.eof()) {
    const w = wordOf(cur.peek());
    if (w === 'returns') {
      cur.next();
      const start = cur.pos();
      let depth = 0;
      while (!cur.eof()) {
        const t = cur.peek();
        if (isPunct(t, '(')) depth++;
        else if (isPunct(t, ')')) depth--;
        else if (depth === 0 && t.type === 'word' && FUNCTION_CLAUSE_WORDS.has(t.value.toLowerCase())) break;
        cur.next();
      }
      returns = rawText(cur, start, cur.pos());
      continue;
    }
    if (w === 'language') {
      cur.next();
      const l = readNamePart(cur);
      if (l) language = l.name.toLowerCase();
      continue;
    }
    if (w === 'security') {
      cur.next();
      if (isWord(cur.peek(), 'definer')) {
        cur.next();
        securityDefiner = true;
      } else if (isWord(cur.peek(), 'invoker')) {
        cur.next();
      }
      continue;
    }
    if (w === 'set') {
      cur.next();
      if (isWord(cur.peek(), 'search_path')) {
        cur.next();
        searchPathSet = true;
      }
      if (isPunct(cur.peek(), '=') || isWord(cur.peek(), 'to') || isWord(cur.peek(), 'from')) cur.next();
      while (!cur.eof()) {
        const t = cur.peek();
        if (t.type === 'word' && FUNCTION_CLAUSE_WORDS.has(t.value.toLowerCase())) break;
        cur.next();
      }
      continue;
    }
    if (w === 'as') {
      cur.next();
      const s = cur.peek();
      if (s && s.type === 'string') {
        body = s.value;
        cur.next();
      }
      if (cur.peek() && cur.peek().type === 'string') cur.next(); // C link symbol
      continue;
    }
    if (dialect === 'mysql' && (w === 'begin' || w === 'return') && body === null) {
      body = rawText(cur, cur.pos(), cur.tokens.length);
      break;
    }
    cur.next(); // immutable, stable, cost, comment '...', ...
  }

  const tables = body
    ? findTableRefs(schema, tokenize(body, dialect), ident.schema ?? defaultSchema(dialect), dialect, ['from', 'join', 'into', 'update'])
    : [];
  const fn = {
    id,
    name: ident.name,
    language,
    securityDefiner,
    searchPathSet,
    returns,
    tables,
    file: file ?? null,
    line: st.line,
  };
  const existing = schema.functions.find((f) => idEq(f.id, id));
  if (existing) {
    if (!opts.orReplace) {
      warn(schema, file, st.line, `function "${ident.name}" already exists, CREATE FUNCTION skipped`);
      return;
    }
    Object.assign(existing, fn);
    return;
  }
  schema.functions.push(fn);
}

function dropFunction(schema, st, cur, file, dialect) {
  cur.next(); // function | procedure
  const ifExists = readIfExists(cur);
  const ident = readIdent(cur);
  if (!ident) throw new Error('DROP FUNCTION without a name');
  if (isPunct(cur.peek(), '(')) readParenTokens(cur); // argument types
  while (!cur.eof()) cur.next();
  const id = tableId(ident.schema, ident.name);
  const before = schema.functions.length;
  schema.functions = schema.functions.filter(
    (f) => !idEq(f.id, id) && (ident.schema ? true : !idEq(f.name, ident.name))
  );
  if (schema.functions.length === before && !ifExists) warn(schema, file, st.line, `function "${ident.name}" not found`);
}

// ---------------------------------------------------------------------------
// triggers
// ---------------------------------------------------------------------------

function createTrigger(schema, st, cur, file, dialect, opts) {
  cur.next(); // trigger
  const nameIdent = readIdent(cur);
  if (!nameIdent) throw new Error('CREATE TRIGGER without a name');
  const triggerName = nameIdent.name;
  let timing = null;
  const w = wordOf(cur.peek());
  if (w === 'before' || w === 'after') {
    timing = w;
    cur.next();
  } else if (w === 'instead') {
    cur.next();
    if (isWord(cur.peek(), 'of')) {
      cur.next();
      timing = 'instead of';
    }
  }
  const events = [];
  while (!cur.eof()) {
    const ew = wordOf(cur.peek());
    if (ew === 'insert' || ew === 'update' || ew === 'delete' || ew === 'truncate') {
      events.push(ew);
      cur.next();
      continue;
    }
    if (ew === 'or') {
      cur.next();
      continue;
    }
    if (ew === 'of') {
      // UPDATE OF col, col
      cur.next();
      while (!cur.eof() && !isWord(cur.peek(), 'on')) cur.next();
      continue;
    }
    break;
  }
  if (!isWord(cur.peek(), 'on')) throw new Error('CREATE TRIGGER without ON');
  cur.next();
  const tableIdent = readIdent(cur);
  if (!tableIdent) throw new Error('CREATE TRIGGER without a table');
  const table = findTable(schema, tableIdent.schema ? tableId(tableIdent.schema, tableIdent.name) : tableIdent.name);
  if (!table) {
    warn(schema, file, st.line, `trigger "${triggerName}" on unknown table "${tableIdent.name}"`);
    return;
  }
  let funcName = null;
  while (!cur.eof()) {
    if (isWord(cur.peek(), 'execute')) {
      cur.next();
      if (isWord(cur.peek(), 'function') || isWord(cur.peek(), 'procedure')) cur.next();
      const f = readIdent(cur);
      if (f) funcName = f.name;
      break;
    }
    cur.next();
  }
  const trigger = { name: triggerName, timing, events, function: funcName };
  const existing = table.triggers.find((t) => t.name === triggerName);
  if (existing) Object.assign(existing, trigger);
  else table.triggers.push(trigger);
}

function dropTrigger(schema, st, cur, file, dialect) {
  cur.next(); // trigger
  const ifExists = readIfExists(cur);
  const nameIdent = readIdent(cur);
  if (!nameIdent) throw new Error('DROP TRIGGER without a name');
  if (!isWord(cur.peek(), 'on')) throw new Error('DROP TRIGGER without ON');
  cur.next();
  const tableIdent = readIdent(cur);
  const table = tableIdent
    ? findTable(schema, tableIdent.schema ? tableId(tableIdent.schema, tableIdent.name) : tableIdent.name)
    : null;
  if (!table) {
    if (!ifExists) warn(schema, file, st.line, `trigger "${nameIdent.name}" on unknown table`);
    return;
  }
  const before = table.triggers.length;
  table.triggers = table.triggers.filter((t) => t.name !== nameIdent.name);
  if (before === table.triggers.length && !ifExists) warn(schema, file, st.line, `trigger "${nameIdent.name}" not found`);
}

// ---------------------------------------------------------------------------
// policies and RLS
// ---------------------------------------------------------------------------

function readRoles(cur) {
  const roles = [];
  while (!cur.eof()) {
    const t = cur.peek();
    if (isNameToken(t)) {
      const v = String(t.value).toLowerCase();
      if (['using', 'with', 'as', 'for', 'to', 'rename'].includes(v)) break;
      roles.push(t.value);
      cur.next();
      continue;
    }
    if (isPunct(t, ',')) {
      cur.next();
      continue;
    }
    break;
  }
  return roles;
}

function readParenExpr(cur, st) {
  if (!isPunct(cur.peek(), '(')) return null;
  const inside = readParenTokens(cur);
  const c2 = new Cur(inside, st.text);
  return rawText(c2, 0, inside.length);
}

function createPolicy(schema, st, cur, file, dialect) {
  cur.next(); // policy
  const nameIdent = readIdent(cur);
  if (!nameIdent) throw new Error('CREATE POLICY without a name');
  if (!isWord(cur.peek(), 'on')) throw new Error('CREATE POLICY without ON');
  cur.next();
  const tableIdent = readIdent(cur);
  if (!tableIdent) throw new Error('CREATE POLICY without a table');
  const table = findTable(schema, tableIdent.schema ? tableId(tableIdent.schema, tableIdent.name) : tableIdent.name);
  if (!table) {
    warn(schema, file, st.line, `policy "${nameIdent.name}" on unknown table "${tableIdent.name}"`);
    return;
  }
  const policy = {
    name: nameIdent.name,
    command: 'all',
    permissive: true,
    roles: ['public'],
    using: null,
    check: null,
    file: file ?? null,
    line: st.line,
  };
  while (!cur.eof()) {
    const w = wordOf(cur.peek());
    if (w === 'as') {
      cur.next();
      if (isWord(cur.peek(), 'restrictive')) {
        cur.next();
        policy.permissive = false;
      } else if (isWord(cur.peek(), 'permissive')) {
        cur.next();
      }
      continue;
    }
    if (w === 'for') {
      cur.next();
      const c = wordOf(cur.peek());
      if (['all', 'select', 'insert', 'update', 'delete'].includes(c)) {
        cur.next();
        policy.command = c;
      }
      continue;
    }
    if (w === 'to') {
      cur.next();
      const roles = readRoles(cur);
      if (roles.length) policy.roles = roles;
      continue;
    }
    if (w === 'using') {
      cur.next();
      policy.using = readParenExpr(cur, st);
      continue;
    }
    if (w === 'with') {
      cur.next();
      if (isWord(cur.peek(), 'check')) {
        cur.next();
        policy.check = readParenExpr(cur, st);
      }
      continue;
    }
    cur.next();
  }
  const existing = table.policies.find((p) => p.name === policy.name);
  if (existing) Object.assign(existing, policy);
  else table.policies.push(policy);
}

function alterPolicy(schema, st, cur, file, dialect) {
  cur.next(); // policy
  const nameIdent = readIdent(cur);
  if (!nameIdent) throw new Error('ALTER POLICY without a name');
  if (!isWord(cur.peek(), 'on')) throw new Error('ALTER POLICY without ON');
  cur.next();
  const tableIdent = readIdent(cur);
  const table = tableIdent
    ? findTable(schema, tableIdent.schema ? tableId(tableIdent.schema, tableIdent.name) : tableIdent.name)
    : null;
  if (!table) {
    warn(schema, file, st.line, 'ALTER POLICY on unknown table');
    return;
  }
  const policy = table.policies.find((p) => p.name === nameIdent.name);
  if (!policy) {
    warn(schema, file, st.line, `policy "${nameIdent.name}" not found on table "${table.name}"`);
    return;
  }
  while (!cur.eof()) {
    const w = wordOf(cur.peek());
    if (w === 'rename') {
      cur.next();
      if (isWord(cur.peek(), 'to')) {
        cur.next();
        const n = readNamePart(cur);
        if (n) policy.name = n.name;
      }
      continue;
    }
    if (w === 'to') {
      cur.next();
      const roles = readRoles(cur);
      if (roles.length) policy.roles = roles;
      continue;
    }
    if (w === 'using') {
      cur.next();
      policy.using = readParenExpr(cur, st);
      continue;
    }
    if (w === 'with') {
      cur.next();
      if (isWord(cur.peek(), 'check')) {
        cur.next();
        policy.check = readParenExpr(cur, st);
      }
      continue;
    }
    cur.next();
  }
}

function dropPolicy(schema, st, cur, file, dialect) {
  cur.next(); // policy
  const ifExists = readIfExists(cur);
  const nameIdent = readIdent(cur);
  if (!nameIdent) throw new Error('DROP POLICY without a name');
  if (!isWord(cur.peek(), 'on')) throw new Error('DROP POLICY without ON');
  cur.next();
  const tableIdent = readIdent(cur);
  const table = tableIdent
    ? findTable(schema, tableIdent.schema ? tableId(tableIdent.schema, tableIdent.name) : tableIdent.name)
    : null;
  if (!table) {
    if (!ifExists) warn(schema, file, st.line, 'DROP POLICY on unknown table');
    return;
  }
  const before = table.policies.length;
  table.policies = table.policies.filter((p) => p.name !== nameIdent.name);
  if (before === table.policies.length && !ifExists) warn(schema, file, st.line, `policy "${nameIdent.name}" not found`);
}

// ---------------------------------------------------------------------------
// COMMENT ON
// ---------------------------------------------------------------------------

function readCommentValue(cur) {
  if (!isWord(cur.peek(), 'is')) throw new Error('COMMENT ON without IS');
  cur.next();
  const v = cur.peek();
  if (v && v.type === 'string') {
    cur.next();
    return v.value;
  }
  if (isWord(v, 'null')) {
    cur.next();
    return null;
  }
  throw new Error('COMMENT ON without a value');
}

function commentOn(schema, st, cur, file, dialect) {
  cur.next(); // comment
  if (!isWord(cur.peek(), 'on')) throw new Error('COMMENT without ON');
  cur.next();
  const w = wordOf(cur.peek());
  if (w === 'table' || w === 'view' || w === 'materialized') {
    cur.next();
    if (w === 'materialized' && isWord(cur.peek(), 'view')) cur.next();
    const ident = readIdent(cur);
    if (!ident) throw new Error('COMMENT ON without a name');
    const comment = readCommentValue(cur);
    const table = findTable(schema, ident.schema ? tableId(ident.schema, ident.name) : ident.name);
    if (!table) {
      warn(schema, file, st.line, `COMMENT ON unknown table "${ident.name}"`);
      return;
    }
    table.comment = comment;
    return;
  }
  if (w === 'column') {
    cur.next();
    const ident = readIdent(cur);
    if (!ident || ident.parts.length < 2) throw new Error('COMMENT ON COLUMN without a column');
    const comment = readCommentValue(cur);
    const colName = ident.parts[ident.parts.length - 1];
    const tableName = ident.parts[ident.parts.length - 2];
    const tableSchema = ident.parts.length > 2 ? ident.parts[ident.parts.length - 3] : null;
    const table = findTable(schema, tableSchema ? tableId(tableSchema, tableName) : tableName);
    if (!table) {
      warn(schema, file, st.line, `COMMENT ON COLUMN on unknown table "${tableName}"`);
      return;
    }
    const col = findColumn(table, colName);
    if (!col) {
      warn(schema, file, st.line, `COMMENT ON unknown column "${colName}" on table "${table.name}"`);
      return;
    }
    col.comment = comment;
    return;
  }
  // COMMENT ON INDEX / FUNCTION / TYPE / ...: not modeled
  while (!cur.eof()) cur.next();
}

// ---------------------------------------------------------------------------
// DO blocks
// ---------------------------------------------------------------------------

const DDL_FIRST = new Set(['create', 'alter', 'drop', 'comment', 'rename']);
const SILENT_IN_DO = new Set(['insert', 'select', 'update', 'delete', 'set', 'grant', 'revoke', 'truncate']);

function doBlock(schema, st, cur, file, dialect) {
  cur.next(); // do
  let body = null;
  while (!cur.eof()) {
    const t = cur.peek();
    if (t.type === 'string') {
      body = t.value;
      break;
    }
    cur.next();
  }
  if (body === null) return;
  const inner = splitStatements(body, dialect);
  const classified = inner.map((s) => {
    const toks = s.tokens;
    let k = 0;
    let end = toks.length;
    if (k < end && isWord(toks[k], 'begin')) k++;
    if (end > k && isWord(toks[end - 1], 'end')) end--;
    if (k >= end) return { kind: 'ignore', tokens: [] };
    const w = wordOf(toks[k]);
    const tokens = toks.slice(k, end);
    if (!w) return { kind: 'ignore', tokens };
    if (DDL_FIRST.has(w)) return { kind: 'ddl', tokens };
    if (SILENT_IN_DO.has(w)) return { kind: 'ignore', tokens };
    return { kind: 'unknown', tokens };
  });
  if (classified.some((c) => c.kind === 'unknown')) {
    warn(schema, file, st.line, 'DO block contains statements that could not be read; skipped');
    return;
  }
  for (let idx = 0; idx < inner.length; idx++) {
    if (classified[idx].kind !== 'ddl') continue;
    const sub = { text: inner[idx].text, tokens: classified[idx].tokens, line: inner[idx].line };
    try {
      applyStatement(schema, sub, file, dialect);
    } catch (e) {
      warn(schema, file, sub.line, `could not read statement: ${e.message}`);
    }
  }
}

// ---------------------------------------------------------------------------
// statement dispatch
// ---------------------------------------------------------------------------

const SILENT_FIRST = new Set([
  'insert', 'select', 'update', 'delete', 'grant', 'revoke', 'set', 'show',
  'begin', 'commit', 'rollback', 'start', 'copy', 'truncate', 'vacuum', 'analyze',
  'explain', 'prepare', 'execute', 'deallocate', 'listen', 'notify', 'unlisten',
  'lock', 'unlock', 'refresh', 'reindex', 'cluster', 'security', 'call', 'use',
  'flush', 'kill', 'optimize', 'repair', 'checksum', 'pragma', 'attach', 'detach',
  'values', 'with', 'table', 'desc', 'describe', 'savepoint', 'release', 'declare',
  'fetch', 'close', 'open', 'move', 'discard', 'import', 'abort', 'end', 'checkpoint',
]);

const SILENT_CREATE = new Set([
  'schema', 'extension', 'sequence', 'role', 'user', 'database', 'tablespace',
  'publication', 'subscription', 'aggregate', 'cast', 'collation', 'domain',
  'operator', 'class', 'event', 'foreign', 'server', 'transform', 'statistics',
  'access', 'default', 'routine', 'language', 'text', 'full', 'conversion',
]);

const SILENT_ALTER = new Set([
  'sequence', 'schema', 'database', 'role', 'user', 'system', 'default',
  'extension', 'index', 'view', 'materialized', 'function', 'procedure',
  'trigger', 'server', 'foreign', 'publication', 'subscription', 'statistics',
  'tablespace', 'aggregate', 'domain', 'operator', 'collation', 'event',
  'access', 'language', 'routine', 'large',
]);

const SILENT_DROP = new Set([
  'sequence', 'schema', 'extension', 'role', 'user', 'database', 'tablespace',
  'publication', 'subscription', 'aggregate', 'cast', 'collation', 'domain',
  'operator', 'class', 'event', 'foreign', 'server', 'transform', 'statistics',
  'access', 'default', 'routine', 'language', 'text', 'conversion', 'owned',
]);

function dispatchCreate(schema, st, cur, file, dialect) {
  cur.next(); // create
  let orReplace = false;
  while (!cur.eof()) {
    const w = wordOf(cur.peek());
    if (w === 'or') {
      cur.next();
      if (isWord(cur.peek(), 'replace')) {
        cur.next();
        orReplace = true;
      }
      continue;
    }
    if (w === 'temp' || w === 'temporary' || w === 'unlogged') {
      cur.next();
      continue;
    }
    if (w === 'definer') {
      // MySQL CREATE DEFINER=user@host FUNCTION ...
      cur.next();
      if (isPunct(cur.peek(), '=')) cur.next();
      while (!cur.eof() && !['function', 'procedure', 'trigger', 'view', 'event'].includes(wordOf(cur.peek()) || '')) cur.next();
      continue;
    }
    break;
  }
  const w = wordOf(cur.peek());
  if (w === 'table') return createTable(schema, st, cur, file, dialect, { orReplace });
  if (w === 'virtual') {
    cur.next();
    if (isWord(cur.peek(), 'table')) return createVirtualTable(schema, st, cur, file, dialect);
    warn(schema, file, st.line, "don't know how to read CREATE VIRTUAL ...");
    return;
  }
  if (w === 'index') return createIndex(schema, st, cur, file, dialect, { unique: false });
  if (w === 'unique' || w === 'fulltext' || w === 'spatial') {
    const kind = w;
    cur.next();
    if (isWord(cur.peek(), 'index')) {
      return createIndex(schema, st, cur, file, dialect, {
        unique: kind === 'unique',
        method: kind === 'unique' ? null : kind,
      });
    }
    warn(schema, file, st.line, `don't know how to read CREATE ${kind} ...`);
    return;
  }
  if (w === 'materialized') {
    cur.next();
    if (isWord(cur.peek(), 'view')) return createView(schema, st, cur, file, dialect, { orReplace, materialized: true });
    warn(schema, file, st.line, "don't know how to read CREATE MATERIALIZED ...");
    return;
  }
  if (w === 'view') return createView(schema, st, cur, file, dialect, { orReplace, materialized: false });
  if (w === 'type') return createType(schema, st, cur, file, dialect);
  if (w === 'function' || w === 'procedure') return createFunction(schema, st, cur, file, dialect, { orReplace });
  if (w === 'trigger') return createTrigger(schema, st, cur, file, dialect, { orReplace });
  if (w === 'policy') return createPolicy(schema, st, cur, file, dialect);
  if (w && SILENT_CREATE.has(w)) {
    while (!cur.eof()) cur.next();
    return;
  }
  warn(schema, file, st.line, `don't know how to read CREATE ${w ?? (cur.peek() ? cur.peek().raw : '')}`);
}

function dispatchAlter(schema, st, cur, file, dialect) {
  cur.next(); // alter
  const w = wordOf(cur.peek());
  if (w === 'table') return alterTable(schema, st, cur, file, dialect);
  if (w === 'type') return alterType(schema, st, cur, file, dialect);
  if (w === 'policy') return alterPolicy(schema, st, cur, file, dialect);
  if (w && SILENT_ALTER.has(w)) {
    while (!cur.eof()) cur.next();
    return;
  }
  warn(schema, file, st.line, `don't know how to read ALTER ${w ?? (cur.peek() ? cur.peek().raw : '')}`);
}

function dispatchDrop(schema, st, cur, file, dialect) {
  cur.next(); // drop
  const w = wordOf(cur.peek());
  if (w === 'table') return dropTable(schema, st, cur, file, dialect);
  if (w === 'index') return dropIndex(schema, st, cur, file, dialect);
  if (w === 'view') return dropView(schema, st, cur, file, dialect);
  if (w === 'materialized') {
    cur.next();
    if (isWord(cur.peek(), 'view')) return dropView(schema, st, cur, file, dialect);
    warn(schema, file, st.line, "don't know how to read DROP MATERIALIZED ...");
    return;
  }
  if (w === 'type') return dropType(schema, st, cur, file, dialect);
  if (w === 'function' || w === 'procedure') return dropFunction(schema, st, cur, file, dialect);
  if (w === 'trigger') return dropTrigger(schema, st, cur, file, dialect);
  if (w === 'policy') return dropPolicy(schema, st, cur, file, dialect);
  if (w && SILENT_DROP.has(w)) {
    while (!cur.eof()) cur.next();
    return;
  }
  warn(schema, file, st.line, `don't know how to read DROP ${w ?? (cur.peek() ? cur.peek().raw : '')}`);
}

function applyStatement(schema, st, file, dialect) {
  // Note: no truncation at ';' here. The splitter already ends statements at
  // the terminator, so a top-level ';' can only come from a MySQL conditional
  // comment or a DELIMITER body (procedure/trigger), and the readers below
  // tolerate it. Truncating would cut procedure bodies in half.
  const tokens = st.tokens;
  if (!tokens.length) return;
  const cur = new Cur(tokens, st.text);
  const w = wordOf(cur.peek());
  if (!w) return;
  switch (w) {
    case 'create':
      return dispatchCreate(schema, st, cur, file, dialect);
    case 'alter':
      return dispatchAlter(schema, st, cur, file, dialect);
    case 'drop':
      return dispatchDrop(schema, st, cur, file, dialect);
    case 'comment':
      return commentOn(schema, st, cur, file, dialect);
    case 'rename':
      return renameTableStatement(schema, st, cur, file, dialect);
    case 'do':
      return doBlock(schema, st, cur, file, dialect);
    case 'delimiter':
      return; // mysql client command
    default:
      if (SILENT_FIRST.has(w)) return;
      warn(schema, file, st.line, `could not read statement starting with "${cur.peek().raw}"`);
  }
}

// ---------------------------------------------------------------------------
// public API
// ---------------------------------------------------------------------------

// Mutates and returns schema. Statements apply in order; a broken statement
// gives one warning with file and line and the next statements still apply.
export function applySql(schema, sql, { file = null, dialect } = {}) {
  const d = dialect || schema.dialect || 'postgres';
  if (dialect) schema.dialect = d;
  const statements = splitStatements(sql, d);
  for (const st of statements) {
    try {
      applyStatement(schema, st, file, d);
    } catch (e) {
      warn(schema, file, st.line, `could not read statement: ${e.message}`);
    }
  }
  return schema;
}

// Scores typical syntax. Default postgres.
export function detectDialect(sqlTexts) {
  const texts = (Array.isArray(sqlTexts) ? sqlTexts : [sqlTexts]).filter((t) => typeof t === 'string');
  const sql = texts.join('\n');
  if (!sql.trim()) return 'postgres';
  let pg = 0;
  let my = 0;
  let lite = 0;
  const count = (re) => (sql.match(re) || []).length;

  pg += 3 * count(/\$\$/g);
  pg += 2 * count(/::/g);
  pg += 2 * count(/\b(bigserial|smallserial|serial)\b/gi);
  pg += 3 * count(/row level security/gi);
  pg += 3 * count(/create\s+policy/gi);
  pg += 2 * count(/as\s+enum/gi);
  pg += 2 * count(/materialized\s+view/gi);
  pg += 2 * count(/with\s+(out\s+)?time\s+zone/gi);
  pg += 2 * count(/as\s+identity/gi);
  pg += 2 * count(/partition\s+of/gi);
  pg += 2 * count(/plpgsql/gi);
  pg += 2 * count(/\bilike\b/gi);
  pg += 1 * count(/comment\s+on/gi);
  pg += 1 * count(/create\s+extension/gi);
  pg += 1 * count(/\breturning\b/gi);
  pg += 1 * count(/\bpublic\./g);
  pg += 1 * count(/\bboolean\b/gi);

  my += 3 * count(/`/g);
  my += 3 * count(/auto_increment/gi);
  my += 3 * count(/engine\s*=/gi);
  my += 3 * count(/\bdelimiter\b/gi);
  my += 3 * count(/\/\*!/g);
  my += 2 * count(/\bunsigned\b/gi);
  my += 2 * count(/on\s+update\s+current_timestamp/gi);
  my += 2 * count(/\b(tinyint|mediumint|datetime|longtext)\b/gi);
  my += 2 * count(/\b(int|bigint|varchar|char)\(\d+\)/gi);
  my += 1 * count(/^\s*#/gm);
  my += 1 * count(/\bfulltext\b/gi);

  lite += 3 * count(/\bautoincrement\b/gi);
  lite += 3 * count(/without\s+rowid/gi);
  lite += 3 * count(/create\s+virtual\s+table/gi);
  lite += 3 * count(/using\s+fts[345]/gi);
  lite += 2 * count(/\bpragma\b/gi);
  lite += 3 * count(/sqlite_sequence/gi);
  lite += 1 * count(/\bstrict\b/gi);
  lite += 1 * count(/\[[A-Za-z_][A-Za-z0-9_]*\]/g);

  if (my > pg && my > lite) return 'mysql';
  if (lite > pg && lite > my) return 'sqlite';
  return 'postgres';
}
