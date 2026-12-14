# Writing a provider

A provider tells Veyr something that happened while a scenario ran. Veyr ships with providers for
Node, for the browser (through Playwright) and for PostgreSQL rows. This guide is for everything
else: the queue your app built itself, a legacy service, a test runner Veyr does not know, a
language Veyr has no recorder for.

You do not have to change Veyr to add one. A provider is a program that connects to a local socket
and writes JSON, one object per line.

## Pick the smallest thing that works

| You want to show                                              | Write                                             | Size       |
| ------------------------------------------------------------- | ------------------------------------------------- | ---------- |
| Something your own code does (a queue send, a file write)     | [one `effect()` call](#1-one-line-in-your-own-code) in that code | 1 line     |
| Something outside your code (a folder, a log, another system) | [an observer](#2-an-observer-a-process-that-watches-something)   | ~20 lines  |
| Scenarios and steps from a runner Veyr does not know          | [a step source](#3-a-step-source)                                | ~30 lines  |
| Calls and lines from a runtime Veyr cannot record             | [a recorder](#4-a-recorder)                                      | a project  |

Whichever you write, check it with:

```bash
veyr provider check -- <the command that starts your provider>
```

## 1. One line in your own code

```ts
import { effect } from '@veyr/sdk';

export function publish(topic: string, message: unknown): void {
  effect('queue', { title: topic, show: { as: 'json', value: message } });
  broker.send(topic, message);
}
```

- It does nothing when the app is not being recorded, so it can stay in the code.
- It is attached to the function that is running, so it is drawn at the right place in the
  sequence, on a lifeline named after its kind (`queue` here).
- `kind: 'sql'` is special: it goes on the Database lifeline and the label is derived from the SQL
  in `text`.

`show` decides how the value is drawn. No viewer change is needed for a new kind.

| `as`    | `value`                                   |
| ------- | ----------------------------------------- |
| `text`  | a string                                  |
| `json`  | anything that can be written as JSON      |
| `table` | a list of rows, each a list of cells      |
| `diff`  | `{ "before": …, "after": … }`             |
| `image` | a `data:` URL                             |

This works in any process the Node recorder is attached to. For other runtimes, send the `effect`
event yourself (below).

## 2. An observer: a process that watches something

An observer is started by Veyr, connects, and at the end of every step answers one question: what
happened since you were last asked?

With the SDK ([examples/custom-provider/outbox-watcher.mjs](../examples/custom-provider/outbox-watcher.mjs)):

```js
import { connect } from '@veyr/sdk';

const veyr = connect({ provider: 'outbox', process: 'outbox', kind: 'other' });

veyr.onMark(() => {
  for (const file of newFilesIn(folder)) {
    veyr.effect('email', { title: file.name, show: { as: 'text', value: file.text } });
  }
});

await veyr.ready;
setInterval(() => {}, 60_000); // stay alive until Veyr stops this process
```

Name it in `veyr.config.json` and Veyr starts it before the scenarios and stops it after:

```json
{ "providers": { "outbox": { "run": "node tools/outbox-watcher.mjs .outbox" } } }
```

`run` is any command, so the provider can be in any language. Paths are relative to the config file;
`cwd` and `env` are also accepted. Veyr waits up to 10 seconds for the provider to connect, and
fails the recording if it does not.

Without the SDK the same provider is a socket and a loop
([examples/custom-provider/outbox_watcher.py](../examples/custom-provider/outbox_watcher.py), 45
lines of Python with no dependencies). That file is the whole contract:

1. Connect to the address in `VEYR_COLLECTOR` and send `hello` with its token.
2. When a `mark` arrives, send what happened since the last one.
3. Answer with `marked`, echoing the mark's `step` number.

## 3. A step source

A step source says where scenarios and steps begin and end. Exactly one provider should do this in
a recording. Everything else in the page is filed under the steps it reports.

With the SDK ([fixtures/shop/scenarios.mjs](../fixtures/shop/scenarios.mjs)):

```js
import { connect } from '@veyr/sdk';

const veyr = connect({ provider: 'my-runner', kind: 'runner' });
await veyr.ready;

await veyr.scenario('A customer orders tea', async () => {
  await veyr.step('Given the shop is open', () => openShop());
  await veyr.step('When the customer orders 2 tea', () => order('tea', 2));
});

await veyr.close();
```

Inside a test framework you will usually call the four parts yourself, from its hooks:

```js
await veyr.startScenario(test.title, { file: 'tests/shop.test.js', line: 12 }); // before each test
veyr.startStep('When the customer orders 2 tea', { source: { file: 'features/shop.feature', line: 8 } });
await veyr.endStep(); // waits until every provider has reported
await veyr.endScenario('passed'); // after each test
```

- **Await `endStep()`** before doing anything else. That wait is what puts each call, row and
  screenshot under the right step.
- A title that starts with Given, When, Then, And or But is shown with that word set apart. Pass
  `keyword` yourself to override.
- `group` puts consecutive steps under a heading (`"Background"`).
- `source` is where the step is written. Paths are relative to the repository root.
- One step at a time: a `step.start` while a step is open is refused. Nest in your own code if you
  like, but report only the outer step.
- Run one scenario at a time. Parallel workers are not supported.

A step source may also send `exchange` events (a request and its answer, with bodies) for requests
it makes itself. They appear in the page's Requests panel.

## 4. A recorder

A recorder reports what one process did: `call` for each function call, `request.in` and `response`
for requests it handled, `request.out` for requests it made, `effect` for what it did to the outside
world, and `lines` and `source` for which lines ran. This is how a new language is added, and it is
real work: you need a way to intercept calls in that runtime.

What a recorder has to get right:

- **`call`**: `id` (unique within your provider), `parent` (the `id` of the call, request or effect
  it ran beneath), `file`, `line`, `name`, `t`. Set `indirect: true` when the runtime or a library
  invoked the function and no recorded function called it directly: a route handler, a hook, a
  timer. Its `parent` is then the nearest known cause, usually the request.
- **`file`** is relative to the repository root, with forward slashes: `src/orders/place.ts`. Veyr
  refuses absolute paths. `VEYR_ROOT` is the root; the `welcome` message repeats it.
- **`line`** is the line in the file a person edits, not in compiled output. Use your source maps
  or debug symbols. Use `0` for compiler-generated code; Veyr hides it and attaches what it calls to
  the nearest real function.
- **`t`** is milliseconds since the Unix epoch, fractions allowed. Order within a process comes from
  `t`, so use one clock.
- **`request.in`** then **`response`** (with `request` set to that `request.in`'s `id`) around each
  request handled. Calls made while handling it name the request as their ancestor.
- **`link`** joins a request across processes. When the same value is on one process's
  `request.out` and another's `request.in`, Veyr draws them as one arrow. The built-in recorders
  pass it in an `x-veyr-link` HTTP header: read that header on the way in and use its value as
  `link`. Without a link, Veyr pairs requests by method, path and time.
- **`source`** once per file (the lines that can run at all) and **`lines`** on each mark (the lines
  that ran since the last one). Without `source`, Veyr cannot say which changed lines never ran.
- Record only the project's own code. `VEYR_SOURCES` holds the include and exclude globs as JSON.

Read `packages/veyr/src/node/runtime.ts` for a working recorder, and
[docs/format.md](format.md) for every field.

## The protocol

Veyr sets these for every process it starts:

| Variable         | Meaning                                                                      |
| ---------------- | ---------------------------------------------------------------------------- |
| `VEYR_COLLECTOR` | Where to connect: `tcp://127.0.0.1:PORT?token=…`. Not set means "not recording". |
| `VEYR_ROOT`      | The repository root that `file` paths are relative to.                       |
| `VEYR_SOURCES`   | `{"include":[…],"exclude":[…]}`: which files are application code.           |
| `VEYR_PROCESS`   | For a process named in `processes`: the name to say in `hello`.              |

Messages are UTF-8 JSON objects, one per line, in both directions.

```
provider → {"type":"hello","v":0,"provider":"outbox","process":"outbox","kind":"other","token":"…"}
collector → {"type":"welcome","v":0,"dir":"/…/recording","root":"/…/repo"}

            … a step runs; the provider may send events at any time …

collector → {"type":"mark","step":7}
provider → {"type":"effect","kind":"email","title":"order-1.txt","t":1765700000000.5}
provider → {"type":"marked","step":7}
```

The rules:

1. **Say hello first**, with the token from the address. `kind` is `browser`, `server`, `runner` or
   `other`; it decides where the process is drawn.
2. **Answer every mark.** A mark means "a step, or the gap between steps, is closing: send what you
   hold, then `marked` with the same number". The number is something to echo, not a step index.
   Until you answer, the step waits; after 5 seconds Veyr carries on and notes the problem.
3. **What you send before `marked` belongs to the step that is closing.** You never say which step
   an event is in. Send events as they happen or hold them until the mark; either is fine.
4. **A step source gets answers.** After `scenario.start`, `step.end` and `scenario.end` the
   collector replies `{"type":"done","of":"…"}` once every provider has reported. Wait for it.
   `step.start` has no reply.
5. **An event that does not fit the format is dropped** and listed as a problem in the page's "How
   this was made" tab. It never stops the recording.

A provider that can only write a file can be given `VEYR_COLLECTOR=file:/path/events.jsonl` (the
SDK supports it). Nothing answers, so use it to look at your own output with `veyr validate`, not
for a real recording.

## Checking a provider

```bash
veyr provider check -- python3 tools/outbox_watcher.py .outbox
veyr provider check --steps 3 --during "node tools/place-test-order.mjs" -- node tools/outbox-watcher.mjs .outbox
```

The checker starts a real collector and your provider. If the provider reports scenarios itself, it
is left to run. If not, the checker plays step source: one scenario, a few steps (`--steps`), and
`--during` runs a command inside each step so there is something to see. Then it reports:

```
Provider "outbox-py" (process "outbox", kind other)
  ok    connected and said hello
  ok    3 events were filed: effect 3
  ok    answered 5 of 5 marks (slowest 1 ms)

What a page would show:
  scenario "provider check" (passed)
    step "step 1": effect 1
    step "step 2": effect 1
    step "step 3": effect 1

The provider follows the format.
```

It fails, with the fix in words, when: nothing connects; a mark goes unanswered; an event is refused
(`effect: "t" is missing`); a `file` is not a file under the repository root; a `parent` names an id
the provider never sent; `lines` arrives for a file with no `source`.

`veyr validate <file.jsonl>` checks a file of events against the format without running anything.
[schema/events.schema.json](../schema/events.schema.json) is the same format as a JSON Schema, for
validating in another language.

## The SDK at a glance

```ts
import { connect, effect, validateEvent } from '@veyr/sdk';

const veyr = connect({ provider, process, kind }); // does nothing when VEYR_COLLECTOR is not set
veyr.recording; // false when nothing is recording
await veyr.ready; // the welcome message, or null

veyr.send(event); // any event from docs/format.md
veyr.effect(kind, { title, text, show, parent });
veyr.now(); // the clock to use for "t"
veyr.id(); // a fresh id for a call, request or effect

await veyr.scenario(title, fn); // startScenario + fn + endScenario
await veyr.step(title, fn); // startStep + fn + endStep
veyr.onMark(async () => {
  /* send counters; "marked" is sent for you */
});

await veyr.close();
```

The SDK is CommonJS with types, has no dependencies, and runs on Node 20 or later.
