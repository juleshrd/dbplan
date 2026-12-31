// Read-only Git snapshots for a database migration report.
// Zero dependencies, Node 18+, ES modules. No checkout, temporary files or project writes.

import { spawnSync } from 'node:child_process';
import { extname } from 'node:path';
import { TextDecoder } from 'node:util';
import { resolveRoot, scanSchema } from '../scan.mjs';
import { maskSecrets } from '../describe.mjs';
import { diffSchemas } from './changes.mjs';

export const REPORT_LIMITS = Object.freeze({
  refLength: 256,
  pathLength: 512,
  treeEntries: 50000,
  treeOutputBytes: 16 * 1024 * 1024,
  diffOutputBytes: 8 * 1024 * 1024,
  filesPerSnapshot: 10000,
  fileBytes: 1024 * 1024,
  snapshotBytes: 32 * 1024 * 1024,
  touchedFiles: 5000,
  changes: 2000,
  warnings: 2000,
  notes: 2000,
  usagePerTable: 100,
  gitTimeoutMs: 30000,
  markdownTextLength: 1000,
});

const CAT_OUTPUT_BYTES = REPORT_LIMITS.snapshotBytes + REPORT_LIMITS.filesPerSnapshot * 128 + 1024;
const REGULAR_MODES = new Set(['100644', '100755']);
const CODE_EXT = new Set([
  '.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.mts', '.cts',
  '.py', '.go', '.rb', '.php', '.java', '.kt', '.kts', '.cs',
  '.rs', '.vue', '.svelte', '.astro', '.sql', '.prisma',
]);
const SKIP_DIRS = new Set([
  'node_modules', 'dist', 'build', '.git', 'vendor', 'dbplan',
  '.next', '.nuxt', '.svelte-kit', '.cache', 'coverage', '.turbo',
  '__pycache__', '.venv', 'venv', '.tox', '.mypy_cache',
]);
const SECRET_DIRS = new Set(['.ssh', '.aws', '.gnupg', '.kube', '.docker']);
const SECRET_EXT = new Set(['.pem', '.key', '.p12', '.pfx', '.jks', '.keystore', '.kdbx', '.ovpn']);
const SECRET_NAMES = new Set([
  '.npmrc', '.pypirc', '.netrc', 'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519',
  'credentials', 'credentials.json', 'secrets', 'secrets.json', 'secret', 'secret.json',
  'service-account.json', 'serviceaccount.json',
]);
const SECRET_NAME_RE = /(?:^|[._-])(?:secrets?|credentials?|passwords?|passwd|private-key|access-token|auth-token)(?:[._-]|$)/i;
const WINDOWS_RESERVED_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;
const UTF8 = new TextDecoder('utf-8', { fatal: true });

function compareText(a, b) {
  const aa = String(a ?? '');
  const bb = String(b ?? '');
  return aa < bb ? -1 : aa > bb ? 1 : 0;
}

function cleanText(value) {
  return maskSecrets(String(value ?? ''));
}

function validLine(value) {
  return Number.isInteger(value) && value > 0 ? value : null;
}

function gitResult(root, args, maxBuffer, input) {
  const result = spawnSync('git', ['-c', 'protocol.allow=never', ...args], {
    cwd: root,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_ALLOW_PROTOCOL: '',
      GIT_PROTOCOL_FROM_USER: '0',
      GIT_OPTIONAL_LOCKS: '0',
      GIT_NO_LAZY_FETCH: '1',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_LITERAL_PATHSPECS: '1',
      GIT_PAGER: 'cat',
      PAGER: 'cat',
    },
    input,
    timeout: REPORT_LIMITS.gitTimeoutMs,
    maxBuffer,
    shell: false,
    windowsHide: true,
  });
  if (result.error) {
    if (result.error.code === 'ENOENT') throw new Error('Git is not installed.');
    if (result.error.code === 'ETIMEDOUT') throw new Error('Git command timed out.');
    if (result.error.code === 'ENOBUFS') throw new Error('Git output exceeded the report limit.');
    throw new Error('Could not run Git.');
  }
  return result;
}

function gitOutput(root, args, options = {}) {
  const result = gitResult(
    root,
    args,
    options.maxBuffer || REPORT_LIMITS.treeOutputBytes,
    options.input
  );
  if (result.status !== 0 || !Buffer.isBuffer(result.stdout)) {
    throw new Error(options.errorMessage || 'Git command failed.');
  }
  return result.stdout;
}

function assertRepository(root) {
  const result = gitResult(root, ['rev-parse', '--is-inside-work-tree'], 4096);
  if (result.status !== 0 || !Buffer.isBuffer(result.stdout) || result.stdout.toString('utf8').trim() !== 'true') {
    throw new Error('Project root is not a Git work tree.');
  }
}

