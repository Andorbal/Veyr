#!/usr/bin/env bash
# Build everything, weave a copy of the fixture, and run the end-to-end check.
#   recorders/dotnet/e2e/run.sh            build + weave + e2e (the shop, the edge cases, NUnit tests)
#   recorders/dotnet/e2e/run.sh --bench    the same, then the overhead measurement
#   recorders/dotnet/e2e/run.sh --ilverify the same, then ILVerify on every woven assembly (installs the
#                                          dotnet-ilverify tool into recorders/dotnet/.tools on first use)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/.." && pwd)"
cd "$root"

# Everything this script prints is also kept in out/run.log.
rm -rf out
mkdir -p out
exec > >(tee out/run.log) 2>&1

echo "== build"
dotnet build src/Veyr.Recorder -c Release -v q --nologo | tail -3
dotnet build src/Veyr.StartupHook -c Release -v q --nologo | tail -3
dotnet build src/Veyr.Weaver -c Release -v q --nologo | tail -3
dotnet build fixtures/Shop.Api -c Debug -v q --nologo | tail -3
dotnet build fixtures/Shop.Api -c Release -v q --nologo | tail -3
dotnet build fixtures/Edge -c Debug -v q --nologo | tail -3
dotnet build fixtures/Edge -c Release -v q --nologo | tail -3
# NUnit tests on .NET Framework and modern .NET, once per NUnit version (each into bin/nunit-<version>/).
# net48 builds everywhere, from reference assemblies; it runs only on Windows, or under Mono.
for nunit in 3.14.0 4.6.1 5.0.0; do
  dotnet build fixtures/Shop.Basket.Tests -p:NUnitVersion=$nunit -v q --nologo | tail -3
done
# The solution: the test projects above (with their default NUnit version) and one on net8.0.
dotnet build fixtures/Shop.Tests.sln -v q --nologo | tail -3

weave() { dotnet src/Veyr.Weaver/bin/Release/net10.0/Veyr.Weaver.dll "$@"; }

echo "== weave"
# The e2e runs the Debug build: that is what a test run records.
cp -R fixtures/Shop.Api/bin/Debug/net10.0 out/unwoven
cp -R fixtures/Shop.Api/bin/Debug/net10.0 out/woven
weave out/woven/Shop.Pricing.dll
weave out/woven/Shop.Api.dll
# The benchmark runs the Release build, so the cost is not hidden behind unoptimized code.
cp -R fixtures/Shop.Api/bin/Release/net10.0 out/unwoven-release
cp -R fixtures/Shop.Api/bin/Release/net10.0 out/woven-release
weave out/woven-release/Shop.Pricing.dll
weave out/woven-release/Shop.Api.dll
for configuration in Debug Release; do
  cp -R "fixtures/Edge/bin/$configuration/net10.0" "out/edge-$configuration"
  cp -R "fixtures/Edge/bin/$configuration/net10.0" "out/edge-$configuration-woven"
  weave "out/edge-$configuration-woven/Edge.dll"
done

echo "== weaver housekeeping"
weave out/woven/Shop.Api.dll                       # a second weave must be refused, not applied twice
cp -R out/woven out/restored
weave out/restored/Shop.Api.dll --restore
weave out/restored/Shop.Pricing.dll --restore
diff -r out/restored out/unwoven && echo "PASS  --restore on both assemblies gives back the original folder, byte for byte (dll, pdb, deps.json; no backups, no Veyr.Recorder.dll)"
cp -R out/unwoven out/no-pdb
rm out/no-pdb/Shop.Api.pdb
if weave out/no-pdb/Shop.Api.dll 2> out/no-pdb.txt; then echo "FAIL  an assembly without a pdb was woven"; exit 1; fi
cmp out/no-pdb/Shop.Api.dll out/unwoven/Shop.Api.dll && echo "PASS  an assembly without a pdb is refused with exit 1 and left untouched: $(cat out/no-pdb.txt)"
cp -R out/unwoven out/windows-pdb
printf 'Microsoft C/C++ MSF 7.00\r\n\032DS\0\0\0' > out/windows-pdb/Shop.Api.pdb
if weave out/windows-pdb/Shop.Api.dll 2> out/windows-pdb.txt; then echo "FAIL  an assembly with a Windows PDB was woven"; exit 1; fi
grep -q 'DebugType=portable' out/windows-pdb.txt && cmp out/windows-pdb/Shop.Api.dll out/unwoven/Shop.Api.dll \
  && echo "PASS  an assembly with a Windows PDB is refused, and told how to build a portable one: $(cat out/windows-pdb.txt)"
