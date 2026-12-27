"""Re-cut the supported private overlay. Usage: python tools/motion.py --authorized SOURCE NEW/overlay

SOURCE contains the original art, audio and romfs directories. Never run on a
retail installation or distribute the result. The source remains the backup.
Python 3.14 and the installer's Node input inventory are required.
"""
import argparse
import hashlib
import math
import os
import struct
import tempfile
from compression import zstd
from pathlib import Path

import install
from motion_inputs import BANKS, MODEL, ORIGINAL, PACK

TIP = (3.966, -.012, .092)
CHANNELS = (32, 36, 40, 16, 20, 24)


def u32(data, at):
    return struct.unpack_from('<I', data, at)[0]


def u16(data, at):
    return struct.unpack_from('<H', data, at)[0]


def put(data, at, value):
    struct.pack_into('<I', data, at, value)


def name_at(data, field):
    start = u32(data, field)
    return data[start + 2:start + 2 + u16(data, start)].decode('ascii')


def tune_pack(data):
    # Private Stalfos AttackParam: A4 and the ordinary cane use B1's guarded
    # response. Share the existing BYML array; do not change type, power or sensors.
    attack = 292868
    b1 = u32(data, attack + 1036 + 40)
    for row in (852, 2376):
        put(data, attack + row + 40, b1)
    # Only BackStep's JumpHeight; preserve the native horizontal target, edge
    # prediction and sidesteps. The 28-tick arc replaces a 32-tick high hop.
    struct.pack_into('<f', data, 367252 + 13272 + 12, .82)


def clips(data):
    start = u32(data, 88)
    for at in range(start, start + 80 * u16(data, 226), 80):
        yield name_at(data, at + 8), at


def unit(v):
    length = math.hypot(*v)
    return tuple(x / length for x in v)


def cross(a, b):
    x, y, z = a
    u, v, w = b
    return y*w - z*v, z*u - x*w, x*v - y*u


def mul(p, q):
    x, y, z, w = p
    a, b, c, d = q
    return (w*a + x*d + y*c - z*b, w*b + y*d + z*a - x*c,
            w*c + z*d + x*b - y*a, w*d - x*a - y*b - z*c)


def inv(q):
    x, y, z, w = q
    return -x, -y, -z, w


def quat(angles):
    x, y, z = (v * .5 for v in angles)
    sx, sy, sz = math.sin(x), math.sin(y), math.sin(z)
    cx, cy, cz = math.cos(x), math.cos(y), math.cos(z)
    return (sx*cy*cz - cx*sy*sz, cx*sy*cz + sx*cy*sz,
            cx*cy*sz - sx*sy*cz, cx*cy*cz + sx*sy*sz)


def euler(q, previous):
    x, y, z, w = q
    a = math.atan2(2*(y*z + x*w), 1 - 2*(x*x + y*y))
    b = math.asin(max(-1., min(1., 2*(y*w - z*x))))
    c = math.atan2(2*(x*y + z*w), 1 - 2*(y*y + z*z))
    # Both XYZ branches describe the same pose. Never spin through the cut.
    def near(angles):
        return tuple(p + math.remainder(v - p, math.tau) for p, v in zip(previous, angles))
    return min(near((a, b, c)), near((a + math.pi, math.pi - b, c + math.pi)),
               key=lambda v: math.dist(v, previous))


def rotate(q, p):
    return mul(mul(q, (*p, 0)), inv(q))[:3]


def add(a, b):
    return tuple(x + y for x, y in zip(a, b))


def sub(a, b):
    return tuple(x - y for x, y in zip(a, b))


def ease(t):
    t = max(0., min(1., t))
    return t*t*(3 - 2*t)


class Rig:
    def __init__(self, data):
        skeleton = u32(data, u32(data, 40) + 24)
        first = u32(data, skeleton + 16)
        names = []
        self.parent = {}
        self.rest = {}
        for at in range(first, first + 88 * u16(data, skeleton + 56), 88):
            name = name_at(data, at)
            parent = u16(data, at + 34)
            self.parent[name] = names[parent] if parent != 65535 else None
            self.rest[name] = struct.unpack_from('<3f4x3f', data, at + 60)
            names.append(name)
        self.cloth = [n for n in names if n.startswith('Collar_')]
        # The box centreline is not the rendered cane's lower edge. Recover
        # the distal vertices from the supplied mesh in wand bind space.
        joint = u16(data, first + 88*names.index('R_Wand') + 36)
        matrix = struct.unpack_from('<12f', data, u32(data, skeleton+32) + 48*joint)
        self.edge = []
        for at in vertex_offsets(data, 0):
            if data[at+24] == joint:
                p = (*struct.unpack_from('<3f', data, at), 1.)
                local = tuple(math.sumprod(matrix[i:i+4], p) for i in (0, 4, 8))
                if local[0] > 3.5:
                    self.edge.append(local)


