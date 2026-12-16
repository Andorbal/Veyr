# Veyr

Veyr (say "vair") records an application while its scenarios run, then shows you, step by step, what
the code did: the screen, the requests, the functions that were called and in what order, the lines
that ran, and what was written to the database or anywhere else.

It is for two jobs:

- **Reviewing a change.** Give it a base branch and it marks the lines the change wrote, shows them
  running in each step, and lists the changed lines that no scenario ran. Those are the ones to read.
- **Learning a codebase.** Without a base you get a tour: pick a scenario, step through it, and see
  the path a click takes from the browser to the database.

The page it builds is a folder of static files. It opens from disk, needs no server, and loads
nothing from the network.

> **Status: early.** TypeScript and JavaScript on Node work today, with Playwright tests,
> playwright-bdd features, or a session you click through as the source of steps. Modern .NET
> (ASP.NET Core) records too, from a `dotnet` section in the config; it began as a spike
> ([docs/dotnet-spike.md](docs/dotnet-spike.md)) and has been run only on small fixtures. A C#
> project's **NUnit tests** can be the source of steps, on modern .NET and on .NET Framework 4.8:
> checked on a fixture, never yet on a real project. Nothing is published to npm yet; run it from
> this repository.

## Try it

```bash
pnpm install
pnpm build
cd fixtures/shop
node ../../packages/veyr/dist/cli.js record --config veyr.playwright.json --out .veyr
```

The last line printed is the path of the page. The fixture is a small shop: a Node server, a
browser page, and four Playwright tests that know nothing about Veyr.

On your own project, from its root:

```bash
node /path/to/veyr/packages/veyr/dist/cli.js record -- npx playwright test tests/checkout.spec.ts
node /path/to/veyr/packages/veyr/dist/cli.js record --base main -- npx playwright test
```

No test file and no Playwright config needs to change. Keep the run small: one feature, a handful of
scenarios, one worker.

[docs/using-veyr.md](docs/using-veyr.md) is the step-by-step procedure for setting up any project:
which path to take for Playwright tests, for an API with no tests, for pages with no tests, and
for a .NET server, with what to check after each run. It is written so that an agent can follow
it as well as a person.

## What you need

- Node 22.15 or later for the process that runs your tests and your app.
- For browser recording: Playwright 1.48 or later, Chromium, and **one worker** (`--workers 1`).
  TypeScript or JavaScript tests, in an ES module or a CommonJS project.
- Source maps, if your code is compiled or bundled. Dev servers (Vite, `tsx`, Node's own TypeScript
  support) provide them already.

## How it works

```
 your tests ──┐                                   ┌── recording/ ──► veyr build ──► site/index.html
 your app ────┼── providers ──► collector (local) ┤     meta.json
 your extras ─┘                                   └──   recording.jsonl, frames/
```

A **provider** is anything that reports what happened. There are three roles:

| Role        | Reports                                          | Built in                                       |
| ----------- | ------------------------------------------------ | ---------------------------------------------- |
| Step source | where each scenario and step starts and ends     | Playwright tests, playwright-bdd, NUnit tests, `veyr explore` |
| Recorder    | calls, requests, lines that ran, in one process  | Node, the browser (through Playwright)         |
| Observer    | something outside the code: rows, files, a queue | PostgreSQL rows, `effect()` from your own code |

`veyr record` starts a collector on localhost, sets a few environment variables, and runs your
command. Node processes started beneath it load the Node recorder by themselves (through
`NODE_OPTIONS`), so an app your test runner starts is recorded with no setup. At the end of every
step the collector asks each provider what happened since the last one, and files it under that
step.

For the recording run only, each function in your source files is wrapped so that it reports who
called it. Lines that ran come from V8's own coverage counters. Nothing is written to your source
files.

## Configuration

Everything is optional. `veyr.config.json`, next to where you run the command:

```json
{
  "processes": {
    "api": { "run": "pnpm --filter api dev", "ready": "http://localhost:3000/health" }
  },
  "providers": {
    "outbox": { "run": "node tools/outbox-watcher.mjs .outbox" }
  },
  "steps": { "run": "npx playwright test --workers 1" },
  "observers": [{ "use": "postgres-rows", "connection": "env:TEST_DATABASE_URL" }],
  "sources": { "include": ["src/**", "packages/*/src/**"], "exclude": ["**/*.test.ts"] },
  "mask": ["apiKey"],
  "out": ".veyr"
}
```