function validateRef(value, label) {
  if (
    typeof value !== 'string' ||
    !value ||
    value !== value.trim() ||
    value.length > REPORT_LIMITS.refLength ||
    value.startsWith('-') ||
    /[\u0000-\u0020\u007f:]/.test(value)
  ) {
    throw new Error(`Invalid ${label} ref.`);
  }
  return value;
}

function resolveCommit(root, ref, label) {
  const result = gitResult(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], 4096);
  const commit = Buffer.isBuffer(result.stdout) ? result.stdout.toString('ascii').trim() : '';
  if (result.status !== 0 || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) {
    throw new Error(`Cannot resolve ${label} ref to a commit.`);
  }
  return commit;
}

function splitNulls(buffer) {
  const out = [];
  let start = 0;
  for (let i = 0; i < buffer.length; i++) {
    if (buffer[i] !== 0) continue;
    out.push(buffer.subarray(start, i));
    start = i + 1;
  }
  if (start < buffer.length) out.push(buffer.subarray(start));
  return out;
}

function validRepoPath(path) {
  if (!path || path.length > REPORT_LIMITS.pathLength) return false;
  if (path.startsWith('/') || /[\\<>:"|?*\u0000-\u001f\u007f]/.test(path)) return false;
  const parts = path.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || /[. ]$/.test(part)) return false;
    if (WINDOWS_RESERVED_RE.test(part)) return false;
  }
  return true;
}

function decodePath(buffer) {
  try {
    const path = UTF8.decode(buffer);
    return validRepoPath(path) ? path : null;
  } catch {
    return null;
  }
}

function isSecretPath(path) {
  const parts = path.toLowerCase().split('/');
  if (parts.some((part) => SECRET_DIRS.has(part))) return true;
  const name = parts[parts.length - 1];
  const stem = name.replace(/\.[^.]+$/, '');
  if (name.startsWith('.env')) return true;
  if (SECRET_NAMES.has(name) || SECRET_NAMES.has(stem)) return true;
  if (SECRET_EXT.has(extname(name).toLowerCase())) return true;
  return SECRET_NAME_RE.test(name);
}

function isScannablePath(path) {
  const parts = path.split('/');
  if (parts.some((part) => SKIP_DIRS.has(part))) return false;
  if (path === 'drizzle/meta/_journal.json') return true;
  return CODE_EXT.has(extname(path).toLowerCase());
}

function readTree(root, commit) {
  const out = gitOutput(
    root,
    ['ls-tree', '-r', '-l', '-z', '--full-tree', commit, '--'],
    { maxBuffer: REPORT_LIMITS.treeOutputBytes, errorMessage: 'Could not read a Git snapshot.' }
  );
  const fields = splitNulls(out);
  if (fields.length > REPORT_LIMITS.treeEntries) {
    throw new Error(`Git snapshot has too many entries (limit ${REPORT_LIMITS.treeEntries}).`);
  }
  const entries = new Map();
  let unsafePaths = 0;
  for (const field of fields) {
    const tab = field.indexOf(9);
    if (tab < 0) throw new Error('Could not read a Git snapshot path.');
    const meta = field.subarray(0, tab).toString('ascii');
    const match = meta.match(/^([0-9]{6}) ([a-z]+) ([0-9a-f]+) +(-|[0-9]+)$/);
    if (!match || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(match[3])) {
      throw new Error('Could not read a Git snapshot entry.');
    }
    const path = decodePath(field.subarray(tab + 1));
    if (!path) {
      unsafePaths++;
      continue;
    }
    if (entries.has(path)) throw new Error('Git snapshot contains a duplicate path.');
    const size = match[4] === '-' ? null : Number(match[4]);
    if (size !== null && !Number.isSafeInteger(size)) throw new Error('Git snapshot file is too large.');
    entries.set(path, { path, mode: match[1], type: match[2], oid: match[3], size });
  }
  return { entries, unsafePaths };
}

function snapshotWarning(snapshot, file, message) {
  return { snapshot, file: file ? cleanText(file) : null, line: null, message: cleanText(message) };
}

