# Migration report for a pull request

`report.mjs` compares the database structure and code usage at two Git commits. It is intended for a pull request review. It prints Markdown by default, so the output can be pasted into the pull request. `--json` prints stable, machine-readable data.

```bash
node skills/dbplan/scripts/report.mjs /path/to/project --base origin/main --head HEAD
node skills/dbplan/scripts/report.mjs /path/to/project --base origin/main --head HEAD --json
```

Both refs must name commits. Branches, tags and full commit ids are accepted, and tags are peeled to their commit. A tree or blob ref is rejected. `origin/main` is only a local remote-tracking ref here: the command does not fetch it.

## What the report contains

- The requested refs and their resolved full commit ids.
- Tables created, changed or removed, with the details from `diffSchemas`.
- Detected code usage from both snapshots for each changed table.
- Files touched between the commits, with added, modified or deleted status.
- Warnings from both scans and warnings about skipped snapshot content.
- Notes from both scans, including when no schema source was found.

Usage is matched at **table level** only. An entry does not prove that a changed column is read or written. The static usage reader can miss dynamic queries and can report a look-alike call. Review the listed files before judging the impact. An added column paired with a removed column is not confirmed as a rename; the diff reports structural changes, not the migration's intent.

The JSON shape is:

```json
{
  "version": 1,
  "base": { "ref": "origin/main", "commit": "40 or 64 hex characters" },
  "head": { "ref": "HEAD", "commit": "40 or 64 hex characters" },
  "changes": [
    {
      "table": "orders",
      "change": "changed",
      "details": ["Added column refunded_at"],
      "impact": {
        "level": "table",
        "usageTotal": 1,
        "usage": [
          {
            "file": "src/checkout.ts",
            "line": 42,
            "op": "write",
            "how": "supabase",
            "snapshot": "head"
          }
        ]
      }
    }
  ],
  "files": [{ "file": "src/checkout.ts", "status": "modified" }],
  "warnings": [
    { "snapshot": "head", "file": "schema.sql", "line": 4, "message": "..." }
  ],
  "notes": [{ "snapshot": "base", "message": "..." }]
}
```

`change` is `new`, `changed` or `removed`. `snapshot` is `base`, `head` or `report`. A warning file or line is `null` when it is not known. `usageTotal` counts all unique detected entries, while `usage` shows at most 100 per table. Changes, files, usage, warnings and notes have explicit stable ordering. Detail strings keep the order produced by `diffSchemas`. There is no timestamp, temporary path or absolute project path in the JSON.

Markdown escapes project text as text, not as links or HTML. Common connection-string, token and password shapes are masked in both formats. This masking is not a substitute for reviewing a report before sharing it.

## How snapshots are read

The command runs only local, read-only Git operations: ref resolution, tree listing, blob reading and diff. Every program starts with an argument array, never through a shell. Network protocol use is disabled, terminal prompts are off, and no fetch, checkout, worktree, stash or reset is run. Both commits and all required objects must already be in the local object database. A partial clone with missing objects fails instead of downloading them.

For each commit, the report reads the Git tree and keeps only regular text files that the scanner can use in an in-memory `Map`, keyed by repository path. It does not check out the commit or copy source blobs to disk. The existing `scanSchema` reader receives the bounded file list and a `readText(file)` callback, so schema and usage scans use the snapshot text without writing `dbplan/` or temporary source copies.

Symbolic links, submodule entries, binary data, invalid UTF-8 and paths that are unsafe on Linux, macOS or Windows are not read into the `Map`. Renames are reported as one deleted path and one added path. Uncommitted files are not included.

Common secret paths are excluded by name, including `.env` files, private keys, credential files and name parts marked as `secret`, `credential` or `password`. Sensitive touched paths are omitted from the file list and counted in one generic warning. Name-based exclusion cannot recognize every secret. Do not paste a report into a public pull request without reviewing it.

## Bounds

Each Git command has a 30 second timeout. Output buffers and snapshot inputs are bounded:

| Bound | Limit |
|---|---:|
| Ref length | 256 characters |
| Repository path length | 512 characters |
| Entries in one Git tree | 50,000 |
| Git tree output | 16 MiB |
| Git diff output | 8 MiB |
| Scannable files per snapshot | 10,000 |
| One file | 1 MiB |
| Text held in memory per snapshot | 32 MiB |
| Touched files in the report | 5,000 |
| Table changes | 2,000 |
| Warnings or scan notes | 2,000 each |
| Shown usage entries per table | 100 |
| One untrusted Markdown field | 1,000 characters |

Exceeding a structural bound fails with a plain error instead of producing a partial comparison. An oversized or binary file is skipped with a warning. Markdown fields are shortened when needed; JSON keeps the scanned text within the input bounds.

## Limits

- This is a comparison of recognized schema sources at two commits, not an execution of migrations. It cannot prove that the migrations apply cleanly or in the intended order.
- It uses the same SQL, Prisma, Drizzle and usage readers as `scan.mjs`, with the same parser coverage and false-positive limits. Unsupported sources are absent from the comparison.
- If a project contains multiple independent databases, the existing scanner chooses one and records a note. The report does not merge all databases.
- Down migrations, seeds, fixtures, generated folders, dependencies, submodules and Git LFS content are not read as live schema content. A LFS pointer is only pointer text.
- No live database is contacted. No rows are read, no SQL is executed, no migration is run, and no AI service is called.
- The report does not edit the project or write `dbplan/`. It creates no temporary source snapshots; Git blob text stays in memory within the bounds above.
- Secret detection and masking are defensive limits, not a guarantee. Review both Markdown and JSON before sharing them.

See [Install safety](is-it-safe.md) for the program and network rules checked by the supply-chain test.
