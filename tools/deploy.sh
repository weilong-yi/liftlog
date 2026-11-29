#!/bin/sh
# Publish app/ to the gh-pages branch, which GitHub Pages serves at https://weilong-yi.github.io/liftlog/.
set -eu
cd "$(dirname "$0")/.."
git diff --quiet HEAD -- app || { echo "Commit your app/ changes first." >&2; exit 1; }
git push origin "$(git subtree split --prefix app HEAD)":refs/heads/gh-pages --force