function selectSnapshotEntries(tree, snapshot) {
  const label = snapshot === 'base' ? 'Base' : 'Head';
  const selected = [];
  const warnings = [];
  const platformFiles = new Set();
  const platformDirectories = new Set();
  let totalBytes = 0;
  const entries = [...tree.entries.values()].sort((a, b) => compareText(a.path, b.path));
  for (const entry of entries) {
    if (entry.type !== 'blob' || !REGULAR_MODES.has(entry.mode)) continue;
    if (isSecretPath(entry.path) || !isScannablePath(entry.path)) continue;
    if (entry.size === null || entry.size > REPORT_LIMITS.fileBytes) {
      warnings.push(snapshotWarning(snapshot, entry.path, 'File exceeds the 1 MiB limit and was not scanned.'));
      continue;
    }
    if (selected.length >= REPORT_LIMITS.filesPerSnapshot) {
      throw new Error(`${label} snapshot has too many scannable files (limit ${REPORT_LIMITS.filesPerSnapshot}).`);
    }
    totalBytes += entry.size;
    if (totalBytes > REPORT_LIMITS.snapshotBytes) {
      throw new Error(`${label} snapshot exceeds the 32 MiB scan limit.`);
    }
    const platformPath = entry.path.normalize('NFC').toLowerCase();
    const pathParts = platformPath.split('/');
    for (let i = 1; i < pathParts.length; i++) {
      const parent = pathParts.slice(0, i).join('/');
      if (platformFiles.has(parent)) {
        throw new Error(`${label} snapshot has paths that collide on this platform.`);
      }
      platformDirectories.add(parent);
    }
    if (platformFiles.has(platformPath) || platformDirectories.has(platformPath)) {
      throw new Error(`${label} snapshot has paths that collide on this platform.`);
    }
    platformFiles.add(platformPath);
    selected.push(entry);
  }
  return { selected, warnings };
}

function readSnapshot(root, tree, snapshot) {
  const { selected, warnings } = selectSnapshotEntries(tree, snapshot);
  const files = new Map();
  if (!selected.length) return { files, warnings };

  const input = selected.map((entry) => entry.oid).join('\n') + '\n';
  const out = gitOutput(root, ['cat-file', '--batch'], {
    input,
    maxBuffer: CAT_OUTPUT_BYTES,
    errorMessage: 'Could not read Git snapshot content.',
  });
  let offset = 0;
  for (const entry of selected) {
    const newline = out.indexOf(10, offset);
    if (newline < 0) throw new Error('Could not read a Git blob header.');
    const header = out.subarray(offset, newline).toString('ascii');
    const match = header.match(/^([0-9a-f]+) blob ([0-9]+)$/);
    if (!match || match[1] !== entry.oid) throw new Error('Git returned an unexpected blob.');
    const size = Number(match[2]);
    const start = newline + 1;
    const end = start + size;
    if (!Number.isSafeInteger(size) || size !== entry.size || end >= out.length || out[end] !== 10) {
      throw new Error('Git returned an invalid blob size.');
    }
    const content = out.subarray(start, end);
    offset = end + 1;

    let text = null;
    try {
      if (!content.includes(0)) {
        UTF8.decode(content);
        text = content.toString('utf8');
      }
    } catch {
      text = null;
    }
    if (text === null) {
      warnings.push(snapshotWarning(snapshot, entry.path, 'Binary or non-UTF-8 file was not scanned.'));
      continue;
    }
    files.set(entry.path, text);
  }
  if (offset !== out.length) throw new Error('Git returned unexpected snapshot data.');
  return { files, warnings };
}

function statusWord(code) {
  return {
    A: 'added',
    C: 'copied',
    D: 'deleted',
    M: 'modified',
    R: 'renamed',
    T: 'changed',
  }[code] || 'changed';
}

