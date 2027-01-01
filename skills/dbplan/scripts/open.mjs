#!/usr/bin/env node
// open.mjs — start dbplan/serve.mjs detached in the background (or reuse the
// one already running for this map), print the URL and open the browser.
//
// Usage: node open.mjs [root] [--no-open] [--port n] [--engine x] [--stop] [--help]

import { existsSync, openSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { quotePath, resolveRoot } from './scan.mjs';

const SCRIPT_DIR = dirname(realpathSync(fileURLToPath(import.meta.url)));
const STARTUP_POLL_SCHEDULE = [0, 10, 20, 40, 50];

const HELP = `Usage: node open.mjs [root] [--no-open] [--port n] [--engine x] [--stop] [--help]

Starts dbplan/serve.mjs in the background for this map (or reuses the server
already running for it, checked through /api/ping), prints the URL and opens
the browser. Works on a machine with no display: the URL is always printed.

Options:
  root         project folder (default: the current folder)
  --no-open    do not open the browser
  --port n     port to ask for (default: 4388; the server picks the next free one)
  --engine x   claude, codex or vibe (passed to the server for the Ask bar)
  --stop       stop the server running for this map
  --help       show this help
`;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// Asks /api/ping, which needs no token. Resolves { ok, json }.
function ping(port, timeoutMs = 1500) {
  return new Promise((resolvePromise) => {
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      resolvePromise(v);
    };
    let req;
    try {
      req = http.get({ host: '127.0.0.1', port, path: '/api/ping', timeout: timeoutMs }, (res) => {
        let body = '';
        res.on('data', (d) => {
          body += d;
          if (body.length > 65536) req.destroy();
        });
        res.on('end', () => {
          let json = null;
          try {
            json = JSON.parse(body);
          } catch {
            json = null;
          }
          done({ ok: true, status: res.statusCode, json });
        });
      });
    } catch {
      done({ ok: false, json: null });
      return;
    }
    req.on('timeout', () => {
      req.destroy();
      done({ ok: false, json: null });
    });
    req.on('error', () => done({ ok: false, json: null }));
  });
}

function readServerJson(path) {
  try {
    const v = JSON.parse(readFileSync(path, 'utf-8'));
    if (v && typeof v === 'object' && Number.isInteger(v.port) && Number.isInteger(v.pid)) return v;
    return null;
  } catch {
    return null;
  }
}

function realpathSafe(p) {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
}

// A port is reusable only when its ping identifies this exact map. In
// particular, another dbplan root (or a response without a root) is not ours.
function mapPingRoot(p) {
  if (!p.ok || p.status !== 200 || !p.json || p.json.app !== 'dbplan' ||
      typeof p.json.root !== 'string') return null;
  return realpathSafe(p.json.root);
}

