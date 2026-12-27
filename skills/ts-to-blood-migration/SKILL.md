---
name: ts-to-blood-migration
description: Migrate any production TypeScript backend API to Blood, one domain at a time, with the ts-to-blood translator, an AI fix loop for the gaps, and a differential oracle that proves equal behaviour. Starts cold on any repo with intake commands, a decision tree and a plan template. Covers the per-codebase adapter, SQL capture, contracts, permission guards, SDK ports, background jobs, realtime, files, determinism, @tanstack/oracles fuzzing, cut-over behind a proxy, auth and webhooks, frontend type-sharing, SQL migrations, module state, observability and parallel agents, plus a Blood library catalog. Use when asked to port, translate, convert or migrate TypeScript backend code (a function, file, procedure, domain or whole API) to Blood, to plan, assess or continue such a port, to fix ts-to-blood findings such as SQL_NOT_REACHED or JOB_UNCLASSIFIED, to resolve todo() errors in a generated port, to verify a Blood port against its TypeScript original, or to catch a finished port up with newer TypeScript commits.
---

# TypeScript to Blood backend migration

Use `ts-to-blood` as a **spec extractor and verifier** — contracts (`schema`), `pg` SQL capture (`capture`), per-procedure checklists of errors/rights/side-effects (`proc`/`check`), and differential/concurrency verification (`parity` + `@tanstack/oracles`) — while writing concise, idiomatic Blood handler logic directly from those extracted facts (never paste verbose generated handler bodies). The running TypeScript backend decides what is correct.

## Start here

**New to this repository, or no migration plan yet?** Read [references/decision-tree.md](references/decision-tree.md) first. It has the intake commands, the IF / ELSE choice for every architectural branch, the adapter config and the plan template. Write the plan before you touch code.

**A plan exists?** Read it, take the first open domain, and continue at its first open step below.

**Need a library** (PDF, Excel, S3, mail, jobs, crypto, telemetry)? Look in [references/blood-catalog.md](references/blood-catalog.md) before you write one.

## Scope

- **Port:** production backend API code: contracts, permissions, pure logic, SQL, handlers, jobs.
- **Leave out:** the frontend (Rule 15), tests, mocks, seeds, eval scripts.
- **Never modify the Blood language, compiler or standard library.** Work around a limit in the port, or report it.
- Leaving out a production procedure, or accepting different behaviour, is the user's decision.

## Order of work

Migrate in **two phases** — never mix foundation work, exact translation and style/performance optimization into one pass:

### Phase 1: Foundation (once per repository, before any domain)

```
- [ ] 0. Intake, decisions, adapter config, migration plan  (decision-tree.md)
- [ ] 1. DB schema & row types                              (Postgres / Drizzle baseline)
- [ ] 2. Wire types & contracts                             (Standard JSON Schema, Rule 5)
- [ ] 3. Full RBAC/ABAC policy engine + pluggable guard     (Rule 6)
- [ ] 4. Shared libraries from RockITFuel/blood-libs        (blood-catalog.md)
```

### Phase 2: Per domain (exact first, then polished & fast)

```
- [ ] 1. Clean up the TypeScript, tests green, merged       (Rules 2, 12, 17)
- [ ] 2. Pin one commit that contains the cleanup           (Rule 1)
- [ ] 3. Pass A — Fast exact port: translate + fix todo()s  (Rules 3-6, 8-11, 14, 17)
- [ ] 4. Exactness gate: recorded tables + oracle, 0 diffs  (Rules 7, 12)
- [ ] 5. Pass B — Polish & optimize: idiomatic Blood +      (Rule 7 step 2, Rule 18)
         blood profile / blood bench, 0 diffs again
- [ ] 6. Shadow reads behind the proxy, 0 differences       (Rule 13)
- [ ] 7. Freeze the TypeScript, apply pin..main, verify     (Rule 1)
- [ ] 8. Flip the domain's traffic, keep the rollback       (Rules 13, 18, 19)
```

Take one small pilot domain with reads, writes and a permission check through Phase 2 steps 1-8 before fanning out across parallel agents. After the last flip: frontend type-sharing (Rule 15) and pure SQL migrations (Rule 16).

