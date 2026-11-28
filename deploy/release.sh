#!/usr/bin/env bash
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
if [[ -n "$(git status --porcelain)" ]]; then
    echo 'Commit the working tree before deploying.' >&2
    exit 1
fi
revision=$(git rev-parse HEAD)
base=/opt/heat-water-meter
export npm_config_cache="${npm_config_cache:-/tmp/heat-water-npm}"
build_dir=$(mktemp -d)
trap 'rm -rf -- "$build_dir"' EXIT

git archive "$revision" | tar -x -C "$build_dir"
(
    cd "$build_dir"
    npm ci --no-audit --no-fund
    npm run check
    npm run build
    npm prune --omit=dev --no-audit --no-fund
)

release="$base/releases/$revision"
previous=$(readlink "$base/current" || true)
if [[ "$previous" != "$release" ]]; then
    sudo install -d -m 755 "$release"
    sudo rsync -a --chown=root:root -- "$build_dir/dist" "$build_dir/server" "$build_dir/node_modules" "$build_dir/package.json" "$release/"
    sudo ln -sfn "$release" "$base/current.next"
    sudo mv -Tf "$base/current.next" "$base/current"
fi

sudo systemctl restart heat-water-meter.service
for attempt in {1..25}; do
    if sudo systemctl start heat-water-meter-health.service; then
        for candidate in "$base"/releases/*; do
            name=${candidate##*/}
            if [[ -d "$candidate" && ! -L "$candidate" && "$name" =~ ^[a-f0-9]{40}$ && "$candidate" != "$previous" && "$candidate" != "$release" ]]; then
                sudo rm -rf -- "$candidate"
            fi
        done
        echo "Deployed $revision"
        exit 0
    fi
    sleep 2
done

if [[ -n "$previous" && "$previous" != "$release" ]]; then
    sudo ln -sfn "$previous" "$base/current.next"
    sudo mv -Tf "$base/current.next" "$base/current"
    sudo systemctl restart heat-water-meter.service
fi
echo "Release $revision failed readiness checks." >&2
exit 1
