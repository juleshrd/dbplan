// Docs test: the documentation matches the code.
//
// Checks:
//   - every relative link and image in README.md and docs/*.md exists
//     (missing images fail the test like any other missing file);
//   - every picture in docs/images is used in README.md or docs/*.md,
//     and every picture is within its size limit;
//   - every image in the docs is a local file that exists (no http(s)
//     images, srcset included, code fences ignored), and every SVG in
//     docs/images/badges is used and self-contained (no script, no
//     external href or url);
//   - every script, option and check id named in the docs exists in the code,
//     and every check id in the code is documented;
//   - versions agree (README badge, package.json, both plugin.json files,
//     DBPLAN_VERSION in plan.mjs);
//   - no em dash in README.md or docs/*.md.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DOCS = join(REPO, 'docs');

function readText(path) {
  return readFileSync(path, 'utf-8');
}

// ---------------------------------------------------------------------------
// collect the markdown files
// ---------------------------------------------------------------------------

function markdownFiles() {
  const out = [join(REPO, 'README.md')];
  for (const f of readdirSync(DOCS)) {
    if (f.endsWith('.md')) out.push(join(DOCS, f));
  }
  return out.sort();
}

// ---------------------------------------------------------------------------
// links and images
// ---------------------------------------------------------------------------

function extractLinks(text, file) {
  const out = [];
  // markdown links: [text](url)
  const mdRe = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let m;
  while ((m = mdRe.exec(text)) !== null) {
    out.push({ url: m[1], file, kind: 'link' });
  }
  // html img src
  const imgRe = /<img[^>]+src="([^"]+)"/g;
  while ((m = imgRe.exec(text)) !== null) {
    out.push({ url: m[1], file, kind: 'image' });
  }
  // html picture source srcset
  const srcRe = /<source[^>]+srcset="([^"]+)"/g;
  while ((m = srcRe.exec(text)) !== null) {
    out.push({ url: m[1], file, kind: 'image' });
  }
  return out;
}

function isExternal(url) {
  return /^(https?:|mailto:|#|\/\/)/.test(url);
}

test('every relative link and image exists', () => {
  const missing = [];
  for (const file of markdownFiles()) {
    const text = readText(file);
    const dir = dirname(file);
    for (const { url, kind } of extractLinks(text, file)) {
      if (isExternal(url)) continue;
      // strip anchor
      const path = url.split('#')[0];
      if (!path) continue;
      const full = resolve(dir, path);
      if (!existsSync(full)) {
        missing.push(`${relative(REPO, file)}: ${kind} "${url}" does not exist`);
      }
    }
  }
  assert.deepEqual(missing, [], 'every relative link and image must exist');
});

// ---------------------------------------------------------------------------
// every picture in docs/images is used, and within its size limit
// ---------------------------------------------------------------------------

function docsImages() {
  return readdirSync(join(DOCS, 'images')).filter((f) => /\.(png|gif)$/i.test(f)).sort();
}

// every image url referenced in README.md or docs/*.md, as a repo-relative path
function referencedImages() {
  const used = new Set();
  for (const file of markdownFiles()) {
    const text = readText(file);
    const dir = dirname(file);
    for (const { url } of extractLinks(text, file)) {
      if (isExternal(url)) continue;
      const path = url.split('#')[0];
      if (!path) continue;
      let rel = resolve(dir, path).replace(REPO, '').replace(/\\/g, '/');
      if (rel.startsWith('/')) rel = rel.slice(1);
      used.add(rel);
    }
  }
  return used;
}

test('every picture in docs/images is used in the docs', () => {
  const used = referencedImages();
  const unused = [];
  for (const f of docsImages()) {
    const rel = `docs/images/${f}`;
    if (!used.has(rel)) unused.push(rel);
  }
  assert.deepEqual(unused, [], 'every picture in docs/images must be referenced in README.md or docs/*.md');
});

test('pictures are within their size limits', () => {
  const PNG_MAX = 500 * 1024;          // stills: 500 KB
  const DEMO_GIF_MAX = 6 * 1024 * 1024; // the big demo.gif: 6 MB
  const GIF_MAX = 4 * 1024 * 1024;      // the other gifs: 4 MB
  const problems = [];
  for (const f of docsImages()) {
    const size = statSync(join(DOCS, 'images', f)).size;
    if (f.endsWith('.png') && size > PNG_MAX) problems.push(`${f}: ${size} bytes exceeds 500 KB`);
    else if (f === 'demo.gif' && size > DEMO_GIF_MAX) problems.push(`${f}: ${size} bytes exceeds 6 MB`);
    else if (f.endsWith('.gif') && f !== 'demo.gif' && size > GIF_MAX) problems.push(`${f}: ${size} bytes exceeds 4 MB`);
  }
  assert.deepEqual(problems, [], 'pictures must be within their size limits');
});

// ---------------------------------------------------------------------------
// images are local files; badge SVGs are used and self-contained
// ---------------------------------------------------------------------------

// the text with fenced code blocks removed, so examples inside them are
// not read as real images
function withoutCodeFences(text) {
  const out = [];
  let fence = null; // { char, len } of the opening marker
  for (const line of text.split('\n')) {
    const m = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (fence) {
      const rest = m ? line.slice(m[0].length) : '';
      if (m && m[1][0] === fence.char && m[1].length >= fence.len && /^\s*$/.test(rest)) fence = null;
      continue;
    }
    if (m) {
      fence = { char: m[1][0], len: m[1].length };
      continue;
    }
    out.push(line);
  }
  return out.join('\n');
}

// every image reference in a markdown file: markdown images (also inside
// linked badges [![alt](img)](target)), <img src> and <source srcset>
// (a srcset holds comma-separated candidates, each "url descriptor")
function extractImages(text, file) {
  const out = [];
  let m;
  const mdRe = /!\[[^\]]*\]\(\s*([^)\s]+)/g;
  while ((m = mdRe.exec(text)) !== null) out.push({ url: m[1], file });
  const imgRe = /<img[^>]+?\ssrc="([^"]+)"/g;
  while ((m = imgRe.exec(text)) !== null) out.push({ url: m[1], file });
  const srcRe = /<source[^>]+?\ssrcset="([^"]+)"/g;
  while ((m = srcRe.exec(text)) !== null) {
    for (const candidate of m[1].split(',')) {
      const url = candidate.trim().split(/\s+/)[0];
      if (url) out.push({ url, file });
    }
  }
  return out;
}