## Architecture: generic primitives, thin adapter

The primitives stay the same for every codebase:

- `pg` SQL capture with a call-site check
- the Standard JSON Schema reader and the TypeScript return-type reader
- the `pure/` compiler with `--style` and `--types`
- the `todo()` skeleton emitter
- `@tanstack/oracles` and recorded table tests
- `cli.ts check`

A target repository configures only `ts-to-blood.config.ts`: (a) router and procedure discovery, (b) the `PermissionGuard` shape, (c) the `--style` / `--types` map, (d) the SDK to Blood port registry, (e) the job and realtime boundaries. Repository names, paths and roles belong there, never in a primitive. Template: [decision-tree.md, Adapter config](references/decision-tree.md#adapter-config).

## The tool

Find `ts-to-blood/cli.ts` in this repository, its other branches (`git ls-tree -r <branch>`) or another local checkout. Ask for its location if it is not there.

```sh
C=<path>/ts-to-blood/cli.ts
bun $C help                       # the commands this version really has
bun $C check <path>               # what does not translate, unclassified jobs, raw clocks
bun $C fn <name> --why            # every reason for a refusal
bun $C fn <name> --verify         # translate and compare with TypeScript
bun $C fn <name> --style <style> --types <types.blood> --namespace <a.b> --verify
bun $C file <path> --out <dir>
```

- **Run `help` first.** This skill describes the full tool, and an installed version can lack `check`, `--style`, the adapter config or the Rule 9 and 12 gates. Then do that step by hand: `--why` per file, the Rule 2 table, and the [fallback gate](references/decision-tree.md#fallback-gate). Say in the report which steps were done by hand. Never report a check that did not run.
- **Test any new gate on a real repo with packages AND generated code installed:** missing generated files look like broken types. Narrow the TypeScript program to the requested files *before* querying types — filtering after type-checking still checks the whole server. Regenerate analyzer output from the final code in one run and compare it parsed, so stale snapshots never mask real changes; after patching part of a generated index, always re-run the *full* builder (partial runs can skip downstream rules and emit false verdicts).
- The source repository, commit and folders are in the adapter config, or in `source.json` in older versions. Point it at the repository being ported; do not hard-code paths in the translator.
- `blood guide <topic>` (`language`, `ownership`, `effects`, `testing`, `style`, `traps`) is the authority on Blood syntax. Do not write it from memory.

## Rule 1: Pin and diff

1. Pin one TypeScript commit. Port **that snapshot** end to end. Do not move the pin or port newer commits along the way.
2. When the domain is green and its shadow reads are clean, flip its ownership: new changes go into Blood, and the TypeScript of that domain is frozen.
3. Apply `git diff <pin>..main -- <domain and its shared code>` in one follow-up pass, and verify against TypeScript at that new commit.

Shared packages count: a changed helper changes every domain that calls it. Send production traffic to Blood only after step 3, or it misses the fixes made since the pin.

## Rule 2: Clean up the TypeScript first

Run `check` on the path. Fix the simple footguns **in TypeScript**, keep the existing tests green, merge, and only then translate.

| Footgun | Change in TypeScript |
| --- | --- |
| Hidden `Date.now()`, `new Date()`, `Math.random()`, `process.env` | An explicit `now`, clock, random or config parameter |
| `any`, unchecked `unknown`, casts | The real type; decode once at the boundary |
| A shared list or object that is mutated after it escapes | Return a new value; mutate only what the function made itself |
| A permission policy typed as sync-or-async | A synchronous policy; load its facts before the call |
| A union of objects without a tag | A discriminant field |

Behaviour stays the same in this step. Fix a real bug in its own commit, before the pin. Leave larger refactors alone: when the change is not small, port that function by hand.

## Rule 3: The tool extracts facts & verifies; you write clean handler logic

**Tool:** contracts (`schema`), driver SQL (`capture`), per-procedure facts (`proc`: error messages with `file:line`, rights, side effects, touched tables), `check` gates, and `parity`/oracles. **You:** concise, idiomatic Blood handler logic directly from those facts (do not paste bloated generated handler bodies — hand-written Blood from extracted specs is typically ~5× shorter and avoids `.clone()`/scaffolding noise). Extend the tool only when one missing check or fact blocks many procedures.

A finding says all of this. Use the same form for gaps you find yourself:

```
error SQL_SHAPE_VARIES  src/orders/list.ts:42
  does    TypeScript sends 2 texts here; the one with `status = $2` was not seen
  why     the prover has no statement for an unseen text
  change  add an input with `status` set
  verify  <the exact command that shows it is repaired>
```

For each finding: read the TypeScript at `file:line`, make the smallest change, run its `verify` command, take the next one.

- **`error`:** fix it. **`warning`:** it was accepted and can still be wrong; read the code. **`ask`:** stop and ask the user.
- A change that lets anybody see or do more is always an `ask`.
- Never silence a finding with a wider type, a `clone` that hides shared mutation, a default value or a dropped branch.
- **Fail hard on collapsed types or empty runs:** count procedures and external/SDK calls before porting; if broken imports/dependencies cause every TypeScript type to resolve to `any`, or a discovery/translation run finds 0 procedures or 0 outside calls, exit non-zero — that means a wrong router shape or missing packages, never a clean repo. When reading older scan data, print `"NOT KNOWN"` for any field that scan never recorded — never print `"none"` for uncollected data.
- Edit generated output only once you own it. Until then, fix the source and translate again.
- **Never trust a summary count without reading the source line:** any claim like "ready", "idempotent" or "done" needs its actual source line read before relying on it — initial automated counts are frequently wrong.

**Code that is not pure still gets a full skeleton:** types, control flow, the pure parts and the SQL. At every missing SDK or effect the tool writes a hard compile error:

```
todo("SDK: mailer.send(invite) — add `needs { Mailer }`, see Rule 8")
```

- `todo` does not exist in Blood, so `blood check` rejects every call with its file, line and text. That list is the checklist. **Never define a `todo` function.**
- An open `todo` also hides type errors: the check stops before it types anything. Resolve them per small package, and run `blood check` again after the last one.
- Form: `todo("CATEGORY: detail — hint")` on one line, because `blood check` prints only that line. Categories: `SDK`, `JOB`, `REALTIME`, `FILE`, `CLOCK`, `SQL`, `SCHEMA`, `AUTH`.
- **Never a `// TODO` comment, an empty body or a made-up return value.** Those compile, and the gap ships.
- Remove a `todo` only by writing the real code.

## Rule 4: Take the SQL from the driver

Do not parse the ORM. Record what reaches Postgres at the **`pg` driver** (`Client.query`): text, parameters, rows and call site. This works for every Drizzle version, Kysely, Prisma with its `pg` adapter, raw `db.execute`, and `BEGIN`/`COMMIT`/`ROLLBACK`. Prisma's own engine bypasses `pg`; log its queries on the Postgres side.

1. Run each procedure on a scratch database with 2-3 inputs per branch: filter set and left out, empty and filled list, row found and not found.
2. Scan the source for query call sites and compare that list with the capture.

| Code | Meaning | Fix |
| --- | --- | --- |
| `SQL_NOT_REACHED` | No input came to this call site | Add the input, or the row an earlier query needs |
| `SQL_SHAPE_VARIES` | The call site can send more texts than were seen | Add an input per condition; write one Blood statement per shape |

- Not captured is never "clean".
- Keep transaction boundaries, isolation level, locks and statement order. In Postgres queries consumed by Blood `pg`, return typed lists as `ARRAY(...)` rather than `to_jsonb(...)` (`jsonb` arrives as text and breaks typed array decoding).
- Captured SQL shows what is read, never **who may read it**. Access is Rule 6. Any statement marked "proven" or "ready" must name the exact permit/scope it was proven under — a query proven under a broad/tenant permit can still be refused under a narrower role or resource permit.
- When TypeScript and the SQL prover disagree on a filter, raise an `ask`. Never pick the narrower one in silence.

## Rule 5: Contracts through Standard JSON Schema

- Read the schema at run time: `schema["~standard"].jsonSchema.input({ target })` and `.output({ target })`. One reader covers Zod 4, Effect Schema, Valibot and ArkType. Some libraries need an adapter to expose it; check the installed version.
- Input and output differ when a schema has defaults or codecs. Convert both.
- No output schema? Infer it from the handler's TypeScript return type, as it looks **after** JSON serialization (`Date` becomes a string, `undefined` keys disappear). Take answer property names from the ORM schema or contract output, never from raw SQL column names.
- JSON Schema cannot hold a custom `refine` or `transform`. Emit an error for each and port it by hand: a lost check accepts input that TypeScript refuses. Copy validator behaviour by fuzzing generated invalid inputs against the real validation library (e.g. Zod/Effect Schema), never from docs or hand-picked cases alone.
- Keep "key missing", `null` and "empty" apart.

## Rule 6: The full policy engine behind a pluggable guard

- **Port the whole RBAC/ABAC engine:** every role, condition, scope and default deny. No shortcut such as "admins only for now". Compare it with TypeScript over the full role x action x resource matrix, denials included. Multi-role precedence (e.g. an actor holding both a staff role and a customer role) is not symmetric — test each direction with its own actor. When access is bounded on multiple scope dimensions (e.g. organization/account scope AND site/resource scope), test and enforce all dimensions together.
- **Keep the compile-time guard pluggable.** A handler cannot reach data without a `Permit`, and each app supplies the `PermissionGuard` that issues it. The core knows no tenant, site or role.

| App | Guard | The permit carries |
| --- | --- | --- |
| Multi-tenant | `TenantGuard` | tenant, site and record |
| Single-tenant | `RoleGuard` | user and role |

- Keep the refusal order and codes: 401, 403 and 404 tell a caller different things. A rule keyed on an error reason must also know what each caller actually passes, or it invents refusals that TypeScript never throws; when one error code has multiple throw sites, mark it unreachable only if *every* throw site is dead.
- **Leave row-dependent field hiding out of the static analysis** (a field emptied because of a value in that row). Let the oracle catch it: seed rows on both sides of each such condition and compare every field.
- **Report real access coverage:** print how many mounted operations the access comparison actually queried (`queried / mounted`). `"0 wider"` proves nothing about operations that were never queried.
- **Second-agent review on permission changes:** require a second agent to read every permission or guard change before merging to the shared branch; fast/optimistic merges without review let widenings slip through. Never add generated permission/prover entries in bulk — prove with and without each entry and keep only the entries a procedure actually needs (bulk imports can break already-proven procedures). When opening a table in a SQL prover, list exact columns and test that child/owned tables stay refused unless explicitly approved; when a table's schema fingerprint changes, check for silently invalidated existing approvals. Whenever a static proof cannot express a constraint (such as a narrower resource scope or `"published only"`), document it next to the approval as an explicit handler duty with a dedicated test so the port is never wider than TypeScript; whenever an approval claims `"read-only"`, enforce it in code (including rejecting `FOR UPDATE` / `FOR SHARE` row locks), never in prose alone.

## Rule 7: Exact first, then polished

**Never translate Vitest or Bun test suites.** A translator bug would bend the code and its test the same way.

### Step 1: exactness, 0 differences

**a. Recorded table tests.** Run the existing TypeScript tests with a recorder at the module boundary. Write the real inputs and outputs as native Blood table tests. They stay after TypeScript is gone.

- Drop calls that touch a mock or spy, and calls whose answer depends on something outside the arguments.
- Replace secrets, personal data and random ids with stable stand-ins.

**b. Stateful fuzzing with `@tanstack/oracles`.** The TypeScript backend is the reference model and the Blood backend is under test. Both start from an identical copy of the database and get the same generated request history.

- Compare HTTP status, JSON body, database rows (audit and refusal-log rows included — a dropped actor or wrong caller often shows up only there) and permission outcome after every step. Add a **concurrency race test** comparing both servers while a second writer holds the row — single sequential requests cannot detect a lost row lock (`FOR UPDATE`) or guard.
- Generate actors too: no session, no right, partial right, another tenant or user, custom role. Repeat writes, and mix in missing and invalid records.
- Normalize only what Rule 12 allows. Name each one.
- Let it shrink a difference to the smallest history, fix that, and keep it as a permanent regression case.
- The package needs Vitest 4.1+ (`bun test` crashes on `expect.getState`) and fast-check 4. Read the skills it ships (`skills/oracles-setup`, `skills/oracles-design`) before writing the oracle.
- `model` is synchronous (seen in v0.0.11), so call **both** backends in `driver` and read the TS side from the trace; use `node:http` instead of `fetch` during mutant runs. `oracle-gaps` seeds `crypto.randomUUID()`, so let the server issue ids.

**c. Prove that the checks can fail.** Derive test cases from the TypeScript side and run them against the committed generated Blood code. Run Oracle Gaps (`oracle-gaps`) and close every gap. Check `results.json` (the CLI exits 0 even with gaps). It mutates TypeScript only, so also plant faults in the Blood port: a weaker permit, a lost tenant filter, two swapped columns, two swapped refusals, a missing audit row. Each planted permission swap must actually change who is allowed among the test actors (swapping two rights held by the exact same actors is invisible). Also plant one fault you *expect* the oracle to miss (such as a removed row lock) to make explicit what a green run does not prove. Every other planted fault has to be found.

A difference is a bug in the port, also when TypeScript looks wrong. Copy the behaviour, log it, and let the user decide on a fix after the flip.

### Step 2: polish and optimize

Only with step 1 green (0 oracle diffs):

1. Print again with the `--style` and `--types` of the adapter, so the port uses the repository's own types and names.
2. Refactor to clean, idiomatic Blood (`blood guide style`): remove translation scaffolding (duplicated per-input helpers like `open_2`/`open_3`, unnecessary JSON round-trips on DB rows, redundant `.clone()` calls, verbose generated names) and use crisp enums, pattern matching, refined types and small modules.
3. Optimize hot paths with `blood profile` and `blood bench` (Rule 18).
4. Run `blood check`, `blood lint`, the table tests and the whole oracle again. Still 0 differences.

Keep exactness and polish/optimization in separate commits, so any new difference points straight at the refactor.

## Rule 8: External SDKs and APIs, a 3-step ladder

Take the first step that gives an answer, and record it in the adapter's SDK registry:

1. **Existing Blood libraries first.** `RockITFuel/blood-libs` and the standalone `RockITFuel` Blood repositories, listed with install steps in [blood-catalog.md](references/blood-catalog.md).
2. **BloodBank and open-source Blood repositories.** Check licence, tests and maintenance. Fork cleanly when it needs a change, and pin the commit.
3. **A thin port.** Declare a Blood `service` (the capability) with only the calls this codebase makes. Write a minimal native client as its live layer and a capture layer for tests. Handlers name it in `needs { ... }`.

Keep the SDK's timeouts, retries, idempotency keys and error mapping: callers depend on them.

## Rule 9: Background jobs, cron and sync workers (enforced)

`check` scans **whole files** (not only functions reached from mounted procedures) and lists every cron, queue producer, queue consumer, external sync worker and top-of-file setup/external call — otherwise background jobs and module-boot side effects get silently lost. Each job needs one class:

| Class | Meaning |
| --- | --- |
| `side-by-side` | Phase 1: it stays in TypeScript on the shared Postgres while the HTTP API migrates first |
| `durable` | It is ported to a Blood durable workflow with an idempotency key, a lease and a scheduled timeout |

- **An unclassified job fails the check** (`JOB_UNCLASSIFIED`). "Later" is not a class.
- Exactly one backend runs a job at any time. Stop the TypeScript one in the same change that starts the Blood one.
- A Blood producer with a TypeScript consumer, or the reverse, keeps the payload format and the queue tables equal. Put that format under test.

## Rule 10: Realtime, SSE and WebSockets

- **Live updates that come from the database:** Postgres `NOTIFY` or the live-stream adapter, sent in the transaction of the write. After adding a live-update annotation, rerun the SQL/live generator before `blood check`, or the compiler only surfaces a cryptic missing-impl error.
- **Streamed answers (SSE, AI) and WebSockets:** one thin, reusable stream adapter. Test it apart from the handlers on event order, reconnect, client disconnect and an error halfway. Handlers only yield events.

## Rule 11: Files, uploads, PDF and Excel

Use proven native Blood libraries as **shared packages** ([blood-catalog.md](references/blood-catalog.md)): streaming multipart, presigned object-store URLs, PDF, XLSX, MIME. Never copy one into a repository. Keep size limits, content-type checks and access checks the same. Compare the content (text, cells, page count), because equal files can differ in bytes.

## Rule 12: Determinism for oracle and replay (enforced)

Not optional. The CLI check and the oracle harness both fail without it:

- **Clock:** inject a `Clock`. A raw `Date.now()` or `new Date()` fails the check (`CLOCK_RAW`). In the harness, `useOracleClock()` controls only its own process, so give a backend in another process the same time through its injected clock, and SQL `now()` as a parameter or a named normalization. Also freeze the clock or shift seed dates relative to run time for recorded access/parity fixtures — fixed dates drift red a day later on relative-age fields (`days since`, expiry windows).
- **Ids:** the server issues them. A deterministic normalizer maps each UUID or token to its order of first appearance (`id#1`, `id#2`), so a wrong reference still differs.
- **Side effects:** email, SMS, webhooks and push go through a mandatory fake or outbox capture adapter in both backends. Always run port tests with a fixture reader/consumer attached for each external service or queue — without a reader, a silently empty queue or dropped side effect goes unnoticed. The oracle compares recipient, payload, count and order. A run never reaches a real provider.

## Rule 13: Cut over per domain, behind a proxy

Put a reverse proxy in front of both backends (strangler fig):

1. **Shadow reads.** TypeScript answers the user, Blood runs the same read in the background, and a diff logger compares them. Continue at 0 differences over real traffic. **Never shadow a write:** it would run twice. Writes are proven by the oracle. Keep personal data out of the diff log.
2. **Apply and verify `pin..main`** (Rule 1). Until then, a difference caused by a newer TypeScript commit is expected; name that commit. Shadow again afterwards.
3. **Flip the traffic** of that one domain.
4. **Keep the one-click rollback** in the proxy, and try it once before the flip. It only works while TypeScript can read what Blood writes, so make no breaking schema change until the rollback is retired.

## Rule 14: Auth, sessions and webhooks

- Reuse the session, cookie, crypto and bridge patterns in the [catalog](references/blood-catalog.md#reference-patterns). Leave login, OAuth and MFA routes in TypeScript; Blood only verifies the session until they are ported last.
- **Cookie parity before cut-over:** a session made by either backend works in both, with the same name, attributes, signature, expiry and revocation. Test sign-in and caller loading through the **real session layer end-to-end across the whole request** (never only fake/stubbed sessions or sign-in in isolation — stubs hide 401 bugs for global/platform actors without a tenant membership, and fixing sign-in alone can still leave a downstream layer passing an empty tenant ID to the database and failing with 503). Test expired, too-old, unknown, revoked and forged cookies too, and compare the session table afterwards — an auth library can write or delete rows even during a refused request.
- **Webhook parity before cut-over:** check the HMAC over the **raw body bytes**, before any JSON parsing, with a constant-time compare. Keep the timestamp window and replay check, and test one changed byte.

## Rule 15: Backend only, with shared types

**Never port the frontend.** It stays TypeScript. Wire [`RockITFuel/blood-ts-mapper`](references/blood-catalog.md#standalone-repositories), so TypeScript 7.1 reads its types straight from the `.blood` contract, without codegen. Do this before the TypeScript backend is deleted, because the frontend's types come from there. Done means: a field renamed in Blood fails the frontend typecheck.

## Rule 16: Pure SQL migrations on day 2

Until the last domain is flipped, TypeScript stays the one owner of the schema. Then move the ownership in one change:

1. Take the live schema as the baseline, and prove that a database built from it is equal to production.
2. From then on every change is a plain, ordered `.sql` file. Remove the ORM's migration tooling.
3. Check every query against the migrated schema with `reylo_blood`, and generate the row types from that schema where a generator exists.

## Rule 17: No module-level mutable state

A module-level `let`, `Map` cache, rate limiter or `AsyncLocalStorage` hides an input, and two backends each hold their own copy. Make it explicit: a parameter or owned state, a database or cache port, or a request context passed to the handler. Count rate limits in one shared store while both backends run, or the limit doubles.

## Rule 18: Observability, profiling and graceful shutdown

Use `observability` from [`RockITFuel/blood-libs`](references/blood-catalog.md#central-monorepo): OpenTelemetry metrics and `v1/traces`, Sentry with secret scrubbing, structured logs, `/healthz`, `/readyz` and drain.

- **Selective spans in production:** instrument real boundaries (HTTP requests, SQL queries, background jobs, external SDK calls) and selected hot paths where tracing actually pays off — never wrap inner-loop helpers.
- **Optimize locally with Blood's built-in tools:** use `blood profile` and `blood bench` (zero runtime tracing overhead) to find bottlenecks and guard against regressions, re-verifying against the oracle after every optimization.
- **Prove before the first flip:** a test error arrives at Sentry without its secrets, and a stop signal turns `/readyz` off, finishes open requests and loses none.

## Rule 19: Scale and parallel agents

- **One domain per agent**, each in its own worktree. Install JS/TS dependencies (`bun install` / `npm ci`) once in every fresh worktree before running capture/oracle scripts or commits, so pre-commit hooks and Node/Bun tools do not fail on missing binaries. Never share a pinned-source cache whose `node_modules` symlinks point into another worktree, relink dependency symlinks every time a cached source copy is opened, and never copy a `.cache` directory across worktrees without repointing or rebuilding its absolute symlinks — verify every link resolves before a run. Shared files (`mounted.gen.blood`, `schema/`, `workspace.blood`) have one owner, who regenerates them after each merge; never merge generated files by hand.
- Finish the shared foundation and the pilot first. Then work in batches, and check the whole workspace once per batch.
- **Sweep everything, not just `domains/`:** batch sweeps must also run `core`, shared-library and prover test suites and print the total test count. Skipping non-domain suites lets core regressions hide behind a green sweep.
- **Verify merged state after outages or model switches:** run `git rev-list --count HEAD..<branch>` across worker branches before quoting any progress score, so finished work is never missed or misreported.
- **Re-check `"blocked"` notes before skipping:** a blocked entry in a domain's `GAPS.md` goes stale fast in parallel runs — put one test statement per blocker in a file and re-run the prover against those statements on the newest shared branch (takes seconds) before skipping a procedure or assigning a porter to a still-blocked domain.
- **One compiler pin:** keep the Blood compiler version and path in one single source of truth (workspace manifest + one shared resolver script), never hardcoded across multiple scripts and configs.
- **Build and run it for Linux before every deploy** (Docker, the production architecture). A green macOS build says nothing about the linked system libraries.

## Done

A domain is done when every procedure in scope:

- passes `blood check`, wire/server contract checks, and its test files and recorded table tests (`blood check` alone proves neither tests nor contracts);
- has 0 unexplained oracle differences, permissions and database rows included;
- has no open `error`, `ask` or `todo(...)`, and every planted fault was found;
- has every job classified, and no raw clock or uncaptured side effect;
- includes the `pin..main` diff, verified again;
- has cookie and webhook parity where it uses them, and no module-level mutable state;
- serves its traffic from Blood (the Linux build), with telemetry and a rollback that was tried;
- passes its checks on a **fresh checkout without pre-warmed caches** (local caches hide missing packages, broken symlinks and missing generated files).

Report counts per procedure as passed / total, and list what was not reached. Tag every ported domain commit with `[ported:ts2blood]`, `[ported:hybrid]` or `[ported:manual]` so real translator leverage is tracked over time. "It compiles" and "most functions translate" are not progress on a domain.

## Feedback loop

Whenever you hit recurring migration friction, a missing `cli.ts check` rule or hint, a subtle gotcha in the oracle, or a cleaner way to port a pattern, report it back to the translator/skill owner in 2-3 lines (file/pattern, what failed or slowed you down, suggested improvement) so both `ts-to-blood` and this skill improve on every run.
