using System.Text.RegularExpressions;
using Mono.Cecil;

namespace Veyr.Weaver;

/// <summary>
/// The name a reader should see for a method: `OrderService.PlaceAsync`. The compiler's own names for
/// lambdas and local functions are turned back into something close to the source:
///
///   Program.&lt;Main&gt;$                               Program.Main
///   Program.&lt;&gt;c.&lt;&lt;Main&gt;$&gt;b__0_2                  Program.Main.lambda
///   OrderService.&lt;PlaceAsync&gt;g__Check|3_0          OrderService.PlaceAsync.Check
/// </summary>
internal static partial class Names
{
    [GeneratedRegex(@"^<(?<outer>.+)>b__")]
    private static partial Regex Lambda();

    [GeneratedRegex(@"^<(?<outer>.+)>g__(?<name>[^|]+)\|")]
    private static partial Regex LocalFunction();

    public static string Of(MethodDefinition method)
    {
        // <>c and <>c__DisplayClass hold lambdas; the type a person wrote is further out.
        TypeDefinition type = method.DeclaringType;
        while (type.DeclaringType != null && type.Name.StartsWith('<')) type = type.DeclaringType;
        return TypeName(type) + "." + Method(method.Name);
    }

    private static string TypeName(TypeDefinition type)
    {
        string name = type.Name;
        int arity = name.IndexOf('`');
        return arity < 0 ? name : name[..arity];
    }

    private static string Method(string name)
    {
        if (name == "<Main>$") return "Main";
        Match lambda = Lambda().Match(name);
        if (lambda.Success) return Method(lambda.Groups["outer"].Value) + ".lambda";
        Match local = LocalFunction().Match(name);
        if (local.Success) return Method(local.Groups["outer"].Value) + "." + local.Groups["name"].Value;
        return name;
    }
}
