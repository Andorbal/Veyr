# Setting up a .NET project, and a Windows machine

This is a field guide for the parts of Veyr that have not been run where they are needed: on a
Windows machine of your own, on a real .NET application, and on .NET Framework. It says what to install, what to write,
what you should see at each stage, and what to bring back when a stage fails. A failure here is a
finding, not a mistake on your side.

It was first written for a person who would carry findings back to whoever works on Veyr. If you
are both, the one at the machine *and* the one who changes Veyr, read
[dotnet-work.md](dotnet-work.md) first: it gives the order of work, how to turn a finding into a
change, and what the .NET Framework part still needs. Where this guide says "bring back", that is
what to write down for yourself and for Andrew; where it shows `veyr explore`, which needs a person
at the browser, an agent uses a script or a Playwright test instead
([using-veyr.md](using-veyr.md), Paths B and C).

## What has been checked, and what has not

| | State |
|---|---|
| Veyr's command line on macOS | Checked on every commit (`pnpm check`) |
| Veyr's command line on **Windows** | Checked in CI on every pull request, on the fixtures only (Windows Server 2025, Node 24, .NET 10): `pnpm check` and the complete .NET check, which include the four checks of Part 1. Never on a person's machine: Part 1 is still the first thing to do on yours |
| Modern .NET (ASP.NET Core, EF Core on SQLite), one small fixture, macOS | Checked: calls, lines, requests, SQL, a browser linked through to C# |
| Modern .NET on a **real application** | **Never run.** Part 2 |
| SQL through `Microsoft.Data.SqlClient` / `System.Data.SqlClient` without EF Core | Subscribed to, **never run** (there was no SQL Server) |
| **.NET Framework 4.x**, a web application | **Never run, and only partly built.** Part 3 says what to expect |
| NUnit tests as the source of steps (NUnit 3, 4, 5), on modern .NET and on .NET Framework 4.8, one test project or a solution's many at once | Checked on fixtures on Linux (`dotnet test`; `nunit3-console` under Mono for .NET Framework). On Windows by the CI job: .NET Framework 4.8 through `dotnet test` and through `nunit3-console` with its agent process, and `dotnet test` on a solution. **Never run on a real project.** [using-veyr.md](using-veyr.md), Path D, is the procedure |
| C# test projects in xUnit, MSTest, Reqnroll, SpecFlow as the source of steps | **Not built.** Part 4 lists what is needed to build it |

Do the parts in order. Each one removes a doubt the next one depends on.

For the plain procedure of setting a project up (which path, which files, what to check), see
[using-veyr.md](using-veyr.md). This guide is about the places where that procedure has never run.
After any recording, `veyr report` prints what was recorded as text: paste that, not the page.

## Part 1: Veyr itself on this machine

### Install

- **Git**.
- **Node 22.15 or later** (`node --version`).
- **The .NET 10 SDK** (`dotnet --version`). It builds and runs the weaver, whatever your application
  targets. It installs beside other SDKs and Visual Studio without disturbing them.

### Build

PowerShell (on macOS or Linux, the same with forward slashes):

```powershell
git clone https://github.com/Andorbal/Veyr.git C:\work\veyr
cd C:\work\veyr
git switch bootstrap-core        # until it is merged to main
corepack enable                  # provides pnpm; if there is no corepack: npm install -g pnpm
pnpm install
pnpm build
dotnet build -c Release recorders\dotnet\src\Veyr.Weaver
dotnet build -c Release recorders\dotnet\src\Veyr.StartupHook
pnpm exec playwright install chromium
```

The rest of this guide writes `veyr` for `node C:\work\veyr\packages\veyr\dist\cli.js`. To have that
as a command in PowerShell for the session:

```powershell
function veyr { node C:\work\veyr\packages\veyr\dist\cli.js @args }
```

### Check

Run these four, in this order, from `C:\work\veyr`. Each prints one line when it passes.

| Command | Passes with | What it proves |
|---|---|---|
| `pnpm test` | `Tests  … passed` | The parts with no process or browser involved |
| `node fixtures\check.mjs` | `fixtures: ok` | Recording a Node app: through HTTP, through Playwright, and through `veyr explore` |
| `dotnet build recorders\dotnet\fixtures\Shop.Api` then `node recorders\dotnet\e2e\record.mjs` | `PASS  veyr record weaves, records and restores the .NET fixture` | Weaving in place, the startup hook, restoring the build output |
| `node recorders\dotnet\e2e\browser.mjs` | `PASS  a click in the browser is linked through to C# and SQL` | The whole chain on modern .NET |