// Opens the URL in the default browser. Returns false when there is no
// display or no opener, so the caller can just print the URL.
function openBrowser(url) {
  let cmd;
  let args;
  if (process.platform === 'darwin') {
    cmd = 'open';
    args = [url];
  } else if (process.platform === 'win32') {
    cmd = 'cmd';
    args = ['/c', 'start', '', url];
  } else {
    if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return false;
    cmd = 'xdg-open';
    args = [url];
  }
  try {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function parseArgs(argv) {
  const out = { root: null, flags: {}, values: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') {
      out.flags.help = true;
      continue;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const name = eq >= 0 ? a.slice(2, eq) : a.slice(2);
      if (name === 'no-open' || name === 'stop') {
        out.flags[name] = true;
      } else if (name === 'port' || name === 'engine') {
        const v = eq >= 0 ? a.slice(eq + 1) : argv[++i];
        if (v === undefined) throw new Error(`Option --${name} needs a value.`);
        out.values[name] = v;
      } else {
        throw new Error(`Unknown option --${name}. Run with --help.`);
      }
      continue;
    }
    if (a.startsWith('-') && a.length > 1) throw new Error(`Unknown option ${a}. Run with --help.`);
    if (out.root !== null) throw new Error(`Unexpected argument "${a}": only one root folder is allowed.`);
    out.root = a;
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.flags.help) {
    process.stdout.write(HELP);
    return;
  }
  const root = resolveRoot(args.root);
  // validate value options before touching anything
  let port = 4388;
  if (args.values.port !== undefined) {
    port = Number(args.values.port);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      throw new Error(`Bad port "${args.values.port}": use a number between 1 and 65535.`);
    }
  }
  const engine = args.values.engine;
  if (engine !== undefined && !['claude', 'codex', 'vibe'].includes(engine)) {
    throw new Error(`Unknown engine "${engine}": use claude, codex or vibe.`);
  }
  const dbplanDir = join(root, 'dbplan');
  const cacheDir = join(dbplanDir, '.cache');
  const serverJsonPath = join(cacheDir, 'server.json');
  const servePath = join(dbplanDir, 'serve.mjs');
  const indexPath = join(dbplanDir, 'index.html');

  // --stop
  if (args.flags.stop) {
    const server = readServerJson(serverJsonPath);
    if (!server) {
      process.stdout.write('No server record for this map (dbplan/.cache/server.json is missing).\n');
      return;
    }
    const p = await ping(server.port);
    if (!p.ok) {
      rmSync(serverJsonPath, { force: true });
      process.stdout.write(`Removed a stale server record (nothing answered on port ${server.port}).\n`);
      return;
    }
    if (p.status !== 200 || !p.json || p.json.app !== 'dbplan') {
      throw new Error(`Port ${server.port} is not a dbplan server; not stopping it.`);
    }
    const pingRoot = mapPingRoot(p);
    if (pingRoot && pingRoot !== root) {
      throw new Error(`Port ${server.port} serves a different map (${p.json.root}); not stopping it.`);
    }
    if (!pingRoot) {
      throw new Error(`Port ${server.port} did not identify this map's root; not stopping it.`);
    }
    try {
      process.kill(server.pid, 'SIGTERM');
    } catch (e) {
      throw new Error(`Could not stop pid ${server.pid}: ${e.message}`);
    }
    for (let i = 0; i < 50; i++) {
      await sleep(100);
      try {
        process.kill(server.pid, 0);
      } catch {
        break;
      }
    }
    rmSync(serverJsonPath, { force: true });
    process.stdout.write(`Stopped the map server on port ${server.port}.\n`);
    return;
  }

  // reuse a running server for this map
  const existing = readServerJson(serverJsonPath);
  if (existing) {
    const p = await ping(existing.port);
    const pingRoot = mapPingRoot(p);
    if (pingRoot) {
      if (pingRoot === root) {
        const url = `http://127.0.0.1:${existing.port}/`;
        process.stdout.write(`Map already running at ${url}\n`);
        if (!args.flags['no-open']) {
          if (!openBrowser(url)) process.stdout.write(`Open this address in a browser: ${url}\n`);
        }
        return;
      }
      throw new Error(`Port ${existing.port} already serves a different map (${p.json.root}). Stop that one first.`);
    }
    rmSync(serverJsonPath, { force: true });
  }

  // start a new server
  if (!existsSync(indexPath)) {
    throw new Error(`No map yet. Build it first: node ${quotePath(join(SCRIPT_DIR, 'build.mjs'))} ${quotePath(root)}`);
  }
  if (!existsSync(servePath)) {
    throw new Error(`dbplan/serve.mjs is missing. Rebuild the map: node ${quotePath(join(SCRIPT_DIR, 'build.mjs'))} ${quotePath(root)}`);
  }
  const spawnArgs = [servePath, '--port', String(port)];
  if (engine) spawnArgs.push('--engine', engine);
  let logFd;
  try {
    logFd = openSync(join(cacheDir, 'server.log'), 'a');
  } catch {
    logFd = 'ignore';
  }
  const child = spawn(process.execPath, spawnArgs, {
    cwd: root,
    detached: true,
    stdio: ['ignore', 'ignore', logFd],
  });
  child.on('error', () => {});
  child.unref();

  // Poll immediately, then back off briefly. Every answer must identify this
  // root: an unrelated process may already be listening on the requested port.
  const deadline = Date.now() + 15000;
  let boundPort = null;
  let attempt = 0;
  while (Date.now() < deadline) {
    const delay = STARTUP_POLL_SCHEDULE[Math.min(attempt++, STARTUP_POLL_SCHEDULE.length - 1)];
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    if (delay > 0) await sleep(Math.min(delay, remaining));
    const s = readServerJson(serverJsonPath);
    if (s) {
      const timeLeft = deadline - Date.now();
      if (timeLeft <= 0) break;
      const p = await ping(s.port, Math.min(800, timeLeft));
      if (mapPingRoot(p) === root) {
        boundPort = s.port;
        break;
      }
    }
    const timeLeft = deadline - Date.now();
    if (timeLeft <= 0) break;
    const p = await ping(port, Math.min(800, timeLeft));
    if (mapPingRoot(p) === root) {
      boundPort = port;
      break;
    }
    if (child.exitCode !== null) break;
  }
  if (!boundPort) {
    throw new Error(`The server did not start on port ${port}. See dbplan/.cache/server.log.`);
  }
  const url = `http://127.0.0.1:${boundPort}/`;
  process.stdout.write(`Map running at ${url}\n`);
  process.stdout.write(`Serving ${root}\n`);
  if (!args.flags['no-open']) {
    if (!openBrowser(url)) process.stdout.write(`Open this address in a browser: ${url}\n`);
  }
  process.stdout.write('NEXT:');
  process.stdout.write(`  - Stop the server: node ${quotePath(join(SCRIPT_DIR, 'open.mjs'))} ${quotePath(root)} --stop\n`);
}

const invokedDirectly = (() => {
  try {
    return !!process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  // a closed pipe (for example `| head`) is not an error
  process.stdout.on('error', (e) => {
    if (e && e.code === 'EPIPE') process.exit(0);
    process.stderr.write(`Error: ${e && e.message ? e.message : String(e)}\n`);
    process.exit(1);
  });
  main().catch((e) => {
    process.stderr.write(`Error: ${e && e.message ? e.message : String(e)}\n`);
    process.exit(1);
  });
}
