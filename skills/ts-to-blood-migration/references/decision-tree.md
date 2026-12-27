# Cold start: intake, decisions, adapter, plan

For an agent that has never seen this repository. Work from top to bottom. The result is a filled-in migration plan; only then change code. "Rule N" points at `SKILL.md`.

## Contents

- [Step 0: Intake](#step-0-intake)
- [Step 1: Decision matrix](#step-1-decision-matrix): [entry](#a-entry-is-this-ready-to-start), [router](#b-router-and-procedures), [contracts](#c-contracts), [database](#d-database), [permissions](#e-auth-and-permissions), [functions](#f-each-function), [SDKs](#g-external-sdks-and-apis), [jobs](#h-jobs-cron-and-sync), [realtime](#i-realtime-and-streaming), [files](#j-files-pdf-and-excel), [determinism](#k-determinism), [cut-over](#l-cut-over), [frontend types](#m-frontend-types), [schema ownership](#n-schema-ownership-day-2), [module state](#o-module-state), [operations](#p-operations), [parallel work](#q-parallel-work)
- [Step 2: Adapter config](#adapter-config)
- [Step 3: Migration plan template](#migration-plan-template)
- [Step 4: Execute](#step-4-execute)
- [Fallback gate](#fallback-gate)

## Step 0: Intake

Answer each question from the code. Ask the user only what the code cannot tell (the last list).

### Find the backend

```sh
git log -1 --format='%H %cd' && git status --short | head
git ls-files | grep -E '(^|/)package\.json$'             # workspaces
cat package.json                                         # scripts, runtime, package manager
SRC=<backend source folder, plus the shared packages it imports>
```

### Detect the stack

Run these in `bash`: `zsh` does not split `$SRC` into folders. A dependency only proves that it is installed. Confirm each one with a real call site. In a large repository, run each `rg` with `-c` first to see where the hits are.

```sh
git ls-files '*package.json' | xargs grep -hE '"(@orpc|@trpc|hono|express|fastify|@nestjs|elysia|koa|next|graphql|zod|effect|@effect|valibot|arktype|typebox|drizzle-orm|kysely|@prisma|prisma|typeorm|knex|pg|postgres|mysql2|mongodb|better-auth|next-auth|@clerk|passport|jose|casl|@casl|casbin)' | sort | uniq -c

# Routes and procedures
rg -n '\.(query|mutation|handler|subscription)\(|\b(app|router|server)\.(get|post|put|patch|delete|all)\(|@(Get|Post|Put|Patch|Delete)\(' $SRC

# Permissions
rg -n -i 'session|requireRole|hasPermission|authorize|\bcan\(|policy|forbidden|unauthorized|tenantId|orgId' $SRC

# External SDKs and outbound HTTP
rg -n "from ['\"](@aws-sdk|stripe|resend|nodemailer|@sendgrid|twilio|openai|@anthropic-ai|ai|googleapis|web-push|firebase-admin)|\bfetch\(|axios|undici" $SRC

# Jobs, cron, queues, sync
rg -n -i 'cron|setInterval\(|pg-boss|bullmq|graphile-worker|inngest|temporal|trigger\.dev|\.(enqueue|schedule|process|work)\(|new (Queue|Worker)\(' $SRC
git ls-files | grep -iE 'cron|worker|\.github/workflows/|vercel\.json|Procfile|compose[^/]*\.ya?ml$'   # jobs outside the code

# Realtime and streaming
rg -n -i 'text/event-stream|EventSource|WebSocket|\bws\b|socket\.io|ReadableStream|async \*|LISTEN |NOTIFY|pg_notify' $SRC

# Files
rg -n -i 'multipart|formData\(|multer|busboy|presign|getSignedUrl|pdf|exceljs|xlsx|\.csv' $SRC

# Non-determinism
rg -n 'Date\.now\(|new Date\(\)|Math\.random\(|randomUUID|randomBytes|nanoid|createId\(|process\.env' $SRC

# Module-level state (unindented, so not inside a function)
rg -n '^(export )?(let|var) |^(export )?const \w+.*= new (Map|Set|WeakMap|LRUCache|AsyncLocalStorage)\b' $SRC

# Webhooks, health, telemetry and shutdown
rg -n -i 'webhook|createHmac|timingSafeEqual|rawBody|sentry|opentelemetry|SIGTERM|/health|/ready' $SRC
```

Also read the database schema and migrations, triggers and row-level security included: `rg -n -i 'create (trigger|policy|function|extension)' <migrations>`.

### Baseline

1. Run the existing backend tests. Write down passed / total. Red tests: see [Entry](#a-entry-is-this-ready-to-start).
2. Start the backend on a scratch database. Without a running backend there is no oracle.
3. Run `bun $C help` and `blood --version`. Write down which commands this version has.

### Ask the user only this

- Which domains are in scope, and is any procedure to be left out?
- Which Blood backends or shared Blood packages may be reused?
- Where does production run, and who can change the proxy in front of it?
- Is a TypeScript freeze per domain acceptable during the last step of each domain?

## Step 1: Decision matrix

Go through every block. Write the chosen branch in the plan. `ASK` means: stop on that point, ask the user, and go on with the rest.

### A. Entry: is this ready to start?

| IF | THEN | ELSE |
| --- | --- | --- |
| A migration plan exists | Continue at its first open step | Do the whole intake |
| The backend tests are green | Go on | Fix or list the red tests in TypeScript first; never pin on red without the user's yes |
| The backend starts on a scratch database | Go on | Make that work first: seed, env, fakes |
| The request is one function or file | Do blocks C-F and K for it, then Rules 2, 3 and 7; no plan or proxy needed | Do every block |
| The code is UI, tests, mocks, seeds or evals | Leave it out | Port it |
| A procedure looks unused | `ASK`, with the evidence (no callers, no traffic) | Port it |

### B. Router and procedures

| IF | THEN |
| --- | --- |
| oRPC, tRPC or another typed router | Walk the router object at run time: path, input, output, middleware, handler |
| Hono, Elysia or Fastify with route schemas | Read the route table and its schemas at run time |
| Express, Koa or bare handlers | List the routes from the route table; contracts come from block C |
| NestJS or decorators | Read the metadata at run time; list guards, pipes and interceptors per route, in order |
| Next.js or file-based routes | List the route files; each exported method is a procedure |
| GraphQL | `ASK`: keep GraphQL in TypeScript in front of Blood procedures, or port the resolvers one by one |
| None of these | Write a discovery function in the adapter |

Then, always:

- Compare the discovered list with the `rg` count from intake. **IF** they differ, **THEN** explain every missing route, **ELSE** go on.
- **IF** middleware changes the request, answer or refusal (rate limit, CORS, body limit, compression, error mapping), **THEN** it is part of the contract: port it once, as shared code.
- **IF** the wire format is not plain JSON (superjson, dates as objects, bigint), **THEN** record real request and answer bodies, and port that codec first.

### C. Contracts

| IF | THEN |
| --- | --- |
| The schema has `~standard.jsonSchema` | Read `input` and `output` from it (Rule 5) |
| The library needs an adapter for it (check the installed version) | Add that adapter to the config |
| There is no output schema | Infer it from the return type, after JSON serialization |
| There is no input schema | Write one in TypeScript first, as strict as the handler really is (Rule 2) |
| It has `refine`, `transform`, `preprocess` or `brand` with a check | `todo("SCHEMA: ...")`, port by hand, and test both sides of the check |
| It has defaults or codecs | Convert input and output apart |
| It is recursive or an untagged union | Add a tag in TypeScript if the wire stays equal, else port the decoder by hand |

### D. Database

| IF | THEN |
| --- | --- |
| Postgres through `pg` (Drizzle, Kysely, Knex, TypeORM, Prisma with its `pg` adapter, raw SQL) | Capture at `Client.query` (Rule 4) |
| Postgres through another driver (`postgres`, Prisma's own engine, a serverless driver) | Switch the scratch run to the `pg` driver if the ORM allows it, else log statements on the Postgres side and match call sites by hand |
| MySQL, SQLite, MongoDB or another database | `ASK`: this skill proves Postgres only. A database move is a separate project before this one |
| More than one database | Give each its own capture; a write over two of them is a durable workflow or an outbox |
| Text varies with its conditions | One Blood statement per shape (`SQL_SHAPE_VARIES`) |
| Text is built from user input (sort column, search syntax) | A closed enum of allowed forms; never string building |
| Triggers, RLS or SQL functions | Leave them in Postgres; include their effects in the oracle's row comparison |
| RLS depends on a session setting | Set it in the same transaction in Blood, and test that a missing setting gives no rows |
| Transactions, `FOR UPDATE`, advisory locks | Keep boundaries, isolation, order and lock keys equal; both backends share them during the migration |
| TypeScript owns schema migrations | It stays the one owner until the last domain is flipped |

### E. Auth and permissions

| IF | THEN |
| --- | --- |
| Session in a database table | Blood reads the same table: same cookie, hash and expiry |
| Signed token (JWT) | Verify with the same keys, algorithms, audience and clock tolerance |
| Auth library with its own routes (login, OAuth, MFA) | Leave these in TypeScript; Blood only verifies the session. Port them last or not at all |
| Hosted auth provider | Verify its token in Blood; SDK calls go through Rule 8 |
| Tenants, organisations or sites | `TenantGuard`: the permit carries tenant, site and record |
| One organisation with roles | `RoleGuard`: the permit carries user and role |
| Cookie session shared by both backends | Prove parity both ways: name, attributes, signature, expiry, revocation, tampered value (Rule 14) |
| Incoming webhook | HMAC over the raw body bytes before parsing; provider test vectors, one changed byte, an old timestamp and a replay |
| API keys or other stored credentials | Same hash or cipher and key id; read existing rows, never re-issue them |
| Policy engine (RBAC, ABAC, CASL, Casbin) | Port the whole engine first, as shared code, with the full matrix (Rule 6) |
| Checks scattered through handlers | Collect them per procedure in the plan, then one guard per procedure |
| Policy is sync-or-async | Make it synchronous in TypeScript first (Rule 2) |
| A procedure has no check at all | `ASK`: public on purpose, or a hole? Copy the behaviour until the answer is there |
| A field is hidden because of a value in the row | No static analysis; seed both sides and let the oracle compare |

### F. Each function

```
IF it is pure (no clock, random, env, I/O, shared mutation)
  IF the tool translates it with --verify -> take it
  ELSE IF a small TypeScript cleanup removes the finding -> clean up, translate again
  ELSE port by hand, with recorded table tests
ELSE IF only its clock, random or env makes it impure
  -> pass that in as a parameter in TypeScript (Rule 2), then treat it as pure
ELSE (SDK, database, queue, stream, file)
  -> generate the full skeleton with todo("CATEGORY: detail — hint")
  -> run `blood check`, resolve every todo through blocks D and G-K
```

- **IF** one unsupported form blocks many functions, **THEN** extend the translator, **ELSE** port that function by hand.
- **IF** it relies on JavaScript behaviour (number rounding, `sort` without a comparator, locale, regex, `Date` parsing, key order), **THEN** add recorded edge cases before porting.
- **IF** TypeScript has a bug, **THEN** copy it, log it, and let the user decide after the flip.

### G. External SDKs and APIs

One row per SDK in the plan (Rule 8). Packages and install steps: [blood-catalog.md](blood-catalog.md).

```
IF RockITFuel/blood-libs or a standalone RockITFuel Blood repo covers the calls used here
  -> add it as a pinned package (blood-catalog.md)
ELSE IF BloodBank or an open-source Blood repository has one
  IF licence, tests and maintenance are good -> use it; fork and pin when it needs a change
  ELSE -> next step
ELSE -> Blood `service` with only the calls used + minimal native client + capture layer
```

| IF | THEN |
| --- | --- |
| It is plain HTTP with a key | A native client; copy timeout, retry, idempotency and error mapping |
| It signs requests or verifies webhooks | Port the signature first, against the provider's published test vectors |
| It has a large native or JS-only core (headless browser, ML runtime) | Keep it as a small separate service behind the port |
| It runs customer-written JavaScript | The existing JS sandbox library; never a home-made evaluator |
| It is only used by a job | It moves with that job (block H) |

### H. Jobs, cron and sync

Make one row for **every** hit, jobs outside the code included (platform cron, CI schedules, database cron).

```
IF the job is needed to answer a request of the domain being ported right away
  -> durable, together with that domain
ELSE IF the HTTP API is not fully migrated -> side-by-side
ELSE -> durable
```

| IF | THEN |
| --- | --- |
| Class is `side-by-side` | Name its tables; Blood writes them in the same format. TypeScript is the only runner |
| Class is `durable` | Fill in idempotency key, lease and scheduled timeout; test a crash between any two steps |
| The API enqueues it, and the queue lives in Postgres | Blood inserts the same row, in the same transaction as the write |
| The API enqueues it, and the queue lives elsewhere (Redis, a hosted queue) | An outbox table in Postgres; a small TypeScript relay forwards it during phase 1 |
| It syncs with an external system | Keep its cursor in Postgres, move it with the job, and never run two writers |
| It is a timer inside the API process | Move it out of the process first; two backends would both run it |
| Nobody can tell what it does | `ASK`; it stays unclassified and the check stays red |

### I. Realtime and streaming

| IF | THEN |
| --- | --- |
| Updates follow database writes | Postgres `NOTIFY` or the live-stream adapter, inside the transaction. Send an id, not the row: payloads are limited to 8000 bytes |
| Updates go through Redis or another bus | Both backends publish the same message until the last domain is flipped |
| The answer is a stream (SSE, AI tokens) | The shared stream adapter; test order, disconnect, and an error halfway |
| WebSockets in both directions | The same adapter with an upgrade. Leave the socket in TypeScript until its domains are flipped |
| The client only polls | It is a normal read |
| Permission can change while a stream is open | Check again per event or on a timer, just as TypeScript does |

### J. Files, PDF and Excel

| IF | THEN |
| --- | --- |
| The upload goes through the API | Streaming multipart with the same size and type limits |
| The client uploads to the object store | Presigned URLs with the same expiry, key format and access check |
| It makes a PDF or a spreadsheet | The shared native library; compare text, cells and page count |
| The library misses a feature in use | Extend the shared package, never a copy in this repository |
| It parses files from users | Limits on size, entries and depth; test with broken files |

### K. Determinism

Nothing here is optional (Rule 12).

| IF | THEN |
| --- | --- |
| Raw `Date.now()` or `new Date()` | Inject a `Clock` in TypeScript, before the pin |
| `now()` or a default in SQL | Pass the time as a parameter, or name it as a normalization |
| `useOracleClock` is missing in the installed `@tanstack/oracles` | Upgrade; 0.0.7 does not have it, 0.0.11 does |
| UUIDs, tokens or sequences in answers | Server-issued, then normalized by order of first appearance |
| The client may send its own id | Generate it in the history, so both backends get the same one |
| Email, SMS, webhook or push | A capture adapter in both backends; compare recipient, payload, count and order |
| Order is not fixed (`SELECT` without `ORDER BY`) | Add a tie-breaker in TypeScript, or compare as a set and name it |
| A cache changes answers | Turn it off in the oracle, and test it apart |

### L. Cut-over

| IF | THEN |
| --- | --- |
| A reverse proxy exists | Add routing per domain, with a flag |
| There is none | Put one in front with 100% TypeScript first, and let that run before the first flip |
| The procedure reads | Shadow it, with a sample rate that the database can carry |
| The procedure writes, or a read has a side effect | Never shadow; the oracle is its proof |
| Shadow shows a difference | A newer TypeScript commit explains it: name it, and it closes with `pin..main`. Otherwise it is a bug: back to exactness |
| `pin..main` is applied and verified | Shadow again, then flip this one domain |
| Errors or latency rise after the flip | Roll back in the proxy first, investigate second |
| A schema change would break TypeScript | Wait until the rollback of every domain on that table is retired |

### M. Frontend types

The frontend is never ported (Rule 15).

| IF | THEN |
| --- | --- |
| The frontend infers types from the TypeScript router | Wire `blood-ts-mapper` per flipped domain, before that router is deleted |
| The checker is older than TypeScript 7.1 | Upgrade it first; content mappers do not exist before 7.1 |
| The mapper refuses a type | Fix the Blood contract; never cast it away in the frontend |
| A field is `u64` or `i64` | It becomes `bigint` in TypeScript: check that the wire and the callers accept it |
| The client is not in TypeScript (mobile, partner) | Keep its published contract equal, and test it apart |

### N. Schema ownership (day 2)

| IF | THEN |
| --- | --- |
| Any domain still runs on TypeScript | TypeScript keeps the migrations; Blood ships none |
| All domains are flipped and their rollbacks retired | Baseline from the live schema, then plain `.sql` files only; remove the ORM tooling (Rule 16) |
| The baseline differs from production | Stop; explain every difference before the ownership moves |
| A migration breaks the running version | Split it: expand, deploy, backfill, contract |
| A query changes, or a column does | Run `reylo_blood` against the migrated scratch database |

### O. Module state

| IF | THEN |
| --- | --- |
| A constant table that nobody mutates | Keep it as a constant |
| A cache that only saves time | Leave it out first; add a cache port when a measurement asks for it |
| A cache or counter that changes answers (rate limit, lockout, dedupe) | A shared store that both backends use |
| `AsyncLocalStorage` (user, tenant, trace) | An explicit request context; tenant and user come from the `Permit` |
| A connection pool or client singleton | Made once in `main`, and passed in as a service |

### P. Operations

| IF | THEN |
| --- | --- |
| TypeScript sends traces, errors or metrics | `observability` with the same service names, so that dashboards and alerts keep working |
| Errors can hold secrets or personal data | Scrub before sending, and test it with a planted secret |
| The platform checks health | Liveness and readiness apart; readiness goes off first on a stop signal |
| Requests or streams are open at shutdown | Drain with a deadline shorter than the platform's kill timeout |

### Q. Parallel work

| IF | THEN |
| --- | --- |
| The foundation or the pilot is not done | One agent; do not fan out yet |
| Several domains are independent | One agent and one worktree per domain |
| Two domains need the same shared file | One owner makes that change first; the others build on it |
| A generated file conflicts | Take either side and generate it again |
| A deploy is next | Linux build and smoke test in Docker, on the production architecture |

## Adapter config

`ts-to-blood.config.ts` in the root of the target repository. It holds everything specific to this codebase. **IF** `help` does not mention a config, **THEN** still write this file as the record of the decisions, and set the same values by hand in `source.json` and the flags, **ELSE** let the tool read it. Take exact field names from the installed version when it ships a type.

```ts
export default {
  source: { root: "<backend folder>", shared: ["<shared package>"], pin: "<commit>" },

  // (a) Router and procedure discovery
  discover: async () => [
    // { name, domain, kind: "read" | "write", input, output, handler: "file.ts:42" }
  ],

  // (b) PermissionGuard shape
  guard: {
    name: "TenantGuard", // or "RoleGuard"
    permit: { tenant: "TenantId", site: "SiteId", record: "RecordId" },
    refusals: ["UNAUTHORIZED", "FORBIDDEN", "NOT_FOUND"], // in the order TypeScript checks them
  },

  // (c) Style and types for the generated Blood
  output: { style: "<style>", types: "<types.blood>", namespace: "<app>" },

  // (d) SDK -> Blood port registry; `source` is the step of the Rule 8 ladder
  ports: {
    "<npm package>": { service: "Mailer", source: "internal", package: "<blood package>" },
    // source: "internal" | "bloodbank" | "fork" | "native-client"
  },

  // (e) Background job and realtime boundaries
  jobs: {
    "src/jobs/reminders.ts": { kind: "cron", class: "side-by-side", tables: ["reminders"] },
    "src/jobs/invoice.ts": {
      kind: "consumer",
      class: "durable",
      idempotencyKey: "invoice_id",
      lease: "60s",
      timeout: "10m",
    },
  },
  realtime: {
    "src/live/orders.ts": { via: "notify", channel: "orders" },
    "src/chat/stream.ts": { via: "stream-adapter" },
  },
};
```

Keep secrets out of it: names of environment variables only.

## Migration plan template

Save it as `migration-plan.md` in the target repository, or where the user keeps plans. Fill in every field; write `none (checked with: <command>)` instead of leaving one empty.

Order the domains like this:

1. Shared foundation: wire codec, session check, policy engine, guard, clock, capture adapters.
2. A small pilot domain with reads, writes and a permission check, and without jobs or rare SDKs.
3. Domains that others depend on, before the domains that use them.
4. Then the least risk first: few open branches, few SDKs, little change in `git log`.
5. Last: auth routes, sockets, money, and domains that change every day.

```markdown
# Migration plan: <repository> to Blood

Pin: <commit, or "after cleanup"> | TypeScript tests: <passed>/<total> | Blood: <version>
Tool commands present: <from help> | Done by hand: <list>

## Stack
| Part | Found | Evidence (file:line) | Branch chosen |
| --- | --- | --- | --- |
| Router | | | B: |
| Schema library | | | C: |
| Database, driver, ORM | | | D: |
| Auth and permissions | | | E: |
| Realtime | | | I: |
| Files | | | J: |
| Proxy and hosting | | | L: |
| Frontend types | | | M: |
| Schema ownership | | | N: |
| Module state | | | O: |
| Telemetry, health, shutdown | | | P: |

## Counts
Procedures: <n> (reads <n>, writes <n>) | Domains: <n> | SQL call sites: <n>
Raw clock/random/env sites: <n> | Jobs: <n> | SDKs: <n>

## Open questions for the user
| # | Question | Evidence | Blocks | Answer |
| --- | --- | --- | --- | --- |

## SDK registry
| SDK | Calls used | Ladder step | Blood package or service | Capture layer |
| --- | --- | --- | --- | --- |

## Jobs (every row needs a class)
| File | Trigger | Tables | Class: side-by-side or durable | Idempotency key | Lease | Timeout |
| --- | --- | --- | --- | --- | --- | --- |

## Normalizations allowed in the oracle
| Field | Why it cannot be equal |
| --- | --- |

## TypeScript cleanup before the pin
| Finding | File:line | Change | Merged |
| --- | --- | --- | --- |

## Domains, in order
| # | Domain | Procedures | Needs first | SDKs | Jobs | Risk | Step (1-8) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | Shared foundation | - | - | | | | |
| 1 | <pilot> | | 0 | | | | |

## Per domain: <name>
- [ ] 1. Cleanup merged, tests green
- [ ] 2. Pinned at <commit>
- [ ] 3. Translated: <n>/<total> by the tool, <n> by hand, 0 `todo(...)` left
- [ ] 4. Exact: tables <n>/<n>, oracle 0 differences, planted faults <n>/<n> found
- [ ] 5. Polished, oracle 0 differences again
- [ ] 6. Shadow reads: <n> requests, 0 unexplained differences
- [ ] 7. TypeScript frozen, pin..main applied, verified at <commit>
- [ ] 8. Rollback tried, traffic flipped on <date>
```

## Step 4: Execute

1. Check the plan: every block A-Q has a branch, every job a class, every SDK a ladder step. Show the user the open questions and the domain order.
2. **IF** a question blocks the foundation or the pilot, **THEN** wait for that answer, **ELSE** start.
3. Take the domains in order through steps 1-8 of `SKILL.md`. Update the plan after each step, so that another agent can continue from the file alone.
4. **IF** the pilot shows that a decision was wrong, **THEN** change the plan and the adapter before domain 2.
5. **IF** all domains are flipped, **THEN** port the `side-by-side` jobs, retire the rollbacks, move ownership of the schema migrations (block N), check that the frontend takes its types from Blood (block M), and ask the user before removing the TypeScript.

## Fallback gate

For Rules 9 and 12 when the installed CLI does not have these checks. Run it from the root of the target repository, locally and in CI. It exits 1 on a job file without a class in the plan, and on a raw clock.

```sh
SRC="src"; PLAN="migration-plan.md"; bad=0   # SRC: folders, separated by spaces
[ -f "$PLAN" ] || { echo "PLAN_MISSING $PLAN"; exit 1; }
command -v rg >/dev/null || { echo "RG_MISSING"; exit 1; }
JOBS='cron|setInterval\(|pg-boss|bullmq|graphile-worker|inngest|\.(enqueue|schedule|process|work)\(|new (Queue|Worker)\('
for f in $(rg -l -i "$JOBS" $(echo $SRC) -g '*.ts' -g '!*.test.ts'); do
  grep -F "| $f |" "$PLAN" | grep -qE '\| (side-by-side|durable|not-a-job) \|' || { echo "JOB_UNCLASSIFIED $f"; bad=1; }
done
rg -n 'Date\.now\(|new Date\(\)' $(echo $SRC) -g '*.ts' -g '!*.test.ts' -g '!**/clock.ts' | sed 's/^/CLOCK_RAW /' | grep . && bad=1
exit $bad
```

- `clock.ts` is the one file that may read the real clock. Change that name to the repository's own.
- `not-a-job` is for a false hit only, with the reason in the same row.
- It finds files by pattern, so it misses jobs outside the code and queues with other names. Add the repository's own names to `JOBS`, and list platform cron by hand.
- Report it as "fallback gate", not as the CLI check.
