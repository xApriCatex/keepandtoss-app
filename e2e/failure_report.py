"""Prints, after a failed flow, what was on screen and which step failed, so the run log alone says where it broke.

Usage: python3 failure_report.py <flow output dir> <simulator udid>
(APP-CHECKLIST 43ag; same code as Replay's run.sh.)
"""
import json
import subprocess
import sys
from pathlib import Path

out, udid = Path(sys.argv[1]), sys.argv[2]

print("On screen when it failed:")
try:
    raw = subprocess.run(["maestro", "--device", udid, "hierarchy"], capture_output=True, text=True, timeout=120).stdout
    seen = []

    def walk(n):
        a = n.get("attributes", {})
        for k in ("text", "accessibilityText", "hintText", "resource-id"):
            v = (a.get(k) or "").strip()
            if v and (v, a.get("bounds")) not in seen:
                seen.append((v, a.get("bounds")))
                print("  " + v[:120] + "  [" + (a.get("bounds") or "") + "]")
        for c in n.get("children", []):
            walk(c)

    walk(json.loads(raw[raw.index("{"):]))
except Exception as e:  # the report must never hide the failure itself
    print("  (could not read the screen: %s)" % e)

found = sorted(out.rglob("commands*.json"))
if not found:
    print("(no step record from Maestro under %s: %s)" % (out, ", ".join(p.name for p in out.rglob("*"))[:300]))
for p in found:
    steps = json.loads(p.read_text())
    for i, s in enumerate(steps):
        if (s.get("metadata") or {}).get("status") == "FAILED":
            print("Failed step %d: %s" % (i + 1, json.dumps(s.get("command"))[:300]))
            for b in steps[max(0, i - 3):i]:
                print("  after (%s ms): %s" % ((b.get("metadata") or {}).get("duration"), json.dumps(b.get("command"))[:200]))
