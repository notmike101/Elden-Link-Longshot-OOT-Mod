"""Find likely planted-foot drift and abrupt motion in a private world-space JSONL trace."""
import argparse
import json
import math
from pathlib import Path
from itertools import pairwise

SIDES = ('left', 'right')
JOINTS = ('ankle', 'toe')


def number(value):
    return type(value) in (float, int) and math.isfinite(value)


def point(value):
    return isinstance(value, list) and len(value) == 3 and all(map(number, value))


def check(row):
    if not isinstance(row, dict) or type(row.get('frame')) is not int or not number(row.get('sec')):
        raise ValueError('Expected a game frame and finite seconds')
    if row.get('actor') is None:
        return
    if not point(row.get('root')) or type(row.get('onGround')) is not bool:
        raise ValueError('Expected world root XYZ and boolean onGround')
    for key in ('yaw', 'poseDelta'):
        if row.get(key) is not None and not number(row[key]):
            raise ValueError(f'Invalid {key}')
    if row.get('action') is not None and not isinstance(row['action'], (str, int)):
        raise ValueError('Invalid action')
    if row.get('move') is not None and not number(row['move']):
        raise ValueError('Invalid move')
    for side in SIDES:
        foot = row.get(side)
        if foot is None:
            continue
        if not isinstance(foot, dict):
            raise ValueError(f'Invalid {side} foot')
        for key in ('groundY', 'toeGroundY'):
            if foot.get(key) is not None and not number(foot[key]):
                raise ValueError(f'Invalid {side} {key}')
        for name in (*JOINTS, 'heel'):
            p = foot.get(name)
            if p is not None and (not point(p) or math.dist(p, row['root']) > 5):
                raise ValueError(f'Check {side} {name}: expected world XYZ in metres near the actor')


def horizontal(a, b):
    return math.hypot(b[0] - a[0], b[2] - a[2])


def adjacent(a, b):
    return (a.get('actor') is not None and a['actor'] == b.get('actor') and
            a['frame'] + 1 == b['frame'] and 0 < b['sec'] - a['sec'] <= .1 and
            math.dist(a['root'], b['root']) < 1)


def event(kind, a, b, side=None, **details):
    def stamp(row):
        stamp = dict(frame=row['frame'], sec=round(row['sec'], 3), action=row.get('action'), clock=row.get('clock'))
        if row.get('move') is not None:
            stamp['move'] = row['move']
        return stamp
    return dict(kind=kind, actor=a['actor'], side=side, start=stamp(a), end=stamp(b),
                durationSec=round(b['sec'] - a['sec'], 3), **details)


def heights(row, side, terrain):
    if row.get('actor') is None or not row['onGround']:
        return None
    foot = row.get(side)
    if not foot or any(foot.get(name) is None for name in JOINTS):
        return None
    floor, toe_floor = foot.get('groundY'), foot.get('toeGroundY')
    if not terrain:
        floor = toe_floor = row['root'][1]
    if floor is None or toe_floor is None:
        return None
    return foot['ankle'][1] - floor, foot['toe'][1] - toe_floor


def displacement(a, b, side):
    anchors = (*JOINTS, 'heel') if a[side].get('heel') is not None else JOINTS
    return min(horizontal(a[side][name], b[side][name]) for name in anchors)


def measure(window, side):
    """Use the least displaced point: rotating about one fixed end isn't sliding."""
    a, b = window[0], window[-1]
    if len(window) < 4 or b['sec'] - a['sec'] < .099:
        return
    peak = max(window, key=lambda row: displacement(a, row, side))
    excursion = displacement(a, peak, side)
    yield event('slide' if excursion >= .08 else 'stance', a, b, side,
                distanceCm=round(100 * displacement(a, b, side)), excursionCm=round(100 * excursion),
                peakFrame=peak['frame'], rootCm=round(100 * horizontal(a['root'], b['root'])))


def stance_events(window, side):
    # An isolated jump between two quiet poses is not a sustained slide, even in a long stance.
    if len(window) < 2:
        return
    steps = [displacement(a, b, side) for a, b in pairwise(window)]
    start = 0
    for i, step in enumerate(steps):
        if i < start or step < .12:
            continue
        end = i + 1
        if end < len(steps) and displacement(window[i], window[end+1], side) < .04:
            end += 1  # A single bad sample jumped back on the next tick.
        if step <= 3 * max(steps[i-1] if i else 0, steps[end] if end < len(steps) else 0):
            continue
        yield from measure(window[start:i+1], side)
        yield event('pop', window[i], window[end], side, distanceCm=round(100 * step))
        start = end
    yield from measure(window[start:] if start else window, side)


