#!/usr/bin/env bash
# SessionStart hook, cloud sessions only (Claude Code on the web): install what
# `pnpm check` and the .NET checks need. Safe to run again: each part is skipped
# when it is already there. It never fails the session; it prints one line per
# part, saying what is ready and what is not, and which host to allow when a
# download was refused.

[ "${CLAUDE_CODE_REMOTE:-}" = "true" ] || exit 0

root="${CLAUDE_PROJECT_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
log=/tmp/veyr-setup.log
: > "$log"

say() { echo "veyr setup: $*"; }
# Run a command quietly; its output goes to the log.
quiet() { "$@" >> "$log" 2>&1; }

node_part() {
  if ! command -v pnpm > /dev/null 2>&1; then
    quiet corepack enable || quiet npm install -g pnpm@10
  fi
  if ! command -v pnpm > /dev/null 2>&1; then
    say "pnpm: NOT installed (corepack and npm both failed; see $log). Nothing else was set up."
    return 1
  fi
  if ! quiet pnpm install --frozen-lockfile; then
    say "pnpm install: FAILED (see $log). Is registry.npmjs.org allowed?"
    return 1
  fi
  if quiet pnpm build; then
    say "node $(node --version), pnpm $(pnpm --version): dependencies installed, packages built"
  else
    say "pnpm build: FAILED (see $log)"
    return 1
  fi
}

chromium_part() {
  if quiet timeout 240 npx playwright install chromium; then
    say "chromium: ready (pnpm test:fixtures can run)"
  else
    say "chromium: NOT installed, so pnpm test:fixtures will fail. Allow cdn.playwright.dev and playwright.download.prss.microsoft.com in the environment's network settings."
  fi
}

dotnet_part() {
  export DOTNET_ROOT="${DOTNET_ROOT:-$HOME/.dotnet}"
  export PATH="$DOTNET_ROOT:$PATH"
  export DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1
  if ! dotnet --list-sdks 2> /dev/null | grep -q '^10\.'; then
    if ! { curl -fsSL https://dot.net/v1/dotnet-install.sh -o /tmp/dotnet-install.sh &&
      quiet timeout 300 bash /tmp/dotnet-install.sh --channel 10.0 --install-dir "$DOTNET_ROOT"; }; then
      # Ubuntu's own archive carries the SDK too, from hosts a cloud session usually reaches.
      if [ "$(id -u)" = 0 ] && command -v apt-get > /dev/null 2>&1 && quiet apt-get update -q &&
        DEBIAN_FRONTEND=noninteractive quiet apt-get install -y -q dotnet-sdk-10.0; then
        unset DOTNET_ROOT
      else
        say ".NET 10 SDK: NOT installed, so recorders/dotnet cannot be built or checked here. Allow dot.net, builds.dotnet.microsoft.com and api.nuget.org, or install the SDK in the environment's setup script."
        return 1
      fi
    fi
  fi
  # Later commands in the session need the same PATH.
  if [ -n "${DOTNET_ROOT:-}" ] && [ -n "${CLAUDE_ENV_FILE:-}" ] && ! grep -qs 'DOTNET_ROOT' "$CLAUDE_ENV_FILE"; then
    {
      echo "export DOTNET_ROOT=\"$DOTNET_ROOT\""
      echo "export PATH=\"$DOTNET_ROOT:\$PATH\""
      echo "export DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1"
    } >> "$CLAUDE_ENV_FILE"
  fi
  if quiet dotnet build -c Release recorders/dotnet/src/Veyr.Weaver &&
    quiet dotnet build -c Release recorders/dotnet/src/Veyr.StartupHook; then
    say ".NET SDK $(dotnet --version): weaver and startup hook built (recorders/dotnet/e2e/run.sh can run)"
  else
    say ".NET SDK $(dotnet --version): installed, but the recorder did NOT build (see $log). Is api.nuget.org allowed?"
  fi
}

# Mono runs the .NET Framework build of the NUnit fixture (recorders/dotnet/e2e/nunit.mjs). Optional.
mono_part() {
  if ! command -v mono > /dev/null 2>&1 && [ "$(id -u)" = 0 ] && command -v apt-get > /dev/null 2>&1; then
    DEBIAN_FRONTEND=noninteractive quiet apt-get install -y -q --no-install-recommends mono-runtime mono-devel
  fi
  if command -v mono > /dev/null 2>&1; then
    say "mono: ready (the NUnit check runs the .NET Framework fixture too)"
  else
    say "mono: NOT installed; the NUnit check skips .NET Framework here (CI runs it)"
  fi
}

main() {
  cd "$root" || { say "cannot cd to $root"; return; }
  node_part || return
  chromium_part
  dotnet_part
  mono_part
}

main 2>&1
exit 0
