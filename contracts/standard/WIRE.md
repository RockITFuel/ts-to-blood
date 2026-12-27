# The wire of oRPC, for a transport in Blood

What an oRPC client sends and reads, for building a server transport in Blood. Two wires: **1.17.3** and **2** (2.0.0-beta.48).

Everything here was recorded: the public client talks to the public server, and `fetch` between them writes the bytes down. Each example is a line of `wire-fixtures/<wire>.gen.json`, and `tests/wire.test.ts` fails when it is not.

## First: which version

`node -p "require('@orpc/client/package.json').version"` in the app. Client and server have to be of one version. **Three of the differences give no error:** a date stays a text, a `Set` stays a list, and a failed call gets another `data` than it was sent.

|                                  | 1.17.3                           | 2                                     |
| -------------------------------- | -------------------------------- | ------------------------------------- |
| Kind of a mark                   | a number                         | a name                                |
| `status` in the body of an error | has to be there                  | may not be there                      |
| Status of a code of the app      | 500                              | 400                                   |
| No value                         | `{}`                             | an empty body, without a content type |
| Batch: header                    | `x-orpc-batch`                   | `orpc-batch`                          |
| Batch: a request                 | `{ body, headers, method, url }` | `{ id, kind, json }`                  |
| Batch: a streamed answer         | events                           | frames with their length in front     |
| Live: a value                    | `event: message`                 | no `event` line                       |
| Live: the end                    | `event: done`                    | `event: close`                        |

## A call

`POST <prefix>/<name>/<name>`, each name through `encodeURIComponent`, as many as the router is deep. The body is `{ "json": <input>, "meta": <marks> }`, as `application/json`. `meta` is left out when it is empty. An answer has the same form, with status 200.

```1.17.3
{"json":{"at":"2026-01-02T03:04:05.678Z"},"meta":[[1,"at"]]}
```

```2
{"json":{"at":"2026-01-02T03:04:05.678Z"},"meta":[["date","at"]]}
```

- **No value** is `{}` in 1.17.3. In 2 the body is empty and there is no `content-type`. Both servers read both.
- **A key with `undefined`** is left out, without a mark.
- **Other keys** beside `json` and `meta` are passed over, and so is an empty `meta`.
- **A body that is no JSON** is a 400 with the sentence `Malformed request. Ensure the request body is properly formatted and the 'Content-Type' header is set correctly.`
- **GET** has the same envelope in `?data=`. 1.17.3 answers it only for a procedure that was declared with GET, else 405 `METHOD_NOT_SUPPORTED`. 2 answers none, unless the server has `allowMethods`; without that the path is not found.

Source: 1.17.3 `client/dist/shared/client.DKAFnQiU.mjs:297` (request), `server/dist/shared/server.QyKESZ4A.mjs:118` (answer), `server/dist/shared/server.TEVCLCFC.mjs:4` (GET). 2 `client/dist/adapters/standard/rpc-link-codec.mjs`, `server/dist/adapters/standard/rpc-handler-codec.mjs:36`, `rpc-matcher.mjs` (`RPC_DEFAULT_ALLOW_METHODS`).

## The marks

A mark is `[kind, ...path]`: from the top of `json`, a text for a key and a number for a place in a list. `[1]` is the answer itself.

| Value                 | In `json`                          | 1.17.3    | 2                  |
| --------------------- | ---------------------------------- | --------- | ------------------ |
| `bigint`              | text of digits                     | `0`       | `"bigint"`         |
| `Date`                | `toISOString()`, three decimals    | `1`       | `"date"`           |
| `Date` without a time | `null`                             | `1`       | `"date"`           |
| `NaN`                 | `null`                             | `2`       | `"nan"`            |
| `undefined` in a list | `null`                             | `3`       | `"undefined"`      |
| `URL`                 | text                               | `4`       | `"url"`            |
| `RegExp`              | `/a+/gi`                           | `5`       | none: sent as `{}` |
| `Set`                 | list                               | `6`       | `"set"`            |
| `Map`                 | list of pairs                      | `7`       | `"map"`            |
| `Infinity`            | `"Infinity"`, and `null` in 1.17.3 | none      | `"infinity"`       |

