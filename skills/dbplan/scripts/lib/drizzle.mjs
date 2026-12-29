// Drizzle ORM schema parser. Tokenizes TS/JS and builds a Schema.
// Zero dependencies, Node 18+, never throws on bad input.

import { emptySchema, tableId, defaultSchema } from './model.mjs';

// ---------------------------------------------------------------------------
// TS/JS Tokenizer
// ---------------------------------------------------------------------------

function tokenizeTs(text) {
  const tokens = [];
  let i = 0;
  let line = 1;
  const n = text.length;

  while (i < n) {
    const ch = text[i];

    if (ch === '\n') { tokens.push({ type: 'newline', value: '\n', line }); line++; i++; continue; }
    if (ch === '\r') { i++; continue; }
    if (ch === ' ' || ch === '\t') { i++; continue; }

    if (ch === '/' && i + 1 < n && text[i + 1] === '/') {
      let j = i;
      while (j < n && text[j] !== '\n') j++;
      i = j;
      continue;
    }
    if (ch === '/' && i + 1 < n && text[i + 1] === '*') {
      let j = i + 2;
      while (j < n - 1 && !(text[j] === '*' && text[j + 1] === '/')) {
        if (text[j] === '\n') line++;
        j++;
      }
      i = j + 2;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      let value = '';
      while (j < n && text[j] !== quote) {
        if (text[j] === '\\' && j + 1 < n) { value += text[j + 1]; j += 2; }
        else { value += text[j]; j++; }
      }
      tokens.push({ type: 'string', value, raw: text.slice(i, j + 1), line });
      i = j + 1;
      continue;
    }

    if (ch === '`') {
      let j = i + 1;
      let value = '';
      let depth = 0;
      while (j < n) {
        if (text[j] === '\\' && j + 1 < n) { value += text[j + 1]; j += 2; continue; }
        if (text[j] === '`' && depth === 0) break;
        if (text[j] === '$' && j + 1 < n && text[j + 1] === '{') { depth++; value += '${'; j += 2; continue; }
        if (text[j] === '}' && depth > 0) { depth--; value += '}'; j++; continue; }
        if (text[j] === '\n') line++;
        value += text[j];
        j++;
      }
      tokens.push({ type: 'template', value, raw: text.slice(i, j + 1), line });
      i = j + 1;
      continue;
    }

    if (/[0-9]/.test(ch)) {
      let j = i;
      while (j < n && /[0-9a-fA-FxXoObB._]/.test(text[j])) j++;
      tokens.push({ type: 'number', value: text.slice(i, j), line });
      i = j;
      continue;
    }

    if (/[A-Za-z_$]/.test(ch)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_$]/.test(text[j])) j++;
      tokens.push({ type: 'word', value: text.slice(i, j), line });
      i = j;
      continue;
    }

    const three = text.slice(i, i + 3);
    const two = text.slice(i, i + 2);
    if (three === '...') { tokens.push({ type: 'punct', value: '...', line }); i += 3; continue; }
    if (two === '=>' || two === '===' || two === '!==' || two === '??' || two === '?.' ||
        two === '&&' || two === '||' || two === '++' || two === '--' || two === '+=' ||
        two === '-=' || two === '**' || two === '<<' || two === '>>' || two === '<=' ||
        two === '>=' || two === '==' || two === '!=') {
      tokens.push({ type: 'punct', value: two, line }); i += 2; continue;
    }

    tokens.push({ type: 'punct', value: ch, line });
    i++;
  }

  return tokens;
}

class TsStream {
  constructor(tokens) {
    this.tokens = tokens;
    this.pos = 0;
  }
  peek(offset = 0) { return this.tokens[this.pos + offset] || null; }
  next() { return this.tokens[this.pos++] || null; }
  skipNewlines() {
    while (this.peek() && this.peek().type === 'newline') this.pos++;
  }
  atEnd() { return this.pos >= this.tokens.length; }
  collectBalanced(open, close) {
    const inner = [];
    let depth = 1; // opening bracket already consumed by caller
    while (!this.atEnd()) {
      const t = this.next();
      if (t.value === open) depth++;
      if (t.value === close) {
        depth--;
        if (depth === 0) return inner;
      }
      inner.push(t);
    }
    return inner;
  }
}

// ---------------------------------------------------------------------------
// Column type mapping
// ---------------------------------------------------------------------------

const DRIZZLE_TYPE_MAP = {
  postgres: {
    serial: 'serial', bigserial: 'bigserial', smallserial: 'smallserial',
    integer: 'integer', bigint: 'bigint', smallint: 'smallint',
    text: 'text', varchar: 'varchar', char: 'char',
    boolean: 'boolean', date: 'date', timestamp: 'timestamp', time: 'time',
    json: 'json', jsonb: 'jsonb', uuid: 'uuid',
    numeric: 'numeric', decimal: 'numeric', real: 'real',
    doublePrecision: 'double precision',
    inet: 'inet', cidr: 'cidr', macaddr: 'macaddr',
    bytea: 'bytea', interval: 'interval', point: 'point', line: 'line',
  },
  mysql: {
    serial: 'bigint unsigned not null auto_increment unique',
    int: 'int', integer: 'int', bigint: 'bigint', smallint: 'smallint',
    tinyint: 'tinyint', mediumint: 'mediumint',
    text: 'text', tinytext: 'tinytext', mediumtext: 'mediumtext', longtext: 'longtext',
    varchar: 'varchar', char: 'char',
    boolean: 'tinyint(1)', bool: 'tinyint(1)',
    date: 'date', datetime: 'datetime', timestamp: 'timestamp', time: 'time', year: 'year',
    json: 'json', float: 'float', double: 'double', decimal: 'decimal', numeric: 'decimal',
    blob: 'blob', tinyblob: 'tinyblob', mediumblob: 'mediumblob', longblob: 'longblob',
    binary: 'binary', varbinary: 'varbinary',
  },
  sqlite: {
    integer: 'integer', int: 'integer', bigint: 'integer',
    text: 'text', blob: 'blob', real: 'real', numeric: 'numeric',
    boolean: 'integer', date: 'text', datetime: 'text', timestamp: 'text',
  },
};

function drizzleColumnType(builderName, dialect, config) {
  const map = DRIZZLE_TYPE_MAP[dialect] || DRIZZLE_TYPE_MAP.postgres;
  let base = map[builderName] || builderName;
  if (config && config.length && (base === 'varchar' || base === 'char')) {
    base = `${base}(${config.length})`;
  }
  if (config && config.precision !== undefined && config.scale !== undefined &&
      (base === 'numeric' || base === 'decimal')) {
    base = `${base}(${config.precision},${config.scale})`;
  }
  // timestamp/time with precision
  if (config && config.precision !== undefined && config.scale === undefined &&
      (base === 'timestamp' || base === 'time')) {
    base = `${base}(${config.precision})`;
  }
  // timestamp/time with timezone
  if (config && config.withTimezone && (base === 'timestamp' || base === 'time' ||
      base.startsWith('timestamp(') || base.startsWith('time('))) {
    base = `${base} with time zone`;
  }
  return base;
}

function toSnakeCase(str) {
  return str.replace(/([A-Z])/g, (m, c) => '_' + c.toLowerCase()).replace(/^_/, '');
}

// ---------------------------------------------------------------------------
// Parse a column builder chain from tokens: uuid('id').primaryKey().notNull()
// ---------------------------------------------------------------------------

