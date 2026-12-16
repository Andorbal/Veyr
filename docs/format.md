# The recording format, version 0

This is the reference for what providers send and what a recording on disk contains. For how to
write a provider, start with [providers.md](providers.md).

The format is version 0: it will change until Veyr has been used on more projects. The source of
truth is `packages/sdk/src/format.ts`; [schema/events.schema.json](../schema/events.schema.json) is
generated from it (`pnpm schema`), and a test fails when the two differ.

## Conventions

- Every message is one JSON object on one line, UTF-8.
- `type` names the event.
- `file` is a path relative to the repository root, with forward slashes. Absolute paths are refused.
- `t` is milliseconds since the Unix epoch. Fractions are allowed and useful.
- `id` values are strings, unique within one provider's connection. `parent` and `request` refer to
  an `id` from the same provider.
- Line ranges are lists whose items are a line number or an inclusive pair: `[3, [7, 12], 20]`.
- Fields not listed here are ignored.

## What a provider sends

Fields marked with `?` are optional.

### Connecting

| Event    | Fields                                                    | Notes                                                                                 |
| -------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `hello`  | `v`, `provider`, `process?`, `kind?`, `token?`            | First line. `v` is `0`. `kind`: `browser`, `server`, `runner`, `other` (the default). `token` comes from the collector address. |
| `marked` | `step`                                                    | The answer to `mark`. Echo its `step`.                                                |

### Scenarios and steps (a step source)

| Event            | Fields                                             | Notes                                                             |
| ---------------- | -------------------------------------------------- | ----------------------------------------------------------------- |
| `scenario.start` | `title`, `source?`, `t?`                           | Answered with `done`.                                             |
| `step.start`     | `title`, `keyword?`, `group?`, `source?`, `t?`     | No answer. Refused while another step is open.                    |
| `step.end`       | `status?`, `error?`, `t?`                          | `status: "failed"` marks a step that went wrong; `error` says why. Answered with `done` once every provider has reported. |
| `scenario.end`   | `status?`, `t?`                                    | `status` is free text; anything but `passed` is shown as a failure. Answered with `done`. |

`source` is `{ "file": "…", "line"?: n }`.

### What the code did (a recorder)

| Event         | Fields                                                              | Notes                                                                        |
| ------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `call`        | `id`, `parent?`, `indirect?`, `file`, `line`, `end?`, `name`, `count?`, `t` | One function call. `line` 0 means compiler-generated. `indirect`: nothing recorded called it directly. `count`: how many calls it stands for (default 1); the .NET recorder folds the same function called again from the same parent within a step into its first call, with what all of them called beneath it. |
| `request.in`  | `id`, `method`, `url`, `link?`, `t`                                 | This process received a request.                                             |
| `response`    | `request`, `status`, `t`                                            | This process answered the `request.in` with that `id`.                       |
| `request.out` | `id`, `parent?`, `method`, `url`, `link?`, `t`                      | This process sent a request. The same `link` on the receiver's `request.in` joins the two. |
| `source`      | `file`, `executable`                                                | Once per file: the lines that can run at all.                                |
| `lines`       | `file`, `ran`                                                       | The lines that ran since the last mark.                                      |

### What happened outside the code (anyone)

| Event      | Fields                                                               | Notes                                                                    |
| ---------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `effect`   | `kind`, `id?`, `parent?`, `title?`, `text?`, `show?`, `error?`, `t`  | A SQL statement, a message, a file write. `kind: "sql"` is drawn on the Database lifeline; any other kind gets a lifeline of its own. `error` marks one that went wrong and says why. |
| `rows`     | `table`, `op`, `before?`, `after?`                                   | One row added, changed or removed. `op`: `insert`, `update`, `delete`.   |
| `exchange` | `method`, `url`, `status`, `requestBody?`, `responseBody?`, `t`      | A request and its answer seen from outside, with bodies.                 |
| `frame`    | `file`, `caption?`, `url?`, `t`                                      | A picture of the screen. `file` is relative to the recording directory (`welcome.dir`); write the image there first. |

`show` is `{ "as": "text" | "json" | "table" | "diff" | "image", "value": … }`. See
[providers.md](providers.md#1-one-line-in-your-own-code) for what each takes.

## What the collector sends

| Message   | Fields             | Meaning                                                                                 |
| --------- | ------------------ | --------------------------------------------------------------------------------------- |
| `welcome` | `v`, `dir`, `root` | The answer to `hello`. `dir` is the recording directory; `root` is the repository root. |
| `mark`    | `step`             | Send what you hold and your counters, then `marked` with the same `step`.               |
| `done`    | `of`               | The answer to `scenario.start`, `step.end` or `scenario.end`: everyone has reported.    |

## Which step an event belongs to

Providers never say. The collector decides:

- When a step source sends `step.end`, the collector sends `mark` to every provider and waits for
  each `marked` (5 seconds at most).
- Everything a provider sent since its previous `marked` is filed under the step that is closing.
- The same happens at `scenario.start` and `scenario.end`, so what ran between steps (start-up,
  setup, teardown) is filed under the scenario but outside any step.

This is why a step source must wait for `done` before it lets the next step begin.

## A recording on disk

```
recording/
  meta.json         who took part, the scenarios and steps, and any problems
  recording.jsonl   every event, filed
  frames/           pictures named by `frame` events
```

`meta.json`:

```json
{
  "v": 0,
  "root": "/path/to/repo",
  "recordedAt": "2026-12-14T19:02:11.000Z",
  "providers": [{ "provider": "node", "process": "api", "kind": "server" }],
  "scenarios": [
    { "title": "A customer orders tea", "status": "passed", "steps": [{ "title": "GET /api/products" }] }
  ],
  "problems": []
}
```

Each line of `recording.jsonl` wraps one event:

```json
{ "p": 0, "s": 0, "k": 1, "e": { "type": "call", "id": "12", "file": "src/orders.ts", "line": 16, "name": "placeOrder", "t": 1765700000000.5 } }
```

| Field | Meaning                                                        |
| ----- | -------------------------------------------------------------- |
| `p`   | Index into `meta.providers`.                                   |
| `s`   | Scenario index, or `-1` for before the first scenario.         |
| `k`   | Step index within the scenario, or `-1` for outside any step.  |
| `e`   | The event, exactly as the provider sent it.                    |

`veyr build` turns a recording into the page. It is the only thing that reads git (for `--base`) and
the source files, so a recording can be rebuilt against another base without running anything
again.
