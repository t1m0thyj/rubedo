#!/usr/bin/env bash
# Brings ui/kiri up to Kiri's latest version, or to the commit or tag given:
#   ./update-kiri.sh [version]
# Nothing outside ui/kiri changes. To go back, give it the commit it says you had.
set -euo pipefail
cd "$(dirname "$0")"

repo=https://github.com/libracoder/kiri
src=crates/kiri/src/ui
files=(index.html icons.js langstep.js brands.rs lang)
note=ui/kiri/UPSTREAM.md

old=$(grep -oE '[0-9a-f]{40}' "$note")
tmp=$(mktemp -d)
trap 'rm -rf "${tmp:?}"' EXIT
echo "Fetching Kiri…"
git clone -q --bare --filter=blob:none "$repo" "$tmp/kiri"
kiri() { git -C "$tmp/kiri" -c core.autocrlf=false "$@"; }
new=$(kiri rev-parse --verify --quiet "${1:-HEAD}^{commit}") || { echo "Kiri has no version ${1:-HEAD}" >&2; exit 1; }

if [ "$old" = "$new" ]; then
  echo "Already at ${new:0:12}, $(kiri log -1 --format=%cs "$new")."
  exit
fi
echo "From ${old:0:12} to ${new:0:12}, $(kiri log -1 --format=%cs "$new"):"
kiri log --format='  %cs %s' "$old..$new" -- "${files[@]/#/$src/}"

commands() { grep -oE 'send\("[a-zA-Z0-9-]+"' ui/kiri/index.html | cut -d'"' -f2 | sort -u; }
commands > "$tmp/before"
# All of it first, so a failure leaves ui/kiri as it was.
kiri archive -o "$tmp/ui.tar" "$new:$src" "${files[@]}"
tar -xf "$tmp/ui.tar" -C ui/kiri
sed "s/$old/$new/" "$note" > "$tmp/note"
cat "$tmp/note" > "$note"
commands > "$tmp/after"

added=$(comm -13 "$tmp/before" "$tmp/after")
gone=$(comm -23 "$tmp/before" "$tmp/after")
if [ -n "$added" ]; then
  echo
  echo "New commands from Kiri's page. ui/web/bridge.js has to answer them, or their buttons do nothing:"
  while read -r c; do echo "  $c  (index.html:$(grep -n "send(\"$c\"" ui/kiri/index.html | head -1 | cut -d: -f1))"; done <<< "$added"
fi
[ -z "$gone" ] || echo $'\nNo longer sent:' $gone

echo
echo "Building…"
if command -v cargo > /dev/null; then build=(cargo check --quiet); else build=(docker build -q -t rubedo .); fi
if "${build[@]}"; then
  echo "Every patch fits. Look the page over before you release it."
else
  echo "Fix what the build names above (patches are in ui/patches.rs), then run: ${build[*]}" >&2
  echo "Or go back: ./update-kiri.sh $old" >&2
  exit 1
fi