**The order:** in the order of the values, and what is inside a `Set` or a `Map` before the `Set` or `Map` itself. The client goes through the list from the front, and cannot walk into a `Set`.

```1.17.3
"meta":[[1,"all",0],[6,"all"],[1,"by",0,1],[7,"by"]]
```

```2
"meta":[["date","all",0],["set","all"],["date","by",0,1],["map","by"]]
```

In an input:

- **A kind that is not known** is passed over by the server and by the client. The value stays what it is in `json`, and nobody gets an error.
- **A mark that points at nothing, or at a value that is not written as its kind,** makes the whole request malformed: 400.

Source: 1.17.3 `client/dist/shared/client.DKAFnQiU.mjs:80` (the numbers), `:98`. 2 `client/dist/rpc-json-serializer.mjs:20` (the names), `:189`.

## Errors

The HTTP status, and the error as `json`, with marks for its `data`.

```1.17.3
{"json":{"defined":false,"code":"CONFLICT","status":409,"message":"Late","data":{"since":"2026-01-02T03:04:05.678Z"}},"meta":[[1,"data","since"]]}
```

```2
{"json":{"defined":false,"code":"CONFLICT","message":"Late","data":{"since":"2026-01-02T03:04:05.678Z"}},"meta":[["date","data","since"]]}
```

- **`defined`** is true only for an error that the contract declares.
- **`data`** is left out when there is none. No other key may be there: with one the client does not know it as an error.
- **`status` decides whether the client knows the error.** What each client makes of the wrong form:

| Client | Gets                      | Makes                                                                                                 |
| ------ | ------------------------- | ----------------------------------------------------------------------------------------------------- |
| 1.17.3 | an error without `status` | an `ORPCError` with the code of the HTTP status, its standard message, and the whole answer as `data` |
| 2      | an error with `status`    | a `MalformedResponseError`                                                                            |

- **An input that does not fit** is 400 `BAD_REQUEST`, `Input validation failed`, with `data.issues`: `message` and `path` in the words of the schema library.
- **An error of the program** is 500 `INTERNAL_SERVER_ERROR` and says nothing else. The message is `Internal server error` in 1.17.3 and `Internal Server Error` in 2.
- **The status of a code:** the known codes have the same one in both; 2 knows four more (`PAYMENT_REQUIRED` 402, `GONE` 410, `LENGTH_REQUIRED` 411, `PRECONDITION_REQUIRED` 428). For any other code 1.17.3 sends 500 and 2 sends 400, unless the app gives one: in the error itself (1.17.3), or in `errorStatusMap` of the server (2).

Source: 1.17.3 `client/dist/shared/client.MaUFLpTA.mjs:25` (codes), `:133` (form), `:176` (what the client takes). 2 `client/dist/error.mjs:3`, `:52`, `client/dist/error-utils.mjs:10`, `server/dist/constants.mjs:2`.

## Batches

A client with the batch plugin puts calls of one moment in one `POST`, by default to `<path of the first call>/__batch__`; most apps set `/rpc/__batch__`. The answer has status 207. At most 10 calls by default; more is a 413.

**1.17.3** asks with `x-orpc-batch: streaming` (its default) or `buffered`. `method` is left out when it is that of the batch, and `headers` when there are none of its own. The headers of the batch count for each call.

```1.17.3
[{"body":{"json":"date"},"url":"http://app.test/rpc/give"},{"body":{},"url":"http://app.test/rpc/fails/known"},{"body":{"json":{"n":1}},"url":"http://app.test/rpc/echo"}]
```

`index` says which call an answer is for. Buffered is one list; streaming is an event for each answer, as soon as it is there, and no `done` at the end:

```1.17.3
[{"index":0,"status":200,"body":{"json":{"at":"2026-01-02T03:04:05.678Z"},"meta":[[1,"at"]]}},{"index":1,"status":404,"body":{"json":{"defined":false,"code":"NOT_FOUND","status":404,"message":"Not there"}}},{"index":2,"status":200,"body":{"json":{"n":1}}}]
```

**2** asks with `orpc-batch: buffered` (its default) or `streaming`. The method is left out when it is POST, and the status of an answer when it is 200.