cp -R out/unwoven out/out-mode-source
weave out/out-mode-source/Shop.Api.dll --out out/out-mode > /dev/null
cmp out/out-mode-source/Shop.Api.dll out/unwoven/Shop.Api.dll && test -f out/out-mode/Shop.Api.dll && test -f out/out-mode/Shop.Api.pdb \
  && test -f out/out-mode/Shop.Api.deps.json && test -f out/out-mode/Veyr.Recorder.dll && ! test -f out/out-mode-source/Shop.Api.dll.veyr-orig \
  && echo "PASS  --out writes dll, pdb, deps.json and Veyr.Recorder.dll to the directory and leaves the source untouched"

cp -R fixtures/Shop.Basket.Tests/bin/nunit-4.6.1/Debug/net48 out/nunit-woven
weave out/nunit-woven/Shop.Basket.Tests.dll > out/nunit-weave.txt
grep -q 'NUnit 4.6.0 tests: each test is a step' out/nunit-weave.txt && grep -q '1 \[Parallelizable\] or \[LevelOfParallelism\] removed' out/nunit-weave.txt \
  && echo "PASS  an NUnit test assembly is woven as a step source, and its [Parallelizable] is removed for the recording"
weave out/nunit-woven/Shop.Basket.dll > out/nunit-library.txt
cp -R fixtures/Shop.Basket.Tests/bin/nunit-4.6.1/Debug/net10.0 out/nunit-woven-net10   # for --ilverify
weave out/nunit-woven-net10/Shop.Basket.Tests.dll > /dev/null
! grep -q 'NUnit' out/nunit-library.txt && echo "PASS  a library the tests use is not taken for a test assembly"

# A batch, as veyr record runs the weaver: the same library in two bin folders is woven once, then copied.
cp -R fixtures/Shop.Basket.Tests/bin/nunit-4.6.1/Debug/net10.0 out/batch-a
cp -R fixtures/Shop.Basket.Tests/bin/nunit-4.6.1/Debug/net10.0 out/batch-b
here=$(pwd -W 2>/dev/null || pwd)   # Git Bash: a path the weaver (a Windows program) can open
printf '%s\n' "$here/out/batch-a/Shop.Basket.dll" "$here/out/batch-b/Shop.Basket.dll" "$here/out/batch-b/missing.dll" > out/batch.txt
weave --batch out/batch.txt > out/batch-weave.txt
grep -q "^##veyr ok .*batch-a.Shop.Basket.dll" out/batch-weave.txt && grep -q "^##veyr ok .*batch-b.Shop.Basket.dll" out/batch-weave.txt \
  && grep -q "^##veyr failed .*missing.dll" out/batch-weave.txt && grep -q "its result copied" out/batch-weave.txt \
  && cmp -s out/batch-a/Shop.Basket.dll out/batch-b/Shop.Basket.dll && test -f out/batch-b/Shop.Basket.dll.veyr-orig \
  && echo "PASS  a batch weaves each assembly, copies a repeat's result, and says which failed" \
  || { echo "FAIL  the batch weave:"; cat out/batch-weave.txt; exit 1; }