function isRemoteImage(url) {
  return /^(https?:)?\/\//.test(url);
}

test('images are local files that exist, and badge SVGs are used and self-contained', () => {
  const problems = [];
  const usedImages = new Set();

  // every image in README.md and docs/*.md is a local file that exists
  for (const file of markdownFiles()) {
    const text = withoutCodeFences(readText(file));
    for (const { url } of extractImages(text, file)) {
      if (isRemoteImage(url)) {
        problems.push(`${relative(REPO, file)}: image "${url}" is remote, not a local file`);
        continue;
      }
      const path = url.split('#')[0];
      if (!path) continue;
      let rel = resolve(dirname(file), path).replace(REPO, '').replace(/\\/g, '/');
      if (rel.startsWith('/')) rel = rel.slice(1);
      usedImages.add(rel);
      if (!existsSync(resolve(dirname(file), path))) {
        problems.push(`${relative(REPO, file)}: image "${url}" does not exist`);
      }
    }
  }

  // every SVG in docs/images/badges is used, with no script and no
  // external href or url (fragment-only references like url(#clip-x) are fine)
  const badgesDir = join(DOCS, 'images', 'badges');
  for (const f of readdirSync(badgesDir).filter((f) => f.endsWith('.svg')).sort()) {
    const rel = `docs/images/badges/${f}`;
    if (!usedImages.has(rel)) problems.push(`${rel} is not referenced in README.md or docs/*.md`);
    const svg = readText(join(badgesDir, f));
    if (/<script/i.test(svg)) problems.push(`${rel}: contains a <script`);
    if (/<foreignObject/i.test(svg)) problems.push(`${rel}: contains a <foreignObject`);
    let m;
    const hrefRe = /(?:xlink:)?href\s*=\s*"([^"]*)"/gi;
    while ((m = hrefRe.exec(svg)) !== null) {
      if (!m[1].startsWith('#')) problems.push(`${rel}: external href "${m[1]}"`);
    }
    const urlRe = /url\(\s*['"]?([^'")]+)['"]?\s*\)/gi;
    while ((m = urlRe.exec(svg)) !== null) {
      if (!m[1].startsWith('#')) problems.push(`${rel}: external url(${m[1]})`);
    }
  }

  assert.deepEqual(problems, [], 'images must be local files that exist; badge SVGs must be used and self-contained');
});

// ---------------------------------------------------------------------------
// scripts and options named in the docs exist in the code
// ---------------------------------------------------------------------------

const SCRIPTS_DIR = join(REPO, 'skills/dbplan/scripts');

