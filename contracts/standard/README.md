# Standard JSON Schema Contract Extractor

Reads TypeScript input schemas and inferred handler return types as Blood wire types through Standard JSON Schema (`~standard.jsonSchema`, https://standardschema.dev).

**JSON Schema is not enough by itself.** It has no representation for custom function refinements, transforms, or dates. Schema libraries silently omit those when generating JSON Schema, which would make Blood accept values that TypeScript rejects. This module flags every omitted check as a structured finding.

```sh
bun cli.ts schema src/tags.ts:tags.list --source-file contracts/standard/tests/app/source.json
bun cli.ts schema src/tags.ts --source-file app/source.json --load drizzle-orm --out types.blood
```

Without a procedure/export name, it extracts every schema and procedure in the file. `--source` overrides the folder containing `tsconfig.json`. The target app is never booted: its files load in an isolated child process with no environment variables, and non-schema packages are stubbed unless explicitly passed via `--load`.

## Modules

| File                 | Role                                                                                                                                      |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `reader.ts`          | JSON Schema to Blood type planner; refuses unknown keywords instead of dropping them                                                      |
| `zod.ts`             | Zod 4 adapter: surfaces omitted checks/transforms under `x-not-said`                                                                      |
| `standard-schema.ts` | `readStandard(schema, side, …)` entrypoint; refuses libraries without an adapter                                                          |
| `findings.ts`        | Converts schema refusals and transport marks into structured `cli/check/format.ts` findings                                               |
| `returned.ts`        | Infers handler return types via the TypeScript type checker into JSON Schema                                                              |
| `marks.ts`           | Locates non-JSON wire values (`Date`, `Set`, `bigint`, `undefined`) that RPC transports mark in `meta`                                    |
| `wider.ts`           | Warns when a handler returns a value with more keys than its declared return type                                                         |
| `WIRE.md`            | Recorded wire specification for oRPC 1.17.3 and oRPC 2 with conformance fixtures                                                          |
| `load.ts`            | Loads a target file in isolation with package stubs                                                                                       |
| `command.ts`         | `cli.ts schema` subcommand                                                                                                                |
| `probe.ts`           | Differential prober comparing the TypeScript validator against the planned Blood type                                                     |
| `takes.ts`           | Evaluates planned Blood type codecs in JavaScript for probing                                                                             |

## Output without an explicit schema

When a procedure has no output schema, the return type is inferred from the TypeScript compiler after JSON/RPC serialization:

| In TypeScript                   | On the wire                      | Emitted Blood                                       |
| ------------------------------- | -------------------------------- | --------------------------------------------------- |
| `Date`                          | ISO 8601 string + mark           | `wire.Instant`                                      |
| `undefined` under a key         | key omitted                      | `wire.Optional`                                     |
| `undefined` in a list           | `null`                           | `wire.Nullable`                                     |
| `undefined` as the whole answer | empty body                       | error, unless handler returns `void`                |
| `bigint`                        | digit string + mark              | `ask` for transport mark                            |
| `Set`                           | array + mark                     | `Vec<T>`                                            |
| `any`, `unknown`                | arbitrary JSON                   | error                                               |
| Class, function, `Map`          | non-JSON                         | error                                               |

### oRPC `meta` marks across versions

|                                      | oRPC 1.17.3                           | oRPC 2.0.0-beta.48                           |
| ------------------------------------ | ------------------------------------- | -------------------------------------------- |
| Format                               | `[kind, ...path]`                     | `[kind, ...path]`                            |
| `bigint`, `Date`, `NaN`, `undefined` | `0`, `1`, `2`, `3`                    | `"bigint"`, `"date"`, `"nan"`, `"undefined"` |
| `URL`, `RegExp`, `Set`, `Map`        | `4`, `5`, `6`, `7`                    | `"url"`, omitted, `"set"`, `"map"`           |
| `Infinity`                           | omitted                               | `"infinity"`                                 |
| Error `status` field                 | required in body                      | omitted from body                            |

## Generated Blood output

`cli.ts schema <file>[:<name>] --source-file <source.json> --out types.blood` emits standalone Blood wire types that depend only on `std` and the `wire` package from `RockITFuel/blood-libs` (tested on Blood `0.0.25`).
