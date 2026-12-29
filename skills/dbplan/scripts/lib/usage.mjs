// Find which code files read or write which tables.
// Zero dependencies, Node 18+, optimized for thousands of files.

import { extname } from 'node:path';

// ---------------------------------------------------------------------------
// File classification
// ---------------------------------------------------------------------------

const CODE_EXT = new Set([
  '.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.mts', '.cts',
  '.py', '.go', '.rb', '.php', '.java', '.kt', '.kts', '.cs',
  '.rs', '.vue', '.svelte', '.astro',
]);

const SKIP_PATTERNS = [
  /node_modules/,
  /\.min\.(js|css)$/,
  /\.bundle\.(js|css)$/,
  /\.generated\./,
  /\.g\.ts$/,
  /_generated\./,
  /\.gen\./,
  /prisma\/client/,
  /\.prisma\/client/,
  /drizzle\.config\./,
  /package-lock\.json$/,
  /yarn\.lock$/,
  /pnpm-lock\.yaml$/,
  /Cargo\.lock$/,
  /composer\.lock$/,
  /Gemfile\.lock$/,
  /\.lock$/,
  /\.sql$/,
  /\.prisma$/,
  /migrations?\//,
  /seeds?\//,
  /fixtures?\//,
  /__tests__\//,
  /\.test\./,
  /\.spec\./,
  /_test\./,
  /_spec\./,
  /\.d\.ts$/,
];

const MAX_FILE_SIZE = 1024 * 1024; // 1 MB

