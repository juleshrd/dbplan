# Is it safe to install?

Claude Code and Codex plugins execute code on your machine, so the question deserves a real answer. A malicious plugin can look harmless at install time and fetch its payload later (a "stage two"). dbplan is constructed so that cannot happen, a test re-checks it on every change, and every claim below can be verified on your own copy.

## What dbplan never does

- **No analytics or tracking.**
- **No hooks.** Hooks fire code automatically on session events, a classic hiding place. dbplan has none.
- **No MCP servers.** None, so nothing starts a server that pulls its latest version via `npx`.
- **Nothing from npm, ever.** Dependencies and install scripts: none. The `package.json` here only runs the tests.
- **Nothing downloaded, no internet code executed.** `eval` and `new Function` are absent; nothing loads from a computed path at run time; no encoded payloads hide in the code.
- **Your code is never modified.** Map commands write only the `dbplan/` folder. The migration report keeps bounded snapshots in memory and writes no temporary source copies. See [Project files](project-files.md) and [Migration report](migration-report.md).

## Everything it does

### The network

- **Server** (`dbplan/serve.mjs`) binds `127.0.0.1` only, so other machines cannot reach it. It answers only Host headers of `127.0.0.1`/`localhost` at its own port, and every API call needs the token that only the served page receives.
- **The remaining calls** all target that same server: `open.mjs` polling `http://127.0.0.1:<port>/api/ping` to find a running server, and the page requesting `/api/status`, `/api/events`, `/api/ask`.
- **The page itself fetches nothing from the internet.** Engine and fonts are inside the file; its only external references are documentation links, opened on click.
- **The page enforces this itself:** every map embeds a Content-Security-Policy under which scripts run only when their SHA-256 hash (computed as the page is written) is allowlisted; fonts and images come solely from inside the file; connections go solely to `'self'`.
- **Live database reading** is the single case where a dbplan script opens a connection to a host you chose, through the `psql`, `mysql` or `sqlite3` client, only on explicit request.

Asking on the map spawns your AI tool; it reaches its provider as usual, on your account. dbplan itself transmits nothing.

### Programs it starts

| Program | When | Why |
|---|---|---|
| `git` | scan, recent, status, migration report | Read-only: tracked files (`ls-files`), changes (`status`, `log`, `diff`), commits and trees (`rev-parse`, `ls-tree`), and snapshot blobs (`cat-file`) |
| `psql` | reading a live Postgres database (opt-in) | Reading structure, in a read-only session |
| `mysql` or `mariadb` | reading a live MySQL database (opt-in) | Reading structure, in a read-only transaction |
| `sqlite3` | reading a live SQLite database (opt-in) | Reading the file's schema, read-only. Falls back to Node's built-in `node:sqlite` when `sqlite3` is not installed |
| `node` | throughout | Running dbplan's own scripts |
| `open` (macOS), `cmd /c start` (Windows), `xdg-open` (Linux) | launching the map | Opens the map's local URL in your browser |
| `claude`, `codex` or `vibe` | Ask bar questions | Answers them, read-only |
| `taskkill` (Windows only) | stopping a question or the server | Killing the AI process tree when you press Stop, and the recorded server with `--stop` |

Every program starts with its argument array directly; no shell interprets the command line (`shell: false` throughout). The single exception is Windows' `cmd /c start`, which receives nothing but the map's local URL. On Windows a program is found through `PATH` and `PATHEXT` (a real `.exe` wins over a shim), and an npm `.cmd` shim is never run through a shell: the shim is read to find the `.js` or `.exe` it starts, and that target is started directly, with an argument array.

### What runs without asking

Claude Code pre-approves exactly one command shape while the skill is active: `node` executing one of its own scripts, each spelled out in the `allowed-tools` line of `skills/dbplan/SKILL.md`:

- `scripts/status.mjs`
- `scripts/scan.mjs`
- `scripts/describe.mjs`
- `scripts/build.mjs`
- `scripts/recent.mjs`
- `scripts/open.mjs`

`scripts/live.mjs` is deliberately absent: a live database read always prompts first. The tests below pin that list. Codex and Mistral Vibe rely on their own approval settings; everything else your AI does in Claude Code follows your permission settings, as usual.

### Vendored files

The repo vendors three kinds of file under `skills/dbplan/assets/vendor/`, licenses included:

