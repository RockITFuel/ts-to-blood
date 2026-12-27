# Stateful Differential Oracle Harness (`@tanstack/oracles`)

Runs generated multi-step request histories against two backends — the **TypeScript reference** and the **Blood port under test** — from identical starting states, comparing HTTP status, JSON bodies, database rows, permissions, and outbound side effects after every step.

Shrinking minimizes any divergence to the smallest failing request history so it can be kept as a permanent regression case.

## Running the harness tests

`@tanstack/oracles` requires Vitest 4.1+ on Node (not `bun test`):

```sh
cd oracle/histories
bun install
bunx vitest run
```

## Architecture

`core/` and `native/` are completely application-agnostic (no database, tenant model, or domain assumptions). `tests/notes.ts` demonstrates a minimal in-memory adapter.

To wire your own backend pair:

1. Implement a `Backend` for each server (`core/play.ts`): send a request, snapshot stored state, reset to baseline, and collect outbound side effects.
2. Implement an `App` descriptor: equality comparison, refusal classification, and any explicitly declared known differences.
3. Provide per-domain action generators, test actors (unauthenticated, unauthorized, partial scope, cross-tenant), and expected refusal coverage (`core/everybody.ts`, `core/generate.ts`).

## Controlled clock & network isolation (`native/controlled.c`)

On Linux, `native/controlled.c` can be compiled as an `LD_PRELOAD` shared library for both servers and Postgres:

- **Shared clock:** reads a single timestamp file controlled by the harness (`core/outside.ts`), advancing deterministically per step so timestamps match to the millisecond.
- **Network jail:** blocks outbound connections and DNS lookups to external hosts, failing the run if either backend tries to call a real third-party API.
- **Outbound capture:** redirects email, webhook, and HTTP side effects to a local capture server that compares recipient, payload, count, and order (`tests/outside.test.ts` + `tests/shop-server.mjs`).

## Modules

| File | Role |
| --- | --- |
| `core/history.ts` | Plain-data request histories, canonicalization, and ID/timestamp placeholders |
| `core/play.ts` | Sequential two-backend runner and diff comparison |
| `core/property.ts` | `@tanstack/oracles` + `fast-check` property bridge |
| `core/everybody.ts` | Actor × operation matrix coverage check |
| `core/generate.ts` | Stateful `fast-check` command/history generators |
| `core/outside.ts` | Controlled clock and local side-effect capture server |
| `core/bench.ts` & `core/client.ts` | HTTP bench harness for out-of-process servers |
| `core/report.ts` & `core/gaps.ts` | Structured reporting and mutation-testing gap analysis (`oracle-gaps`) |
