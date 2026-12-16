# CLAUDE.md

**Veyr** records an application while its scenarios run and builds a static page that shows, per
step, what the code did: requests, the call chain, SQL, rows changed, the lines that ran and the
changed lines that never ran. Open source (MIT), public at `github.com/Andorbal/Veyr`. Andrew Benz
owns it; Claude implements.

This file is for work **on** Veyr, for any agent or person (`AGENTS.md` points here). To **use**
Veyr on another project, follow [`docs/using-veyr.md`](docs/using-veyr.md) step by step: it is
written for that, for an agent of any size. To do both at once, with a .NET application in front of
you, start at [`docs/dotnet-work.md`](docs/dotnet-work.md).

## Where things are

| Path | What |
|---|---|
| `packages/sdk` | `@veyr/sdk`: the event types (`src/format.ts`), the validator, the provider client |
| `packages/veyr` | The command line, collector, Node and Playwright recorders, builder, viewer, `veyr report` |
| `recorders/dotnet` | Weaver (`Veyr.Weaver`), runtime (`Veyr.Recorder`), startup hook, fixtures, checks |
| `fixtures/shop`, `fixtures/cjs` | Small applications that `pnpm test:fixtures` records |
| `recorders/dotnet/fixtures/Shop.Basket*` | A library and its NUnit tests, on `net48` and `net10.0`, built once per NUnit version (3, 4, 5); `e2e/nunit.mjs` records them |
| `recorders/dotnet/fixtures/Shop.Receipts.Tests`, `Shop.Money`, `Shop.Tests.sln` | A second test project (`net8.0`, NUnit 3), a library reached only through `Shop.Basket`, and a solution over them; `e2e/solution.mjs` records all the test projects at once, `e2e/tests.mjs` records them from a `dotnet.tests` config |
| `examples/custom-provider` | A project's own provider, in JavaScript and in Python |
| `docs/plan.md` | **Status, decisions and what to do next.** Read "Where it stands" and "What to do next" first |
| `docs/format.md`, `schema/` | The recording format; the schema is generated |
| `docs/providers.md` | How a project reports what Veyr cannot see |
| `docs/dotnet-spike.md` | What the .NET recorder proved, and the open design questions |
| `docs/dotnet-setup.md` | A .NET application and a Windows machine: what to expect, what to find out |
| `docs/dotnet-work.md` | **The .NET work**: the order, the loop for changing the recorder, the .NET Framework pieces and what "done" means for each |

## Commands

```bash
pnpm install
pnpm build                       # both packages; needed before anything that runs dist/
pnpm build:dotnet                # the weaver, the recorder and the startup hook, in Release
pnpm check                       # format, lint, build, types, unit tests, fixture recordings
pnpm test                        # unit tests only
pnpm test:fixtures               # records fixtures/ with the built command line (needs Chromium)
pnpm schema                      # regenerate schema/events.schema.json from format.ts
recorders/dotnet/e2e/run.sh      # the .NET checks: build, weave, about 80 assertions (needs the .NET 10 SDK)
```

Needs Node 22.15 or later, pnpm (through corepack), Playwright's Chromium
(`pnpm exec playwright install chromium`), and the .NET 10 SDK for anything under
`recorders/dotnet`.

`veyr record` uses the .NET tools from `bin/Release` only. After a change under
`recorders/dotnet/src`, run `pnpm build:dotnet`, or the change is not in what you record with. A
plain `dotnet build` (Debug) is not looked at, and nothing warns you.

## Before every commit

```bash
pnpm format && pnpm lint:fix     # 1. fix
pnpm check                       # 2. verify: exit 0
recorders/dotnet/e2e/run.sh      # 3. when you touched recorders/dotnet, record.ts, dotnet.ts or processes.ts
```

