// sql-tokens.mjs — SQL tokenizer and statement splitter.
// Signatures: docs/contract.md. Zero dependencies, Node 18+, ES modules.
//
// tokenize(sql, dialect)   -> [{ type: "word|quoted|string|number|punct|param",
//                                value, raw, start, end, line }]
//   value  normalized value: quotes removed, escapes resolved, unquoted
//          Postgres words folded to lower case (raw keeps the source text)
//   start/end  offsets into the string that was tokenized
//   line   1-based line of the token start
//   comments are dropped; a dollar-quoted body is one string token;
//   MySQL /*! ... */ conditional comments are expanded: their contents are
//   tokenized in place (mysqldump puts real statements inside them)
//
// splitStatements(sql, dialect) -> [{ text, tokens, line }]
//   tokens are tokenize(text): start/end are offsets into text, line is absolute.
//   Knows DELIMITER (MySQL), COPY ... FROM stdin data blocks up to \\. and
//   psql backslash commands (Postgres dumps), which are skipped.

// These checks deliberately operate on UTF-16 code units, like the original
// regexes: non-BMP characters therefore count as two word characters.
function isWordStart(c) {
  if (c === undefined) return false;
  const code = c.charCodeAt(0);
  return code >= 0x80 || code === 0x5f ||
    (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}
function isWordPart(c) {
  if (c === undefined) return false;
  const code = c.charCodeAt(0);
  return code >= 0x80 || code === 0x24 || code === 0x5f ||
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}
function isDigit(c) {
  return c >= '0' && c <= '9';
}
function isHexDigit(c) {
  if (c === undefined) return false;
  const code = c.charCodeAt(0);
  return (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x46) || (code >= 0x61 && code <= 0x66);
}
function isSpace(c) {
  return c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === '\f' || c === '\v';
}

// Index just past the end of a delimited region starting at i (sql[i] is the
// opening character). `close` is the closing character; a doubled close is an
// escape; backslash escapes the next character when `backslash` is true.
function delimEnd(sql, i, close, backslash) {
  const n = sql.length;
  i++;
  while (i < n) {
    const c = sql[i];
    if (backslash && c === '\\') {
      i += 2;
      continue;
    }
    if (c === close) {
      if (sql[i + 1] === close) {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i++;
  }
  return n;
}

function dollarEnd(sql, i) {
  const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i, i + 64));
  if (!m) return null;
  const tag = m[0];
  const close = sql.indexOf(tag, i + tag.length);
  if (close < 0) return null;
  return { end: close + tag.length, tag };
}

function lineCommentEnd(sql, i) {
  const nl = sql.indexOf('\n', i);
  return nl < 0 ? sql.length : nl;
}

function blockCommentEnd(sql, i, nested) {
  const n = sql.length;
  let depth = 1;
  i += 2;
  while (i < n) {
    if (sql[i] === '*' && sql[i + 1] === '/') {
      depth--;
      i += 2;
      if (depth === 0) return i;
      continue;
    }
    if (nested && sql[i] === '/' && sql[i + 1] === '*') {
      depth++;
      i += 2;
      continue;
    }
    i++;
  }
  return n;
}

function unquote(raw, quote, backslash) {
  let s = raw.slice(1, raw.length - 1);
  s = s.split(quote + quote).join(quote);
  if (backslash) {
    s = s.replace(/\\(.)/gs, (m, ch) => {
      switch (ch) {
        case 'n': return '\n';
        case 't': return '\t';
        case 'r': return '\r';
        case '0': return '\0';
        case 'b': return '\b';
        case 'f': return '\f';
        case 'v': return '\v';
        case 'Z': return '\x1a';
        default: return ch;
      }
    });
  }
  return s;
}

const TWO_CHAR_OPS = new Set([
  '::', ':=', '<=', '>=', '<>', '!=', '||', '&&', '<<', '>>', '->', '#>',
  '~*', '!~', '^=', '+=', '-=', '*=', '/=', '%=',
]);
const THREE_CHAR_OPS = new Set(['->>', '#>>', '!~*']);

// Scans sql and pushes tokens into out. base/baseLine locate sql[0] inside the
// outer text (used when expanding MySQL conditional comments).
function scanTokens(sql, dialect, out, base, baseLine) {
  const n = sql.length;
  const pg = dialect === 'postgres';
  const mysql = dialect === 'mysql';
  const sqlite = dialect === 'sqlite';
  let i = 0;
  let line = baseLine;

  const advance = (e) => {
    for (let k = i; k < e && k < n; k++) if (sql[k] === '\n') line++;
    i = e;
  };
  const push = (type, value, raw, start, end, tokLine) => {
    out.push({ type, value, raw, start: base + start, end: base + end, line: tokLine });
  };

  while (i < n) {
    const c = sql[i];

    if (isSpace(c)) {
      advance(i + 1);
      continue;
    }

    // line comments
    if (c === '-' && sql[i + 1] === '-') {
      advance(lineCommentEnd(sql, i));
      continue;
    }
    if (mysql && c === '#') {
      advance(lineCommentEnd(sql, i));
      continue;
    }

    // block comments; MySQL conditional comments keep their contents
    if (c === '/' && sql[i + 1] === '*') {
      const e = blockCommentEnd(sql, i, pg);
      const conditional = mysql && (sql[i + 2] === '!' || (sql[i + 2] === 'M' && sql[i + 3] === '!'));
      if (conditional) {
        let innerStart = sql[i + 2] === 'M' ? i + 4 : i + 3;
        while (innerStart < e && isDigit(sql[innerStart])) innerStart++;
        if (sql[innerStart] === ' ') innerStart++;
        let innerLine = line;
        for (let k = i; k < innerStart && k < n; k++) if (sql[k] === '\n') innerLine++;
        scanTokens(sql.slice(innerStart, Math.max(innerStart, e - 2)), dialect, out, base + innerStart, innerLine);
      }
      advance(e);
      continue;
    }

    // strings
    if (c === "'") {
      const e = delimEnd(sql, i, "'", mysql);
      const raw = sql.slice(i, e);
      push('string', unquote(raw, "'", mysql), raw, i, e, line);
      advance(e);
      continue;
    }
    // Postgres E'...' escape strings
    if (pg && (c === 'E' || c === 'e') && sql[i + 1] === "'") {
      const e = delimEnd(sql, i + 1, "'", true);
      const raw = sql.slice(i, e);
      push('string', unquote(raw.slice(1), "'", true), raw, i, e, line);
      advance(e);
      continue;
    }

    // quoted identifiers and quoted strings
    if (c === '"') {
      const e = delimEnd(sql, i, '"', mysql);
      const raw = sql.slice(i, e);
      if (mysql) push('string', unquote(raw, '"', true), raw, i, e, line);
      else push('quoted', unquote(raw, '"', false), raw, i, e, line);
      advance(e);
      continue;
    }
    if (c === '`' && (mysql || sqlite)) {
      const e = delimEnd(sql, i, '`', false);
      const raw = sql.slice(i, e);
      push('quoted', unquote(raw, '`', false), raw, i, e, line);
      advance(e);
      continue;
    }
    if (c === '[' && sqlite) {
      const e = delimEnd(sql, i, ']', false);
      const raw = sql.slice(i, e);
      push('quoted', unquote(raw, ']', false), raw, i, e, line);
      advance(e);
      continue;
    }

    // dollar quotes and parameters
    if (c === '$') {
      const d = dollarEnd(sql, i);
      if (d) {
        const raw = sql.slice(i, d.end);
        push('string', raw.slice(d.tag.length, raw.length - d.tag.length), raw, i, d.end, line);
        advance(d.end);
        continue;
      }
      if (isDigit(sql[i + 1])) {
        let e = i + 1;
        while (e < n && isDigit(sql[e])) e++;
        const raw = sql.slice(i, e);
        push('param', raw, raw, i, e, line);
        advance(e);
        continue;
      }
      if (sqlite && isWordStart(sql[i + 1])) {
        let e = i + 1;
        while (e < n && isWordPart(sql[e])) e++;
        const raw = sql.slice(i, e);
        push('param', raw, raw, i, e, line);
        advance(e);
        continue;
      }
      push('punct', '$', '$', i, i + 1, line);
      advance(i + 1);
      continue;
    }
    if (c === '?' && (mysql || sqlite)) {
      push('param', '?', '?', i, i + 1, line);
      advance(i + 1);
      continue;
    }
    if (c === ':' && sqlite && isWordStart(sql[i + 1])) {
      let e = i + 1;
      while (e < n && isWordPart(sql[e])) e++;
      const raw = sql.slice(i, e);
      push('param', raw, raw, i, e, line);
      advance(e);
      continue;
    }

    // numbers
    if (isDigit(c) || (c === '.' && isDigit(sql[i + 1]))) {
      let e = i;
      if (c === '0' && (sql[i + 1] === 'x' || sql[i + 1] === 'X')) {
        e = i + 2;
        while (e < n && isHexDigit(sql[e])) e++;
      } else {
        while (e < n && isDigit(sql[e])) e++;
        if (sql[e] === '.') {
          e++;
          while (e < n && isDigit(sql[e])) e++;
        }
        if (sql[e] === 'e' || sql[e] === 'E') {
          let k = e + 1;
          if (sql[k] === '+' || sql[k] === '-') k++;
          if (isDigit(sql[k])) {
            e = k;
            while (e < n && isDigit(sql[e])) e++;
          }
        }
      }
      const raw = sql.slice(i, e);
      push('number', raw, raw, i, e, line);
      advance(e);
      continue;
    }

    // words (unquoted identifiers and keywords)
    if (isWordStart(c)) {
      let e = i + 1;
      while (e < n && isWordPart(sql[e])) e++;
      const raw = sql.slice(i, e);
      push('word', pg ? raw.toLowerCase() : raw, raw, i, e, line);
      advance(e);
      continue;
    }

    // punctuation, longest operators first
    const three = sql.slice(i, i + 3);
    const two = sql.slice(i, i + 2);
    let op;
    if (THREE_CHAR_OPS.has(three)) op = three;
    else if (TWO_CHAR_OPS.has(two)) op = two;
    else op = c;
    push('punct', op, op, i, i + op.length, line);
    advance(i + op.length);
  }
}

export function tokenize(sql, dialect = 'postgres') {
  const out = [];
  scanTokens(String(sql ?? ''), dialect, out, 0, 1);
  return out;
}

function isCopyFromStdin(tokens) {
  if (!tokens.length) return false;
  const first = tokens[0];
  if (first.type !== 'word' || first.value.toLowerCase() !== 'copy') return false;
  for (let k = 0; k + 1 < tokens.length; k++) {
    if (
      tokens[k].type === 'word' && tokens[k].value.toLowerCase() === 'from' &&
      tokens[k + 1].type === 'word' && tokens[k + 1].value.toLowerCase() === 'stdin'
    ) {
      return true;
    }
  }
  return false;
}

// Position just past the \\. line that ends a COPY data block.
function skipCopyData(sql, i) {
  const n = sql.length;
  while (i < n) {
    let nl = sql.indexOf('\n', i);
    if (nl < 0) nl = n;
    if (sql.slice(i, nl).trim() === '\\.') return nl < n ? nl + 1 : n;
    i = nl < n ? nl + 1 : n;
  }
  return n;
}

export function splitStatements(sql, dialect = 'postgres') {
  sql = String(sql ?? '');
  const n = sql.length;
  const pg = dialect === 'postgres';
  const mysql = dialect === 'mysql';
  const sqlite = dialect === 'sqlite';
  const statements = [];
  let i = 0;
  let line = 1;
  let stmtStart = -1;
  let stmtLine = 1;
  let delimiter = ';';
  let lineStart = true;

  const advance = (e) => {
    for (let k = i; k < e && k < n; k++) {
      const ch = sql[k];
      if (ch === '\n') {
        line++;
        lineStart = true;
      } else if (!isSpace(ch)) {
        lineStart = false;
      }
    }
    i = e;
  };

  const endStatement = (endPos) => {
    if (stmtStart < 0) return;
    const text = sql.slice(stmtStart, endPos);
    const tokens = tokenize(text, dialect);
    if (tokens.length > 0) {
      const lineOffset = stmtLine - 1;
      for (const t of tokens) t.line += lineOffset;
      statements.push({ text, tokens, line: stmtLine });
    }
    stmtStart = -1;
  };

  while (i < n) {
    const c = sql[i];

    if (isSpace(c)) {
      advance(i + 1);
      continue;
    }

    // psql backslash commands at the start of a line (Postgres dumps)
    if (pg && c === '\\' && lineStart) {
      advance(lineCommentEnd(sql, i));
      continue;
    }

    // DELIMITER is a mysql client command, not SQL: read it, switch the
    // statement terminator, emit nothing.
    if (
      mysql && lineStart &&
      sql.slice(i, i + 9).toLowerCase() === 'delimiter' &&
      !isWordPart(sql[i + 9])
    ) {
      const e = lineCommentEnd(sql, i);
      const m = /^\s*delimiter\s+(\S+)/i.exec(sql.slice(i, e));
      if (m) delimiter = m[1];
      advance(e);
      continue;
    }

    // line comments
    if (c === '-' && sql[i + 1] === '-') {
      advance(lineCommentEnd(sql, i));
      continue;
    }
    if (mysql && c === '#') {
      advance(lineCommentEnd(sql, i));
      continue;
    }

    // block comments (opaque for splitting; conditional comments count as content)
    if (c === '/' && sql[i + 1] === '*') {
      const e = blockCommentEnd(sql, i, pg);
      if (mysql && (sql[i + 2] === '!' || (sql[i + 2] === 'M' && sql[i + 3] === '!')) && stmtStart < 0) {
        stmtStart = i;
        stmtLine = line;
      }
      advance(e);
      continue;
    }

    // strings, quoted identifiers, dollar quotes: statement content, skip over
    if (
      c === "'" || c === '"' ||
      (c === '`' && (mysql || sqlite)) ||
      (c === '[' && sqlite) ||
      c === '$'
    ) {
      if (stmtStart < 0) {
        stmtStart = i;
        stmtLine = line;
      }
      let e;
      if (c === "'") e = delimEnd(sql, i, "'", mysql);
      else if (c === '"') e = delimEnd(sql, i, '"', mysql);
      else if (c === '`') e = delimEnd(sql, i, '`', false);
      else if (c === '[') e = delimEnd(sql, i, ']', false);
      else {
        const d = dollarEnd(sql, i);
        e = d ? d.end : i + 1;
      }
      advance(e);
      continue;
    }

    // statement terminator
    if (delimiter === ';' ? c === ';' : sql.startsWith(delimiter, i)) {
      const before = statements.length;
      endStatement(i);
      advance(i + delimiter.length);
      if (pg && statements.length > before && isCopyFromStdin(statements[statements.length - 1].tokens)) {
        advance(skipCopyData(sql, i));
      }
      continue;
    }

    if (stmtStart < 0) {
      stmtStart = i;
      stmtLine = line;
    }
    advance(i + 1);
  }
  endStatement(n);
  return statements;
}