function scriptNames() {
  return readdirSync(SCRIPTS_DIR).filter((f) => f.endsWith('.mjs'));
}

test('every script named in the docs exists', () => {
  const existing = new Set(scriptNames());
  const problems = [];
  for (const file of markdownFiles()) {
    const text = readText(file);
    const re = /scripts\/([a-z]+\.mjs)/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      if (!existing.has(m[1])) problems.push(`${relative(REPO, file)}: names scripts/${m[1]}, which does not exist`);
    }
    // also dbplan/serve.mjs and dbplan/query.mjs (copies of assets)
    const assetRe = /dbplan\/(serve|query)\.mjs/g;
    while ((m = assetRe.exec(text)) !== null) {
      const asset = join(REPO, 'skills/dbplan/assets', `${m[1]}.mjs`);
      if (!existsSync(asset)) problems.push(`${relative(REPO, file)}: names dbplan/${m[1]}.mjs, but the asset is missing`);
    }
  }
  assert.deepEqual(problems, []);
});

test('every option named in the docs exists in the scripts', () => {
  // collect all --options from the scripts' --help output and source
  const knownOptions = new Set();
  for (const f of scriptNames()) {
    const text = readText(join(SCRIPTS_DIR, f));
    const re = /--([a-z][a-z-]*)/g;
    let m;
    while ((m = re.exec(text)) !== null) knownOptions.add(m[1]);
  }
  // also serve.mjs and query.mjs assets
  for (const f of ['serve.mjs', 'query.mjs']) {
    const text = readText(join(REPO, 'skills/dbplan/assets', f));
    const re = /--([a-z][a-z-]*)/g;
    let m;
    while ((m = re.exec(text)) !== null) knownOptions.add(m[1]);
  }
  // options the docs mention
  const docOptions = new Set();
  for (const file of markdownFiles()) {
    const text = readText(file);
    const re = /--([a-z][a-z-]*)/g;
    let m;
    while ((m = re.exec(text)) !== null) docOptions.add(m[1]);
  }
  // Options from other tools mentioned in the docs (claude, codex, git, npm,
  // demo/make.mjs) are not dbplan script options and are skipped.
  const IGNORE = new Set([
    'E2%89%A518', 'http', 'https',
    'marketplace', 'test', 'out',
    'version', 'help',
    'porcelain', 'since', 'max-count', 'name-only', 'format', 'is-inside-work-tree',
    'ls-files', 'rev-parse', 'global', 'add', 'rm', 'cached', 'r', 'depth', 'branch',
    'strict-mcp-config', 'mcp-config', 'allowedTools', 'disallowedTools',
    'output-format', 'verbose', 'sandbox', 'skip-git-repo-check', 'ephemeral',
    'color', 'prompt-file', 'output', 'enabled-tools',
  ]);
  const problems = [];
  for (const opt of docOptions) {
    if (IGNORE.has(opt)) continue;
    if (!knownOptions.has(opt)) {
      // could be a generic flag like --version or --help in a git command
      if (['version', 'help', 'json', 'stop', 'porcelain', 'since', 'max-count', 'name-only', 'format', 'is-inside-work-tree', 'ls-files', 'rev-parse', 'global', 'add', 'rm', 'cached', 'r', 'depth', 'branch'].includes(opt)) continue;
      problems.push(`docs name --${opt}, which no script accepts`);
    }
  }
  assert.deepEqual(problems, []);
});

// ---------------------------------------------------------------------------
// check ids: every check in the code is documented, and vice versa
// ---------------------------------------------------------------------------

test('every health check id is documented and exists', async () => {
  // a file: URL: a bare absolute path is not a valid ESM specifier on Windows
  const { CHECKS } = await import(pathToFileURL(join(SCRIPTS_DIR, 'lib/health.mjs')).href);
  const codeIds = new Set(CHECKS.map((c) => c.id));

  // ids mentioned in docs
  const docText = markdownFiles().map((f) => readText(f)).join('\n');
  const problems = [];

  // every code check id must appear in health-checks.md
  const healthDoc = readText(join(DOCS, 'health-checks.md'));
  for (const id of codeIds) {
    if (!healthDoc.includes(`\`${id}\``)) {
      problems.push(`check "${id}" exists in code but is not documented in health-checks.md`);
    }
  }

  // every check id mentioned in backticks in health-checks.md must exist
  const mentionedRe = /`([a-z][a-z-]+)`/g;
  let m;
  while ((m = mentionedRe.exec(healthDoc)) !== null) {
    const id = m[1];
    // skip non-check-id words
    if (['true', 'false', 'null', 'public', 'anon', 'authenticated', 'select', 'insert', 'update', 'delete', 'all', 'using', 'check', 'security_invoker', 'search_path', 'security', 'definer', 'read', 'write'].includes(id)) continue;
    if (/^[a-z]+(-[a-z]+)+$/.test(id) && !codeIds.has(id)) {
      // could be a drift kind or other hyphenated word; only flag if it looks like a check id
      const driftKinds = ['missing-in-db', 'missing-in-code', 'column-missing-in-db', 'column-missing-in-code', 'type-differs', 'nullable-differs', 'index-missing-in-db', 'rls-differs'];
      if (!driftKinds.includes(id)) {
        problems.push(`health-checks.md documents "${id}", which is not a check id in the code`);
      }
    }
  }

  assert.deepEqual(problems, []);
});

