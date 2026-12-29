# What's in your project

dbplan writes to exactly one place in your project: the `dbplan/` folder. A `.gitignore` inside it ignores the whole folder, so nothing is committed and your own ignore file is never touched. Nothing else in your project is changed.

## The `dbplan/` folder

| File | Written by | What it is | Edit it? |
|---|---|---|---|
| `.gitignore` | scan | Contains `*`: the whole folder stays out of git | No |
| `.cache/schema.json` | scan | The schema read from your files, plus code usage | No. Rebuilt on every scan |
| `.cache/live.json` | live | The schema read from the real database, when you opt in | No. Removed with `live.mjs --forget` |
| `.cache/previous.json` | build | The schema of the previous build, for the changes list | No |
| `.cache/worksheet.md` | describe | The facts needed to describe tables that still have no summary | No. Safe to delete |
| `.cache/server.json` | serve | The running server's port and pid | No. Safe to delete when no server is running |
| `.cache/server.log` | open | The server's output | No. Safe to delete |
| `notes.json` | the AI (via describe) | Areas, plain names, summaries, column text, relation labels, journeys, tour | **Yes** |
| `recent.json` | the AI (via recent) | Recent work: what was asked, what changed, and why | Rarely. The AI writes it |
| `plan.json` | build | Everything the page needs, as data | No. Rebuilt each time |
| `index.html` | build | The map as one self-contained page | No. Rebuilt each time |
| `serve.mjs` | build | Local server for the map; answers questions | No |
| `query.mjs` | build | Command-line lookups into the map | No |

### Changing names and structure

Edits to `notes.json` survive every update. You can:

- rename a table or an area, or reword a summary;
- move tables between areas (each table must be in exactly one);
- add or change relation labels, journeys and the tour;
- switch the audience to `"developers"` for technical wording.

Or just ask your AI ("rename 'Orders' to 'Purchases' on the map").

The full format is in [Contract](contract.md) (the `notes.json` section); the naming style guide lives in `skills/dbplan/references/writing-guide.md`.

One thing `notes.json` cannot hold: code usage. Which files read which tables is rebuilt from your code on every scan, so it cannot be added or corrected by hand.

## Staying out of git

- **`dbplan/`** carries a `.gitignore` of `*`, ignoring the whole folder including that file. Your own `.gitignore` stays untouched, and the folder never shows in `git status`.
- Each clone gets its own map; teammates who install dbplan build theirs.

Committed a `dbplan/` folder earlier? Ignoring does not untrack it. This does, leaving the files on disk:

```bash
git rm -r --cached dbplan
```
