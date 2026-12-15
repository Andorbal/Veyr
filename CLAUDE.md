# CLAUDE.md

**Veyr** records an application while its scenarios run and builds a static page that shows, per
step, what the code did: requests, the call chain, SQL, rows changed, the lines that ran and the
changed lines that never ran. Open source (MIT), public at `github.com/Andorbal/Veyr`. Andrew Benz
owns it; Claude implements.

This file is for work **on** Veyr. To **use** Veyr on another project, follow
[`docs/using-veyr.md`](docs/using-veyr.md) step by step: it is written for that, for an agent of
any size.

## Where things are

| Path | What |
|---|---|
| `packages/sdk` | `@veyr/sdk`: the event types (`src/format.ts`), the validator, the provider client |
| `packages/veyr` | The command line, collector, Node and Playwright recorders, builder, viewer, `veyr report` |
| `recorders/dotnet` | Weaver (`Veyr.Weaver`), runtime (`Veyr.Recorder`), startup hook, fixtures, checks |
| `fixtures/shop`, `fixtures/cjs` | Small applications that `pnpm test:fixtures` records |
| `examples/custom-provider` | A project's own provider, in JavaScript and in Python |
| `docs/plan.md` | **Status, decisions and what to do next.** Read "Where it stands" and "What to do next" first |
| `docs/format.md`, `schema/` | The recording format; the schema is generated |
| `docs/providers.md` | How a project reports what Veyr cannot see |
| `docs/dotnet-spike.md` | What the .NET recorder proved, and the open design questions |
| `docs/dotnet-setup.md` | First session on Windows and on .NET Framework |

## Commands

```bash
pnpm install
pnpm build                       # both packages; needed before anything that runs dist/
pnpm check                       # format, lint, build, types, unit tests, fixture recordings
pnpm test                        # unit tests only
pnpm test:fixtures               # records fixtures/ with the built command line (needs Chromium)
pnpm schema                      # regenerate schema/events.schema.json from format.ts
recorders/dotnet/e2e/run.sh      # the .NET checks: build, weave, about 70 assertions (needs the .NET 10 SDK)
```

Needs Node 22.15 or later, pnpm (through corepack), Playwright's Chromium
(`npx playwright install chromium`), and the .NET 10 SDK for anything under `recorders/dotnet`.

## Before every commit

```bash
pnpm format && pnpm lint:fix     # 1. fix
pnpm check                       # 2. verify: exit 0
recorders/dotnet/e2e/run.sh      # 3. when you touched recorders/dotnet, record.ts, dotnet.ts or processes.ts
```

**Zero warnings and zero errors.** Lint runs with `--max-warnings 0`. Never downgrade a rule,
never carry a "known" warning: fix the cause. Read the real exit code; do not pipe a check through
`tail` and trust the last line.

## Git and pull requests

- Work on a feature branch. **Never commit or push to `main`, and never merge a pull request.**
  Andrew reviews and merges.
- A pull request description has a `## Tests` section: the exact commands run and their results,
  and what was **not** run.
- Commit messages say what changed and why, in plain sentences. They end with the
  `Co-Authored-By` line your session gives you.
- **This repository is public. Never name a private project in it**: not in files, commit
  messages, branch names or pull request text. That covers its name, abbreviations, feature names,
  ticket and pull request numbers, commit ids, people, hosts and customers. Write "a private
  application" or "a real application". Before each commit, read the diff and the message for
  such names.
- Never put a recording (`recording.jsonl`, `frames/`, `site/`) from a real application in the
  repository or in a pull request: it holds that application's source and data.

## Rules of the code

- **Everything Veyr loads inside another project's process is CommonJS** (`packages/veyr` and
  `packages/sdk` compile to it). A test runner reaches Veyr through any mix of `import` and
  `require`.
- **The Node recorder is preloaded with `--require`**, not `--import` (`record.ts`). `--import`
  sends even a CommonJS entry point through Node's ES module loader, where a test runner's own
  require hooks never run. `fixtures/cjs` is the check for this.
- **The format is the contract.** A change to an event means `packages/sdk/src/format.ts`,
  `docs/format.md`, `pnpm schema`, and both recorders (Node and .NET) in the same pull request.
- **Scripts in `package.json` must run in `cmd.exe` too**: double quotes, never single, and no
  shell syntax beyond `&&`. The first Windows run built nothing because of a pair of single quotes.
- **`packages/veyr` type-checks against the built `packages/sdk`**, so `pnpm build` comes before
  `pnpm type-check` (`pnpm check` does them in that order).
- **The viewer is plain JavaScript** with no build step, and reads only the format's output
  (`site/data.js`). `veyr report` reads the same file, so the page and the text cannot disagree.
- **Veyr never opens a page** and never sends data anywhere. It prints a path.
- **A recorder must cost nothing when not recording**: no collector address, no work.
- **Say what was checked.** A doc that describes something never run says "never run", in a table
  a reader cannot miss. Do not write "should work" without saying how sure and why.
- Tests sit beside the source (`foo.ts`, `foo.test.ts`). Behaviour that spans processes is checked
  in `fixtures/check.mjs` or `recorders/dotnet/e2e/`, by recording a fixture and reading the result.
- Keep these true when a change makes a sentence in them false: `README.md`,
  `docs/using-veyr.md`, the "Where it stands" table in `docs/plan.md`.

## Trying a change on a project

`docs/using-veyr.md` is the procedure. To test a guide or an error message, follow it yourself on
a copy of a fixture **outside this repository** (its own `git init`), the way a stranger would.
Two faults were found that way that no test inside the repository had caught.

## Cloud sessions (Claude Code on the web)

- `.claude/hooks/cloud-session-start.sh` runs at session start: `pnpm install`, `pnpm build`,
  Playwright's Chromium, the .NET 10 SDK if it is missing, and the two recorder builds. It prints
  one line per part. **Read those lines**: a part that could not be installed says which host to
  allow in the environment's network settings.
- Without the .NET SDK you can still work on everything outside `recorders/dotnet`; say in the
  pull request that `run.sh` was not run. CI runs it.
- If `pnpm test:fixtures` fails on a missing shared library, Chromium is there but the system
  libraries it needs are not: `pnpm exec playwright install-deps chromium` (needs root).
- Without Chromium, `pnpm test:fixtures` fails. Run `pnpm format:check && pnpm lint &&
  pnpm build && pnpm type-check && pnpm test`, and say that the fixture check was left to CI.
- `gh pr create` does not work there (the GitHub proxy refuses GraphQL). Open a pull request with
  `gh api repos/Andorbal/Veyr/pulls -f title=… -f head=<branch> -f base=main -F body=@body.md`.
- A cloud session runs Linux. **Windows and .NET Framework cannot be tried there.** The `windows`
  job in `.github/workflows/ci.yml` is how a change is run on Windows: push, then read that job.

## CI

`.github/workflows/ci.yml` runs on every pull request: `pnpm check` and `run.sh` on Linux (Node 22
and 24), and Veyr's own checks on Windows. A red job is a finding. Fix the cause or, if it cannot be
fixed in this change, record it in `docs/plan.md`; never switch a check off to get a green run.
