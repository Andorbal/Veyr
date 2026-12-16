using System.Text;
using Mono.Cecil;
using Mono.Cecil.Cil;
using Mono.Cecil.Rocks;

namespace Veyr.Weaver;

/// <summary>
/// What the weaver does to an assembly:
///
///  1. Adds a class, &lt;VeyrMap&gt;, with one byte array per source file (a cell per line) and the id of
///     the assembly's first method. Its static constructor hands the arrays and a text map of files and
///     methods to Veyr.Recorder.Rt.Register.
///  2. At every sequence point with a real line, stores 1 in that line's cell.
///  3. Wraps every recorded method in try/finally: Rt.Enter(id) before, Rt.Leave(previous) in the finally.
///  4. Makes the module initializer call Rt.Boot, so the recorder connects before the first line runs, and
///     register the map at once, so every file of the assembly is known even if none of it runs.
///  5. In an assembly of NUnit tests, makes the tests the source of steps (see NUnit.cs): the module
///     initializer calls TestRun.Boot instead.
///
/// Async methods and iterators: the compiler moves the body into a state machine's MoveNext and leaves a
/// small "kickoff" method under the original name. The kickoff gets the try/finally (step 3), with the name
/// from the kickoff and the lines from MoveNext; MoveNext gets line counting only (step 2).
/// </summary>
internal static class AssemblyWeaver
{
    private const string MapTypeName = "<VeyrMap>";

    private sealed class SourceFile(int index, string path, string pdbPath)
    {
        public readonly int Index = index;
        public readonly string Path = path;
        /// <summary>The path as the pdb has it; Path differs when the file was found under the root by its end.</summary>
        public readonly string PdbPath = pdbPath;
        public readonly SortedSet<int> Lines = [];
        public FieldDefinition? Hits;
    }

    private sealed record Recorded(MethodDefinition Method, string Name, SourceFile File, int Line, int End);

    /// <summary>
    /// The format old-style .NET Framework projects write by default. It starts with a fixed line of
    /// text; a portable PDB starts with "BSJB".
    /// </summary>
    private static bool IsWindowsPdb(string pdbPath)
    {
        byte[] signature = "Microsoft C/C++ MSF 7.00"u8.ToArray();
        try
        {
            using FileStream stream = File.OpenRead(pdbPath);
            byte[] start = new byte[signature.Length];
            return stream.Read(start, 0, start.Length) == start.Length && start.AsSpan().SequenceEqual(signature);
        }
        catch (IOException)
        {
            return false; // no pdb at all: the reader says so in its own words
        }
    }

