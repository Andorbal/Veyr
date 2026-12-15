# The .NET work: order, where to start, what done means

For whoever takes the .NET recorder further with a real application in front of them: a person or
an agent, most likely on Windows, most likely with an application that is part modern .NET and part
.NET Framework 4.x. You are doing two jobs at once, **using** Veyr on that application and
**changing** Veyr where it falls short. This page is the bridge between the two.

Read, in this order:

1. [`CLAUDE.md`](../CLAUDE.md): the rules of this repository. Two sections matter most here: "Git
   and pull requests" and "Beside a private application".
2. [using-veyr.md](using-veyr.md): the procedure for recording a project. Follow it for the
   application. Where it says "stop and tell the person", that means stop *using* Veyr there; if the
   cause is in Veyr, come back to this page and fix it.
3. [dotnet-setup.md](dotnet-setup.md): the longer notes for a .NET application and for Windows.
4. [dotnet-spike.md](dotnet-spike.md): how the .NET recorder works and why. Its section ".NET
   Framework 4.x" is the design for everything in "The Framework pieces" below.

## What the machine needs

| For | Install | How to tell |
|---|---|---|
| Veyr itself | Git for Windows (it brings Git Bash), Node 22.15 or later, the .NET 10 SDK | `git --version`, `node --version`, `dotnet --list-sdks` shows a `10.` line |
| A modern .NET application | Whatever SDK the application targets | `dotnet build` of the application succeeds |
| An old-style .NET Framework project (a `.csproj` that starts `<Project ToolsVersion=…`) | Visual Studio, or Build Tools for Visual Studio with the "Web development build tools" workload and the .NET Framework 4.x targeting pack | `msbuild` builds the solution (below) |
| An SDK-style project that targets `net48` (a `.csproj` that starts `<Project Sdk=…`) | The .NET SDK is enough | `dotnet build` writes `bin\Debug\net48\` |
| A site hosted by IIS Express | IIS Express (it comes with Visual Studio's web workload) | `Test-Path "$env:ProgramFiles\IIS Express\iisexpress.exe"` |

`msbuild` is not on the PATH of a plain PowerShell or `cmd.exe`. Either open "Developer PowerShell
for VS", or find it:

```powershell
$msbuild = & "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe" `
  -latest -products * -requires Microsoft.Component.MSBuild -find MSBuild\**\Bin\MSBuild.exe
& $msbuild YourApp.sln /restore /p:Configuration=Debug /p:DebugType=portable
```

`/restore` restores `PackageReference` packages. A solution with `packages.config` files needs
`nuget restore YourApp.sln` first (`nuget.exe` is a separate download from nuget.org).

`/p:DebugType=portable` is what lets Veyr read the build: old-style projects write Windows PDBs by
default, and the weaver then says `its .pdb is a Windows PDB, which cannot be read`.

## The order of work

This order is a default, set down so that nobody has to guess. Andrew may change it.

1. **Veyr's own checks on this machine** (dotnet-setup.md, Part 1). They pass in CI on a clean
   Windows runner. If one fails here, that is the first thing to fix, before any application.
2. **Record the modern .NET part of the application** (using-veyr.md: Path B for an API, Path C for
   pages, with "The .NET part"). Done when `veyr report` passes the seven checks of using-veyr.md,
   Step 5, for a handful of steps that matter, or fails one only for a reason that step 4 below
   lists (no SQL because the application does not use EF Core, for one). Note which.
3. **Write down what the application is** (dotnet-setup.md, Part 4, "About the application"):
   target frameworks, hosting, database and data access, test frameworks, strong names. These
   facts choose between the items below. Where they may be written is in `CLAUDE.md`, "Beside a
   private application".
4. **Fix what the modern part lacks**, most blocking first:
   1. Something recorded **wrongly** (a call in the wrong step, a wrong parent, a wrong line).
   2. Something a step needs that is **missing**: SQL when the application does not use EF Core
      (plan.md, "What to do next", item 2), a target framework below .NET 8 (the startup hook
      needs a second build target).
   3. Something that makes a recording **unusable in practice**: too slow, too many calls
      (plan.md, items 3 and 4).
   4. C# tests as the source of steps (plan.md, item 1), when the application has tests worth
      replaying. NUnit is built (using-veyr.md, Path D); xUnit, MSTest and Reqnroll are not. Until
      they are, their steps come from a script (Path B) or a Playwright test (Path C).
5. **Then the .NET Framework part**, in the order of "The Framework pieces" below.

"Modern first" is Andrew's decision (plan.md, "Decisions"). The reason for finishing step 4.1 and
4.2 before step 5: the Framework work reuses the recorder, and a fault in it is cheaper to find
where everything else is known to work.