function parseColumnChain(tokens, dialect, keyName, casing) {
  const s = new TsStream(tokens);
  s.skipNewlines();

  const result = {
    name: keyName,
    keyName: keyName,
    type: 'text',
    nullable: true,
    default: null,
    primaryKey: false,
    unique: false,
    generated: false,
    references: null,
    enumName: null,
  };

  const builderTok = s.next();
  if (!builderTok || builderTok.type !== 'word') return result;
  const builderName = builderTok.value;

  // Builder arguments: (name?, config?)
  let explicitName = null;
  const config = {};
  s.skipNewlines();
  if (s.peek() && s.peek().value === '(') {
    s.next();
    const inner = s.collectBalanced('(', ')');
    parseBuilderArgs(inner, (name, val) => {
      if (name === null && typeof val === 'string' && explicitName === null) {
        explicitName = val;
      } else if (name === 'length') config.length = val;
      else if (name === 'precision') config.precision = val;
      else if (name === 'scale') config.scale = val;
      else if (name === 'enum') result.enumName = val;
      else if (name === null && typeof val === 'object') Object.assign(config, val);
    });
  }

  result.type = result.enumName || drizzleColumnType(builderName, dialect, config);

  if (explicitName) result.name = explicitName;
  else if (casing === 'snake_case') result.name = toSnakeCase(keyName);
  else result.name = keyName;

  // Chained methods
  while (!s.atEnd()) {
    s.skipNewlines();
    const t = s.peek();
    if (!t || t.value !== '.') break;
    s.next();
    s.skipNewlines();
    const methodTok = s.next();
    if (!methodTok || methodTok.type !== 'word') break;
    const methodName = methodTok.value;
    s.skipNewlines();

    let args = [];
    let namedArgs = {};
    if (s.peek() && s.peek().value === '(') {
      s.next();
      const inner = s.collectBalanced('(', ')');
      parseBuilderArgs(inner, (name, val, rawTokens) => {
        if (name === null) args.push({ val, rawTokens });
        else namedArgs[name] = { val, rawTokens };
      });
    }

    switch (methodName) {
      case 'primaryKey':
        result.primaryKey = true;
        result.nullable = false;
        break;
      case 'notNull':
        result.nullable = false;
        break;
      case 'unique':
        result.unique = true;
        break;
      case 'default':
        if (args[0]) result.default = tsValueToSql(args[0].val, args[0].rawTokens);
        break;
      case 'defaultNow':
        result.default = dialect === 'mysql' ? 'CURRENT_TIMESTAMP' : 'now()';
        break;
      case 'defaultRandom':
        result.default = dialect === 'postgres' ? 'gen_random_uuid()' : null;
        break;
      case '$default':
      case '$defaultFn':
        break;
      case 'references': {
        const refArg = args[0];
        if (refArg && refArg.rawTokens) {
          const ref = parseReferenceFromTokens(refArg.rawTokens);
          if (ref) result.references = ref;
        }
        const actionsArg = args[1];
        if (actionsArg && actionsArg.val && typeof actionsArg.val === 'object') {
          if (actionsArg.val.onDelete) {
            result.references = { ...result.references, onDelete: actionsArg.val.onDelete };
          }
          if (actionsArg.val.onUpdate) {
            result.references = { ...result.references, onUpdate: actionsArg.val.onUpdate };
          }
        }
        break;
      }
      case 'array':
        result.type = result.type + '[]';
        break;
      case 'generatedAlwaysAs':
        result.generated = true;
        if (args[0]) result.default = tsValueToSql(args[0].val, args[0].rawTokens);
        break;
      default:
        break;
    }
  }

  return result;
}

// Parse builder/call arguments, calling back for each arg.
// callback(name, value, rawTokens) - name is null for positional args.
function parseBuilderArgs(tokens, callback) {
  const s = new TsStream(tokens);
  s.skipNewlines();
  while (!s.atEnd()) {
    s.skipNewlines();
    if (s.atEnd()) break;
    const t = s.peek();
    if (t.value === ',') { s.next(); continue; }

    if (t.type === 'word' && s.peek(1) && s.peek(1).value === ':') {
      const name = s.next().value;
      s.next(); // :
      s.skipNewlines();
      const { val, rawTokens } = collectTsValue(s);
      callback(name, val, rawTokens);
    } else {
      const { val, rawTokens } = collectTsValue(s);
      callback(null, val, rawTokens);
    }
    s.skipNewlines();
    if (s.peek() && s.peek().value === ',') s.next();
  }
}

// Collect a single TS value from the stream. Returns { val, rawTokens }.
function collectTsValue(s) {
  s.skipNewlines();
  const rawTokens = [];
  const startPos = s.pos;
  let depth = 0;

  while (!s.atEnd()) {
    const t = s.peek();
    if (!t) break;
    if (t.value === ',' && depth === 0) break;
    if (t.type === 'newline' && depth === 0) {
      let offset = 1;
      while (s.peek(offset) && s.peek(offset).type === 'newline') offset++;
      const next = s.peek(offset);
      if (!next) break;
      if (next.value === '.' || next.value === ',') { s.next(); continue; }
      break;
    }
    if (t.value === '(' || t.value === '[' || t.value === '{') depth++;
    if (t.value === ')' || t.value === ']' || t.value === '}') {
      if (depth === 0) break;
      depth--;
    }
    rawTokens.push(s.next());
  }

  const val = parseTsValueFromTokens(rawTokens);
  return { val, rawTokens };
}

function parseTsValueFromTokens(tokens) {
  if (tokens.length === 0) return null;
  const s = new TsStream(tokens);
  s.skipNewlines();
  const t = s.peek();
  if (!t) return null;

  if (t.type === 'string') return t.value;
  if (t.type === 'number') return parseFloat(t.value);
  if (t.type === 'template') return t.value;

  if (t.type === 'word') {
    if (t.value === 'true') return true;
    if (t.value === 'false') return false;
    if (t.value === 'null') return null;
    // Arrow function: () => ... or name => ...
    if (s.peek(1) && s.peek(1).value === '=>') {
      return { __arrow: tokens };
    }
    if (s.peek(1) && s.peek(1).value === '(') {
      // Could be arrow params or a call
      const savePos = s.pos;
      s.next(); // word
      s.next(); // (
      const inner = s.collectBalanced('(', ')');
      s.skipNewlines();
      if (s.peek() && s.peek().value === '=>') {
        return { __arrow: tokens };
      }
      // It's a call: name(...)
      return { __call: t.value, __args: inner };
    }
    return t.value;
  }

  if (t.value === '{') {
    s.next();
    const inner = s.collectBalanced('{', '}');
    return parseObjectFromTokens(inner);
  }
  if (t.value === '[') {
    s.next();
    const inner = s.collectBalanced('[', ']');
    const items = [];
    const is = new TsStream(inner);
    is.skipNewlines();
    while (!is.atEnd()) {
      is.skipNewlines();
      if (is.atEnd()) break;
      if (is.peek().value === ',') { is.next(); continue; }
      const { val } = collectTsValue(is);
      items.push(val);
      is.skipNewlines();
      if (is.peek() && is.peek().value === ',') is.next();
    }
    return items;
  }
  if (t.value === '(') {
    // Could be arrow params
    s.next();
    const inner = s.collectBalanced('(', ')');
    s.skipNewlines();
    if (s.peek() && s.peek().value === '=>') {
      return { __arrow: tokens };
    }
    return parseTsValueFromTokens(inner);
  }

  return null;
}

function parseObjectFromTokens(tokens) {
  const obj = {};
  const s = new TsStream(tokens);
  s.skipNewlines();
  while (!s.atEnd()) {
    s.skipNewlines();
    if (s.atEnd()) break;
    const t = s.peek();
    if (t.value === ',') { s.next(); continue; }
    if (t.value === '...') {
      s.next();
      s.skipNewlines();
      const spreadTok = s.next();
      if (spreadTok) obj['...'] = spreadTok.value;
      s.skipNewlines();
      if (s.peek() && s.peek().value === ',') s.next();
      continue;
    }
    if (t.type === 'word' || t.type === 'string') {
      const key = s.next().value;
      s.skipNewlines();
      if (s.peek() && s.peek().value === ':') {
        s.next();
        s.skipNewlines();
        const { val } = collectTsValue(s);
        obj[key] = val;
      } else {
        obj[key] = key; // shorthand
      }
    } else {
      s.next();
    }
    s.skipNewlines();
    if (s.peek() && s.peek().value === ',') s.next();
  }
  return obj;
}

