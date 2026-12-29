# dbplan in Mistral Vibe

[Mistral Vibe](https://github.com/mistralai/mistral-vibe) runs dbplan with the same skill, scripts and map format as Claude Code. Nothing to configure beyond your own Vibe setup.

## What you need

- Mistral Vibe, installed and signed in.
- Node.js 18 or newer ([nodejs.org](https://nodejs.org)).
- git, to clone the repo.

## Install

Vibe reads skills from `~/.vibe/skills/`. Clone and copy:

```bash
# Linux / macOS
git clone https://github.com/juleshrd/dbplan
cp -r dbplan/skills/dbplan ~/.vibe/skills/dbplan
```

```powershell
# Windows (PowerShell)
git clone https://github.com/juleshrd/dbplan
Copy-Item -Recurse dbplan/skills/dbplan ~/.vibe/skills/dbplan
```

Open a new session; the skill loads at session start.

## Make your first map

Open the project in Vibe, then either ask:

> Make me a map of my database

or invoke the skill:

```
/dbplan
```

The rest follows the [getting started guide](getting-started.md): scan, describe, build, open. An update later re-reads only what changed.

## Questions on the map

The Ask bar spawns your own Vibe with only the read-only tools enabled (`read_file`, `glob`, `search`). It answers from the map and your code, and cannot modify files.

Which agent answers: the one that built the map, else the first installed. Override with:

```bash
node dbplan/serve.mjs --engine vibe
```

`vibe` must be on the server process's PATH.

## What's different from Claude Code

- **No marketplace.** Vibe loads skills from a folder: install means `git clone` plus a copy, not a plugin command.
- **No pre-approved scripts.** In Claude Code the skill's `allowed-tools` list pre-approves dbplan's `node` scripts; Vibe follows your permission settings.
- **You update the folder yourself.** Clone again and replace `~/.vibe/skills/dbplan` with the fresh copy.

## Update or remove it

```bash
# Linux / macOS
cd dbplan && git pull
rm -rf ~/.vibe/skills/dbplan
cp -r skills/dbplan ~/.vibe/skills/dbplan
```

Delete `~/.vibe/skills/dbplan` to remove it. Each project keeps its `dbplan/` map until you delete it.

## Trying a working copy

Copy from your local clone instead of cloning:

```bash
cp -r /path/to/dbplan/skills/dbplan ~/.vibe/skills/dbplan
```

Re-copy after each change and start a new session.
