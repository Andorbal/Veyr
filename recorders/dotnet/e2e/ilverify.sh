#!/usr/bin/env bash
# ILVerify every woven assembly against its unwoven original. A C# compiler already emits IL that
# ILVerify calls unverifiable (pointers, stackalloc, static abstract calls), so the test is that weaving
# adds no new kind of error to any method, not that there are none.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"
# The tool is built for .NET 9; let it run on whatever runtime is installed.
export DOTNET_ROLL_FORWARD=Major
if [[ ! -x .tools/ilverify ]]; then
  # 10.x of the tool does not install with SDK 10.0.401 ("DotnetToolSettings.xml was not found").
  dotnet tool install dotnet-ilverify --tool-path .tools --version 9.0.9 > /dev/null
fi
shared="$(dirname "$(dirname "$(command -v dotnet)")")/share/dotnet/shared"
[[ -d "$shared" ]] || shared="$(dotnet --list-runtimes | awk '/Microsoft.NETCore.App 10\./ {print $3}' | tr -d '[]' | tail -1)/.."
core="$(ls -d "$shared"/Microsoft.NETCore.App/10.* | tail -1)"
asp="$(ls -d "$shared"/Microsoft.AspNetCore.App/10.* | tail -1)"

# "[IL]: Error [Kind]: [path : Type::Method(args)][offset 0x..] text"  ->  "Kind Type::Method(args)"
errors() { grep '^\[IL\]: Error' | sed -E 's/^\[IL\]: Error \[([A-Za-z]+)\]: \[[^]]* : ([^]]*)\].*$/\1 \2/' | sort -u; }

status=0
compare() {
  local label="$1" before="$2" after="$3"; shift 3
  local dir_before dir_after
  dir_before="$(dirname "$before")"; dir_after="$(dirname "$after")"
  .tools/ilverify "$before" "$@" -r "$dir_before/*.dll" 2>&1 | errors > "out/ilverify-before.txt" || true
  .tools/ilverify "$after" "$@" -r "$dir_after/*.dll" 2>&1 | tee out/ilverify-last.txt | errors > "out/ilverify-after.txt" || true
  local added
  added="$(comm -13 out/ilverify-before.txt out/ilverify-after.txt)"
  if [[ -z "$added" ]] && grep -q -E 'Verified\.|Error\(s\) Verifying' out/ilverify-last.txt; then
    echo "PASS  ilverify $label: $(wc -l < out/ilverify-after.txt | tr -d ' ') error(s) woven, all of them also in the original ($(wc -l < out/ilverify-before.txt | tr -d ' '))"
  else
    echo "FAIL  ilverify $label: weaving added:"; echo "$added"; tail -3 out/ilverify-last.txt; status=1
  fi
}
compare "Shop.Api (Debug)" out/unwoven/Shop.Api.dll out/woven/Shop.Api.dll -r "$core/*.dll" -r "$asp/*.dll"
compare "Shop.Api (Release)" out/unwoven-release/Shop.Api.dll out/woven-release/Shop.Api.dll -r "$core/*.dll" -r "$asp/*.dll"
compare "Edge (Debug)" out/edge-Debug/Edge.dll out/edge-Debug-woven/Edge.dll -r "$core/*.dll"
compare "Edge (Release)" out/edge-Release/Edge.dll out/edge-Release-woven/Edge.dll -r "$core/*.dll"
compare "Shop.Basket.Tests (NUnit, net10.0)" fixtures/Shop.Basket.Tests/bin/nunit-4.6.1/Debug/net10.0/Shop.Basket.Tests.dll \
  out/nunit-woven-net10/Shop.Basket.Tests.dll -r "$core/*.dll"
exit $status
