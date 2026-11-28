#!/bin/bash
# Upgrade run (TASKS.md, before 1.1.1 ships): the saved state Keep & Toss 1.1.0 leaves must come across whole when
# the new build is installed over it, on the real app on a simulated iPhone.
#   e2e/upgrade.sh <1.1.0 .app> <new .app> [output folder]
# 1.1.0 makes Keeps, Tosses, a real deletion and a burst's spare frames in the bin (upgrade/u1-old-110.yaml); the new
# build is installed over it with nothing cleared (simctl install keeps the app's data, as an App Store update does);
# then the new build must show the same bin, deleted count and free count (u2), its database must hold exactly
# 1.1.0's choices (check_upgrade.py db), and emptying the carried-over bin must delete exactly the Tosses and no Keep,
# read from iOS's own photo database (u3, check_upgrade.py after, check_same.py).
# Needs: Xcode, Maestro on PATH, python3 with Pillow.
set -uo pipefail
RUN_STARTED="$(date '+%Y-%m-%d %H:%M:%S')"
OLD_APP="$1"
NEW_APP="$2"
OUT="${3:-e2e-up-out}"
HERE="$(cd "$(dirname "$0")" && pwd)"
BUNDLE=app.keepandtoss
rm -rf "$OUT"
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
touch "$OUT/.started"
export MAESTRO_CLI_NO_ANALYTICS=1
export MAESTRO_DISABLE_UPDATE_CHECK=true
export MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED=true
export MAESTRO_DRIVER_STARTUP_TIMEOUT=240000
fail() { echo "FAILED: $*"; echo "UPGRADE RUN FAILED"; exit 1; }
for A in "$OLD_APP" "$NEW_APP"; do test -d "$A" || fail "no app at $A"; done
echo "Old: $(cat "$(dirname "$OLD_APP")/BUILT-FROM.txt" 2>/dev/null) $(defaults read "$(cd "$OLD_APP" && pwd)/Info" CFBundleShortVersionString 2>/dev/null) ($(defaults read "$(cd "$OLD_APP" && pwd)/Info" CFBundleVersion 2>/dev/null))"
echo "New: $(cat "$(dirname "$NEW_APP")/BUILT-FROM.txt" 2>/dev/null) $(defaults read "$(cd "$NEW_APP" && pwd)/Info" CFBundleShortVersionString 2>/dev/null) ($(defaults read "$(cd "$NEW_APP" && pwd)/Info" CFBundleVersion 2>/dev/null))"

# The same simulator choice as run.sh: the newest iOS, a large ordinary iPhone.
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
xcrun simctl shutdown "$UDID" 2>/dev/null || true
PREFS="$HOME/Library/Developer/CoreSimulator/Devices/$UDID/data/Library/Preferences/com.apple.Preferences"
for K in KeyboardAutocorrection KeyboardCheckSpelling KeyboardPrediction KeyboardShowPredictionBar KeyboardInlinePredictions; do
  defaults write "$PREFS" "$K" -bool NO
done
boot() { xcrun simctl boot "$UDID" 2>/dev/null || true; xcrun simctl bootstatus "$UDID" -b | tail -1; }
boot

python3 "$HERE/check_same.py" --selftest || fail "check_same.py misjudges its samples"
python3 "$HERE/check_upgrade.py" --selftest > "$OUT/check_upgrade-selftest.txt" 2>&1 || { cat "$OUT/check_upgrade-selftest.txt"; fail "check_upgrade.py misjudges its samples"; }
tail -1 "$OUT/check_upgrade-selftest.txt"

