#!/usr/bin/env bash
# Vendors geo-proto's generated TypeScript (gen/ts) into src/gen at the commit
# pinned in PROTO_COMMIT. geo-proto is not published to npm, so the SDK ships
# its own copy.
#
#   scripts/sync-proto.sh           rewrite src/gen from the pinned commit
#   scripts/sync-proto.sh --check   fail if src/gen differs from it (CI)
#   scripts/sync-proto.sh <sha>     pin a new commit, then rewrite src/gen
set -euo pipefail
cd "$(dirname "$0")/.."

mode=write
if [[ "${1:-}" == "--check" ]]; then
  mode=check
elif [[ -n "${1:-}" ]]; then
  echo "$1" >PROTO_COMMIT
fi
sha=$(tr -d '[:space:]' <PROTO_COMMIT)
if [[ ! "$sha" =~ ^[0-9a-f]{40}$ ]]; then
  echo "PROTO_COMMIT must be a full 40-character commit sha, got '$sha'" >&2
  exit 1
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git -C "$tmp" init -q
git -C "$tmp" remote add origin "${GEO_PROTO_REPO:-https://github.com/aidenappl/geo-proto.git}"
git -C "$tmp" fetch -q --depth 1 origin "$sha"
git -C "$tmp" checkout -q FETCH_HEAD -- gen/ts

if [[ "$mode" == check ]]; then
  if ! diff -r "$tmp/gen/ts" src/gen >/dev/null; then
    diff -r "$tmp/gen/ts" src/gen || true
    echo "src/gen is not geo-proto@$sha's gen/ts: run scripts/sync-proto.sh" >&2
    exit 1
  fi
  echo "src/gen matches geo-proto@$sha"
  exit 0
fi

rm -rf src/gen
cp -R "$tmp/gen/ts" src/gen
echo "src/gen now holds geo-proto@$sha"
