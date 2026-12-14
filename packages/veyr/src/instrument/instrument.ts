/**
 * Call tracing by source rewrite. Every function body is wrapped:
 *
 *   function save(a) { ...body }
 *   function save(a) { return __veyrT("src/a.ts|3-9|save", () => { ...body }); }
 *
 * and every `await x` inside a wrapped async function becomes
 * `__veyrR(__n, await __veyrH(__n, x))`, so a runtime can put the function
 * back on its call stack when it continues after the await.
 *
 * Input is JavaScript with a source map back to the original file (a
 * compiler's or bundler's output), or TypeScript with no map. Output keeps
 * the mapping to the original intact.
 */
import { TraceMap, originalPositionFor, type EncodedSourceMap } from '@jridgewell/trace-mapping';
import ts from 'typescript';

export type RawMap = EncodedSourceMap;

// Loaded with a plain require: the package's CommonJS type file does not parse
// (remapping 2.3.5), and its export differs between its two builds.
type Remapping = (input: RawMap, loader: (file: string) => RawMap | null) => RawMap;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const loaded = require('@jridgewell/remapping') as Remapping | { default: Remapping };
const remapping: Remapping = typeof loaded === 'function' ? loaded : loaded.default;

export interface InstrumentOptions {
  /**
   * The repository-relative path of the original file a function came from,
   * given the name the source map uses for it (null when there is no map).
   * Return null for a source that is not being recorded: its functions are
   * left alone.
   */
  relOf: (source: string | null) => string | null;
  /** Source map from the input back to the original. Read from an inline comment when omitted. */
  inputMap?: RawMap;
  /** True when the input is TypeScript. */
  typescript?: boolean;
}

export interface Instrumented {
  /** The rewritten code, with no source map comment. */
  code: string;
  /** Source map from `code` back to the original file(s). */
  map: RawMap;
  /** How many functions were wrapped. */
  wrapped: number;
}

const INLINE_MAP = /\n?\/\/# sourceMappingURL=data:application\/json[^,]*;base64,([A-Za-z0-9+/=]+)\s*$/;
const MAP_COMMENT = /\n?\/\/# sourceMappingURL=\S+\s*$/;

/** The source map in a trailing `//# sourceMappingURL=data:…` comment, if there is one. */
export function inlineMapOf(code: string): { map: RawMap | null; code: string } {
  const match = code.match(INLINE_MAP);
  if (!match?.[1]) return { map: null, code };
  try {
    const map = JSON.parse(Buffer.from(match[1], 'base64').toString('utf8')) as RawMap;
    return { map, code: code.replace(INLINE_MAP, '') };
  } catch {
    return { map: null, code };
  }
}

/** `code` with `map` appended as an inline comment. */
export function withInlineMap(code: string, map: RawMap): string {
  const encoded = Buffer.from(JSON.stringify(map)).toString('base64');
  return `${code}\n//# sourceMappingURL=data:application/json;charset=utf-8;base64,${encoded}`;
}

type Wrappable = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction | ts.MethodDeclaration;

const isWrappable = (node: ts.Node): node is Wrappable =>
  (ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node)) &&
  node.body !== undefined &&
  !(node as ts.FunctionDeclaration).asteriskToken;

const isAsync = (node: Wrappable): boolean =>
  Boolean(ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword));

const textOf = (node: ts.Node | undefined): string =>
  node && (ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isPrivateIdentifier(node))
    ? node.text
    : '';

/**
 * A name a reader would recognise: the function's own name, the variable or
 * property it is assigned to, the name esbuild's `__name(fn, "x")` helper
 * carries, "(post callback)" for an argument of `x.post(...)`, or "outer()"
 * for a function that `outer` returns.
 */
