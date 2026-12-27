"""Run with Python 3.14; set MARGIT_PRE_MOTION to test the authorized input as well."""
import math
import os
import struct
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
import motion
from motion_inputs import CHANGED, EVENTS, GRAPH


class Safety(unittest.TestCase):
    def test_never_edit_an_input_or_existing_output(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            marker = root / 'marker'
            marker.write_text('retain')
            for dest in (root, root / 'overlay', root / 'romfs' / 'nested'):
                with self.assertRaises(ValueError):
                    motion.build(root, dest)
            self.assertEqual(marker.read_text(), 'retain')
            self.assertEqual(list(root.iterdir()), [marker])

    def test_unsupported_or_partial_overlay_publishes_nothing(self):
        with tempfile.TemporaryDirectory() as temp:
            src, dst = Path(temp) / 'source', Path(temp) / 'output'
            for part in ('art', 'audio', 'romfs'):
                (src / part).mkdir(parents=True)
            with self.assertRaises(ValueError):
                motion.build(src, dst)
            self.assertFalse(dst.exists())

    def test_cloth_wraps_at_a_stride_boundary(self):
        signal = [0., .1, .4, .1, -.2, -.1, 0.]
        delayed = motion.follow(signal, 2, True)
        self.assertAlmostEqual(delayed[0], delayed[-1])
        self.assertLess(delayed[0], 0)
        self.assertGreater(delayed[3], 0)
        self.assertEqual(motion.follow(signal, 2, False)[0], 0)


@unittest.skipUnless(os.environ.get('MARGIT_PRE_MOTION'), 'private overlay not supplied')
class ConvertedMotion(unittest.TestCase):
    def check_hem(self, original, body):
        # The complete rigid batch, vertex attributes and all non-robe skin
        # data must survive byte-for-byte, including feet, tail and weapon.
        start, end = 2051072, 2051072 + 45767*32
        self.assertEqual(original[:start], body[:start])
        self.assertEqual(original[end:], body[end:])
        low = set()
        for at in range(start, end, 32):
            if body[at:at+32] == original[at:at+32]:
                continue
            self.assertEqual(body[at:at+24], original[at:at+24])
            weights = original[at+28:at+32]
            joints = original[at+24:at+28]
            self.assertEqual(joints[0], 0)
            self.assertTrue(all(j in (0, 54, 55, 56) for j, w in zip(joints, weights) if w))
            self.assertEqual(sum(body[at+28:at+32]), 255)
            self.assertGreater(body[at+28], 0)
            self.assertLess(body[at+28], weights[0])
            x, y, _ = struct.unpack_from('<3f', original, at)
            self.assertIn(148 if x > 0 else 150, body[at+24:at+28])
            self.assertLess(y, 1.6)
            if y < .25:
                low.add(x > 0)
        self.assertEqual(low, {True, False})

    def test_rebuild_and_reopen_private_outputs(self):
        original = Path(os.environ['MARGIT_PRE_MOTION']).resolve()
        with tempfile.TemporaryDirectory() as temp:
            dest = Path(temp) / 'overlay'
            motion.build(original, dest)
            read = lambda path: motion.zstd.decompress((dest / 'romfs' / path).read_bytes())
            body = read(motion.MODEL)
            self.check_hem(motion.zstd.decompress((original / 'romfs' / motion.MODEL).read_bytes()), body)
            rig = motion.Rig(body)
            for bank in motion.BANKS:
                data = read(bank)
                source = motion.zstd.decompress((original / 'romfs' / bank).read_bytes())
                for name, clip in motion.clips(data):
                    pose = motion.Pose(rig, data, clip)
                    frames = pose.steps // 2
                    for bone in (*rig.cloth, 'L_Wing2', 'R_Wing2'):
                        bend = pose.track(bone)[2]
                        self.assertGreater(max(bend) - min(bend), .001, name)
                        self.assertLess(max(abs(a-b) for a, b in zip(bend, bend[1:])), .095, name)
                        if pose.loop:
                            self.assertAlmostEqual(bend[0], bend[-1], places=5)
                    if name == 'Die':
                        self.assertEqual(frames, 100)
                        head = [pose.point('Head', 2 * f)[1] for f in (51, 65, 81, 96, 100)]
                        self.assertGreater(head[0], 1.4)
                        self.assertGreater(head[1], 1.0)
                        self.assertLess(head[2], .8)
                        self.assertAlmostEqual(head[3], head[4], places=4)
                    if name in ('Attack_Jump', 'MargitStaff3029'):
                        self.assertTrue(rig.edge)
                        for i in range(pose.steps + 1):
                            tip = pose.point('R_Wand', i, motion.TIP)
                            self.assertGreater(tip[1], -.10, (name, i))
                        start, stop = (6, 12) if name == 'Attack_Jump' else (108, 114)
                        for i in range(start, stop + 1):
                            tip = pose.point('R_Wand', i, motion.TIP)
                            box = pose.point('Weapon_R', i, (.018, 0, 1.916))
                            self.assertLess(math.dist(tip, box), .0001, (name, i))
                            self.assertLess(abs(tip[0]), .65, (name, i))
                            self.assertLess(abs(tip[1]), .10, (name, i))
                            self.assertGreater(tip[2], 2.15, (name, i))
                            floor = min(pose.point('R_Wand', i, p)[1] for p in rig.edge)
                            self.assertGreater(floor, 0., (name, i))
                            self.assertLess(floor, .04, (name, i))
                        if name == 'MargitStaff3029':
                            before = motion.Pose(rig, source, clip)
                            self.assertEqual(before.track('L_Spear'), pose.track('L_Spear'))
                    if name == 'Step_B':
                        self.assertAlmostEqual(pose.point('Pelvis', 70)[1], 1.685, places=2)
                    if name == 'MargitSettleCrouch':
                        settled = pose.point('R_Wand', pose.steps, motion.TIP)
                    if name == 'MargitSettleRise':
                        self.assertLess(math.dist(settled, pose.point('R_Wand', 0, motion.TIP)), .001)
            pack = read(motion.PACK)
            old = motion.zstd.decompress((original / 'romfs' / motion.PACK).read_bytes())
            changes = {i for i, (a, b) in enumerate(zip(pack, old, strict=True)) if a != b}
            # Only the two ordinary guard-attribute references and the private leap height.
            allowed = set()
            for offset in (292868 + 852 + 40, 292868 + 2376 + 40, 367252 + 13284):
                allowed.update(range(offset, offset + 4))
                self.assertNotEqual(pack[offset:offset + 4], old[offset:offset + 4])
            self.assertLessEqual(changes, allowed)
            for field in (852, 2376):
                self.assertEqual(motion.u32(pack, 292868 + field + 40), 1208)
            for path in (GRAPH, EVENTS):
                self.assertEqual((dest / 'romfs' / path).read_bytes(), (original / 'romfs' / path).read_bytes())
            motion.install.check_motion(dest / 'romfs')
            for path in CHANGED:
                target = dest / 'romfs' / path
                updated = target.read_bytes()
                target.write_bytes((original / 'romfs' / path).read_bytes())
                with self.assertRaisesRegex(ValueError, 'motion.py'):
                    motion.install.check_motion(dest / 'romfs')
                target.write_bytes(updated)