If the modern host forwards requests to the Framework one (common in the middle of a migration),
put both in **one** config: several `processes`, and `dotnet.weave` globs for both build folders.
Each will be recorded. The hop between them will not be drawn as one arrow, because the .NET
recorder does not yet report requests it sends (`request.out`; dotnet-spike.md, "What does not
work").

## Changing the recorder: the loop

`veyr record` uses the weaver and the startup hook from `bin\Release` only, and the recorder that
ends up beside the application is the copy next to the weaver. A Debug build changes nothing, and
nothing warns you. After any change under `recorders/dotnet/src`:

```powershell
pnpm build:dotnet        # the weaver (with the recorder) and the startup hook, in Release
```

After any change under `packages/`: `pnpm build`.

To find a fault met on the application:

1. Get the smallest description of it that names nothing of the application: "an `async` action
   that awaits twice loses its parent", "a generic method in a nested class is not recorded".
2. Reproduce it in a fixture here: `recorders/dotnet/fixtures/Edge` (a console program, one case
   per shape of C#, checked by `e2e/edge.mjs`) or `fixtures/Shop.Api` (an ASP.NET Core API, checked
   by `e2e/e2e.mjs`). Write the failing assertion first.
3. Fix it. Run the gate (below).
4. Only then run it on the application again.

To see what the weaver did to one assembly, run it on a copy:
`dotnet recorders\dotnet\src\Veyr.Weaver\bin\Release\net10.0\Veyr.Weaver.dll <assembly.dll> --out <folder>`.
`VEYR_DEBUG=1` makes the recorder say on stderr what it connected to and what it dropped.

## The gate on Windows

The same as everywhere, and CI runs exactly this on a Windows runner for every pull request:

```bash
pnpm format && pnpm lint:fix     # 1. fix
pnpm check                       # 2. verify: exit 0, ends with "fixtures: ok"
recorders/dotnet/e2e/run.sh      # 3. the .NET checks: ends with the PASS lines of the browser check
```

- Run them in a **Git Bash** window (it comes with Git for Windows). The first two also work in
  PowerShell 7; Windows PowerShell 5.1 does not know `&&`, so there run each command on its own
  line and read `$LASTEXITCODE` after each.
- `run.sh` is a bash script and needs Git Bash. From PowerShell, name it in full:
  `& "$env:ProgramFiles\Git\bin\bash.exe" recorders/dotnet/e2e/run.sh`. A plain `bash` there is
  usually not Git Bash: Git for Windows does not put it on the PATH, and Windows may have WSL's
  `bash`, which sees neither `dotnet` nor `node`. CI uses Git Bash; the PowerShell line is the
  same program and has not itself been run.
- `run.sh` builds everything it needs in Release first, so after it the tools `veyr record` uses
  are current too.
- Step 3 is required after any change under `recorders/dotnet`, or to `record.ts`, `dotnet.ts` or
  `processes.ts` in `packages/veyr/src`.
- A check for the Framework fixture (F0 to F3 below) cannot run on Linux. It belongs in the
  `windows` job of `.github/workflows/ci.yml` and in a script you can run locally, named in
  `CLAUDE.md` beside the three above when it exists.
- To have CI run a change before it is ready, open the pull request as a draft.

## The Framework pieces

**What has run on .NET Framework:** woven assemblies, the recorder and the NUnit step source, in a
test run (`recorders/dotnet/fixtures/Shop.Basket.Tests`, `net48`; e2e/nunit.mjs runs it in the
Windows CI job, and under Mono elsewhere). So the recorder loads on the Framework as it is
(`netstandard2.0`), the module initializer runs, and calls, lines and the `await` chain are right
there. That is the "calls and lines" half of F1 below, outside a web application.

Nothing else here is built except the first row's weave, and no web application has run on .NET
Framework. The
design, with how sure each part is, is in dotnet-spike.md, ".NET Framework 4.x". Each piece below
has: what to build, where, and the one check that says it is done. Do them in this order; each
depends on the one before.

**How a Framework change is tested at all.** It needs a fixture in this repository and a check in
the Windows CI job, because no other machine in CI has the Framework. The Windows runner has what that takes: IIS Express (64-bit and x86, under `Program Files`),
MSBuild from Visual Studio, the targeting packs for .NET Framework 4.0 to 4.8.1, and `nuget.exe`
(looked at on 2026-12-15, image `windows-2025-vs2026`).

### F0. A Framework fixture

- **What:** `recorders/dotnet/fixtures/Shop.Web48`: the smallest ASP.NET application on
  **`System.Web`** (Web API 2 or MVC 5 on IIS Express), with one controller action that calls a
  service that calls a repository, once synchronously and once with `async`/`await`. SDK-style
  project, `net48`, `DebugType` portable. IIS Express serves a folder that has `web.config` at its
  top and the assemblies in `bin\` directly, so the project sets `OutputPath` to `bin\` and
  `AppendTargetFrameworkToOutputPath` to `false`.
- **Not OWIN self-host.** A self-hosted OWIN application has no `System.Web` pipeline, so it cannot
  exercise F2, which is the part of the design most likely to be wrong.
- **Done when:** the Windows CI job builds it, starts it under IIS Express and gets a 200 from the
  action, with no Veyr involved.

### F1. Calls and lines

- **What:** nothing new is expected to be needed. The weaver rewrites Framework assemblies as it
  does others, and the rewritten assembly loads the recorder by itself (its module initializer
  calls `Rt.Boot()`; `Veyr.Recorder.dll` is copied into `bin\` by
  `Veyr.Weaver/Deployment.cs`, `Finish`).
- **If the recorder does not load** on the Framework: multi-target `Veyr.Recorder.csproj` as
  `net472;netstandard2.0` and have `Deployment.Finish` copy the build that matches the target.
- **Done when:** a check in `recorders/dotnet/e2e` (model: `record.mjs`) records F0 through
  `veyr record` with a script as the step source, and asserts: the process reported; `call` events
  for controller, service and repository, each the parent of the next, in the sync and in the async
  action; the lines that ran; `bin\` byte for byte as before once the run ends.

### F2. Requests, and the request as parent

This is the experiment the whole Framework design waits on. Looking at call nesting in a recording
does **not** answer it: that shows `await` flow inside one chain, which is expected to work. The
question is whether what is set at the start of the request is still there when the action runs.

- **What:** a new assembly, `recorders/dotnet/src/Veyr.Recorder.Web` (`net472`, references
  `System.Web` and `Veyr.Recorder`). It holds an `IHttpModule`, registered with
  `[assembly: PreApplicationStartMethod]` calling `HttpApplication.RegisterModule`, so no
  `web.config` changes.
  - `BeginRequest`: `Rt.RequestStart(method, url, link)`, where `link` is the request's
    `x-veyr-link` header or null. Keep the returned `Frame` in `HttpContext.Items`.
  - `EndRequest`: `Rt.RequestEnd(frame, status)`.
  - The model is `RequestObserver` in `Veyr.StartupHook/StartupHook.cs`, which does the same from
    ASP.NET Core's diagnostic events. The entry points are in `Veyr.Recorder/Rt.cs`.
- **The experiment:** with only that, is the action's `call` a child of the `request.in`? `Rt`
  keeps the current frame in an `AsyncLocal` (`s_current`), and classic ASP.NET does not promise to
  carry it from `BeginRequest` to the handler.
  - If it is carried: done.
  - If not: `Rt.EnterRecording` needs a fallback for when `s_current.Value` is null: a delegate
    the module installs (so that the recorder still references nothing of `System.Web`) which
    returns the frame from `HttpContext.Current.Items`.
- **Deploying it:** `Deployment.Finish` copies only `Veyr.Recorder.dll`, and `Restore` deletes only
  that. Both need to handle the module assembly too, and only for a Framework web application.
  The weaver has no notion of the target today, and it runs once per assembly. Decide per
  **folder**, not per assembly: a `bin\` folder with a `web.config` beside it, or with
  `System.Web`-based assemblies in it, is a Framework web application. (What one assembly
  references does not tell: a shared library on `netstandard2.0` sits in a Framework host's `bin\`
  and references neither `mscorlib` nor `System.Web`.)
- **Done when:** the F1 check also asserts a `request.in` with the method and URL, a `response`
  with the status, and the action's `call` as a child of the `request.in`, for the sync and the
  async action, with two requests in flight at once.

### F3. SQL

Depends on how the application reaches the database, so do step 3 of "The order of work" first.

- **EF6:** an `IDbCommandInterceptor` registered with `DbInterception.Add`, calling
  `Rt.Effect("sql", commandText)`. It has to be compiled against `EntityFramework.dll`, so it
  cannot live in `Veyr.Recorder` (which references nothing): a second small assembly,
  `Veyr.Recorder.EF6` (`net472`), deployed only when `EntityFramework.dll` is in `bin\`.
  dotnet-spike.md says "by reflection"; that was written before anyone tried, and an interface
  cannot be implemented by reflection alone.
- **Raw ADO.NET and Dapper:** the weaver rewrites call sites of `DbCommand.ExecuteReader` and its
  siblings to go through a recorder shim. A design only; see dotnet-spike.md.
- **`Microsoft.Data.SqlClient` on the Framework:** first find out whether its diagnostic listener
  exists there. Nobody has looked.
- **Done when:** the F1 check asserts an `effect` of kind `sql` whose parent is the repository's
  `call`, sync and async. The fixture needs a database that the CI runner has: SQL Server LocalDB
  comes with Visual Studio, SQLite through `System.Data.SQLite` needs nothing installed.

### Where the new assemblies are built

A `net472` project builds on Linux and macOS too when it references the
`Microsoft.NETFramework.ReferenceAssemblies` package, so `pnpm build:dotnet` and `run.sh` can build
`Veyr.Recorder.Web` and `Veyr.Recorder.EF6` everywhere, and only running them needs Windows. This
is how such projects are usually built; it has not been tried here.

### Done, for the Framework as a whole

The Framework fixture recorded in CI with F1 to F3 asserted, **and** the Framework part of a real
application recorded, with `veyr report` passing the same seven checks as the modern part. Check
5 of using-veyr.md (requests received) is worded for Node and modern .NET today; once F2 is done
it applies to the Framework too, and that sentence changes with it.
`docs/plan.md` ("Where it stands", row 7), `README.md`, `docs/using-veyr.md` ("The .NET Framework
part") and `docs/dotnet-setup.md` (Part 3) then stop saying "never run".