All four pass in CI on a clean Windows runner. **If one fails on your machine, stop there and bring
back its full output**: the difference between your machine and the runner is the finding. The
places where the two are most likely to differ:

- An application Veyr started is still running afterwards (look for a leftover `node` or `dotnet`
  process, or a port still in use). Antivirus or a locked file can get in the way of stopping a
  process tree and of putting the original assemblies back.
- "0 files" or nothing recorded: a repository on another drive than the one Veyr is on, a path with
  a space in it, or a folder reached through a junction or a mapped drive. When a `.pdb` names its
  files under another spelling of the folder, `veyr record` looks for them under the repository root
  and prints `source paths: …` lines that say what it found and what it did not.
- `npx` cannot start a tool that pnpm installed (`Cannot find module '…\@playwright\test\cli.js'`):
  use `pnpm exec` in a pnpm project.

Three faults were found and fixed by the first CI runs on Windows: the build script built nothing
(single quotes in a `package.json` script), every step named Veyr's own file as its source
(Windows stack frames were misread), and `npx` could not start Playwright in the fixtures.

`recorders/dotnet/e2e/run.sh` (the complete .NET check, 70 or so assertions) is a bash script. On
Windows it runs under Git Bash, which Git for Windows installs: open a Git Bash window and run it
there. CI runs it that way. Anyone changing Veyr runs it, and `pnpm check`, before a commit
([dotnet-work.md](dotnet-work.md), "The gate on Windows").

## Part 2: a modern .NET application (ASP.NET Core)

### What you need to know about the application first

1. **Which assemblies are yours.** Only your own code is rewritten: `Shop.Api.dll`,
   `Shop.Domain.dll`. Not `Newtonsoft.Json.dll`, not Microsoft's.
