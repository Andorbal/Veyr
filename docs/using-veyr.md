# Using Veyr on a project

This is the step-by-step guide for recording an application with Veyr. It is written so that an
agent can follow it without judgement calls: every step has a command, what you should see, and
what to do when you see something else. A person can follow it the same way.

Follow the steps in order. Do not skip step 5: a recording that printed no error can still be empty.

## Rules

1. **Do not change the project's tracked files.** What you add is: a folder named `veyr/` (Paths
   B, C and D), or at most one `veyr.config.json` (Path A), and Veyr's output folder `.veyr/`. Each
   goes in `.git/info/exclude`, never in `.gitignore`. If a step seems to need a change to the
   project, stop and tell the person.
2. **Everything a scenario does, it really does.** Rows are written, files are written, emails
   are sent. Use a database you can throw away. A database is disposable when the application, as
   your config starts it, uses a local file (SQLite), an in-memory store, or a database on
   `localhost` named for tests or development. Anything on another host: stop and ask.
3. **One worker.** Run Playwright with `--workers 1`. Steps from two tests at once would mix.
4. **Never open the page.** Print its path. Never upload or paste `recording.jsonl`, `frames/` or
   `site/`: they contain source code and recorded data.
5. **When this guide says "not supported", stop.** Tell the person what is not supported and which
   supported path comes closest. Do not improvise another way.
