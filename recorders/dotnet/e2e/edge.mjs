/**
 * Runs the woven Edge fixture (Debug build) against the fake collector and checks what was recorded for
 * the awkward shapes: iterators, lambdas, local functions, exceptions, concurrent async branches.
 * run.sh has already checked that its output is the same woven and unwoven.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { startCollector } from './fake-collector.mjs';
import { dotnetRoot, outDir, repoRoot } from './harness.mjs';

// A URL, not a path: on Windows "D:\\…" is no module specifier.
const { validateEvent, linesOf } = await import(pathToFileURL(path.join(repoRoot, 'packages/sdk/dist/index.js')).href);

let failed = 0;
function check(label, ok, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && detail ? `\n      ${detail}` : ''}`);
}

const collector = await startCollector({ out: path.join(outDir, 'events-edge.jsonl'), root: repoRoot });
const env = { ...process.env, VEYR_COLLECTOR: collector.address, VEYR_ROOT: repoRoot, VEYR_PROCESS: 'edge', EDGE_WAIT: '1' };
delete env.DOTNET_STARTUP_HOOKS;
const child = spawn('dotnet', ['Edge.dll'], { cwd: path.join(outDir, 'edge-Debug-woven'), env });
let stdout = '';
let stderr = '';
child.stderr.on('data', (chunk) => (stderr += chunk));
await new Promise((resolve, reject) => {
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
    if (stdout.includes('EDGE_DONE')) resolve();
  });
  child.on('exit', () => reject(new Error(`Edge exited early:\n${stdout}\n${stderr}`)));
  setTimeout(() => reject(new Error(`Edge did not finish:\n${stdout}\n${stderr}`)), 30_000);
});
await collector.mark(1);
child.removeAllListeners('exit');
child.stdin.end('\n');
await new Promise((resolve) => child.on('exit', resolve));
await collector.close();

const events = collector.events.map((entry) => entry.event);
const problems = collector.events.flatMap((entry) => (entry.event ? validateEvent(entry.event).map((problem) => `${problem} <- ${entry.raw}`) : [`not JSON: ${entry.raw}`]));
check(`edge: all ${events.length} events pass validateEvent`, problems.length === 0, problems.slice(0, 3).join('\n      '));

const calls = events.filter((event) => event.type === 'call');
const byId = new Map(calls.map((call) => [call.id, call]));
const named = (name) => calls.filter((call) => call.name === name);
const kids = (parent, name) => calls.filter((call) => call.parent === parent?.id && (!name || call.name === name));
const parentName = (call) => byId.get(call?.parent)?.name;

const sourceFile = 'recorders/dotnet/fixtures/Edge/Program.cs';
const source = fs.readFileSync(path.join(dotnetRoot, 'fixtures/Edge/Program.cs'), 'utf8').split('\n');
const lineOf = (text) => {
  const at = source.findIndex((line) => line.includes(text));
  if (at < 0) throw new Error(`"${text}" is not in Edge/Program.cs`);
  return at + 1;
};

// names
const names = new Set(calls.map((call) => call.name));
const expectedNames = [
  'Program.Main',
  'Program.Main.Say',
  'Iterators.Evens',
  'Iterators.Guarded',
  'Iterators.CountAsync',
  'Iterators.SumAsync',
  'Box.Map',
  'Box.Describe',
  'Generic.Largest',
  'Generic.EchoAsync',
  'Generic.Sum',
  'Point.Scale',
  'Point.op_Addition',
  'Money.Add',
  'Money.System.IComparable<Edge.Money>.CompareTo',
  'IGreeter.Greet',
  'Lambdas.Counter.lambda',
  'Lambdas.Nested.lambda',
  'Lambdas.Factorial.Go',
  'Lambdas.Twice.Double',
  'Lambdas..cctor.lambda',
  'Flow.Describe',
  'Memory.Fill',
  'Memory.Advance',
  'Members.Hear',
  'Extensions.Shout',
  'Asyncs.ValueAsync',
  'Asyncs.Fire',
  'Asyncs.RunAsync.lambda',
];
const missing = expectedNames.filter((name) => !names.has(name));
check(`edge: ${expectedNames.length} expected call names are present (iterators, lambdas, local functions, generics, operators)`, missing.length === 0, `missing: ${missing}\n      got: ${[...names].sort()}`);
const unwanted = [...names].filter((name) => /\.ctor$|get_|set_|add_|remove_|MoveNext|<|Memory\.Second$/.test(name) && !name.includes('IComparable<'));
check('edge: no call for constructors, accessors, state-machine internals or the ref-returning method', unwanted.length === 0, `${unwanted}`);

// exact source spans
const span = (name) => `${named(name)[0]?.line}-${named(name)[0]?.end}`;
check(
  'edge: line/end are the function in the source (signature to closing brace), for a method, an iterator, a local function and a lambda',
  span('Flow.ReturnInTry') === `${lineOf('public static int ReturnInTry')}-${lineOf('public static int ReturnInTry') + 11}` &&
    span('Iterators.Evens') === `${lineOf('IEnumerable<int> Evens')}-${lineOf('IEnumerable<int> Evens') + 7}` &&
    span('Lambdas.Factorial.Go') === `${lineOf('int Go(int k)')}-${lineOf('int Go(int k)') + 3}` &&
    span('Lambdas.Counter.lambda') === `${lineOf('Action bump')}-${lineOf('Action bump')}`,
  `${span('Flow.ReturnInTry')} ${span('Iterators.Evens')} ${span('Lambdas.Factorial.Go')} ${span('Lambdas.Counter.lambda')}`
);
check('edge: every call names Edge/Program.cs with line <= end', calls.every((call) => call.file === sourceFile && call.line >= 1 && call.line <= call.end));

// parents
const main = named('Program.Main')[0];
check('edge: Program.Main is the one root (indirect, no parent); every other call has a parent that was sent', named('Program.Main').length === 1 && main.indirect === true && !main.parent && calls.every((call) => call === main || byId.has(call.parent)));
{
  const after = named('Tree.AfterException')[0];
  const thrower = kids(after, 'Tree.Thrower')[0];
  check(
    'edge: after an exception unwinds two recorded frames, the next call has the catching method as parent',
    kids(thrower, 'Tree.Deeper').length === 1 && kids(after, 'Tree.Witness').length === 1 && named('Tree.Witness').every((call) => parentName(call)?.startsWith('Tree.AfterException'))
  );
  const afterAsync = named('Tree.AfterExceptionAsync')[0];
  check('edge: the same after an exception thrown past an await', kids(afterAsync, 'Asyncs.FailAsync').length === 1 && kids(afterAsync, 'Tree.Witness').length === 1);
}
{
  const fan = named('Asyncs.FanOutAsync')[0];
  const branches = kids(fan, 'Asyncs.BranchAsync');
  // The four branches are the same function from the same caller, so they are folded into one call with a
  // count of 4, and their Leaf calls into one with a count of 8: under BranchAsync, never under FanOutAsync.
  const leaves = kids(branches[0], 'Asyncs.Leaf');
  check(
    'edge: Task.WhenAll of 4 interleaved branches: BranchAsync ×4 under FanOutAsync, and all 8 Leaf calls under BranchAsync',
    branches.length === 1 && branches[0].count === 4 && leaves.length === 1 && leaves[0].count === 8 && kids(branches[0]).length === 1 && kids(fan, 'Asyncs.Leaf').length === 0,
    JSON.stringify({ branches: branches.map((b) => b.count), leaves: leaves.map((l) => l.count) })
  );
}
{
  const run = named('Asyncs.RunAsync')[0];
  const lambda = kids(run, 'Asyncs.RunAsync.lambda')[0];
  check('edge: Task.Run: RunAsync -> lambda (on a pool thread) -> Leaf', kids(lambda, 'Asyncs.Leaf').length === 1);
  check('edge: async void: Fire has VoidAsync as parent', parentName(named('Asyncs.Fire')[0]) === 'Asyncs.VoidAsync');
  check('edge: ConfigureAwait(false): the call after the await has ConfigureAwaitAsync as parent', kids(named('Asyncs.ConfigureAwaitAsync')[0], 'Asyncs.Leaf').length === 1);
}
{
  const depth = named('Flow.Depth');
  let longest = 0;
  for (const call of depth) {
    let length = 1;
    for (let at = call; parentName(at) === 'Flow.Depth'; at = byId.get(at.parent)) length++;
    longest = Math.max(longest, length);
  }
  check('edge: recursion 2001 deep is 2001 calls in one chain', depth.length === 2001 && longest === 2001, `${depth.length} calls, longest chain ${longest}`);
}
{
  // An iterator's body runs when it is enumerated, not when the method is called.
  const evens = named('Iterators.Evens')[0];
  check('edge: an iterator is one call, made by the method that called it', named('Iterators.Evens').length === 1 && parentName(evens) === 'Program.Main');
}

// lines
{
  const ran = new Set(events.filter((event) => event.type === 'lines' && event.file === sourceFile).flatMap((event) => [...linesOf(event.ran)]));
  const executable = linesOf(events.find((event) => event.type === 'source' && event.file === sourceFile)?.executable ?? []);
  const mustRun = ['yield return n;', 'log.Add("disposed");', 'return "not a number";', 'return "positive";', 'return "negative";', 'return "five-ish";', 'done.SetResult("fired");', 'return ref s_numbers[1];', 'Created = "yes";', '_celsius = (value - 32) * 5 / 9;', 'throw new InvalidOperationException("deep");'];
  // Lines, not statements: `if (x) throw ...;` on one line counts as run when only the `if` ran.
  const mustNot = ['return "zero";', 'return "no error";'];
  const notRun = mustRun.filter((text) => !ran.has(lineOf(text)));
  const wronglyRun = mustNot.filter((text) => ran.has(lineOf(text)));
  check(`edge: ${mustRun.length} lines that ran are reported (inside iterators, catch blocks, filters, async void, a ref-returning method, a static constructor, a setter)`, notRun.length === 0, `not reported: ${notRun}`);
  check(`edge: ${mustNot.length} lines that cannot have run are executable but not reported`, wronglyRun.length === 0 && mustNot.every((text) => executable.has(lineOf(text))), `reported: ${wronglyRun}`);
  check('edge: every reported line is an executable line', [...ran].every((line) => executable.has(line)));
}

// A root that the sources are not under: nothing about them may be sent, and nothing may break.
{
  const elsewhere = await startCollector({ out: path.join(outDir, 'events-edge-elsewhere.jsonl'), root: repoRoot });
  const other = spawn('dotnet', ['Edge.dll'], { cwd: path.join(outDir, 'edge-Debug-woven'), env: { ...env, VEYR_COLLECTOR: elsewhere.address, VEYR_ROOT: path.join(dotnetRoot, 'src') } });
  await elsewhere.waitForProvider();
  let text = '';
  await new Promise((resolve, reject) => {
    other.stdout.on('data', (chunk) => {
      text += chunk;
      if (text.includes('EDGE_DONE')) resolve();
    });
    setTimeout(() => reject(new Error(`Edge did not finish:\n${text}`)), 30_000);
  });
  await elsewhere.mark(1);
  other.stdin.end('\n');
  await new Promise((resolve) => other.on('exit', resolve));
  await elsewhere.close();
  const types = elsewhere.events.map((entry) => entry.event?.type);
  check('edge: with VEYR_ROOT set to a directory the sources are not in, only hello and marked are sent, and the output is unchanged', types.join(',') === 'hello,marked' && text.replace('EDGE_DONE\n', '') === stdout.replace('EDGE_DONE\n', ''), types.slice(0, 10).join(','));
}

console.log(failed === 0 ? 'edge: all checks passed' : `edge: ${failed} CHECK(S) FAILED`);
process.exit(failed === 0 ? 0 : 1);