2. **Where they are built to**, for the configuration you run: usually
   `src\<Project>\bin\Debug\<framework>\`. The web project's folder holds a copy of every project it
   references, and that copy is the one that runs.
3. **How the application is started**, as one command that does not build: `dotnet run --no-build
   --project …`, or `dotnet <App>.dll`.
4. **A URL that answers once it is up.** Any URL will do, a 404 counts.
5. **Its target framework is .NET 8 or later.** The startup hook is built for .NET 8 and will not
   load into an older runtime; the application would fail to start. If yours is older, say so: the
   hook needs a second build target.

### Where the Veyr files go

A .NET repository usually has no `package.json`, and `veyr explore` and Playwright need one. Keep
everything Veyr needs in one folder inside the repository:

```powershell
cd C:\src\your-app
mkdir veyr; cd veyr
npm init -y
npm install --save-dev @playwright/test
npm install --save-dev C:\work\veyr\packages\sdk      # only if you will script scenarios (below)
```

To keep it out of the repository for now, add a line `veyr/` to `.git\info\exclude`.

### The config

`veyr\veyr.config.json`. Paths are relative to this file.

```json
{
  "dotnet": {
    "weave": ["../src/Shop.Api/bin/Debug/net8.0/Shop.*.dll"]
  },
  "processes": {
    "api": {
      "run": "dotnet run --no-build --no-launch-profile --project ../src/Shop.Api",
      "env": { "ASPNETCORE_URLS": "http://127.0.0.1:5080", "ASPNETCORE_ENVIRONMENT": "Development" },
      "ready": "http://127.0.0.1:5080/"
    }
  },
  "sources": { "include": ["**/*.cs", "**/wwwroot/**/*.js"] }
}
```

- **`dotnet.weave`**: globs for your assemblies. `*`, `?` and `{a,b}` match within a name, `**`
  matches any depth. Name the copies in the folder the application runs from.
- **`processes.<name>.run`**: runs through the system's shell (`cmd.exe` on Windows), so write it
  as you would type it there. Put environment variables in `env`, not in front of the command.
  `--no-launch-profile` makes `dotnet run` ignore `launchSettings.json`, so the URL and the
  environment come from `env` alone.
- **`processes.<name>.readyTimeout`**: seconds to wait for `ready` to answer. Default 60; a large
  application may need more.
- **`sources.include`**: which files count as your code, relative to the repository root. The
  defaults expect a `src/`, `app/` or `lib/` folder; `**/*.cs` is the safe choice for .NET.
  `bin/` and `obj/` are always left out, and so are folders named `test`, `tests`, `e2e`, `dist`,
  `build` or `coverage`.
- A database: use one you can throw away. Everything the scenarios do, they really do.

### Build, then record

```powershell
cd C:\src\your-app
dotnet build                       # Debug, with .pdb files: the default
cd veyr
veyr explore http://127.0.0.1:5080/
```

A browser window opens. Use the application for a minute, then close the window. (An agent cannot
do this part: give `steps` a script or a Playwright test, as under "Other ways to supply the
steps", and run `veyr record`. The lines below are the same but for the browser one.) Expect, in
order:

```
veyr: recording 2 .NET assemblies: Shop.Api.dll, Shop.Domain.dll
veyr: starting api: dotnet run --no-build …
veyr: a browser is open. Use the application, then close the window to finish.
veyr: 1 scenarios, 6 steps, 41 files

Page: C:\src\your-app\veyr\.veyr\site\index.html
```

Open the page yourself; Veyr never opens it. In a step where you clicked something that saves, the
**Sequence** tab should read: the click, your page's JavaScript (if it is under `wwwroot`), the
request, your C# methods, the SQL, the reply.

To review a change instead of touring, add `--base main` (any git ref): lines the change wrote are
marked, and changed lines that no step ran are listed.

### Other ways to supply the steps

- **Playwright tests you already have** (TypeScript or JavaScript): add
  `"steps": { "run": "npx playwright test --workers 1" }` and use `veyr record`. Playwright for .NET
  (tests written in C#) is not supported: Veyr hooks the Node test runner.
- **A script**, for an API with no pages. Each request you want to see is a step:

  ```js
  // veyr/scenarios.mjs      config: "steps": { "run": "node scenarios.mjs" }
  import { connect } from '@veyr/sdk';

  const veyr = connect({ provider: 'scenarios', kind: 'runner' });
  await veyr.ready;
  await veyr.scenario('A customer places an order', async () => {
    await veyr.step('GET /products', () => fetch('http://127.0.0.1:5080/products'));
    await veyr.step('POST /orders', () =>
      fetch('http://127.0.0.1:5080/orders', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ productId: 1, quantity: 2 }),
      })
    );
  });
  await veyr.close();
  ```

- **Your C# tests** (`dotnet test`): not yet. See Part 4.

### When it does not look right

| What you see | Likely cause | Try |
|---|---|---|
| `dotnet.weave: "…" names no assembly` | The glob does not match, or the project is not built | `dir` the folder; build; check the framework folder name |
| `… not recorded: … its .pdb is a Windows PDB, which cannot be read` | An old-style .NET Framework project | Build with `/p:DebugType=portable` (Part 3) |
| `… not recorded: Could not find file '…X.pdb'` | No portable `.pdb` beside the assembly | Build Debug. If the project sets `DebugType` to `embedded`, `full` or `none`, set it to `portable` for this build |
| The application will not start under `veyr record`, but starts by hand | The startup hook cannot load (target framework below .NET 8), or the woven assembly was refused | Run again with `VEYR_DEBUG=1` set and keep the output |
| C# calls are missing, requests and SQL are there | The assemblies that ran are not the ones that were woven, or a build ran after weaving | Use `--no-build`; point `weave` at the folder the app runs from |
| Requests and calls are there, SQL is missing | The app does not use EF Core, and the `SqlClient` listener (never run) did not report | Note the data access library and its version: it decides what to build (`docs/plan.md`, "What to do next", item 2) |
| `0 files`, or C# files missing from the page | `sources.include` does not match, or a `source paths: … are not under the repository root` line says the `.pdb` names files Veyr could not find in the checkout | Use `**/*.cs`; read that line |
| Steps are there but the C# under them is empty, and it worked a moment ago | A previous run was killed hard and left the app running on the port | Stop the leftover process |
| Recording is very slow in one step | A method called tens of thousands of times: each recorded call costs about 50 ns and an event | Leave the assembly that holds it out of `weave` |

`VEYR_DEBUG=1` makes the .NET recorder say on stderr what it connected to and what it dropped. In
PowerShell: `$env:VEYR_DEBUG = "1"` before the command.

To see everything the weaver says about one assembly, run it by hand on a **copy** (`--out` writes
elsewhere and leaves the original alone):

```powershell
dotnet C:\work\veyr\recorders\dotnet\src\Veyr.Weaver\bin\Release\net10.0\Veyr.Weaver.dll `
  src\Shop.Api\bin\Debug\net8.0\Shop.Api.dll --out $env:TEMP\woven
```

