# .NET recorder spike

**Verdict: go.** Weaving built assemblies with Mono.Cecil gives correct lines, correct call trees across
`async`/`await`, and request and SQL events on modern .NET, with no change to the application's source.
Everything in "What works" below was shown by a command, on .NET 10 on macOS arm64. Nothing about the
design had to be abandoned.

Four things the real build should take from this before the format hardens:

1. **`call` events are too big for call-heavy code.** One is about 180 bytes and repeats file, line,
   end and name every time. A CPU-bound request made 57,313 of them. Send the function once and refer
   to it by number ([Format changes](#format-changes-i-recommend), item 1).
2. **A step boundary races the end of a request.** The client has the response before the server has
   finished the request, so `mark` arrived before the `response` event in 3 runs out of 3 until the
   recorder was made to wait for requests in flight. The protocol should say who waits (item 2).
3. **The cost is per call, not per request.** About 50 ns per recorded call while recording. Invisible on
   a normal endpoint, a 30-fold slowdown on a method that does nothing but call itself. The plan's
   "lines only" mode is worth having, and so is a per-step cap on calls.
4. **.NET Framework is not tested at all.** The weave and the recorder are written so they should carry
   over (netstandard2.0 recorder, module initializer instead of a startup hook, both exercised here on
   .NET 10), but requests and SQL need different mechanisms there. See
   [.NET Framework 4.x](#net-framework-4x-untested).

## What was built

All of it is under `recorders/dotnet/`. About 1,600 lines of C# (fixtures aside) and 1,100 of test script.

| Path | What it is |
|---|---|
| `src/Veyr.Recorder/` | The runtime the woven code calls. **netstandard2.0, no package references.** Connects to the collector, buffers events, tracks the current call in an `AsyncLocal`, answers `mark` with `source` / `lines` / `marked`. |
| `src/Veyr.Weaver/` | Console tool (net10.0, Mono.Cecil 0.11.6, Roslyn 5.0.0 for source spans). Rewrites one assembly, in place with backups or to `--out <dir>`; `--restore` puts the originals back. |
| `src/Veyr.StartupHook/` | net8.0 assembly for `DOTNET_STARTUP_HOOKS`. Subscribes to `DiagnosticListener.AllListeners` for ASP.NET Core requests and EF Core / SqlClient commands. Uses reflection only, so it references neither. |
| `fixtures/Shop.Api/` + `fixtures/Shop.Pricing/` | ASP.NET Core 10 minimal API, EF Core 10.0.16 on SQLite, split over two assemblies. `OrderService.PlaceAsync` awaits `InventoryService.ReserveAsync`, which really yields (`await Task.Yield()`, then a configurable `Task.Delay`). Out-of-stock gives 409, unknown product 404. |
| `fixtures/Edge/` | A console program of awkward C#: iterators, async iterators, `async void`, `ValueTask`, lambdas, closures, local functions, generics, static abstract members, structs, records, try/catch/finally with returns inside, exception filters, `switch`, `goto`, ref returns, `Span<T>`, `stackalloc`, pointers. It prints what it computes. |
| `e2e/run.sh` | Builds everything, weaves copies under `out/`, runs every check below. |
| `e2e/fake-collector.mjs` | Node stand-in for the collector: `welcome`, `mark` on demand, every line appended to a `.jsonl`. Also runs on its own. |
| `e2e/e2e.mjs`, `e2e/edge.mjs` | The assertions. `e2e/bench.mjs` the overhead measurement. `e2e/ilverify.sh` ILVerify, woven against original. |

### What the weaver does to an assembly

1. Adds a class `<VeyrMap>` holding one `byte[]` per source file (a cell per line) and an `int Base`.
   Its static constructor allocates the arrays and calls `Rt.Register(byte[][], string)` with a text map
   of files (path as in the PDB, executable lines) and methods (file, line, end, name). `Register`
   returns the id of the assembly's first method, so several woven assemblies share one id space.
2. At every sequence point that has a real line: `VeyrMap.H<file>[line] = 1` (four instructions, no call).
   The instruction that carried the sequence point is reused as the first instruction of the store and
   its old content moves after it, so every branch, handler boundary and debug record that pointed at
   the line now lands on the counter.
3. Wraps each recorded method:

   ```
   previous = Rt.Enter(VeyrMap.Base + n);
   try { ...original body, each `ret` turned into `leave`... }
   finally { Rt.Leave(previous); }
   return result;
   ```

4. Makes the module initializer (`<Module>..cctor`) call `Rt.Boot()`.
5. Puts `Veyr.Recorder.dll` beside the assembly and adds it to every `*.deps.json` in the folder.
6. Takes each method's `line` and `end` from the source file, by parsing it with Roslyn and finding the
   innermost method, local function or lambda around the method's first statement. A PDB only knows
   statement lines, and for a method written the usual way the first statement is its `{`. If the file
   is missing, not C#, or the code is top-level statements, it falls back to the first and last
   statement lines.

Not recorded as calls, by choice, though their lines are counted: **constructors, property and event
accessors, finalizers, and methods that return by reference**. State-machine internals are never
recorded as calls; see [async](#how-async-is-handled-and-why).

## What works, with the evidence

`recorders/dotnet/e2e/run.sh --ilverify --bench` exits 0 and prints **72 `PASS` lines, 0 `FAIL`**. The
script keeps its output in `recorders/dotnet/out/run.log` (git-ignored; each run replaces it).
Environment: macOS arm64 (Apple M5 Pro), SDK 10.0.401, runtime 10.0.12, Node 24.10.

The main scenario is six steps against `Shop.Api`, run unwoven and then woven with the collector and
the startup hook, a `mark` after each step. It produced 392 events.

### The six things asked for

| | Claim | Checks that passed |
|---|---|---|
| a | Every event has the right shape | Every event of the Shop runs (418 across the main run and the no-hook run, plus the hook-only run) and all 2,169 of the Edge run pass `validateEvent`, imported from `packages/sdk/dist/index.js`. First line is `hello` with `v:0`, `provider:"dotnet"`, `process:"api"`, `kind:"server"` and the token. Every `t` is a Unix-epoch millisecond from the run. Ids are unique. |
| b | The order request's tree | `POST /orders` → `Program.Main.lambda` (`indirect:true`, parent the request) → `OrderService.PlaceAsync` → `InventoryService.ReserveAsync`. `StockPolicy.CanReserve`, called **after** `await Task.Yield()`, has `ReserveAsync` as parent. `PriceCalculator.Total` and `PlaceResult.Placed`, called after `PlaceAsync`'s await resumed, have `PlaceAsync` as parent. `PriceCalculator.Total` is in the second woven assembly and reports its own file. `PlaceAsync` reports line 9 (its signature) and end 32 (its closing brace). |
| c | Concurrent requests do not mix | Two overlapping `POST /orders` (each began before the other was answered, by `t`): each has its own complete chain, every one of the step's 14 calls descends from one of the two requests, and each tree has its own three SQL statements under the right calls. Then **30 at once**: 30 trees of one identical shape, 180 calls, none outside a tree, one `SELECT` under each tree's own `ReserveAsync`. |
| d | Lines per step | Step 2 (order placed): `OrderService.cs` line 29 (`db.Orders.Add`) ran, lines 18 and 19 (out of stock) did not. Step 4 (out of stock): 18 and 19 ran, 29 did not. Line 14 (unknown product) ran in no step. `source` is sent once per file and lists all three branches. Every line reported as ran is in the file's executable lines. |
| e | SQL under the right call | Under `ReserveAsync`: `SELECT … FROM "Products"` then `UPDATE "Products"`. Under `PlaceAsync`: `INSERT INTO "Orders"`. The 409 request ran exactly one statement, the `SELECT`. No effect names a parent that was not sent. |
| f | The app behaves the same | All 37 HTTP responses (status, content-type, body) are identical unwoven, woven and recorded, and woven with nothing set. |

The tree as recorded for step 2 (ids in brackets):

```
POST /orders [10]
  Program.Main.lambda [11]          <- options => options.UseSqlite(...), run by the container per request
  Program.Main.lambda [12]          <- the MapPost handler
    OrderService.PlaceAsync [13]
      InventoryService.ReserveAsync [14]
        StockPolicy.CanReserve [15]
      PriceCalculator.Total [16]
      PlaceResult.Placed [17]
```

Sample events:

```json
{"type":"request.in","id":"10","method":"POST","url":"/orders","t":1797279346259.57}
{"type":"call","id":"13","parent":"12","file":"recorders/dotnet/fixtures/Shop.Api/Services/OrderService.cs","line":9,"end":32,"name":"OrderService.PlaceAsync","t":1797279346263.25}
{"type":"source","file":"recorders/dotnet/fixtures/Shop.Api/Services/OrderService.cs","executable":[7,[10,14],[16,19],22,[29,32],[35,38]]}
{"type":"lines","file":"recorders/dotnet/fixtures/Shop.Api/Services/OrderService.cs","ran":[7,[10,12],16,22,[29,32]]}
```

### Also verified

- **Valid IL.** ILVerify 9.0.9 on all four woven assemblies against their originals: `Shop.Api` Debug
  and Release verify clean, woven and unwoven. `Edge` has 8 (Debug) and 7 (Release) errors woven, every
  one of them also in the original (pointers, `stackalloc`, static abstract calls: C# that ILVerify
  never accepts). Weaving added no error to any method.
- **Same behaviour on the awkward shapes.** `Edge` prints 51 lines; woven and unwoven output is
  byte-identical, Debug and Release.
- **The rewritten PDB is right**, at least for stack traces: `Edge` prints the line numbers of a stack
  trace (`Deeper@765,Thrower@745,ThrowLine@753`) and they are the same woven and unwoven.
- **Call trees on the awkward shapes** (`e2e/edge.mjs`, 18 checks): after an exception unwinds two
  recorded frames the next call has the catching method as parent, and the same past an `await`;
  `Task.WhenAll` of four deliberately interleaved branches gives each `BranchAsync` exactly its own two
  `Leaf` calls; `Task.Run`, `async void` and `ConfigureAwait(false)` keep the right parent; recursion
  2,001 deep is one chain of 2,001 calls; lines inside iterators, catch blocks, filters, a static
  constructor and a setter are counted.
- **Names.** `Program.Main` for top-level statements, `Lambdas.Counter.lambda`, `Lambdas.Factorial.Go`
  (local function), `Box.Map` (generic type), `Point.op_Addition`.
- **Nothing set, nothing happens.** Woven app with no `VEYR_COLLECTOR`: same 37 responses.
- **Collector absent or dying.** `VEYR_COLLECTOR` pointing at a closed port: the app starts and answers.
  Collector drops the connection mid-run: the app keeps answering; the recorder goes quiet and closes
  its socket.
- **Module initializer alone.** Woven app, collector, **no startup hook**: `hello`, calls and lines
  arrive and `PlaceAsync → ReserveAsync` is linked. No `request.in` and no SQL, as expected. This is the
  route .NET Framework needs (shown here on .NET 10 only).
- **Startup hook alone.** The unwoven app with only the hook: `request.in`, `response` and three SQL
  effects whose parent is the request. Useful as a cheap mode.
- **`x-veyr-link`.** A request sent with that header (the one `packages/veyr/src/node/runtime.ts` reads)
  carries it as `link` on `request.in`.
- **Files outside the root.** With `VEYR_ROOT` set to a directory the sources are not under, only
  `hello` and `marked` are sent.
- **Weaver housekeeping.** A second weave is refused. `--restore` on both assemblies gives back a folder
  that `diff -r` finds identical to the original. An assembly with no PDB is refused with exit 1 and left
  untouched. `--out` leaves the source untouched.
- **deps.json is required.** Run by hand: a woven app with `Veyr.Recorder.dll` in its folder but not in
  its `deps.json` dies at startup with `FileNotFoundException` from `<Module>..cctor`. So does one with
  the entry but no file.

## What does not work, or was skipped

Recorded differently from what a reader might expect:

- **`indirect` is an approximation.** It is `true` when the parent is a request or there is no parent.
  A method the framework invokes *beneath a recorded call* is reported as a direct call. The case that
  will be seen: a woven middleware lambda that calls `next()` becomes the direct parent of the endpoint
  handler. Not exercised by the fixture. A fix exists (see
  [next steps](#what-i-would-do-next-in-order)).
- **Lambdas are all called `X.lambda`.** The two lambdas under the request above are told apart only by
  `line`. Roslyn is already in the weaver and could name a lambda after what it is passed to
  (`MapPost("/orders")`); not done.
- **Iterators.** `yield` methods are one call, made when the method is called. The body runs later, in
  whoever enumerates, so calls made inside the body get the enumerating method as parent, not the
  iterator. Same for `async` iterators. Verified only that the call exists once and the lines count; no
  test has an iterator body that calls a recorded method.
- **Lines, not statements.** `if (x) throw …;` on one line counts as run when only the `if` ran.
- **Only the first line of a multi-line statement** is in `source` and `lines`. A three-line LINQ chain
  is one executable line. The alternative (the whole span) marks a lambda body as run when only the
  statement around it ran. This needs a decision in the format, see below.
- **A call has no end and no outcome.** The format has no field for either, so `Leave` sends nothing.
- **Top-level statements** get `line`/`end` from their first and last statement, not the whole file.

Not built:

- **`request.out`** for `HttpClient`. The same hook can subscribe to `HttpHandlerDiagnosticListener`.
- **SQL parameters.** Only the command text is sent.
- **`rows`, `exchange`, scenario and step events.** Not a recorder's job in this design.
- **A request that ends in an unhandled exception.** Untested; the status seen at
  `HttpRequestIn.Stop` may still be 200 when Kestrel is about to send 500.

Limits of the weaver as it stands:

- **Portable PDB beside the assembly only.** Embedded PDBs and Windows PDBs are not read. Without a PDB
  the weaver refuses.
- **Paths are taken from the PDB** and made relative to `VEYR_ROOT` at run time. Given `--root` (as
  `veyr record` gives it), the weaver looks for a path outside the root under it by the end of the path
  (`SourceRoot`), which covers another spelling of the same folder and a `PathMap` (checked in `run.sh`
  with `Z:\app\`). A deterministic CI build's `/_/src/…` is a `PathMap` too; not tried on its own.
- **Generated code is skipped by path** (`/obj/`, `*.g.cs`). Razor views were not tried.
- **One assembly per invocation.** The caller chooses which to weave; there is no "weave everything of
  mine in this folder".
- **Not tried:** ReadyToRun images, single-file publish, trimmed or AOT apps (AOT cannot work),
  strong-named assemblies, VB or F#, Windows paths, a test host (`dotnet test`) as the process.

Limits of the recorder as it stands:

- **Handshake on the application's thread.** `Rt.Boot` connects and waits for `welcome` synchronously,
  bounded at 1 s to connect and 2 s for `welcome`. A refused connection returns at once (verified); a
  collector that accepts and then says nothing costs the app up to 3 s at startup (not tested).
- **A full buffer drops events.** The limit is 2 million; past it events are counted and dropped, and
  the count goes only to stderr under `VEYR_DEBUG=1`. A dropped call leaves its children with a parent
  that was never sent. Seen for real in an early benchmark run: 8.3 million dropped.
- **`mark` is answered up to 250 ms late** (`VEYR_MARK_SETTLE_MS`) when a request is in flight. A
  long-lived request (server-sent events, WebSocket) would make every mark wait the full time.
- **The JSON reader is three regular expressions.** Fine for `welcome` and `mark`, not a parser.
- **SqlClient subscription is untested.** `SqlClientDiagnosticListener` is subscribed, with a guard
  against reporting a command twice when EF Core runs over SqlClient, but there was no SQL Server here.
  Only EF Core's own `CommandExecuting` event, on SQLite, was exercised.
- **`VEYR_PROCESS`** is my invention for the `process` in `hello` (default: the entry assembly's name).

## How async is handled, and why

The whole mechanism is one `AsyncLocal<Frame>` holding the current call, and it needs **nothing
async-specific in the woven code**.

The C# compiler turns `async Task Foo()` into a small *kickoff* method, still named `Foo`, that creates
a state machine and calls `builder.Start`, plus the state machine's `MoveNext`, which holds the body.
The kickoff carries `[AsyncStateMachine(typeof(<Foo>d__3))]`.

- The **kickoff** is wrapped like any other method: `Enter` before, `Leave` in a finally. Its name comes
  from the kickoff, its `line`/`end` from the source around `MoveNext`'s first statement. So there is
  exactly one `call` per invocation of `Foo`, however many times `MoveNext` resumes.
- **`MoveNext`** gets line counting only. No enter, no leave.

Why parents come out right:

1. `Enter` sets the `AsyncLocal` to the new frame **before** `builder.Start` runs the first part of
   `MoveNext`, so anything called before the first `await` sees `Foo` as current.
2. When `MoveNext` reaches an `await` that is not complete, the awaiter captures the `ExecutionContext`,
   and with it the `AsyncLocal` value. At that moment the value is `Foo`'s frame: any callee has already
   put it back in its own `finally`.
3. The continuation runs under the captured context, on whatever thread. Current is `Foo` again.
4. Back in the caller, the kickoff's `finally` restores the caller's frame.

Two requests never share a value because each runs in its own `ExecutionContext`, which is the same
reason `Activity.Current` works. The request itself gets into the picture the same way: the startup
hook's callback for `Microsoft.AspNetCore.Hosting.HttpRequestIn.Start` runs synchronously inside
Kestrel's request loop, before the application is invoked, so the frame it sets flows into the pipeline.

Why this and not the alternatives:

- **A thread-static stack** is wrong the moment a continuation runs on another thread, or inline on the
  stack of whoever completed the task.
- **Instrumenting `MoveNext`** (resume and suspend events, a frame stored in the state machine) is what
  profilers do. It is more IL, struct state machines in Release builds make it delicate, and it buys
  nothing here because the format wants one `call` per invocation and no end time.
- **A mutable box in the `AsyncLocal`** (set once per request, mutate after) avoids the allocation per
  call but breaks `Task.WhenAll`: forked flows share the box. The four-branch test in `Edge` would fail.

The price is one `AsyncLocal` write on enter and one on leave, each allocating a new `ExecutionContext`.
That is most of the 50 ns below.

## Overhead

`e2e/bench.mjs`: Release build, requests one after another on one connection, median of 5 rounds after
a warm-up, collector connected and reading but not storing. One machine, one sitting; a rough number.

| | `GET /products` (1 SQL, 2 calls) | `POST /orders` → 409 (1 SQL, 6 calls, one thread hop) | `GET /bench/fib/22` (57,313 calls, no I/O) |
|---|---|---|---|
| unwoven | 0.313 ms | 0.244 ms | 0.095 ms |
| hook only | 0.291 ms | 0.248 ms | 0.101 ms |
| woven, idle (nothing set) | 0.332 ms | 0.208 ms | 0.458 ms |
| woven, recording | 0.290 ms | 0.238 ms | 2.948 ms |

The table is the last of five runs of the benchmark; the ranges below are over all five.

- **Ordinary endpoints: no difference I can measure.** Over the five runs, "woven, recording" against
  unwoven ranged from −11 % to +2 % on `GET /products` and from −5 % to +15 % on `POST /orders`.
  "Woven, idle" against unwoven, which should be nearly nothing, ranged just as widely (−15 % to +7 %).
  The noise is about ±10 % and the effect is inside it. Roughly 3,500 requests per second either way.
- **Per recorded call: about +50 ns while recording** (49 to 53 across the five runs) **and +6 to +8 ns
  idle**, from the `fib` column. Unwoven, that method costs under 2 ns a call, so it becomes about 30
  times slower recording and 4 to 5 times slower idle (0.43 to 0.53 ms against 0.10). That is the worst case: all calls, no work.
- **Throughput of the pipe:** 3.7 to 4.6 million events per second reached the collector on localhost
  when it did nothing but split lines. The real collector will be the slower side.
- **Volume:** the recording run sent 6,995,024 lines; a `call` line averages 179 bytes.

## .NET Framework 4.x (untested)

**Nothing in this section was run.** There is no .NET Framework on macOS. What follows is reasoning,
marked by how sure I am. The same work as a list of pieces to build, each with its place in the
code and the check that says it is done, is in [dotnet-work.md](dotnet-work.md), "The Framework
pieces".

What should carry over unchanged:

- **The weave.** Cecil reads and writes Framework assemblies; the state machines and
  `AsyncStateMachineAttribute` come from the compiler, not the runtime, and exist from 4.5. The
  rewritten IL uses nothing newer than arrays, a static field and try/finally. *Confident.*
- **The recorder.** It is netstandard2.0 with no package references and uses `AsyncLocal<T>` (4.6+),
  `Socket`, `Thread`, `Stopwatch`. On 4.7.2+ a netstandard2.0 assembly should load with no extra files.
  *Fairly confident; to remove the doubt, multi-target it `net472;netstandard2.0`, which costs nothing.*
- **Loading the recorder without a startup hook.** The weaver already makes the module initializer call
  `Rt.Boot()`, and the "module initializer alone" check above shows that is enough to connect and record
  calls. The Framework's CLR runs module initializers too (IL-weaving tools have relied on that for
  years). `bin\` is probed for `Veyr.Recorder.dll`, so there is no deps.json step. *Confident about the mechanism, untested on the Framework.*
- **Parents across `await`.** `AsyncLocal` flows with `ExecutionContext` on 4.6+ the same way.
  *Confident inside one async method chain; see the next list for ASP.NET.*

What is different and needs building:

- **PDBs.** Old-style Framework projects default to Windows PDBs. Cecil reads those only on Windows,
  through `Mono.Cecil.Pdb`. Either require `<DebugType>portable</DebugType>` (the runtime reads portable
  PDBs from 4.7.1) or run the weaver on Windows with the native reader. *Known Cecil behaviour.*
- **Requests.** No `DiagnosticListener` in `System.Web`. The equivalent is an `IHttpModule`
  (`BeginRequest` / `EndRequest`) in a small net472 assembly dropped into `bin\` and registered with
  `[assembly: PreApplicationStartMethod]` calling `HttpApplication.RegisterModule` (4.5+), so there is
  no web.config edit. *Standard technique; not tried.*
- **The request as parent.** The risky part. Classic ASP.NET does not promise that an `AsyncLocal` set
  in `BeginRequest` is still there when the handler runs: the pipeline can move between threads without
  carrying `ExecutionContext`. `HttpContext.Current` does survive. So the module should put the request
  frame in `HttpContext.Items`, and `Enter` should fall back to it when the `AsyncLocal` is empty
  (a delegate the module installs, so the recorder still does not reference `System.Web`).
  *This is the first thing to prove on Windows.*
- **SQL.** There is no diagnostics channel in the Framework's `System.Data.SqlClient`. By how the app
  talks to the database:
  - **EF6:** `DbInterception.Add(IDbCommandInterceptor)`, a global registration. Gives text and
    parameters, sync and async. *Confident it exists and fits.* (An earlier version of this note
    said the recorder could register it "by reflection". It cannot: the interceptor is a class
    that implements an EF6 interface, so it has to be compiled against `EntityFramework.dll`, in a
    small assembly of its own. See [dotnet-work.md](dotnet-work.md), F3.)
  - **Raw ADO.NET and Dapper:** have the weaver rewrite the *call sites*: `callvirt
    DbCommand::ExecuteReader` (and `ExecuteNonQuery`, `ExecuteScalar`, the async forms) become calls to
    a recorder shim that reports the text and then makes the real call. This covers the app's own
    assemblies; for Dapper, weave `Dapper.dll` too, call sites only. *A design, not something I have
    seen done; strong-named Dapper needs the check below.*
  - **`Microsoft.Data.SqlClient`** on the Framework: check whether its diagnostic listener is present
    there before building anything. *I do not know.*
- **IIS Express.** Weave `bin\` after the build and before starting `iisexpress.exe`; ASP.NET shadow
  copies from `bin\`, so nothing is locked. Environment variables reach the worker when the runner
  starts `iisexpress.exe` itself. If something else starts it (Visual Studio), the recorder needs a
  second way to find the collector, such as a small file in `bin\`. *Assumed.*
- **Strong names.** Weaving invalidates the signature. Modern .NET does not check. The Framework skips
  the check for full-trust applications by default, so it should load, but a GAC-installed or
  partially trusted assembly will not. *Assumed.*
- **Cost.** `AsyncLocal` writes are slower on the Framework than on modern .NET, so expect the per-call
  figure to be worse than 50 ns. *Unmeasured.*
- **Runtime-compiled Razor views** are not in any assembly the weaver sees.

## Format changes I recommend

1. **A function table.** `{"type":"fn","fn":7,"file":…,"line":…,"end":…,"name":…}` once, then
   `{"type":"call","id":…,"parent":…,"fn":7,"t":…}`. Cuts a call from about 180 bytes to about 50 and
   removes the repeated strings from every consumer. Keep the long form valid for hand-written
   providers.
2. **Say who waits at a step boundary.** Either "a provider finishes requests in flight, within a bound,
   before `marked`" (what the spike does, 250 ms), or the collector files events by `t` instead of by
   arrival. Counters cannot be filed by `t`, so I prefer the first, written into the protocol.
3. **Define `lines` for a multi-line statement:** first line only (the spike) or the whole span. Both
   providers must agree or "Never ran" will differ by language.
4. **Loosen or sharpen `indirect`.** A weaver cannot tell "called by a framework beneath a recorded call"
   without extra work. Either define it as "the parent is not a recorded call", or keep the strict
   meaning and accept that providers approximate.
5. **A way to report loss:** `{"type":"dropped","count":N}` or a general `warning` event. A recording
   that silently lacks a million calls is worse than one that says so.
6. **Settle three small things the two documents disagree on.** `docs/plan.md` says timestamps are
   microseconds, `format.ts` and this recorder use milliseconds with fractions. The plan's `call` has
   `start`, the format has `line`. The plan's `hello` has `sends`, the format does not; the recorder
   does not send it.
7. **Name the link header in the format.** The plan says `traceparent`, the Node provider reads
   `x-veyr-link`; the hook reads `x-veyr-link`. With `traceparent`, ASP.NET Core has already parsed it
   by the time the hook is called.
8. **A standard variable for the process name.** I used `VEYR_PROCESS`.
9. **Optional `end` time or outcome on a call**, if the sequence view should ever show a throw.

## What I would do next, in order

1. Prove the Framework request-parent question on Windows (above). It is the only part of the design
   that could still force a change.
2. Per-thread buffers and the function table, then measure again. The lock on one shared buffer is the
   obvious contention point and was not stressed with parallel CPU-bound load.
3. A per-step call cap or repeat-collapsing ("`Fibonacci.Of` × 57,312 under this parent"), and the
   "lines only" mode.
4. Exact `indirect`: before each call instruction whose target is in a woven assembly, set a
   thread-static flag; `Enter` reads and clears it. Set means a recorded method called this one directly.
5. Path mapping for deterministic builds; embedded PDBs; weaving a whole folder by a `sources` pattern.

## Rerunning

```bash
# needs: .NET SDK 10, Node 22+, and packages/sdk built (pnpm --filter ./packages/sdk build)
recorders/dotnet/e2e/run.sh                      # build, weave, all functional checks
recorders/dotnet/e2e/run.sh --ilverify --bench   # the same, then ILVerify and the overhead table

# pieces, after run.sh has built and woven into recorders/dotnet/out/
node recorders/dotnet/e2e/e2e.mjs                # the Shop scenario and its assertions
node recorders/dotnet/e2e/edge.mjs               # the Edge fixture's recorded tree
node recorders/dotnet/e2e/bench.mjs              # overhead
E2E_SETTLE_MS=0 node recorders/dotnet/e2e/e2e.mjs   # shows the step-boundary race: one check fails

# by hand
dotnet recorders/dotnet/src/Veyr.Weaver/bin/Release/net10.0/Veyr.Weaver.dll <App.dll>            # weave in place
dotnet recorders/dotnet/src/Veyr.Weaver/bin/Release/net10.0/Veyr.Weaver.dll <App.dll> --restore  # undo
node recorders/dotnet/e2e/fake-collector.mjs --out events.jsonl --root "$PWD"   # prints VEYR_COLLECTOR=…
VEYR_COLLECTOR=… VEYR_ROOT="$PWD" VEYR_DEBUG=1 \
  DOTNET_STARTUP_HOOKS="$PWD/recorders/dotnet/src/Veyr.StartupHook/bin/Release/net8.0/Veyr.StartupHook.dll" \
  dotnet <App.dll>
```

`--ilverify` installs `dotnet-ilverify` 9.0.9 into `recorders/dotnet/.tools` on first use (version 10
of the tool does not install with SDK 10.0.401). Everything the scripts write goes to
`recorders/dotnet/out/`, which is git-ignored along with `.tools/`, `bin/` and `obj/`. The repository's
`.prettierignore` already excludes `recorders/`; the `.mjs` files there have not been run through the
repository's ESLint.

## Checked against the real collector

The checks above use a stand-in collector. Afterwards the woven shop was recorded through
`veyr record` itself, with the real collector, builder and page, and no change to any of them:

```bash
recorders/dotnet/e2e/run.sh                       # builds and weaves into out/woven
cd recorders/dotnet/e2e/real
node ../../../../packages/veyr/dist/cli.js record # page: recorders/dotnet/out/real/site/index.html
```

Result: 2 scenarios, 4 steps, 7 C# files, no problems reported. The sequence for the order step
reads `Program.Main.lambda → OrderService.PlaceAsync → InventoryService.ReserveAsync → SELECT
Products, StockPolicy.CanReserve, UPDATE Products`, then `PriceCalculator.Total`, `INSERT Orders`,
`PlaceResult.Placed`, and the 201. The code drawer shows the C# source with the lines that ran.

Since then: `veyr record` weaves for you (`dotnet.weave` in the config; it rewrites the build
output in place and puts it back afterwards). Still true: nothing here has run on .NET Framework.

