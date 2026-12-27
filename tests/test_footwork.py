"""Synthetic world-space feet only. No game, recording or overlay required."""
import json
import math
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
import footwork


def foot(x, y=0):
    return {'ankle': [x, y + .18, 0], 'toe': [x, y + .07, .35]}


def sample(i, x=0):
    return {'actor': 'A', 'frame': 100 + i, 'sec': 5 + i / 60, 'action': 'Walk', 'clock': i / 2,
            'root': [0, 0, 0], 'onGround': True, 'yaw': 0, 'poseDelta': None,
            'left': foot(x), 'right': foot(0)}


class Footwork(unittest.TestCase):
    def test_cli_offsets_video_time_not_duration_or_action_frame(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'feet.jsonl'
            path.write_text(''.join(json.dumps(dict(sample(i, i * .03), move=42)) + '\n' for i in range(13)))
            report = subprocess.check_output([sys.executable, footwork.__file__, path, '--offset', '-2.5'])
        event, = json.loads(report)['events']
        self.assertEqual((event['end']['sec'], event['durationSec']), (2.7, .2))
        self.assertEqual((event['end']['move'], event['end']['clock']), (42, 6))

    def test_fast_drift_uses_world_coordinates_and_keeps_both_clocks(self):
        rows = [sample(i, i * .08) for i in range(13)]
        for i, row in enumerate(rows):
            row['root'][0] = i * .08  # Left slides with the actor; right stays fixed in the world.
        rows[-1]['action'] = 'Stop'
        event, = footwork.analyze(rows)['events']
        self.assertEqual((event['kind'], event['side'], event['distanceCm']), ('slide', 'left', 96))
        self.assertEqual(event['start']['frame'], 100)
        self.assertEqual(event['end'], {'frame': 112, 'sec': 5.2, 'action': 'Stop', 'clock': 6})
        self.assertEqual(event['durationSec'], .2)

    def test_excursion_detects_return_to_start_without_accumulating_jitter(self):
        rows = [sample(i, .003 * (-1)**i) for i in range(41)]
        for i, row in enumerate(rows):
            row['right'] = foot(.01 * min(i, 40-i))
        event, = footwork.analyze(rows)['events']
        self.assertEqual((event['side'], event['distanceCm'], event['excursionCm']), ('right', 0, 20))

    def test_stationary_toe_or_heel_is_a_pivot(self):
        for fixed in ('toe', 'heel'):
            rows = [sample(i) for i in range(21)]
            for i, row in enumerate(rows):
                for name, offset in [('heel', -.13), ('ankle', 0), ('toe', .35)]:
                    radius = offset - (.35 if fixed == 'toe' else -.13)
                    row['left'][name] = [radius * math.sin(i/10), .18 if name == 'ankle' else .07,
                                         radius * math.cos(i/10)]
            with self.subTest(fixed=fixed):
                self.assertEqual(footwork.analyze(rows)['events'], [])

    def test_lift_swing_and_air_are_not_stance(self):
        rows = [sample(i) for i in range(45)]
        for i, row in enumerate(rows):
            row['left'] = foot(min(1, max(0, (i-10)/15)), .25 if 8 <= i <= 27 else 0)
            if i >= 30:
                row['onGround'] = False
                row['right'] = foot((i-30)/20)
        self.assertEqual(footwork.analyze(rows)['events'], [])

    def test_missing_terrain_cannot_join_two_plants(self):
        rows = [sample(i, .04 * min(6, max(0, i-8))) for i in range(23)]
        for i, row in enumerate(rows):
            if not 9 <= i <= 13:
                row['left'].update(groundY=0, toeGroundY=0)
        report = footwork.analyze(rows)
        self.assertEqual(report['events'], [])
        self.assertEqual(report['calibration']['basis'], 'terrain')
        self.assertEqual(report['byAction'][0]['stances'], 2)

    def test_reference_keeps_contact_criteria_fixed_across_replays(self):
        before = [sample(i) for i in range(13)]
        after = [sample(i, i * .025) for i in range(13)]
        for row in after:
            for side in ('left', 'right'):
                for joint in ('ankle', 'toe'):
                    row[side][joint][1] += .12
        own = footwork.analyze(after)
        self.assertEqual(own['calibration']['basis'], 'root estimate')
        self.assertEqual([(g['side'], g['stances'], g['slides']) for g in own['byAction']],
                         [('left', 1, 1), ('right', 1, 0)])
        self.assertEqual(footwork.analyze(after, reference=before)['events'], [])

    def test_ground_probe_removes_slope_not_world_drift(self):
        rows = [sample(i) for i in range(13)]
        for i, row in enumerate(rows):
            row['right'] = dict(foot(i * .04, i * .03), groundY=i * .03)
            row['right']['toeGroundY'] = i * .03 + .1
            row['right']['toe'][1] += .1
        event, = footwork.analyze(rows)['events']
        self.assertEqual((event['side'], event['distanceCm']), ('right', 48))

    def test_never_bridge_discontinuities(self):
        for change in ({'actor': 'B'}, {'onGround': False}, {'root': [2, 0, 0]}, {'frame': 200},
                       {'sec': 6}, {'left': None}, {'left': {'toe': None, 'ankle': None}}):
            rows = [sample(i, .4 if i >= 10 else 0) for i in range(21)]
            rows[10].update(change)
            with self.subTest(change=change):
                self.assertEqual(footwork.analyze(rows)['events'], [])

    def test_single_step_jump_is_a_pop_not_sustained_drift(self):
        rows = [sample(i, .4 if i >= 10 else 0) for i in range(21)]
        event, = footwork.analyze(rows)['events']
        self.assertEqual((event['kind'], event['side'], event['distanceCm']), ('pop', 'left', 40))
        self.assertEqual((event['start']['frame'], event['end']['frame']), (109, 110))

    def test_one_frame_outlier_is_not_a_long_slide(self):
        rows = [sample(i, .3 if i == 10 else 0) for i in range(21)]
        event, = footwork.analyze(rows)['events']
        self.assertEqual((event['kind'], event['side'], event['distanceCm']), ('pop', 'left', 30))

    def test_reversal_and_local_pose_snap_not_yaw_wrap(self):
        rows = [sample(i) for i in range(21)]
        for i, row in enumerate(rows):
            row['root'][2] = min(i, 20-i) * .07
            row['yaw'] = 3.14 if i < 5 else -3.14
        rows[15]['poseDelta'] = 50
        reversal, pop = footwork.analyze(rows)['events']
        self.assertEqual((reversal['kind'], reversal['start']['frame']), ('reversal', 109))
        self.assertEqual((pop['kind'], pop['poseDeg']), ('pop', 50))

    def test_rejects_local_coordinates_and_non_finite_distances(self):
        for x in (95, math.nan):
            with self.subTest(x=x), self.assertRaises(ValueError):
                footwork.analyze([sample(i, x) for i in range(10)])