# ---- the photos: run.sh's 16, plus three frames that are made one burst ----
python3 "$HERE/make_photos.py" "$OUT/photos" || exit 1
python3 "$HERE/make_burst.py" "$OUT/photos" || exit 1
xcrun simctl addmedia "$UDID" "$OUT"/photos/*.jpg || exit 1
DB="$HOME/Library/Developer/CoreSimulator/Devices/$UDID/data/Media/PhotoData/Photos.sqlite"
q() { sqlite3 -readonly "$DB" "$1" 2>/dev/null; }
N=""
# The simulator ships a few sample photos of its own; only the test photos are counted.
KT_Q="select count(*) from ZASSET a join ZADDITIONALASSETATTRIBUTES x on x.ZASSET = a.Z_PK where lower(x.ZORIGINALFILENAME) like 'kt-%'"
for _ in $(seq 1 30); do N="$(q "$KT_Q")"; [ "${N:-0}" -ge 19 ] && break; sleep 2; done
[ "${N:-0}" -eq 19 ] || fail "the photo library holds '${N:-unreadable}' test photos, needed 19"
echo "Photo library: $N test photos, $(q 'select count(*) from ZASSET') in all"

# A simulator has no camera to shoot a burst, so the three frames are made one in the photo database itself, with
# the phone off: kt-b1 the burst's own photo (key + default pick), kt-b2 and kt-b3 its spare frames.
xcrun simctl shutdown "$UDID" || true
sleep 3
echo "Burst columns in this iOS's photo database:"
sqlite3 "$DB" "pragma table_info(ZASSET)" | awk -F'|' 'toupper($2) ~ /AVALANCHE|BURST|VISIB/ {print "  " $2 " " $3}'
BURST_ID="$(uuidgen)"
python3 "$HERE/mark_burst.py" "$DB" "$BURST_ID" || fail "could not mark the burst in the photo database"
boot
sleep 5
BURST_Q="select lower(x.ZORIGINALFILENAME), a.ZAVALANCHEUUID, a.ZAVALANCHEPICKTYPE, a.ZVISIBILITYSTATE, a.ZAVALANCHEKIND from ZASSET a join ZADDITIONALASSETATTRIBUTES x on x.ZASSET = a.Z_PK where lower(x.ZORIGINALFILENAME) like 'kt-b%' order by 1"
echo "Burst after the phone started again:"; q "$BURST_Q" | sed 's/^/  /'
[ "$(q "select count(*) from ZASSET where ZAVALANCHEUUID = '$BURST_ID'")" = 3 ] || fail "iOS undid the burst on start-up"

SAME_Q="select lower(x.ZORIGINALFILENAME), a.ZUUID, a.ZTRASHEDSTATE, a.ZTRASHEDDATE, a.ZHIDDEN, a.ZFAVORITE, a.ZDATECREATED from ZASSET a join ZADDITIONALASSETATTRIBUTES x on x.ZASSET = a.Z_PK"
trashed() { q "select count(*) from ZASSET where ZTRASHEDSTATE = 1"; }
wait_trashed() {
  local N=""
  for _ in $(seq 1 15); do
    N="$(trashed)"
    if [ -n "$N" ] && [ "$N" -eq "$1" ]; then echo "Photo library: $N photos in Recently Deleted $2 (ok)"; return 0; fi
    sleep 2
  done
  echo "FAILED: the photo library holds '${N:-unreadable}' photos in Recently Deleted $2; needed $1."
  return 1
}
wait_trashed 0 "before the run" || fail "photos already deleted"

flow() {  # flow <name> [maestro -e args...]
  local F="$1"; shift
  echo "==== $F ===="
  maestro --device "$UDID" test "$@" "$HERE/upgrade/$F.yaml" \
    --test-output-dir="$OUT/$F" --debug-output="$OUT/$F/debug" --flatten-debug-output \
    --format=JUNIT --output="$OUT/$F.xml" 2>&1 | tee "$OUT/$F.console.txt"
  local CODE=$?
  if [ $CODE -ne 0 ]; then
    echo "FAILED: $F (exit $CODE)."
    xcrun simctl io "$UDID" screenshot "$OUT/$F-at-failure.png" >/dev/null 2>&1 || true
    python3 "$HERE/failure_report.py" "$OUT/$F" "$UDID" || true
  fi
  return $CODE
}
docs() { echo "$(xcrun simctl get_app_container "$UDID" "$BUNDLE" data)/Documents"; }
crashes() {
  sleep 5
  local C
  C="$(find "$HOME/Library/Logs/DiagnosticReports" -type f -newer "$OUT/.started" \( -iname "*$(basename "$OLD_APP" .app)*" -o -iname "*$(basename "$NEW_APP" .app)*" \) 2>/dev/null)"
  if [ -n "$C" ]; then echo "The app CRASHED during the run:"; echo "$C"; echo "$C" | while read -r X; do cp "$X" "$OUT"/ 2>/dev/null || true; done; return 1; fi
}

# ---- 1.1.0 makes its saved state ----
xcrun simctl install "$UDID" "$OLD_APP" || fail "could not install 1.1.0"
# What 1.1.0 and Photos hold: the burst rows, the app's own files, and what its Smart Clear scan saw of the burst.
old_files() {
  echo "Burst rows now:"; q "$BURST_Q" | sed 's/^/  /'
  local C
  C="$(xcrun simctl get_app_container "$UDID" "$BUNDLE" data 2>/dev/null)"
  [ -n "$C" ] && mkdir -p "$OUT/old-container" && cp -R "$C/Documents" "$C/Library" "$OUT/old-container/" 2>/dev/null
  python3 - "$OUT/old-container" <<'PY' || true
import json, os, sys
for root, _, files in os.walk(sys.argv[1]):
    for f in files:
        if f != 'cache.json':
            continue
        try:
            c = json.load(open(os.path.join(root, f)))
        except Exception as e:
            print('  scan cache unreadable: %s' % e); continue
        rows = c.get('metas') or c.get('items') or c.get('meta') or []
        if isinstance(rows, dict):
            rows = list(rows.values())
        b = [r for r in rows if isinstance(r, dict) and r.get('burst')]
        print('  1.1.0 scan cache: %d photos, %d with a burst id: %s' % (len(rows), len(b), [(r.get('burst'), r.get('burstPick'), r.get('hidden')) for r in b][:6]))
        if not rows:
            print('  scan cache keys: %s' % list(c)[:12])
PY
}
if ! flow u1-old-110; then
  old_files
  fail "the 1.1.0 flow did not finish"
fi
old_files
wait_trashed 2 "after 1.1.0 emptied March's bin" || fail "1.1.0's deletion"
FREE="$(grep -rhoaE 'KT_FREE=[0-9]+' "$OUT/u1-old-110" "$OUT/u1-old-110.console.txt" 2>/dev/null | tail -1 | cut -d= -f2)"
[ -n "$FREE" ] || fail "could not read 1.1.0's free count off its screen (no KT_FREE= in the flow's log)"
echo "1.1.0 shows $FREE of 100 free swipes left today"
xcrun simctl terminate "$UDID" "$BUNDLE" 2>/dev/null || true
sleep 2
mkdir -p "$OUT/old-docs"
cp -R "$(docs)/." "$OUT/old-docs/" || fail "could not copy 1.1.0's saved files"
echo "1.1.0's saved files:"; ls -la "$OUT/old-docs" | sed 's/^/  /'
for f in marks.json hidden.json; do echo "  $f: $(cat "$OUT/old-docs/$f" 2>/dev/null)"; done
python3 "$HERE/check_same.py" dump "$DB" "$OUT/before-upgrade.json" --query "$SAME_Q" || fail "photo snapshot"
# 3 in the bin with the burst's two frames, 1 when the simulator gave Smart Clear no Bursts pile.
BIN="$(python3 -c "import json,sys; print(len(json.load(open(sys.argv[1]))['tossed']))" "$OUT/old-docs/marks.json")" || fail "marks.json"
case "$BIN" in
  3) export KT_BURST=1 ;;
  1) export KT_BURST=0
     echo "BURST PART NOT COVERED: 1.1.0's Smart Clear showed no Bursts pile on this simulator, so no burst frame was binned."
     echo "  The rest of the upgrade is still checked; burst frames carry across only by the unit test (upgrade-v110)." ;;
  *) fail "1.1.0 saved $BIN tosses; the old flow makes 3 (or 1 without a burst)" ;;
esac

# ---- the update: the new build over 1.1.0, its data kept ----
xcrun simctl install "$UDID" "$NEW_APP" || fail "could not install the new build over 1.1.0"
[ -f "$(docs)/marks.json" ] || fail "installing the new build removed 1.1.0's files: not an update-like install"
FAILED=0
flow u2-new-check -e FREE="$FREE" -e BIN="$BIN" || FAILED=1
xcrun simctl terminate "$UDID" "$BUNDLE" 2>/dev/null || true
sleep 2
mkdir -p "$OUT/new-db"
cp "$(docs)/SQLite/keepandtoss.db"* "$OUT/new-db/" 2>/dev/null || { echo "FAILED: the new build made no database"; ls -laR "$(docs)" | head -40; FAILED=1; }
if [ -f "$OUT/new-db/keepandtoss.db" ]; then
  sqlite3 "$OUT/new-db/keepandtoss.db" "pragma wal_checkpoint(TRUNCATE);" >/dev/null 2>&1 || true
  echo "New database:"; for T in decision hold charge tally pending frame meta; do
    echo "  $T: $(sqlite3 "$OUT/new-db/keepandtoss.db" "select * from $T" 2>/dev/null | tr '\n' ' ')"; done
  python3 "$HERE/check_upgrade.py" db "$OUT/old-docs" "$OUT/new-db/keepandtoss.db" "$DB" "$FREE" > "$OUT/tossed.txt" || FAILED=1
  cat "$OUT/tossed.txt"
fi
[ $FAILED -eq 0 ] || fail "the new build did not carry 1.1.0's state across"

# ---- the new build empties the carried-over bin ----
flow u3-new-empty-bin -e BIN="$BIN" -e TOTAL="$((2 + BIN))" || FAILED=1
TOSSED_N="$(grep -c '^TOSSED ' "$OUT/tossed.txt")"
wait_trashed $((2 + TOSSED_N)) "after the new build emptied the carried-over bin" || FAILED=1
DROP=()
while read -r _ NAME; do DROP+=(--drop "$NAME"); done < <(grep '^TOSSED ' "$OUT/tossed.txt")
python3 "$HERE/check_same.py" same "$DB" "$OUT/before-upgrade.json" --query "$SAME_Q" "${DROP[@]}" || FAILED=1
python3 "$HERE/check_upgrade.py" after "$OUT/old-docs" "$DB" || FAILED=1

xcrun simctl spawn "$UDID" log show --start "$RUN_STARTED" --style compact \
  --predicate "processImagePath CONTAINS \"$(basename "$NEW_APP" .app)\"" > "$OUT/app.log" 2>/dev/null || true
grep -n -i -E "import|sqlite|fatal|exception|crash" "$OUT/app.log" | tail -30 || true
crashes || FAILED=1
xcrun simctl shutdown "$UDID" >/dev/null 2>&1 || true
if [ $FAILED -ne 0 ]; then echo "UPGRADE RUN FAILED"; exit 1; fi
echo "UPGRADE RUN PASSED"
