using Mono.Cecil;
using Mono.Cecil.Cil;

namespace Veyr.Weaver;

/// <summary>
/// NUnit tests as the source of steps. In an assembly of NUnit 3, 4 or 5 tests the weaver also:
///
///  1. Adds a class, &lt;VeyrTestAction&gt;, that implements NUnit.Framework.ITestAction and forwards
///     BeforeTest and AfterTest to Veyr.Recorder.TestRun, and puts it on the assembly as an attribute. NUnit
///     runs an assembly-level action around every test, on the test's own thread, with no change to the
///     project and whichever runner runs the tests (dotnet test, vstest.console, nunit3-console, an IDE).
///  2. Removes [Parallelizable] and [LevelOfParallelism], so the tests run one at a time: steps from two tests
///     at once would mix.
///
/// The class is compiled against the nunit.framework and the core library the assembly itself references,
/// so it fits whatever versions those are, on .NET Framework and on modern .NET. ITestAction has had the same
/// shape from NUnit 3.0 to 5.0.
/// </summary>
internal static class NUnit
{
    private const string ActionTypeName = "<VeyrTestAction>";

    private static readonly HashSet<string> TestAttributes =
        ["TestAttribute", "TestCaseAttribute", "TestCaseSourceAttribute", "TheoryAttribute"];

    private static readonly HashSet<string> Parallelism =
        ["NUnit.Framework.ParallelizableAttribute", "NUnit.Framework.LevelOfParallelismAttribute"];

    /// <summary>The nunit.framework this module was built against, when it holds NUnit 3 or later tests; else null.</summary>
    public static AssemblyNameReference? FrameworkOf(ModuleDefinition module)
    {
        AssemblyNameReference? nunit = module.AssemblyReferences.FirstOrDefault(reference =>
            reference.Name.Equals("nunit.framework", StringComparison.OrdinalIgnoreCase));
        if (nunit == null || nunit.Version.Major < 3) return null;
        bool hasTests = module.GetTypes()
            .SelectMany(type => type.Methods)
            .Any(method => method.CustomAttributes.Any(attribute =>
                attribute.AttributeType.Namespace == "NUnit.Framework" && TestAttributes.Contains(attribute.AttributeType.Name)));
        return hasTests ? nunit : null;
    }

    /// <summary>Removes NUnit's parallelism attributes everywhere in the module; returns how many.</summary>
    public static int RemoveParallelism(ModuleDefinition module)
    {
        int removed = Remove(module.Assembly.CustomAttributes) + Remove(module.CustomAttributes);
        foreach (TypeDefinition type in module.GetTypes())
        {
            removed += Remove(type.CustomAttributes);
            foreach (MethodDefinition method in type.Methods) removed += Remove(method.CustomAttributes);
        }
        return removed;
    }

    private static int Remove(IList<CustomAttribute> attributes)
    {
        int removed = 0;
        for (int i = attributes.Count - 1; i >= 0; i--)
        {
            if (!Parallelism.Contains(attributes[i].AttributeType.FullName)) continue;
            attributes.RemoveAt(i);
            removed++;
        }
        return removed;
    }

    /// <summary>
    ///     internal sealed class &lt;VeyrTestAction&gt; : System.Attribute, NUnit.Framework.ITestAction
    ///     {
    ///         public void BeforeTest(ITest test) => Veyr.Recorder.TestRun.NUnitBefore(test);
    ///         public void AfterTest(ITest test) => Veyr.Recorder.TestRun.NUnitAfter(test);
    ///         public ActionTargets Targets => ActionTargets.Test | ActionTargets.Suite;
    ///     }
    ///     [assembly: &lt;VeyrTestAction&gt;]
    /// Suite is in Targets so that the end of the assembly's run, the last suite, closes the last scenario.
    /// </summary>
    public static void AddStepSource(ModuleDefinition module, AssemblyNameReference nunit, MethodReference before, MethodReference after)
    {
        var attribute = new TypeReference("System", "Attribute", module, module.TypeSystem.CoreLibrary);
        var attributeConstructor = new MethodReference(".ctor", module.TypeSystem.Void, attribute) { HasThis = true };
        var testAction = new TypeReference("NUnit.Framework", "ITestAction", module, nunit);
        var test = new TypeReference("NUnit.Framework.Interfaces", "ITest", module, nunit);
        var targets = new TypeReference("NUnit.Framework", "ActionTargets", module, nunit, valueType: true);

        var type = new TypeDefinition(
            "",
            ActionTypeName,
            TypeAttributes.NotPublic | TypeAttributes.Sealed | TypeAttributes.BeforeFieldInit | TypeAttributes.Class,
            attribute);
        type.Interfaces.Add(new InterfaceImplementation(testAction));

        var constructor = new MethodDefinition(
            ".ctor",
            MethodAttributes.Public | MethodAttributes.HideBySig | MethodAttributes.SpecialName | MethodAttributes.RTSpecialName,
            module.TypeSystem.Void);
        ILProcessor il = constructor.Body.GetILProcessor();
        il.Emit(OpCodes.Ldarg_0);
        il.Emit(OpCodes.Call, attributeConstructor);
        il.Emit(OpCodes.Ret);
        type.Methods.Add(constructor);

        type.Methods.Add(Forward("BeforeTest", test, before, module));
        type.Methods.Add(Forward("AfterTest", test, after, module));

        const MethodAttributes Implementation =
            MethodAttributes.Public | MethodAttributes.Final | MethodAttributes.Virtual | MethodAttributes.NewSlot | MethodAttributes.HideBySig;
        var getTargets = new MethodDefinition("get_Targets", Implementation | MethodAttributes.SpecialName, targets);
        il = getTargets.Body.GetILProcessor();
        il.Emit(OpCodes.Ldc_I4_3); // ActionTargets.Test (1) | ActionTargets.Suite (2)
        il.Emit(OpCodes.Ret);
        type.Methods.Add(getTargets);
        type.Properties.Add(new PropertyDefinition("Targets", PropertyAttributes.None, targets) { GetMethod = getTargets });

        module.Types.Add(type);
        module.Assembly.CustomAttributes.Add(new CustomAttribute(constructor));
    }

    private static MethodDefinition Forward(string name, TypeReference test, MethodReference target, ModuleDefinition module)
    {
        var method = new MethodDefinition(
            name,
            MethodAttributes.Public | MethodAttributes.Final | MethodAttributes.Virtual | MethodAttributes.NewSlot | MethodAttributes.HideBySig,
            module.TypeSystem.Void);
        method.Parameters.Add(new ParameterDefinition("test", ParameterAttributes.None, test));
        ILProcessor il = method.Body.GetILProcessor();
        il.Emit(OpCodes.Ldarg_1);
        il.Emit(OpCodes.Call, target);
        il.Emit(OpCodes.Ret);
        return method;
    }
}
