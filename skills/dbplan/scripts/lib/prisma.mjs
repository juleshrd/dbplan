// Prisma schema parser. Tokenizes .prisma files and builds a Schema.
// Zero dependencies, Node 18+, never throws on bad input.

import { emptySchema, tableId, defaultSchema } from './model.mjs';

// ---------------------------------------------------------------------------
// Tokenizer
// ---------------------------------------------------------------------------

function tokenizePrisma(text) {
  const tokens = [];
  let i = 0;
  let line = 1;
  const n = text.length;

  while (i < n) {
    const ch = text[i];

    // Newline
    if (ch === '\n') {
      tokens.push({ type: 'newline', value: '\n', line });
      line++;
      i++;
      continue;
    }
    if (ch === '\r') { i++; continue; }

    // Whitespace
    if (ch === ' ' || ch === '\t') { i++; continue; }

    // Comments
    if (ch === '/' && i + 1 < n && text[i + 1] === '/') {
      const isDoc = i + 2 < n && text[i + 2] === '/';
      let j = i;
      while (j < n && text[j] !== '\n') j++;
      const commentText = text.slice(isDoc ? i + 3 : i + 2, j).trim();
      if (isDoc && commentText) {
        tokens.push({ type: 'doc', value: commentText, line });
      }
      i = j;
      continue;
    }

    // String
    if (ch === '"') {
      let j = i + 1;
      let value = '';
      while (j < n && text[j] !== '"') {
        if (text[j] === '\\' && j + 1 < n) {
          value += text[j + 1];
          j += 2;
        } else {
          value += text[j];
          j++;
        }
      }
      tokens.push({ type: 'string', value, raw: text.slice(i, j + 1), line });
      i = j + 1;
      continue;
    }

    // Punctuation
    if ('@{}()[],:?!'.includes(ch) || ch === '.') {
      tokens.push({ type: 'punct', value: ch, line });
      i++;
      continue;
    }

    // Word (identifier, number, etc.)
    let j = i;
    while (j < n && !/[\s@{}()\[\],:?!"\/.]/.test(text[j])) j++;
    if (j === i) { i++; continue; } // safety
    tokens.push({ type: 'word', value: text.slice(i, j), line });
    i = j;
  }

  return tokens;
}

// ---------------------------------------------------------------------------
// Parser helpers
// ---------------------------------------------------------------------------

class TokenStream {
  constructor(tokens) {
    this.tokens = tokens;
    this.pos = 0;
  }
  peek(offset = 0) {
    return this.tokens[this.pos + offset] || null;
  }
  next() {
    return this.tokens[this.pos++] || null;
  }
  expect(value) {
    const t = this.next();
    if (!t || t.value !== value) {
      throw new Error(`Expected ${value}, got ${t ? t.value : 'EOF'}`);
    }
    return t;
  }
  skipNewlines() {
    while (this.peek() && this.peek().type === 'newline') this.pos++;
  }
  atEnd() {
    return this.pos >= this.tokens.length;
  }
}

// Parse a balanced group starting at the current position (after the opening
// bracket has been consumed). Returns array of tokens inside.
function parseBalanced(stream, open, close) {
  const inner = [];
  let depth = 1;
  while (!stream.atEnd() && depth > 0) {
    const t = stream.next();
    if (t.value === open) depth++;
    else if (t.value === close) {
      depth--;
      if (depth === 0) break;
    }
    inner.push(t);
  }
  return inner;
}

// Parse an attribute argument list: ( arg: value, arg2: value2, [list] )
// Returns { named: Map<string, any>, positional: any[] }
function parseAttrArgs(tokens) {
  const result = { named: new Map(), positional: [] };
  const s = new TokenStream(tokens);
  s.skipNewlines();

  while (!s.atEnd()) {
    s.skipNewlines();
    if (s.atEnd()) break;
    const t = s.peek();
    if (t.type === 'punct' && t.value === ',') { s.next(); continue; }

    // Check for named argument: word followed by ':'
    if (t.type === 'word' && s.peek(1) && s.peek(1).value === ':') {
      const name = s.next().value;
      s.next(); // ':'
      s.skipNewlines();
      const value = parseValue(s);
      result.named.set(name, value);
    } else {
      const value = parseValue(s);
      result.positional.push(value);
    }
    s.skipNewlines();
    if (s.peek() && s.peek().value === ',') s.next();
  }
  return result;
}

function parseValue(s) {
  s.skipNewlines();
  const t = s.peek();
  if (!t) return null;

  if (t.type === 'string') {
    s.next();
    return { kind: 'string', value: t.value };
  }
  if (t.type === 'word') {
    s.next();
    // Could be a function call like dbgenerated("...") or autoincrement()
    if (s.peek() && s.peek().value === '(') {
      s.next(); // (
      const inner = parseBalanced(s, '(', ')');
      const innerArgs = parseAttrArgs(inner);
      return { kind: 'call', name: t.value, args: innerArgs };
    }
    // Could be a list reference like fields: [userId]
    return { kind: 'word', value: t.value };
  }
  if (t.value === '[') {
    s.next();
    const inner = parseBalanced(s, '[', ']');
    const items = [];
    const is = new TokenStream(inner);
    is.skipNewlines();
    while (!is.atEnd()) {
      is.skipNewlines();
      if (is.atEnd()) break;
      if (is.peek().value === ',') { is.next(); continue; }
      // Could be a sort argument: field: SortOrder or field: { sort: SortOrder }
      const item = parseValue(is);
      items.push(item);
      is.skipNewlines();
      if (is.peek() && is.peek().value === ',') is.next();
    }
    return { kind: 'list', items };
  }
  if (t.value === '{') {
    s.next();
    const inner = parseBalanced(s, '{', '}');
    return { kind: 'object', tokens: inner };
  }
  // Other punctuation, skip
  s.next();
  return null;
}

// Extract a field name from a list item in @@id/@@unique/@@index.
// Handles: plain word (userId), call with args (status(sort: Desc),
// title(length: 10), title(ops: raw(...))).
function extractFieldNameFromListItem(item) {
  if (!item) return null;
  if (item.kind === 'word') return item.value;
  if (item.kind === 'call') return item.name;
  return null;
}

// ---------------------------------------------------------------------------
// Type mapping: Prisma scalar -> database type per dialect
// ---------------------------------------------------------------------------

const TYPE_MAP = {
  postgres: {
    String: 'text',
    Int: 'integer',
    BigInt: 'bigint',
    Float: 'double precision',
    Decimal: 'numeric',
    Boolean: 'boolean',
    DateTime: 'timestamp(3)',
    Json: 'jsonb',
    Bytes: 'bytea',
  },
  mysql: {
    String: 'varchar(191)',
    Int: 'int',
    BigInt: 'bigint',
    Float: 'double',
    Decimal: 'decimal(65,30)',
    Boolean: 'tinyint(1)',
    DateTime: 'datetime(3)',
    Json: 'json',
    Bytes: 'longblob',
  },
  sqlite: {
    String: 'TEXT',
    Int: 'INTEGER',
    BigInt: 'INTEGER',
    Float: 'REAL',
    Decimal: 'NUMERIC',
    Boolean: 'INTEGER',
    DateTime: 'DATETIME',
    Json: 'TEXT',
    Bytes: 'BLOB',
  },
};

function prismaTypeToDb(prismaType, dialect, nativeType, warnings, file, line) {
  // Native type @db.X overrides
  if (nativeType) {
    // @db.VarChar(255) -> varchar(255), @db.Uuid -> uuid
    const m = nativeType.match(/^([A-Za-z]+)(\((.*)\))?$/);
    if (m) {
      const base = m[1].toLowerCase();
      // Map Prisma native type names to SQL names
      const nativeMap = {
        varchar: 'varchar', char: 'char', text: 'text', tinytext: 'tinytext',
        mediumtext: 'mediumtext', longtext: 'longtext',
        int: 'int', integer: 'integer', smallint: 'smallint', bigint: 'bigint',
        smallint: 'smallint', tinyint: 'tinyint', mediumint: 'mediumint',
        decimal: 'decimal', numeric: 'numeric', float: 'float', double: 'double',
        real: 'real', bool: 'boolean', boolean: 'boolean',
        date: 'date', time: 'time', datetime: 'datetime', timestamp: 'timestamp',
        timestamptz: 'timestamptz', year: 'year',
        json: 'json', jsonb: 'jsonb', uuid: 'uuid', bytea: 'bytea',
        blob: 'blob', tinyblob: 'tinyblob', mediumblob: 'mediumblob', longblob: 'longblob',
        binary: 'binary', varbinary: 'varbinary',
        money: 'money', smallmoney: 'smallmoney',
        bit: 'bit', inet: 'inet', cidr: 'cidr', macaddr: 'macaddr',
      };
      const sqlBase = nativeMap[base] || base;
      if (m[3]) return `${sqlBase}(${m[3]})`;
      return sqlBase;
    }
    return nativeType.toLowerCase();
  }

  const map = TYPE_MAP[dialect] || TYPE_MAP.postgres;
  if (map[prismaType]) return map[prismaType];

  // Enum or model reference - caller handles
  return null;
}

// ---------------------------------------------------------------------------
// Provider -> dialect
// ---------------------------------------------------------------------------

function providerToDialect(provider, warnings, file) {
  switch (provider) {
    case 'postgresql': return 'postgres';
    case 'cockroachdb': return 'postgres';
    case 'mysql': return 'mysql';
    case 'sqlite': return 'sqlite';
    default:
      warnings.push({ file, line: 1, message: `Unknown Prisma provider "${provider}", assuming postgres` });
      return 'postgres';
  }
}

// ---------------------------------------------------------------------------
// Main parser
// ---------------------------------------------------------------------------

export function parsePrisma(files) {
  const warnings = [];
  let dialect = 'postgres';
  let datasourceFile = null;

  // First pass: find datasource to determine dialect
  for (const f of files) {
    const tokens = tokenizePrisma(f.text);
    const s = new TokenStream(tokens);
    while (!s.atEnd()) {
      const t = s.next();
      if (t && t.type === 'word' && t.value === 'datasource') {
        s.skipNewlines();
        s.next(); // skip datasource name (e.g., "db")
        s.skipNewlines();
        if (s.peek() && s.peek().value === '{') {
          s.next();
          const body = parseBalanced(s, '{', '}');
          const bs = new TokenStream(body);
          while (!bs.atEnd()) {
            const bt = bs.next();
            if (bt && bt.type === 'word' && bt.value === 'provider') {
              bs.skipNewlines();
              if (bs.peek() && bs.peek().value === '=') {
                bs.next();
                bs.skipNewlines();
                const val = bs.next();
                if (val && val.type === 'string') {
                  dialect = providerToDialect(val.value, warnings, f.file);
                  datasourceFile = f.file;
                }
              }
            }
          }
        }
      }
    }
  }

  const schema = emptySchema(dialect);
  schema.source = 'code';
  schema.warnings = warnings;

  for (const f of files) {
    schema.sources.push({ file: f.file, kind: 'prisma' });
  }

  // Second pass: parse enums, models, views
  const enums = new Map(); // name -> { name, values, map, schema, file, line }
  const models = new Map(); // name -> parsed model
  const views = [];

  for (const f of files) {
    const tokens = tokenizePrisma(f.text);
    const s = new TokenStream(tokens);
    let pendingDoc = null;

    while (!s.atEnd()) {
      const t = s.next();
      if (!t) break;

      if (t.type === 'doc') {
        pendingDoc = t.value;
        continue;
      }
      if (t.type === 'newline') continue;

      if (t.type === 'word') {
        if (t.value === 'enum') {
          s.skipNewlines();
          const nameTok = s.next();
          if (!nameTok || nameTok.type !== 'word') continue;
          s.skipNewlines();
          if (!s.peek() || s.peek().value !== '{') continue;
          s.next();
          const body = parseBalanced(s, '{', '}');
          const e = parseEnum(body, nameTok.value, f.file, nameTok.line, pendingDoc);
          enums.set(nameTok.value, e);
          pendingDoc = null;
        } else if (t.value === 'model') {
          s.skipNewlines();
          const nameTok = s.next();
          if (!nameTok || nameTok.type !== 'word') continue;
          s.skipNewlines();
          if (!s.peek() || s.peek().value !== '{') continue;
          s.next();
          const body = parseBalanced(s, '{', '}');
          const m = parseModel(body, nameTok.value, f.file, nameTok.line, pendingDoc, dialect, warnings);
          models.set(nameTok.value, m);
          pendingDoc = null;
        } else if (t.value === 'view') {
          s.skipNewlines();
          const nameTok = s.next();
          if (!nameTok || nameTok.type !== 'word') continue;
          s.skipNewlines();
          if (!s.peek() || s.peek().value !== '{') continue;
          s.next();
          const body = parseBalanced(s, '{', '}');
          const v = parseView(body, nameTok.value, f.file, nameTok.line, pendingDoc, dialect, warnings);
          views.push(v);
          pendingDoc = null;
        } else if (t.value === 'type') {
          // Composite type - skip the block
          s.skipNewlines();
          s.next(); // name
          s.skipNewlines();
          if (s.peek() && s.peek().value === '{') {
            s.next();
            parseBalanced(s, '{', '}');
          }
          pendingDoc = null;
        } else if (t.value === 'datasource' || t.value === 'generator') {
          s.skipNewlines();
          s.next(); // name
          s.skipNewlines();
          if (s.peek() && s.peek().value === '{') {
            s.next();
            parseBalanced(s, '{', '}');
          }
          pendingDoc = null;
        }
      }
    }
  }

  // Resolve field kinds: scalar, enum, or object (model reference)
  for (const [modelName, m] of models) {
    for (const field of m.fields) {
      if (enums.has(field.type)) {
        field.kind = 'enum';
      } else if (models.has(field.type)) {
        field.kind = 'object';
      } else {
        field.kind = 'scalar';
      }
    }
  }

  // Build schema tables from models
  const modelTableIds = new Map(); // model name -> table id

  for (const [modelName, m] of models) {
    if (m.ignore) continue;

    const tableName = m.map || modelName;
    const schemaName = m.schema || null;
    const tid = tableId(schemaName, tableName);
    modelTableIds.set(modelName, tid);

    const table = {
      id: tid,
      schema: schemaName || defaultSchema(dialect),
      name: tableName,
      kind: 'table',
      external: false,
      comment: m.comment,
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
      file: m.file,
      line: m.line,
    };

    // Columns
    for (const field of m.fields) {
      if (field.ignore) continue;
      // Relation fields (type is another model) are never columns,
      // whether optional, list, with or without @relation attributes.
      if (field.kind === 'object') continue;

      const colName = field.map || field.name;
      let colType;
      if (field.kind === 'enum') {
        const e = enums.get(field.type);
        colType = e ? (e.map || e.name) : field.type;
      } else if (field.kind === 'object') {
        // Foreign key column - type comes from the referenced model's PK
        const refModel = models.get(field.type);
        colType = refModel ? getPkType(refModel, dialect) : 'integer';
      } else {
        colType = prismaTypeToDb(field.type, dialect, field.nativeType, warnings, m.file, field.line);
        if (!colType) colType = 'text';
      }

      const col = {
        name: colName,
        type: colType || 'text',
        nullable: field.optional,
        default: field.default,
        primaryKey: field.isId,
        unique: field.isUnique,
        generated: field.updatedAt || false,
        enum: field.kind === 'enum' ? (enums.get(field.type)?.map || field.type) : null,
        comment: field.comment,
      };
      table.columns.push(col);

      if (field.isId) {
        table.primaryKey.push(colName);
      }
      if (field.isUnique && !field.isId) {
        table.uniques.push({ name: null, columns: [colName] });
      }
    }

    // Compound ID
    if (m.compoundId) {
      table.primaryKey = m.compoundId.fields.map(f => {
        const field = m.fields.find(x => x.name === f);
        return field ? (field.map || field.name) : f;
      });
      // Mark columns as PK
      for (const colName of table.primaryKey) {
        const col = table.columns.find(c => c.name === colName);
        if (col) col.primaryKey = true;
      }
    }

    // Compound uniques
    for (const u of m.compoundUniques) {
      const cols = u.fields.map(f => {
        const field = m.fields.find(x => x.name === f);
        return field ? (field.map || field.name) : f;
      });
      table.uniques.push({ name: u.map || null, columns: cols });
    }

    // Indexes
    for (const idx of m.indexes) {
      const cols = idx.fields.map(f => {
        // Handle sort args and field functions
        if (typeof f === 'string') {
          const field = m.fields.find(x => x.name === f);
          return field ? (field.map || field.name) : f;
        }
        return f;
      });
      table.indexes.push({
        name: idx.map || null,
        columns: cols,
        unique: false,
        where: null,
        method: idx.type || null,
      });
    }

    // Relations (foreign keys)
    for (const field of m.fields) {
      if (field.kind !== 'object' || !field.relationFields) continue;
      const refModel = models.get(field.type);
      if (!refModel) continue;
      const refTableName = refModel.map || field.type;
      const refSchemaName = refModel.schema || null;
      const refTid = tableId(refSchemaName, refTableName);

      const fkCols = field.relationFields.map(f => {
        const fField = m.fields.find(x => x.name === f);
        return fField ? (fField.map || fField.name) : f;
      });
      const refCols = (field.relationReferences || []).map(f => {
        const rField = refModel.fields.find(x => x.name === f);
        return rField ? (rField.map || rField.name) : f;
      });

      table.foreignKeys.push({
        name: field.relationName || null,
        columns: fkCols,
        refTable: refTid,
        refColumns: refCols,
        onDelete: relationActionToSql(field.onDelete),
        onUpdate: relationActionToSql(field.onUpdate),
      });
    }

    schema.tables.push(table);
  }

  // Implicit many-to-many join tables
  detectImplicitManyToMany(models, modelTableIds, schema, dialect, warnings);

  // Enums
  for (const [enumName, e] of enums) {
    const enumId = e.schema ? `${e.schema}.${e.map || e.name}` : (e.map || e.name);
    schema.enums.push({
      id: enumId,
      name: e.map || e.name,
      values: e.values,
      file: e.file,
      line: e.line,
    });
  }

  // Views
  for (const v of views) {
    if (v.ignore) continue;
    const tableName = v.map || v.name;
    const schemaName = v.schema || null;
    const tid = tableId(schemaName, tableName);
    schema.tables.push({
      id: tid,
      schema: schemaName || defaultSchema(dialect),
      name: tableName,
      kind: 'view',
      external: false,
      comment: v.comment,
      columns: v.columns,
      primaryKey: [],
      foreignKeys: [],
      uniques: [],
      indexes: [],
      checks: [],
      rls: { enabled: false, forced: false },
      policies: [],
      triggers: [],
      definition: v.definition,
      dependsOn: [],
      stats: null,
      file: v.file,
      line: v.line,
    });
  }

  return schema;
}

// ---------------------------------------------------------------------------
// Block parsers
// ---------------------------------------------------------------------------

function parseEnum(bodyTokens, name, file, line, comment) {
  const s = new TokenStream(bodyTokens);
  const values = [];
  let map = null;
  let schema = null;
  let pendingDoc = null;

  while (!s.atEnd()) {
    const t = s.next();
    if (!t) break;
    if (t.type === 'newline') continue;
    if (t.type === 'doc') { pendingDoc = t.value; continue; }

    if (t.type === 'punct' && t.value === '@' && s.peek() && s.peek().value === '@') {
      s.next(); // second @
      const attrName = s.next();
      if (attrName && attrName.value === 'map') {
        s.skipNewlines();
        if (s.peek() && s.peek().value === '(') {
          s.next();
          const inner = parseBalanced(s, '(', ')');
          const args = parseAttrArgs(inner);
          const val = args.positional[0];
          if (val && val.kind === 'string') map = val.value;
        }
      } else if (attrName && attrName.value === 'schema') {
        s.skipNewlines();
        if (s.peek() && s.peek().value === '(') {
          s.next();
          const inner = parseBalanced(s, '(', ')');
          const args = parseAttrArgs(inner);
          const val = args.positional[0];
          if (val && val.kind === 'string') schema = val.value;
        }
      }
      continue;
    }

    if (t.type === 'word') {
      // Enum value, possibly with @map
      const valueName = t.value;
      let valueMap = null;
      // Check for @map on this line (but not @@ block attributes or next value)
      while (!s.atEnd()) {
        const nt = s.peek();
        if (nt.type === 'newline') break;
        // Next enum value on the same line
        if (nt.type === 'word') break;
        // Block attribute @@ - back up and let the outer loop handle it
        if (nt.type === 'punct' && nt.value === '@' && s.peek(1) && s.peek(1).value === '@') break;
        const ct = s.next();
        if (ct.type === 'punct' && ct.value === '@' && s.peek() && s.peek().type === 'word' && s.peek().value === 'map') {
          s.next(); // map
          s.skipNewlines();
          if (s.peek() && s.peek().value === '(') {
            s.next();
            const inner = parseBalanced(s, '(', ')');
            const args = parseAttrArgs(inner);
            const val = args.positional[0];
            if (val && val.kind === 'string') valueMap = val.value;
          }
        }
      }
      values.push(valueMap || valueName);
    }
  }

  return { name, values, map, schema, file, line, comment };
}

function parseModel(bodyTokens, name, file, line, comment, dialect, warnings) {
  const s = new TokenStream(bodyTokens);
  const fields = [];
  let map = null;
  let schema = null;
  let ignore = false;
  let compoundId = null;
  const compoundUniques = [];
  const indexes = [];
  let pendingDoc = null;

  while (!s.atEnd()) {
    const t = s.next();
    if (!t) break;
    if (t.type === 'newline') continue;
    if (t.type === 'doc') { pendingDoc = t.value; continue; }

    // Block attribute @@
    if (t.type === 'punct' && t.value === '@' && s.peek() && s.peek().value === '@') {
      s.next();
      const attrName = s.next();
      if (!attrName) continue;
      s.skipNewlines();
      let args = { named: new Map(), positional: [] };
      if (s.peek() && s.peek().value === '(') {
        s.next();
        const inner = parseBalanced(s, '(', ')');
        args = parseAttrArgs(inner);
      }

      if (attrName.value === 'map') {
        const val = args.positional[0];
        if (val && val.kind === 'string') map = val.value;
      } else if (attrName.value === 'schema') {
        const val = args.positional[0];
        if (val && val.kind === 'string') schema = val.value;
      } else if (attrName.value === 'ignore') {
        ignore = true;
      } else if (attrName.value === 'id') {
        const listVal = args.positional[0];
        if (listVal && listVal.kind === 'list') {
          compoundId = {
            fields: listVal.items.map(extractFieldNameFromListItem).filter(Boolean),
          };
        }
      } else if (attrName.value === 'unique') {
        const listVal = args.positional[0];
        if (listVal && listVal.kind === 'list') {
          compoundUniques.push({
            fields: listVal.items.map(extractFieldNameFromListItem).filter(Boolean),
            map: args.named.get('map')?.value || null,
          });
        }
      } else if (attrName.value === 'index') {
        const listVal = args.positional[0];
        if (listVal && listVal.kind === 'list') {
          const idxFields = listVal.items.map(extractFieldNameFromListItem).filter(Boolean);
          indexes.push({
            fields: idxFields,
            map: args.named.get('map')?.value || null,
            type: args.named.get('type')?.value || null,
          });
        }
      }
      continue;
    }

    // Field definition: name Type attributes...
    if (t.type === 'word') {
      const fieldName = t.value;
      s.skipNewlines();
      const typeTok = s.next();
      if (!typeTok || typeTok.type !== 'word') continue;
      let fieldType = typeTok.value;
      let isList = false;
      let optional = false;

      // Check for [] or ?
      while (s.peek() && s.peek().type === 'punct') {
        const p = s.peek();
        if (p.value === '[') {
          s.next();
          if (s.peek() && s.peek().value === ']') s.next();
          isList = true;
        } else if (p.value === '?') {
          s.next();
          optional = true;
        } else break;
      }

      // Parse field attributes
      const field = {
        name: fieldName,
        type: fieldType,
        kind: 'scalar', // scalar | enum | object
        isList,
        optional,
        isId: false,
        isUnique: false,
        map: null,
        default: null,
        nativeType: null,
        updatedAt: false,
        ignore: false,
        comment: pendingDoc,
        relationFields: null,
        relationReferences: null,
        relationName: null,
        onDelete: null,
        onUpdate: null,
        line: t.line,
      };
      pendingDoc = null;

      // Read attributes on the rest of the line (and continuation lines)
      while (!s.atEnd()) {
        const nt = s.peek();
        if (nt.type === 'newline') {
          // Check if next line continues attributes (starts with @)
          let offset = 1;
          while (s.peek(offset) && s.peek(offset).type === 'newline') offset++;
          const nextTok = s.peek(offset);
          if (nextTok && nextTok.type === 'punct' && nextTok.value === '@') {
            s.next(); // consume newline
            continue;
          }
          break;
        }
        // A word that is not @ means the next field starts on this line
        if (nt.type === 'word') break;
        const ct = s.next();
        if (ct.type === 'punct' && ct.value === '@') {
          // Check for @@ (shouldn't happen in field context)
          if (s.peek() && s.peek().value === '@') {
            s.pos--; // back up
            break;
          }
          const attrName = s.next();
          if (!attrName) break;
          // Only skip newlines if an opening paren follows (multi-line args)
          {
            let offset = 0;
            while (s.peek(offset) && s.peek(offset).type === 'newline') offset++;
            if (s.peek(offset) && s.peek(offset).value === '(') {
              while (s.peek() && s.peek().type === 'newline') s.next();
            }
          }
          let args = { named: new Map(), positional: [] };
          if (s.peek() && s.peek().value === '(') {
            s.next();
            const inner = parseBalanced(s, '(', ')');
            args = parseAttrArgs(inner);
          }

          switch (attrName.value) {
            case 'id': field.isId = true; break;
            case 'unique': field.isUnique = true; break;
            case 'map': {
              const val = args.positional[0];
              if (val && val.kind === 'string') field.map = val.value;
              break;
            }
            case 'default': {
              const val = args.positional[0];
              if (val) field.default = valueToSql(val);
              break;
            }
            case 'updatedAt': field.updatedAt = true; break;
            case 'ignore': field.ignore = true; break;
            case 'relation': {
              const fieldsArg = args.named.get('fields');
              const refsArg = args.named.get('references');
              const nameArg = args.named.get('name');
              const onDeleteArg = args.named.get('onDelete');
              const onUpdateArg = args.named.get('onUpdate');
              if (fieldsArg && fieldsArg.kind === 'list') {
                field.relationFields = fieldsArg.items.map(i => i.kind === 'word' ? i.value : null).filter(Boolean);
              }
              if (refsArg && refsArg.kind === 'list') {
                field.relationReferences = refsArg.items.map(i => i.kind === 'word' ? i.value : null).filter(Boolean);
              }
              // Relation name can be first positional arg or named 'name'
              const posName = args.positional[0];
              if (posName && posName.kind === 'string') field.relationName = posName.value;
              else if (nameArg && nameArg.kind === 'string') field.relationName = nameArg.value;
              if (onDeleteArg && onDeleteArg.kind === 'word') field.onDelete = onDeleteArg.value;
              if (onUpdateArg && onUpdateArg.kind === 'word') field.onUpdate = onUpdateArg.value;
              break;
            }
            default:
              // Check for @db.X native type
              if (attrName.value === 'db' && s.peek() && s.peek().value === '.') {
                s.next(); // .
                const nativeName = s.next();
                if (nativeName) {
                  let native = nativeName.value;
                  if (s.peek() && s.peek().value === '(') {
                    s.next();
                    const inner = parseBalanced(s, '(', ')');
                    const innerText = inner.map(t => t.raw || t.value).join('');
                    native += `(${innerText})`;
                  }
                  field.nativeType = native;
                }
              }
              break;
          }
        }
      }

      // Determine field kind (scalar, enum, or object reference)
      // We'll resolve this later when we have all models/enums
      fields.push(field);
    }
  }

  return { name, fields, map, schema, ignore, compoundId, compoundUniques, indexes, comment, file, line };
}

function parseView(bodyTokens, name, file, line, comment, dialect, warnings) {
  const s = new TokenStream(bodyTokens);
  const columns = [];
  let map = null;
  let schema = null;
  let ignore = false;
  let definition = null;
  let pendingDoc = null;

  while (!s.atEnd()) {
    const t = s.next();
    if (!t) break;
    if (t.type === 'newline') continue;
    if (t.type === 'doc') { pendingDoc = t.value; continue; }

    if (t.type === 'punct' && t.value === '@' && s.peek() && s.peek().value === '@') {
      s.next();
      const attrName = s.next();
      if (!attrName) continue;
      s.skipNewlines();
      let args = { named: new Map(), positional: [] };
      if (s.peek() && s.peek().value === '(') {
        s.next();
        const inner = parseBalanced(s, '(', ')');
        args = parseAttrArgs(inner);
      }
      if (attrName.value === 'map') {
        const val = args.positional[0];
        if (val && val.kind === 'string') map = val.value;
      } else if (attrName.value === 'schema') {
        const val = args.positional[0];
        if (val && val.kind === 'string') schema = val.value;
      } else if (attrName.value === 'ignore') {
        ignore = true;
      }
      continue;
    }

    if (t.type === 'word') {
      const fieldName = t.value;
      s.skipNewlines();
      const typeTok = s.next();
      if (!typeTok || typeTok.type !== 'word') continue;
      let optional = false;
      while (s.peek() && s.peek().type === 'punct' && s.peek().value === '?') {
        s.next();
        optional = true;
      }
      // Skip attributes
      while (!s.atEnd() && s.peek().type !== 'newline') s.next();
      columns.push({
        name: fieldName,
        type: prismaTypeToDb(typeTok.value, dialect, null, warnings, file, t.line) || 'text',
        nullable: optional,
        default: null,
        primaryKey: false,
        unique: false,
        generated: false,
        enum: null,
        comment: pendingDoc,
      });
      pendingDoc = null;
    }
  }

  return { name, columns, map, schema, ignore, definition, comment, file, line };
}

// Map Prisma referential action names to contract SQL values.
function relationActionToSql(action) {
  if (!action) return null;
  const lower = action.toLowerCase();
  switch (lower) {
    case 'setnull': return 'set null';
    case 'noaction': return 'no action';
    case 'setdefault': return 'set default';
    case 'cascade': return 'cascade';
    case 'restrict': return 'restrict';
    default: return lower;
  }
}

function valueToSql(val) {
  if (!val) return null;
  if (val.kind === 'string') return `'${val.value}'`;
  if (val.kind === 'word') {
    // autoincrement(), now(), uuid(), cuid(), dbgenerated("...")
    const lower = val.value.toLowerCase();
    if (lower === 'autoincrement') return 'autoincrement';
    if (lower === 'now') return 'now()';
    if (lower === 'uuid') return 'gen_random_uuid()';
    if (lower === 'cuid') return null; // client-side
    if (lower === 'true') return 'true';
    if (lower === 'false') return 'false';
    return val.value;
  }
  if (val.kind === 'call') {
    if (val.name === 'dbgenerated' && val.args.positional[0]) {
      const inner = val.args.positional[0];
      if (inner.kind === 'string') return inner.value;
    }
    if (val.name === 'now') return 'now()';
    if (val.name === 'uuid') return 'gen_random_uuid()';
    if (val.name === 'autoincrement') return 'autoincrement';
    if (val.name === 'cuid') return null;
    return `${val.name}()`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Implicit many-to-many detection
// ---------------------------------------------------------------------------

function detectImplicitManyToMany(models, modelTableIds, schema, dialect, warnings) {
  const modelNames = [...models.keys()];
  const processed = new Set();

  for (const modelName of modelNames) {
    const model = models.get(modelName);
    if (model.ignore) continue;

    for (const field of model.fields) {
      // A many-to-many needs a list on BOTH sides with the same relation
      // name and no fields attribute.
      if (!field.isList || field.kind !== 'object') continue;
      if (field.relationFields) continue; // explicit relation
      if (field.ignore) continue;

      const otherName = field.type;
      const other = models.get(otherName);
      if (!other || other.ignore) continue;

      const relationName = field.relationName || null;

      // Find the matching back-field: also a list, no fields, same relation name.
      // For self-relations the back-field must be a different field.
      let backField = null;
      for (const f of other.fields) {
        if (f === field) continue;
        if (!f.isList || f.kind !== 'object') continue;
        if (f.type !== modelName) continue;
        if (f.relationFields) continue;
        if (f.ignore) continue;
        if ((f.relationName || null) !== relationName) continue;
        backField = f;
        break;
      }
      if (!backField) continue;

      // Self-relations must have a relation name to be unambiguous.
      if (otherName === modelName && !relationName) continue;

      // Deduplicate: same relation name, or same model pair when unnamed.
      const pairKey = relationName
        ? `name:${relationName}`
        : [modelName, otherName].sort().join('|');
      if (processed.has(pairKey)) continue;
      processed.add(pairKey);

      // Join table name: _Name for a named relation, _AToB otherwise.
      let joinTableName;
      let firstModel, secondModel, firstTableId, secondTableId;
      if (relationName) {
        joinTableName = `_${relationName}`;
        firstModel = model;
        secondModel = other;
        firstTableId = modelTableIds.get(modelName);
        secondTableId = modelTableIds.get(otherName);
      } else {
        const [first, second] = [modelName, otherName].sort();
        joinTableName = `_${first}To${second}`;
        firstModel = models.get(first);
        secondModel = models.get(second);
        firstTableId = modelTableIds.get(first);
        secondTableId = modelTableIds.get(second);
      }
      if (!firstTableId || !secondTableId) continue;

      const firstPk = getModelPk(firstModel);
      const secondPk = getModelPk(secondModel);

      const joinTable = {
        id: joinTableName,
        schema: defaultSchema(dialect),
        name: joinTableName,
        kind: 'table',
        external: false,
        comment: null,
        columns: [
          {
            name: 'A',
            type: getPkType(firstModel, dialect),
            nullable: false,
            default: null,
            primaryKey: true,
            unique: false,
            generated: false,
            enum: null,
            comment: null,
          },
          {
            name: 'B',
            type: getPkType(secondModel, dialect),
            nullable: false,
            default: null,
            primaryKey: true,
            unique: false,
            generated: false,
            enum: null,
            comment: null,
          },
        ],
        primaryKey: ['A', 'B'],
        foreignKeys: [
          {
            name: null,
            columns: ['A'],
            refTable: firstTableId,
            refColumns: [firstPk],
            onDelete: 'cascade',
            onUpdate: 'cascade',
          },
          {
            name: null,
            columns: ['B'],
            refTable: secondTableId,
            refColumns: [secondPk],
            onDelete: 'cascade',
            onUpdate: 'cascade',
          },
        ],
        uniques: [],
        indexes: [
          { name: null, columns: ['B'], unique: false, where: null, method: null },
        ],
        checks: [],
        rls: { enabled: false, forced: false },
        policies: [],
        triggers: [],
        definition: null,
        dependsOn: [],
        stats: null,
        file: model.file,
        line: model.line,
      };

      schema.tables.push(joinTable);
    }
  }
}

function getModelPk(model) {
  if (model.compoundId && model.compoundId.fields.length > 0) {
    const f = model.fields.find(x => x.name === model.compoundId.fields[0]);
    return f ? (f.map || f.name) : model.compoundId.fields[0];
  }
  const idField = model.fields.find(f => f.isId);
  if (idField) return idField.map || idField.name;
  return 'id';
}

function getPkType(model, dialect) {
  if (model.compoundId && model.compoundId.fields.length > 0) {
    const f = model.fields.find(x => x.name === model.compoundId.fields[0]);
    if (f) return prismaTypeToDb(f.type, dialect, f.nativeType, [], model.file, f.line) || 'integer';
  }
  const idField = model.fields.find(f => f.isId);
  if (idField) return prismaTypeToDb(idField.type, dialect, idField.nativeType, [], model.file, idField.line) || 'integer';
  return 'integer';
}

// ---------------------------------------------------------------------------
// prismaModelNames: Map of model name -> table id, for usage.mjs
// ---------------------------------------------------------------------------

export function prismaModelNames(files) {
  const result = new Map();
  for (const f of files) {
    const tokens = tokenizePrisma(f.text);
    const s = new TokenStream(tokens);
    while (!s.atEnd()) {
      const t = s.next();
      if (!t) break;
      if (t.type === 'word' && t.value === 'model') {
        s.skipNewlines();
        const nameTok = s.next();
        if (!nameTok || nameTok.type !== 'word') continue;
        const modelName = nameTok.value;
        s.skipNewlines();
        if (!s.peek() || s.peek().value !== '{') continue;
        s.next();
        const body = parseBalanced(s, '{', '}');
        // Quick scan for @@map and @@schema
        let map = null;
        let schema = null;
        let ignore = false;
        const bs = new TokenStream(body);
        while (!bs.atEnd()) {
          const bt = bs.next();
          if (bt && bt.type === 'punct' && bt.value === '@' && bs.peek() && bs.peek().value === '@') {
            bs.next();
            const attrName = bs.next();
            if (!attrName) continue;
            bs.skipNewlines();
            if (bs.peek() && bs.peek().value === '(') {
              bs.next();
              const inner = parseBalanced(bs, '(', ')');
              const args = parseAttrArgs(inner);
              const val = args.positional[0];
              if (attrName.value === 'map' && val && val.kind === 'string') map = val.value;
              if (attrName.value === 'schema' && val && val.kind === 'string') schema = val.value;
            } else if (attrName.value === 'ignore') {
              ignore = true;
            }
          }
        }
        if (!ignore) {
          const tableName = map || modelName;
          result.set(modelName, tableId(schema, tableName));
        }
      }
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// prismaRelationMap: Map of "Model.field" -> table id for relation fields.
// Used by usage.mjs to resolve nested include/select/with.
// ---------------------------------------------------------------------------

export function prismaRelationMap(files) {
  const result = new Map();

  // First pass: collect model names and their table ids
  const modelTableIds = prismaModelNames(files);

  // Second pass: find relation fields
  for (const f of files) {
    const tokens = tokenizePrisma(f.text);
    const s = new TokenStream(tokens);

    while (!s.atEnd()) {
      const t = s.next();
      if (!t) break;
      if (t.type !== 'word' || t.value !== 'model') continue;

      s.skipNewlines();
      const nameTok = s.next();
      if (!nameTok || nameTok.type !== 'word') continue;
      const modelName = nameTok.value;
      s.skipNewlines();
      if (!s.peek() || s.peek().value !== '{') continue;
      s.next();
      const body = parseBalanced(s, '{', '}');

      // Parse fields looking for relation fields
      const bs = new TokenStream(body);
      while (!bs.atEnd()) {
        const bt = bs.next();
        if (!bt) break;
        if (bt.type === 'newline') continue;
        if (bt.type === 'doc') continue;

        // Block attribute @@ - skip
        if (bt.type === 'punct' && bt.value === '@' && bs.peek() && bs.peek().value === '@') {
          bs.next();
          const attrName = bs.next();
          if (attrName && bs.peek() && bs.peek().value === '(') {
            bs.next();
            parseBalanced(bs, '(', ')');
          }
          continue;
        }

        if (bt.type === 'word') {
          const fieldName = bt.value;
          bs.skipNewlines();
          const typeTok = bs.next();
          if (!typeTok || typeTok.type !== 'word') continue;
          const fieldType = typeTok.value;

          // Check for [] or ?
          let isList = false;
          while (bs.peek() && bs.peek().type === 'punct') {
            const p = bs.peek();
            if (p.value === '[') {
              bs.next();
              if (bs.peek() && bs.peek().value === ']') bs.next();
              isList = true;
            } else if (p.value === '?') {
              bs.next();
            } else break;
          }

          // Check if the type is a known model
          const targetTableId = modelTableIds.get(fieldType);
          if (!targetTableId) {
            // Skip attributes on this line
            while (!bs.atEnd() && bs.peek().type !== 'newline') bs.next();
            continue;
          }

          // This is a relation field
          result.set(`${modelName}.${fieldName}`, targetTableId);

          // Skip attributes on this line
          while (!bs.atEnd() && bs.peek().type !== 'newline') bs.next();
        }
      }
    }
  }

  return result;
}