It prints how many methods are recorded and how many it skipped, with the reason for each kind.

### If a recording is interrupted

Veyr puts the original assemblies back when the run ends, and on Ctrl-C. If the machine or the
terminal dies in between, the woven assemblies stay, with the originals beside them as
`*.veyr-orig`. The next `veyr record` restores them before it starts. To restore by hand: `dotnet
build` after deleting `bin`, or run the weaver with `--restore` on each assembly.

## Part 3: .NET Framework 4.x

Nothing here has run. What exists was built for modern .NET and is expected, by reasoning, to carry
over in part. The purpose of a first session is to find out which part.

### What to expect today

| | Expectation |
|---|---|
| Rewriting the assemblies | Should work, **if the `.pdb` files are portable** (below) |
| C# calls and the lines that ran | Should appear: the rewritten assembly loads the recorder itself, no startup hook needed. Needs .NET Framework 4.7.2 or later |
| Requests arriving at the server | **Will not appear.** Classic ASP.NET has no equivalent of the events the hook listens to; an HTTP module has to be written |
| SQL | **Will not appear.** The route depends on how the app reaches the database (EF6, Dapper, raw ADO.NET) |
| A click linked through to the C# it caused | **Will not link**, because that link is the request. C# calls will appear in the right step, but as separate chains beside the browser's |
| Razor views compiled at run time | Not seen: they are in no assembly on disk |

So the first Framework page, if all goes well, shows per step: the screen, the browser's requests
with their bodies, the C# methods that ran with who called whom, the lines that ran, and the changed
lines that never ran. It will not yet draw one arrow from the browser into the server.

### Portable PDBs

Old-style Framework projects write Windows PDBs, which the weaver cannot read. In each project you
want recorded, for the Debug configuration:

```xml
<PropertyGroup Condition="'$(Configuration)' == 'Debug'">
  <DebugType>portable</DebugType>
</PropertyGroup>
```

Visual Studio 2017 (15.3) or later builds this. Stack traces and the debugger keep working on
4.7.1 and later. If you would rather not change project files yet, pass it on the command line for
one build: `msbuild YourApp.sln /restore /p:DebugType=portable /p:Configuration=Debug`.

`msbuild` is on the PATH only in "Developer PowerShell for VS". What to install, how to find
`msbuild` from any shell, and restoring packages are in [dotnet-work.md](dotnet-work.md), "What
the machine needs". With a Windows PDB the weaver says `its .pdb is a Windows PDB, which cannot be
read`.

### The config, with IIS Express

```json
{
  "dotnet": { "weave": ["../src/Shop.Web/bin/Shop.*.dll"] },
  "processes": {
    "web": {
      "run": "\"%ProgramFiles%\\IIS Express\\iisexpress.exe\" /path:\"%CD%\" /port:5080",
      "cwd": "../src/Shop.Web",
      "ready": "http://localhost:5080/"
    }
  },
  "sources": { "include": ["**/*.cs", "**/Scripts/**/*.js", "**/wwwroot/**/*.js"] }
}
```

- A web application's assemblies are in `bin\` directly, not `bin\Debug\…`.
- IIS Express wants an absolute path. `cwd` makes the web project's folder the current one, and
  `%CD%` is how `cmd.exe` spells "the current folder". Use `%ProgramFiles(x86)%` for the 32-bit IIS
  Express if the application needs it.
- Veyr must be what starts IIS Express: the recorder finds the collector through an environment
  variable, which a site started from Visual Studio will not have.
- A console or OWIN self-hosted application is simpler: `"run": "..\\src\\App\\bin\\Debug\\App.exe"`.
- Scripts served from a folder that is not named `wwwroot`, `public` or `static` (the classic
  `Scripts\` is one) are found only if a folder above them holds an `index.html`. If your page
  scripts do not appear, say where they live.

Then, as in Part 2: build, `cd veyr`, and `veyr explore http://localhost:5080/` (a person) or
`veyr record` with a script as `steps` (an agent). A large site can take more than a minute to
answer its first request under IIS Express: add `"readyTimeout": 300` beside `ready`.