function shouldSkipFile(file, text) {
  if (text.length > MAX_FILE_SIZE) return true;
  for (const pattern of SKIP_PATTERNS) {
    if (pattern.test(file)) return true;
  }
  const ext = extname(file).toLowerCase();
  if (!CODE_EXT.has(ext)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Comment stripping (preserves line numbers and string contents)
// ---------------------------------------------------------------------------

// Replace comment characters with spaces, keeping newlines and strings intact.
// Handles // line comments, /* */ block comments, # line comments (Python/Ruby).
// Does NOT strip // inside strings, template literals, or URLs inside strings.
function stripComments(text, ext) {
  const isPyOrRb = ext === '.py' || ext === '.rb' || ext === '.cmake' || ext === '.yaml' || ext === '.yml';

  // Fast path: no comment markers at all
  const hasSlashSlash = text.includes('//');
  const hasSlashStar = text.includes('/*');
  const hasHash = isPyOrRb && text.includes('#');
  if (!hasSlashSlash && !hasSlashStar && !hasHash) return text;

  const chars = text.split('');
  const n = chars.length;
  let i = 0;
  let inString = null; // null | '"' | "'" | '`'
  let inTemplateExpr = 0; // depth of ${ } inside template literal

  while (i < n) {
    const ch = chars[i];

    if (inString === '`') {
      if (ch === '\\') { i += 2; continue; }
      if (ch === '$' && i + 1 < n && chars[i + 1] === '{') { inTemplateExpr++; i += 2; continue; }
      if (ch === '}' && inTemplateExpr > 0) { inTemplateExpr--; i++; continue; }
      if (ch === '`' && inTemplateExpr === 0) { inString = null; i++; continue; }
      i++;
      continue;
    }

    if (inString) {
      if (ch === '\\') { i += 2; continue; }
      if (ch === inString) { inString = null; i++; continue; }
      if (ch === '\n') { inString = null; i++; continue; } // unterminated string safety
      i++;
      continue;
    }

    if (inTemplateExpr > 0) {
      // Inside ${ ... } of a template literal - normal code rules apply
      if (ch === '"' || ch === "'") { inString = ch; i++; continue; }
      if (ch === '`') { inString = '`'; i++; continue; }
      if (ch === '{') { inTemplateExpr++; i++; continue; }
      if (ch === '}') { inTemplateExpr--; i++; continue; }
      if (ch === '/' && i + 1 < n && chars[i + 1] === '/') {
        while (i < n && chars[i] !== '\n') { chars[i] = ' '; i++; }
        continue;
      }
      if (ch === '/' && i + 1 < n && chars[i + 1] === '*') {
        chars[i] = ' '; chars[i + 1] = ' '; i += 2;
        while (i < n - 1 && !(chars[i] === '*' && chars[i + 1] === '/')) {
          if (chars[i] !== '\n') chars[i] = ' ';
          i++;
        }
        if (i < n - 1) { chars[i] = ' '; chars[i + 1] = ' '; i += 2; }
        continue;
      }
      i++;
      continue;
    }

    // Not in string or template expression
    if (ch === '"' || ch === "'") { inString = ch; i++; continue; }
    if (ch === '`') { inString = '`'; inTemplateExpr = 0; i++; continue; }

    // Line comment
    if (ch === '/' && i + 1 < n && chars[i + 1] === '/') {
      while (i < n && chars[i] !== '\n') { chars[i] = ' '; i++; }
      continue;
    }

    // Block comment
    if (ch === '/' && i + 1 < n && chars[i + 1] === '*') {
      chars[i] = ' '; chars[i + 1] = ' '; i += 2;
      while (i < n - 1 && !(chars[i] === '*' && chars[i + 1] === '/')) {
        if (chars[i] !== '\n') chars[i] = ' ';
        i++;
      }
      if (i < n - 1) { chars[i] = ' '; chars[i + 1] = ' '; i += 2; }
      continue;
    }

    // Hash comment (Python, Ruby)
    if (isPyOrRb && ch === '#') {
      while (i < n && chars[i] !== '\n') { chars[i] = ' '; i++; }
      continue;
    }

    i++;
  }

  return chars.join('');
}

// ---------------------------------------------------------------------------
// SQL detection in strings
// ---------------------------------------------------------------------------

// SQL keywords that can follow a table name in a query.
const SQL_AFTER_TABLE = new Set([
  'where', 'join', 'left', 'right', 'inner', 'outer', 'full', 'cross',
  'order', 'group', 'limit', 'offset', 'having', 'union', 'intersect',
  'except', 'returning', 'on', 'using', 'set', 'values', 'select',
  'insert', 'update', 'delete', 'from', 'into', 'as', 'with',
]);

// Check if a string looks like a real SQL query, not an English sentence.
function looksLikeSql(text) {
  // Quick pre-filter: must start with a SQL keyword (case-insensitive)
  const trimmed = text.trim();
  if (!trimmed) return false;
  const firstChar = trimmed[0].toLowerCase();
  if (firstChar !== 's' && firstChar !== 'i' && firstChar !== 'u' && firstChar !== 'd' && firstChar !== 'w') {
    return false;
  }

  // Normalize whitespace (including newlines) to single spaces for matching
  const lower = trimmed.toLowerCase().replace(/\s+/g, ' ');
  const firstWord = lower.split(' ', 1)[0];

  if (firstWord === 'select') {
    return isPlausibleSelect(lower);
  }
  if (firstWord === 'insert') {
    return /\binto\s+[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?\s*\(/i.test(lower) ||
           /\binto\s+[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?\s+(values|select|set)\b/i.test(lower);
  }
  if (firstWord === 'update') {
    return /\bupdate\s+[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?\s+set\b/i.test(lower);
  }
  if (firstWord === 'delete') {
    const m = lower.match(/\bdelete\s+from\s+([a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?)(.*)$/i);
    if (!m) return false;
    const rest = m[3].trim();
    if (!rest) return true;
    const nextWord = rest.split(/\s+/)[0].replace(/[^a-z]/g, '');
    return SQL_AFTER_TABLE.has(nextWord) || /^[;,)\]]/.test(rest);
  }
  if (firstWord === 'with' || firstWord === 'upsert') {
    return /\b(select|insert|update|delete)\b/i.test(lower);
  }
  return false;
}

// Validate a SELECT statement has a plausible shape:
// SELECT <column list> FROM <table> [<anything plausible>]
function isPlausibleSelect(lower) {
  // Extract the part between SELECT and FROM (the column list)
  const selectMatch = lower.match(/^select\s+(.*?)\s+from\s+/i);
  if (!selectMatch) return false;
  const columnList = selectMatch[1].trim();
  if (!columnList) return false;

  // Column list must look like SQL: names, commas, *, functions, aliases.
  // Reject English sentences like "a plan" or "the list".
  const englishWords = /\b(the|a|an|this|that|our|your|my|you|like|plan|list|some|any)\b/i;
  if (englishWords.test(columnList)) {
    // Allow if it still looks like a valid column list
    const looksLikeColumns =
      /^\*$/.test(columnList) ||
      /^[a-z_][a-z0-9_]*(\s*,\s*([a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?|\*|[a-z_][a-z0-9_]*\s*\([^)]*\)))*(\s+[a-z_][a-z0-9_]*)?$/i.test(columnList) ||
      /^[a-z_][a-z0-9_]*\s*\([^)]*\)/i.test(columnList);
    if (!looksLikeColumns) return false;
  }

  // After FROM, extract the table name and what follows
  const afterFrom = lower.slice(selectMatch[0].length);
  const tableMatch = afterFrom.match(/^([a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?)(.*)$/i);
  if (!tableMatch) return false;

  const rest = tableMatch[3].trim();
  if (!rest) return true; // "SELECT id FROM users" is valid

  // After the table name: end, punctuation, or an SQL word
  const nextChar = rest[0];
  if (/^[;,)\]]$/.test(nextChar)) return true;

  const nextWord = rest.split(/\s+/)[0].toLowerCase().replace(/[^a-z]/g, '');
  if (SQL_AFTER_TABLE.has(nextWord)) return true;

  // Could be an alias followed by an SQL word: "FROM users u WHERE ..."
  const parts = rest.split(/\s+/);
  if (parts.length >= 2) {
    const secondWord = parts[1].toLowerCase().replace(/[^a-z]/g, '');
    if (SQL_AFTER_TABLE.has(secondWord)) return true;
  }

  return false;
}

// Extract table names from a SQL string, with the operation for each table.
// Returns array of { name, op } where op is 'read', 'write', or 'delete'.
function extractSqlTables(sql) {
  const seen = new Map(); // name -> op
  const lower = sql.toLowerCase();

  function add(name, op) {
    if (!name || name === 'select' || name === 'where' || name === '(') return;
    const existing = seen.get(name);
    if (existing) {
      if ((op === 'write' || op === 'delete') && existing === 'read') {
        seen.set(name, op);
      }
      return;
    }
    seen.set(name, op);
  }

  const firstWord = lower.split(' ', 1)[0];

  // INSERT INTO table -> write
  if (firstWord === 'insert' || firstWord === 'upsert' || lower.includes(' insert ')) {
    const re = /\binsert\s+into\s+([a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)?)/gi;
    let m;
    while ((m = re.exec(lower)) !== null) add(m[1], 'write');
  }

  // UPDATE table SET -> write (requires SET to avoid ON CONFLICT DO UPDATE)
  if (firstWord === 'update' || lower.includes(' update ')) {
    const re = /\bupdate\s+([a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)?)\s+set\b/gi;
    let m;
    while ((m = re.exec(lower)) !== null) add(m[1], 'write');
  }

  // DELETE FROM table -> delete
  if (firstWord === 'delete' || lower.includes(' delete ')) {
    const re = /\bdelete\s+from\s+([a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)?)/gi;
    let m;
    while ((m = re.exec(lower)) !== null) add(m[1], 'delete');
  }

  // FROM table -> read (always check, covers SELECT and subqueries)
  {
    const re = /\bfrom\s+([a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)?)/gi;
    let m;
    while ((m = re.exec(lower)) !== null) add(m[1], 'read');
  }

  // JOIN table -> read
  if (lower.includes('join')) {
    const re = /\bjoin\s+([a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)?)/gi;
    let m;
    while ((m = re.exec(lower)) !== null) add(m[1], 'read');
  }

  const tables = [];
  for (const [name, op] of seen) {
    tables.push({ name, op });
  }
  return tables;
}

// ---------------------------------------------------------------------------
// Extract string literals from code (for SQL detection)
// ---------------------------------------------------------------------------

function extractStrings(text, fileExt) {
  const strings = [];
  const n = text.length;
  const isPy = fileExt === '.py';
  const isRb = fileExt === '.rb';
  let line = 1;
  let lineStart = 0;

  // Pre-compute line starts for fast line lookup within this function
  const lineStarts = [0];
  {
    let idx = text.indexOf('\n');
    while (idx !== -1) {
      lineStarts.push(idx + 1);
      idx = text.indexOf('\n', idx + 1);
    }
  }

  function lineOf(offset) {
    let lo = 0, hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  }

  let i = 0;
  while (i < n) {
    const ch = text[i];

    // Fast skip: advance to next interesting character
    if (ch !== '"' && ch !== "'" && ch !== '`' && ch !== '/' && ch !== '#' && ch !== '\n') {
      i++;
      continue;
    }

    if (ch === '\n') { i++; continue; }

    // Line comment - skip
    if (ch === '/' && i + 1 < n && text[i + 1] === '/') {
      const nl = text.indexOf('\n', i);
      i = nl === -1 ? n : nl;
      continue;
    }
    // Block comment - skip
    if (ch === '/' && i + 1 < n && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? n : end + 2;
      continue;
    }
    // Hash comment (Python/Ruby)
    if ((isPy || isRb) && ch === '#') {
      const nl = text.indexOf('\n', i);
      i = nl === -1 ? n : nl;
      continue;
    }

    // Python triple-quoted strings (check before single quotes)
    if (isPy && ch === '"' && i + 2 < n && text[i + 1] === '"' && text[i + 2] === '"') {
      const startLine = lineOf(i);
      const end = text.indexOf('"""', i + 3);
      const value = end === -1 ? text.slice(i + 3) : text.slice(i + 3, end);
      strings.push({ value, line: startLine, quote: '"""' });
      i = end === -1 ? n : end + 3;
      continue;
    }
    if (isPy && ch === "'" && i + 2 < n && text[i + 1] === "'" && text[i + 2] === "'") {
      const startLine = lineOf(i);
      const end = text.indexOf("'''", i + 3);
      const value = end === -1 ? text.slice(i + 3) : text.slice(i + 3, end);
      strings.push({ value, line: startLine, quote: "'''" });
      i = end === -1 ? n : end + 3;
      continue;
    }

    // Single/double quoted string
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const startLine = lineOf(i);
      let j = i + 1;
      // Find closing quote, handling escapes
      while (j < n) {
        const nextQuote = text.indexOf(quote, j);
        if (nextQuote === -1) { j = n; break; }
        // Check if escaped
        let backslashes = 0;
        let k = nextQuote - 1;
        while (k > i && text[k] === '\\') { backslashes++; k--; }
        if (backslashes % 2 === 0) { j = nextQuote; break; }
        j = nextQuote + 1;
      }
      const rawValue = text.slice(i + 1, j);
      // Unescape
      const value = rawValue.includes('\\') ? rawValue.replace(/\\(.)/g, '$1') : rawValue;
      strings.push({ value, line: startLine, quote });
      i = j + 1;
      continue;
    }

    // Template literal
    if (ch === '`') {
      const startLine = lineOf(i);
      let j = i + 1;
      let depth = 0;
      while (j < n) {
        const nextTick = text.indexOf('`', j);
        const nextExpr = text.indexOf('${', j);
        if (nextExpr !== -1 && (nextTick === -1 || nextExpr < nextTick)) {
          depth++;
          j = nextExpr + 2;
          continue;
        }
        if (nextTick === -1) { j = n; break; }
        // Check if escaped
        let backslashes = 0;
        let k = nextTick - 1;
        while (k > i && text[k] === '\\') { backslashes++; k--; }
        if (backslashes % 2 === 0) {
          if (depth === 0) { j = nextTick; break; }
          depth--;
        }
        j = nextTick + 1;
      }
      // Extract value, replacing ${...} with spaces
      let value = text.slice(i + 1, j);
      value = value.replace(/\$\{[^}]*\}/g, ' ');
      value = value.includes('\\') ? value.replace(/\\(.)/g, '$1') : value;
      strings.push({ value, line: startLine, quote: '`' });
      i = j + 1;
      continue;
    }

    i++;
  }

  return strings;
}

// ---------------------------------------------------------------------------
// Line number lookup (pre-computed for performance)
// ---------------------------------------------------------------------------

// Build an array of line start offsets for fast line number lookup.
function buildLineStarts(text) {
  const starts = [0];
  let idx = text.indexOf('\n');
  while (idx !== -1) {
    starts.push(idx + 1);
    idx = text.indexOf('\n', idx + 1);
  }
  return starts;
}

// Binary search: find the 1-based line number for a character offset.
function lineAt(lineStarts, offset) {
  let lo = 0, hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineStarts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

// ---------------------------------------------------------------------------
// Pattern matchers for different ORMs/query builders
// ---------------------------------------------------------------------------

// Receivers that make .from('x') NOT a Supabase table reference.
const NON_SUPABASE_FROM_RECEIVERS = new Set([
  'array', 'buffer', 'object', 'set', 'map', 'uint8array', 'uint16array',
  'uint32array', 'int8array', 'int16array', 'int32array', 'float32array',
  'float64array', 'bigint64array', 'biguint64array', 'dataview',
  'promise', 'reflect', 'json', 'math', 'number', 'string', 'boolean',
  'symbol', 'bigint', 'console', 'process', 'require', 'import',
  'storage', 'functions', 'auth', 'realtime', 'rpc',
]);

// Check if the receiver before .from( is a plausible Supabase client.
// Returns true if this .from() should be treated as a table reference.
function isSupabaseFromReceiver(text, fromIndex) {
  // Look backwards from .from( to find the receiver expression
  let i = fromIndex - 1;
  // Skip whitespace
  while (i >= 0 && /\s/.test(text[i])) i--;
  if (i < 0) return false;

  // The character before . should be part of the receiver
  // Walk back to find the full receiver chain
  let end = i + 1;
  while (i >= 0 && /[A-Za-z0-9_$.]/.test(text[i])) i--;
  const receiver = text.slice(i + 1, end);

  // Get the last component of the receiver chain
  const parts = receiver.split('.');
  const lastPart = parts[parts.length - 1].toLowerCase();

  if (NON_SUPABASE_FROM_RECEIVERS.has(lastPart)) return false;

  // If receiver ends with .storage, it's Supabase storage, not a table
  if (parts.length >= 2 && parts[parts.length - 2].toLowerCase() === 'storage') return false;

  // import x from 'table' - check if preceded by "import"
  const beforeReceiver = text.slice(Math.max(0, i - 20), i + 1);
  if (/\bimport\s+(?:\w+\s*,?\s*)*$/.test(beforeReceiver)) return false;
  if (/\bfrom\s*$/.test(beforeReceiver) && /\bimport\b/.test(text.slice(Math.max(0, i - 50), i))) return false;

  return true;
}

// Find the extent of a method call chain starting at a given position.
// Returns the end index (exclusive) of the chain.
// A chain continues across newlines only if the next non-whitespace char is '.'.
function findChainEnd(text, startIdx) {
  let i = startIdx;
  const n = text.length;
  let depth = 0;

  while (i < n) {
    const ch = text[i];

    if (ch === '(' || ch === '[' || ch === '{') { depth++; i++; continue; }
    if (ch === ')' || ch === ']' || ch === '}') {
      if (depth === 0) break;
      depth--; i++; continue;
    }
    if (depth > 0) { i++; continue; }

    // At depth 0
    if (ch === ';' || ch === '\n') {
      // Check if chain continues on next line (starts with .)
      if (ch === '\n') {
        let j = i + 1;
        while (j < n && (text[j] === ' ' || text[j] === '\t' || text[j] === '\n' || text[j] === '\r')) j++;
        if (j < n && text[j] === '.') { i = j; continue; }
      }
      break;
    }
    // Could be a method call chain: .method(
    if (ch === '.') {
      i++;
      continue;
    }
    i++;
  }

  return i;
}

// Supabase: .from('table').select/insert/update/upsert/delete
// The operation must come from the same call chain.
function findSupabaseUsage(text, schema, lineStarts) {
  const results = [];
  const fromRe = /\.from\(\s*['"]([^'"]+)['"]\s*\)/g;
  let m;

  while ((m = fromRe.exec(text)) !== null) {
    const tableName = m[1];
    const fromIdx = m.index;

    // Check the receiver is plausible
    if (!isSupabaseFromReceiver(text, fromIdx)) continue;

    // Check if this is a known table
    const table = schema.tables.find(t =>
      t.name === tableName || t.id === tableName ||
      t.id.endsWith('.' + tableName)
    );
    if (!table) continue;

    // Find the end of this call chain
    const chainEnd = findChainEnd(text, fromIdx + m[0].length);
    const chain = text.slice(fromIdx, chainEnd);

    // Determine operation from within the chain
    let op = 'read';
    // Write operations take precedence over read (insert().select() is a write)
    if (/\.(insert|upsert|update)\s*\(/.test(chain)) op = 'write';
    else if (/\.delete\s*\(/.test(chain)) op = 'delete';
    else if (/\.select\s*\(/.test(chain)) op = 'read';

    results.push({
      table: table.id,
      line: lineAt(lineStarts, fromIdx),
      op,
      how: 'supabase',
      columns: [],
    });
  }

  return results;
}

// Prisma: prisma.model.findMany/create/update/delete etc.
// Also detects nested include/select for related tables.
function findPrismaUsage(text, schema, prismaModels, prismaRelations, lineStarts) {
  if (!prismaModels || prismaModels.size === 0) return [];
  const results = [];

  // Pre-compile model name alternatives
  const modelPatterns = [];
  for (const [modelName, tableId] of prismaModels) {
    const clientNames = [modelName];
    if (modelName[0] === modelName[0].toUpperCase()) {
      clientNames.push(modelName[0].toLowerCase() + modelName.slice(1));
    }
    for (const clientName of clientNames) {
      modelPatterns.push({
        clientName,
        modelName,
        tableId,
        regex: new RegExp(
          `\\b\\w+(?:\\.\\w+)*\\.${escapeRegex(clientName)}\\.(findMany|findFirst|findUnique|findUniqueOrThrow|findFirstOrThrow|create|createMany|update|updateMany|upsert|delete|deleteMany|count|aggregate|groupBy)\\b`,
          'g'
        ),
      });
    }
  }

  for (const { clientName, modelName, tableId, regex } of modelPatterns) {
    let m;
    while ((m = regex.exec(text)) !== null) {
      const operation = m[1];
      const matchIdx = m.index;
      const table = schema.tables.find(t => t.id === tableId);
      if (!table) continue;

      let op = 'read';
      if (['create', 'createMany', 'update', 'updateMany', 'upsert'].includes(operation)) op = 'write';
      else if (['delete', 'deleteMany'].includes(operation)) op = 'delete';

      const line = lineAt(lineStarts, matchIdx);

      results.push({
        table: table.id,
        line,
        op,
        how: 'prisma',
        columns: [],
      });

      // Check for nested include/select/with in the arguments
      if (prismaRelations && prismaRelations.size > 0) {
        const chainEnd = findChainEnd(text, matchIdx + m[0].length);
        const chain = text.slice(matchIdx, chainEnd);
        const nested = findPrismaNestedRelations(chain, modelName, prismaRelations, schema, op);
        for (const n of nested) {
          results.push({
            table: n.tableId,
            line,
            op: n.op,
            how: 'prisma',
            columns: [],
          });
        }
      }
    }
  }

  return results;
}

// Find nested relation references in a Prisma query chain.
// Looks for include: { field: ... }, select: { field: ... }, and nested writes.
function findPrismaNestedRelations(chain, modelName, prismaRelations, schema, parentOp) {
  const results = [];
  const seen = new Set();

  // Match: fieldName: true, fieldName: {, fieldName: { include/select/create/update: ...
  // Look for "Model.field" keys in prismaRelations that appear in the chain
  for (const [key, targetTableId] of prismaRelations) {
    const dotIdx = key.indexOf('.');
    if (dotIdx < 0) continue;
    const keyModel = key.slice(0, dotIdx);
    const fieldName = key.slice(dotIdx + 1);

    // Only match relations from the current model (or nested models)
    // For simplicity, match any relation field name that appears as a key
    const re = new RegExp(`\\b${escapeRegex(fieldName)}\\s*:\\s*(true|\\{)`, 'g');
    let m;
    while ((m = re.exec(chain)) !== null) {
      const targetTable = schema.tables.find(t => t.id === targetTableId);
      if (!targetTable) continue;

      // Determine op: nested create/update = write, include/select = read
      const afterMatch = chain.slice(m.index + m[0].length);
      let nestedOp = 'read';
      if (parentOp === 'write' || parentOp === 'delete') {
        // Check if this is a nested write (create/update/delete inside)
        const nestedChainEnd = findChainEnd(chain, m.index);
        const nestedChain = chain.slice(m.index, nestedChainEnd);
        if (/\b(create|createMany|update|updateMany|upsert|delete|deleteMany|connectOrCreate)\s*:/.test(nestedChain)) {
          nestedOp = 'write';
        } else {
          nestedOp = parentOp === 'delete' ? 'delete' : 'write';
        }
      }

      const dedupKey = `${targetTableId}|${nestedOp}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);

      results.push({ tableId: targetTableId, op: nestedOp });
      break; // One match per relation field is enough
    }
  }

  return results;
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Drizzle: db.select().from(orders), db.insert(orders), db.update(orders),
// db.delete(orders), db.query.orders.findMany()
function findDrizzleUsage(text, schema, drizzleTables, lineStarts) {
  if (!drizzleTables || drizzleTables.size === 0) return [];
  const results = [];

  // Pre-compile patterns for each table variable
  const patterns = [];
  for (const [varName, tableId] of drizzleTables) {
    const table = schema.tables.find(t => t.id === tableId);
    if (!table) continue;
    const esc = escapeRegex(varName);
    patterns.push({
      varName,
      tableId: table.id,
      fromRe: new RegExp(`\\.from\\(\\s*${esc}\\s*\\)`, 'g'),
      insertRe: new RegExp(`\\.insert\\(\\s*${esc}\\s*\\)`, 'g'),
      updateRe: new RegExp(`\\.update\\(\\s*${esc}\\s*\\)`, 'g'),
      deleteRe: new RegExp(`\\.delete\\(\\s*${esc}\\s*\\)`, 'g'),
      queryRe: new RegExp(`\\.query\\.${esc}\\.`, 'g'),
      joinRe: new RegExp(`\\b(?:leftJoin|rightJoin|innerJoin|fullJoin|join)\\(\\s*${esc}\\b`, 'g'),
    });
  }

  for (const p of patterns) {
    // Check each pattern type
    const checks = [
      { re: p.fromRe, op: 'read' },
      { re: p.insertRe, op: 'write' },
      { re: p.updateRe, op: 'write' },
      { re: p.deleteRe, op: 'delete' },
      { re: p.queryRe, op: 'read' },
      { re: p.joinRe, op: 'read' },
    ];

    for (const { re, op } of checks) {
      let m;
      while ((m = re.exec(text)) !== null) {
        const line = lineAt(lineStarts, m.index);
        results.push({
          table: p.tableId,
          line,
          op,
          how: 'drizzle',
          columns: [],
        });

        // For db.query.X.findMany({ with: { ... } }), check nested relations
        if (re === p.queryRe) {
          const chainEnd = findChainEnd(text, m.index + m[0].length);
          const chain = text.slice(m.index, chainEnd);
          const withMatch = chain.match(/\bwith\s*:\s*\{([^}]*)\}/);
          if (withMatch) {
            // Look for known table variable names as keys in the with block
            for (const [otherVar, otherTableId] of drizzleTables) {
              if (otherVar === p.varName) continue;
              const keyRe = new RegExp(`\\b${escapeRegex(otherVar)}\\s*:`, 'g');
              if (keyRe.test(withMatch[1])) {
                const otherTable = schema.tables.find(t => t.id === otherTableId);
                if (otherTable) {
                  results.push({
                    table: otherTable.id,
                    line,
                    op: 'read',
                    how: 'drizzle',
                    columns: [],
                  });
                }
              }
            }
          }
        }
      }
    }
  }

  return results;
}

// Knex: knex('table'), knex.table('table'), .table('table')
function findKnexUsage(text, schema, lineStarts) {
  const results = [];

  // knex('table') or knex("table")
  const knexRe = /\bknex\(\s*['"]([^'"]+)['"]\s*\)/g;
  let m;
  while ((m = knexRe.exec(text)) !== null) {
    const tableName = m[1];
    const table = schema.tables.find(t =>
      t.name === tableName || t.id === tableName || t.id.endsWith('.' + tableName)
    );
    if (!table) continue;

    const chainEnd = findChainEnd(text, m.index + m[0].length);
    const chain = text.slice(m.index, chainEnd);

    let op = 'read';
    if (/\.(insert|update)\s*\(/.test(chain)) op = 'write';
    else if (/\.(del|delete)\s*\(/.test(chain)) op = 'delete';

    results.push({ table: table.id, line: lineAt(lineStarts, m.index), op, how: 'knex', columns: [] });
  }

  // .table('table')
  const tableRe = /\.table\(\s*['"]([^'"]+)['"]\s*\)/g;
  while ((m = tableRe.exec(text)) !== null) {
    const tableName = m[1];
    const table = schema.tables.find(t =>
      t.name === tableName || t.id === tableName || t.id.endsWith('.' + tableName)
    );
    if (!table) continue;

    results.push({ table: table.id, line: lineAt(lineStarts, m.index), op: 'read', how: 'knex', columns: [] });
  }

  return results;
}

// ---------------------------------------------------------------------------
// Main findUsage function
// ---------------------------------------------------------------------------

export function findUsage(schema, files, options = {}) {
  const { prismaModels, drizzleTables, prismaRelations } = options;
  const usageMap = new Map(); // key: table|file|op|how -> { table, file, line, op, how, columns }

  // Pre-build a table lookup map for faster matching
  const tableByName = new Map();
  const tableById = new Map();
  for (const t of schema.tables) {
    tableById.set(t.id, t);
    tableByName.set(t.name, t);
    tableByName.set(t.name.toLowerCase(), t);
    if (t.id.includes('.')) {
      const bareName = t.id.slice(t.id.indexOf('.') + 1);
      if (!tableByName.has(bareName)) tableByName.set(bareName, t);
    }
  }

  // Helper to find a table by name or id
  const findTable = (name) => {
    return tableById.get(name) ||
           tableByName.get(name) ||
           tableByName.get(name.toLowerCase()) ||
           schema.tables.find(t => t.id.endsWith('.' + name)) ||
           null;
  };

  for (const f of files) {
    const { file, text } = f;
    if (shouldSkipFile(file, text)) continue;

    const ext = extname(file).toLowerCase();
    const fileUsage = [];

    // Build line start offsets for fast line number lookup
    const lineStarts = buildLineStarts(text);

    // Strip comments for line-based matchers (preserves line numbers)
    const strippedText = stripComments(text, ext);

    // 1. SQL in strings (uses original text - extractStrings skips comments itself)
    const strings = extractStrings(text, ext);
    for (const str of strings) {
      if (!looksLikeSql(str.value)) continue;
      const tables = extractSqlTables(str.value);
      for (const { name: tableName, op } of tables) {
        const table = findTable(tableName);
        if (!table) continue;
        fileUsage.push({
          table: table.id,
          file,
          line: str.line,
          op,
          how: 'sql',
          columns: [],
        });
      }
    }

    // 2. Supabase (uses stripped text)
    for (const u of findSupabaseUsage(strippedText, schema, lineStarts)) {
      fileUsage.push({ ...u, file });
    }

    // 3. Prisma (uses stripped text)
    if (prismaModels) {
      for (const u of findPrismaUsage(strippedText, schema, prismaModels, prismaRelations, lineStarts)) {
        fileUsage.push({ ...u, file });
      }
    }

    // 4. Drizzle (uses stripped text)
    if (drizzleTables) {
      for (const u of findDrizzleUsage(strippedText, schema, drizzleTables, lineStarts)) {
        fileUsage.push({ ...u, file });
      }
    }

    // 5. Knex (uses stripped text)
    for (const u of findKnexUsage(strippedText, schema, lineStarts)) {
      fileUsage.push({ ...u, file });
    }

    // Deduplicate: one entry per table+file+op+how, keep first line
    for (const u of fileUsage) {
      const key = `${u.table}|${u.file}|${u.op}|${u.how}`;
      if (!usageMap.has(key)) {
        usageMap.set(key, u);
      }
    }
  }

  return [...usageMap.values()];
}
