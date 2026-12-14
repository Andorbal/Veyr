# .NET recorder (spike)

A feasibility spike, not a product. The findings, what is verified and what is not, are in
[`docs/dotnet-spike.md`](../../docs/dotnet-spike.md).

| Path | What it is |
|---|---|
| `src/Veyr.Recorder` | Runtime the woven code calls (netstandard2.0) |
| `src/Veyr.Weaver` | Rewrites a built assembly: `Veyr.Weaver <assembly.dll> [--out <dir>] [--restore]` |
| `src/Veyr.StartupHook` | `DOTNET_STARTUP_HOOKS` assembly: requests and SQL on modern .NET |
| `fixtures/` | `Shop.Api` + `Shop.Pricing` (ASP.NET Core, EF Core, SQLite) and `Edge` (awkward C#) |
| `e2e/` | Fake collector, the checks, the benchmark |

```bash
recorders/dotnet/e2e/run.sh                      # build, weave, check
recorders/dotnet/e2e/run.sh --ilverify --bench   # plus ILVerify and the overhead table
```

Needs the .NET 10 SDK, Node 22 or later, and `packages/sdk` built. Output goes to `out/` (git-ignored).

To record the woven shop with the real collector and see the page:

```bash
recorders/dotnet/e2e/run.sh
cd recorders/dotnet/e2e/real && node ../../../../packages/veyr/dist/cli.js record
```

