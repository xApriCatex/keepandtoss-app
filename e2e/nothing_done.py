"""Did a failed flow do nothing to the app before it failed?  (APP-CHECKLIST 43gv)

    python3 nothing_done.py <flow output dir>     exit 0: only launches, waits, checks and screenshots completed

A blank screen tree right after launch, before any tap or typing, leaves the app as it was, so the same flow may run
once more on the same phone. Anything else (a tap, typed text, a scroll, a nested flow) and the flow is not repeated.
"""
import glob
import json
import os
import sys

HARMLESS = {'defineVariablesCommand', 'applyConfigurationCommand', 'launchAppCommand', 'assertConditionCommand',
            'extendedWaitUntilCommand', 'waitForAnimationToEndCommand', 'takeScreenshotCommand', 'assertNotVisible',
            'assertVisibleCommand', 'assertNotVisibleCommand'}


def main():
    files = glob.glob(os.path.join(sys.argv[1], '**', 'commands*.json'), recursive=True)
    if not files:
        print('nothing_done: no commands file, so it cannot be shown that nothing was done')
        return 1
    for f in files:
        try:
            cmds = json.load(open(f))
        except (OSError, ValueError) as e:
            print(f'nothing_done: could not read {f}: {e}')
            return 1
        for c in cmds:
            kind = next(iter(c.get('command', {})), '?')
            if c.get('metadata', {}).get('status') == 'COMPLETED' and kind not in HARMLESS:
                print(f'nothing_done: {kind} had already run, so the flow is not repeated')
                return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