### What to look at, in this order

1. **Does the weaver accept each assembly?** The line `veyr: recording N .NET assemblies: …`, and
   any `not recorded:` lines with their reasons.
2. **Does the site still start and behave the same?** A strong-named assembly loses its signature
   when rewritten. A full-trust web application should not mind; one that loads from the GAC will.
3. **Is there a C# process in the page at all?** "How this was made", top right, lists the
   processes that reported. If only the browser is listed, set `VEYR_DEBUG=1` and keep what the
   site writes to the terminal.
4. **Are the C# calls in the right steps, and nested sensibly?** Look at a step with a controller
   action that calls a service that calls a repository, sync and `async`. This shows that the
   caller is still known across an `await` inside one chain of calls. It does **not** settle the
   open design question for the Framework, which is whether what is set when a request begins is
   still there when the action runs: nothing sets anything at that point until the request module
   exists. That experiment is the first thing to build ([dotnet-work.md](dotnet-work.md), F2).
5. **How slow is it?** Per-call cost is expected to be worse than on modern .NET.

## Part 4: what to find out, and where it goes

Enough to build the missing parts without seeing the application. None of it needs source code.

Where it goes: Veyr's repository is public, and most of what follows describes one particular
application. `CLAUDE.md`, "Beside a private application", is the rule: what Veyr has to support may
be written there in general terms ("EF6 on SQL Server", "strong-named assemblies"); anything that
says which application, and any output of a run, stays on the machine, outside Veyr's repository.

**About the application**

- Target frameworks, per project (`net48`, `net8.0`, both).
- How it is hosted when tests run: IIS Express, Kestrel, in the test process
  (`WebApplicationFactory`, `TestServer`, OWIN `TestServer`), a deployed site.
- The database engine, and how the code reaches it: EF Core, EF6, Dapper, raw ADO.NET, stored
  procedures, `Microsoft.Data.SqlClient` or `System.Data.SqlClient`. Version numbers help.
- The test frameworks: xUnit, NUnit, MSTest; Reqnroll or SpecFlow and which version; browser tests
  in Playwright for .NET or Selenium.
- Whether assemblies are strong-named, and whether builds are deterministic.
- Where page scripts live and how they are built (plain files, bundled, a separate front end).
- The "strange" parts that will need a custom provider: queues, Windows services, scheduled jobs,
  anything that does work outside a request. For each: what would you want to see on the page when
  it happens? [providers.md](providers.md) is the guide for writing one.

**From each run that went wrong**

- The command, and everything it printed.
- The same again with `VEYR_DEBUG=1`.
- `veyr\.veyr\recording\meta.json`. It holds the repository's path, process names, scenario and
  step titles, the error of a step that failed, and a `problems` list. No source code and no
  database rows, but it names the application, so it never goes into Veyr's repository, and read
  it before sending it anywhere: a step title from `veyr explore` repeats what was typed into a
  field (`fill "Name" with "…"`), except for password-like fields.
- The output of `veyr validate veyr\.veyr\recording`.

Do **not** send `recording.jsonl`, `frames/` or the `site/` folder anywhere you would not send the
source code and the database: they contain both.

**From a run that went right**

- The summary line (`N scenarios, N steps, N files`), how long it took recorded against plain, and
  the first thing on the page that looked wrong or was missing. That last one is the most useful
  thing you can bring back.

## What gets built from this

| Finding | Unblocks |
|---|---|
| Part 1 passes on your Windows machine (it does in CI) | Everything else there |
| Part 2 on a real application | Deciding what the .NET recorder needs first: SQL without EF Core, a per-step call cap, lambda names |
| Part 3, items 1 to 4 | The Framework request module and the "request as parent" design in [dotnet-spike.md](dotnet-spike.md) |
| The test frameworks and how tests host the app | C# tests as the source of steps: one scenario per test, one step per request or per Gherkin step |
| The data access library on the Framework | SQL on the Framework: an EF6 interceptor, or rewriting `DbCommand` call sites |
