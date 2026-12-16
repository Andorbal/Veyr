// Veyr.Weaver: rewrites a built assembly so that it reports to Veyr.Recorder while it runs.
//
//   Veyr.Weaver <assembly.dll>              weave in place; the originals are kept as *.veyr-orig
//   Veyr.Weaver <assembly.dll> --out <dir>  write the woven assembly (and pdb, deps.json) to <dir>
//   Veyr.Weaver <assembly.dll> --restore    put the originals back
//   --recorder <Veyr.Recorder.dll>          the runtime to place beside the woven assembly
//                                           (default: the copy beside this tool)
//   --root <dir>                            the repository root the recording is made against: a source
//                                           file the pdb names outside it is looked for under it by the
//                                           end of its path (SourceRoot), and the weave says what it found
//   Veyr.Weaver --batch <list> [--restore]  every assembly named in <list>, one full path a line, in one
//                                           run: what veyr record uses. After each assembly's own output
//                                           comes a line "##veyr ok <path>" or "##veyr failed <path>".
//                                           An assembly with the same bytes as one already woven in the
//                                           run (a library copied into many test projects) is not woven
//                                           again: the first one's result is copied.
using Veyr.Weaver;

if (args.Length == 0 || args[0] is "-h" or "--help")
{
    Console.Error.WriteLine("usage: Veyr.Weaver <assembly.dll> [--out <dir>] [--restore] [--recorder <Veyr.Recorder.dll>] [--root <dir>]");
    return 2;
}

string? batch = args[0] == "--batch" && args.Length > 1 ? Path.GetFullPath(args[1]) : null;
string assembly = batch ?? Path.GetFullPath(args[0]);
string? outDir = null;
string recorder = Path.Combine(AppContext.BaseDirectory, "Veyr.Recorder.dll");
bool restore = false;
string? root = null;
for (int i = batch != null ? 2 : 1; i < args.Length; i++)
{
    switch (args[i])
    {
        case "--out": outDir = Path.GetFullPath(args[++i]); break;
        case "--recorder": recorder = Path.GetFullPath(args[++i]); break;
        case "--restore": restore = true; break;
        case "--root": root = Path.GetFullPath(args[++i]); break;
        default:
            Console.Error.WriteLine($"unknown argument: {args[i]}");
            return 2;
    }
}

if (batch != null)
{
    if (outDir != null)
    {
        Console.Error.WriteLine("--out cannot be used with --batch");
        return 2;
    }
    var woven = new WovenBefore();
    var roots = new SourceRoot(root);
    foreach (string line in File.ReadAllLines(batch))
    {
        if (string.IsNullOrWhiteSpace(line)) continue;
        string path = Path.GetFullPath(line.Trim());
        bool ok;
        try
        {
            ok = (restore ? Deployment.Restore(path) : AssemblyWeaver.Weave(path, null, recorder, woven, roots)) == 0;
        }
        catch (Exception error)
        {
            Console.WriteLine($"veyr-weave: {path}: {error.Message}");
            ok = false;
        }
        Console.WriteLine($"##veyr {(ok ? "ok" : "failed")} {path}");
    }
    return 0;
}

try
{
    if (restore) return Deployment.Restore(assembly);
    return AssemblyWeaver.Weave(assembly, outDir, recorder, null, new SourceRoot(root));
}
catch (Exception error)
{
    // A failed weave must leave the original untouched: nothing is written before the rewrite succeeds.
    Console.Error.WriteLine($"veyr-weave: {assembly}: {error.Message}");
    return 1;
}
