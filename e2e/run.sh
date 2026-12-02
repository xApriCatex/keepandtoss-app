#!/bin/bash
# Robot run of the real app on a simulated iPhone (App Pipeline/PLAYBOOK-qa.md).
#   e2e/run.sh <path to the built .app> [output folder]
# Needs: Xcode, Maestro on PATH, python3 with Pillow.
set -uo pipefail
RUN_STARTED="$(date '+%Y-%m-%d %H:%M:%S')"  # the app log is read from here, however long the run takes
APP="$1"
OUT="${2:-e2e-out}"
HERE="$(cd "$(dirname "$0")" && pwd)"
# Nothing from an earlier run may be measured as if it were this one's.
rm -rf "$OUT"
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
touch "$OUT/.started"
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
# The robot's keyboard types exactly what it is told: spell check and autocorrect acted on made-up words typed into
# text already there (Replay, runs 16-19). Set before the phone starts (APP-CHECKLIST 43au).
xcrun simctl shutdown "$UDID" 2>/dev/null || true
# A second try after the simulator itself died starts from a wiped phone, so flow 01 again meets a first run.
if [ "${E2E_ERASE:-0}" = 1 ]; then
  xcrun simctl erase "$UDID" || exit $?
  echo "Simulator wiped for the second try"
fi
PREFS="$HOME/Library/Developer/CoreSimulator/Devices/$UDID/data/Library/Preferences/com.apple.Preferences"
for K in KeyboardAutocorrection KeyboardCheckSpelling KeyboardPrediction KeyboardShowPredictionBar KeyboardInlinePredictions; do
  defaults write "$PREFS" "$K" -bool NO
done
echo "Keyboard corrections off:"; defaults read "$PREFS" | grep -E "Keyboard" || true
xcrun simctl boot "$UDID" 2>/dev/null || true
xcrun simctl bootstatus "$UDID" -b | tail -2