The same three on Windows, in a Git Bash window; CI runs them there too. (A plain `bash` in
PowerShell is usually not Git Bash: it is missing, or it is WSL's.) `docs/dotnet-work.md`, "The gate on Windows", has the details.

**Zero warnings and zero errors.** Lint runs with `--max-warnings 0`. Never downgrade a rule,
never carry a "known" warning: fix the cause. Read the real exit code; do not pipe a check through
`tail` and trust the last line.

## Git and pull requests

- Work on a feature branch. **Never commit or push to `main`, and never merge a pull request.**
  Andrew reviews and merges.
- **Which branch to start from.** If `main` holds the code (`git log --oneline origin/main` shows
  more than the first commit), branch from `main` and open the pull request against `main`.
  Until then everything is on `bootstrap-core`, the first pull request: branch from
  `origin/bootstrap-core` and open your pull request with **`bootstrap-core` as its base**, so
  that it shows only your commits. Do not add commits to `bootstrap-core` itself unless Andrew
  asks. When `bootstrap-core` is merged, point your pull request at `main`
  (`gh pr edit <number> --base main`) and merge `origin/main` into your branch. If the pull request
  then shows commits that are not yours, `bootstrap-core` was squashed: move your own commits
  with `git rebase --onto origin/main origin/bootstrap-core`, and push with `--force-with-lease`.
- **Before the first commit on a machine**, run `git config user.name` and `git config
  user.email`. This repository is public and so is every commit's author. If the identity is an
  employer's or one Andrew has not said to use here, stop and ask him which to use.
- **Pushing.** If `git push` is refused, the account on this machine has no write access: do not
  look for another account or token. Fork, push there, and open the pull request from the fork; or
  ask Andrew for access.
- CI runs on pull requests, not on pushed branches. To have a change run on Linux and Windows
  before it is ready, open the pull request **as a draft**.
- A pull request description has a `## Tests` section: the exact commands run and their results,
  and what was **not** run.
- Commit messages say what changed and why, in plain sentences. If your tool gives you a
  `Co-Authored-By` line for commits, end with it; otherwise add none.
- **This repository is public. Never name a private project in it**: not in files, commit
  messages, branch names or pull request text. That covers its name, abbreviations, feature names,
  ticket and pull request numbers, commit ids, people, hosts and customers. Write "a private
  application" or "a real application". Before each commit, read the diff and the message for
  such names.
- Never put a recording (`recording.jsonl`, `frames/`, `site/`) from a real application in the
  repository or in a pull request: it holds that application's source and data.

## Beside a private application

Veyr is developed next to applications that are not public. What crosses from one into this
repository is decided here.

**May be written here** (files, commits, pull requests, issues): what Veyr has to support, said
generally. "A solution with projects on `net48` and on `net8.0`." "EF6 6.4 on SQL Server."
"Strong-named assemblies." "An `async` action that awaits twice loses its parent." Version numbers
of public libraries are fine.

**May never be written here:** anything that says *which* application. Its name, its
abbreviations, namespaces, type and method names, file paths, hosts, database and table names,
routes, feature names, ticket and pull request numbers, people, customers. Nor output that contains
them: a stack trace, `VEYR_DEBUG` output, `veyr report` output, `meta.json` (it holds the
repository's path, process names and step titles), a screenshot, a recording.

So, when Veyr falls short on a private application:

1. **Reproduce the fault in a fixture in this repository**, using none of the application's code
   or names. The fixture is what you commit, what the pull request describes and what CI runs.
   `docs/dotnet-work.md`, "Changing the recorder: the loop", says which fixture.
2. If you cannot reproduce it yet, write down the general form of what you saw in `docs/plan.md`
   ("What to do next") or in an issue, and say that it has no fixture.
3. **Facts and output that name the application stay on that machine**, outside this repository:
   in the application's own git-ignored `veyr/` folder, or wherever Andrew says. They are for him
   and for you, not for a commit.
4. Quoting output after removing the names is allowed only when what is left could describe any
   application. If you are unsure whether a detail identifies the application, leave it out and
   ask Andrew.

"Stop and tell the person" in `docs/using-veyr.md` is written for someone who only uses Veyr. When
you are also the one who can change Veyr: stop *using* it at that point, then fix the cause here by
the steps above.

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
- The .NET Framework build of the NUnit fixture runs under Mono (`nunit3-console --inprocess`); the
  hook installs Mono from Ubuntu's archive when it can. Without Mono, `run.sh` skips that part with a
  `SKIP` line, and the Windows job runs it.
- If `pnpm test:fixtures` fails on a missing shared library, Chromium is there but the system
  libraries it needs are not: `pnpm exec playwright install-deps chromium` (needs root).
- Without Chromium, `pnpm test:fixtures` fails. Run `pnpm format:check && pnpm lint &&
  pnpm build && pnpm type-check && pnpm test`, and say that the fixture check was left to CI.
- `gh pr create` does not work there (the GitHub proxy refuses GraphQL). Open a pull request with
  `gh api repos/Andorbal/Veyr/pulls -f title=… -f head=<branch> -f base=<base> -F body=@body.md`
  (the base as "Git and pull requests" says).
- A cloud session runs Linux. **Windows and .NET Framework cannot be tried there.** The `windows`
  job in `.github/workflows/ci.yml` is how a change is run on Windows: open a draft pull request,
  then read that job.

## CI

`.github/workflows/ci.yml` runs on every pull request (drafts too), not on pushed branches:
`pnpm check` and `run.sh` on Linux (Node 22 and 24) and on Windows. A red job is a finding. Fix the cause or, if it cannot be
fixed in this change, record it in `docs/plan.md`; never switch a check off to get a green run.