    public static int Weave(string assemblyPath, string? outDir, string recorderPath, WovenBefore? before = null, SourceRoot? roots = null)
    {
        if (!File.Exists(recorderPath)) throw new FileNotFoundException($"Veyr.Recorder.dll not found at {recorderPath}");
        string? key = before?.Key(assemblyPath);
        if (key != null && before!.TryCopy(key, assemblyPath, recorderPath)) return 0;

        if (IsWindowsPdb(Path.ChangeExtension(assemblyPath, ".pdb")))
        {
            throw new InvalidOperationException(
                "its .pdb is a Windows PDB, which cannot be read. Build it with a portable one: " +
                "msbuild /p:DebugType=portable, or <DebugType>portable</DebugType> in the project");
        }

        var resolver = new DefaultAssemblyResolver();
        resolver.AddSearchDirectory(Path.GetDirectoryName(assemblyPath)!);
        var readerParameters = new ReaderParameters
        {
            // In memory, so the file is not held open and can be replaced.
            InMemory = true,
            ReadSymbols = true,
            SymbolReaderProvider = new PortablePdbReaderProvider(),
            AssemblyResolver = resolver,
        };
        using AssemblyDefinition assembly = AssemblyDefinition.ReadAssembly(assemblyPath, readerParameters);
        ModuleDefinition module = assembly.MainModule;

        if (module.Types.Any(type => type.Name == MapTypeName))
        {
            Console.WriteLine($"veyr-weave: {Path.GetFileName(assemblyPath)} is already woven; left as it is");
            return 0;
        }

        // ---- plan: which methods count lines, which are recorded as calls ------------------------------
        var files = new Dictionary<string, SourceFile>();
        var counted = new List<MethodDefinition>();
        var recorded = new List<Recorded>();
        var skipped = new SortedDictionary<string, int>();
        SourceSpans sources = before?.Sources ?? new SourceSpans();
        roots ??= new SourceRoot(null);
        int fromStatements = 0;

        List<MethodDefinition> methods = module.GetTypes().SelectMany(type => type.Methods).Where(method => method.HasBody).ToList();
        var moveNextOf = new Dictionary<MethodDefinition, MethodDefinition>();
        var stateMachines = new HashSet<TypeDefinition>();
        foreach (MethodDefinition method in methods)
        {
            TypeDefinition? machine = StateMachineOf(method);
            MethodDefinition? moveNext = machine?.Methods.FirstOrDefault(candidate => candidate.Name == "MoveNext" && candidate.HasBody);
            if (machine == null || moveNext == null) continue;
            stateMachines.Add(machine);
            moveNextOf[method] = moveNext;
        }

        foreach (MethodDefinition method in methods)
        {
            List<SequencePoint> points = RealPoints(method);
            foreach (SequencePoint point in points) FileOf(files, point, roots).Lines.Add(point.StartLine);
            if (points.Count > 0) counted.Add(method);

            // The source a call event points at: the method's own lines, or its state machine's.
            List<SequencePoint> bodyPoints = moveNextOf.TryGetValue(method, out MethodDefinition? moveNext) ? RealPoints(moveNext) : points;
            string? reason = WhyNotRecorded(method, bodyPoints, stateMachines);
            if (reason != null)
            {
                skipped[reason] = skipped.GetValueOrDefault(reason) + 1;
                continue;
            }
            // A method normally sits in one file; with #line directives it may not, and then the file of
            // its first statement wins.
            SequencePoint firstPoint = bodyPoints.MinBy(point => point.Offset)!;
            SourceFile file = FileOf(files, firstPoint, roots);
            List<SequencePoint> inFile = bodyPoints.Where(point => point.Document.Url == firstPoint.Document.Url).ToList();
            (int Line, int End) span = (inFile.Min(point => point.StartLine), inFile.Max(point => point.EndLine));
            if (sources.FunctionAround(file.Path, firstPoint.StartLine, firstPoint.StartColumn) is { } exact)
            {
                // Trusted only when it encloses the statements: a stale or edited source file would not.
                if (exact.Line <= span.Line && exact.End >= span.End) span = exact;
            }
            else
            {
                fromStatements++;
            }
            recorded.Add(new Recorded(method, Names.Of(method), file, span.Line, span.End));
        }

        // ---- references into Veyr.Recorder, written by hand so the weaver needs no copy loaded ---------
        var recorderReference = new AssemblyNameReference("Veyr.Recorder", new Version(0, 1, 0, 0));
        module.AssemblyReferences.Add(recorderReference);
        var rt = new TypeReference("Veyr.Recorder", "Rt", module, recorderReference);
        var frame = new TypeReference("Veyr.Recorder", "Frame", module, recorderReference);
        TypeReference bytes = new ArrayType(module.TypeSystem.Byte);
        MethodReference boot = Static(rt, "Boot", module.TypeSystem.Void);
        MethodReference register = Static(rt, "Register", module.TypeSystem.Int32, new ArrayType(bytes), module.TypeSystem.String);
        MethodReference enter = Static(rt, "Enter", frame, module.TypeSystem.Int32);
        MethodReference leave = Static(rt, "Leave", module.TypeSystem.Void, frame);
        var testRun = new TypeReference("Veyr.Recorder", "TestRun", module, recorderReference);
        AssemblyNameReference? nunit = NUnit.FrameworkOf(module);
        int parallelism = 0;
        if (nunit != null)
        {
            parallelism = NUnit.RemoveParallelism(module);
            NUnit.AddStepSource(
                module,
                nunit,
                Static(testRun, "NUnitBefore", module.TypeSystem.Void, module.TypeSystem.Object),
                Static(testRun, "NUnitAfter", module.TypeSystem.Void, module.TypeSystem.Object));
            boot = Static(testRun, "Boot", module.TypeSystem.Void, module.TypeSystem.String);
        }

        // ---- the map class ----------------------------------------------------------------------------
        var map = new TypeDefinition(
            "",
            MapTypeName,
            TypeAttributes.NotPublic | TypeAttributes.Abstract | TypeAttributes.Sealed | TypeAttributes.BeforeFieldInit,
            module.TypeSystem.Object);
        module.Types.Add(map);
        var firstId = new FieldDefinition("Base", FieldAttributes.Assembly | FieldAttributes.Static, module.TypeSystem.Int32);
        map.Fields.Add(firstId);
        List<SourceFile> orderedFiles = files.Values.OrderBy(file => file.Index).ToList();
        foreach (SourceFile file in orderedFiles)
        {
            file.Hits = new FieldDefinition("H" + file.Index, FieldAttributes.Assembly | FieldAttributes.Static, bytes);
            map.Fields.Add(file.Hits);
        }
        map.Methods.Add(MapConstructor(module, assembly.Name.Name, orderedFiles, recorded, firstId, register, bytes));
        MethodDefinition touch = Touch(module, firstId);
        map.Methods.Add(touch);

        // ---- rewrite ----------------------------------------------------------------------------------
        var wrap = recorded.Select((entry, index) => (entry.Method, index)).ToDictionary(pair => pair.Method, pair => pair.index);
        foreach (MethodDefinition method in counted.Union(wrap.Keys))
        {
            method.Body.SimplifyMacros();
            CountLines(method, files);
            if (wrap.TryGetValue(method, out int index)) Wrap(method, index, firstId, enter, leave, frame);
            method.Body.OptimizeMacros();
        }
        CallFromModuleInitializer(module, boot, nunit != null ? TestProcessName(assembly) : null, touch);

        // ---- write ------------------------------------------------------------------------------------
        string target = Deployment.Prepare(assemblyPath, outDir);
        assembly.Write(target, new WriterParameters { WriteSymbols = true, SymbolWriterProvider = new PortablePdbWriterProvider() });
        Deployment.Finish(assemblyPath, target, recorderPath);

        var said = new List<string>
        {
            $"  {orderedFiles.Count} source files, {orderedFiles.Sum(file => file.Lines.Count)} executable lines",
            $"  {recorded.Count} methods recorded as calls, {counted.Count} methods count lines",
        };
        said.AddRange(PathsSaid(orderedFiles, roots));
        if (fromStatements > 0) said.Add($"  {fromStatements} of those have line/end taken from their statements (source not found, not C#, or top-level statements)");
        foreach ((string reason, int count) in skipped) said.Add($"  {count} not recorded as calls: {reason}");
        if (nunit != null)
        {
            said.Add($"  NUnit {nunit.Version.ToString(3)} tests: each test is a step, each fixture a scenario");
            if (parallelism > 0) said.Add($"  {parallelism} [Parallelizable] or [LevelOfParallelism] removed for the recording: the tests run one at a time");
        }
        Console.WriteLine($"veyr-weave: {Path.GetFileName(assemblyPath)} -> {target}");
        foreach (string line in said) Console.WriteLine(line);
        if (key != null) before!.Remember(key, assemblyPath, target, said);
        return 0;
    }