# The checks that judge the run are first tried on hand-made samples, some of which must fail (APP-CHECKLIST 43ad).
python3 "$HERE/test_check_trash.py" || { echo "ROBOT RUN FAILED: check_trash.py misjudges its samples"; exit 1; }
python3 "$HERE/check_same.py" --selftest || { echo "ROBOT RUN FAILED: check_same.py misjudges its samples"; exit 1; }
python3 "$HERE/make_photos.py" "$OUT/photos" || exit 1
xcrun simctl addmedia "$UDID" "$OUT"/photos/*.jpg || exit 1
# Restart the phone once its photos are in, as the upgrade run does: twice the system Photos service on a phone that
# took 20 photos while running stopped answering the app (run 46115542434: Smart Clear held at "Checked 0 of 20").
xcrun simctl shutdown "$UDID" || true
xcrun simctl boot "$UDID" 2>/dev/null || true
xcrun simctl bootstatus "$UDID" -b | tail -1
xcrun simctl install "$UDID" "$APP" || exit 1
NAME="$(basename "$APP" .app)"

# The simulator's own photo database, read directly: the app's word that photos were deleted is not proof.
DB="$HOME/Library/Developer/CoreSimulator/Devices/$UDID/data/Media/PhotoData/Photos.sqlite"
trashed() { sqlite3 -readonly "$DB" "select count(*) from ZASSET where ZTRASHEDSTATE = 1" 2>/dev/null; }
# wait_trashed <test> <number> <what>: e.g. wait_trashed -eq 2 "after the first delete"
wait_trashed() {
  local N=""
  for _ in $(seq 1 15); do
    N="$(trashed)"
    if [ -n "$N" ] && [ "$N" "$1" "$2" ]; then echo "Photo library: $N photos in Recently Deleted $3 (ok)"; return 0; fi
    sleep 2
  done
  echo "FAILED: the photo library holds '${N:-unreadable}' photos in Recently Deleted $3; needed $1 $2."
  return 1
}
wait_trashed -eq 0 "before the run" || { echo "ROBOT RUN FAILED"; exit 1; }
echo "Photo library: $(sqlite3 -readonly "$DB" 'select count(*) from ZASSET' 2>/dev/null) photos in all"
# APP-CHECKLIST 43ao: flow 01 ends by saying Don't Allow to the delete. Afterwards every photo's identity, date,
# trash, hidden and favourite fields must be exactly as before it, not just the Recently Deleted count. Only these
# columns are compared: iOS itself keeps rewriting others (analysis, modification dates) in the background.
SAME_Q="select lower(x.ZORIGINALFILENAME), a.ZUUID, a.ZTRASHEDSTATE, a.ZTRASHEDDATE, a.ZHIDDEN, a.ZFAVORITE, a.ZDATECREATED from ZASSET a join ZADDITIONALASSETATTRIBUTES x on x.ZASSET = a.Z_PK"
python3 "$HERE/check_same.py" dump "$DB" "$OUT/before-dont-allow.json" --query "$SAME_Q" || { echo "ROBOT RUN FAILED"; exit 1; }

# The flows, in order (APP-CHECKLIST 43ag): every one must exist and run, and a flow file not in this list fails
# the run, so a deleted or added flow can never vanish or slip in silently.
FLOWS="01-sort-and-delete 01b-delete 02-smart-clear 03-similar-and-delete 04-finger-swipes"
FAILED=0
for X in "$HERE"/flows/*.yaml; do
  case " $FLOWS " in *" $(basename "$X" .yaml) "*) ;; *) echo "FAILED: flow $(basename "$X") is not in the list in run.sh"; FAILED=1 ;; esac
done
TRASHED=2
for F in $FLOWS; do
  FLOW="$HERE/flows/$F.yaml"
  if [ ! -f "$FLOW" ]; then echo "FAILED: flow $F.yaml is missing"; FAILED=1; continue; fi
  if [ "${SKIP_03:-0}" = 1 ] && [ "${F#03-}" != "$F" ]; then echo "==== $F ==== SKIPPED: it needs the scan that 02 could not finish"; continue; fi
  echo "==== $F ===="
  # APP-CHECKLIST 43as: before each flow that deletes (01b, 03) or only sorts (04), a snapshot of every photo's fields;
  # afterwards every photo the flow did not delete must be exactly as before, field by field, not only counted.
  case "$F" in
    01b-*|03-*|04-*) python3 "$HERE/check_same.py" dump "$DB" "$OUT/before-$F.json" --query "$SAME_Q" || { FAILED=1; break; } ;;
  esac
  maestro --device "$UDID" test "$FLOW" \
    --test-output-dir="$OUT/$F" --debug-output="$OUT/$F/debug" --flatten-debug-output \
    --format=JUNIT --output="$OUT/$F.xml"
  CODE=$?
  if [ $CODE -ne 0 ]; then
    FAILED=1
    echo "FAILED: $F (exit $CODE)."
    # The simulated phone (or the robot's driver on it) dying mid-flow is the Mac's fault, not the app's (APP-CHECKLIST 43fl):
    # exit 75 so the workflow may start once more from a wiped phone. Every other failure stays a failure.
    if ! xcrun simctl list devices | grep "$UDID" | grep -q "(Booted)" ||
       grep -rqs -e "DeviceUnreachableException" -e "Device became unreachable" -e "IOSDriverTimeoutException" "$OUT/$F"; then
      echo "SIMULATOR DIED during $F: the phone or the robot's driver on it stopped answering, so this run proves nothing either way."
      exit 75
    fi
    xcrun simctl io "$UDID" screenshot "$OUT/$F-at-failure.png" >/dev/null 2>&1 || true
    # Where the app's own code stood when the flow gave up (a stalled scan shows here as the line it waits on).
    python3 "$HERE/failure_report.py" "$OUT/$F" "$UDID" || true
    # The program sits inside a bundle named after the app id (.../<app id>-123.app/<name>).
    PID="$(pgrep -f "\.app/$NAME\$" | head -1)"
    if [ -n "$PID" ]; then
      sample "$PID" 3 -file "$OUT/$F-where-the-app-stood.txt" 2>&1 | tail -2 || true
      grep -n -i -E "smartclear|vision|VN[A-Z]|semaphore|PHImage|PHPhoto|requestImage|Aesthetic" "$OUT/$F-where-the-app-stood.txt" | head -40 || true
    else
      echo "The app was not running when the flow failed (processes with its name: $(pgrep -fl "$NAME" | head -3))."
    fi
    # 01 and 01b set up everything; 03 needs 02's scan. The finger-swipe flow stands alone and still runs.
    case "$F" in
      01-*|01b-*) break ;;
      02-*) SKIP_03=1 ;;
    esac
    continue
  fi
  # What iOS itself says after each flow. Flow 01 bins two and says no to the delete, 01b deletes exactly those two;
  # 03 deletes two look-alikes from each of the two June sets on top of those: six. Then which photos, by name (43aj).
  case "$F" in
    01-*) wait_trashed -eq 0 "after saying Don't Allow" || { FAILED=1; break; }
      python3 "$HERE/check_same.py" same "$DB" "$OUT/before-dont-allow.json" --query "$SAME_Q" || { FAILED=1; break; } ;;
    01b-*) wait_trashed -eq 2 "after the first delete" || { FAILED=1; break; }
      python3 "$HERE/check_same.py" same "$DB" "$OUT/before-$F.json" --query "$SAME_Q" --drop kt-02.jpg --drop kt-03.jpg || { FAILED=1; break; } ;;
    02-*) wait_trashed -eq 2 "after only looking at Smart Clear" || { FAILED=1; break; } ;;
    03-*) TRASHED=6; wait_trashed -eq 6 "after the Smart Clear delete" || { FAILED=1; break; }
      # The look-alikes this flow deleted (the app picks which one of each set to keep; check_trash.py judges that).
      DROP=""
      for N in $(sqlite3 -readonly "$DB" "select lower(x.ZORIGINALFILENAME) from ZASSET a join ZADDITIONALASSETATTRIBUTES x on x.ZASSET = a.Z_PK where a.ZTRASHEDSTATE = 1 and lower(x.ZORIGINALFILENAME) between 'kt-11.jpg' and 'kt-16.jpg'"); do
        DROP="$DROP --drop $N"
      done
      # shellcheck disable=SC2086
      python3 "$HERE/check_same.py" same "$DB" "$OUT/before-$F.json" --query "$SAME_Q" $DROP || FAILED=1 ;;
    # Swiping only sorts into the app's own bin: nothing more reaches Recently Deleted (6, or 2 if 03 was skipped).
    04-*) wait_trashed -eq "$TRASHED" "after sorting by finger swipes" || FAILED=1
      python3 "$HERE/check_same.py" same "$DB" "$OUT/before-$F.json" --query "$SAME_Q" || FAILED=1 ;;
    *) echo "FAILED: flow $F has no check of the photo library after it"; FAILED=1 ;;
  esac
  python3 "$HERE/check_trash.py" "$DB" "$F" || { FAILED=1; case "$F" in 01-*|01b-*) break ;; esac; }
done

xcrun simctl spawn "$UDID" log show --start "$RUN_STARTED" --style compact \
  --predicate "processImagePath CONTAINS \"$NAME\"" > "$OUT/app.log" 2>/dev/null || true
grep -n -i -E "smartclear|fatal|exception|crash" "$OUT/app.log" | tail -40 || true
# Crash reports written since this run began (they can land a few seconds late).
sleep 5
CRASHES="$(find "$HOME/Library/Logs/DiagnosticReports" -type f -newer "$OUT/.started" -iname "*$NAME*" 2>/dev/null)"
if [ -n "$CRASHES" ]; then
  echo "The app CRASHED during the run:"; echo "$CRASHES"
  FAILED=1
  echo "$CRASHES" | while read -r C; do cp "$C" "$OUT"/ 2>/dev/null || true; done
fi

echo "==== screenshots ===="
python3 "$HERE/check_shots.py" "$OUT" || FAILED=1
xcrun simctl shutdown "$UDID" >/dev/null 2>&1 || true
if [ $FAILED -ne 0 ]; then echo "ROBOT RUN FAILED"; exit 1; fi
echo "ROBOT RUN PASSED"
