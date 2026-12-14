using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.Text;

namespace Veyr.Weaver;

/// <summary>
/// Where a function starts and ends in its source file. A PDB only knows the lines of statements (for a
/// method written the usual way, the first is its opening brace), so the source itself is parsed.
/// Works for C# files that are on disk when the weaver runs; otherwise the caller falls back to the
/// statement lines.
/// </summary>
internal sealed class SourceSpans
{
    private readonly Dictionary<string, (SyntaxNode Root, SourceText Text)?> _files = [];

    /// <summary>The first and last line of the innermost method, local function or lambda around a position.</summary>
    public (int Line, int End)? FunctionAround(string path, int line, int column)
    {
        if (!_files.TryGetValue(path, out (SyntaxNode Root, SourceText Text)? file))
        {
            file = Parse(path);
            _files.Add(path, file);
        }
        if (file is not { } parsed || line < 1 || line > parsed.Text.Lines.Count) return null;

        TextLine textLine = parsed.Text.Lines[line - 1];
        int position = Math.Min(textLine.Start + Math.Max(column - 1, 0), textLine.End);
        for (SyntaxNode? node = parsed.Root.FindToken(position).Parent; node != null; node = node.Parent)
        {
            if (node is not (BaseMethodDeclarationSyntax or LocalFunctionStatementSyntax or AnonymousFunctionExpressionSyntax or AccessorDeclarationSyntax)) continue;
            // A declaration's node begins at its attributes; the function begins at what follows them.
            SyntaxNodeOrToken start = node.ChildNodesAndTokens().FirstOrDefault(child => !child.IsKind(SyntaxKind.AttributeList));
            int first = parsed.Text.Lines.GetLineFromPosition(start.SpanStart).LineNumber + 1;
            int last = parsed.Text.Lines.GetLineFromPosition(node.Span.End).LineNumber + 1;
            return (first, last);
        }
        return null;
    }

    private static (SyntaxNode, SourceText)? Parse(string path)
    {
        if (!path.EndsWith(".cs", StringComparison.OrdinalIgnoreCase) || !File.Exists(path)) return null;
        SourceText text = SourceText.From(File.ReadAllText(path));
        return (CSharpSyntaxTree.ParseText(text).GetRoot(), text);
    }
}
