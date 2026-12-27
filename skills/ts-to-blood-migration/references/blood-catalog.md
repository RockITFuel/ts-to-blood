# Catalog of reusable Blood libraries

Look here before you write a library or a client. "Rule N" points at `SKILL.md`.

## Contents

- [Lookup ladder](#lookup-ladder)
- [Central monorepo](#central-monorepo): [add a package](#add-a-package), [packages](#packages), [access](#access)
- [Standalone repositories](#standalone-repositories)
- [Reference patterns](#reference-patterns)

## Lookup ladder

Take the first step that gives an answer, and record it in the adapter's SDK registry (Rule 8):

1. **Our own:** `RockITFuel/blood-libs` and the standalone `RockITFuel` Blood repositories below. Also look at Blood's first-party packages (`pg`, `http`, `csv`, `zip`, `xml`, `pdf`, `jwt` and more): `blood guide packages`.
2. **Open source:** [Blood Bank](https://bloodbank.console.so/) and other public Blood repositories. Check licence, tests and maintenance. Fork when it needs a change, and pin a tag or commit.
3. **A thin port:** a Blood `service` with only the calls this codebase makes, a minimal native client as its live layer, and a capture layer for tests.

A missing feature in a step 1 library goes into that library, never into a copy.

## Central monorepo

[`RockITFuel/blood-libs`](https://github.com/RockITFuel/blood-libs), tag `v0.4.0` (Blood 0.0.25; use `v0.2.0` for repos still pinned to Blood 0.0.22).

**Check the tag first.** Its own README and tag win over this list:

```sh
gh api repos/RockITFuel/blood-libs/git/refs/tags --jq '.[].ref'
gh api 'repos/RockITFuel/blood-libs/git/trees/v0.4.0?recursive=1' --jq '.tree[].path' | grep package.blood
```

A 404 means that the repository is private to this account, or not published yet. Run `gh auth login` and `gh auth setup-git` for a private one. Still a 404: go to step 2 of the ladder, and say so in the plan.

### Add a package

1. Put the dependency in `package.blood`:

   ```blood
   Package {
       name: "app"
       deps: [
           Dep { name: "xlsx", source: .Git { url: "https://github.com/RockITFuel/blood-libs", tag: "v0.4.0", path: "xlsx" } }
           Dep { name: "pdf.write", source: .Git { url: "https://github.com/RockITFuel/blood-libs", tag: "v0.4.0", path: "pdf_write" } }
       ]
   }
   ```

2. Resolve, lock and check:

   ```sh
   blood pkg update
   blood check
   ```

3. Commit `package.lock`.

Or let Blood write the line:

```sh
blood pkg add https://github.com/RockITFuel/blood-libs --tag v0.4.0 --path pdf_write --name pdf.write
```

- **`name` is the declared package name, `path` is the folder.** They differ for names with a dot, and Blood refuses an alias.
- **An external package gets no access by default.** `blood pkg add` prints the exact `caps`, `allow_ffi` and `Grant` lines that are missing, and changes nothing until they are there. Read them before you approve them.
- `grants` go in `workspace.blood`, or in `package.blood` when there is no workspace.
- To upgrade: change the `tag` on every `blood-libs` line together, then `blood pkg update`.

### Packages

| `path` | `name` | Use it for | Access |
| --- | --- | --- | --- |
| `pdf_object` | `pdf.object` | PDF objects, fonts and encodings, under the two below | none |
| `pdf_read` | `pdf.read` | Text with positions and drawings per page, with limits | none |
| `pdf_write` | `pdf.write` | New PDFs: text, lines, tables | none |
| `xlsx` | `xlsx` | Read and write Excel workbooks, with limits | none |
| `email_mime` | `email.mime` | Parse mail: addresses, dates, bodies, attachments | none |
| `html_sanitize` | `html_sanitize` | Make the HTML of a mail safe to show | none |
| `wire` | `wire` | JSON codecs that keep JavaScript's rules: missing or `null`, tagged and untagged unions, dates | none |
| `orpc` | `orpc` | oRPC 1.17.3 (`V1`) & 2 (`V2`) wire envelopes, `Date` meta marks, `ORPCError`, Zod 4 refusals | none |
| `orpc_session` | `orpc.session` | Read and verify HMAC-SHA256 signed session cookies (no `Set-Cookie` yet) | I |
| `s3` | `s3` | Put, get, delete and presigned URLs on S3-compatible storage | A |
| `llm_client` | `llm_client` | Streamed Anthropic and OpenAI answers, with tool calls | B |
| `os_crypto` | `os.crypto` | OpenSSL: SHA-256, HMAC, AES-256-GCM, random bytes | C |
| `credential_crypto` | `credential.crypto` | Sealed stored credentials, bound to their row, with key rotation | D |
| `durable` | `durable` | Durable workflow engine: plan, lease, fence, scheduled timeout | none |
| `durable_flow` | `durable.flow` | Generic workflow types and steps shared under `durable` | none |
| `durable_pg` | `durable.pg` | Its Postgres store | E |
| `durable_worker` | `durable.worker` | Its worker: lanes, time limits, drain | none |
| `durable_samples` | `sample.flows` | Reference workflow examples and engine tests | none |
| `net_deadline` | `net.deadline` | Socket/network deadline helper shared under `streaming` | `.Clock, .Net` |
| `streaming` | `streaming` | Large Postgres exports and multipart uploads, chunk by chunk | F |
| `web_push` | `web_push` | Web Push payload encryption (RFC 8291/8188) and VAPID (RFC 8292) | `allow_ffi` (OpenSSL) |
| `observability` | `observability` | OpenTelemetry metrics and `v1/traces` nested spans, Sentry, secret scrubbing, `/healthz`, `/readyz`, drain | G |
| `reylo_blood` | `reylo_blood` | SQL verification against your migrations; also [standalone](#standalone-repositories) | H |

**There is no `migrations` package in the sources of `v0.1.0`.** For Rule 16, use plain ordered `.sql` files with a small runner: one transaction per file, a table of applied names with a content hash, and an advisory lock. Look at the tag first, in case a later one has it.

Blood's own `std.crypto`, `tls` and `jwt` are unaudited, and its guide advises against production use. Prefer `os.crypto` for signatures and encryption, and terminate TLS in the proxy.

### Access

Add this to the `Dep` line, and the `Grant` lines to `grants`. Taken from the output of Blood 0.0.22; when `blood pkg add` prints something else, follow that.

```blood
// A: s3
caps: [.Clock], allow_ffi: true
Grant { via: ["s3", "os.crypto"], allow_ffi: true }

// B: llm_client
caps: [.Clock], allow_ffi: true

// C: os.crypto
allow_ffi: true

// D: credential.crypto
Grant { via: ["credential.crypto", "os.crypto"], allow_ffi: true }

// E: durable.pg
caps: [.Clock, .Fs, .Net, .Random]
Grant { via: ["durable.pg", "pg"], caps: [.Clock, .Fs, .Net, .Random] }
Grant { via: ["durable.pg", "sql"], caps: [.Clock] }
Grant { via: ["durable.pg", "sql.pg"], caps: [.Clock, .Fs, .Net, .Random] }
Grant { via: ["durable.pg", "pg", "tls"], caps: [.Fs] }
Grant { via: ["durable.pg", "pg", "tls.io"], caps: [.Fs, .Net] }

// F: streaming
Grant { via: ["streaming", "net.deadline"], caps: [.Clock, .Net] }
Grant { via: ["streaming", "pg"], caps: [.Clock, .Fs, .Net, .Random] }
Grant { via: ["streaming", "pg", "tls"], caps: [.Fs] }
Grant { via: ["streaming", "pg", "tls.io"], caps: [.Fs, .Net] }

// G: observability
Grant { via: ["observability", "http"], caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler] }
Grant { via: ["observability", "http", "schedule"], caps: [.Clock] }
Grant { via: ["observability", "http", "tls"], caps: [.Fs] }
Grant { via: ["observability", "http", "tls.io"], caps: [.Fs, .Net] }

// H: reylo_blood
caps: [.Clock, .Fs, .Net, .Random]
Grant { via: ["reylo_blood", "pg"], caps: [.Clock, .Fs, .Net, .Random] }
Grant { via: ["reylo_blood", "sql"], caps: [.Clock] }
Grant { via: ["reylo_blood", "pg", "tls"], caps: [.Fs] }
Grant { via: ["reylo_blood", "pg", "tls.io"], caps: [.Fs, .Net] }

// I: orpc.session (drop the Grant if os.crypto is already in your own deps)
allow_ffi: true
Grant { via: ["orpc.session", "os.crypto"], allow_ffi: true }
```

`allow_ffi` packages link system libraries: libcurl for `s3` and `llm_client`, OpenSSL's libcrypto for `os.crypto`. Install them in the Linux image too (Rule 19).

## Standalone repositories

All three are public and MIT.

| Repository | Use it for | Add it |
| --- | --- | --- |
| [`RockITFuel/bloodjs`](https://github.com/RockITFuel/bloodjs) | Run customer or model-written JavaScript in a sandbox with step and memory limits, that can pause and resume | `blood pkg add github:RockITFuel/bloodjs@v0.5.1 --caps Clock,Env,Fs,Random,Stdio` |
| [`RockITFuel/blood-ts-mapper`](https://github.com/RockITFuel/blood-ts-mapper) | Give the TypeScript frontend its types from `.blood`, without codegen (Rule 15) | See below |
| [`RockITFuel/reylo-blood`](https://github.com/RockITFuel/reylo-blood) | Check types, nullability and row count of each query against real Postgres and your migrations (Rule 16) | `blood pkg add github:RockITFuel/reylo-blood@v0.1.0 --name reylo_blood --caps Clock,Fs,Net,Random`, plus the grants of H |

Take `reylo_blood` from one place: the monorepo or its own repository, not both.

### blood-ts-mapper

A TypeScript 7.1 content mapper. It is not on npm: build it from the tag (`v0.2.0`) and follow its README.

```jsonc
// tsconfig.json of the frontend
"contentMappers": [
  { "package": "blood-content-mapper", "extensions": [".blood"], "options": { "packages": ["../server"] } }
]
```

- Check with `tsc --runExternalCode`. That flag runs the mapper with your rights, so never pass it in a job that checks untrusted branches and holds secrets.
- The bundler needs its plugin too: `bloodVite()` or `bloodBun` from `blood-content-mapper/plugin`.
- The client it gives is an Effect client, and `u64` and `i64` become `bigint`. Plan both in the frontend before the flip.
- Prove it: rename a field in Blood, and see the frontend typecheck fail.

## Reference patterns

Not packages: they depend on the app's own tables and rules. Search the Blood backends you can reach for one to copy from, and build it to these rules.

| Pattern | Build it like this | Prove |
| --- | --- | --- |
| **Auth session bridge** (BetterAuth, OAuth, cookies) | TypeScript keeps login, OAuth and MFA. Blood reads the same session table, and checks the cookie's signature, expiry and revocation | A session from either side works in both; tampered, expired and revoked ones fail (Rule 14) |
| **Webhooks** | Read the raw body with a size limit, HMAC with `os.crypto`, constant-time compare, timestamp window, store the event id, then parse | Provider test vectors, one changed byte, a replay |
| **Live streams over Postgres `NOTIFY`** | Notify in the transaction of the write, with an id and not the row (under 8000 bytes). One listening connection per process fans out; a reconnect reads a fresh snapshot | A rollback sends nothing; a missed notification is caught up; access is checked per event |
| **Strangler fig dual run** | The proxy routes per domain by a flag, shadows reads only, and logs differences without personal data | The switch back works, and a write never runs twice (Rule 13) |
| **Web push** | Look for `web_push` in the monorepo tag first. Payload encryption (RFC 8291, 8188) and VAPID (RFC 8292) on OpenSSL, sent by a durable workflow. Remove a subscription on 404 or 410 | The RFC's test vectors; a retry sends no second push |
| **MCP server** | Tools come from the API's procedure list and run as the signed-in user, through the same guard | A tool refuses exactly what the API refuses |

## Open-source reference sources (MIT)

Not direct `.Git` dependencies (e.g. bundled with desktop/OS UI), but pure-Blood codecs you can cleanly extract with MIT attribution when a domain needs them:

| Repository | Pure-Blood parts worth extracting | Caveat |
| --- | --- | --- |
| [`saboorsarem/Blood-Office`](https://github.com/saboorsarem/Blood-Office) (MIT, `v0.5.0`) | `docx.blood` (`.docx` read/write, mail-merge, `<w:ins>`/`<w:del>` redline compare), `pptx.blood` (`.pptx` read/write), `xlsx.blood` + `formula.blood` (spreadsheet formula engine), `odf.blood` (`.odt`/`.ods`/`.odp` read), `mcp.blood` (MCP JSON-RPC stdio) | Whole repo links Windows Win32/D3D12 GUI (`ui.desktop`); extract only headless codec files into `blood-libs` with MIT notice. Still v0.5.0 (no byte-preserving DOCX round-trip or headers/footers yet). |
| [`vincentkoc/blood-anything`](https://github.com/vincentkoc/blood-anything) (MIT) | Multi-language pure-function porter (Python, JS/TS, Ruby, Go, Rust, C, Bash → Blood) with `plan`, `worth-it` profiler, `doctor --build --json` pre-flight check, and recorded `--from-tests` differential gating | Scalar-only (`i64`, `bool`, `str`; no SQL/RBAC/HTTP/structs/async). Use `ts-to-blood` for full TypeScript backends; keep this handy for standalone Python/Go/Rust/C/Bash helper ports or quick hot-path profiling. |
