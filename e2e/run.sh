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
python3 "$HERE/test_blind_driver.py" || { echo "ROBOT RUN FAILED: blind_driver.py misjudges its samples"; exit 1; }
python3 "$HERE/state_intact.py" --selftest || { echo "ROBOT RUN FAILED: state_intact.py misjudges its samples"; exit 1; }
python3 "$HERE/check_same.py" --selftest || { echo "ROBOT RUN FAILED: check_same.py misjudges its samples"; exit 1; }
python3 "$HERE/make_photos.py" "$OUT/photos" || exit 1
xcrun simctl addmedia "$UDID" "$OUT"/photos/*.jpg || exit 1
# Restart the phone once its photos are in, as the upgrade run does: twice the system Photos service on a phone that
# took 20 photos while running stopped answering the app (run 46115542434: Smart Clear held at "Checked 0 of 20").
xcrun simctl shutdown "$UDID" || true
xcrun simctl boot "$UDID" 2>/dev/null || true
xcrun simctl bootstatus "$UDID" -b | tail -1
# Upgrade run (APP-CHECKLIST 43ez; .github/workflows/ios-upgrade-test.yml): with E2E_OLD_APP set, the version live on
# the store runs flow 01 (Keeps, two Tosses in the bin, the delete refused), then the app under test is installed over
# it with its data kept, as an App Store update does. Flow 01b then runs on the new build: the carried-over bin must
# be there after the update and delete exactly those two photos (iOS's own photo database), and every Keep and
# today's free-swipe count saved by the old version must be unchanged in the new build's database.
BUNDLE=app.keepandtoss
OLD_APP="${E2E_OLD_APP:-}"
UPDATED=0; UPGRADE_CHECKED=0  # never taken from the caller's environment
plistof() { /usr/libexec/PlistBuddy -c "Print :$2" "$1/Info.plist" 2>/dev/null; }
docs() { echo "$(xcrun simctl get_app_container "$UDID" "$BUNDLE" data)/Documents"; }
# The rows an update must keep: every Keep, and the day's free-swipe charges.
kt_rows() {
  rm -rf "$OUT/db-copy"; mkdir -p "$OUT/db-copy"
  cp "$(docs)/SQLite/keepandtoss.db"* "$OUT/db-copy/" 2>/dev/null || return 1
  sqlite3 "$OUT/db-copy/keepandtoss.db" "pragma wal_checkpoint(TRUNCATE);" >/dev/null 2>&1 || true
  sqlite3 "$OUT/db-copy/keepandtoss.db" "select 'keep', id, at, src from decision where kind = 'keep' order by id; select 'charge', day, used from charge order by day; select 'deleted', coalesce((select n from tally where name = 'deleted'), 0);"
}
# The lifetime deleted count from a kt_rows listing.
deleted_of() { grep '^deleted|' "$1" | cut -d'|' -f2; }
if [ -n "$OLD_APP" ]; then
  test -d "$OLD_APP" || { echo "ROBOT RUN FAILED: no old app at $OLD_APP"; exit 1; }
  OLD_V="$(plistof "$OLD_APP" CFBundleShortVersionString)"; NEW_V="$(plistof "$APP" CFBundleShortVersionString)"
  for A in "$OLD_APP" "$APP"; do
    [ "$(plistof "$A" CFBundleIdentifier)" = "$BUNDLE" ] || { echo "ROBOT RUN FAILED: $A is not $BUNDLE"; exit 1; }
  done
  [ -n "$OLD_V" ] && [ -n "$NEW_V" ] && [ "$OLD_V" != "$NEW_V" ] ||
    { echo "ROBOT RUN FAILED: old app version '$OLD_V' and new '$NEW_V' must both be set and differ"; exit 1; }
  echo "UPGRADE RUN: old app $OLD_V ($(head -1 "$(dirname "$OLD_APP")/BUILT-FROM.txt" 2>/dev/null)) runs flow 01, then $NEW_V is installed over it"
  xcrun simctl install "$UDID" "$OLD_APP" || exit 1
else
  xcrun simctl install "$UDID" "$APP" || exit 1
fi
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
app_db() { echo "$(docs)/SQLite/keepandtoss.db"; }
# "The Mac's fault" (exit 75, a fresh try on a wiped phone) throws this run's evidence away, so it is refused when an
# earlier check already failed or the photos are not as this flow may leave them (APP-CHECKLIST 43gx).
mac_fault() {
  if [ "$EARLIER" -ne 0 ]; then echo "An earlier check had already FAILED, so this is not put down to the Mac."; echo "ROBOT RUN FAILED"; exit 1; fi
  python3 "$HERE/state_intact.py" photos "$DB" "$OUT/state-$1.json" "$1" || { echo "ROBOT RUN FAILED"; exit 1; }
  echo "SIMULATOR DIED during $1: the phone or the robot's driver on it stopped answering, so this run proves nothing either way."
  exit 75
}
for F in $FLOWS; do
  EARLIER=$FAILED
  FLOW="$HERE/flows/$F.yaml"
  if [ ! -f "$FLOW" ]; then echo "FAILED: flow $F.yaml is missing"; FAILED=1; continue; fi
  if [ "${SKIP_03:-0}" = 1 ] && [ "${F#03-}" != "$F" ]; then echo "==== $F ==== SKIPPED: it needs the scan that 02 could not finish"; continue; fi
  echo "==== $F ===="
  # APP-CHECKLIST 43as: before each flow that deletes (01b, 03) or only sorts (04), a snapshot of every photo's fields;
  # afterwards every photo the flow did not delete must be exactly as before, field by field, not only counted.
  case "$F" in
    01b-*|03-*|04-*) python3 "$HERE/check_same.py" dump "$DB" "$OUT/before-$F.json" --query "$SAME_Q" || { FAILED=1; break; } ;;
  esac
  python3 "$HERE/state_intact.py" dump "$DB" "$(app_db)" "$OUT/state-$F.json" || { echo "FAILED: no snapshot before $F"; FAILED=1; break; }
  for FTRY in 1 2; do
    maestro --device "$UDID" test "$FLOW" \
      --test-output-dir="$OUT/$F" --debug-output="$OUT/$F/debug" --flatten-debug-output \
      --format=JUNIT --output="$OUT/$F.xml" 2>&1 | tee "$OUT/$F.console"
    CODE=${PIPESTATUS[0]}  # the console is kept: a driver that never starts leaves its words only there
    [ $CODE -ne 0 ] && [ $FTRY = 1 ] || break
    # The robot's own driver lost sight of the screen, proven by the logs (APP-CHECKLIST 43gx). The flow runs once more
    # on the same phone, restarted, only if it had just looked, or is 01b stopped at iOS's own question with that
    # question still on screen; and only if every photo and every record of the app is exactly as before the flow.
    # Anything else stays a real failure, with the phone left as it was for the report below.
    if [ "$F" = 01b-delete ]; then maestro --device "$UDID" hierarchy > "$OUT/$F/still-on-screen.txt" 2>/dev/null || true; fi
    WHY="$(python3 "$HERE/blind_driver.py" "$OUT/$F")" || break
    echo "$WHY"
    case "$F:$WHY" in
      01b-delete:*"opened its box"*) ;;
      *) python3 "$HERE/nothing_done.py" "$OUT/$F" || break ;;
    esac
    python3 "$HERE/state_intact.py" same "$DB" "$(app_db)" "$OUT/state-$F.json" "$F" || { echo "ROBOT RUN FAILED"; exit 1; }
    xcrun simctl io "$UDID" screenshot "$OUT/$F-blind.png" >/dev/null 2>&1 || true
    xcrun simctl terminate "$UDID" "$BUNDLE" >/dev/null 2>&1 || true
    xcrun simctl shutdown "$UDID" >/dev/null 2>&1 || true
    echo "$F once more on the same phone, restarted: the robot was blind, and nothing had changed."
    mkdir -p "$OUT/blind-tries"
    mv "$OUT/$F" "$OUT/blind-tries/$F"; mv "$OUT/$F.console" "$OUT/blind-tries/$F.console"
    xcrun simctl boot "$UDID" 2>/dev/null || true
    xcrun simctl bootstatus "$UDID" -b | tail -1
    # Again after the restart: closing the app or the phone may not have changed anything either.
    python3 "$HERE/state_intact.py" same "$DB" "$(app_db)" "$OUT/state-$F.json" "$F" || { echo "ROBOT RUN FAILED"; exit 1; }
  done
  if [ $CODE -ne 0 ]; then
    FAILED=1
    echo "FAILED: $F (exit $CODE)."
    # The simulated phone (or the robot's driver on it) dying mid-flow is the Mac's fault, not the app's (APP-CHECKLIST 43fl):
    # exit 75 so the workflow may start once more from a wiped phone. Every other failure stays a failure.
    if ! xcrun simctl list devices | grep "$UDID" | grep -q "(Booted)" ||
       { grep -rqs -e "DeviceUnreachableException" -e "Device became unreachable" -e "IOSDriverTimeoutException" -e "iOS driver not ready in time" "$OUT/$F" "$OUT/$F.console" || python3 "$HERE/blank_view.py" "$OUT/$F"; }; then
      mac_fault "$F"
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
  if [ -n "$OLD_APP" ] && [ "$F" = 01-sort-and-delete ]; then
    echo "==== update: $NEW_V installed over $OLD_V, data kept ===="
    xcrun simctl terminate "$UDID" "$BUNDLE" >/dev/null 2>&1 || true
    sleep 2
    # Codex 1.1.2 read: flow 01 deletes nothing, so the old version is given a lifetime deleted count of 5 to carry
    # across (written while it is closed, as its own save would); after 01b it must read exactly 7.
    sqlite3 "$(docs)/SQLite/keepandtoss.db" "INSERT INTO tally (name, n) VALUES ('deleted', 5) ON CONFLICT (name) DO UPDATE SET n = n + 5;" ||
      { echo "FAILED: could not give the old version a deleted count"; FAILED=1; break; }
    kt_rows > "$OUT/rows-before-update.txt" || { echo "FAILED: the old version left no database"; FAILED=1; break; }
    grep -q '^charge|[^|]*|[1-9]' "$OUT/rows-before-update.txt" || { echo "FAILED: the old version recorded no free swipes used today"; FAILED=1; break; }
    echo "The old version saved: $(grep -c '^keep|' "$OUT/rows-before-update.txt") Keeps, charges: $(grep '^charge|' "$OUT/rows-before-update.txt" | tr '\n' ' ')"
    grep -q '^keep|' "$OUT/rows-before-update.txt" || { echo "FAILED: the old version saved no Keep to carry across"; FAILED=1; break; }
    xcrun simctl install "$UDID" "$APP" || { echo "FAILED: installing the new build over the old one"; FAILED=1; break; }
    NOW_V="$(plistof "$(xcrun simctl get_app_container "$UDID" "$BUNDLE" app)" CFBundleShortVersionString)"
    [ "$NOW_V" = "$NEW_V" ] || { echo "FAILED: the installed version is '$NOW_V', not the new $NEW_V"; FAILED=1; break; }
    echo "Installed now: $NOW_V"
    UPDATED=1
  fi
  if [ "${UPDATED:-0}" = 1 ] && [ "$F" = 01b-delete ]; then
    xcrun simctl terminate "$UDID" "$BUNDLE" >/dev/null 2>&1 || true
    sleep 2
    kt_rows > "$OUT/rows-after-update.txt" || { echo "FAILED: the new build's database could not be read"; FAILED=1; break; }
    BEFORE_DEL="$(deleted_of "$OUT/rows-before-update.txt")"; AFTER_DEL="$(deleted_of "$OUT/rows-after-update.txt")"
    if diff <(grep -v '^deleted|' "$OUT/rows-before-update.txt") <(grep -v '^deleted|' "$OUT/rows-after-update.txt") &&
      [ -n "$BEFORE_DEL" ] && [ "$AFTER_DEL" = "$((BEFORE_DEL + 2))" ]; then
      echo "Upgrade: every Keep and today's free-swipe count from $OLD_V unchanged in $NEW_V, the deleted count went $BEFORE_DEL -> $AFTER_DEL, and its bin deleted exactly its two Tosses (ok)"
      UPGRADE_CHECKED=1
      # The 5 given to the old version come off again (the app is closed), so later flows see the counts they expect.
      sqlite3 "$(docs)/SQLite/keepandtoss.db" "UPDATE tally SET n = n - 5 WHERE name = 'deleted';" ||
        { echo "FAILED: could not take the seeded deleted count back off"; FAILED=1; break; }
    else
      echo "FAILED: Keeps or free-swipe counts changed across the update (diff above), or the deleted count went $BEFORE_DEL -> $AFTER_DEL, not +2"; FAILED=1; break
    fi
  fi
done
if [ -n "$OLD_APP" ] && [ "${UPGRADE_CHECKED:-0}" != 1 ]; then echo "FAILED: the upgrade step never ran or was never checked"; FAILED=1; fi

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
