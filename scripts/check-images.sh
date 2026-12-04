#!/usr/bin/env bash
# Checks that every image in packages/catalog exists in its registry (anonymous pull),
# so a renamed or dropped tag fails CI instead of a friend's install.
set -euo pipefail
cd "$(dirname "$0")/.."
fail=0
while read -r img; do
  ref=${img%:*} tag=${img##*:}
  case $ref in
    lscr.io/*) reg=https://ghcr.io repo=${ref#lscr.io/}; tok=$(curl -sS "https://ghcr.io/token?scope=repository:$repo:pull" | jq -r ".token // empty") ;;
    ghcr.io/*) reg=https://ghcr.io repo=${ref#ghcr.io/}; tok=$(curl -sS "https://ghcr.io/token?scope=repository:$repo:pull" | jq -r ".token // empty") ;;
    *) reg=https://registry-1.docker.io repo=$ref; [[ $repo == */* ]] || repo=library/$repo
       tok=$(curl -sS "https://auth.docker.io/token?service=registry.docker.io&scope=repository:$repo:pull" | jq -r ".token // empty") ;;
  esac
  code=$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $tok" \
    -H 'Accept: application/vnd.oci.image.index.v1+json,application/vnd.docker.distribution.manifest.list.v2+json,application/vnd.oci.image.manifest.v1+json,application/vnd.docker.distribution.manifest.v2+json' \
    "$reg/v2/$repo/manifests/$tag")
  if [ "$code" = 200 ]; then echo "ok      $img"
  elif [ -z "$tok" ] || [ "$code" = 401 ]; then echo "PRIVATE $img (anonymous pull refused: make the package public)"; fail=1
  else echo "MISSING $img ($code)"; fail=1; fi
done < <(node -e 'import("./packages/catalog/src/index.ts").then((m) => { for (const a of m.APPS) console.log(a.image); console.log(m.GLUETUN.image); })')
exit $fail
