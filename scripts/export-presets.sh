#!/usr/bin/env bash
# Dumps the settings presets are built from, off a working stack, into presets/raw/
# (gitignored: raw dumps contain hosts and masked credentials). Then run `npm run presets`.
#   scripts/export-presets.sh user@your-media-server
set -euo pipefail
HOST=${1:?usage: export-presets.sh user@host}
OUT="$(dirname "$0")/../presets/raw"
mkdir -p "$OUT"
ssh "$HOST" 'bash -s' <<'REMOTE' | tar -C "$OUT" -xzf -
set -e
D=$(mktemp -d); trap 'rm -rf "$D"' EXIT
key() { grep -oP "(?<=<ApiKey>)[^<]+" "$HOME/docker/$1/config.xml"; }
get() { curl -sf -H "X-Api-Key: $3" "http://127.0.0.1:$2/api/$4/$5" >"$D/$1-$(echo "$5" | tr / _).json" || echo "failed: $1 $5" >&2; }
SK=$(key sonarr); RK=$(key radarr); LK=$(key lidarr); PK=$(key prowlarr)
for e in qualityprofile customformat config/naming config/mediamanagement qualitydefinition delayprofile releaseprofile tag; do
  get sonarr 8989 "$SK" v3 "$e"; get radarr 7878 "$RK" v3 "$e"
done
for e in qualityprofile metadataprofile config/naming config/mediamanagement qualitydefinition customformat; do get lidarr 8686 "$LK" v1 "$e"; done
for e in indexer tag indexerproxy; do get prowlarr 9696 "$PK" v1 "$e"; done
curl -sf http://127.0.0.1:8080/api/v2/app/preferences >"$D/qbit-preferences.json"
cp "$HOME/docker/bazarr/config/config.yaml" "$D/bazarr-config.yaml"
cp "$HOME/docker/recyclarr/configs/recyclarr.yml" "$D/recyclarr.yml" 2>/dev/null || true
tar -C "$D" -czf - .
REMOTE
echo "exported to $OUT"