6. **Never edit, delete or commit files under `bin/`, or files ending in `.veyr-orig`.** Veyr puts
   them back itself (see [Cleaning up](#cleaning-up)).

## Words used here

| Word | Meaning |
|---|---|
| `VEYR` | The folder Veyr was cloned into, for example `/home/me/veyr` or `C:\work\veyr` |
| `veyr` | The command `node VEYR/packages/veyr/dist/cli.js` (step 1 makes it a shell function) |
| scenario | One thing a user does from start to finish. A test is a scenario |
| step | One part of a scenario: one click, one request, one `test.step` |
| step source | Whatever tells Veyr where scenarios and steps start and end |
| effect | Something the application did besides answering: a file written, an email, a queue message. Reported by the application or by a provider |
| the page | `site/index.html`, what a person reads. `veyr report` is the same as text |

## Step 1: build Veyr (once per machine)

Needs Git and **Node 22.15 or later** (`node --version`).

```bash
git clone https://github.com/Andorbal/Veyr.git VEYR
cd VEYR
corepack enable          # provides pnpm. Without corepack: npm install -g pnpm
pnpm install
pnpm build
```

Only when the project has C# code, also install the **.NET 10 SDK** (`dotnet --version` prints
`10.`). `veyr record` builds its .NET tools the first time it needs them, and again whenever their
sources are newer than the build (after a `git pull`). To build them ahead:

```bash
dotnet build -c Release recorders/dotnet/src/Veyr.Weaver
dotnet build -c Release recorders/dotnet/src/Veyr.StartupHook
```

Make the command available in your shell. Use the real path in place of `VEYR`.

```bash
veyr() { node VEYR/packages/veyr/dist/cli.js "$@"; }                 # bash, zsh
```

```powershell
function veyr { node VEYR\packages\veyr\dist\cli.js @args }           # PowerShell
```

**Check:** `veyr help` prints a list of commands that includes `record` and `report`.
If your shell does not keep functions between commands, write the full `node …/cli.js` each time.

## Step 2: look at the project

Run these from the project's repository root and note the answers. You need all eight.

| # | Question | How to find out |
|---|---|---|
| 1 | Is it a git repository? | `git rev-parse --show-toplevel` prints a path. If not: stop, Veyr needs one |
| 2 | Are there Playwright tests in TypeScript or JavaScript? | A file named `playwright.config.ts`, `.js` or `.mjs` exists (look in the root, `e2e/`, `tests/`) |
| 3 | Is there server code in C#? | A `.csproj` file exists outside `bin/` and `obj/` |
| 4 | Which .NET? | Look at the **host** project: the web project or the `.exe` that is started, not the libraries it uses. `<TargetFramework>net8.0</TargetFramework>` (or `net9.0`, `net10.0`) is **modern .NET**. `<TargetFrameworkVersion>v4.8</TargetFrameworkVersion>` or `<TargetFramework>net48</TargetFramework>` is **.NET Framework**. A library on `netstandard2.0`, or with several targets, is recorded through the copy in its host's build folder. A solution may have a host of each kind: see [both kinds in one repository](#both-kinds-of-net-in-one-repository) |
| 5 | Does the application have pages, or only an HTTP API? | Pages: HTML, Razor views, a front-end folder. API only: controllers or endpoints that return JSON |
| 6 | How is the application started, and at which URL? | Node: the `scripts` in `package.json`, and the `webServer` section of the Playwright config. .NET: `Properties/launchSettings.json`, the README. If nothing names a port, choose a free one (this guide uses 5080) and set it yourself: `ASPNETCORE_URLS` for .NET, usually `PORT` for Node |
| 7 | Are there NUnit tests in C#? Which project holds the tests of the code you are looking at? | A `.csproj` with `<PackageReference Include="NUnit"`, or a `packages.config` beside it with `id="NUnit"`. Note the **test** project's target framework, as in question 4, and whether its `.csproj` starts `<Project Sdk=` (SDK-style) or not (old-style) |
| 8 | Where can the commands run? | .NET Framework code runs only on **Windows**. On macOS or Linux with a .NET Framework project: if the person gave you a way to run commands on a Windows machine or virtual machine (a command that runs another command there), run **every** command of this guide there, Veyr's step 1 included, in a folder on that machine's own disk. If there is none: stop, and tell the person that .NET Framework needs Windows |

## Step 3: choose where the steps come from

Pick the **first** row that matches.

| The project has | Steps come from | Go to |
|---|---|---|
| Playwright tests in TypeScript or JavaScript (answer 2 is yes) | Those tests, unchanged | [Path A](#path-a-playwright-tests-the-project-already-has) |
| NUnit tests in C# (answer 7 is yes), on .NET Framework 4.7.2 or later, or on .NET 8 or later | Those tests, unchanged: each test is a step | [Path D](#path-d-nunit-tests-in-c). Complete in itself: skip the server table below |
| No such tests, and only an HTTP API | A small script you write | [Path B](#path-b-an-http-api-and-a-script) |
| No such tests, and pages | A small Playwright test you write | [Path C](#path-c-pages-and-a-playwright-test-you-write) |

Then add the part for the server's language:

| Server code | Add |
|---|---|
| Node or TypeScript | Nothing. It is recorded by itself |
| Modern .NET (.NET 8 or later) | [The .NET part](#the-net-part-modern-net) |
| .NET Framework 4.x | [The .NET Framework part](#the-net-framework-part-experimental). Experimental: read it first |
| .NET older than 8 that is not .NET Framework (`net6.0`, `net7.0`, `netcoreapp3.1`) | Not supported |
| Anything else (Python, Java, Go, Ruby, PHP) | Not recorded. The steps and the requests still are. To report more, see [providers.md](providers.md) |

If the project has both, and the person asked about a change: take the tests that run the changed
code. A change to C# that only NUnit tests reach is Path D.

**Not supported as a step source:** tests written for vitest, jest, mocha, Cypress, Selenium,
xUnit, MSTest, Reqnroll, SpecFlow, or Playwright for .NET (tests in C#), and NUnit 2. Paths B and C
drive the application from outside, through HTTP or its pages: they fit when the change is reached
that way, and they do not stand in for unit tests. Say which to the person.

`veyr explore <url>` records a session that **a person** clicks through in a browser window. An
agent cannot use it. Offer it to the person when they want to look around without a test.

`veyr init` writes a first `veyr.config.json` for a project with Playwright tests. This guide does
not need it.

## Path A: Playwright tests the project already has

Works for TypeScript and JavaScript tests, in ES module and CommonJS projects, with `test.step`,
with playwright-bdd, and with tests that only use the `request` fixture. Checked with Playwright
1.60 and 1.66.

1. Go to the folder that holds the Playwright config (the folder you would run the tests from).
2. Make sure the tests pass **without** Veyr first, for the one test file you will record:

   ```bash
   npx playwright test tests/checkout.spec.ts --workers 1
   ```

   If they fail without Veyr, they will fail with it. A failing run is still recorded and the
   failing step shows its error, which is useful, but tell the person.
3. Add `.veyr*/` to `.git/info/exclude`.
4. Record. Everything after `--` is the command you just ran:

   ```bash
   veyr record -- npx playwright test tests/checkout.spec.ts --workers 1
   ```

   For playwright-bdd, generate the tests first, as the project does (`npx bddgen`, or the
   project's own script for it), then record `npx playwright test` as above. Steps are then named
   after the lines of the `.feature` file.

Keep a run small: one test file or one feature. A whole suite makes a page nobody reads.

**Who starts the application?**

- The Playwright config has a `webServer` section: Playwright starts it and a Node server is
  recorded by itself. Nothing to add, whatever `reuseExistingServer` says. In the report that
  server is named after the project's folder.
- Nothing starts it: write a `veyr.config.json` beside the Playwright config with a `processes`
  section (see [Config reference](#config-reference)), add `veyr.config.json` to
  `.git/info/exclude`, and run the same `veyr record` command.
- The server is .NET: Veyr must start it. Do [the .NET part](#the-net-part-modern-net), with the
  config beside the Playwright config. If the Playwright config's `webServer` also starts it with
  `reuseExistingServer: false`, stop and tell the person: two servers would fight for the port.

**Application code that is not under `src/`, `app/` or `lib/`:** add
`"sources": { "include": ["server/**", "web/**"] }` to the config, with the real folder names,
relative to the repository root.

Now go to [Step 4](#step-4-record).

## Path B: an HTTP API and a script

You write one file that makes requests. Each request is a step.

1. Create the folder and install the client. Use the real path in place of `VEYR`.

   ```bash
   cd <repository root>
   mkdir veyr
   cd veyr
   npm init -y
   npm install --save-dev VEYR/packages/sdk
   echo "veyr/" >> ../.git/info/exclude
   ```

   In PowerShell the last line is `Add-Content ..\.git\info\exclude "veyr/"`.

2. Write `veyr/scenarios.mjs`. Copy this file as it is, then change only the part below the
   line of dashes: the scenario titles, the step titles and the requests. Use real routes of the
   application, and bodies it accepts.

   ```js
   import { connect } from '@veyr/sdk';

   const base = process.env.API_URL;
   const veyr = connect({ provider: 'scenarios', kind: 'runner' });
   await veyr.ready;

   // One request. It is shown on the page with what was sent and what came back.
   async function call(method, path, body, headers = {}) {
     const response = await fetch(base + path, {
       method,
       headers: body ? { 'content-type': 'application/json', ...headers } : headers,
       body: body ? JSON.stringify(body) : undefined,
     });
     const text = await response.text();
     let reply = text;
     try {
       reply = JSON.parse(text);
     } catch {
       /* not JSON */
     }
     veyr.send({ type: 'exchange', method, url: path, status: response.status, requestBody: body, responseBody: reply, t: veyr.now() });
     return { status: response.status, body: reply };
   }

   // ------------------------------------------------------------------------
   await veyr.scenario('A customer places an order', async () => {
     await veyr.step('GET /products', () => call('GET', '/products'));
     await veyr.step('POST /orders', () => call('POST', '/orders', { productId: 1, quantity: 2 }));
   });

   await veyr.close();
   ```

   - Find the routes and the bodies in the application's code: the endpoint or controller, and
     the class or schema of what it accepts. The routes above are only an example.
   - A step is marked failed only when its function throws. `fetch` does not throw on a 500. To
     fail a step on a bad status:
     `const r = await call('GET', '/products'); if (r.status !== 200) throw new Error('GET /products answered ' + r.status);`
   - After a step throws, the script stops. Later scenarios do not run.
   - To use a value from one reply in the next request, keep what `call` returns:
     `const order = await call('POST', '/orders', …)` then `call('GET', '/orders/' + order.body.id)`.
   - A token: pass `{ authorization: 'Bearer ' + token }` as the fourth argument.

3. Write `veyr/veyr.config.json`. For a **Node** server:

   ```json
   {
     "processes": {
       "api": {
         "run": "npm start",
         "cwd": "..",
         "env": { "PORT": "5080" },
         "ready": "http://127.0.0.1:5080/"
       }
     },
     "steps": { "run": "node scenarios.mjs", "env": { "API_URL": "http://127.0.0.1:5080" } }
   }
   ```

   Change `run` to the project's real start command, and the port and URL to the real ones.
   `ready` is any URL that answers once the server is up; a 404 counts. `cwd` is where the command
   runs, and where the application writes any files of its own. For a **.NET** server, use the
   config in [the .NET part](#the-net-part-modern-net) instead.

Now go to [Step 4](#step-4-record). Run `veyr record` from inside `veyr/`.

## Path C: pages and a Playwright test you write

1. Create the folder and install Playwright. Use the real path in place of `VEYR`.

   ```bash
   cd <repository root>
   mkdir veyr
   cd veyr
   npm init -y
   npm install --save-dev @playwright/test
   npx playwright install chromium
   echo "veyr/" >> ../.git/info/exclude
   ```

2. Write `veyr/playwright.config.ts`:

   ```ts
   import { defineConfig } from '@playwright/test';

   export default defineConfig({
     testDir: './tests',
     workers: 1,
     reporter: 'line',
     use: { baseURL: process.env.APP_URL },
   });
   ```

3. Write `veyr/tests/tour.spec.ts`. Each action (`goto`, `click`, `fill`) becomes a step. Use the
   real pages, buttons and labels of the application.

   ```ts
   import { expect, test } from '@playwright/test';

   test('a customer buys a kettle', async ({ page }) => {
     await page.goto('/');
     await page.getByRole('button', { name: 'Buy Kettle' }).click();
     await expect(page.getByText('Ordered')).toBeVisible();
   });
   ```

   To name steps yourself, wrap actions: `await test.step('When the customer buys a kettle', async () => { … })`.

4. Write `veyr/veyr.config.json`. For a **Node** server:

   ```json
   {
     "processes": {
       "web": { "run": "npm start", "cwd": "..", "env": { "PORT": "5080" }, "ready": "http://127.0.0.1:5080/" }
     },
     "steps": { "run": "npx playwright test --workers 1", "env": { "APP_URL": "http://127.0.0.1:5080" } }
   }
   ```

   Change `run` to the project's real start command, and the port and URL to the real ones. For a
   **.NET** server, use the config in [the .NET part](#the-net-part-modern-net) and set `steps` to
   the line above.

You do not need to run this test without Veyr first: `veyr record` starts the application, runs
the test and stops the application. If the test fails, the report shows the failing step and its
error; fix the test and record again.

Now go to [Step 4](#step-4-record). Run `veyr record` from inside `veyr/`.

## Path D: NUnit tests in C#

The project's own NUnit tests are the steps: one scenario per test fixture (test class), one step per
test, with its `[SetUp]` and `[TearDown]`. A failed test is marked failed, with NUnit's message. Each
step shows the C# methods the test called, in the order they called each other, and the lines that
ran. Nothing in the project changes, whatever runs the tests: Veyr rewrites the built test assembly
for the length of the recording, as it does the application's assemblies, and puts it back after.

| What | State |
|---|---|
| NUnit 3.14, 4.6 and 5.0, on .NET 10, through `dotnet test` | Checked on a fixture, on Linux |
| NUnit 3.14, 4.6 and 5.0, on .NET Framework 4.8, through `nunit3-console` under Mono | Checked on a fixture, on Linux |
| The same on Windows: .NET 10, and .NET Framework 4.8 through `dotnet test` and through `nunit3-console` with its own agent process | Checked by the Windows CI job, on the fixture: real .NET Framework 4.8 |
| A solution's test projects at once: one on .NET 8 and NUnit 3, one on .NET 10 and on .NET Framework 4.8, three test processes at the same time, one config | Checked on a fixture: on Linux (`net48` under Mono), and on Windows by the CI job, through `dotnet test` on the solution |
| `dotnet.tests`: a config of test projects and filters only; Veyr builds them, finds the assemblies through their project references (a library two references down included), weaves them and runs each | Checked on a fixture, on Linux (.NET 10 and .NET 8). On Windows by the CI job, .NET Framework 4.8 too |
| `dotnet.tests` with an old-style (non-SDK) test project | Never run. `dotnet build` may not build one; then use the other way below |
| Old-style test projects run by `dotnet test` naming several `.dll` files, or by `vstest.console.exe` | Never run |
| Visual Studio's `vstest.console.exe`, ReSharper, Rider | Never run. They call NUnit the same way, so expected to work |
| A real application's tests | **Never run.** Tell the person, and report exactly what happened |

On modern .NET, SQL sent through EF Core during a test is shown too. On .NET Framework it is not:
there, calls and lines only.

1. **Choose the tests.** A page is read step by step, so record the tests that reach the change, not
   the whole suite: the test projects that use the changed projects, narrowed with a filter where a
   project has many tests. Ask the person when it is not clear. Several test projects in one
   recording are fine: each fixture becomes a scenario, whichever project it is in.

2. **Write `veyr/veyr.config.json`** with those test projects, and exclude the folder:

   ```bash
   cd <repository root>
   mkdir veyr
   echo "veyr/" >> .git/info/exclude
   ```

   In PowerShell the last line is `Add-Content .git\info\exclude "veyr/"`.

   ```json
   {
     "dotnet": {
       "tests": [
         { "project": "../tests/Shop.Tests", "filter": "FullyQualifiedName~Shop.Tests.Basket" },
         { "project": "../tests/Shop.Web.Tests/Shop.Web.Tests.csproj", "filter": "Name~Checkout" },
         { "project": "../tests/Shop.Data.Tests", "framework": "net48" }
       ]
     }
   }
   ```

   That is the whole config. For each test project, in order, `veyr record`:

   - builds it: `dotnet build -c Debug -p:DebugType=portable` (portable `.pdb` files are where file
     names and line numbers come from);
   - asks MSBuild where its output went and which of the solution's projects it references, all the
     way down, and rewrites those assemblies, and the test assembly, in that output folder. Not
     packages, not the test adapter. A project the tests do not reference is left alone;
   - runs `dotnet test --no-build`, with the filter, once per target framework.

   | Field | What |
   |---|---|
   | `project` | The test project's `.csproj`, or its folder. Relative to `veyr/` |
   | `filter` | Optional. As `dotnet test --filter`: `FullyQualifiedName~Namespace.Class`, `Name~word`, `Category=Fast`, joined with `\|` (or) and `&` (and) |
   | `framework` | Optional. `"net48"`, or a list: the frameworks to run, of those the project targets. Default: every one. .NET Framework runs on Windows only |
   | `dotnet.configuration` | Optional, beside `tests`. Default `Debug` |

   Source files: every `.cs` file in the repository, unless `sources` says otherwise.

   Each test run is a command of its own; when one fails, the others still run, and `veyr record`
   exits non-zero. To run the tests some other way, set `steps.run` (a command, or a list of
   commands run one after the other): it replaces the `dotnet test` commands, and the building
   and rewriting still happen.

3. **Run each project's tests once without Veyr**, with its filter, to see that the filter selects
   what you expect: `dotnet test tests/Shop.Tests --filter "FullyQualifiedName~Shop.Tests.Basket"`.
   Note how many tests passed and failed. A failing test is still recorded, and its step shows the
   failure, but tell the person.

**The other way, for test projects `dotnet build` cannot build** (an old-style project that only
Visual Studio's `msbuild` builds), or another runner (`nunit3-console`): build it yourself, and name
the assemblies and the command.

```powershell
msbuild YourApp.sln /restore /p:Configuration=Debug /p:DebugType=portable
```

```json
{
  "dotnet": { "weave": ["../tests/*/bin/Debug/Shop.*.dll"] },
  "steps": {
    "run": [
      "dotnet test ../tests/Shop.Tests/bin/Debug/Shop.Tests.dll --filter \"FullyQualifiedName~Shop.Tests.Basket\"",
      "..\\packages\\NUnit.ConsoleRunner.3.17.0\\tools\\nunit3-console.exe ../tests/Shop.Web.Tests/bin/Debug/Shop.Web.Tests.dll --noresult"
    ]
  },
  "sources": { "include": ["**/*.cs"] }
}
```

`weave` names, in each test project's build folder, the test assembly and the project's own
assemblies (one glob, when they share a prefix, or a list); a glob that matches nothing is skipped.
`run` goes through the system shell (`cmd.exe` on Windows): a quote inside it is written `\"`.

Now go to [Step 4](#step-4-record). Run `veyr record` from inside `veyr/`. Before the tests run, it
prints what it built and found:

```
veyr: building ../tests/Shop.Tests/Shop.Tests.csproj (dotnet build -c Debug -p:DebugType=portable)
veyr: ../tests/Shop.Tests/Shop.Tests.csproj (net48): 4 of the solution's assemblies in ../tests/Shop.Tests/bin/Debug/net48
…
veyr: recording 11 .NET assemblies (6 different): Shop.Core.dll, Shop.Data.dll, Shop.Tests.dll, …
veyr: Shop.Tests.dll: NUnit 3.14.0 tests: each test is a step, each fixture a scenario
veyr: recording: dotnet test ../tests/Shop.Tests/Shop.Tests.csproj --no-build -c Debug -f net48 --filter …
```

Check that each test project has a `NUnit … tests` line, and that the assemblies are the solution's
own. Each different assembly is rewritten once (a library in five build folders is rewritten once
and copied); how long that takes on a large solution has not been measured. The tests take longer
than without Veyr, mostly because they run one at a time.

- A function called many times from the same caller in one step is recorded once, with a count:
  the page shows `Money.Format ×200002`, and what those calls did beneath it. A step that loops a
  million times costs one entry, not a million.
- The tests run **one at a time** while recording: Veyr removes `[Parallelizable]` from the copy it
  records, because steps from two tests at once would mix. The project's files are not touched.
  Test processes that run at once (one per test project) take turns, a fixture each.
- Each test process is named after its test project and framework on the page:
  `Shop.Tests/net48`, `Shop.Tests/net8.0`. A project built for both shows as two.
- `veyr record` exits non-zero when a test failed (with several test commands: when any did).
- Strong-named test or application assemblies lose their signature in the recorded copy. .NET
  Framework does not check it for a full-trust test run, and modern .NET never does; never run on a
  real project.
- On a Windows virtual machine, a folder on the virtual machine's own disk (`C:\work\…`) is the
  way that has been tried. A folder shared from the host (`\\Mac\…` in Parallels) has not been run
  with Veyr. What is known about it:
  - A git worktree made on the host has a `.git` file that names a host path (`/Users/…`), which
    Windows cannot open, so git fails there. `veyr record` says `git cannot read the repository
    here`; the troubleshooting table has the fix.
  - Commands in `steps.run` and `processes` run through `cmd.exe`, which cannot start in a
    `\\Mac\…` folder. `dotnet.tests` does not use `cmd.exe`.
  - A `.pdb` written under another spelling of the folder (`Z:\…` against `\\Mac\…`), or on the Mac,
    names source files outside the repository root. `veyr record` looks for each under the root by
    the end of its path and says what it found: `source paths: … found under the repository root
    in place of …`. A file it cannot find there is named in a `source paths: … are not under the
    repository root` line.

## The .NET part (modern .NET)

Checked on ASP.NET Core with EF Core. Do every item.

**The application must be:**

- **.NET 8 or later.** On an older runtime the application will not start under Veyr.
- **Built in the Debug configuration**, which writes a `.pdb` file beside each `.dll`.
- **Started by Veyr, with a command that does not build.** A build during the recording would
  undo Veyr's work.

**1. Build the application:**

```bash
cd <repository root>
dotnet build
```

If that says `MSB1003: Specify a project or solution file`, there is no solution at the root: name
the web project instead, `dotnet build src/Shop.Api`.

**2. Find the assemblies of the project's own code.** List the folder the web project builds into:

```bash
ls src/Shop.Api/bin/Debug/net8.0/*.dll
```

The project's own assemblies are the ones named after its `.csproj` files: `Shop.Api.csproj`
builds `Shop.Api.dll`. Do **not** include packages (`Microsoft.*.dll`, `Newtonsoft.Json.dll`) or
test projects. Write one glob that matches only the project's own, for example `Shop.*.dll`, or
list them one by one.

**3. Write the config.** In `veyr/veyr.config.json` (Paths B and C), or beside the Playwright
config (Path A; then drop the `../` from the paths below):

```json
{
  "dotnet": { "weave": ["../src/Shop.Api/bin/Debug/net8.0/Shop.*.dll"] },
  "processes": {
    "api": {
      "run": "dotnet run --no-build --no-launch-profile --project ../src/Shop.Api",
      "env": { "ASPNETCORE_URLS": "http://127.0.0.1:5080", "ASPNETCORE_ENVIRONMENT": "Development" },
      "ready": "http://127.0.0.1:5080/"
    }
  },
  "steps": { "run": "node scenarios.mjs", "env": { "API_URL": "http://127.0.0.1:5080" } },
  "sources": { "include": ["**/*.cs"] }
}
```

Change four things: the `weave` glob, the `--project` path, the port if 5080 is taken, and `steps`
(Path B: as shown. Path C: `"run": "npx playwright test --workers 1"` with `APP_URL`).

- Paths in `weave`, `--project` and `cwd` are relative to the config file. `sources.include` is
  relative to the repository root.
- `dotnet run --project` runs the application in the project's own folder. A file the application
  writes with a relative path (a SQLite database, a log) lands there.
- `--no-launch-profile` makes `dotnet run` ignore `launchSettings.json`, so the URL and the
  environment come from `env` only. Add to `env` whatever else the application needs to start: a
  connection string is `"ConnectionStrings__Default": "…"`.
- Page scripts under `wwwroot`: use `"include": ["**/*.cs", "**/wwwroot/**/*.js"]`.
- `run` goes through the system shell (`cmd.exe` on Windows). Put environment variables in `env`,
  never in front of the command.

**What you get:** the request arriving, the C# methods in the order they called each other, each
SQL statement under the method that ran it, and the reply. SQL is seen through EF Core (checked)
and through `Microsoft.Data.SqlClient` or `System.Data.SqlClient` (never run: tell the person if
SQL is missing).

## The .NET Framework part (experimental)

**Nothing here has been run.** Tell the person that before you start, and report exactly what
happened. The full notes are in [dotnet-setup.md](dotnet-setup.md), Part 3. What the machine needs
(Visual Studio or its Build Tools, how to find `msbuild`, restoring packages, IIS Express) is in
[dotnet-work.md](dotnet-work.md), "What the machine needs".

What to expect when it works: C# methods and the lines that ran, per step. **Not** the request
arriving at the server, and **not** SQL: neither is built for .NET Framework.

The application must target **.NET Framework 4.7.2 or later**, run on Windows, and be started by
Veyr (not by Visual Studio, not by full IIS).

1. Build with portable `.pdb` files. This changes no project file. `msbuild` is on the PATH only
   in "Developer PowerShell for VS"; elsewhere, find it as dotnet-work.md shows.

   ```powershell
   msbuild YourApp.sln /restore /p:Configuration=Debug /p:DebugType=portable
   ```

   An SDK-style project that targets `net48` builds with
   `dotnet build -p:DebugType=portable` instead, into `bin\Debug\net48\`.

2. Use Path B or C for the steps, with this config. A web project's assemblies are in `bin\`
   directly:

   ```json
   {
     "dotnet": { "weave": ["../src/YourApi/bin/YourCompany.*.dll"] },
     "processes": {
       "api": {
         "run": "\"%ProgramFiles%\\IIS Express\\iisexpress.exe\" /path:\"%CD%\" /port:5080",
         "cwd": "../src/YourApi",
         "ready": "http://localhost:5080/"
       }
     },
     "steps": { "run": "node scenarios.mjs", "env": { "API_URL": "http://localhost:5080" } },
     "sources": { "include": ["**/*.cs"] }
   }
   ```

   A self-hosted application (a `.exe`): `"run": "..\\src\\YourApi.Host\\bin\\Debug\\YourApi.Host.exe"`
   and `weave` pointing at `bin/Debug/`.

3. Record and check as in steps 4 and 5. In step 5, expect calls and files for the server and
   **no** "requests received" and **no** SQL.

## Both kinds of .NET in one repository

An application in the middle of a move from .NET Framework to modern .NET has a host of each kind.

- **They run separately:** one config per host, each with its own `out`, and name the config in
  every command, `report` included. Without `--config`, `veyr report` reads `.veyr`, which is not
  where these recordings are.

  ```
  veyr record --config veyr.core.json          # "out": ".veyr-core"
  veyr report --config veyr.core.json
  veyr record --config veyr.framework.json     # "out": ".veyr-framework"
  veyr report --config veyr.framework.json
  ```

- **One forwards requests to the other:** one config, with both under `processes` and globs for
  both build folders in `dotnet.weave`. Both are recorded. The request from one to the other is
  not drawn as one arrow: the .NET recorder does not report the requests a server sends.

Exclude each output folder: `.veyr*/` in `.git/info/exclude` covers them.

## Step 4: record

From the folder that holds the config (Paths B and C: inside `veyr/`):

```bash
veyr record
```

The run prints, in order (the .NET line only when there is a `dotnet` section):

```
veyr: recording 2 .NET assemblies: Shop.Api.dll, Shop.Domain.dll
veyr: starting api: dotnet run --no-build …
veyr: recording: node scenarios.mjs

veyr: 1 scenarios, 2 steps, 7 files

Page: /…/veyr/.veyr/site/index.html
```

`veyr record` exits with the exit code of the command that ran the scenarios. A failing test gives
a non-zero exit code **and** a recording: go on to step 5 either way.

**To review a change** rather than tour the code, add `--base` with a git ref:

```bash
veyr record --base main
```

Lines changed since `main` are marked, and changed lines that no step ran are listed. To try
another base without recording again: `veyr build --base <ref>`.

## Step 5: check the recording

```bash
veyr report
```

Example of a good report:

```
Veyr report: shop, branch orders, at 1a2b3c4
Tour: no base given, so no lines are marked as changed

Processes that reported (inside steps):
  api (server): 10 calls, 2 requests received, 4 SQL statements, 7 files
  scenarios (runner): the scenarios and steps

Problems: none

1. A customer places an order
  1.1 GET /products
      requests: GET /products 200
      received: api: GET /products
      api: 4 files; CatalogService.ListAsync
      sql: SELECT Products
  1.2 POST /orders
      …
```

Lines you did not configure are normal: `browser` is the page's own JavaScript, recorded through
Playwright; a server named after the project's folder is one that Playwright's `webServer`
started; `scenarios` or `tests` is whatever ran the steps.

Path D's report has two processes per test project and framework, and steps named after the tests:

```
Processes that reported (inside steps):
  Shop.Basket.Tests/net10.0 (server): 34 calls, 5 files
  Shop.Basket.Tests/net10.0 (runner): the scenarios and steps

1. BasketTests  [passed]
  1.1 Subtotal_adds_every_line
      Shop.Basket.Tests/net10.0: 2 files; BasketTests.StartWithTea, BasketTests.Subtotal_adds_every_line, Basket.Add ×2, Basket.Subtotal
```

The `server` line is the process the tests ran in, with the application code they called; it counts
as the server in the list below. The `runner` line is the same process, reporting the scenarios and
steps. A test that failed has `[FAILED]` and an `error:` line.

Check each line of this list. Every "no" has a row in the table below.

1. Is there at least one scenario, and does each have its steps?
2. Does it say `Problems: none`?
3. Is every process you put under `processes` listed, **without** the word `NOTHING`?
4. For a server: does its line show **calls** and **files**? (Its own functions were recorded.)
5. For a server on Node or modern .NET: does its line show **requests received**? (Path D: there
   are no requests; skip this.)
6. Does each step that reaches the server list functions of the application? A step reached the
   server when it has a `requests:` or `received:` line. A step that only checks what is on the
   page (`expect(…)`) says `nothing was recorded in this step`, and that is normal.
7. If a step reads or writes a database: is there a `sql:` line (Node with `pg`, or .NET)?

To see one step in full, with its call tree: `veyr report --step 1.2`. For JSON: `veyr report --json`.

| What you see | Cause | Do this |
|---|---|---|
| `NO SCENARIO WAS RECORDED` | The scenario command failed before its first scenario, or is not a step source | Read the output of `veyr record` above the summary for an error. Run the `steps.run` command by hand. Path B: is `await veyr.ready` there? Is `@veyr/sdk` installed? |
| `… did not answer at … within 60 seconds` | The application did not start, `ready` is the wrong URL, or the application takes longer than that to start | Run the `run` command by hand from the `cwd` folder and read its error. Check the port. If it starts, but slowly (a large site under IIS Express): add `"readyTimeout": 300` (seconds) beside `ready`, and make `ready` a URL that is cheap to answer |
| Windows: `Cannot find module '…\@playwright\test\cli.js'` | `npx` cannot start a Playwright that pnpm installed | Use the project's package manager: `pnpm exec playwright test …` in place of `npx playwright test …` |
| `--base …: git knows no branch, tag or commit by that name here` | The base branch was never fetched into this clone. Veyr already tried `origin/<name>` | `git fetch origin`, then record again, or give the name as `git branch --all` shows it. A recording that already ran needs no new run: `veyr build --base origin/<name>` |
| `veyr: git cannot read the repository here: …` | Git fails in this folder. With `--base`, `veyr record` stops there. Without it, Veyr records from the folder that holds `.git`, and can show no changed lines. On a Windows virtual machine with a folder shared from the host: a git worktree made on the host (its `.git` file names a `/Users/…` path), or git calls the folder unsafe (`dubious ownership`) | Worktree: tell git where its data is, for this PowerShell window only, changing nothing on disk. The `.git` file's last part is the worktree's name: `$env:GIT_DIR = '\\Mac\…\<main checkout>\.git\worktrees\<name>'` and `$env:GIT_WORK_TREE = '\\Mac\…\<the worktree>'`. `git status` must then work; record again. Do not run `git worktree prune` from there. Unsafe: run the `git config --global --add safe.directory …` command that git prints |
| `dotnet.weave: "…" names no built assembly; skipped` | The glob matches nothing. Only a problem if that assembly should be there | List the folder. Check `Debug`, the framework folder name, and that you built |
| `dotnet.tests: … did not build; the errors are above` | `dotnet build` failed on that test project | Read the errors. An old-style project that only Visual Studio's `msbuild` builds: use the other way in Path D |
| `dotnet.tests: … is not built for net48` | `framework` names a framework the project does not target | Use one the message lists |
| `… not recorded: … its .pdb is a Windows PDB, which cannot be read` | An old-style .NET Framework project, which writes that format by default | Build with `/p:DebugType=portable` |
| `… not recorded: Could not find file '…X.pdb'` | No portable `.pdb` beside the assembly | Build Debug. If the project sets `DebugType` to `embedded`, `full` or `none`, build once with `-p:DebugType=portable` |
| `Building Veyr.Weaver failed` or `Could not run dotnet to build the .NET recorder` | `veyr record` tried to build its .NET tools and could not | Install the .NET 10 SDK; read the build errors it printed |
| A server line says `NOTHING inside any step` | The server ran, but not under Veyr, or its code is outside `sources` | Was something already listening on that port before the run? Stop it. Is the server started by `processes`? Does `sources.include` match its files? |
| A Node server line says `NOTHING`, and the server is started from built files (`node dist/server.js`) | `dist/` and `build/` are never counted as application code | Start the server with the project's development command, the one that runs the source files (`tsx`, `node src/server.ts`, `npm run dev`) |
| The `browser` line shows no calls, or page functions have one-letter names | The page's scripts are a production bundle without source maps, or are served from a folder Veyr does not look in | Run the application's development server instead of a production build. If that changes nothing, tell the person where the page scripts are |
| .NET: requests and SQL, but no calls | The assemblies that ran are not the ones that were rewritten | Keep `--no-build`. Point `weave` at the folder the application runs from |
| .NET: the application will not start under `veyr record`, and starts by hand | The startup hook cannot load: the target is older than .NET 8 | Not supported below .NET 8. Tell the person the target framework |
| .NET: calls, but no requests received | The startup hook was not loaded: something between Veyr and the application dropped the environment (a launcher script, a container), or the application is not ASP.NET Core | Start the application directly, with the `dotnet run` form above. .NET Framework: expected, requests are not built there |
| .NET: calls and requests, no `sql:` line | The application reaches the database without EF Core, through a driver Veyr has not been run with | Tell the person the data access library and its version |
| Functions are listed but `0 files` in the summary, or C# files are missing | `sources.include` matches nothing | Use `"**/*.cs"` |
| `veyr: X.dll: source paths: N of M are not under the repository root …, so their calls and lines are not shown`, and steps say no application code ran | The `.pdb` names its source files under a folder that is not this repository, and Veyr found no file under the root with the same end of path. The repository root is wrong (the line names it), or the sources are not in this checkout | Check that the root it names is the checkout. If git cannot read the repository, see the row about that. Look at the path the `.pdb` names: is the same file in this checkout? |
| A step lists no application functions, others do | That step did not reach the server, or it only ran code that is not a named function | `veyr report --step <id>` shows what the step did |
| The run is very slow, or the report shows thousands of calls in one step | A function called in a tight loop | .NET: leave the assembly that holds it out of `weave`. Tell the person |
| Path D: `NO SCENARIO WAS RECORDED`, and `veyr record` printed no `NUnit … tests` line | The test project does not reference NUnit 3 or later (or, the other way, its assembly is not in `weave`) | NUnit 2 is not supported. Without `dotnet.tests`: make `weave` match the test `.dll` in the test project's build folder |
| Path D: a test project is missing from the report | It is not in `dotnet.tests`, or its filter matched no test | Run `dotnet test <project> --filter "…"` by hand and read how many tests ran |
| Path D: the `NUnit … tests` line was printed, and still no scenario | No test ran: the filter matched nothing, or a command in `steps.run` built the project (which put the original assemblies back) | Run the command by hand and read how many tests ran. Keep `--no-build` in `steps.run` |
| Path D: steps, but they list only test methods | The application's assemblies that were rewritten are not the ones the tests load | Use `dotnet.tests`. Without it: point `weave` at the test projects' build folders, not the application's |
| Path D: `dotnet test` says `testhost.net48.exe` cannot be found, or `The net-4.8 framework is not available` | A .NET Framework test run on macOS or Linux | Run it on Windows (question 8) |
| An error this table does not have | | Run again with the environment variable `VEYR_DEBUG=1` and give the person the whole output |

## Step 6: hand over

Tell the person, in this order:

1. The path of the page (the `Page:` line). Do not open it.
2. The summary line (`N scenarios, N steps, N files`) and, with `--base`, how many changed lines
   never ran.
3. Anything from step 5 that was missing, and what you did about it.
4. What you added: the `veyr/` folder, and the lines in `.git/info/exclude`.

For a review, `veyr report` lists the changed lines no step ran, per file. Those lines are the ones
to look at first: either a scenario is missing, or the code cannot be reached.

## Cleaning up

- `.veyr/` (or the folder given with `--out`) holds the recording and the page. Delete it freely.
- The `veyr/` folder and the lines in `.git/info/exclude` are yours to remove. Playwright writes
  `test-results/` beside its config; that is safe to delete too. `dotnet test` may write
  `TestResults/`, and `nunit3-console` `TestResult.xml`, where they ran: safe to delete.
- Whatever the application itself wrote while it ran (a database file, an outbox folder, logs)
  is still there. Tell the person where, and leave it.
- .NET: Veyr rewrites the assemblies in `bin/` and puts the originals back when the run ends, also
  on Ctrl-C. If a run was killed hard, files ending in `.veyr-orig` stay beside the assemblies. Run
  `veyr record` again: it restores them before it starts. Or run `dotnet build` after deleting the
  project's `bin` folder.
- An application still running after a killed run holds its port. Stop it before the next run.

## Config reference

`veyr.config.json`. Every key is optional.

| Key | Meaning |
|---|---|
| `processes.<name>.run` | Command that starts an application. Runs through the system shell |
| `processes.<name>.cwd` | Folder to run it in, relative to the config file. Default: the config file's folder |
| `processes.<name>.env` | Environment variables for it |
| `processes.<name>.ready` | URL that answers once it is up. Any status counts |
| `processes.<name>.readyTimeout` | Seconds to wait for it. Default 60 |
| `steps.run`, `steps.cwd`, `steps.env` | The command that runs the scenarios, or a list of commands run one after the other. `veyr record -- <command>` overrides `run` |
| `dotnet.tests` | Test projects to build, record and run: `[{ "project": "…", "filter": "…", "framework": "…" }]`. Path D |
| `dotnet.configuration` | The build configuration for `dotnet.tests`. Default `Debug` |
| `dotnet.weave` | Globs for more built `.dll` files of the project's own, relative to the config file. A glob that matches nothing is skipped |
| `sources.include`, `sources.exclude` | Which files are application code, relative to the repository root. Default: `src/`, `app/`, `lib/` at any depth; with `dotnet.tests`, every `.cs` file. Tests, `node_modules`, `bin` and `obj` are always left out |
| `observers` | `[{ "use": "postgres-rows", "connection": "env:DATABASE_URL" }]` lists the rows each step changed. PostgreSQL, test database only |
| `providers.<name>.run` | A program of the project's own that reports something Veyr cannot see. See [providers.md](providers.md) |
| `mask` | Field names whose values the page hides, on top of passwords and tokens |
| `out` | Where the recording and the page go. Default `.veyr` |

With `--config <file>`, relative paths in the config are read from the folder you run the command
in, not from the config file's folder. Run from the config's folder and the two are the same.

## What Veyr does not do

- It shows only what the recorded scenarios did. A line that never ran here may run elsewhere.
- It does not capture values inside functions: only what crossed a boundary (a request, a reply, a
  row, an effect).
- It does not record parallel test workers.
- It does not record code in Python, Java, Go, Ruby or PHP.
- It does not use xUnit, MSTest, Reqnroll, vitest, jest or Cypress tests as a step source. NUnit
  (3 and later) it does: Path D.
- On Windows it is checked in CI on its own fixtures only, and it has never run on .NET Framework
  or on a real .NET application. [dotnet-setup.md](dotnet-setup.md) is the
  guide for a first session there.