| File | What it is | SHA-256 |
|---|---|---|
| `elk.bundled.js` | The [elkjs](https://github.com/kieler/elkjs) layout engine (EPL-2.0) | `b0745abd7f23cd91690a1587e377edbe19fd7233c783300290936720546216d4` |
| `fonts/instrument-sans-latin-wght-normal.woff2` | Instrument Sans (OFL) | `b9cbb9d1f8cd2a9e55ce9e6972a0841102f9a748b9954410583501402cb3758c` |
| `fonts/ibm-plex-mono-latin-400-normal.woff2` | IBM Plex Mono 400 (OFL) | `8e78b2a9c6e08d97f5a6b1a8a3d1fd6859ee314e52eb23e5097e108e41128dbc` |
| `fonts/ibm-plex-mono-latin-500-normal.woff2` | IBM Plex Mono 500 (OFL) | `4ae77c15808b998b83d3927645b467fd8e6da04a11394f33477a37dac67a99fd` |
| `elkjs-LICENSE.md` | The EPL-2.0 license text | `89591d4578fb1ebd91501312a3d25f021bd865a2e436641c1cf7b1bc7e3c1617` |
| `fonts/instrument-sans-LICENSE.txt` | The OFL license text | `9e27a72ed30eb49a08678f6a5d6ed98ec7ba5368f541637ee0683ec9134ef966` |
| `fonts/ibm-plex-mono-LICENSE.txt` | The OFL license text | `37784b44044a4ffd9256702b7c0982c37e5c8887ba90c6dca0479aea93dc898d` |

To verify your copy:

```bash
sha256sum skills/dbplan/assets/vendor/elk.bundled.js
# macOS: shasum -a 256 skills/dbplan/assets/vendor/elk.bundled.js
# Windows PowerShell: Get-FileHash skills/dbplan/assets/vendor/elk.bundled.js
```

Compare the output with the table above. The elkjs file matches the official npm package byte for byte; `npm pack elkjs` lets you confirm that yourself.

### Dynamic imports

Inside the plugin, every dynamic `import()` uses a **literal** path: `node:sqlite` in `live.mjs` (the SQLite fallback, guarded so Node 18 without it still works). No plugin code is ever loaded from a path built at run time.

One exception exists outside the plugin, in the repo's dev tooling: `demo/make.mjs` (which builds the Brewline demo map and is not part of the plugin) imports `skills/dbplan/scripts/lib/render.mjs` through a `file:` URL built at run time (`pathToFileURL(...).href`, because a bare absolute path is not a valid ESM specifier on Windows). The supply-chain test covers `demo/` and allows exactly that one call; any other computed import, there or anywhere else, fails the test.

## Checked on every change

The guard is [`tests/supply-chain.test.mjs`](../tests/supply-chain.test.mjs), run on each push and pull request (Linux and Windows runners; macOS by hand). It scans the plugin directories, `package.json` and the dev tools in `demo/`. `demo/brewline/`, the sample project being mapped, is input data the scripts read as text rather than code they run, so it sits out of scope. The test fails when a change would:

- introduce a hook, MCP server, dependency or install script;
- place a network call to anything except the map's own loopback server;
- launch a program absent from the table above, or launch one via a shell;
- use `eval`, `new Function`, or a computed-path dynamic `import()` (one documented exception above);
- conceal a long encoded string anywhere in the code;
- sneak `live.mjs` into the pre-approved `allowed-tools`;
- alter a vendored file or add one (the SHA-256 list above is the reference).

Every rule above was verified by planting that exact change in a temp copy and watching it get caught. Any change to these rules must land in the test and on this page at the same time, in the open.

Run them against your own copy with:

```bash
node --test tests/supply-chain.test.mjs
```

## The honest limits

- Installing or updating happens through each tool's own marketplace or folder copy, so an update delivers whatever the latest release holds, true here as anywhere else. Before updating, read the [changelog](../CHANGELOG.md) and re-check the vendored files against the SHA-256 fingerprints above.
- Your AI reads the schema and code files so it can describe them; those reads reach your AI provider under your account, as with any other task you hand it. See [Privacy details](privacy-and-security.md).
- MySQL live reading has only been tested against a stand-in client, not a real server. Postgres live reading has been run against a real PostgreSQL 19 server, and SQLite is read for real in the tests. See [Reading the live database](live-database.md#honest-limits).

## Found something?

Report it privately via the [security policy](../SECURITY.md).