    /// <summary>
    /// What a test process is called on the page: the test assembly and the framework it was built for,
    /// "Shop.Basket.Tests/net48", so that a project built for two frameworks shows as two processes.
    /// </summary>
    internal static string TestProcessName(AssemblyDefinition assembly)
    {
        string? framework = assembly.CustomAttributes
            .FirstOrDefault(attribute => attribute.AttributeType.FullName == "System.Runtime.Versioning.TargetFrameworkAttribute")
            ?.ConstructorArguments.FirstOrDefault().Value as string;
        string? moniker = ShortFramework(framework);
        return moniker == null ? assembly.Name.Name : assembly.Name.Name + "/" + moniker;
    }

    /// <summary>".NETFramework,Version=v4.8" is net48, ".NETCoreApp,Version=v8.0" net8.0; anything else null.</summary>
    internal static string? ShortFramework(string? framework)
    {
        if (framework == null) return null;
        string[] parts = framework.Split(",Version=v");
        if (parts.Length != 2) return null;
        return parts[0] switch
        {
            ".NETFramework" => "net" + parts[1].Replace(".", ""),
            ".NETCoreApp" => "net" + parts[1],
            ".NETStandard" => "netstandard" + parts[1],
            _ => null,
        };
    }

    private static MethodReference Static(TypeReference type, string name, TypeReference returns, params TypeReference[] parameters)
    {
        var method = new MethodReference(name, returns, type) { HasThis = false };
        foreach (TypeReference parameter in parameters) method.Parameters.Add(new ParameterDefinition(parameter));
        return method;
    }