function tsValueToSql(val, rawTokens) {
  if (val === null || val === undefined) return null;
  if (typeof val === 'string') return `'${val}'`;
  if (typeof val === 'number') return String(val);
  if (typeof val === 'boolean') return val ? 'true' : 'false';
  if (val && val.__call) {
    if (val.__call === 'sql') {
      // sql`...` or sql('...')
      const args = val.__args || [];
      for (const tok of args) {
        if (tok.type === 'template' || tok.type === 'string') return tok.value;
      }
      return null;
    }
    return `${val.__call}()`;
  }
  if (val && val.__arrow && rawTokens) {
    // Look for a template literal in the raw tokens
    for (const tok of rawTokens) {
      if (tok.type === 'template') return tok.value;
      if (tok.type === 'string') return `'${tok.value}'`;
    }
  }
  return null;
}

function parseReferenceFromTokens(tokens) {
  // Tokens like: ( ) => users . id  or  ( ) => schema . users . id
  // Find the arrow, then parse the body
  const s = new TsStream(tokens);
  s.skipNewlines();

  // Skip arrow params
  while (!s.atEnd()) {
    const t = s.peek();
    if (t.value === '=>') { s.next(); break; }
    s.next();
  }
  s.skipNewlines();

  const parts = [];
  while (!s.atEnd()) {
    const t = s.next();
    if (!t) break;
    if (t.type === 'word') parts.push(t.value);
    else if (t.value === '.') continue;
    else break;
  }

  if (parts.length >= 2) {
    return {
      table: parts[parts.length - 2],
      column: parts[parts.length - 1],
      onDelete: null,
      onUpdate: null,
    };
  }
  if (parts.length === 1) {
    return { table: parts[0], column: 'id', onDelete: null, onUpdate: null };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Collect tokens of a value within an object literal (until , or } at depth 0)
// ---------------------------------------------------------------------------

function collectObjectValueTokens(s) {
  const tokens = [];
  let depth = 0;
  while (!s.atEnd()) {
    const t = s.peek();
    if (!t) break;
    if (t.value === ',' && depth === 0) break;
    if (t.value === '}' && depth === 0) break;
    if (t.type === 'newline' && depth === 0) {
      let offset = 1;
      while (s.peek(offset) && s.peek(offset).type === 'newline') offset++;
      const next = s.peek(offset);
      if (!next) break;
      if (next.value === '.' || next.value === ',') { s.next(); continue; }
      break;
    }
    if (t.value === '(' || t.value === '[' || t.value === '{') depth++;
    if (t.value === ')' || t.value === ']' || t.value === '}') depth--;
    tokens.push(s.next());
  }
  return tokens;
}

// ---------------------------------------------------------------------------
// Parse columns object from raw tokens: { id: uuid('id').primaryKey(), ... }
// ---------------------------------------------------------------------------

function parseColumnsFromTokens(tokens, result, dialect, casing) {
  const s = new TsStream(tokens);
  s.skipNewlines();

  while (!s.atEnd()) {
    s.skipNewlines();
    if (s.atEnd()) break;
    const t = s.peek();
    if (t.value === ',') { s.next(); continue; }

    // Spread: ...timestamps
    if (t.value === '...') {
      s.next();
      s.skipNewlines();
      const spreadTok = s.next();
      if (spreadTok && spreadTok.type === 'word') {
        result.spreads = result.spreads || [];
        result.spreads.push({ name: spreadTok.value, index: result.columns.length });
      }
      s.skipNewlines();
      if (s.peek() && s.peek().value === ',') s.next();
      continue;
    }

    if (t.type === 'word' || t.type === 'string') {
      const key = s.next().value;
      s.skipNewlines();
      if (s.peek() && s.peek().value === ':') {
        s.next();
        s.skipNewlines();
        const valTokens = collectObjectValueTokens(s);
        const col = parseColumnChain(valTokens, dialect, key, casing);
        result.columns.push(col);
      }
    } else {
      s.next();
    }
    s.skipNewlines();
    if (s.peek() && s.peek().value === ',') s.next();
  }
}

// ---------------------------------------------------------------------------
// Parse extra config items from tokens
// ---------------------------------------------------------------------------

function parseConfigFromTokens(tokens, result, dialect, ctx) {
  const s = new TsStream(tokens);
  s.skipNewlines();
  const t = s.next();
  if (!t || t.type !== 'word') return;
  const funcName = t.value;

  if (funcName === 'index' || funcName === 'uniqueIndex') {
    s.skipNewlines();
    if (!s.peek() || s.peek().value !== '(') return;
    s.next();
    const inner = s.collectBalanced('(', ')');
    let idxName = null;
    parseBuilderArgs(inner, (name, val) => {
      if (name === null && typeof val === 'string' && idxName === null) idxName = val;
    });

    const columns = [];
    let where = null;
    let method = null;
    s.skipNewlines();
    while (s.peek() && s.peek().value === '.') {
      s.next();
      s.skipNewlines();
      const methodTok = s.next();
      if (!methodTok) break;
      s.skipNewlines();
      if (s.peek() && s.peek().value === '(') {
        s.next();
        const mInner = s.collectBalanced('(', ')');
        if (methodTok.value === 'on') {
          parseBuilderArgs(mInner, (name, val, rawTokens) => {
            if (rawTokens) {
              // Could be t.column or table.column or sql``
              const colName = extractColumnName(rawTokens, ctx);
              if (colName) columns.push(colName);
            }
          });
        } else if (methodTok.value === 'where') {
          for (const tok of mInner) {
            if (tok.type === 'template') { where = ctx ? resolveSqlTemplate(tok.value, ctx) : tok.value; break; }
          }
        } else if (methodTok.value === 'using') {
          for (const tok of mInner) {
            if (tok.type === 'word') { method = tok.value; break; }
            if (tok.type === 'template') { method = ctx ? resolveSqlTemplate(tok.value, ctx) : tok.value; break; }
          }
        }
      }
      s.skipNewlines();
    }

    result.indexes.push({
      name: idxName,
      columns,
      unique: funcName === 'uniqueIndex',
      where,
      method,
    });
  } else if (funcName === 'primaryKey') {
    s.skipNewlines();
    if (!s.peek() || s.peek().value !== '(') return;
    s.next();
    const inner = s.collectBalanced('(', ')');
    const cols = extractColumnNamesFromTokens(inner, ctx);
    if (cols.length > 0) result.compositePk = cols;
  } else if (funcName === 'foreignKey') {
    s.skipNewlines();
    if (!s.peek() || s.peek().value !== '(') return;
    s.next();
    const inner = s.collectBalanced('(', ')');
    const fk = {
      name: null, columns: [], refTable: null, refColumns: [],
      onDelete: null, onUpdate: null,
    };
    parseBuilderArgs(inner, (name, val, rawTokens) => {
      if (name === null && val && typeof val === 'object' && !val.__arrow && !val.__call) {
        // Config object: { columns: [...], foreignColumns: [...], reference: () => ... }
        if (val.name && typeof val.name === 'string') fk.name = val.name;
        if (val.onDelete && typeof val.onDelete === 'string') fk.onDelete = val.onDelete;
        if (val.onUpdate && typeof val.onUpdate === 'string') fk.onUpdate = val.onUpdate;
        // Extract column references from raw tokens (parsed values lose property access)
        if (rawTokens) {
          const colRefs = extractFkColumnsFromTokens(rawTokens, ctx);
          if (colRefs.columns.length > 0) fk.columns = colRefs.columns;
          if (colRefs.foreignColumns.length > 0) fk.refColumns = colRefs.foreignColumns;
        }
      }
      if (name === 'reference' && rawTokens) {
        const ref = parseReferenceFromTokens(rawTokens);
        if (ref) {
          fk.refTable = ref.table;
          if (fk.refColumns.length === 0) fk.refColumns = [ctx ? resolveColumnRef(ref.column, ctx.columnMap) : ref.column];
        }
      }
    });
    // Also check for object config as first positional arg
    if (fk.columns.length > 0 || fk.refTable) {
      result.foreignKeys.push(fk);
    }
  } else if (funcName === 'check') {
    s.skipNewlines();
    if (!s.peek() || s.peek().value !== '(') return;
    s.next();
    const inner = s.collectBalanced('(', ')');
    let name = null;
    let expression = null;
    let posIdx = 0;
    parseBuilderArgs(inner, (argName, val, rawTokens) => {
      if (argName === null) {
        if (posIdx === 0 && typeof val === 'string') name = val;
        else if (posIdx === 1 && rawTokens) {
          for (const tok of rawTokens) {
            if (tok.type === 'template') { expression = ctx ? resolveSqlTemplate(tok.value, ctx) : tok.value; break; }
            if (tok.type === 'string') { expression = tok.value; break; }
          }
        }
        posIdx++;
      }
    });
    result.checks.push({ name, expression });
  } else if (funcName === 'pgPolicy') {
    s.skipNewlines();
    if (!s.peek() || s.peek().value !== '(') return;
    s.next();
    const inner = s.collectBalanced('(', ')');
    const policy = {
      name: null, command: 'all', permissive: true, roles: ['public'],
      using: null, check: null, file: result.file, line: result.line,
    };
    let posIdx = 0;
    parseBuilderArgs(inner, (name, val, rawTokens) => {
      if (name === null) {
        if (posIdx === 0 && typeof val === 'string') policy.name = val;
        else if (posIdx === 1 && val && typeof val === 'object') {
          if (val.for && typeof val.for === 'string') policy.command = val.for;
          if (val.to && typeof val.to === 'string') policy.roles = [val.to];
          if (val.as && typeof val.as === 'string') policy.permissive = val.as !== 'restrictive';
          if (val.using && rawTokens) {
            for (const tok of rawTokens) {
              if (tok.type === 'template') { policy.using = ctx ? resolveSqlTemplate(tok.value, ctx) : tok.value; break; }
            }
          }
          if (val.withCheck && rawTokens) {
            for (const tok of rawTokens) {
              if (tok.type === 'template') { policy.check = ctx ? resolveSqlTemplate(tok.value, ctx) : tok.value; break; }
            }
          }
        }
        posIdx++;
      }
    });
    result.policies.push(policy);
  }
}

// Resolve a property access like t.authorId or users.emailAddress to the
// database column name using the column map (keyName -> db name).
// Returns the db name, or the original property name if not found.
function resolveColumnRef(propName, columnMap) {
  if (!columnMap) return propName;
  return columnMap.get(propName) || propName;
}

// Replace ${t.col} and ${tableVar.col} references in a sql`` template string
// with database column names. The callback param prefix (e.g. t.) is dropped;
// a table variable prefix (e.g. users.) is kept.
function resolveSqlTemplate(template, ctx) {
  if (!template || !ctx) return template;
  const { columnMap, callbackParam, tableVarName } = ctx;
  if (!columnMap) return template;

  return template.replace(/\$\{\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\.\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\}/g,
    (match, prefix, prop) => {
      const dbName = resolveColumnRef(prop, columnMap);
      if (prefix === callbackParam) {
        return dbName;
      }
      if (prefix === tableVarName) {
        return `${prefix}.${dbName}`;
      }
      // Unknown prefix: keep the property name as-is but still try to resolve
      return `${prefix}.${dbName}`;
    });
}

// Extract column references from foreignKey config raw tokens.
// Finds `columns: [t.a, t.b]` and `foreignColumns: [users.id]` patterns.
function extractFkColumnsFromTokens(tokens, ctx) {
  const result = { columns: [], foreignColumns: [] };
  const s = new TsStream(tokens);
  s.skipNewlines();

  while (!s.atEnd()) {
    s.skipNewlines();
    if (s.atEnd()) break;
    const t = s.peek();
    if (t.value === ',') { s.next(); continue; }
    if (t.value === '{') { s.next(); continue; }
    if (t.value === '}') { s.next(); break; }

    if (t.type === 'word') {
      const key = s.next().value;
      s.skipNewlines();
      if (s.peek() && s.peek().value === ':') {
        s.next();
        s.skipNewlines();
        if (s.peek() && s.peek().value === '[') {
          s.next();
          const arrInner = s.collectBalanced('[', ']');
          const cols = extractColumnNamesFromTokens(arrInner, ctx);
          if (key === 'columns') result.columns = cols;
          else if (key === 'foreignColumns') result.foreignColumns = cols;
        } else {
          // Skip non-array value
          const valTokens = collectObjectValueTokens(s);
        }
      }
    } else {
      s.next();
    }
    s.skipNewlines();
    if (s.peek() && s.peek().value === ',') s.next();
  }

  return result;
}

function extractColumnName(tokens, ctx) {
  // tokens like: t . column  or  table . column  or  column
  // Also handles: t.column.desc() or t.column.asc()
  const s = new TsStream(tokens);
  s.skipNewlines();
  const parts = [];
  while (!s.atEnd()) {
    const t = s.next();
    if (!t) break;
    if (t.type === 'word') {
      parts.push(t.value);
      // Check for .desc() or .asc() after this word - skip them
      if (s.peek() && s.peek().value === '.' &&
          s.peek(1) && (s.peek(1).value === 'desc' || s.peek(1).value === 'asc') &&
          s.peek(2) && s.peek(2).value === '(') {
        s.next(); // .
        s.next(); // desc/asc
        s.next(); // (
        s.collectBalanced('(', ')');
      }
    }
    else if (t.value === '.') continue;
    else if (t.type === 'template') {
      // sql`` expression - resolve column refs in the template
      return ctx ? resolveSqlTemplate(t.value, ctx) : t.value;
    }
    else break;
  }
  if (parts.length >= 1) {
    const propName = parts[parts.length - 1];
    return ctx ? resolveColumnRef(propName, ctx.columnMap) : propName;
  }
  return null;
}

// Extract all column names from tokens, handling patterns like:
// t.userId, table.column, [t.a, t.b], { columns: [t.a, t.b] }
function extractColumnNamesFromTokens(tokens, ctx) {
  const cols = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type !== 'word') continue;
    // Skip known non-column words
    if (['columns', 'name', 'foreignColumns', 'reference', 'onDelete', 'onUpdate'].includes(t.value)) continue;
    // Check if followed by . word (pattern: t.column)
    if (tokens[i + 1] && tokens[i + 1].value === '.' && tokens[i + 2] && tokens[i + 2].type === 'word') {
      const propName = tokens[i + 2].value;
      // Skip .desc() / .asc()
      if ((propName === 'desc' || propName === 'asc') && tokens[i + 3] && tokens[i + 3].value === '(') {
        i += 2;
        continue;
      }
      cols.push(ctx ? resolveColumnRef(propName, ctx.columnMap) : propName);
      i += 2; // skip . and column name
    } else if (tokens[i + 1] && tokens[i + 1].value !== '.' && tokens[i + 1].value !== ':' && tokens[i + 1].value !== '(') {
      // Standalone word that's not followed by . : or ( - might be a column name
      // But be careful not to pick up keywords
      if (!['true', 'false', 'null', 'cascade', 'restrict', 'set'].includes(t.value)) {
        // Only add if it looks like a column reference (not a string value)
        const prev = tokens[i - 1];
        if (!prev || prev.value !== ':' && prev.value !== "'") {
          cols.push(ctx ? resolveColumnRef(t.value, ctx.columnMap) : t.value);
        }
      }
    }
  }
  return [...new Set(cols)];
}

