// Fake client programs (psql, mysql, sqlite3, claude, codex, vibe) that work
// on POSIX and Windows alike, found by the same route a real program is
// found:
//   - POSIX: an executable file whose shebang names this process's node
//     directly (absolute path, so the fake needs no PATH of its own);
//   - Windows: an npm-like .cmd shim next to the .js it starts, so the
//     product's PATH/PATHEXT lookup finds the shim and starts the .js with
//     node, exactly like a real npm-installed tool.
//
// A leading shebang line in the given source is replaced by whatever this
// platform needs.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The PATH value of an env object, whatever casing its key has. Windows
// environment variables are case-insensitive, but a copied env object keeps
// the original casing of its keys.
export function pathValue(env) {
  return env.PATH ?? env.Path ?? env.path ?? '';
}

// Sets PATH on an env object, keeping every casing of the key in step so a
// spread copy never holds two different paths.
export function setPathValue(env, value) {
  let seen = false;
  for (const k of Object.keys(env)) {
    if (/^path$/i.test(k)) {
      env[k] = value;
      seen = true;
    }
  }
  if (!seen) env.PATH = value;
}

// Writes one fake program called `name` into an existing directory.
// `source` is a node program (CommonJS is fine); a leading shebang line is
// replaced. Returns the file a PATH lookup finds for the name.
export function writeFakeProgram(dir, name, source) {
  const body = String(source).replace(/^#![^\n]*(\n|$)/, '');
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(dir, name + '.js'), body);
    // the shape npm writes for its own shims: node next to the shim when
    // there is one, else node from PATH, always on the .js beside it
    const shim = [
      '@ECHO off',
      'IF EXIST "%~dp0node.exe" (',
      `  "%~dp0node.exe" "%~dp0${name}.js" %*`,
      ') ELSE (',
      `  node "%~dp0${name}.js" %*`,
      ')',
      '',
    ].join('\r\n');
    const cmd = path.join(dir, name + '.cmd');
    fs.writeFileSync(cmd, shim);
    return cmd;
  }
  const file = path.join(dir, name);
  fs.writeFileSync(file, '#!' + process.execPath + '\n' + body);
  fs.chmodSync(file, 0o755);
  return file;
}

// Creates a temp bin directory holding fake programs.
//
//   programs: { name: sourceText }
//   options.path:
//     'prepend'  put the bin first on this process's PATH (default), so the
//                fakes shadow real programs of the same name;
//     'replace'  make PATH exactly the bin, so programs not faked here are
//                genuinely missing (a real mysql on the machine cannot
//                answer instead of the missing one);
//     'none'     leave this process's PATH alone; the caller puts the bin
//                into a child process's env itself.
//
// Returns { dir, bin, found: { name: file } } and restores PATH and removes
// the directory when the test ends.
export function makeFakePrograms(t, programs, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbplan-fake-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const found = {};
  for (const [name, source] of Object.entries(programs)) {
    found[name] = writeFakeProgram(bin, name, source);
  }
  const mode = options.path ?? 'prepend';
  if (mode !== 'none') {
    const oldPath = pathValue(process.env);
    setPathValue(process.env, mode === 'replace' ? bin : bin + path.delimiter + oldPath);
    t.after(() => setPathValue(process.env, oldPath));
  }
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return { dir, bin, found };
}