```2
[{"id":"1","kind":"request","json":{"url":"/rpc/give","body":{"json":"date"}}},{"id":"2","kind":"request","json":{"url":"/rpc/fails/known"}},{"id":"3","kind":"request","json":{"url":"/rpc/echo","body":{"json":{"n":1}}}}]
```

The answers stand in the order in which they are ready:

```2
[{"id":"1","kind":"response","json":{"body":{"json":{"at":"2026-01-02T03:04:05.678Z"},"meta":[["date","at"]]}}},{"id":"3","kind":"response","json":{"body":{"json":{"n":1}}}},{"id":"2","kind":"response","json":{"status":404,"body":{"json":{"defined":false,"code":"NOT_FOUND","message":"Not there"}}}}]
```

Streaming in 2 is `application/vnd.orpc.batch` with the header `standard-server: octet-stream`: for each answer four bytes with its length (big-endian), and then the same JSON. A length of 0 is a sign of life, every 15 seconds. In the fixture this is `answerBase64`.

Source: 1.17.3 `client/dist/plugins/index.mjs:6`, `server/dist/plugins/index.mjs:9`, `standard-server/dist/batch/index.mjs:26`, `:64`. 2 `client/dist/plugins/batch.mjs:5`, `server/dist/plugins/batch.mjs:7`, `:9`, `:124`.

## Live answers

A handler that gives values one after the other answers with `text/event-stream`, status 200. It begins with an empty comment (`: `), and each value has its own envelope with its own marks.

1.17.3:

```1.17.3
event: message
data: {"json":{"n":1,"at":"2026-01-02T03:04:05.678Z"},"meta":[[1,"at"]]}
event: done
data: {}
```

2:

```2
data: {"json":{"n":1,"at":"2026-01-02T03:04:05.678Z"},"meta":[["date","at"]]}
event: close
```

- **The end** can carry a value, in an envelope too.
- **An error on the way** is `event: error` with the error as above; the status was 200 already.
- **`id:` and `retry:`** come before `data:`, when the handler gives them. A client that comes back sends the last `id` as the header `last-event-id`.
- **A sign of life** is an empty comment: every 5 seconds in 1.17.3, every 15 in 2.

Source: 1.17.3 `standard-server-fetch/dist/index.mjs:77`, `:111`. 2 `@standard-server/fetch/dist/index.mjs:28`, `:44`, `:102`.

## The fixtures

`wire-fixtures/orpc-1.17.3.gen.json` and `orpc-2.0.0-beta.48.gen.json`: a list of recorded request/response cases (`body`, `status`, `answer`) for verifying any Blood oRPC transport (`RockITFuel/blood-libs` `orpc` package).

| Key                                        | What                                                                                         |
| ------------------------------------------ | -------------------------------------------------------------------------------------------- |
| `name`                                     | `answer:`, `input:`, `error:`, `live:`, `batch:`, `GET:`, `body:` or `reads:`, and which one |
| `method`, `path`, `requestHeaders`, `body` | What the client sent. `body:` cases were written by hand and have only path and body         |
| `status`, `headers`, `answer`              | What the server gave. `answerBase64` in place of `answer` when it is no text                 |
| `read`                                     | What the client made of it: `{ "Date": … }`, `{ "bigint": … }`, `{ "thrown": … }`            |

- **A transport in Blood** passes when it gives `status` and `answer`, byte for byte, for the same request. The handlers are in `wire-fixtures/cases.mjs`, in a few lines each.
- **`reads:` cases** are answers in the form of another version, with what the client makes of them.

## Not in here

- **Files:** a `File` or `Blob` goes as `multipart/form-data`, with `json`, `meta` and `maps` under `data`. The boundary is another one each time, so there is no fixture.
- **WebSockets and message ports,** compression, and the OpenAPI handler, which sends no marks at all.
- **Order in a streamed batch:** it is that of these handlers, which answer at once. A test should compare by `index` or `id`.
- **Custom kinds and plugins:** apps can extend serialization via `customJsonSerializers` (1.17.3), `handlers` of `RPCSerializer` (2), and `plugins`.
