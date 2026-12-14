using System.Text.Json;
using System.Text.Json.Nodes;

namespace Veyr.Weaver;

/// <summary>
/// The files around a woven assembly: backups of what is replaced, Veyr.Recorder.dll beside it, and an
/// entry for the recorder in the application's deps.json (an app with a deps.json loads only what is
/// listed there, so a DLL merely copied into the folder is not found).
/// </summary>
internal static class Deployment
{
    private const string Backup = ".veyr-orig";
    private const string Library = "Veyr.Recorder/0.1.0.0";

    /// <summary>Back up what is about to be replaced; returns the path to write the woven assembly to.</summary>
    public static string Prepare(string assemblyPath, string? outDir)
    {
        if (outDir != null)
        {
            Directory.CreateDirectory(outDir);
            return Path.Combine(outDir, Path.GetFileName(assemblyPath));
        }
        foreach (string path in Replaced(assemblyPath)) BackUp(path);
        return assemblyPath;
    }

    public static void Finish(string assemblyPath, string target, string recorderPath)
    {
        string sourceDir = Path.GetDirectoryName(assemblyPath)!;
        string targetDir = Path.GetDirectoryName(target)!;
        File.Copy(recorderPath, Path.Combine(targetDir, "Veyr.Recorder.dll"), overwrite: true);

        // Every deps.json in the folder, not only the woven assembly's own: a woven library is loaded
        // by an application (or a test host) whose deps.json is the one that counts.
        foreach (string deps in Directory.GetFiles(sourceDir, "*.deps.json"))
        {
            JsonNode document = JsonNode.Parse(File.ReadAllText(deps))!;
            if (document["libraries"]?[Library] != null) continue;
            foreach ((string _, JsonNode? framework) in document["targets"]!.AsObject())
            {
                framework!.AsObject()[Library] = new JsonObject
                {
                    ["runtime"] = new JsonObject { ["Veyr.Recorder.dll"] = new JsonObject { ["assemblyVersion"] = "0.1.0.0", ["fileVersion"] = "0.1.0.0" } },
                };
            }
            document["libraries"]!.AsObject()[Library] = new JsonObject { ["type"] = "reference", ["serviceable"] = false, ["sha512"] = "" };
            string targetDeps = Path.Combine(targetDir, Path.GetFileName(deps));
            if (targetDeps == deps) BackUp(deps);
            File.WriteAllText(targetDeps, document.ToJsonString(new JsonSerializerOptions { WriteIndented = true }));
        }
    }

    public static int Restore(string assemblyPath)
    {
        int restored = 0;
        foreach (string path in Replaced(assemblyPath))
        {
            if (!File.Exists(path + Backup)) continue;
            File.Move(path + Backup, path, overwrite: true);
            restored++;
        }
        if (restored == 0)
        {
            Console.WriteLine($"veyr-weave: no backup beside {Path.GetFileName(assemblyPath)}; nothing restored");
            return 0;
        }
        // The recorder and the deps.json entries stay for as long as another assembly here is still woven.
        string directory = Path.GetDirectoryName(assemblyPath)!;
        if (Directory.GetFiles(directory, "*.dll" + Backup).Length == 0)
        {
            foreach (string deps in Directory.GetFiles(directory, "*.deps.json" + Backup))
            {
                File.Move(deps, deps[..^Backup.Length], overwrite: true);
            }
            File.Delete(Path.Combine(directory, "Veyr.Recorder.dll"));
        }
        Console.WriteLine($"veyr-weave: restored {Path.GetFileName(assemblyPath)}");
        return 0;
    }

    private static void BackUp(string path)
    {
        if (File.Exists(path) && !File.Exists(path + Backup)) File.Copy(path, path + Backup);
    }

    private static string[] Replaced(string assemblyPath) => [assemblyPath, Path.ChangeExtension(assemblyPath, ".pdb")];
}
