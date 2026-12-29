# dbplan in Codex

dbplan runs in Codex just as in Claude Code (same skill, same scripts, same map format), on your ChatGPT sign-in. No API keys to create. Codex lives at [developers.openai.com/codex](https://developers.openai.com/codex).

## What you need

- Codex (app or CLI) with a ChatGPT sign-in.
- Node.js 18 or newer ([nodejs.org](https://nodejs.org)).

## Install

Terminal, with the [CLI docs](https://developers.openai.com/codex/cli):

```bash
codex plugin marketplace add juleshrd/dbplan
codex plugin add dbplan@dbplan
```

App and CLI draw from the same plugin set, so one install covers both.

In the app instead: **Plugins** → **Add a marketplace** → source `juleshrd/dbplan` → install dbplan.

## Make your first map

Open the project in Codex and ask:

> Make me a map of my database

The rest follows the [getting started guide](getting-started.md): scan, describe, build, open. An update later re-reads only what changed.

Codex may ask to let the map's server run outside its sandbox; the server must outlive the command, and the Ask bar must reach Codex. To skip that prompt, start `node dbplan/serve.mjs` yourself inside the project.

## Questions on the map

The Ask bar spawns your own Codex: `codex exec`, read-only sandbox, project folder, your ChatGPT sign-in. It answers from the map and your code, and cannot modify files. Runs are ephemeral (never saved to Codex history); a follow-up question carries the last few exchanges instead.

Which agent answers: the one that built the map, else the first installed. Override with:

```bash
node dbplan/serve.mjs --engine codex
```

`codex` must be on the server process's PATH.

## What's different from Claude Code

- **No pre-approved scripts.** In Claude Code the skill's `allowed-tools` list pre-approves dbplan's `node` scripts; Codex follows your approval settings, so allow dbplan's `node` scripts for the project to stop the prompts.
- **Sandbox.** Codex sandboxes commands, but the map's server must stay alive and reach your AI. Permit it outside the sandbox when asked, or launch it yourself.

## Update or remove it

```bash
codex plugin marketplace upgrade dbplan
codex plugin add dbplan@dbplan
```

```bash
codex plugin remove dbplan@dbplan
codex plugin marketplace remove dbplan
```

Via the app: **Plugins** → the dbplan marketplace → **Upgrade** or **Remove**. Each project keeps its `dbplan/` map until you delete it.

## Trying a working copy

Add your local clone as the marketplace source:

```bash
codex plugin marketplace add /path/to/dbplan
codex plugin add dbplan@dbplan
```

Codex caches a local plugin at add time, so re-run `codex plugin add dbplan@dbplan` after each change and start a new session.