    /// <summary>Sequence points that stand for a line a person wrote.</summary>
    private static List<SequencePoint> RealPoints(MethodDefinition method)
    {
        if (!method.DebugInformation.HasSequencePoints) return [];
        return method.DebugInformation.SequencePoints.Where(point => !point.IsHidden && IsUserSource(point.Document.Url)).ToList();
    }

    /// <summary>Not the output of a source generator (under obj/, read by nobody), nor a file from a package.</summary>
    /// <summary>
    /// "source paths: …" lines: files found under the repository root in place of the folder the pdb names,
    /// and files that are not under it at all, whose calls and lines cannot be shown. veyr record prints them.
    /// </summary>
    private static IEnumerable<string> PathsSaid(List<SourceFile> files, SourceRoot roots)
    {
        if (roots.Root == null || files.Count == 0) yield break;
        List<SourceFile> moved = files.Where(file => file.Path != file.PdbPath).ToList();
        if (moved.Count > 0)
        {
            string from = string.Join(", ", roots.Replaced.Where(prefix => moved.Any(file => file.PdbPath.Replace('\\', '/').StartsWith(prefix, StringComparison.OrdinalIgnoreCase))));
            yield return $"  source paths: {moved.Count} of {files.Count} found under the repository root in place of {from}";
        }
        List<SourceFile> outside = files.Where(file => !roots.Under(file.Path)).ToList();
        if (outside.Count > 0)
        {
            yield return $"  source paths: {outside.Count} of {files.Count} are not under the repository root {roots.Root}, so their calls and lines are not shown; the .pdb names {outside[0].PdbPath}";
        }
    }

    private static bool IsUserSource(string path)
    {
        string normal = path.Replace('\\', '/');
        return !normal.Contains("/obj/")
            && !normal.EndsWith(".g.cs", StringComparison.OrdinalIgnoreCase)
            // A file a package adds to the build (Microsoft.NET.Test.Sdk's entry point) lives in the package cache.
            && !normal.Contains("/.nuget/packages/", StringComparison.OrdinalIgnoreCase);
    }

    private static SourceFile FileOf(Dictionary<string, SourceFile> files, SequencePoint point, SourceRoot roots)
    {
        string path = point.Document.Url;
        if (!files.TryGetValue(path, out SourceFile? file))
        {
            file = new SourceFile(files.Count, roots.Locate(path), path);
            files.Add(path, file);
        }
        return file;
    }

    /// <summary>The state machine type the compiler built for an async method or iterator, when there is one.</summary>
    private static TypeDefinition? StateMachineOf(MethodDefinition method)
    {
        foreach (CustomAttribute attribute in method.CustomAttributes)
        {
            if (attribute.AttributeType.Name is not ("AsyncStateMachineAttribute" or "IteratorStateMachineAttribute" or "AsyncIteratorStateMachineAttribute")) continue;
            if (attribute.ConstructorArguments.Count == 1 && attribute.ConstructorArguments[0].Value is TypeReference type) return type.Resolve();
        }
        return null;
    }

    /// <summary>Null when the method should be reported as a call; otherwise the reason it is not.</summary>
    private static string? WhyNotRecorded(MethodDefinition method, List<SequencePoint> bodyPoints, HashSet<TypeDefinition> stateMachines)
    {
        if (stateMachines.Contains(method.DeclaringType)) return "state machine internals (their kickoff method is recorded instead)";
        if (bodyPoints.Count == 0) return "no source lines (compiler-generated, or generated source)";
        if (method.IsConstructor) return "constructors";
        if (method.IsGetter || method.IsSetter || method.IsAddOn || method.IsRemoveOn) return "property and event accessors";
        if (method.Name == "Finalize" && method.IsVirtual) return "finalizers";
        if (method.ReturnType is ByReferenceType or RequiredModifierType or OptionalModifierType) return "ref returns";
        return null;
    }