weave --batch out/batch.txt --restore > /dev/null
cmp -s out/batch-b/Shop.Basket.dll fixtures/Shop.Basket.Tests/bin/nunit-4.6.1/Debug/net10.0/Shop.Basket.dll && ! test -f out/batch-b/Shop.Basket.dll.veyr-orig \
  && echo "PASS  a batch restores the originals" || { echo "FAIL  the batch restore"; exit 1; }

# A .pdb whose source paths are not under the repository root: the same folder under another name (Z:\ and
# \\Mac\…), a build on another machine sharing the folder, a PathMap. The weaver finds the files under the root
# by the end of their path; with a root that does not hold them, it says that their calls cannot be shown.
mkdir -p out/pathmap && cp -R fixtures/Shop.Money out/pathmap/ && rm -rf out/pathmap/Shop.Money/bin out/pathmap/Shop.Money/obj
printf '%s\n' '<Project><PropertyGroup><PathMap>$(MSBuildThisFileDirectory)=Z:\app\</PathMap></PropertyGroup></Project>' > out/pathmap/Directory.Build.props
dotnet build out/pathmap/Shop.Money -f net8.0 -p:DebugType=portable -v q --nologo | tail -3
printf '%s\n' "$here/out/pathmap/Shop.Money/bin/Debug/net8.0/Shop.Money.dll" > out/pathmap.txt
weave --batch out/pathmap.txt --root "$here/out/pathmap" > out/pathmap-weave.txt
grep -q "source paths: 1 of 1 found under the repository root in place of Z:/app/" out/pathmap-weave.txt \
  && ! grep -q "not under the repository root" out/pathmap-weave.txt \
  && echo "PASS  source paths a .pdb names elsewhere (Z:\\app\\…) are found under the repository root" \
  || { echo "FAIL  the weave did not find the PathMap'd sources:"; cat out/pathmap-weave.txt; exit 1; }
weave --batch out/pathmap.txt --restore > /dev/null
mkdir -p out/elsewhere
weave --batch out/pathmap.txt --root "$here/out/elsewhere" > out/pathmap-lost.txt
grep -q "source paths: 1 of 1 are not under the repository root .*so their calls and lines are not shown; the .pdb names Z:.app.Shop.Money.Money.cs" out/pathmap-lost.txt \
  && echo "PASS  source files that cannot be found under the root are named, with the reason" \
  || { echo "FAIL  the weave did not say the sources are outside the root:"; cat out/pathmap-lost.txt; exit 1; }
weave --batch out/pathmap.txt --restore > /dev/null

echo "== edge cases: the same output woven and unwoven"
for configuration in Debug Release; do
  dotnet "out/edge-$configuration/Edge.dll" > "out/edge-$configuration.txt" 2>&1
  dotnet "out/edge-$configuration-woven/Edge.dll" > "out/edge-$configuration-woven.txt" 2>&1
  if cmp -s "out/edge-$configuration.txt" "out/edge-$configuration-woven.txt"; then
    echo "PASS  Edge ($configuration): $(wc -l < "out/edge-$configuration.txt" | tr -d ' ') lines of output identical"
  else
    echo "FAIL  Edge ($configuration): output differs"; diff "out/edge-$configuration.txt" "out/edge-$configuration-woven.txt" | head -20; exit 1
  fi
done

echo "== edge cases: recorded"
node e2e/edge.mjs

echo "== e2e"
node e2e/e2e.mjs

echo "== veyr record (weave in place, record, restore)"
node e2e/record.mjs

echo "== a browser driving the shop"
node e2e/browser.mjs

echo "== NUnit tests as the source of steps"
node e2e/nunit.mjs

echo "== a solution's test projects, all at once"
node e2e/solution.mjs

echo "== dotnet.tests: test projects and filters, and Veyr does the rest"
node e2e/tests.mjs

for flag in "$@"; do
  case "$flag" in
    --bench)
      echo "== bench"
      node e2e/bench.mjs
      ;;
    --ilverify)
      echo "== ilverify"
      e2e/ilverify.sh
      ;;
  esac
done
