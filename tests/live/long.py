"""Overnight playback monitor for two already-paired Peacock tabs. No ad controls."""
import argparse
import json
import math
from pathlib import Path
import subprocess
import time

ROOT = Path(__file__).resolve().parent
QUERY = '''
const players = await Promise.all([store.A, store.B].map(p => p.evaluate(() => {
  if (location.origin !== 'https://www.peacocktv.com' || !location.pathname.startsWith('/watch/'))
    throw Error('Player navigated away');
  const v = document.querySelector('video');
  return {raw:v?.currentTime, paused:v?.paused, seeking:v?.seeking, ended:v?.ended,
    frames:v?.getVideoPlaybackQuality().totalVideoFrames,
    countdown:!!document.querySelector('[data-testid="countdown"]')?.checkVisibility(),
    error:/something went wrong|playback error/i.test(document.body.innerText),
    list:location.pathname.startsWith('/watch/asset')};
})));
const states = (await store.stat()).map(({phase,sync,ad,pos}) => ({phase,sync,ad,pos}));
return {players,states};'''


def ask(code):
    result = subprocess.run(['python3', 'cdp.py'], cwd=ROOT, input=code, text=True,
                            capture_output=True, timeout=30, check=True).stdout
    if result.startswith('ERR'):
        raise RuntimeError('Live browser command failed; check the two Peacock tabs and daemon')
    return json.loads(result)


def classify(sample, previous, elapsed):
    players, states = sample['players'], sample['states']
    if any(s['phase'] != 'connected' for s in states):
        return 'disconnected', None
    if any(p['countdown'] for p in players) or any(s['ad'] for s in states):
        return 'ad', None
    if any(p['error'] or p['list'] for p in players):
        return 'player error', None
    if not previous or previous['readSeconds'] > .5 or elapsed > 5 or sample['readSeconds'] > .5:
        return 'unmeasured', None
    if any(s['sync'] != 'playing' or s.get('pos') is None for s in states):
        return 'waiting', None
    for p, old in zip(players, previous['players'], strict=True):
        if p.get('paused', True) or p['seeking'] or old.get('raw') is None:
            return 'waiting', None
        if p['frames'] <= old['frames'] or abs(p['raw'] - old['raw'] - elapsed) > .5:
            return 'stalled or jumping', None
    gap = abs(states[0]['pos'] - states[1]['pos'])
    return ('playing' if gap <= .35 else 'drift'), gap


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('name')
    parser.add_argument('minutes', type=float)
    parser.add_argument('--recover', action='store_true', help='dismiss Peacock errors and reopen the selected episode')
    args = parser.parse_args()
    if not args.name.replace('-', '').replace('_', '').isalnum() or not math.isfinite(args.minutes) or args.minutes <= 0:
        parser.error('use a simple run name and positive duration')
    directory = ROOT.parents[1] / '.local' / 'live'
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / f'{args.name}.jsonl'
    totals, gaps = {}, []
    previous = None
    start = last = time.monotonic()
    ad_start = None
    deadline = start + 90
    end = start + args.minutes * 60
    failure = None
    with path.open('x', buffering=1) as log:
        while last < end:
            before = time.monotonic()
            sample = ask(QUERY)
            now = time.monotonic()
            sample['readSeconds'] = now - before
            status, gap = classify(sample, previous, now - last)
            totals[status] = totals.get(status, 0) + now - last
            if gap is not None:
                gaps.append(gap)
            print(json.dumps(dict(sample, seconds=now-start, status=status, gap=gap)), file=log)
            if status == 'ad':
                if ad_start is None:
                    ad_start = now
                deadline = ad_start + 600
            else:
                if ad_start is not None or status == 'playing':
                    deadline = now + 90
                ad_start = None
            if status == 'disconnected' or now > deadline:
                failure = status
                break
            if args.recover and status == 'player error':
                for name, p in zip('AB', sample['players'], strict=True):
                    if p['error']:
                        ask(f"await store.{name}.getByRole('button', {{name:/dismiss/i}}).click({{timeout:4000}});return true")
                    elif p['list']:
                        ask(f'await store.ep(store.{name});return true')
            previous, last = sample, now
            if now < end:
                time.sleep(min(2, end - now))
        gaps.sort()
        if not gaps:
            failure = failure or 'no measurable playback'
        summary = {'seconds': totals, 'samples': len(gaps), 'failure': failure}
        if gaps:
            summary.update(p99=gaps[math.ceil(.99 * len(gaps))-1], maximum=gaps[-1])
        print(json.dumps(summary), file=log)
        print(path, json.dumps(summary))
    if failure:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
