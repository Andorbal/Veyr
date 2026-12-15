using System.Security.Cryptography;

namespace Veyr.Weaver;

/// <summary>
/// What one batch run has woven so far. A large solution copies the same library into the bin folder of
/// every test project that uses it; an assembly whose bytes, and whose pdb's bytes, match one already woven
/// in the run gets a copy of that result rather than a second weave. The sources read to find where
/// functions begin are kept for the whole run too.
/// </summary>
internal sealed class WovenBefore
{
    private readonly Dictionary<string, (byte[] Assembly, byte[] Pdb, string From, List<string> Said)> _woven = [];

    public SourceSpans Sources { get; } = new();

    /// <summary>The key for an assembly as it stands, or null when it has no pdb (the weave says why).</summary>
    public string? Key(string assemblyPath)
    {
        string pdb = Path.ChangeExtension(assemblyPath, ".pdb");
        if (!File.Exists(assemblyPath) || !File.Exists(pdb)) return null;
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        hash.AppendData(File.ReadAllBytes(assemblyPath));
        hash.AppendData(File.ReadAllBytes(pdb));
        return Convert.ToHexString(hash.GetHashAndReset());
    }

    public void Remember(string key, string assemblyPath, string target, List<string> said)
    {
        _woven[key] = (File.ReadAllBytes(target), File.ReadAllBytes(Path.ChangeExtension(target, ".pdb")), assemblyPath, said);
    }

    /// <summary>Write the earlier result in place of the assembly, as a weave would. False if there is none.</summary>
    public bool TryCopy(string key, string assemblyPath, string recorderPath)
    {
        if (!_woven.TryGetValue(key, out (byte[] Assembly, byte[] Pdb, string From, List<string> Said) earlier)) return false;
        string target = Deployment.Prepare(assemblyPath, null);
        File.WriteAllBytes(target, earlier.Assembly);
        File.WriteAllBytes(Path.ChangeExtension(target, ".pdb"), earlier.Pdb);
        Deployment.Finish(assemblyPath, target, recorderPath);
        Console.WriteLine($"veyr-weave: {Path.GetFileName(assemblyPath)} -> {target} (the same as {earlier.From}: its result copied)");
        foreach (string line in earlier.Said) Console.WriteLine(line);
        return true;
    }
}