function nameOf(
  node: Wrappable,
  parent: ts.Node | undefined,
  enclosing: string,
  original: (name: ts.Node) => string | null
): string {
  // A minifier renames `add` to `t`; the source map remembers what it was called.
  const own = textOf(node.name);
  if (own) return (node.name && original(node.name)) ?? own;
  if (!parent) return '';
  if (
    ts.isVariableDeclaration(parent) ||
    ts.isPropertyAssignment(parent) ||
    ts.isPropertyDeclaration(parent)
  ) {
    return original(parent.name) ?? textOf(parent.name);
  }
  if (ts.isCallExpression(parent)) {
    const callee = parent.expression;
    const text = ts.isPropertyAccessExpression(callee) ? callee.name.text : textOf(callee);
    const second = parent.arguments[1];
    if (text === '__name' && second && ts.isStringLiteral(second)) return second.text;
    return text ? `(${text} callback)` : '';
  }
  if (ts.isNewExpression(parent)) {
    const text = textOf(parent.expression);
    return text ? `(${text} callback)` : '';
  }
  if (enclosing && (ts.isReturnStatement(parent) || ts.isArrowFunction(parent))) return `${enclosing}()`;
  return '';
}

interface Place {
  rel: string;
  start: number;
  end: number;
}

function transformer(
  placeOf: (node: ts.Node) => Place | null,
  originalName: (name: ts.Node) => string | null,
  count: { wrapped: number }
): ts.TransformerFactory<ts.SourceFile> {
  return (context) => {
    const f = context.factory;
    const id = (name: string): ts.Identifier => f.createIdentifier(name);

    const visit = (node: ts.Node, parent: ts.Node, inTracedAsync: boolean, enclosing: string): ts.Node => {
      if (isWrappable(node)) {
        const place = placeOf(node);
        if (place) {
          const async = isAsync(node);
          const name = nameOf(node, parent, enclosing, originalName);
          const plain = name && !name.startsWith('(') ? name.replace(/\(\)$/, '') : enclosing;
          const visited = ts.visitEachChild(node, (child) => visit(child, node, async, plain), context);
          const label = `${place.rel}|${place.start}-${place.end}|${name}`;
          const body = visited.body as ts.ConciseBody;
          let inner: ts.ArrowFunction;
          if (async) {
            const block = ts.isBlock(body) ? body : f.createBlock([f.createReturnStatement(body)], true);
            const guarded = f.createBlock(
              [
                f.createTryStatement(
                  block,
                  undefined,
                  f.createBlock(
                    [
                      f.createExpressionStatement(
                        f.createCallExpression(id('__veyrE'), undefined, [id('__n')])
                      ),
                    ],
                    true
                  )
                ),
              ],
              true
            );
            inner = f.createArrowFunction(
              [f.createModifier(ts.SyntaxKind.AsyncKeyword)],
              undefined,
              [f.createParameterDeclaration(undefined, undefined, '__n')],
              undefined,
              f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
              guarded
            );
          } else {
            inner = f.createArrowFunction(
              undefined,
              undefined,
              [],
              undefined,
              f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
              body
            );
          }
          count.wrapped++;
          const call = f.createCallExpression(id('__veyrT'), undefined, [
            f.createStringLiteral(label),
            inner,
          ]);
          const wrapped = f.createBlock([f.createReturnStatement(call)], true);
          if (ts.isArrowFunction(visited)) {
            return f.updateArrowFunction(
              visited,
              visited.modifiers,
              visited.typeParameters,
              visited.parameters,
              visited.type,
              visited.equalsGreaterThanToken,
              ts.isBlock(body) ? wrapped : call
            );
          }
          if (ts.isFunctionDeclaration(visited)) {
            return f.updateFunctionDeclaration(
              visited,
              visited.modifiers,
              visited.asteriskToken,
              visited.name,
              visited.typeParameters,
              visited.parameters,
              visited.type,
              wrapped
            );
          }
          if (ts.isFunctionExpression(visited)) {
            return f.updateFunctionExpression(
              visited,
              visited.modifiers,
              visited.asteriskToken,
              visited.name,
              visited.typeParameters,
              visited.parameters,
              visited.type,
              wrapped
            );
          }
          return f.updateMethodDeclaration(
            visited,
            visited.modifiers,
            visited.asteriskToken,
            visited.name,
            visited.questionToken,
            visited.typeParameters,
            visited.parameters,
            visited.type,
            wrapped
          );
        }
      }

      // Functions that are not wrapped (generators, accessors, constructors,
      // code from another source) start a scope where `__n` does not exist.
      const startsScope = ts.isFunctionLike(node);
      const visited = ts.visitEachChild(
        node,
        (child) => visit(child, node, startsScope ? false : inTracedAsync, enclosing),
        context
      );
      if (ts.isAwaitExpression(visited) && inTracedAsync) {
        const held = f.createCallExpression(id('__veyrH'), undefined, [id('__n'), visited.expression]);
        return f.createCallExpression(id('__veyrR'), undefined, [id('__n'), f.createAwaitExpression(held)]);
      }
      return visited;
    };

    return (sourceFile) =>
      ts.visitEachChild(sourceFile, (child) => visit(child, sourceFile, false, ''), context);
  };
}

