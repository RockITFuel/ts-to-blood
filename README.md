# ts-to-blood

> [!WARNING]
> **Experimental AI slop — not production software.**
> This is mostly pure AI-generated slop, put online as an experiment in case anyone ever wants to waste some tokens tinkering with it. Don't expect polish, stability, or maintenance — treat it as a sandbox and use at your own risk.

TypeScript to [Blood](https://github.com/anomalyco/blood) backend migration toolkit: **Spec-Extractor + Verifier** and coding-agent migration skill.

`ts-to-blood` does **not** try to emit bloated machine-translated handler bodies. Instead, it extracts exact specifications from a running TypeScript backend — wire contracts, `pg` driver SQL, per-procedure checklists of rights/errors/side-effects, and static readiness gates — so you (or a coding agent) can write concise, idiomatic Blood and prove byte-for-byte parity with differential and concurrency verifiers.

## Philosophy: Spec-Extractor + Verifier

1. **Extract specs from TypeScript:**
   - **Contracts (`schema`):** reads Standard JSON Schema (`~standard.jsonSchema`, e.g. Zod 4) for inputs and infers post-JSON return types from the TypeScript compiler, emitting standalone Blood wire types and flagging every custom check/refinement that JSON Schema drops.
   - **SQL (`capture/` + `sql`):** intercepts queries at the `pg` driver (`Client.query`) — ORM-agnostic across Drizzle, Kysely, Prisma `pg` adapter, and raw SQL — checks call-site coverage (`SQL_NOT_REACHED`, `SQL_SHAPE_VARIES`), and emits Blood SQL stubs and row structs.
   - **Procedure checklists (`proc`):** extracts required permission guards, read/written tables, external SDK calls, thrown errors (`file:line`), and idempotency/repeat semantics per procedure.
   - **Readiness gates (`check`):** catches unclassified background jobs (`JOB_UNCLASSIFIED`), raw clocks (`CLOCK_RAW`), unreached SQL (`SQL_NOT_REACHED`), unread access guards (`ACCESS_UNREAD`, `ACCESS_NO_RIGHT`, `ACCESS_NO_TENANT`), and broken imports / collapsed `any` types (`TYPE_ANY`, `NO_PROCEDURES`).
   - **Handler skeletons (`skeleton`):** emits Blood skeletons where every external call, access guard, and logic step is a compile-failing `todo<...>` stop so `blood check` acts as a live checklist.
2. **Verify against the running TypeScript backend:**
   - **Two-writer concurrency races (`race`):** replays captured writes against Postgres while a second writer holds the row to catch lost `FOR UPDATE` locks or missing conditional write guards.
   - **Stateful differential fuzzing (`oracle/histories/`):** drives both TypeScript and Blood backends with `@tanstack/oracles` + `fast-check`, shrinking divergences in HTTP responses, database rows, permissions, and outbound side effects to minimal regression histories.

## Quick start

```sh
bun install

# See all commands and flags
bun cli.ts help

# Run readiness gates on the included shop example
bun cli.ts check src --source-file examples/shop/source.json

# Extract a procedure checklist (rights, DB writes, outside calls, errors, idempotency)
bun cli.ts proc ordersRouter.ship --source-file examples/shop/source.json

# Emit Blood handler skeletons with compile-failing todo(...) stops
bun cli.ts skeleton src/orders.ts --source-file examples/shop/source.json

# Extract Blood wire types from Standard JSON Schema + TS return types
bun cli.ts schema src/tags.ts:tags.list --source-file contracts/standard/tests/app/source.json
```

## Configuring your repository (`ts-to-blood.config.ts`)

Everything specific to a target repository lives in one typed config file (`ts-to-blood.config.ts`) beside `source.json` — see [examples/shop/ts-to-blood.config.ts](examples/shop/ts-to-blood.config.ts):

```ts
import { defineConfig } from "ts-to-blood/config.ts";

export default defineConfig({
  procedures: { middleware: ["use"], handler: ["handler"], roots: ["procedure"] },
  permits: {
    guards: [
      {
        name: "withRole",
        file: "src/guards.ts",
        how: "refuses",
        refusedAs: "FORBIDDEN",
        gives: ([role]) =>
          role?.literal === undefined
            ? undefined
            : { ask: "role", action: `role:${role.literal}`, on: {} },
      },
    ],
    tenantKeys: [],
  },
  types: { OrderId: "shop.OrderId" },
  outside: [{ matches: /^MailClient\.send$/, port: "shop.Mailer" }],
  libraries: /^zod(?:\/|$)/,
  database: /^(?:pg|drizzle-orm)(?:\/|$)/,
  jobs: {
    starts: [],
    classes: {
      reminder: { mode: "durable", idempotencyKey: "order and day", lease: "1 minute" },
      "src/jobs.ts#startReminders": { mode: "side-by-side" },
    },
  },
});
```

## CLI commands

| Command | Purpose |
| --- | --- |
| `bun cli.ts check <path>` | Run migration readiness gates (`JOB_UNCLASSIFIED`, `CLOCK_RAW`, `SQL_NOT_REACHED`, `SQL_SHAPE_VARIES`, `ACCESS_*`, `TYPE_ANY`, `NO_PROCEDURES`) |
| `bun cli.ts proc <name\|path>` | Print per-procedure spec checklist (rights, DB reads/writes, external calls, thrown errors with `file:line`, repeat/idempotency analysis) |
| `bun cli.ts schema <file>[:<name>]` | Read Standard JSON Schema inputs and inferred TS outputs; emit standalone Blood wire types + loss/transport findings |
| `bun cli.ts sql <path> --capture <jsonl>` | Generate Blood SQL statement stubs and row structs from captured `pg` JSONL recordings |
| `bun cli.ts skeleton <path>` | Emit Blood handler skeletons with compile-failing `todo(...)` markers for every outside call and guard |
| `bun cli.ts race <procedure> --capture <jsonl> --harness <file>` | Run two-writer Postgres concurrency race verification comparing TypeScript and Blood writes |
| `bun cli.ts help` | Show CLI usage and options |

## Repository layout

| Path | Contents |
| --- | --- |
| `cli.ts`, `config.ts`, `source-config.ts`, `toolchain.ts` | Standalone CLI entrypoint, `ToolConfig` schema/validator, `source.json` loader, Blood `0.0.30` toolchain resolver |
| `app/` | Procedure discovery, gates (`check`), checklist (`proc`), SQL stub emitter (`sql`), skeleton emitter (`skeleton`), race runner (`race`), idempotency analyzer |
| `capture/` | `pg` driver interceptor, Bun `--preload` installer, static query-site finder, `libpg-query` shape classifier, two-writer race verifier |
| `contracts/` | Standard JSON Schema reader (`Zod` adapter), TypeScript return-type inferrer, Blood wire-type printer, oRPC 1.17.3 & 2 wire fixtures |
| `permits/` | Generic RBAC/ABAC guard model, AST guard reader, and SQL filter comparison findings |
| `oracle/histories/` | `@tanstack/oracles` + `fast-check` stateful differential fuzzing harness + Linux `LD_PRELOAD` clock/network jail (`native/controlled.c`) |
| `examples/shop/` | Self-contained sample TypeScript backend with procedures, guards, Drizzle/pg queries, jobs, and `ts-to-blood.config.ts` |
| `skills/ts-to-blood-migration/` | Coding-agent migration skill (`SKILL.md`, `references/decision-tree.md`, `references/blood-catalog.md`) |

## Coding-agent skill

Copy or symlink [`skills/ts-to-blood-migration/`](skills/ts-to-blood-migration/SKILL.md) into your coding agent's skills directory (e.g. `~/.agents/skills/ts-to-blood-migration/`) for the end-to-end migration playbook: cold-start intake, architectural decision tree, phased domain migration, `@tanstack/oracles` parity gating, and Blood library lookup ladder.

## Testing & typechecking

```sh
# Unit & integration tests (Bun)
bun test

# Stateful differential oracle harness tests (Vitest)
cd oracle/histories && bun install && bunx vitest run

# TypeScript typecheck
bun run typecheck
```

Tests that exercise live PostgreSQL capture and two-writer races automatically spin up an isolated Unix-socket Postgres instance if `initdb`/`pg_ctl` are installed (and skip cleanly otherwise).

## Related Blood repositories

Companion MIT Blood ecosystem repositories from RockITFuel:

- [`RockITFuel/blood-libs`](https://github.com/RockITFuel/blood-libs) — Shared production Blood libraries (`wire`, `orpc`, `orpc_session`, `durable`, `s3`, `pdf_read`, `pdf_write`, `xlsx`, `email_mime`, `html_sanitize`, `os_crypto`, `credential_crypto`, `streaming`, `observability`, `web_push`, `llm_client`)
- [`RockITFuel/reylo-blood`](https://github.com/RockITFuel/reylo-blood) — Compile-time SQL type, nullability, and cardinality verification against PostgreSQL migrations
- [`RockITFuel/orpc-blood`](https://github.com/RockITFuel/orpc-blood) — oRPC 1.17.3 and oRPC 2 wire envelopes, `Date` metadata marks, `ORPCError`, and Zod 4 validation refusals in Blood
- [`RockITFuel/pdf-blood`](https://github.com/RockITFuel/pdf-blood) — Pure-Blood PDF reading and generation libraries
- [`RockITFuel/blood-ts-mapper`](https://github.com/RockITFuel/blood-ts-mapper) — TypeScript 7.1 content mapper for sharing `.blood` contract types directly with TypeScript frontends without codegen
- [`RockITFuel/bloodjs`](https://github.com/RockITFuel/bloodjs) — Sandboxed JavaScript runtime in Blood with step/memory limits and pause/resume

## Credits & Upstream Attribution

`ts-to-blood` builds on and interoperates with the following upstream open-source projects:

- **[Blood](https://github.com/anomalyco/blood)** (`anomalyco/blood`) — The target programming language, compiler, capability system, and test toolchain (`0.0.30`).
- **[Standard Schema](https://github.com/standard-schema/standard-schema)** (`standard-schema/standard-schema`) — The `~standard.jsonSchema` interface powering `cli.ts schema` across schema libraries.
- **[oRPC](https://github.com/unnoq/orpc)** (`unnoq/orpc`) — The RPC protocol and wire serialization semantics (`1.17.3` and `2.x`) documented and fixture-tested in `contracts/standard/`.
- **`@tanstack/oracles`** (TanStack Oracles) — Stateful property-based differential testing, history shrinking, and mutation-gap analysis (`oracle-gaps`) powering `oracle/histories/`.

## License

MIT — Copyright (c) 2026 RockITFuel. See [LICENSE](LICENSE).