class Pose:
    """One converted FSKA. Decode changed tracks only, copying all other keys verbatim."""
    def __init__(self, rig, data, clip):
        self.rig, self.data = rig, data
        self.steps = 2 * u32(data, clip + 64)
        self.loop = bool(u32(data, clip + 4) & 4)
        first = u32(data, clip + 40)
        self.records = {name_at(data, at): at for at in range(first, first + 56 * u16(data, clip + 76), 56)}
        self.values = {}
        self.changed = set()

    def curves(self, name):
        at = self.records.get(name)
        if at is not None:
            h = u32(self.data, at + 8)
            for curve in range(h, h + self.data[at + 46] * 48, 48):
                yield CHANNELS.index(u32(self.data, curve + 20)), curve

    def track(self, name):
        if name not in self.values:
            data = self.data
            at = self.records.get(name)
            base = (struct.unpack_from('<3f4x3f', data, u32(data, at + 16) + 12)
                    if at is not None else self.rig.rest[name])
            rows = [[v] * (self.steps + 1) for v in base]
            for channel, curve in self.curves(name):
                keys = u32(data, curve + 8)
                rows[channel] = list(struct.unpack_from(f'<{2*(self.steps+1)}f', data, keys)[::2])
            self.values[name] = rows
        return self.values[name]

    def edit(self, name):
        self.changed.add(name)
        return self.track(name)

    def world(self, name, i):
        q, p = (0, 0, 0, 1), (0, 0, 0)
        while name:
            x, y, z, a, b, c = self.track(name)
            r = quat((x[i], y[i], z[i]))
            q, p = mul(r, q), add(rotate(r, p), (a[i], b[i], c[i]))
            name = self.rig.parent[name]
        return q, p

    def point(self, name, i, offset=(0, 0, 0)):
        q, p = self.world(name, i)
        return add(p, rotate(q, offset))

    def turn(self, name, i, delta):
        rows = self.edit(name)
        parent, _ = self.world(self.rig.parent[name], i)
        local = mul(inv(parent), mul(delta, parent))
        rotation = mul(local, quat(row[i] for row in rows[:3]))
        prev = [row[max(0, i - 1)] for row in rows[:3]]
        for row, v in zip(rows, euler(rotation, prev)):
            row[i] = v

    def retime(self, points):
        # Times are in the clip's frame units. Each frame has two stored keys.
        intervals = []
        for (a, x), (b, y) in zip(points, points[1:]):
            for i in range(2*a, 2*b):
                t = 2*x + (i - 2*a)*(y - x)/(b - a)
                lo = int(t)
                intervals.append((i, lo, min(self.steps, lo + 1), t - lo))
        end, source = points[-1]
        intervals.append((2*end, 2*source, 2*source, 0))
        for name in self.records:
            if name == 'L_Spear':  # Spectral attack clock, not physical motion.
                continue
            for channel, _ in self.curves(name):
                row = self.edit(name)[channel]
                values = [row[a] + (row[b] - row[a])*w for _, a, b, w in intervals]
                row[intervals[0][0]:intervals[-1][0]+1] = values


def vertex_offsets(body, batch):
    shape = u32(body, u32(body, 40) + 40) + 96*batch
    vertices = u32(body, shape + 16)
    first = u32(body, u32(body, 24) + 28) + u32(body, vertices + 72)
    return range(first, first + u32(body, vertices + 80)*32, 32)


def hem(body):
    # Only material batch 1's low, torso-bound robe. Keep its smooth palette
    # and leave all positions, UVs, normals, limb and equipment weights alone.
    for at in vertex_offsets(body, 1):
        x, y, z = struct.unpack_from('<3f', body, at)
        if y >= 1.55 or body[at+24] != 0:
            continue
        slots = body[at+24:at+28]
        weights = body[at+28:at+32]
        if any(j not in (0, 54, 55, 56) for j, w in zip(slots, weights) if w):
            continue
        # Transfer at most 13% of the pelvic influence to the existing
        # same-side cloak joint. Feather across the centre, waist and tail.
        amount = round(.13 * weights[0] * ease((1.55-y)/1.22) *
                       ease(abs(x)/.46) * ease((math.hypot(x, z)-.38)/.49))
        if amount:
            index = weights.index(0)
            body[at+28] -= amount
            body[at+24+index] = 148 if x > 0 else 150
            body[at+28+index] = amount


