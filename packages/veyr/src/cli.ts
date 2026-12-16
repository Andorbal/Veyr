#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { validateEvent } from '@veyr/sdk';
import { buildSite } from './build/build.js';
import { loadConfig, sourceFilter } from './config.js';
import { explore } from './explore.js';
import { init } from './init.js';
import { checkProvider } from './provider-check.js';
import { record, repoRoot } from './record.js';
import { formatReport, formatStep, summarize } from './report.js';

const HELP = `veyr: record an application while its scenarios run, and see what the code did.

  veyr init
      Look at this project and write a first veyr.config.json.

  veyr record [--base <ref>] [--config <file>] [--out <dir>] [-- <command>]
      Run the scenarios and build the page. <command> is whatever runs them
      (for example: npx playwright test); it overrides steps.run in the config.
      With --base, lines changed since that git ref are marked, and changed
      lines that no step ran are listed. Without it you get a tour.

  veyr explore <url> [--title <text>] [--base <ref>] [--config <file>] [--out <dir>]
      Record a session you click through. Opens a browser on <url> (with your
      project's own Playwright); use the application, then close the window.
      Each thing you do, and what the application did until it went quiet,
      becomes a step.

  veyr build [--base <ref>] [--config <file>] [--out <dir>]
      Rebuild the page from the last recording, for example with another --base.

  veyr report [--step <id>] [--json] [--config <file>] [--out <dir>]
      The last recording as text, for a reader with no browser: which
      processes reported, what each step ran, and (with a base) the changed
      lines no step ran. --step 1.2 prints one step in full: its requests
      with bodies, the call tree and the lines that ran. --json prints the
      summary as JSON.

  veyr show [--out <dir>]
      Print where the page is.

  veyr validate <file.jsonl | recording dir>
      Check events against the recording format and explain each problem.

  veyr provider check [--steps <n>] [--during <command>] -- <command>
      Start your own provider with <command>, give it a short session, and
      report what arrived and what was wrong with it. A provider that reports
      no scenarios is given <n> steps (default 2) to answer; --during runs a
      command inside each of them so there is something to see.
      See docs/providers.md.

Setting up a project, step by step (written for agents too): docs/using-veyr.md
`;

interface Args {
  flags: Map<string, string>;
  rest: string[];
  positional: string[];
}

function parse(argv: string[]): Args {
  const flags = new Map<string, string>();
  const positional: string[] = [];
  let rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === '--') {
      rest = argv.slice(i + 1);
      break;
    }
    if (arg.startsWith('--')) {
      const [name = '', inline] = arg.slice(2).split('=');
      const next = argv[i + 1];
      if (inline !== undefined) flags.set(name, inline);
      else if (next !== undefined && !next.startsWith('--')) {
        flags.set(name, next);
        i++;
      } else flags.set(name, 'true');
    } else positional.push(arg);
  }
  return { flags, rest, positional };
}

function validate(target: string): number {
  const file = fs.statSync(target).isDirectory() ? path.join(target, 'recording.jsonl') : target;
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  let bad = 0;
  let count = 0;
  lines.forEach((line, i) => {
    if (!line.trim()) return;
    count++;
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      console.log(`line ${i + 1}: not JSON`);
      bad++;
      return;
    }
    // A recording wraps each event; a provider's own output does not.
    const inner = (event as { e?: unknown }).e ?? event;
    for (const problem of validateEvent(inner)) {
      console.log(`line ${i + 1}: ${problem}`);
      bad++;
    }
  });
  console.log(bad ? `${bad} problems in ${count} events` : `${count} events, all valid`);
  return bad ? 1 : 0;
}