    private static MethodDefinition MapConstructor(
        ModuleDefinition module,
        string assemblyName,
        List<SourceFile> files,
        List<Recorded> recorded,
        FieldDefinition firstId,
        MethodReference register,
        TypeReference bytes)
    {
        var text = new StringBuilder();
        text.Append("A\t").Append(assemblyName).Append('\n');
        foreach (SourceFile file in files) text.Append("F\t").Append(file.Path).Append('\t').Append(Ranges(file.Lines)).Append('\n');
        foreach (Recorded entry in recorded)
        {
            text.Append("M\t").Append(entry.File.Index).Append('\t').Append(entry.Line).Append('\t').Append(entry.End).Append('\t').Append(entry.Name).Append('\t').Append(Key(entry.Method)).Append('\n');
        }

        var constructor = new MethodDefinition(
            ".cctor",
            MethodAttributes.Private | MethodAttributes.Static | MethodAttributes.HideBySig | MethodAttributes.SpecialName | MethodAttributes.RTSpecialName,
            module.TypeSystem.Void);
        ILProcessor il = constructor.Body.GetILProcessor();
        foreach (SourceFile file in files)
        {
            il.Emit(OpCodes.Ldc_I4, file.Lines.Max + 1);
            il.Emit(OpCodes.Newarr, module.TypeSystem.Byte);
            il.Emit(OpCodes.Stsfld, file.Hits);
        }
        il.Emit(OpCodes.Ldc_I4, files.Count);
        il.Emit(OpCodes.Newarr, bytes);
        foreach (SourceFile file in files)
        {
            il.Emit(OpCodes.Dup);
            il.Emit(OpCodes.Ldc_I4, file.Index);
            il.Emit(OpCodes.Ldsfld, file.Hits);
            il.Emit(OpCodes.Stelem_Ref);
        }
        il.Emit(OpCodes.Ldstr, text.ToString());
        il.Emit(OpCodes.Call, register);
        il.Emit(OpCodes.Stsfld, firstId);
        il.Emit(OpCodes.Ret);
        constructor.Body.OptimizeMacros();
        return constructor;
    }

    /// <summary>
    /// How the recorder finds a method it is handed by reflection (a test, from the test framework):
    /// "Namespace.Type+Nested::Name/parameter-count". Not the metadata token, which changes when the woven
    /// assembly is written; overloads with as many parameters share a key, and the last one wins.
    /// </summary>
    private static string Key(MethodDefinition method) =>
        $"{method.DeclaringType.FullName.Replace('/', '+')}::{method.Name}/{method.Parameters.Count}";

    private static string Ranges(SortedSet<int> lines)
    {
        var text = new StringBuilder();
        int first = -1, last = -1;
        void Flush()
        {
            if (first < 0) return;
            if (text.Length > 0) text.Append(',');
            text.Append(first);
            if (last != first) text.Append('-').Append(last);
        }
        foreach (int line in lines)
        {
            if (first >= 0 && line == last + 1)
            {
                last = line;
                continue;
            }
            Flush();
            first = last = line;
        }
        Flush();
        return text.ToString();
    }

    /// <summary>
    /// At each sequence point: hits[line] = 1. The instruction the sequence point sits on is reused as the
    /// first instruction of the store, and its old content moves to a new instruction after it. That way
    /// every branch, exception-handler boundary and debug record that pointed at it now points at the
    /// store, and a jump to the line still counts the line.
    /// </summary>
    private static void CountLines(MethodDefinition method, Dictionary<string, SourceFile> files)
    {
        ILProcessor il = method.Body.GetILProcessor();
        foreach ((Instruction at, SequencePoint point) in method.DebugInformation.GetSequencePointMapping().ToList())
        {
            if (point.IsHidden || !IsUserSource(point.Document.Url)) continue;
            SourceFile file = files[point.Document.Url];

            Instruction moved = Instruction.Create(OpCodes.Nop);
            moved.OpCode = at.OpCode;
            moved.Operand = at.Operand;
            at.OpCode = OpCodes.Ldsfld;
            at.Operand = file.Hits;
            Instruction line = il.Create(OpCodes.Ldc_I4, point.StartLine);
            Instruction one = il.Create(OpCodes.Ldc_I4, 1);
            Instruction store = il.Create(OpCodes.Stelem_I1);
            il.InsertAfter(at, line);
            il.InsertAfter(line, one);
            il.InsertAfter(one, store);
            il.InsertAfter(store, moved);
        }
    }