def follow(values, lag, loop):
    last = len(values) - 1
    return [values[(i - lag) % last if loop else max(0, i - lag)] for i in range(last + 1)]


def cloth(pose):
    # Drive the collar and two weighted rear cloak panels with different lags.
    n = pose.steps
    height = pose.track('Spine')[4]
    twist = pose.track('Spine1')[1]
    roll = pose.track('Spine2')[2]
    for level in (1, 2):
        lag = 3 if level == 1 else 6
        delayed = [follow(values, lag, pose.loop) for values in (height, twist, roll)]
        force = []
        for i in range(n + 1):
            lift = delayed[0][i] - height[i]
            yaw = math.remainder(delayed[1][i] - twist[i], math.tau)
            tilt = math.remainder(delayed[2][i] - roll[i], math.tau)
            force.append((.18 * math.tanh(lift*2.3 + tilt), .14 * math.tanh(yaw*1.6)))
        # Suppress high-frequency torso impulses without a discontinuity at wrap.
        response = []
        for i in range(n + 1):
            window = [force[t % n if pose.loop else min(n, max(0, t))] for t in range(i-3, i+4)]
            fade = 1 if pose.loop else ease(i/8) * ease((n-i)/12)
            response.append((sum(v[0] for v in window)/7, sum(v[1] for v in window)/7, fade))
        cycles = max(1, round(n/100))
        for side, sign in (('L', 1), ('R', -1)):
            y, z = pose.edit(f'{side}_Wing{level}')[1:3]
            for i, (lift, yaw, fade) in enumerate(response):
                drift = math.sin(math.tau*cycles*i/n - .65*level + .85*sign)
                y[i] += fade * (.55*yaw + sign*.018*drift)
                z[i] += fade * sign * (.6*lift + .037*drift)
            if pose.loop:
                y[-1], z[-1] = y[0], z[0]
        for name in pose.rig.cloth:
            if int(name[-2:]) != level:
                continue
            section = int(name[7:9])
            phase = (section-1) * math.tau/8
            radial, lateral = math.cos(phase), math.sin(phase)
            y, z = pose.edit(name)[1:3]
            for i, (lift, yaw, fade) in enumerate(response):
                drift = math.sin(math.tau*cycles*i/n + phase - level*.55)
                y[i] += fade * (yaw*radial + lift*lateral + .022*drift)
                z[i] += fade * (lift*radial - yaw*lateral + .035*drift)
            if pose.loop:
                y[-1], z[-1] = y[0], z[0]


def plant(pose, start, stop, release, center):
    # Rotate the hand, not the mesh attachment. Refit its hitbox after retiming.
    for i in range(2 * start, pose.steps + 1):
        f = i * .5
        weight = ease((f-start)/(center-start)) * ease((release-f)/(release-stop))
        # Re-solve height once: the lowest vertex can change as the wrist turns.
        for pull in ((weight, 0.) if weight else (0.,)):
            rotation, origin = pose.world('R_Wand', i)
            tip = (min((add(origin, rotate(rotation, p)) for p in pose.rig.edge), key=lambda v: v[1])
                   if weight else add(origin, rotate(rotation, TIP)))
            if not pull and tip[1] >= .015:
                break
            hand = pose.point('R_Hand', i)
            v = sub(tip, hand)
            y = max(.018, tip[1] + (.018 - tip[1])*pull) - hand[1]
            radius = math.sqrt(max(0., math.sumprod(v, v) - y*y))
            x, z = v[0] - pull*tip[0], v[2]
            length = math.hypot(x, z)
            src, dst = unit(v), unit((radius*x/length, y, radius*z/length))
            pose.turn('R_Hand', i, unit((*cross(src, dst), 1 + math.sumprod(src, dst))))


def blend_rise(pose, crouch):
    # The two original clips were unrelated takes with a seven-metre tip cut.
    for name in pose.records:
        previous = crouch.track(name)
        rows = pose.edit(name)
        q = quat(row[-1] for row in previous[:3])
        last = [row[-1] for row in previous[:3]]
        for i in range(pose.steps + 1):
            w = ease(i/28)
            r = quat(row[i] for row in rows[:3])
            sign = -1 if math.sumprod(q, r) < 0 else 1
            mixed = unit(tuple(a*(1-w) + b*w*sign for a, b in zip(q, r)))
            last = euler(mixed, last)
            for row, angle in zip(rows, last):
                row[i] = angle
            for row, before in zip(rows[3:], previous[3:]):
                row[i] = before[-1]*(1-w) + row[i]*w


