// Veyr.Weaver: rewrites a built assembly so that it reports to Veyr.Recorder while it runs.
//
//   Veyr.Weaver <assembly.dll>              weave in place; the originals are kept as *.veyr-orig
//   Veyr.Weaver <assembly.dll> --out <dir>  write the woven assembly (and pdb, deps.json) to <dir>
//   Veyr.Weaver <assembly.dll> --restore    put the originals back
//   --recorder <Veyr.Recorder.dll>          the runtime to place beside the woven assembly
//                                           (default: the copy beside this tool)
using Veyr.Weaver;

if (args.Length == 0 || args[0] is "-h" or "--help")
{
    Console.Error.WriteLine("usage: Veyr.Weaver <assembly.dll> [--out <dir>] [--restore] [--recorder <Veyr.Recorder.dll>]");
    return 2;
}

string assembly = Path.GetFullPath(args[0]);
string? outDir = null;
string recorder = Path.Combine(AppContext.BaseDirectory, "Veyr.Recorder.dll");
bool restore = false;
for (int i = 1; i < args.Length; i++)
{
    switch (args[i])
    {
        case "--out": outDir = Path.GetFullPath(args[++i]); break;
        case "--recorder": recorder = Path.GetFullPath(args[++i]); break;
        case "--restore": restore = true; break;
        default:
            Console.Error.WriteLine($"unknown argument: {args[i]}");
            return 2;
    }
}

try
{
    if (restore) return Deployment.Restore(assembly);
    return AssemblyWeaver.Weave(assembly, outDir, recorder);
}
catch (Exception error)
{
    // A failed weave must leave the original untouched: nothing is written before the rewrite succeeds.
    Console.Error.WriteLine($"veyr-weave: {assembly}: {error.Message}");
    return 1;
}
