# Veyr: plan

Veyr (said "vair"; from sur**vey**o**r** and **ver**ifier) records an application while its scenarios
run and shows, step by step, what the code did: the screen, the requests, the call chain, the SQL,
the rows changed, and the changed lines that never ran. Pointed at a pull request it is a review
tool; pointed at `main` with no diff it is a tour of the codebase.

This plan turns a prototype, built inside a private application's repository, into a
self-contained, open-source tool. It was written before the first line of code; the section below
says where the build stands, and the rest is kept as the reasoning.

## Where it stands (2026-12-15)

| Phase | State |
|---|---|
| 0 Bootstrap | Done. Workspace, licence, lint, tests and fixtures; the repository is `github.com/Andorbal/Veyr`; CI runs `pnpm check` and the .NET checks on Linux (Node 22 and 24) and on Windows; `CLAUDE.md` and a session-start hook set up an agent's session |
| 1 Format, collector, viewer | Done. `docs/format.md`, `schema/events.schema.json`, the viewer reads only the format |
| 2 .NET spike | Done: **go**. `docs/dotnet-spike.md`. The woven ASP.NET Core fixture records through the real `veyr record` |
| 3 Node, browser, Playwright | Done for Playwright tests and playwright-bdd, in ES module and CommonJS projects (Playwright 1.60 and 1.66). A private application's playwright-bdd suite records with a config kept outside its repo and no change to it. "Three unlike pull requests and one other repo" has not been done |
| 4 SDK and provider tools | Done: `@veyr/sdk`, `veyr validate`, `veyr provider check`, two example providers, `docs/providers.md`. Nobody has yet written a provider from the docs cold. `veyr report` prints a recording as text, and `docs/using-veyr.md` is the procedure for setting a project up; three small-model agents followed it cold on copies of the fixtures |
| 5 `veyr explore` | Works, checked by a script standing in for a person. Not yet saved as a replayable script, and not yet used by a person |
| 6 .NET, modern | Started: `veyr record` weaves the assemblies a `dotnet` section names, sets the startup hook and restores afterwards (checked on the fixture, Ctrl-C included). NUnit tests are a step source (below). No `Veyr.Sdk`, no xUnit / MSTest / Reqnroll step sources, no SQL Server row observer, and no real application yet |
| 7 .NET Framework | Started, through tests: NUnit tests on `net48` record calls and lines per test (fixture `Shop.Basket.Tests`, run by `nunit3-console` under Mono on Linux, and by `dotnet test` and `nunit3-console` in the Windows CI job). A `System.Web` application (requests, SQL) is not started. Veyr itself now runs on Windows: the CI job there passes the whole gate (`pnpm check`, and `run.sh` under Git Bash) on modern .NET, after the faults it found were fixed. The weaver names a Windows PDB for what it is. `docs/dotnet-work.md` is where this work starts: the order, the pieces to build with their place in the code, and the check for each. `docs/dotnet-setup.md` says what to expect on a first run |
| 8 For other people | Not started. Nothing is published |

What changed from the plan while building:

- **Everything Veyr loads inside another process is CommonJS**, not ES modules. A test runner reaches
  it through any mix of `import` and `require`, and Playwright recompiles files outside
  `node_modules`.
- **No config is needed for Playwright.** The Node recorder rides in on `NODE_OPTIONS`, so an app the
  test runner starts is recorded by itself, and a project's import of `@playwright/test` is answered
  with a wrapped copy. `steps.from` and `recorder` in the config sketch below were never needed.
- **Events are filed by when a step closes**, not by timestamp: whatever a provider sent since its
  last `marked` belongs to the closing step. Simpler for a provider, and it lets `veyr explore` name
  a step after it is over.
- **Timestamps are milliseconds** since the Unix epoch, with fractions (not microseconds).
- **The link header is `x-veyr-link`**, not `traceparent`: frameworks consume `traceparent` before a
  recorder sees it.
- **`call` has `line`**, not `start`; **`hello` has no `sends`**; **`rows` is one event per row.** The
  sketch below is the first draft. `docs/format.md` is what was built.
- **The viewer is plain JavaScript**, not Svelte: one file, no build step, nothing to keep in step
  with a framework.
