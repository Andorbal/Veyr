namespace Veyr.Weaver;

/// <summary>
/// Where the source files a pdb names are on this machine. A pdb holds the paths the compiler was given,
/// and they need not be under the repository root Veyr records against:
///   - the same folder under another name: a drive letter and a share (Z:\app and \\Mac\Home\app), a
///     link and its target;
///   - a build on another machine sharing the folder (a pdb written on a Mac and run on a Windows virtual
///     machine names /Users/…);
///   - a PathMap, or a deterministic CI build, which writes /_/….
/// A path outside the root is looked for under it by its end, longest end first ("app/Shop/Basket.cs",
/// then "Shop/Basket.cs"); the part it replaced is remembered for the next path. Without a root, every
/// path stays as the pdb has it.
/// </summary>
internal sealed class SourceRoot(string? root)
{
    private static readonly StringComparison s_comparison =
        Path.DirectorySeparatorChar == '\\' ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;

    private readonly string? _root = root == null ? null : Path.GetFullPath(root);
    private readonly Dictionary<string, string?> _found = new(StringComparer.Ordinal);
    private readonly List<string> _prefixes = [];

    public string? Root => _root;

    /// <summary>The path to use for a pdb's path: itself when it is under the root or cannot be found there.</summary>
    public string Locate(string path)
    {
        if (_root == null || Under(path)) return path;
        if (_found.TryGetValue(path, out string? known)) return known ?? path;
        string normal = path.Replace('\\', '/');
        string? found = null;
        foreach (string prefix in _prefixes)
        {
            if (!normal.StartsWith(prefix, s_comparison)) continue;
            string candidate = Join(normal[prefix.Length..].Split('/', StringSplitOptions.RemoveEmptyEntries));
            if (File.Exists(candidate))
            {
                found = candidate;
                break;
            }
        }
        if (found == null)
        {
            string[] parts = normal.Split('/', StringSplitOptions.RemoveEmptyEntries);
            // At least a folder and a file name: a file name alone is too easily another file.
            for (int skip = 1; skip <= parts.Length - 2 && found == null; skip++)
            {
                string candidate = Join(parts[skip..]);
                if (!File.Exists(candidate)) continue;
                found = candidate;
                string rest = string.Join('/', parts[skip..]);
                string prefix = normal[..^rest.Length];
                if (!_prefixes.Contains(prefix)) _prefixes.Add(prefix);
            }
        }
        _found[path] = found;
        return found ?? path;
    }

    /// <summary>The parts of pdb paths that were replaced by the root, as "Z:/app/ for \\Mac\Home\app".</summary>
    public IEnumerable<string> Replaced => _prefixes;

    public bool Under(string path)
    {
        if (_root == null) return true;
        string normalRoot = _root.Replace('\\', '/').TrimEnd('/') + "/";
        return path.Replace('\\', '/').StartsWith(normalRoot, s_comparison);
    }

    private string Join(string[] parts) => Path.Combine([_root!, .. parts]);
}