def align_anchors(pose, original):
    # Interpolating two differently parented Euler chains independently moves
    # the collision box off the weapon. Refit in world space on every half-key.
    pairs = [('Skl_Root', 'Pelvis'), ('Waist', 'Pelvis'),
             ('Spine_1', 'Spine1'), ('Spine_2', 'Spine2')]
    for side in ('L', 'R'):
        for donor, source in (('Arm_1', 'UpperArm'), ('Arm_2', 'Forearm'), ('Wrist', 'Hand'),
                              ('Leg_1', 'Thigh'), ('Leg_2', 'Calf'), ('Ankle', 'Foot'), ('Toe', 'Toe0')):
            pairs.append((f'{donor}_{side}', f'{side}_{source}'))
    pairs.append(('Weapon_R', 'R_Wand'))
    for donor, source in pairs:
        parent = pose.rig.parent[donor]
        q, p = original.world(source, 0)
        r, t = original.world(donor, 0)
        rotation, offset = mul(inv(q), r), rotate(inv(q), sub(t, p))
        rows = pose.edit(donor)
        previous = [row[0] for row in rows[:3]]
        for i in range(pose.steps + 1):
            q, p = pose.world(source, i)
            base, origin = pose.world(parent, i)
            previous = euler(mul(inv(base), mul(q, rotation)), previous)
            local = rotate(inv(base), sub(add(p, rotate(q, offset)), origin))
            for row, value in zip(rows, (*previous, *local)):
                row[i] = value


def cut(name, pose, crouch, clip):
    if name == 'Die':
        pose.retime([(0, 0), (36, 26), (62, 42), (76, 52), (84, 59), (96, 76), (100, 76)])
    elif name == 'Step_B':
        pose.retime([(0, 0), (7, 7), (14, 16), (24, 26), (35, 39), (39, 39)])
        for bone in ('Pelvis', 'Spine'):
            y = pose.edit(bone)[4]
            for i in range(14, 71):
                y[i] -= .18 * math.sin(math.pi*(i-14)/56)**2
    elif name == 'Step_B_Ed':
        pose.retime([(0, 0), (5, 3), (12, 10), (18, 18)])
    elif name == 'Attack_Jump':
        pose.retime([(0, 0), (3, 3), (6, 3.08), (10, 3.6), (15, 5.5), (19, 9), (24, 24)])
        for bone in ('Pelvis', 'Spine'):
            y = pose.edit(bone)[4]
            for i in range(15):
                y[i] -= .11 * ease(i/6) * ease((14-i)/4)
        plant(pose, 0, 6, 11, 3)
    elif name == 'MargitStaff3029':
        pose.retime([(52, 52), (54, 54), (57, 54.5), (62, 56), (68, 57), (79, 79)])
        plant(pose, 52, 57, 60, 54)
    elif name == 'MargitSettleRise':
        blend_rise(pose, crouch)
    if pose.changed:
        align_anchors(pose, Pose(pose.rig, pose.data, clip))
    cloth(pose)


