# Changelog

All notable changes to dbplan are listed here, in plain language. Versions follow [semantic versioning](https://semver.org).

## Unreleased

- Documentation: README and guides rewritten in dbplan's own words (checked against the Floorplan reference with a word-overlap script); comparison table shortened to four rows of checkable facts; features list now has eight cells, adding Ask the map and Who can access what; a real demo finding with its fix request is quoted in the README.
- Removed the claim that missing code-usage links can be added by asking the AI: notes.json has no such field, and usage is rebuilt from the code on every scan.
- Live-database docs now state what was tested against real servers: Postgres against a real PostgreSQL 19 server (via `DBPLAN_TEST_PG`), SQLite for real, MySQL only against a stand-in client. `DBPLAN_TEST_PG` is explained in the development guide.
- Fixed `DBPLAN_VERSION` in `plan.mjs` (was 0.4.0, now 0.1.0 to match the manifests); `docs.test.mjs` now fails on any version mismatch and on missing images.
- `supply-chain.test.mjs` now also covers the dev tools in `demo/`, with one documented exception for `demo/make.mjs`'s computed import of `render.mjs`.
- Documentation: README, guides, contributing, security policy, issue and pull request templates, CI workflows.
- Tests: `supply-chain.test.mjs` (what the plugin can do stays what the docs say) and `docs.test.mjs` (links, images, names and versions in the docs match the code).

## 0.1.0 (2026-01-15)

- First release. dbplan reads SQL migrations, Prisma and Drizzle schemas plus the code that uses the tables, and builds an interactive, plain-English map of the database: areas, table and column descriptions, health checks, code usage, recent work, journeys, a tour, an Ask bar, and an opt-in read-only comparison with the live database.