// ---------------------------------------------------------------------------
// versions agree
// ---------------------------------------------------------------------------

test('versions agree across manifests, README badge and plan.mjs', () => {
  const pkg = JSON.parse(readText(join(REPO, 'package.json')));
  const claude = JSON.parse(readText(join(REPO, '.claude-plugin/plugin.json')));
  const marketplace = JSON.parse(readText(join(REPO, '.claude-plugin/marketplace.json')));
  const codex = JSON.parse(readText(join(REPO, '.codex-plugin/plugin.json')));
  const readme = readText(join(REPO, 'README.md'));

  const problems = [];
  const semverRe = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
  if (!semverRe.test(pkg.version)) problems.push(`package.json has invalid semantic version ${pkg.version}`);
  if (pkg.version !== claude.version) problems.push(`package.json (${pkg.version}) != .claude-plugin/plugin.json (${claude.version})`);
  if (pkg.version !== marketplace.version) problems.push(`package.json (${pkg.version}) != .claude-plugin/marketplace.json (${marketplace.version})`);
  if (pkg.version !== codex.version) problems.push(`package.json (${pkg.version}) != .codex-plugin/plugin.json (${codex.version})`);

  // The current-release badge must include the full semantic version,
  // including any prerelease suffix, in both its filename and SVG label.
  const badgeRe = /\[!\[Current release\]\(docs\/images\/badges\/(version-[^)]+\.svg)\)\]\(CHANGELOG\.md\)/;
  const badge = readme.match(badgeRe);
  const expectedBadge = `version-${pkg.version}.svg`;
  if (!badge) {
    problems.push('README.md has no current-release version badge');
  } else if (badge[1] !== expectedBadge) {
    problems.push(`README badge (${badge[1]}) != ${expectedBadge}`);
  }
  const badgePath = join(REPO, 'docs', 'images', 'badges', expectedBadge);
  if (existsSync(badgePath)) {
    const svg = readText(badgePath);
    if (!svg.includes(`aria-label="version: ${pkg.version}"`) || !svg.includes(`<title>version: ${pkg.version}</title>`)) {
      problems.push(`${expectedBadge} label != package.json (${pkg.version})`);
    }
  }

  // DBPLAN_VERSION in plan.mjs must agree too
  const planText = readText(join(SCRIPTS_DIR, 'lib/plan.mjs'));
  const dbvRe = /DBPLAN_VERSION\s*=\s*'([^']+)'/;
  const dbv = planText.match(dbvRe);
  if (!dbv) {
    problems.push('DBPLAN_VERSION not found in skills/dbplan/scripts/lib/plan.mjs');
  } else if (dbv[1] !== pkg.version) {
    problems.push(`DBPLAN_VERSION in plan.mjs (${dbv[1]}) != package.json (${pkg.version})`);
  }

  assert.deepEqual(problems, []);
});

// ---------------------------------------------------------------------------
// no em dash
// ---------------------------------------------------------------------------

test('no em dash in README.md or docs/*.md', () => {
  const problems = [];
  for (const file of markdownFiles()) {
    const text = readText(file);
    const lines = text.split('\n');
    lines.forEach((line, i) => {
      if (line.includes('—') || line.includes('–')) {
        problems.push(`${relative(REPO, file)}:${i + 1}: em/en dash: ${line.slice(0, 80)}`);
      }
    });
  }
  assert.deepEqual(problems, []);
});

// ---------------------------------------------------------------------------
// helper
// ---------------------------------------------------------------------------

function relative(from, to) {
  const rel = to.replace(from, '');
  return rel.startsWith('/') ? rel.slice(1) : rel;
}
