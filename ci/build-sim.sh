#!/bin/bash
# Builds the Release app for the simulator into <repo>/sim-app (used by .github/workflows/ios-simulator-test.yml).
# This file is part of the key the built app is kept under: change it and the next run compiles again.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="${RUNNER_TEMP:-/tmp}"
cd "$ROOT/app" || exit 1
npm ci || exit 1
npx expo prebuild --platform ios --no-install || exit 1
if ! (cd ios && pod install) > "$TMP/pods.log" 2>&1; then
  tail -40 "$TMP/pods.log"
  exit 1
fi
WS=$(ls -d ios/*.xcworkspace | head -1)
SCHEME=$(basename "$WS" .xcworkspace)
CODE=0
xcodebuild -workspace "$WS" -scheme "$SCHEME" -configuration Release -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath "$TMP/dd" \
  ARCHS="$(uname -m)" ONLY_ACTIVE_ARCH=NO build > "$TMP/xcodebuild-sim.log" 2>&1 || CODE=$?
if [ "$CODE" -ne 0 ]; then
  echo "==== errors ===="
  grep -n -E "error:|error :|fatal error|Command .* failed|The following build commands failed" -A3 "$TMP/xcodebuild-sim.log" | head -200
  echo "==== last lines ===="
  tail -40 "$TMP/xcodebuild-sim.log"
  exit "$CODE"
fi
tail -3 "$TMP/xcodebuild-sim.log"
rm -rf "$ROOT/sim-app"
mkdir -p "$ROOT/sim-app"
cp -R "$TMP"/dd/Build/Products/Release-iphonesimulator/*.app "$ROOT/sim-app/" || exit 1
# What was built, from what: kept beside the app so a run's log shows which code the robot drove.
{
  echo "commit $(git -C "$ROOT" rev-parse HEAD 2>/dev/null)"
  xcodebuild -version | tr '\n' ' '
  echo
  date -u +%Y-%m-%dT%H:%MZ
} > "$ROOT/sim-app/BUILT-FROM.txt"
ls "$ROOT/sim-app"
