#!/usr/bin/env bash
# Container entrypoint. Inputs: /source.git (read-only Git directory),
# /input/build.env (read-only build env), /out (artifact destination).
set -euo pipefail
umask 077
sha=${1:-}
[[ $sha =~ ^[0-9a-f]{40}$ ]] || { echo 'usage: <FULL_COMMIT_SHA>' >&2; exit 2; }

# Read the mounted repository as is: no ownership check, no line-ending conversion.
export GIT_CONFIG_COUNT=2
export GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0=/source.git
export GIT_CONFIG_KEY_1=core.autocrlf GIT_CONFIG_VALUE_1=false
git -C /source.git cat-file -e "$sha^{commit}"

work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir -m 0700 "$work/app" "$work/app-deploy" "$work/operator" "$work/out"
install -m 0600 /input/build.env "$work/build.env"
# Operator scripts come from the release commit itself.
git -C /source.git archive "$sha" scripts/plesk | tar -x -C "$work/operator"
bash "$work/operator/scripts/plesk/release.sh" "$work/app" build-artifact \
  /source.git "$sha" "$work/build.env" "$work/out/release.tar.gz" | tee "$work/build.log"

read -r _ id digest < <(grep '^PACKED ' "$work/build.log")
tar -czf "$work/out/operator.tar.gz" -C "$work/operator/scripts/plesk" \
  release.sh release.mjs release-layout.cjs release-artifact.mjs check-release-runtime.mjs passenger-start.cjs
cp -- "$work/out/release.tar.gz" "/out/$id.tar.gz.part"
mv -- "/out/$id.tar.gz.part" "/out/$id.tar.gz"
cp -- "$work/out/operator.tar.gz" "/out/$id.operator.tar.gz"
printf '%s  %s\n' "$digest" "$id.tar.gz" "$(sha256sum "$work/out/operator.tar.gz" | cut -d' ' -f1)" "$id.operator.tar.gz" >"/out/$id.sha256"
echo "ARTIFACT $id $digest"