function readTouchedFiles(root, base, head, baseTree, headTree) {
  const out = gitOutput(
    root,
    [
      '-c', 'diff.external=',
      'diff', '--no-ext-diff', '--no-textconv', '--name-status', '--no-renames', '-z',
      base, head, '--',
    ],
    { maxBuffer: REPORT_LIMITS.diffOutputBytes, errorMessage: 'Could not read the Git diff.' }
  );
  const fields = splitNulls(out);
  const files = [];
  let ignored = 0;
  let i = 0;
  while (i < fields.length) {
    let status = fields[i++].toString('utf8');
    let pathBuffer;
    const tab = status.indexOf('\t');
    if (tab >= 0) {
      pathBuffer = Buffer.from(status.slice(tab + 1), 'utf8');
      status = status.slice(0, tab);
    } else {
      pathBuffer = fields[i++];
    }
    if (!pathBuffer || !/^[A-Z][0-9]{0,3}$/.test(status)) {
      throw new Error('Could not read the Git diff.');
    }
    const path = decodePath(pathBuffer);
    if (!path || isSecretPath(path)) {
      ignored++;
      continue;
    }
    const before = baseTree.entries.get(path);
    const after = headTree.entries.get(path);
    if (
      (before && (before.type !== 'blob' || before.mode === '120000')) ||
      (after && (after.type !== 'blob' || after.mode === '120000'))
    ) {
      ignored++;
      continue;
    }
    files.push({ file: path, status: statusWord(status[0]) });
  }
  if (files.length > REPORT_LIMITS.touchedFiles) {
    throw new Error(`Git diff has too many touched files (limit ${REPORT_LIMITS.touchedFiles}).`);
  }
  files.sort((a, b) => compareText(a.file, b.file) || compareText(a.status, b.status));
  const seen = new Set();
  const unique = [];
  for (const file of files) {
    const item = { file: cleanText(file.file), status: file.status };
    const key = JSON.stringify(item);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  return { files: unique, ignored };
}

function scanWarning(snapshot, warning) {
  const rawFile = warning && warning.file ? String(warning.file) : '';
  const file = rawFile && validRepoPath(rawFile) && !isSecretPath(rawFile) ? rawFile : null;
  return {
    snapshot,
    file: file ? cleanText(file) : null,
    line: validLine(warning && warning.line),
    message: cleanText(warning && warning.message ? warning.message : 'Unknown scan warning.'),
  };
}

function scanNote(snapshot, note) {
  return { snapshot, message: cleanText(note) };
}

function snapshotRank(snapshot) {
  return snapshot === 'base' ? 0 : snapshot === 'head' ? 1 : 2;
}

function sortWarnings(warnings) {
  return warnings.sort((a, b) =>
    snapshotRank(a.snapshot) - snapshotRank(b.snapshot) ||
    compareText(a.file, b.file) ||
    (a.line || 0) - (b.line || 0) ||
    compareText(a.message, b.message)
  );
}

function sortNotes(notes) {
  return notes.sort((a, b) =>
    snapshotRank(a.snapshot) - snapshotRank(b.snapshot) || compareText(a.message, b.message)
  );
}

function tableUsage(table, baseSchema, headSchema) {
  const wanted = String(table).toLowerCase();
  const seen = new Set();
  const usage = [];
  for (const [snapshot, schema] of [['base', baseSchema], ['head', headSchema]]) {
    for (const item of schema.usage || []) {
      if (String(item.table).toLowerCase() !== wanted) continue;
      const file = String(item.file || '');
      if (!validRepoPath(file) || isSecretPath(file)) continue;
      const entry = {
        file: cleanText(file),
        line: validLine(item.line),
        op: cleanText(item.op),
        how: cleanText(item.how),
        snapshot,
      };
      const key = JSON.stringify(entry);
      if (seen.has(key)) continue;
      seen.add(key);
      usage.push(entry);
    }
  }
  usage.sort((a, b) =>
    compareText(a.file, b.file) ||
    (a.line || 0) - (b.line || 0) ||
    compareText(a.op, b.op) ||
    compareText(a.how, b.how) ||
    snapshotRank(a.snapshot) - snapshotRank(b.snapshot)
  );
  return {
    level: 'table',
    usageTotal: usage.length,
    usage: usage.slice(0, REPORT_LIMITS.usagePerTable),
  };
}

function bounded(list, limit, label) {
  if (list.length > limit) throw new Error(`Report has too many ${label} (limit ${limit}).`);
  return list;
}

export function createMigrationReport(rootArg, options = {}) {
  const root = resolveRoot(rootArg);
  const baseRef = validateRef(options.base, 'base');
  const headRef = validateRef(options.head, 'head');
  assertRepository(root);
  const baseCommit = resolveCommit(root, baseRef, 'base');
  const headCommit = resolveCommit(root, headRef, 'head');
  const baseTree = readTree(root, baseCommit);
  const headTree = readTree(root, headCommit);
  const touched = readTouchedFiles(root, baseCommit, headCommit, baseTree, headTree);

  const baseSnapshot = readSnapshot(root, baseTree, 'base');
  const baseSchema = scanSchema(root, {
    files: [...baseSnapshot.files.keys()],
    readText: (file) => baseSnapshot.files.get(file),
  }).schema;
  const headSnapshot = readSnapshot(root, headTree, 'head');
  const headSchema = scanSchema(root, {
    files: [...headSnapshot.files.keys()],
    readText: (file) => headSnapshot.files.get(file),
  }).schema;

  const rawChanges = diffSchemas(baseSchema, headSchema);
  bounded(rawChanges, REPORT_LIMITS.changes, 'table changes');
  const changes = rawChanges.map((change) => ({
    table: cleanText(change.table),
    change: change.change,
    details: (change.details || []).map(cleanText),
    impact: tableUsage(change.table, baseSchema, headSchema),
  }));
  changes.sort((a, b) => compareText(a.table, b.table) || compareText(a.change, b.change));

  const warnings = [
    ...baseSnapshot.warnings,
    ...headSnapshot.warnings,
    ...(baseSchema.warnings || []).map((warning) => scanWarning('base', warning)),
    ...(headSchema.warnings || []).map((warning) => scanWarning('head', warning)),
  ];
  if (baseTree.unsafePaths) {
    warnings.push(snapshotWarning('base', null, `Skipped ${baseTree.unsafePaths} unsafe snapshot paths.`));
  }
  if (headTree.unsafePaths) {
    warnings.push(snapshotWarning('head', null, `Skipped ${headTree.unsafePaths} unsafe snapshot paths.`));
  }
  if (touched.ignored) {
    warnings.push(snapshotWarning(
      'report',
      null,
      `Skipped ${touched.ignored} touched paths that were sensitive, links, submodules or unsafe.`
    ));
  }
  bounded(warnings, REPORT_LIMITS.warnings, 'warnings');

  const notes = [
    ...(baseSchema.notes || []).map((note) => scanNote('base', note)),
    ...(headSchema.notes || []).map((note) => scanNote('head', note)),
  ];
  bounded(notes, REPORT_LIMITS.notes, 'scan notes');

  return {
    version: 1,
    base: { ref: cleanText(baseRef), commit: baseCommit },
    head: { ref: cleanText(headRef), commit: headCommit },
    changes,
    files: touched.files,
    warnings: sortWarnings(warnings),
    notes: sortNotes(notes),
  };
}

function markdownText(value) {
  let text = cleanText(value)
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .trim();
  if (text.length > REPORT_LIMITS.markdownTextLength) {
    text = text.slice(0, REPORT_LIMITS.markdownTextLength) + '...';
  }
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\\`*_{}\[\]()#+\-!|~$]/g, '\\$&');
}

export function renderMarkdown(report) {
  const out = [
    '# Database migration report',
    '',
    `- Base: ${markdownText(report.base.ref)} (${markdownText(report.base.commit)})`,
    `- Head: ${markdownText(report.head.ref)} (${markdownText(report.head.commit)})`,
    '',
    '## Table changes',
    '',
    'Usage is matched at table level only. It does not prove column-level impact.',
    '',
  ];
  const changes = Array.isArray(report.changes) ? report.changes : [];
  if (!changes.length) out.push('No table changes were found.', '');
  for (const change of changes) {
    out.push(`### ${markdownText(change.table)} (${markdownText(change.change)})`, '');
    const details = Array.isArray(change.details) ? change.details : [];
    if (!details.length) out.push('- No structural details were reported.');
    for (const detail of details) out.push(`- ${markdownText(detail)}`);
    const impact = change.impact || { level: 'table', usageTotal: 0, usage: [] };
    const usage = Array.isArray(impact.usage) ? impact.usage : [];
    if (!usage.length) out.push('- No usage was detected at table level.');
    for (const item of usage) {
      const snapshot = item.snapshot === 'base' ? 'Base' : 'Head';
      const line = item.line ? `:${item.line}` : '';
      out.push(
        `- ${snapshot} usage: ${markdownText(item.file)}${line} (${markdownText(item.op)}, ${markdownText(item.how)})`
      );
    }
    const remaining = Math.max(0, Number(impact.usageTotal || 0) - usage.length);
    if (remaining) out.push(`- ${remaining} more usage entries are not shown.`);
    out.push('');
  }

  out.push('## Touched files', '');
  const files = Array.isArray(report.files) ? report.files : [];
  if (!files.length) out.push('No touched files are shown.', '');
  for (const file of files) out.push(`- ${markdownText(file.status)}: ${markdownText(file.file)}`);
  if (files.length) out.push('');

  out.push('## Warnings', '');
  const warnings = Array.isArray(report.warnings) ? report.warnings : [];
  if (!warnings.length) out.push('No warnings.', '');
  for (const warning of warnings) {
    const location = warning.file
      ? `${markdownText(warning.file)}${warning.line ? `:${warning.line}` : ''}: `
      : '';
    out.push(`- ${markdownText(warning.snapshot)}: ${location}${markdownText(warning.message)}`);
  }
  if (warnings.length) out.push('');

  out.push('## Scan notes', '');
  const notes = Array.isArray(report.notes) ? report.notes : [];
  if (!notes.length) out.push('No scan notes.', '');
  for (const note of notes) out.push(`- ${markdownText(note.snapshot)}: ${markdownText(note.message)}`);
  if (notes.length) out.push('');
  return out.join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
}

export function renderJson(report) {
  return JSON.stringify(report, null, 2) + '\n';
}
