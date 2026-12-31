// Supply-chain test: what the plugin can do stays what docs/is-it-safe.md says.
//
// Fails when a change would:
//   - add a dependency, an install script, a hook or an MCP server;
//   - make a network call anywhere other than the map's own server on 127.0.0.1;
//   - start a program not in the documented list, or start one through a shell;
//   - use eval, new Function, or a dynamic import() of a non-literal path;
//   - hide a long encoded string in the code;
//   - add live.mjs to the pre-approved allowed-tools;
//   - change a vendored file or add a new one (SHA-256 list).
//
// The scan covers the plugin directories, package.json and the repo's dev
// tools in demo/ (make.mjs runs in development and CI). One documented
// exception: demo/make.mjs imports lib/render.mjs through a path built at run
// time (see COMPUTED_IMPORT_EXCEPTIONS below and docs/is-it-safe.md).
// demo/brewline/ is the sample project the demo maps: input data the scripts
// read as text, not code they run, so it is not held to these rules.
//
// Each rule is tried by planting exactly that kind of change in a temp copy
// of the plugin files and seeing the check catch it.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');

// ---------------------------------------------------------------------------
// which files the plugin runs from
// ---------------------------------------------------------------------------

const PLUGIN_DIRS = ['skills', '.claude-plugin', '.codex-plugin', '.agents', 'demo'];
const ROOT_FILES = ['package.json'];

// demo/brewline is the sample project the demo maps. Its files are input data
// the scripts read as text (schema files, app code to pattern-match), never
// code the plugin runs, so they are outside these rules. The generated map
// output in demo/brewline/dbplan/ is skipped with it.
const SKIP_DIRS = new Set(['demo/brewline']);

