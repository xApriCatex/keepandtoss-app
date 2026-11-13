#!/bin/bash
# Robot run of the real app on a simulated iPhone (App Pipeline/PLAYBOOK-qa.md).
#   e2e/run.sh <path to the built .app> [output folder]
# Needs: Xcode, Maestro on PATH, python3 with Pillow.
set -uo pipefail
APP="$1"
OUT="${2:-e2e-out}"
HERE="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
export MAESTRO_CLI_NO_ANALYTICS=1
export MAESTRO_DISABLE_UPDATE_CHECK=true
export MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED=true
export MAESTRO_DRIVER_STARTUP_TIMEOUT=240000

# The newest iOS the Mac has, on a large ordinary iPhone.
UDID=$(xcrun simctl list devices available -j | python3 -c '
import json, re, sys
d = json.load(sys.stdin)["devices"]
best = None
for runtime, devs in d.items():
    m = re.search(r"iOS-(\d+)-(\d+)", runtime)
    if not m:
        continue
    ver = (int(m.group(1)), int(m.group(2)))
    for x in devs:
        n = x["name"]
        if not n.startswith("iPhone"):
            continue
        rank = (ver, "Pro Max" in n, "Pro" in n, n)
        if best is None or rank > best[0]:
            best = (rank, x["udid"], n, runtime)
if not best:
    sys.exit("no iPhone simulator on this Mac")
print(best[1])
print(best[2], best[3], file=sys.stderr)
')
test -n "$UDID" || exit 1
echo "Simulator: $UDID"
xcrun simctl boot "$UDID" 2>/dev/null || true
xcrun simctl bootstatus "$UDID" -b | tail -2

python3 "$HERE/make_photos.py" "$OUT/photos" || exit 1
xcrun simctl addmedia "$UDID" "$OUT"/photos/*.jpg || exit 1
xcrun simctl install "$UDID" "$APP" || exit 1
NAME="$(basename "$APP" .app)"

FAILED=0
for FLOW in "$HERE"/flows/*.yaml; do
  F="$(basename "$FLOW" .yaml)"
  echo "==== $F ===="
  maestro --device "$UDID" test "$FLOW" \
    --test-output-dir="$OUT/$F" --debug-output="$OUT/$F/debug" --flatten-debug-output \
    --format=JUNIT --output="$OUT/$F.xml"
  CODE=$?
  if [ $CODE -ne 0 ]; then
    FAILED=1
    echo "FAILED: $F (exit $CODE). Later flows need this one, so the run stops here."
    xcrun simctl io "$UDID" screenshot "$OUT/$F-at-failure.png" >/dev/null 2>&1 || true
    break
  fi
done

xcrun simctl spawn "$UDID" log show --last 30m --style compact \
  --predicate "processImagePath CONTAINS \"$NAME\"" > "$OUT/app.log" 2>/dev/null || true
grep -n -i -E "smartclear|fatal|exception|crash" "$OUT/app.log" | tail -40 || true
ls "$HOME/Library/Logs/DiagnosticReports" 2>/dev/null | grep -i "$NAME" && \
  cp "$HOME/Library/Logs/DiagnosticReports"/*"$NAME"* "$OUT"/ 2>/dev/null && { echo "The app CRASHED during the run."; FAILED=1; }

echo "==== screenshots ===="
python3 "$HERE/check_shots.py" "$OUT" || FAILED=1
xcrun simctl shutdown "$UDID" >/dev/null 2>&1 || true
if [ $FAILED -ne 0 ]; then echo "ROBOT RUN FAILED"; exit 1; fi
echo "ROBOT RUN PASSED"
