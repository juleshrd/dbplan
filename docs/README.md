# dbplan documentation

| Guide | What's inside |
|---|---|
| [Getting started](getting-started.md) | Setup, first map, updates, uninstall |
| [Map guide](using-the-map.md) | Everything on the page: views, panels, keys |
| [How dbplan works](how-it-works.md) | Scan to map, step by step |
| [Health checks](health-checks.md) | Each check: trigger, risk, severity, silence conditions, fix |
| [Live database](live-database.md) | Reading the real database, read-only |
| [Project files](project-files.md) | What lands in your project, what you may edit |
| [Privacy details](privacy-and-security.md) | Data flows and secret handling |
| [Install safety](is-it-safe.md) | The supply-chain rules and how they are enforced |
| [dbplan in Codex](codex.md) | Codex setup and differences |
| [dbplan in Mistral Vibe](vibe.md) | Vibe setup and differences |
| [Troubleshooting](troubleshooting.md) | Fixes for common failures |
| [Developing dbplan](development.md) | Hacking on the repo, tests, releases |
| [Contract](contract.md) | Data shapes and function signatures |

New here? [Getting started](getting-started.md) is the shortest path.

Commands below assume a POSIX shell (macOS/Linux terminals, Git Bash, WSL). PowerShell runs most of them unchanged with quoted paths; two differences matter: `$env:NAME = "value"` sets a variable for the session (rather than `export NAME=value`), and `;` chains two commands (rather than `&&`).