/**
 * Wrap every function in `code` that belongs to a recorded source file.
 * Throws if the code cannot be parsed; callers leave such a file untouched.
 */
export function instrument(code: string, options: InstrumentOptions): Instrumented {
  const found = options.inputMap
    ? { map: options.inputMap, code: code.replace(MAP_COMMENT, '') }
    : inlineMapOf(code);
  const inputMap = found.map;
  const source = found.code;
  const tracer = inputMap && inputMap.mappings ? new TraceMap(inputMap) : null;
  const relCache = new Map<string | null, string | null>();
  const relOf = (name: string | null): string | null => {
    if (!relCache.has(name)) relCache.set(name, options.relOf(name));
    return relCache.get(name) ?? null;
  };

  let sourceFile: ts.SourceFile | undefined;
  const original = (position: number): { source: string | null; line: number } => {
    if (!sourceFile) return { source: null, line: 0 };
    const { line, character } = sourceFile.getLineAndCharacterOfPosition(position);
    if (!tracer) return { source: null, line: line + 1 };
    const found = originalPositionFor(tracer, { line: line + 1, column: character });
    return { source: found.source, line: found.line ?? 0 };
  };
  /** Where a function sits in the original; lines are 0 for compiler-generated code. */
  const placeOf = (node: ts.Node): Place | null => {
    const start = original(node.getStart(sourceFile));
    const fallback = tracer && tracer.sources.length === 1 ? (tracer.sources[0] ?? null) : null;
    const rel = relOf(start.source ?? fallback);
    if (!rel) return null;
    const end = start.line ? Math.max(start.line, original(node.getEnd() - 1).line) : 0;
    return { rel, start: start.line, end };
  };

  const originalName = (name: ts.Node): string | null => {
    if (!tracer || !sourceFile) return null;
    const { line, character } = sourceFile.getLineAndCharacterOfPosition(name.getStart(sourceFile));
    const found = originalPositionFor(tracer, { line: line + 1, column: character }).name;
    return found && /^[A-Za-z_$][\w$]*$/.test(found) ? found : null;
  };

  const count = { wrapped: 0 };
  const base = transformer(placeOf, originalName, count);
  const out = ts.transpileModule(source, {
    fileName: options.typescript ? 'module.ts' : 'module.js',
    reportDiagnostics: false,
    compilerOptions: {
      allowJs: true,
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ESNext,
      verbatimModuleSyntax: true,
      sourceMap: true,
      removeComments: false,
      jsx: ts.JsxEmit.Preserve,
    },
    transformers: {
      before: [
        (context) => {
          const run = base(context);
          return (file) => {
            sourceFile = file;
            return run(file);
          };
        },
      ],
    },
  });
  const outCode = out.outputText.replace(MAP_COMMENT, '');
  const stepMap = JSON.parse(out.sourceMapText ?? '{}') as RawMap;
  const first = stepMap.sources?.[0];
  const map = tracer && inputMap ? remapping(stepMap, (file) => (file === first ? inputMap : null)) : stepMap;
  return { code: outCode, map, wrapped: count.wrapped };
}