- **A project names its own providers under `providers`** in the config, as commands to run, in any
  language. Loading a JavaScript module as an observer was dropped in favour of that one mechanism.

Open, from the .NET spike (details in `docs/dotnet-spike.md`): a function table to shrink `call`
events; saying in the protocol who waits for requests in flight at a step boundary; a way for a
provider to report dropped events; a per-step cap on calls.

## What to do next

Grouped by what each piece needs. Within a group, the order is the order to do them in.

**Can be done on Linux or macOS, with what is in this repository:**

1. **C# tests as a step source.** **NUnit is done** (3, 4 and 5; modern .NET and .NET Framework):
   one scenario per fixture, one step per test. The weaver writes an NUnit `ITestAction` into the
   test assembly, compiled against the project's own `nunit.framework`, whose `BeforeTest` and
   `AfterTest` call `Veyr.Recorder.TestRun`; it opens a second connection as the step source. No
   adapter to install and no change to the project. Checked by `recorders/dotnet/e2e/nunit.mjs`.
   For a solution with many test projects: the collector runs one scenario at a time when several
   processes send them (the others wait in their `BeforeTest`), each test process is named
   `<test assembly>/<framework>`, and the weaver takes every assembly in one run (`--batch`), copying
   its result to identical copies in other build folders. Checked by `recorders/dotnet/e2e/solution.mjs`
   (`Shop.Receipts.Tests` on `net8.0` beside `Shop.Basket.Tests`). `dotnet.tests` takes the
   configuring away: a list of test projects and filters; `veyr record` builds each (`dotnet build
   -p:DebugType=portable`), asks MSBuild for its `TargetPath` and its `ReferencePath` items from
   project references (and reads `ProjectReference` items down the tree for what MSBuild does not
   pass on), weaves those, and runs `dotnet test --no-build` per project and framework. It also
   builds its own .NET tools when they are missing or older than their sources. Checked by
   `recorders/dotnet/e2e/tests.mjs` (`Shop.Money` is reached only through `Shop.Basket`); never run on
   an old-style (non-SDK) test project. The .NET recorder folds the same function called again
   from the same caller within a step into one `call` with a `count`: the first run on a real
   application sent one event per call, and the collector ran out of memory. Checked by
   `tests.mjs` (a step with 600,000 calls records in a few kilobytes). Still to do: the Node
   recorder does not fold yet; the collector holds a step's events in memory and the builder reads
   the whole recording, so a step with very many *different* calls, or SQL in a tight loop (effects
   are not folded), is still bounded only by memory. Not measured: how long weaving and
   recording take on a solution of real size; a `veyr report` that lists only the steps that ran
   changed lines would help there.
   Still to do, in the same shape: **xUnit** (a `BeforeAfterTestAttribute`), **MSTest**, and
   **Reqnroll** (one step per Gherkin step, from its hooks). Also open: a step per request for
   integration tests that host the application in the test process (`WebApplicationFactory`), where
   one test sends many requests.
2. **SQL without EF Core.** The startup hook subscribes to `SqlClientDiagnosticListener` and has
   never seen it fire. Needs a fixture that uses `Microsoft.Data.SqlClient` directly and through
   Dapper, a SQL Server to talk to, and a check. Where the server comes from differs by system, so
   the check is a script of its own (`recorders/dotnet/e2e/sql.mjs`, called from `run.sh`) that
   takes a connection string from an environment variable and says in one plain line when it is
   skipped because there is none. CI always sets it: a `mssql` service container in the Linux
   jobs, SQL Server LocalDB (it comes with Visual Studio) in the Windows job. On your own machine:
   LocalDB on Windows, a container elsewhere. This arrangement is a proposal, not something built.