// ---------------------------------------------------------------------------
// Parse extra config array from tokens: [index(...).on(...), uniqueIndex(...)]
// ---------------------------------------------------------------------------

function parseConfigArrayFromTokens(tokens, result, dialect, ctx) {
  const s = new TsStream(tokens);
  s.skipNewlines();
  while (!s.atEnd()) {
    s.skipNewlines();
    if (s.atEnd()) break;
    if (s.peek().value === ',') { s.next(); continue; }
    const itemTokens = collectObjectValueTokens(s);
    if (itemTokens.length > 0) {
      parseConfigFromTokens(itemTokens, result, dialect, ctx);
    }
    s.skipNewlines();
    if (s.peek() && s.peek().value === ',') s.next();
  }
}

// Extract table dependencies from a view's .as() definition tokens.
// Handles: qb.select().from(orders).leftJoin(users, ...)
//          sql`select ... from ${orders}`
function extractViewDependencies(tokens, tableVarToId) {
  const deps = new Set();

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];

    // Pattern: .from(varName) or .join(varName) or .leftJoin(varName) etc.
    if (t.type === 'word' &&
        ['from', 'join', 'leftJoin', 'rightJoin', 'innerJoin', 'fullJoin', 'crossJoin'].includes(t.value)) {
      // Check if followed by ( varName )
      if (tokens[i + 1] && tokens[i + 1].value === '(' &&
          tokens[i + 2] && tokens[i + 2].type === 'word') {
        const varName = tokens[i + 2].value;
        const tableId = tableVarToId.get(varName);
        if (tableId) deps.add(tableId);
      }
    }

    // Pattern: ${varName} inside a template literal
    if (t.type === 'template') {
      const re = /\$\{\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\}/g;
      let m;
      while ((m = re.exec(t.value)) !== null) {
        const varName = m[1];
        const tableId = tableVarToId.get(varName);
        if (tableId) deps.add(tableId);
      }
    }
  }

  return [...deps];
}