def write_bank(data, rig):
    """Keep the dictionary and clip indices. Repack BFRES 10 arrays and fixups."""
    pool = u16(data, 22)
    end = pool + u32(data, 216)
    out = bytearray(data[:end])
    refs = [32, 88, 96, 208, u32(data, 96) + 16]
    names = {}
    for name in rig.cloth:
        raw = name.encode('ascii')
        names[name] = len(out)
        out.extend(struct.pack('<H', len(raw)) + raw + bytes(2 - len(raw) % 2))
    put(out, pool + 16, u32(data, pool + 16) + len(names))
    put(out, 216, len(out) - pool)

    def allocate(size):
        start = (len(out) + 7) & ~7
        out.extend(bytes(start + size - len(out)))
        return start

    def pointer(field, target):
        put(out, field, target)
        refs.append(field)

    crouch = None
    original = memoryview(data)
    for index, (name, clip) in enumerate(clips(data)):
        pose = Pose(rig, data, clip)
        cut(name, pose, crouch, clip)
        if name == 'MargitSettleCrouch':
            crouch = pose
        refs.extend((u32(data, 96) + 32 + index*16, clip + 8, clip + 16))
        count = len(pose.records) + len(names)
        samples = pose.steps + 1
        bind = allocate(2 * count)
        bones = allocate(56 * count)
        times = allocate(2 * samples)
        pointer(clip + 32, bind)
        pointer(clip + 40, bones)
        out[bind:bind + 2*count] = b'\xff' * (2*count)
        struct.pack_into(f'<{samples}H', out, times, *range(0, 16*samples, 16))
        curves = 0
        for j, bone in enumerate((*pose.records, *names)):
            track = bones + 56*j
            old = pose.records.get(bone)
            pointer(track, u32(data, old) if old is not None else names[bone])
            base = allocate(40)
            pointer(track + 16, base)
            changed = bone in pose.changed
            channels = dict(pose.curves(bone))
            if changed:
                rows = pose.track(bone)
                for c, row in enumerate(rows):
                    if c not in channels and max(row) - min(row) > 1e-7:
                        channels[c] = None
                struct.pack_into('<10f', out, base, 1, 1, 1, *(r[0] for r in rows[:3]),
                                 1, *(r[0] for r in rows[3:]))
            else:
                before = u32(data, old + 16)
                out[base:base+40] = original[before:before+40]
            flags = 0x03000038
            struct.pack_into('<4BI', out, track + 44, 3, 6, len(channels), 7, curves)
            if channels:
                table = allocate(48 * len(channels))
                pointer(track + 8, table)
            for k, c in enumerate(sorted(channels)):
                flags |= 1 << ((9 if c < 3 else 10) + c)
                h = table + 48*k
                keys = allocate(samples * 8)
                pointer(h, times)
                pointer(h + 8, keys)
                struct.pack_into('<HHI4xf', out, h+16, 0x4001, samples, CHANNELS[c], pose.steps / 2)
                if changed:
                    row = rows[c]
                    for i, value in enumerate(row):
                        left, right = max(0, i-1), min(samples-1, i+1)
                        slope = 2*(row[right]-row[left])/(right-left)
                        if pose.loop and (bone in names or '_Wing' in bone) and i in (0, samples-1):
                            slope = row[1] - row[-2]
                        struct.pack_into('<ff', out, keys + i*8, value, slope)
                else:
                    before = u32(data, channels[c] + 8)
                    out[keys:keys+8*samples] = original[before:before+8*samples]
            put(out, track + 40, flags)
            curves += len(channels)
        struct.pack_into('<IIH', out, clip + 68, curves, 16 * curves * samples, count)

    table = allocate(160 + 8*len(refs))
    put(out, 24, table)
    put(out, 28, len(out))
    put(out, pool + 8, table - pool)
    struct.pack_into('<4sII', out, table, b'_RLT', table, 6)
    put(out, table + 28, table)
    put(out, table + 36, len(refs))
    for i in range(1, 6):
        put(out, table + 24 + 24*i, table)
        put(out, table + 32 + 24*i, len(refs))
    for i, field in enumerate(sorted(refs)):
        struct.pack_into('<IHB', out, table + 160 + 8*i, field, 1, 1)
    return out


def build(source, destination):
    source = Path(os.path.abspath(source))
    destination = Path(os.path.abspath(destination))
    if destination.exists() or destination.is_symlink() or destination.resolve() != destination:
        raise ValueError('Choose a new, non-redirected overlay directory.')
    if source.resolve() != source or destination.is_relative_to(source):
        raise ValueError('Keep the original overlay and the output separate.')
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.motion-', dir=destination.parent) as temp:
        stage = install.extract(source, Path(temp))
        upgrade(stage / 'romfs')
        stage.rename(destination)


def upgrade(root):
    """Validate the staged copies, not mutable files in the source directory."""
    for name, expected in ORIGINAL.items():
        path = root / name
        if not path.is_file() or path.resolve() != path:
            raise ValueError(f'Missing or redirected motion input: {path}')
        with path.open('rb') as stream:
            if hashlib.file_digest(stream, 'sha256').hexdigest() != expected:
                raise ValueError(f'Unsupported motion input: {path}. Use the original pre-motion overlay.')
    body = bytearray(zstd.decompress((root / MODEL).read_bytes()))
    hem(body)
    rig = Rig(body)
    (root / MODEL).write_bytes(zstd.compress(body, level=3))
    for name in (*BANKS, PACK):
        path = root / name
        data = zstd.decompress(path.read_bytes())
        if name == PACK:
            updated = bytearray(data)
            tune_pack(updated)
        else:
            updated = write_bank(data, rig)
        path.write_bytes(zstd.compress(updated, level=3))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--authorized', required=True, action='store_true',
                        help='Confirm this is your authorized private conversion.')
    parser.add_argument('source', type=Path)
    parser.add_argument('destination', type=Path)
    args = parser.parse_args()
    try:
        build(args.source, args.destination)
    except (ValueError, OSError) as error:
        parser.error(str(error))
    print(f'Private overlay written: {args.destination}')