async function main(): Promise<number> {
  const [command, ...argv] = process.argv.slice(2);
  const args = parse(argv);
  const cwd = process.cwd();
  const base = args.flags.get('base') ?? null;

  if (command === 'record') {
    const result = await record({
      cwd,
      config: args.flags.get('config'),
      base,
      out: args.flags.get('out'),
      command: args.rest,
    });
    report(result.summary, base);
    console.log(`\nPage: ${result.page}`);
    return result.exitCode;
  }
  if (command === 'init') {
    const result = init(cwd);
    if (result.written) console.log(`Wrote ${result.file}`);
    for (const note of result.notes) console.log(`- ${note}`);
    return 0;
  }
  if (command === 'explore') {
    const url = args.positional[0];
    if (!url) {
      console.error('veyr explore <url>   for example: veyr explore http://localhost:5173');
      return 1;
    }
    const result = await explore({
      cwd,
      url,
      title: args.flags.get('title'),
      config: args.flags.get('config'),
      base,
      out: args.flags.get('out'),
    });
    report(result.summary, base);
    console.log(`\nPage: ${result.page}`);
    return result.exitCode;
  }
  if (command === 'build') {
    const { config } = loadConfig(cwd, args.flags.get('config'));
    const out = path.resolve(cwd, args.flags.get('out') ?? config.out ?? '.veyr');
    const summary = buildSite({
      recording: path.join(out, 'recording'),
      site: path.join(out, 'site'),
      root: repoRoot(cwd),
      base,
      sources: sourceFilter(config),
      mask: config.mask,
    });
    report(summary, base);
    console.log(`\nPage: ${path.join(out, 'site', 'index.html')}`);
    return 0;
  }
  if (command === 'report') {
    const { config } = loadConfig(cwd, args.flags.get('config'));
    const site = path.resolve(cwd, args.flags.get('out') ?? config.out ?? '.veyr', 'site');
    const step = args.flags.get('step');
    if (step) console.log(formatStep(site, step));
    else if (args.flags.has('json')) console.log(JSON.stringify(summarize(site), null, 2));
    else console.log(formatReport(summarize(site)));
    return 0;
  }
  if (command === 'show') {
    const { config } = loadConfig(cwd, args.flags.get('config'));
    const page = path.resolve(cwd, args.flags.get('out') ?? config.out ?? '.veyr', 'site', 'index.html');
    if (!fs.existsSync(page)) {
      console.error(`No page yet at ${page}. Run "veyr record" first.`);
      return 1;
    }
    console.log(page);
    console.log('It contains source code and recorded data from this run: read it before you share it.');
    return 0;
  }
  if (command === 'provider' && args.positional[0] === 'check') {
    if (!args.rest.length) {
      console.error('veyr provider check -- <command that starts your provider>');
      return 1;
    }
    const result = await checkProvider({
      cwd,
      root: repoRoot(cwd),
      command: args.rest.join(' '),
      steps: args.flags.has('steps') ? Number(args.flags.get('steps')) : undefined,
      during: args.flags.get('during'),
    });
    for (const line of result.lines) console.log(line);
    return result.ok ? 0 : 1;
  }
  if (command === 'validate') {
    const target = args.positional[0];
    if (!target) {
      console.error('veyr validate <file.jsonl | recording dir>');
      return 1;
    }
    return validate(path.resolve(cwd, target));
  }
  console.log(HELP);
  return command && command !== 'help' && command !== '--help' ? 1 : 0;
}

function report(summary: Awaited<ReturnType<typeof buildSite>>, base: string | null): void {
  console.log(`\nveyr: ${summary.scenarios} scenarios, ${summary.steps} steps, ${summary.files} files`);
  if (base) {
    const ran = summary.changedExecutable - summary.neverRan;
    console.log(
      `veyr: ${ran} of ${summary.changedExecutable} changed lines of code ran; ${summary.neverRan} never ran`
    );
  }
  for (const problem of summary.problems.slice(0, 10)) console.log(`veyr: problem: ${problem}`);
  if (summary.problems.length > 10)
    console.log(`veyr: and ${summary.problems.length - 10} more problems (see recording/meta.json)`);
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(`veyr: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
);