def feet(rows, side, base, terrain):
    window = []
    previous = None
    for row in rows:
        h = heights(row, side, terrain)
        low = h is not None and all(-.10 <= y - ref <= .06 for y, ref in zip(h, base))
        if window and (not low or not adjacent(window[-1], row) or
                       any(abs(y - last) > .02 for y, last in zip(h, previous)) or
                       (row[side].get('heel') is None) != (window[-1][side].get('heel') is None)):
            yield from stance_events(window, side)
            window = []
        if low:
            window.append(row)
        previous = h
    yield from stance_events(window, side)


def body(rows):
    prior = None
    for a, b in pairwise(rows):
        if not adjacent(a, b):
            prior = None
            continue
        yaw = 0
        if a.get('yaw') is not None and b.get('yaw') is not None:
            yaw = abs(math.degrees(math.remainder(b['yaw'] - a['yaw'], math.tau)))
        pose = b.get('poseDelta') or 0
        if yaw >= 20 or pose >= 25:
            yield event('pop', a, b, yawDeg=round(yaw), poseDeg=round(pose))
        dx, dz = (b['root'][k] - a['root'][k] for k in (0, 2))
        step = math.hypot(dx, dz)
        if step < .04 or not (a['onGround'] and b['onGround']):
            prior = None
            continue
        if prior:
            before, x, z, length = prior
            cosine = (dx*x + dz*z) / (step * length)
            if cosine < -.707:
                yield event('reversal', before, b, angleDeg=round(math.degrees(math.acos(max(-1, cosine)))),
                            inCm=round(length * 100), outCm=round(step * 100))
        prior = a, dx, dz, step


def contacts(rows):
    terrain = False
    grounded = []
    for i, row in enumerate(rows, 1):
        try:
            check(row)
        except ValueError as error:
            raise ValueError(f'Sample {i}: {error}') from error
        for side in SIDES:
            if heights(row, side, False) is not None:
                grounded.append((row, side))
                terrain |= row[side].get('groundY') is not None or row[side].get('toeGroundY') is not None
    pairs = [h for row, side in grounded if (h := heights(row, side, terrain)) is not None]
    if not pairs:
        raise ValueError('No complete grounded ankle/toe samples; check the actor, probe and ray hits')
    return terrain, pairs, len(grounded)


def analyze(rows, reference=None):
    terrain, pairs, grounded = contacts(rows)
    usable = len(pairs)
    if reference is not None:
        same, pairs, _ = contacts(reference)
        if same != terrain:
            raise ValueError('Cannot compare terrain measurements with root-only estimates')
    # Pool the mirrored rig: a foot held high for the whole clip must not set its own floor.
    base = [sorted(values)[int(.15 * (len(pairs)-1))] for values in zip(*pairs)]
    calibration = dict(basis='terrain' if terrain else 'root estimate', reference=reference is not None,
                       groundedFeet=grounded, usableFeet=usable, ankleCm=round(100 * base[0]), toeCm=round(100 * base[1]))
    groups = {}
    events = list(body(rows))
    for side in SIDES:
        for item in feet(rows, side, base, terrain):
            if item['kind'] != 'pop':
                start = item['start']
                key = side, start['action'], start.get('move')
                if key not in groups:
                    groups[key] = dict(side=side, action=key[1], move=key[2], stances=0, slides=0)
                groups[key]['stances'] += 1
                if item['kind'] == 'stance':
                    continue
                groups[key]['slides'] += 1
            events.append(item)
    events.sort(key=lambda e: e['start']['sec'])
    return dict(samples=len(rows), calibration=calibration, byAction=list(groups.values()), events=events)


def read_trace(path):
    with path.open(encoding='utf-8-sig') as stream:
        return [json.loads(line) for line in stream if line.strip()]


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('trace', type=Path)
    parser.add_argument('--reference', type=Path, help='Use contact heights calibrated on this baseline trace')
    parser.add_argument('--offset', type=float, default=0, help='Video seconds minus trace seconds')
    args = parser.parse_args()
    try:
        report = analyze(read_trace(args.trace), read_trace(args.reference) if args.reference else None)
        if not math.isfinite(args.offset):
            parser.error('Expected a finite offset in seconds')
        for item in report['events']:
            for endpoint in ('start', 'end'):
                item[endpoint]['sec'] = round(item[endpoint]['sec'] + args.offset, 3)
        print(json.dumps(report, indent=2, allow_nan=False))
    except (OSError, ValueError) as error:
        parser.error(str(error))