3. **The format changes the spike recommends** (`docs/dotnet-spike.md`, "Format changes I
   recommend"): a function table, a `dropped` event, who waits at a step boundary. Both recorders,
   `format.ts`, `docs/format.md` and `pnpm schema` change together.
4. **A per-step cap on calls**, or collapsing repeats ("`Fibonacci.Of` × 57,312 under this
   parent"), in both recorders.
5. **vitest and jest as step sources**: a reporter or setup file that opens a scenario per test.
6. **`veyr explore` saved as a script** that can be replayed (phase 5's unfinished half).
7. **Packaging**: `veyr` and `@veyr/sdk` on npm, the recorder on NuGet, so that step 1 of
   `docs/using-veyr.md` becomes `npx veyr`. The names are free but not claimed: publishing is
   Andrew's to do.

**Needs Windows.** A cloud session cannot do these directly; the `windows` job in CI can run
whatever is scripted:

8. **.NET Framework 4.x**: a `System.Web` fixture under IIS Express in the Windows CI job, then
   calls on it, then the request module and the experiment that the design waits on, then SQL.
   **`docs/dotnet-work.md`, "The Framework pieces"**, has each piece: what to build, where in the
   code, and the check that says it is done. `docs/dotnet-spike.md`, ".NET Framework 4.x", has the
   reasoning.

**Needs Andrew, or an application only he has:**

9. Facts about his C# application (`docs/dotnet-setup.md`, Part 4): they decide the order of 1, 2
   and 8. The default order, until he says otherwise, is in `docs/dotnet-work.md`, "The order of
   work": the modern part first, wrong before missing before slow, then the Framework.
10. A first recording of a real ASP.NET Core application and of a real .NET Framework one.
11. Three unlike pull requests reviewed with Veyr, and what was missing from each page.

## Decisions (Andrew, 2026-12-14)

| Question | Decision |
|---|---|
| Name | Veyr, pronounced "vair". npm `veyr` and `@veyr/*`, NuGet `Veyr.*`; all free on 2026-12-14 |
| Home | `~/work/andrew/veyr`, open source |
| Languages first | TypeScript and C#; built so other languages can be added |
| C# shape | ASP.NET web app or API (not CLI/library first) |
| .NET runtime | Both modern .NET and .NET Framework 4.x (mid-migration). Modern first; Framework designed in, tested on Windows |
| Where steps come from | All four: existing browser tests, existing HTTP/integration tests, a session clicked through by hand, Gherkin |
| Extension | A project can supply its own provider for any of the data. Document the contract and ship tools that make writing one simple |
| Command-line tool | TypeScript, run with `npx`. Recorders that run inside an app match the app's language |
| Still true from the prototype | The default sequence view is "around the change", with the full call chain one click away |

My defaults, not yet discussed: MIT licence (as What the Test and History Slider); pnpm workspace;
a static viewer that opens from `file://`; nothing in the tool sends data anywhere.

## How it fits together

```
 step source ──┐
 (test runner, │   events, as JSON lines, over a local socket
  or you)      │
               ▼
 recorders ──► collector ──► recording/ ──► viewer (static page)
 (in each      (veyr CLI)    (documented     knows nothing about
  process)         ▲          format)        languages or frameworks
                   │
 observers ────────┘
 (SQL, rows, files, anything)
```

Everything left of the collector is a **provider**. The built-in ones use the same contract a
project's own provider does, so the contract cannot rot.

### Three provider roles

| Role | Says | Built in (target) |
|---|---|---|
| **Step source** | "scenario started", "step started / ended", with a title | playwright-bdd; plain Playwright tests (one step per action); `veyr explore` (one step per thing you do); xUnit / NUnit / MSTest (one step per request sent); Reqnroll / SpecFlow |
| **Recorder** | Which lines ran and which function called which, for one process | Node; browser (Chromium); .NET |
| **Observer** | A side effect worth showing | HTTP exchanges; SQL statements; rows changed (Postgres, SQL Server, SQLite); screenshots; log lines |

A provider can fill any subset. The viewer shows a panel only when it has data for it, so a provider
that sends only steps and SQL still gives a useful page.

### The contract

Two kinds of data, because they behave differently:

- **Events** happen at a moment: a call, a request, a SQL statement, a log line. A provider streams
  them with a timestamp and the collector files each one under the step that was open.
- **Counters** accumulate: line hit counts, table contents. At the end of a step the collector sends
  `mark`, each provider replies with what changed since the last mark, then `marked`.

First sketch, kept for the reasoning. What was built differs in the details: see `docs/format.md`.

```jsonc
// provider -> collector
{"v":0,"type":"hello","provider":"dotnet","process":"api","sends":["calls","lines","sql"]}
{"type":"step.start","scenario":"Customer places an order","title":"click Place order","source":"tests/orders.spec.ts:42"}
{"type":"call","id":"a17","parent":"a12","file":"src/Orders/OrderService.cs","start":88,"end":131,"name":"OrderService.Place","t":1765712345123456}
{"type":"http","id":"h3","parent":"w9","method":"POST","url":"/api/orders","status":201,"trace":"00-4bf9…-01","t":…}
{"type":"effect","kind":"sql","parent":"a19","text":"INSERT INTO orders …","t":…}
{"type":"effect","kind":"queue-message","parent":"a21","title":"OrderPlaced","show":{"as":"json","value":{…}}}
// collector -> provider, and the reply
{"type":"mark","step":3}
{"type":"lines","file":"src/Orders/OrderService.cs","ran":[88,89,92,"97-104"]}
{"type":"rows","table":"orders","added":[{…}],"changed":[],"removed":[]}
{"type":"marked","step":3}
```

Design rules for it:

- **`effect` is open-ended.** A custom kind carries its own title and a `show` hint (`text`, `json`,
  `table`, `image`, `diff`), so a project's strange thing (a message queue, a Windows service, a
  mainframe call) appears in the viewer without changing the viewer.
- **Paths are repo-relative, lines are in original source.** Mapping (source maps, PDBs) is the
  recorder's job, never the viewer's.
- **Cross-process links use a request header** (built: `x-veyr-link`), replacing the prototype's
  guess by method, path and time. Any language can read a header.
- **One clock.** Timestamps count from the Unix epoch (built: milliseconds, with fractions). The prototype's two processes
  each counted from their own start, which needed a correction.
- **Transport is boring**: JSON lines over a localhost socket; address and a one-time token arrive
  in `VEYR_COLLECTOR`. A provider with no socket library can write a `.jsonl` file instead.

### Tools that make a provider easy to write

- `@veyr/sdk` and `Veyr.Sdk`: `veyr.step(title, fn)`, `veyr.effect(kind, …)`, `veyr.call(…)`,
  `veyr.onMark(fn)`. Connection, timestamps and batching are handled.
- `veyr validate <recording|file.jsonl>`: checks against the schema and explains each problem.
- `veyr provider check -- <command>`: runs a provider against a real collector and reports what the
  page will and will not be able to show ("you send calls but no lines, so Never ran will be empty").
- `examples/custom-provider/`: a complete provider in about thirty lines, in each SDK language.
- `docs/providers.md`: the contract, one role at a time, each with a runnable example.

## What a user does

```bash
npx veyr init                    # detects the stack, writes veyr.config.json
npx veyr record --base main      # runs the scenarios on the current checkout, writes .veyr/
npx veyr show                    # prints the path of the page (does not open a browser unless --open)
npx veyr explore                 # opens a browser on the app and records while you use it
npx veyr record                  # no --base: a tour, nothing marked as changed
```

`veyr.config.json` (JSON with a schema, so a C#-only team writes no TypeScript; `.ts` also accepted):

```jsonc
{
  "processes": {
    "api": { "run": "dotnet run --project src/Shop.Api", "ready": "http://localhost:5000/health", "recorder": "dotnet" },
    "web": { "run": "pnpm dev", "ready": "http://localhost:5173", "recorder": "browser" }
  },
  "steps": { "from": "playwright", "config": "e2e/playwright.config.ts" },
  "observers": [{ "use": "sqlserver-rows", "connection": "env:TEST_DB" }, { "use": "./tools/veyr-queue-provider.js" }],
  "sources": ["src/**"],
  "mask": ["password", "token", "secret"]
}
```

Changed lines come from `git diff <base>...HEAD` on the checkout being recorded. That fixes the
prototype's biggest shortcut (recording current `main` and using `git blame` to guess what the pull request wrote).

## Recorders: how each gets lines and calls

| Runtime | Lines | Calls | Gets in by |
|---|---|---|---|
| Node | V8 precise coverage through the in-process inspector | Function-wrapping rewrite (the prototype's `instrument.mjs`) in a module load hook | `NODE_OPTIONS=--import @veyr/node`; no app change |
| Browser | V8 precise coverage over the DevTools protocol | Same rewrite, applied to scripts as the recording browser fetches them; a Vite plugin as the fast path | Veyr owns the browser, so no app change |
| Modern .NET | Hit counters woven into the built assemblies | Enter/leave woven into each method; `AsyncLocal` carries the caller across `await` | Rewrite `bin/` before the run, restore after; agent loaded by startup hook |
| .NET Framework | Same weave | Same weave | Same rewrite; hosted under IIS Express; no startup hook, so the weave also loads the agent |

Line and file come from source maps on the JavaScript side and from PDBs on the .NET side.

## Phases

Each phase ends with something Andrew can use, not only something that builds.

| # | Phase | Done when |
|---|---|---|
| 0 | **Bootstrap.** Andrew creates `~/work/andrew/veyr` and the GitHub repo. Workspace, licence, CI, fixtures folder | CI is green on an empty workspace |
| 1 | **Format, collector, viewer.** Write the format and schema. Convert the prototype's existing recording into it. Port the viewer to read only the format | The prototype's page, sequence view included, renders from a recording file with no application-specific code in the viewer |
| 2 | **.NET spike** (short, run early on purpose). One woven ASP.NET Core sample: lines and calls per request, async included | A go / change-course note, and any format changes it forces, before the format hardens |
| 3 | **Node and browser recorders, Playwright step sources.** Replace the prototype's scripts with `npx veyr record` and a config file. Record the pull request's head | Three unlike pull requests in the first application and one other TypeScript repo of Andrew's recorded with config only |
| 4 | **SDK and provider tools.** Extract `@veyr/sdk` from what the built-ins needed; `validate`, `provider check`, the example, the docs page | A provider written from the docs alone, by following them cold, shows up in the page |
| 5 | **`veyr explore`.** A session clicked through by hand, one step per action, saved as a script that can be replayed | Andrew records a tour of a part of an application he does not know, with no tests involved |
| 6 | **.NET, modern.** `Veyr.Recorder`, `Veyr.Sdk`, SQL and row observers for SQL Server, step sources for xUnit / NUnit / MSTest HTTP tests and Reqnroll | The modern half of Andrew's C# app recorded for a real pull request |
| 7 | **.NET Framework.** The weave on Framework assemblies, IIS Express hosting, SpecFlow. CI on a Windows runner | The Framework half recorded on Andrew's Windows machine |
| 8 | **For other people.** A GitHub Action that records a pull request and attaches the page; README with a recording of the tool; first public release | A stranger can get a page from the README alone |

Deliberately later: overlaying unit-test coverage on "Never ran"; values inside functions; a
single-file download with no Node needed; languages beyond the first two.

## What is not proven yet

- **The .NET weave.** Proven on modern .NET by the spike (calls across `async`, lines per step, SQL
  under the right call). Not run on .NET Framework.
- **SQL on .NET Framework.** Modern .NET announces each command through a diagnostics channel. The
  Framework's built-in SQL client does not expose the full text the same way; the route depends on
  how the app talks to the database (EF6, Dapper, stored procedures).
- **Cost of the rewrite.** Measured once: two playwright-bdd scenarios of a real application took about
  15 seconds recorded against about 4 plain. The .NET spike measured about 50 ns per recorded call.
  Timing-sensitive tests may still need a "lines only" mode.
- **Browser apps not built with Vite.** Rewriting scripts as the browser fetches them works for a
  minified bundle with an external source map (checked by hand with Rolldown). Webpack and a
  service-worker app have not been tried.
- **Row diffs on a big database.** The prototype snapshots every table at each step, which is fine
  for a test database and useless for a large one. `veyr explore` against a real development
  database needs another way (temporary triggers, opt-in).
- **What the page contains.** It embeds source code and database rows. Masking is on by default,
  and `veyr show` should say so before anyone publishes a page.

## Questions that can wait for phase 6

About the C# app, which I have not seen: the database engine; how it reaches the database (EF Core,
EF6, Dapper, stored procedures); how tests start the app (in-process, IIS Express, a deployed
site); which test frameworks; and what the "strange" parts are that will need custom providers.