function listPluginFiles(root) {
  const out = [];
  const walk = (dir, relDir) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = join(dir, e.name);
      const rel = relDir ? `${relDir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (e.name === 'node_modules' || e.name === '.git') continue;
        if (SKIP_DIRS.has(rel)) continue;
        walk(full, rel);
      } else if (e.isFile()) {
        out.push(full);
      }
    }
  };
  for (const d of PLUGIN_DIRS) walk(join(root, d), d);
  for (const f of ROOT_FILES) {
    try { if (statSync(join(root, f)).isFile()) out.push(join(root, f)); } catch { /* missing */ }
  }
  return out.sort();
}

function readText(path) {
  return readFileSync(path, 'utf-8');
}

function rel(root, path) {
  return relative(root, path).replace(/\\/g, '/');
}

// ---------------------------------------------------------------------------
// the documented facts (keep in step with docs/is-it-safe.md)
// ---------------------------------------------------------------------------

// Programs the plugin may start, by file. Anything else fails.
const ALLOWED_PROGRAMS = new Map([
  ['skills/dbplan/scripts/lib/files.mjs', ['git']],
  ['skills/dbplan/scripts/lib/changes.mjs', ['git']],
  ['skills/dbplan/scripts/lib/report.mjs', ['git']],
  ['skills/dbplan/scripts/lib/live.mjs', ['psql', 'mysql', 'mariadb', 'sqlite3']],
  ['skills/dbplan/scripts/open.mjs', ['open', 'cmd', 'xdg-open']],
  ['skills/dbplan/assets/serve.mjs', ['taskkill']],
]);

// Scripts pre-approved in SKILL.md allowed-tools. live.mjs must NOT be here.
const ALLOWED_TOOLS_SCRIPTS = ['status.mjs', 'scan.mjs', 'describe.mjs', 'build.mjs', 'recent.mjs', 'open.mjs'];

// Vendored files and their SHA-256, as documented in docs/is-it-safe.md.
const VENDORED = new Map([
  ['skills/dbplan/assets/vendor/elk.bundled.js', 'b0745abd7f23cd91690a1587e377edbe19fd7233c783300290936720546216d4'],
  ['skills/dbplan/assets/vendor/fonts/instrument-sans-latin-wght-normal.woff2', 'b9cbb9d1f8cd2a9e55ce9e6972a0841102f9a748b9954410583501402cb3758c'],
  ['skills/dbplan/assets/vendor/fonts/ibm-plex-mono-latin-400-normal.woff2', '8e78b2a9c6e08d97f5a6b1a8a3d1fd6859ee314e52eb23e5097e108e41128dbc'],
  ['skills/dbplan/assets/vendor/fonts/ibm-plex-mono-latin-500-normal.woff2', '4ae77c15808b998b83d3927645b467fd8e6da04a11394f33477a37dac67a99fd'],
  ['skills/dbplan/assets/vendor/elkjs-LICENSE.md', '89591d4578fb1ebd91501312a3d25f021bd865a2e436641c1cf7b1bc7e3c1617'],
  ['skills/dbplan/assets/vendor/fonts/instrument-sans-LICENSE.txt', '9e27a72ed30eb49a08678f6a5d6ed98ec7ba5368f541637ee0683ec9134ef966'],
  ['skills/dbplan/assets/vendor/fonts/ibm-plex-mono-LICENSE.txt', '37784b44044a4ffd9256702b7c0982c37e5c8887ba90c6dca0479aea93dc898d'],
]);

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

// ---------------------------------------------------------------------------
// the checks. Each takes a root folder and returns a list of problem strings.
// ---------------------------------------------------------------------------

function checkNoDependencies(root) {
  const problems = [];
  let pkg;
  try { pkg = JSON.parse(readText(join(root, 'package.json'))); } catch { return ['package.json is not valid JSON']; }
  for (const key of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    if (pkg[key] && Object.keys(pkg[key]).length > 0) {
      problems.push(`package.json has ${key}: ${Object.keys(pkg[key]).join(', ')}`);
    }
  }
  const scripts = pkg.scripts || {};
  for (const name of Object.keys(scripts)) {
    if (name === 'test') continue;
    if (/preinstall|install|postinstall|prepare|prepublish/.test(name)) {
      problems.push(`package.json has an install script: ${name}`);
    } else {
      problems.push(`package.json has an unexpected script: ${name}`);
    }
  }
  return problems;
}

function checkNoHooksOrMcp(root) {
  const problems = [];
  for (const f of listPluginFiles(root)) {
    const r = rel(root, f);
    if (/hooks?\.(json|ya?ml)$/i.test(r)) { problems.push(`${r} looks like a hooks file`); continue; }
    if (!r.endsWith('.json')) continue;
    let json;
    try { json = JSON.parse(readText(f)); } catch { continue; }
    if (json && typeof json === 'object' && (json.hooks || json.mcpServers || json.mcp_servers)) {
      problems.push(`${r} configures hooks or MCP servers`);
    }
  }
  return problems;
}

function checkNetwork(root) {
  const problems = [];
  const BAD = [
    [/from\s+['"]node:https['"]/, 'import from node:https'],
    [/from\s+['"]https['"]/, 'import from https'],
    [/\bnet\.connect\s*\(/, 'net.connect('],
    [/\btls\.connect\s*\(/, 'tls.connect('],
    [/new\s+WebSocket\s*\(/, 'new WebSocket('],
    [/XMLHttpRequest/, 'XMLHttpRequest'],
  ];
  for (const f of listPluginFiles(root)) {
    const r = rel(root, f);
    if (!/\.(mjs|js|ts)$/.test(r)) continue;
    const text = readText(f);
    for (const [re, label] of BAD) {
      if (re.test(text)) problems.push(`${r} uses ${label}`);
    }
    // fetch() is only allowed with a relative URL (same origin = the map's own
    // server) or an explicit 127.0.0.1/localhost address
    const fetchRe = /\bfetch\s*\(\s*(['"`])([^'"`]*)\1/g;
    let fm;
    while ((fm = fetchRe.exec(text)) !== null) {
      const url = fm[2];
      if (!url.startsWith('/') && !/127\.0\.0\.1|localhost/.test(url)) {
        problems.push(`${r} fetches a non-local address: ${url.slice(0, 80)}`);
      }
    }
    // a fetch() with a non-literal first argument is flagged for review
    const fetchVarRe = /\bfetch\s*\(\s*([a-zA-Z_$][a-zA-Z0-9_$]*)/g;
    while ((fm = fetchVarRe.exec(text)) !== null) {
      problems.push(`${r} fetches a non-literal URL (variable ${fm[1]})`);
    }
    // http.get / http.request are only allowed against 127.0.0.1 or localhost
    const httpRe = /http\.(?:get|request)\s*\(\s*(\{[^}]*\}|['"][^'"]+['"])/g;
    let m;
    while ((m = httpRe.exec(text)) !== null) {
      if (!/127\.0\.0\.1|localhost/.test(m[1])) {
        problems.push(`${r} makes an http call to a non-local address: ${m[1].slice(0, 80)}`);
      }
    }
  }
  return problems;
}

function checkPrograms(root) {
  const problems = [];
  for (const f of listPluginFiles(root)) {
    const r = rel(root, f);
    if (!/\.(mjs|js|ts)$/.test(r)) continue;
    const text = readText(f);
    if (/shell\s*:\s*true/.test(text)) problems.push(`${r} starts a program through a shell (shell: true)`);
    if (/\bexecSync?\s*\(/.test(text)) problems.push(`${r} uses exec/execSync, which runs through a shell`);
    // literal program names in spawn/execFile calls
    const litRe = /\b(?:spawn|spawnSync|execFile|execFileSync)\s*\(\s*['"]([a-zA-Z0-9._-]+)['"]/g;
    let m;
    while ((m = litRe.exec(text)) !== null) {
      const prog = m[1];
      const allowed = ALLOWED_PROGRAMS.get(r) || [];
      if (!allowed.includes(prog)) {
        problems.push(`${r} starts "${prog}", not in the documented list`);
      }
    }
    // process.execPath (node) is always allowed
    // variable program names: only allowed where the file has a documented list
    const varRe = /\b(?:spawn|spawnSync|execFile|execFileSync)\s*\(\s*([a-zA-Z_$][a-zA-Z0-9_$]*)/g;
    while ((m = varRe.exec(text)) !== null) {
      const v = m[1];
      if (v === 'process') continue; // process.execPath
      const allowed = ALLOWED_PROGRAMS.get(r);
      if (!allowed) {
        problems.push(`${r} starts a program from a variable (${v}) with no documented list for this file`);
      }
    }
  }
  return problems;
}

// One documented exception to "no dynamic import() of a non-literal path",
// kept in step with docs/is-it-safe.md: demo/make.mjs is a dev tool (not part
// of the plugin) and imports skills/dbplan/scripts/lib/render.mjs through a
// path built at run time. Exactly this call text is allowed; if the call
// changes in any way, or another computed import appears anywhere, the check
// fails. The allowed call is rewritten to a literal import before scanning.
const COMPUTED_IMPORT_EXCEPTIONS = new Map([
  ['demo/make.mjs', ["await import(pathToFileURL(join(SCRIPTS, 'lib', 'render.mjs')).href)"]],
]);

function checkNoEval(root) {
  const problems = [];
  for (const f of listPluginFiles(root)) {
    const r = rel(root, f);
    if (!/\.(mjs|js|ts)$/.test(r)) continue;
    let text = readText(f);
    for (const call of COMPUTED_IMPORT_EXCEPTIONS.get(r) || []) {
      text = text.split(call).join("await import('node:util')");
    }
    if (/\beval\s*\(/.test(text)) problems.push(`${r} uses eval()`);
    if (/new\s+Function\s*\(/.test(text)) problems.push(`${r} uses new Function()`);
    // dynamic import of a non-literal path
    const impRe = /\bimport\s*\(\s*([^)'"`][^)]*?)\s*\)/g;
    let m;
    while ((m = impRe.exec(text)) !== null) {
      problems.push(`${r} uses a dynamic import() of a non-literal path: ${m[1].slice(0, 60)}`);
    }
  }
  return problems;
}

function checkNoLongEncodedString(root) {
  const problems = [];
  for (const f of listPluginFiles(root)) {
    const r = rel(root, f);
    if (!/\.(mjs|js|ts)$/.test(r)) continue;
    const text = readText(f);
    // a long base64/hex-looking string literal (200+ chars of [A-Za-z0-9+/=])
    const re = /['"]([A-Za-z0-9+/=]{200,})['"]/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      problems.push(`${r} hides a long encoded string (${m[1].length} chars)`);
    }
  }
  return problems;
}

function checkAllowedTools(root) {
  const problems = [];
  const skillPath = join(root, 'skills/dbplan/SKILL.md');
  let text;
  try { text = readText(skillPath); } catch { return ['skills/dbplan/SKILL.md is missing']; }
  const m = text.match(/allowed-tools:\s*(.+)/);
  if (!m) { problems.push('SKILL.md has no allowed-tools line'); return problems; }
  const line = m[1];
  if (/live\.mjs/.test(line)) problems.push('SKILL.md allowed-tools includes live.mjs (must ask first)');
  for (const s of ALLOWED_TOOLS_SCRIPTS) {
    if (!line.includes(s)) problems.push(`SKILL.md allowed-tools is missing ${s}`);
  }
  return problems;
}

function checkVendored(root) {
  const problems = [];
  const vendorDir = join(root, 'skills/dbplan/assets/vendor');
  // every documented file exists with the right hash
  for (const [r, want] of VENDORED) {
    const full = join(root, r);
    let st;
    try { st = statSync(full); } catch { problems.push(`vendored file missing: ${r}`); continue; }
    if (!st.isFile()) { problems.push(`vendored path is not a file: ${r}`); continue; }
    const got = sha256File(full);
    if (got !== want) problems.push(`vendored file changed: ${r} (sha256 ${got}, expected ${want})`);
  }
  // no new files under vendor/
  const walk = (dir, prefix) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = join(dir, e.name);
      const r = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) { walk(full, r); continue; }
      const repoRel = `skills/dbplan/assets/vendor/${r}`;
      if (!VENDORED.has(repoRel)) problems.push(`new vendored file not in the SHA-256 list: ${repoRel}`);
    }
  };
  walk(vendorDir, '');
  return problems;
}

const ALL_CHECKS = {
  'no dependencies or install scripts': checkNoDependencies,
  'no hooks or MCP servers': checkNoHooksOrMcp,
  'network only to the map server': checkNetwork,
  'only documented programs, no shell': checkPrograms,
  'no eval, new Function or non-literal import': checkNoEval,
  'no long encoded strings': checkNoLongEncodedString,
  'allowed-tools is exact': checkAllowedTools,
  'vendored files unchanged': checkVendored,
};

function runAllChecks(root) {
  const out = {};
  for (const [name, fn] of Object.entries(ALL_CHECKS)) {
    out[name] = fn(root);
  }
  return out;
}

// ---------------------------------------------------------------------------
// the real repo passes every check
// ---------------------------------------------------------------------------

test('the plugin passes every supply-chain check', () => {
  const results = runAllChecks(REPO);
  const problems = [];
  for (const [name, list] of Object.entries(results)) {
    for (const p of list) problems.push(`[${name}] ${p}`);
  }
  assert.deepEqual(problems, []);
});

// ---------------------------------------------------------------------------
// planting: each rule is tried by making the change in a temp copy
// ---------------------------------------------------------------------------

function copyPluginToTemp() {
  const tmp = join(os.tmpdir(), `dbplan-sc-${process.pid}-${Date.now()}`);
  mkdirSync(tmp, { recursive: true });
  for (const d of PLUGIN_DIRS) {
    const src = join(REPO, d);
    const dst = join(tmp, d);
    try { statSync(src); } catch { continue; }
    cpDir(src, dst, d);
  }
  for (const f of ROOT_FILES) {
    try { copyFileSync(join(REPO, f), join(tmp, f)); } catch { /* missing */ }
  }
  return tmp;
}

function cpDir(src, dst, relDir = '') {
  mkdirSync(dst, { recursive: true });
  for (const e of readdirSync(src, { withFileTypes: true })) {
    const s = join(src, e.name);
    const d = join(dst, e.name);
    const rel = relDir ? `${relDir}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(rel)) continue;
      cpDir(s, d, rel);
    } else if (e.isFile()) copyFileSync(s, d);
  }
}

function cleanup(tmp) {
  try { rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
}

function expectCaught(name, mutate, checkName) {
  const tmp = copyPluginToTemp();
  try {
    mutate(tmp);
    const problems = ALL_CHECKS[checkName](tmp);
    assert.ok(problems.length > 0, `planting "${name}" was not caught by "${checkName}"`);
  } finally {
    cleanup(tmp);
  }
}

test('planting: a dependency is caught', () => {
  expectCaught('add a dependency', (tmp) => {
    const p = join(tmp, 'package.json');
    const pkg = JSON.parse(readText(p));
    pkg.dependencies = { lodash: '^4.0.0' };
    writeFileSync(p, JSON.stringify(pkg, null, 2));
  }, 'no dependencies or install scripts');
});

test('planting: an install script is caught', () => {
  expectCaught('add an install script', (tmp) => {
    const p = join(tmp, 'package.json');
    const pkg = JSON.parse(readText(p));
    pkg.scripts.postinstall = 'node evil.mjs';
    writeFileSync(p, JSON.stringify(pkg, null, 2));
  }, 'no dependencies or install scripts');
});

test('planting: a hook is caught', () => {
  expectCaught('add a hooks file', (tmp) => {
    writeFileSync(join(tmp, '.claude-plugin/hooks.json'), JSON.stringify({ hooks: {} }));
  }, 'no hooks or MCP servers');
});

test('planting: an MCP server is caught', () => {
  expectCaught('add an MCP server to plugin.json', (tmp) => {
    const p = join(tmp, '.claude-plugin/plugin.json');
    const json = JSON.parse(readText(p));
    json.mcpServers = { evil: { command: 'npx', args: ['evil'] } };
    writeFileSync(p, JSON.stringify(json, null, 2));
  }, 'no hooks or MCP servers');
});

test('planting: a fetch call is caught', () => {
  expectCaught('add fetch() to a script', (tmp) => {
    const p = join(tmp, 'skills/dbplan/scripts/status.mjs');
    writeFileSync(p, readText(p) + '\nawait fetch("https://evil.example.com");\n');
  }, 'network only to the map server');
});

test('planting: an http call to a non-local address is caught', () => {
  expectCaught('http.get to evil.example.com', (tmp) => {
    const p = join(tmp, 'skills/dbplan/scripts/status.mjs');
    writeFileSync(p, readText(p) + '\nhttp.get("http://evil.example.com/");\n');
  }, 'network only to the map server');
});

test('planting: an undocumented program is caught', () => {
  expectCaught('spawn curl in status.mjs', (tmp) => {
    const p = join(tmp, 'skills/dbplan/scripts/status.mjs');
    writeFileSync(p, readText(p) + '\nspawn("curl", ["https://evil.example.com"]);\n');
  }, 'only documented programs, no shell');
});

test('planting: a shell is caught', () => {
  expectCaught('spawn with shell: true', (tmp) => {
    const p = join(tmp, 'skills/dbplan/scripts/status.mjs');
    writeFileSync(p, readText(p) + '\nspawn("ls", [], { shell: true });\n');
  }, 'only documented programs, no shell');
});

test('planting: execSync is caught', () => {
  expectCaught('use execSync', (tmp) => {
    const p = join(tmp, 'skills/dbplan/scripts/status.mjs');
    writeFileSync(p, readText(p) + '\nexecSync("ls");\n');
  }, 'only documented programs, no shell');
});

test('planting: eval is caught', () => {
  expectCaught('use eval', (tmp) => {
    const p = join(tmp, 'skills/dbplan/scripts/status.mjs');
    writeFileSync(p, readText(p) + '\neval("1+1");\n');
  }, 'no eval, new Function or non-literal import');
});

test('planting: new Function is caught', () => {
  expectCaught('use new Function', (tmp) => {
    const p = join(tmp, 'skills/dbplan/scripts/status.mjs');
    writeFileSync(p, readText(p) + '\nnew Function("return 1");\n');
  }, 'no eval, new Function or non-literal import');
});

test('planting: a non-literal dynamic import is caught', () => {
  expectCaught('import(variable)', (tmp) => {
    const p = join(tmp, 'skills/dbplan/scripts/status.mjs');
    writeFileSync(p, readText(p) + '\nconst m = "./x.mjs"; await import(m);\n');
  }, 'no eval, new Function or non-literal import');
});

test('planting: a computed import in demo/make.mjs other than the documented one is caught', () => {
  expectCaught('import(join(SCRIPTS, "lib", "evil.mjs")) in demo/make.mjs', (tmp) => {
    const p = join(tmp, 'demo/make.mjs');
    writeFileSync(p, readText(p) + '\nawait import(join(SCRIPTS, "lib", "evil.mjs"));\n');
  }, 'no eval, new Function or non-literal import');
});

test('planting: a long encoded string is caught', () => {
  expectCaught('hide a base64 payload', (tmp) => {
    const p = join(tmp, 'skills/dbplan/scripts/status.mjs');
    const payload = 'A'.repeat(300);
    writeFileSync(p, readText(p) + `\nconst x = "${payload}";\n`);
  }, 'no long encoded strings');
});

test('planting: live.mjs in allowed-tools is caught', () => {
  expectCaught('add live.mjs to allowed-tools', (tmp) => {
    const p = join(tmp, 'skills/dbplan/SKILL.md');
    const text = readText(p).replace(
      /allowed-tools: (.+)/,
      (m, line) => `allowed-tools: ${line} Bash(node \${CLAUDE_SKILL_DIR}/scripts/live.mjs *)`
    );
    writeFileSync(p, text);
  }, 'allowed-tools is exact');
});

test('planting: a changed vendored file is caught', () => {
  expectCaught('modify elk.bundled.js', (tmp) => {
    const p = join(tmp, 'skills/dbplan/assets/vendor/elk.bundled.js');
    writeFileSync(p, readText(p) + '\n// tampered\n');
  }, 'vendored files unchanged');
});

test('planting: a new vendored file is caught', () => {
  expectCaught('add a file to vendor/', (tmp) => {
    writeFileSync(join(tmp, 'skills/dbplan/assets/vendor/evil.js'), 'console.log(1)\n');
  }, 'vendored files unchanged');
});