    /// <summary>
    ///     previous = Rt.Enter(Base + index);
    ///     try { ...the method, each `ret` turned into `leave`... }
    ///     finally { Rt.Leave(previous); }
    ///     return result;
    /// </summary>
    private static void Wrap(MethodDefinition method, int index, FieldDefinition firstId, MethodReference enter, MethodReference leave, TypeReference frame)
    {
        MethodBody body = method.Body;
        ILProcessor il = body.GetILProcessor();
        Instruction first = body.Instructions[0];

        var previous = new VariableDefinition(frame);
        body.Variables.Add(previous);
        bool returnsValue = method.ReturnType.MetadataType != MetadataType.Void;
        VariableDefinition? result = null;
        if (returnsValue)
        {
            result = new VariableDefinition(method.ReturnType);
            body.Variables.Add(result);
        }
        body.InitLocals = true;

        Instruction finallyStart = il.Create(OpCodes.Ldloc, previous);
        Instruction ret = il.Create(OpCodes.Ret);
        Instruction after = returnsValue ? il.Create(OpCodes.Ldloc, result) : ret;

        foreach (Instruction instruction in body.Instructions.ToList())
        {
            if (instruction.OpCode == OpCodes.Ret)
            {
                // Changed in place, so branches to the `ret` still land on it.
                if (returnsValue)
                {
                    instruction.OpCode = OpCodes.Stloc;
                    instruction.Operand = result;
                    il.InsertAfter(instruction, il.Create(OpCodes.Leave, after));
                }
                else
                {
                    instruction.OpCode = OpCodes.Leave;
                    instruction.Operand = after;
                }
            }
            else if (instruction.OpCode == OpCodes.Tail)
            {
                // A tail call cannot leave a try block.
                instruction.OpCode = OpCodes.Nop;
                instruction.Operand = null;
            }
        }

        il.Append(finallyStart);
        il.Append(il.Create(OpCodes.Call, leave));
        il.Append(il.Create(OpCodes.Endfinally));
        il.Append(after);
        if (returnsValue) il.Append(ret);

        il.InsertBefore(first, il.Create(OpCodes.Ldsfld, firstId));
        il.InsertBefore(first, il.Create(OpCodes.Ldc_I4, index));
        il.InsertBefore(first, il.Create(OpCodes.Add));
        il.InsertBefore(first, il.Create(OpCodes.Call, enter));
        il.InsertBefore(first, il.Create(OpCodes.Stloc, previous));

        // Last in the table: the outermost handler comes after the ones it encloses.
        body.ExceptionHandlers.Add(new ExceptionHandler(ExceptionHandlerType.Finally)
        {
            TryStart = first,
            TryEnd = finallyStart,
            HandlerStart = finallyStart,
            HandlerEnd = after,
        });
    }

    /// <summary>
    /// &lt;VeyrMap&gt;.Touch(): reads Base, which runs the map's static constructor, which registers the map. A
    /// method of its own, never inlined, because the map class is beforefieldinit: a runtime may run its static
    /// constructor as soon as it compiles a method that reads one of its fields. Read from the module
    /// initializer itself, that would be before the initializer's first line, so before Boot (Mono does this).
    /// </summary>
    private static MethodDefinition Touch(ModuleDefinition module, FieldDefinition firstId)
    {
        var touch = new MethodDefinition("Touch", MethodAttributes.Assembly | MethodAttributes.Static | MethodAttributes.HideBySig, module.TypeSystem.Void)
        {
            ImplAttributes = MethodImplAttributes.NoInlining,
        };
        ILProcessor il = touch.Body.GetILProcessor();
        il.Emit(OpCodes.Ldsfld, firstId);
        il.Emit(OpCodes.Pop);
        il.Emit(OpCodes.Ret);
        return touch;
    }

    /// <param name="name">For a test assembly, its name, which TestRun.Boot takes; null for Rt.Boot.</param>
    private static void CallFromModuleInitializer(ModuleDefinition module, MethodReference boot, string? name, MethodDefinition touch)
    {
        TypeDefinition moduleType = module.Types.First(type => type.Name == "<Module>");
        MethodDefinition? initializer = moduleType.Methods.FirstOrDefault(method => method.Name == ".cctor");
        if (initializer == null)
        {
            initializer = new MethodDefinition(
                ".cctor",
                MethodAttributes.Private | MethodAttributes.Static | MethodAttributes.HideBySig | MethodAttributes.SpecialName | MethodAttributes.RTSpecialName,
                module.TypeSystem.Void);
            initializer.Body.GetILProcessor().Emit(OpCodes.Ret);
            moduleType.Methods.Add(initializer);
        }
        ILProcessor il = initializer.Body.GetILProcessor();
        Instruction first = initializer.Body.Instructions[0];
        if (name != null) il.InsertBefore(first, il.Create(OpCodes.Ldstr, name));
        il.InsertBefore(first, il.Create(OpCodes.Call, boot));
        il.InsertBefore(first, il.Create(OpCodes.Call, touch));
    }
}
