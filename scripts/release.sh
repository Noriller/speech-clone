#!/usr/bin/env bash
# Tag the current commit with v<manifest version> and push branch + tag.
# The release workflow expects the tag to match clone/manifest.json.
#
# Usage:
#   scripts/release.sh            # tag, push branch, push tag
#   scripts/release.sh --no-push  # tag only, print the push commands
set -euo pipefail
cd "$(dirname "$0")/.."

PUSH=1
[ "${1:-}" = "--no-push" ] && PUSH=0

VERSION=$(python3 -c "import json;print(json.load(open('clone/manifest.json'))['version'])")
TAG="v$VERSION"
BRANCH=$(git rev-parse --abbrev-ref HEAD)

if ! git var GIT_COMMITTER_IDENT >/dev/null 2>&1; then
  echo "git identity is not configured; set it first:" >&2
  echo "  git config user.name 'Your Name' && git config user.email you@example.com" >&2
  exit 1
fi

if [ -n "$(git status --porcelain)" ]; then
  echo "Working tree is not clean; commit first:" >&2
  git status --short >&2
  exit 1
fi

if git rev-parse -q --verify "refs/tags/$TAG" >/dev/null; then
  echo "Tag $TAG already exists." >&2
  exit 1
fi

git tag -a "$TAG" -m "SpeechClone $TAG"
echo "Tagged $TAG on $BRANCH"

if [ "$PUSH" -eq 1 ]; then
  GIT_TERMINAL_PROMPT=0 git push origin "$BRANCH"
  GIT_TERMINAL_PROMPT=0 git push origin "$TAG"
else
  echo "Not pushing. Run:"
  echo "  git push origin $BRANCH && git push origin $TAG"
fi
