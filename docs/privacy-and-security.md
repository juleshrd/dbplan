# Privacy and security

This page covers where data goes. The plugin's own capabilities, and how to check your installed copy, are in [Install safety](is-it-safe.md).

## Where things run

| Part | Runs | Sends |
|---|---|---|
| Scan, build, updates | your machine (Node.js) | nothing |
| Naming and describing | your AI tool, inside your session | the files it reads, same as any task you hand it |
| The map | your browser | nothing; engine and fonts ride inside the file, so the map works offline |
| The map's server (`serve.mjs`) | your machine, bound to `127.0.0.1` | nothing by itself |
| Asking questions | a read-only `claude`, `codex` or `vibe` process on your machine, under your account | your question plus the files the AI opts to read |
| Live database reading | your machine, via `psql`, `mysql` or `sqlite3` | structure queries to your database; row data never |

No telemetry, no analytics, nothing to install, no outbound requests. Documentation links in the map open only on click.

Each build copies the layout engine (elkjs, EPL-2.0) and the fonts (SIL Open Font License) out of `skills/dbplan/assets/vendor/`, licenses included, into the map.

## The local server

- Bound to `127.0.0.1`, so nothing on your network can reach it.
- Each start mints a random token that only the served page receives; every `/api` call except `/api/ping` requires it.
- Only Host headers of `127.0.0.1`/`localhost` at its own port are answered, so a site pointing its domain at your machine (DNS rebinding) cannot load the map or steal its token. Origin is checked as well.
- Asking runs your AI under **read-only** tools: file reading, search, the map's lookup script; editing and other commands are impossible.
- Left alone it exits once two hours have passed since the last tab closed; `node dbplan/serve.mjs --stop` ends it on demand.

## Secrets

- The health check flags **columns whose names suggest secrets** (passwords, tokens, API keys, card numbers). It records the table, column names, file and line, never a value. **No value is ever written into the map, printed, or transmitted.**
- `describe.mjs` writes a worksheet that quotes some lines of each table's code; those lines are **masked** first: URLs, bearer tokens and `password=…` assignments become `***`.
- Live reads keep the **URL and password off disk and out of print**. The child process receives the password through its environment, not its arguments; error messages show `***` instead.
- The AI is instructed to keep secrets, passwords, keys and row data out of its replies.

## Text the map didn't write

A map displays text dbplan did not author: table names, comments, SQL from your schema files, descriptions from an AI or a person. None of it becomes part of the page:

- DOM insertion happens through `textContent`, never as HTML;
- page data writes `<` as `\u003c`, so scanned names cannot escape the script element or smuggle in markup;
- each map embeds a **Content-Security-Policy**: only scripts whose SHA-256 hash (computed at write time) is allowlisted may run, and the page may contact nothing but its own server. Even should repository text slip past the escaping and turn into script, it could not exfiltrate the map.

## Git

Nothing dbplan creates reaches git. See [Project files](project-files.md).

## Reporting a vulnerability

Report security problems privately via [SECURITY.md](../SECURITY.md), not in a public issue.
