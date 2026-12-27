# `pg` Driver SQL Capture & Two-Writer Race Detector

Records every SQL statement sent through the Node/Bun `pg` driver (`Client.query`) — query text, bound parameters, transaction boundaries, returned columns/rows, errors, and source call sites — without parsing ORM internals.

This works identically across Drizzle (0.45 and 1.0), Kysely, Knex, TypeORM, Prisma with `@prisma/adapter-pg`, and raw `pg` pools.

## Why capture at the driver?

1. **Zero ORM coupling:** Whatever query builder a TypeScript app uses, Postgres sees parameterized SQL over `pg`.
2. **Call-site coverage (`SQL_NOT_REACHED`, `SQL_SHAPE_VARIES`):** `src/places.ts` scans TypeScript source for query call sites and compares them against captured JSONL recordings. Any unreached query or branch-dependent SQL shape surfaces as a structured finding.
3. **Blood statement generation (`cli.ts sql`):** Converts captured statements, bound parameters, and returned columns into Blood SQL stubs and row structs.
4. **Two-writer concurrency verification (`src/two-writers.ts` & `cli.ts race`):** Replays captured writes while a second Postgres connection holds and modifies the target row, detecting lost `FOR UPDATE` locks or missing conditional write guards that sequential tests cannot see.

## Modules

| File | Role |
| --- | --- |
| `src/driver.ts` | Wraps `pg.Client.prototype.query` to stream JSONL events (`sent`, `answered`, `mark`, `selected`) |
| `src/install.ts` | Generates a Bun `--preload` script that patches `pg` (and optional ORM builders) before app code loads |
| `src/places.ts` & `src/find-queries.ts` | Static AST finder for ORM and raw `pg` query call sites |
| `src/shapes.ts` & `src/conditions.ts` | Classifies SQL shapes via `libpg-query` and detects conditional predicates |
| `src/findings.ts` | Produces `SQL_NOT_REACHED` and `SQL_SHAPE_VARIES` findings |
| `src/two-writers.ts` | Concurrent two-writer race verifier on real Postgres |
| `src/replay.ts` & `src/fake.ts` | Replay and deterministic fake helpers |

## Tests

```sh
bun test capture/tests
```

Tests that require a local PostgreSQL binary (`initdb`, `pg_ctl`, `psql`) automatically spin up an isolated Unix-socket cluster in a temp directory and skip cleanly if Postgres is not installed.