| Key         | Meaning                                                                                                                           |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `processes` | Apps to start before the scenarios and stop after. Leave out when your test runner starts them.                                   |
| `providers` | Your own providers, started and stopped the same way. See [docs/providers.md](docs/providers.md).                                 |
| `steps`     | The command that runs the scenarios. `-- <command>` on the command line overrides it.                                             |
| `dotnet`    | .NET assemblies to record. See [.NET](#net) below.                                                                                |
| `observers` | Built-in observers. `postgres-rows` compares every table before and after each step; use it on a test database only.              |
| `sources`   | Which files count as your application code. The defaults cover `src/`, `app/` and `lib/`, and leave out tests and `node_modules`. |
| `mask`      | Field names whose values are hidden in the page, on top of the built-in list (passwords, tokens, and the like).                   |
| `out`       | Where the recording and the page go.                                                                                              |

## Commands

```
veyr init                                                       write a first veyr.config.json
veyr record [--base <ref>] [--config <file>] [--out <dir>] [-- <command>]
veyr explore <url> [--title <text>] [--base <ref>]              record a session you click through
veyr build  [--base <ref>] [--config <file>] [--out <dir>]     rebuild the page from the last recording
veyr report [--step <id>] [--json] [--out <dir>]                the last recording as text
veyr show   [--out <dir>]                                       print where the page is
veyr validate <file.jsonl | recording dir>                      check events against the format
veyr provider check [--steps <n>] [--during <command>] -- <command>
```

Veyr never opens the finished page for you. It prints the path.

`veyr report` is the recording for a reader with no browser: which processes reported, what each
step ran, and with `--base` the changed lines no step ran. `--step 1.2` prints one step in full:
its requests with bodies, the call tree, and the lines that ran.

### No tests? Click through it

```bash
veyr explore http://localhost:5173
```

A browser opens (your project's own Playwright Chromium). Use the application, then close the
window. There is no test to say where a step ends, so a step is a burst: what you did, plus
everything the application did until it went quiet. A page that never goes quiet (a clock, a poll)
gets its step closed two seconds after the last thing you did, once no request is in flight. Steps are named from what you did: `click
"Save"`, `fill "Quantity" with "2", then click "Buy"`. A field reports its change when you leave it,
so typing usually joins the click that follows. Values typed into password-like fields are not
shown.

## .NET

```json
{
  "dotnet": { "weave": ["src/Shop.Api/bin/Debug/net8.0/Shop.*.dll"] },
  "processes": {
    "api": {
      "run": "dotnet run --no-build --no-launch-profile --project src/Shop.Api",
      "env": { "ASPNETCORE_URLS": "http://127.0.0.1:5080" },
      "ready": "http://127.0.0.1:5080/health"
    }
  },
  "steps": { "run": "npx playwright test --workers 1" },
  "sources": { "include": ["src/**/*.cs"] }
}
```

`weave` names the built assemblies of your own code (not your dependencies). For the length of the
recording Veyr rewrites them where they stand so that each method reports who called it and which
lines ran, then puts the originals back, also when you stop the run with Ctrl-C. Requests and SQL
(ASP.NET Core, EF Core, `SqlClient`) come from a startup hook and need no rewriting.

- Build first (`dotnet build`), with the `.pdb` files beside the assemblies: that is where file names
  and line numbers come from. A Debug build gives the most faithful lines.
- Start the app with `--no-build`. A build during the recording would copy the unwoven assemblies
  back over the woven ones.
- Build the recorder itself once: `dotnet build -c Release recorders/dotnet/src/Veyr.Weaver` and
  `dotnet build -c Release recorders/dotnet/src/Veyr.StartupHook` (needs the .NET 10 SDK).
- Scripts under `wwwroot` are recorded as well, so a click reads straight through: the page's own
  JavaScript, the request, the C# methods, the SQL.
- **NUnit tests** (3, 4 and 5) can be the steps. Name the test projects, with a filter each:

  ```json
  { "dotnet": { "tests": [{ "project": "../tests/Shop.Tests", "filter": "FullyQualifiedName~Basket" }] } }
  ```

  `veyr record` builds each one, asks MSBuild which of the solution's projects it references (all the
  way down), rewrites those assemblies in the test project's output folder, and runs its tests. Each
  test is a step, each fixture a scenario. This works on .NET Framework 4.8 too, where it records
  calls and lines (no requests, no SQL). Other runners (`nunit3-console`) and projects `dotnet build`
  cannot build take a `weave` glob and `steps.run` instead. [docs/using-veyr.md](docs/using-veyr.md),
  Path D, is the procedure.
- Not done yet: xUnit, MSTest and Reqnroll as the source of steps, a .NET Framework web application
  (requests and SQL), and anything but small fixtures.

Veyr's checks run on Windows in CI, on the fixtures, the .NET Framework build of the NUnit fixture
included. It has not yet recorded a real .NET application. [docs/dotnet-setup.md](docs/dotnet-setup.md) is
the guide for a first session with either: what to expect at each stage, and what to bring back
when a stage fails.

## When your app does something Veyr cannot see

Every project has something unusual: a home-made queue, a file drop, a legacy service. Veyr is built
so that a project can report those itself:

- One line in your code: `effect('queue', { title: 'order.placed', show: { as: 'json', value } })`
  from `@veyr/sdk`. It does nothing when the app is not being recorded.
- A small process of your own that watches something and answers "what happened in this step?".
  With the SDK it is about twenty lines; without it, in any language, it is a socket and one JSON
  object per line. [examples/custom-provider](examples/custom-provider) has both.
- `veyr provider check` runs your provider against a real collector and tells you what was wrong.

The full guide is [docs/providers.md](docs/providers.md); the wire format is
[docs/format.md](docs/format.md) and [schema/events.schema.json](schema/events.schema.json).

## When a scenario fails

A scenario that fails is still recorded. The step that failed shows the error, and a SQL statement the
database refused is marked in the sequence with the reason, so the page is often the quickest way
to see why.

## Limits

- Only what the recorded scenarios did is shown. A line that never ran here may still be covered by
  another test.
- Values inside functions are not captured. The values shown are the ones that crossed a boundary:
  a request, a response, a row, an effect.
- Generators, getters, setters and constructors are not wrapped, so they do not appear as calls
  (their lines still count as run).
- Line counters in the browser need Chromium. Other browsers still report calls.
- A production bundle drops unused code before Veyr can see it, so a function the bundler removed
  cannot be listed as never run. Record against a dev build where you can. Minified bundles are
  fine otherwise: names and lines come from the source map.
- Parallel workers are not supported: steps from two tests would interleave.
- Recording is slower than a plain run (about four times on the project it was built for).

## Before you share a page

The page contains your source code and whatever the scenarios sent and received. Fields whose names
look like secrets are masked and long values are cut short, but that is a filter, not a guarantee.
Read a page before you send it to anyone.

## Working on Veyr

```bash
pnpm install
pnpm check        # format, lint, build, types, unit tests, and an end-to-end recording of the fixture
```

| Path                       | What                                                                                      |
| -------------------------- | ----------------------------------------------------------------------------------------- |
| `packages/sdk`             | `@veyr/sdk`: the event types, the validator, the provider client                          |
| `packages/veyr`            | the collector, the Node and Playwright recorders, the builder, the page, the command line |
| `fixtures/shop`            | a small app recorded by `pnpm test:fixtures`                                              |
| `fixtures/cjs`             | a CommonJS project with TypeScript tests, recorded by the same check                      |
| `examples/custom-provider` | two custom providers, in JavaScript and Python                                            |
| `recorders/dotnet`         | the .NET recorder spike: weaver, runtime, startup hook, and its own checks                |
| `docs/`                    | the plan, the provider guide, the format, the .NET findings and setup guide               |

Everything Veyr loads inside another project's process is compiled to CommonJS, because a test
runner may reach it through any mix of `import` and `require`.

[CLAUDE.md](CLAUDE.md) has the rules for working here (they apply to people too), and
[docs/plan.md](docs/plan.md) says where the build stands and what to do next. [docs/dotnet-work.md](docs/dotnet-work.md)
is where the .NET work continues, .NET Framework included. CI runs the checks on
Linux and on Windows for every pull request.

## Licence

MIT. See [LICENSE](LICENSE).