// ---------------------------------------------------------------------------
// Main parser
// ---------------------------------------------------------------------------

export function parseDrizzle(files) {
  const warnings = [];
  let dialect = 'postgres';
  let casing = null;

  // Detect dialect and casing
  for (const f of files) {
    if (f.file.endsWith('drizzle.config.ts') || f.file.endsWith('drizzle.config.js')) {
      if (/casing:\s*['"]snake_case['"]/.test(f.text)) casing = 'snake_case';
      const dm = f.text.match(/dialect:\s*['"](postgresql|mysql|sqlite)['"]/);
      if (dm) dialect = dm[1] === 'postgresql' ? 'postgres' : dm[1];
      continue;
    }
    if (f.text.includes('drizzle-orm/pg-core')) dialect = 'postgres';
    else if (f.text.includes('drizzle-orm/mysql-core')) dialect = 'mysql';
    else if (f.text.includes('drizzle-orm/sqlite-core')) dialect = 'sqlite';
  }

  const schema = emptySchema(dialect);
  schema.source = 'code';
  schema.warnings = warnings;

  for (const f of files) {
    if (!f.file.endsWith('drizzle.config.ts') && !f.file.endsWith('drizzle.config.js')) {
      schema.sources.push({ file: f.file, kind: 'drizzle' });
    }
  }

  // Collect all exports and parse tables/enums
  const exportsMap = new Map(); // varName -> { tokens, file, line }
  const enums = new Map();      // varName -> { name, values, file, line }
  const tables = [];
  const schemaVars = new Map(); // varName -> schemaName (from pgSchema('x') assignments)
  const creatorVars = new Map(); // varName -> prefix (from pgTableCreator assignments)

  // First pass: collect exports and identify schema variables
  for (const f of files) {
    if (f.file.endsWith('drizzle.config.ts') || f.file.endsWith('drizzle.config.js')) continue;
    const tokens = tokenizeTs(f.text);
    const s = new TsStream(tokens);

    while (!s.atEnd()) {
      const t = s.next();
      if (!t) break;

      let isExport = false;
      if (t.type === 'word' && t.value === 'export') {
        isExport = true;
        s.skipNewlines();
      } else if (t.type === 'word' && t.value === 'const') {
        // Non-exported const - also collect for spread resolution
        s.pos--; // back up to re-read 'const'
      } else {
        continue;
      }

      {
        s.skipNewlines();
        const constTok = s.next();
        if (!constTok || constTok.value !== 'const') continue;
        s.skipNewlines();
        const nameTok = s.next();
        if (!nameTok || nameTok.type !== 'word') continue;
        const varName = nameTok.value;
        s.skipNewlines();
        if (!s.peek() || s.peek().value !== '=') continue;
        s.next();
        s.skipNewlines();

        const exprTokens = collectExpression(s);
        exportsMap.set(varName, { tokens: exprTokens, file: f.file, line: nameTok.line });

        // Only process exports for tables/enums/schemas
        if (!isExport) continue;

        // Check if this is a pgSchema/mysqlSchema assignment
        const sv = tryParseSchemaVar(exprTokens);
        if (sv) {
          schemaVars.set(varName, sv);
          continue;
        }

        // Check if this is a table creator assignment
        const cv = tryParseCreatorVar(exprTokens);
        if (cv !== null) {
          creatorVars.set(varName, cv);
          continue;
        }

        // Try enum
        const enumInfo = tryParseEnum(exprTokens, varName, f.file, nameTok.line);
        if (enumInfo) {
          enums.set(varName, enumInfo);
          continue;
        }

        // Try table (pass schemaVars and creatorVars for resolution)
        const tableInfo = tryParseTable(exprTokens, varName, f.file, nameTok.line, dialect, casing, schemaVars, creatorVars);
        if (tableInfo) tables.push(tableInfo);
      }
    }
  }

  // Resolve spreads - insert shared columns at the recorded position
  for (const table of tables) {
    if (table.spreads && table.spreads.length > 0) {
      // Sort spreads by index descending so inserts don't shift positions
      const sortedSpreads = [...table.spreads].sort((a, b) => b.index - a.index);
      for (const spread of sortedSpreads) {
        const shared = exportsMap.get(spread.name);
        if (!shared) continue;
        const ss = new TsStream(shared.tokens);
        ss.skipNewlines();
        if (ss.peek() && ss.peek().value === '{') {
          ss.next();
          const inner = ss.collectBalanced('{', '}');
          const sharedResult = { columns: [], spreads: [] };
          parseColumnsFromTokens(inner, sharedResult, dialect, casing);
          // Insert shared columns at the spread position
          table.columns.splice(spread.index, 0, ...sharedResult.columns);
          // Handle nested spreads (append for simplicity)
          if (sharedResult.spreads && sharedResult.spreads.length > 0) {
            for (const ns of sharedResult.spreads) {
              table.spreads.push({ name: ns.name, index: spread.index });
            }
          }
        }
      }
      delete table.spreads;
    }
  }

  // Build schema tables
  for (const td of tables) {
    const tid = tableId(td.schema || null, td.name);
    const table = {
      id: tid,
      schema: td.schema || defaultSchema(dialect),
      name: td.name,
      kind: td.kind || 'table',
      external: false,
      comment: null,
      columns: [],
      primaryKey: [],
      foreignKeys: [],
      uniques: [],
      indexes: [],
      checks: [],
      rls: { enabled: td.rls || false, forced: false },
      policies: td.policies || [],
      triggers: [],
      definition: td.definition || null,
      dependsOn: td.dependsOn || [],
      stats: null,
      file: td.file,
      line: td.line,
    };

    for (const col of td.columns) {
      table.columns.push({
        name: col.name,
        type: col.type,
        nullable: col.nullable,
        default: col.default,
        primaryKey: col.primaryKey,
        unique: col.unique,
        generated: col.generated,
        enum: col.enumName || null,
        comment: null,
      });
      if (col.primaryKey) table.primaryKey.push(col.name);
      if (col.unique && !col.primaryKey) {
        table.uniques.push({ name: null, columns: [col.name] });
      }
      if (col.references) {
        const refTable = tables.find(t => t.varName === col.references.table);
        const refTableId = refTable
          ? tableId(refTable.schema || null, refTable.name)
          : col.references.table;
        table.foreignKeys.push({
          name: null,
          columns: [col.name],
          refTable: refTableId,
          refColumns: [col.references.column],
          onDelete: col.references.onDelete || null,
          onUpdate: col.references.onUpdate || null,
        });
      }
    }

    for (const idx of td.indexes || []) table.indexes.push(idx);
    for (const uq of td.uniques || []) table.uniques.push(uq);
    for (const ck of td.checks || []) table.checks.push(ck);
    for (const fk of td.foreignKeys || []) {
      // Resolve refTable from varName to table id
      const refTable = tables.find(t => t.varName === fk.refTable);
      if (refTable) fk.refTable = tableId(refTable.schema || null, refTable.name);
      table.foreignKeys.push(fk);
    }
    if (td.compositePk) {
      table.primaryKey = td.compositePk;
      for (const colName of td.compositePk) {
        const col = table.columns.find(c => c.name === colName);
        if (col) col.primaryKey = true;
      }
    }

    schema.tables.push(table);
  }

  // Resolve view dependsOn from stored .as() tokens.
  // Build a map of table varName -> table id for reference resolution.
  const tableVarToId = new Map();
  for (const td of tables) {
    if (td.kind !== 'view') {
      tableVarToId.set(td.varName, tableId(td.schema || null, td.name));
    }
  }

  for (const td of tables) {
    if (td.kind !== 'view' || !td.viewDefTokens) continue;
    const schemaTable = schema.tables.find(t => t.id === tableId(td.schema || null, td.name));
    if (!schemaTable) continue;

    const deps = extractViewDependencies(td.viewDefTokens, tableVarToId);
    if (deps.length > 0) {
      schemaTable.dependsOn = deps;
    }

    // Also extract a definition string from sql`` templates
    for (const tok of td.viewDefTokens) {
      if (tok.type === 'template') {
        schemaTable.definition = tok.value;
        break;
      }
    }
  }

  // Clean up temporary field
  for (const td of tables) {
    delete td.viewDefTokens;
  }

  // Enums
  for (const [varName, e] of enums) {
    schema.enums.push({
      id: e.name,
      name: e.name,
      values: e.values,
      file: e.file,
      line: e.line,
    });
  }

  return schema;
}

// ---------------------------------------------------------------------------
// Expression collection (rest of statement after =)
// ---------------------------------------------------------------------------

function collectExpression(s) {
  const tokens = [];
  let depth = 0;
  while (!s.atEnd()) {
    const t = s.peek();
    if (!t) break;
    if (t.type === 'newline' && depth === 0) {
      let offset = 1;
      while (s.peek(offset) && s.peek(offset).type === 'newline') offset++;
      const next = s.peek(offset);
      if (!next) break;
      if (next.value === '.' || next.value === '(' || next.value === '[' ||
          next.value === '{' || next.value === '=>' || next.value === ',' ||
          next.value === '?' || next.value === ':') {
        s.next();
        continue;
      }
      break;
    }
    if (t.value === '(' || t.value === '[' || t.value === '{') depth++;
    if (t.value === ')' || t.value === ']' || t.value === '}') {
      if (depth === 0) break;
      depth--;
    }
    if (t.value === ';' && depth === 0) break;
    tokens.push(s.next());
  }
  return tokens;
}

// ---------------------------------------------------------------------------
// Try to parse a table creator variable: pgTableCreator((name) => `prefix_${name}`)
// Returns the prefix string or null
// ---------------------------------------------------------------------------

function tryParseCreatorVar(tokens) {
  const s = new TsStream(tokens);
  s.skipNewlines();
  const t = s.next();
  if (!t || t.type !== 'word') return null;
  if (t.value !== 'pgTableCreator' && t.value !== 'mysqlTableCreator' && t.value !== 'sqliteTableCreator') return null;
  s.skipNewlines();
  if (!s.peek() || s.peek().value !== '(') return null;
  s.next();
  const inner = s.collectBalanced('(', ')');
  // Look for template literal with prefix
  for (const tok of inner) {
    if (tok.type === 'template') {
      const m = tok.value.match(/^(.*?)\$\{/);
      if (m) return m[1];
    }
  }
  return '';
}

// ---------------------------------------------------------------------------
// Try to parse a schema variable: pgSchema('name') or mysqlSchema('name')
// ---------------------------------------------------------------------------

function tryParseSchemaVar(tokens) {
  const s = new TsStream(tokens);
  s.skipNewlines();
  const t = s.next();
  if (!t || t.type !== 'word') return null;
  if (t.value !== 'pgSchema' && t.value !== 'mysqlSchema' && t.value !== 'sqliteSchema') return null;
  s.skipNewlines();
  if (!s.peek() || s.peek().value !== '(') return null;
  s.next();
  const inner = s.collectBalanced('(', ')');
  let schemaName = null;
  parseBuilderArgs(inner, (name, val) => {
    if (name === null && typeof val === 'string') schemaName = val;
  });
  return schemaName;
}

// ---------------------------------------------------------------------------
// Try to parse an enum
// ---------------------------------------------------------------------------

function tryParseEnum(tokens, varName, file, line) {
  const s = new TsStream(tokens);
  s.skipNewlines();
  const t = s.next();
  if (!t || t.type !== 'word') return null;

  if (t.value === 'pgEnum' || t.value === 'mysqlEnum') {
    s.skipNewlines();
    if (!s.peek() || s.peek().value !== '(') return null;
    s.next();
    const inner = s.collectBalanced('(', ')');
    let name = null;
    let values = [];
    let posIdx = 0;
    parseBuilderArgs(inner, (argName, val) => {
      if (argName === null) {
        if (posIdx === 0 && typeof val === 'string') name = val;
        else if (posIdx === 1 && Array.isArray(val)) {
          values = val.map(v => typeof v === 'string' ? v : String(v));
        } else if (posIdx === 1 && val && typeof val === 'object') {
          values = Object.values(val).map(v => typeof v === 'string' ? v : String(v));
        }
        posIdx++;
      }
    });
    if (name && values.length > 0) {
      return { name, values, file, line };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Try to parse a table
// ---------------------------------------------------------------------------

function tryParseTable(tokens, varName, file, line, dialect, casing, schemaVars = new Map(), creatorVars = new Map()) {
  const s = new TsStream(tokens);
  s.skipNewlines();
  const t = s.next();
  if (!t || t.type !== 'word') return null;

  let tableFunc = t.value;
  let schemaName = null;
  let tablePrefix = '';

  // Check if tableFunc is a creator variable (e.g., createTable('users', ...))
  if (creatorVars.has(tableFunc)) {
    tablePrefix = creatorVars.get(tableFunc);
    // The creator variable is called directly as a function
    s.skipNewlines();
    if (s.peek() && s.peek().value === '(') {
      s.next();
      const inner = s.collectBalanced('(', ')');
      return parseTableCall(inner, varName, file, line, dialect, casing, schemaName, tablePrefix, 'table');
    }
    return null;
  }

  // Check if tableFunc is a schema variable (e.g., authSchema.table(...))
  if (schemaVars.has(tableFunc)) {
    schemaName = schemaVars.get(tableFunc);
    s.skipNewlines();
    if (s.peek() && s.peek().value === '.') {
      s.next();
      s.skipNewlines();
      const m = s.next();
      if (m) tableFunc = m.value; // 'table' or 'view'
    }
  }

  // pgSchema('x').table(...) - direct call
  if (tableFunc === 'pgSchema' || tableFunc === 'mysqlSchema' || tableFunc === 'sqliteSchema') {
    s.skipNewlines();
    if (s.peek() && s.peek().value === '(') {
      s.next();
      const inner = s.collectBalanced('(', ')');
      parseBuilderArgs(inner, (name, val) => {
        if (name === null && typeof val === 'string') schemaName = val;
      });
    }
    s.skipNewlines();
    if (s.peek() && s.peek().value === '.') {
      s.next();
      s.skipNewlines();
      const m = s.next();
      if (m) tableFunc = m.value;
    }
  }

  // pgTableCreator((name) => `app_${name}`)
  if (tableFunc === 'pgTableCreator' || tableFunc === 'mysqlTableCreator' || tableFunc === 'sqliteTableCreator') {
    s.skipNewlines();
    if (s.peek() && s.peek().value === '(') {
      s.next();
      const inner = s.collectBalanced('(', ')');
      // Look for template literal with prefix
      for (const tok of inner) {
        if (tok.type === 'template') {
          const m = tok.value.match(/^(.*?)\$\{/);
          if (m) tablePrefix = m[1];
          break;
        }
      }
    }
    s.skipNewlines();
    if (s.peek() && s.peek().value === '(') {
      s.next();
      const inner = s.collectBalanced('(', ')');
      return parseTableCall(inner, varName, file, line, dialect, casing, schemaName, tablePrefix, 'table');
    }
    return null;
  }

  const isTable = tableFunc === 'pgTable' || tableFunc === 'mysqlTable' ||
    tableFunc === 'sqliteTable' || tableFunc === 'table';
  const isView = tableFunc === 'pgView' || tableFunc === 'mysqlView' ||
    tableFunc === 'sqliteView' || tableFunc === 'view';

  if (!isTable && !isView) return null;

  s.skipNewlines();
  if (!s.peek() || s.peek().value !== '(') return null;
  s.next();
  const inner = s.collectBalanced('(', ')');

  // Check for chained methods: .enableRLS(), .as(...)
  let rls = false;
  let viewDefTokens = null;
  s.skipNewlines();
  while (s.peek() && s.peek().value === '.') {
    s.next();
    s.skipNewlines();
    const methodTok = s.next();
    if (methodTok && methodTok.value === 'enableRLS') {
      rls = true;
      s.skipNewlines();
      if (s.peek() && s.peek().value === '(') {
        s.next();
        s.collectBalanced('(', ')');
      }
    } else if (methodTok && methodTok.value === 'as' && isView) {
      s.skipNewlines();
      if (s.peek() && s.peek().value === '(') {
        s.next();
        viewDefTokens = s.collectBalanced('(', ')');
      }
    } else break;
    s.skipNewlines();
  }

  const kind = isView ? 'view' : 'table';
  const result = parseTableCall(inner, varName, file, line, dialect, casing, schemaName, tablePrefix, kind);
  if (result) {
    result.rls = rls;
    if (viewDefTokens) result.viewDefTokens = viewDefTokens;
  }
  return result;
}

function parseTableCall(tokens, varName, file, line, dialect, casing, schemaName, tablePrefix, kind) {
  // Split top-level commas to get args as raw token arrays
  const argTokens = splitTopLevelArgs(tokens);
  if (argTokens.length === 0) return null;

  // First arg: table name
  const nameTokens = argTokens[0];
  let tableName = null;
  for (const tok of nameTokens) {
    if (tok.type === 'string' || tok.type === 'template') { tableName = tok.value; break; }
  }
  if (!tableName) return null;
  tableName = tablePrefix + tableName;

  const result = {
    varName, name: tableName, schema: schemaName, kind, file, line,
    columns: [], indexes: [], uniques: [], checks: [], foreignKeys: [],
    compositePk: null, policies: [], rls: false, definition: null,
    dependsOn: [], spreads: [], viewDefTokens: null,
  };

  // Second arg: columns (object literal or arrow callback)
  let columnsCallbackParam = null;
  if (argTokens.length > 1) {
    const colsTokens = argTokens[1];
    const cs = new TsStream(colsTokens);
    cs.skipNewlines();
    const first = cs.peek();
    if (first && first.value === '{') {
      cs.next();
      const inner = cs.collectBalanced('{', '}');
      parseColumnsFromTokens(inner, result, dialect, casing);
    } else if (first && (first.value === '(' || first.type === 'word')) {
      // Arrow callback: (t) => ({ ... }) or t => ({ ... })
      // Extract the callback param name before =>
      const paramTokens = [];
      while (!cs.atEnd()) {
        const tok = cs.next();
        if (tok && tok.value === '=>') break;
        paramTokens.push(tok);
      }
      // Param name is the last word before => (excluding parens)
      for (let i = paramTokens.length - 1; i >= 0; i--) {
        if (paramTokens[i].type === 'word') { columnsCallbackParam = paramTokens[i].value; break; }
      }
      cs.skipNewlines();
      if (cs.peek() && cs.peek().value === '(') {
        cs.next();
        const bodyInner = cs.collectBalanced('(', ')');
        const bs = new TsStream(bodyInner);
        bs.skipNewlines();
        if (bs.peek() && bs.peek().value === '{') {
          bs.next();
          const objInner = bs.collectBalanced('{', '}');
          parseColumnsFromTokens(objInner, result, dialect, casing);
        }
      } else if (cs.peek() && cs.peek().value === '{') {
        cs.next();
        const objInner = cs.collectBalanced('{', '}');
        parseColumnsFromTokens(objInner, result, dialect, casing);
      }
    }
  }

  // Build context for config parsing: map property names to db column names
  const columnMap = new Map();
  for (const col of result.columns) {
    if (col.keyName) columnMap.set(col.keyName, col.name);
  }

  // Third arg: extra config
  if (argTokens.length > 2) {
    const configTokens = argTokens[2];
    const cs = new TsStream(configTokens);
    cs.skipNewlines();
    const first = cs.peek();

    // Extract callback param name if this is an arrow function
    let configCallbackParam = null;
    if (first && (first.value === '(' || first.type === 'word')) {
      const paramTokens = [];
      const savePos = cs.pos;
      while (!cs.atEnd()) {
        const tok = cs.next();
        if (tok && tok.value === '=>') break;
        paramTokens.push(tok);
      }
      for (let i = paramTokens.length - 1; i >= 0; i--) {
        if (paramTokens[i].type === 'word') { configCallbackParam = paramTokens[i].value; break; }
      }
      cs.pos = savePos;
    }

    const callbackParam = configCallbackParam || columnsCallbackParam;
    const ctx = { columnMap, callbackParam, tableVarName: varName };

    if (first && first.value === '[') {
      cs.next();
      const inner = cs.collectBalanced('[', ']');
      parseConfigArrayFromTokens(inner, result, dialect, ctx);
    } else if (first && first.value === '{') {
      cs.next();
      const inner = cs.collectBalanced('{', '}');
      // Object form: { idxName: index(...).on(...), ... }
      const os = new TsStream(inner);
      os.skipNewlines();
      while (!os.atEnd()) {
        os.skipNewlines();
        if (os.atEnd()) break;
        if (os.peek().value === ',') { os.next(); continue; }
        // Skip key:
        if (os.peek().type === 'word' || os.peek().type === 'string') {
          os.next();
          os.skipNewlines();
          if (os.peek() && os.peek().value === ':') {
            os.next();
            os.skipNewlines();
          }
        }
        const itemTokens = collectObjectValueTokens(os);
        if (itemTokens.length > 0) parseConfigFromTokens(itemTokens, result, dialect, ctx);
        os.skipNewlines();
        if (os.peek() && os.peek().value === ',') os.next();
      }
    } else if (first && (first.value === '(' || first.type === 'word')) {
      // Arrow callback: (t) => [index(...), ...] or (t) => ({ ... })
      while (!cs.atEnd()) {
        const tok = cs.next();
        if (tok && tok.value === '=>') break;
      }
      cs.skipNewlines();
      if (cs.peek() && cs.peek().value === '[') {
        cs.next();
        const inner = cs.collectBalanced('[', ']');
        parseConfigArrayFromTokens(inner, result, dialect, ctx);
      } else if (cs.peek() && cs.peek().value === '(') {
        // Parenthesized body: ({ ... }) or ([ ... ])
        cs.next();
        const bodyInner = cs.collectBalanced('(', ')');
        const bs = new TsStream(bodyInner);
        bs.skipNewlines();
        if (bs.peek() && bs.peek().value === '{') {
          bs.next();
          const objInner = bs.collectBalanced('{', '}');
          const os = new TsStream(objInner);
          os.skipNewlines();
          while (!os.atEnd()) {
            os.skipNewlines();
            if (os.atEnd()) break;
            if (os.peek().value === ',') { os.next(); continue; }
            if (os.peek().type === 'word' || os.peek().type === 'string') {
              os.next();
              os.skipNewlines();
              if (os.peek() && os.peek().value === ':') { os.next(); os.skipNewlines(); }
            }
            const itemTokens = collectObjectValueTokens(os);
            if (itemTokens.length > 0) parseConfigFromTokens(itemTokens, result, dialect, ctx);
            os.skipNewlines();
            if (os.peek() && os.peek().value === ',') os.next();
          }
        } else if (bs.peek() && bs.peek().value === '[') {
          bs.next();
          const arrInner = bs.collectBalanced('[', ']');
          parseConfigArrayFromTokens(arrInner, result, dialect, ctx);
        }
      } else if (cs.peek() && cs.peek().value === '{') {
        cs.next();
        const inner = cs.collectBalanced('{', '}');
        const os = new TsStream(inner);
        os.skipNewlines();
        while (!os.atEnd()) {
          os.skipNewlines();
          if (os.atEnd()) break;
          if (os.peek().value === ',') { os.next(); continue; }
          if (os.peek().type === 'word' || os.peek().type === 'string') {
            os.next();
            os.skipNewlines();
            if (os.peek() && os.peek().value === ':') { os.next(); os.skipNewlines(); }
          }
          const itemTokens = collectObjectValueTokens(os);
          if (itemTokens.length > 0) parseConfigFromTokens(itemTokens, result, dialect, ctx);
          os.skipNewlines();
          if (os.peek() && os.peek().value === ',') os.next();
        }
      }
    }
  }

  return result;
}

function splitTopLevelArgs(tokens) {
  const args = [];
  let current = [];
  let depth = 0;
  for (const t of tokens) {
    if (t.value === '(' || t.value === '[' || t.value === '{') depth++;
    if (t.value === ')' || t.value === ']' || t.value === '}') depth--;
    if (t.value === ',' && depth === 0) {
      if (current.length > 0) args.push(current);
      current = [];
      continue;
    }
    current.push(t);
  }
  if (current.length > 0) args.push(current);
  return args;
}

// ---------------------------------------------------------------------------
// drizzleTableNames: Map of exported variable name -> table id
// ---------------------------------------------------------------------------

export function drizzleTableNames(files) {
  const result = new Map();
  const schemaVars = new Map();

  // First pass: collect schema variables
  for (const f of files) {
    if (f.file.endsWith('drizzle.config.ts') || f.file.endsWith('drizzle.config.js')) continue;
    const tokens = tokenizeTs(f.text);
    const s = new TsStream(tokens);
    while (!s.atEnd()) {
      const t = s.next();
      if (!t) break;
      if (t.type === 'word' && t.value === 'export') {
        s.skipNewlines();
        const constTok = s.next();
        if (!constTok || constTok.value !== 'const') continue;
        s.skipNewlines();
        const nameTok = s.next();
        if (!nameTok || nameTok.type !== 'word') continue;
        const varName = nameTok.value;
        s.skipNewlines();
        if (!s.peek() || s.peek().value !== '=') continue;
        s.next();
        s.skipNewlines();
        const exprTokens = collectExpression(s);
        const sv = tryParseSchemaVar(exprTokens);
        if (sv) schemaVars.set(varName, sv);
      }
    }
  }

  // Second pass: collect table names
  for (const f of files) {
    if (f.file.endsWith('drizzle.config.ts') || f.file.endsWith('drizzle.config.js')) continue;
    const tokens = tokenizeTs(f.text);
    const s = new TsStream(tokens);

    while (!s.atEnd()) {
      const t = s.next();
      if (!t) break;
      if (t.type === 'word' && t.value === 'export') {
        s.skipNewlines();
        const constTok = s.next();
        if (!constTok || constTok.value !== 'const') continue;
        s.skipNewlines();
        const nameTok = s.next();
        if (!nameTok || nameTok.type !== 'word') continue;
        const varName = nameTok.value;
        s.skipNewlines();
        if (!s.peek() || s.peek().value !== '=') continue;
        s.next();
        s.skipNewlines();

        const exprTokens = collectExpression(s);
        const es = new TsStream(exprTokens);
        es.skipNewlines();
        const funcTok = es.next();
        if (!funcTok || funcTok.type !== 'word') continue;

        let schemaName = null;
        let tableFunc = funcTok.value;

        // Schema variable reference: authSchema.table(...)
        if (schemaVars.has(tableFunc)) {
          schemaName = schemaVars.get(tableFunc);
          es.skipNewlines();
          if (es.peek() && es.peek().value === '.') {
            es.next();
            es.skipNewlines();
            const m = es.next();
            if (m) tableFunc = m.value;
          }
        }

        // Direct pgSchema('x').table(...)
        if (tableFunc === 'pgSchema' || tableFunc === 'mysqlSchema' || tableFunc === 'sqliteSchema') {
          es.skipNewlines();
          if (es.peek() && es.peek().value === '(') {
            es.next();
            const inner = es.collectBalanced('(', ')');
            parseBuilderArgs(inner, (name, val) => {
              if (name === null && typeof val === 'string') schemaName = val;
            });
          }
          es.skipNewlines();
          if (es.peek() && es.peek().value === '.') {
            es.next();
            es.skipNewlines();
            const m = es.next();
            if (m) tableFunc = m.value;
          }
        }

        const isTable = tableFunc === 'pgTable' || tableFunc === 'mysqlTable' ||
          tableFunc === 'sqliteTable' || tableFunc === 'table';
        if (!isTable) continue;

        es.skipNewlines();
        if (!es.peek() || es.peek().value !== '(') continue;
        es.next();
        const inner = es.collectBalanced('(', ')');
        const argTokens = splitTopLevelArgs(inner);
        if (argTokens.length > 0) {
          for (const tok of argTokens[0]) {
            if (tok.type === 'string' || tok.type === 'template') {
              result.set(varName, tableId(schemaName, tok.value));
              break;
            }
          }
        }
      }
    }
  }

  return result;
}
