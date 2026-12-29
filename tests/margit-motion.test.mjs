import assert from 'node:assert/strict';
import test from 'node:test';
import { bearing } from '../encounter/src/duel.ts';
import { Locomotion, motionPlan, rootAt, rootYaw } from '../encounter/src/margit-motion.ts';

const origin = { x: -90, y: 146, z: 74 };

/**
 * Signed heading error in degrees, wrapped to (-180, 180].
 *
 * @param {number} facing - Target bearing in degrees.
 * @param {number} yaw - Current heading in degrees.
 * @returns {number} Remaining rotation.
 */
const remaining = (facing, yaw) => ((facing - yaw) % 360 + 540) % 360 - 180;

test('a close-range reversal completes inside the half-second window', () => {
    const motion = new Locomotion();
    const left = { x: -92, y: 146, z: 72 };
    const facing = bearing(origin, left);
    let yaw = 175;
    let elapsed = 0;

    while (Math.abs(remaining(facing, yaw)) > 0.5 && elapsed < 2) {
        yaw = motion.turn(yaw, origin, left, 'QuickTurn', 1 / 60) ?? yaw;
        elapsed += 1 / 60;
    }

    // One settled sample: with no rotation left the pivot is no longer planted.
    motion.turn(yaw, origin, left, 'QuickTurn', 1 / 60);
    assert.ok(elapsed <= 0.5, `the reversal took ${elapsed.toFixed(3)} s`);
    assert.equal(motion.planted, false, 'a completed pivot is no longer planted');
});

for (const hz of [30, 60]) {
    test(`close reversals accelerate, brake and finish across the yaw seam at ${hz} Hz`, () => {
        for (const side of [-1, 1]) {
            for (const inset of [0, 0.01]) {
                const motion = new Locomotion();
                const mark = { ...origin, x: origin.x - side * 2, z: origin.z - inset };
                const facing = bearing(origin, mark);
                const start = side * 90;
                const direction = Math.sign(remaining(facing, start));
                const steps = [];
                let yaw = start;

                for (let frame = 0; frame < hz / 2; frame++) {
                    // Feed the old snapshot to catch a pivot that restarts instead of integrating.
                    const next = motion.turn(start, origin, mark, 'QuickTurn', 1 / hz);
                    const step = direction * (next - yaw);

                    assert.ok(step >= -1e-8 && step <= 480 / hz + 1e-8);
                    assert.ok(step <= Math.abs(remaining(facing, yaw)) + 1e-8);
                    assert.equal(motion.stepping, false);

                    if (step > 1e-8) {
                        steps.push(step);
                    }

                    yaw = next;
                }

                assert.ok(steps[0] < steps[1] && steps[1] < steps[2], 'ease off the plant');
                assert.ok(steps.at(-1) < steps.at(-2) && steps.at(-2) < steps.at(-3), 'brake before alignment');
                assert.ok(Math.abs(remaining(facing, yaw)) < 1e-8);
                motion.turn(yaw, origin, mark, 'QuickTurn', 1 / hz);
                assert.equal(motion.planted, false);
            }
        }
    });
}

test('a close plant keeps its direction when the target crosses directly behind it', () => {
    for (const side of [-1, 1]) {
        const motion = new Locomotion();
        const target = { ...origin, x: origin.x + side * 0.01, z: origin.z - 4 };
        let yaw = motion.turn(0, origin, target, 'QuickTurn', 1 / 60);

        target.x = origin.x - side * 0.2;

        for (let frame = 1; frame < 30; frame++) {
            const next = motion.turn(0, origin, target, 'QuickTurn', 1 / 60);
            const step = side * (next - yaw);

            assert.ok(step >= 0 && step <= 8);
            yaw = next;
        }

        assert.ok(Math.abs(remaining(bearing(origin, target), yaw)) < 1e-8);
    }
});

test('a long update cannot skip a close plant or carry turn speed across an interruption', () => {
    const target = { ...origin, z: origin.z - 2 };

    for (const exit of ['Wait', 'WeaponAttack', 'reset', 'pause']) {
        const motion = new Locomotion();
        const first = motion.turn(0, origin, target, 'Turn', 1 / 60);
        let yaw = first;

        for (let i = 0; i < 5; i++) {
            yaw = motion.turn(yaw, origin, target, 'Turn', 1 / 60);
        }

        const next = motion.turn(yaw, origin, target, 'Turn', 1);

        assert.ok(Math.abs(next - yaw) <= 16);

        if (exit === 'reset') {
            motion.endTurn();
        } else {
            assert.equal(motion.turn(next, origin, target, exit === 'pause' ? 'Turn' : exit,
                exit === 'pause' ? 0 : 1 / 60), undefined);
        }

        assert.equal(motion.planted, false);
        assert.equal(motion.turn(0, origin, target, 'Turn', 1 / 60), first);
    }
});

test('a close turn stops on a nearby bearing without overshoot or residual spin', () => {
    const motion = new Locomotion();
    const target = { ...origin, z: origin.z + 2 };

    for (const yaw of [-0.25, 0.25]) {
        motion.endTurn();
        assert.equal(motion.turn(yaw, origin, target, 'Turn', 1 / 60), 0);
        assert.equal(motion.turn(yaw, origin, target, 'Turn', 1 / 60), 0);
        assert.equal(motion.planted, false);
    }
});

test('a far turn still trails the authored carrier instead of snapping', () => {
    const motion = new Locomotion();
    const far = { x: -90, y: 146, z: 62 };
    const facing = bearing(origin, far);
    let yaw = ((facing + 180) % 360 + 540) % 360 - 180;
    let elapsed = 0;

    for (let i = 0; i < 30; i++) {
        yaw = motion.turn(yaw, origin, far, 'QuickTurn', 1 / 60) ?? yaw;
        elapsed += 1 / 60;
    }

    assert.ok(Math.abs(remaining(facing, yaw)) > 30, 'a far reversal must not snap inside the close window');

    while (Math.abs(remaining(facing, yaw)) > 0.5 && elapsed < 2.5) {
        yaw = motion.turn(yaw, origin, far, 'QuickTurn', 1 / 60) ?? yaw;
        elapsed += 1 / 60;
    }

    assert.ok(elapsed < 2.5, 'the far turn must still complete');
});

test('a shallow strafe correction after recoil does not force a half turn', () => {
    const motion = new Locomotion();
    const mark = { ...origin, x: origin.x + 2, z: origin.z + 5 };
    const facing = bearing(origin, mark);
    let yaw = 0;

    for (let i = 0; i < 90; i++) {
        const next = motion.turn(yaw, origin, mark, 'QuickTurn', 1 / 60);

        assert.ok(next >= yaw && next <= facing + 0.01, `overshot ${facing} with ${next}`);
        yaw = next;
    }

    assert.ok(Math.abs(yaw - facing) < 0.01);
});

for (const [name, degrees, cancel, duration] of [['Turn', 90, 18, 35], ['QuickTurn', 180, 26, 40]]) {
    test(`${name} holds its direction across the rear seam and stops on the last step`, () => {
        for (const side of [-1, 1]) {
            const motion = new Locomotion();
            const target = { ...origin, z: 64, x: origin.x + side };
            let previous = 0;

            for (let frame = 0; frame <= duration + 1; frame += 0.5) {
                const yaw = side * motion.turn(0, origin, target, name, 1 / 60);

                assert.ok(yaw >= previous && yaw <= degrees && yaw - previous < 5);
                assert.equal(motion.planted, frame < cancel);
                assert.equal(motion.stepping, frame < duration);
                target.x = origin.x - side;
                previous = yaw;
            }

            assert.equal(previous, degrees);
        }
    });
}

test('the planted sweep winds back once, crosses at contact and stops without wrapping', () => {
    assert.equal(rootYaw(-1), 0);
    assert.ok(rootYaw(25) < -105 && rootYaw(35) > 30);
    assert.ok(rootYaw(49) > 150);
    assert.equal(rootYaw(100), rootYaw(49));

    for (let frame = 1; frame <= 49; frame++) {
        const step = rootYaw(frame) - rootYaw(frame - 1);

        assert.ok(Math.abs(step) < 21 && (frame <= 20 ? step <= 0 : step >= 0));
    }
});

for (const [action, start, touch, impact, reach, side, height] of [
    [3_026, 85, 128, 129, 3.9, 0.95, 5.5],
    [3_027, 15, 55, 58, 3.9, 0.95, 6.5],
    [3_029, 15, 55, 55, 3.29, 0.004, 3],
]) {
    test(`${action} stays on the locked lane, then plants through a skipped descent`, () => {
        const mark = { ...origin, z: 82 };
        const move = motionPlan(action, start, origin, mark, 0);
        const floor = origin.y - 0.5;
        const landing = { x: origin.x + side, y: floor, z: mark.z - reach };

        mark.x += 6;
        assert.deepEqual(rootAt(move, start - 1, floor), origin);
        let previous = origin;
        let peak = 0;
        let descending = false;

        for (let frame = start; frame <= touch; frame += 0.5) {
            const point = rootAt(move, frame, origin.y);
            const lift = point.y - origin.y;

            assert.ok(point.x >= previous.x && point.z >= previous.z && point.z <= landing.z);
            assert.ok(lift >= 0 && lift <= height && Math.abs(point.y - previous.y) < 0.6);
            descending ||= point.y < previous.y;

            if (descending) {
                assert.ok(point.y <= previous.y);
            }

            peak = Math.max(peak, lift);
            previous = point;
        }

        assert.equal(peak, height);
        assert.deepEqual(rootAt(move, touch, floor), landing);
        assert.deepEqual(rootAt(move, impact + 2, floor), landing);
    });
}

for (const [action, start, end, range, travel] of [
    [3_016, 13, 24, 5.25, 1.5],
    [3_022, 6, 33, 7, 4],
    [3_009, 28, 46, 2.9, -3],
    [3_017, 0, 18, 3.2, -2.6],
]) {
    test(`${action} pushes off and plants softly without changing its locked ground lane`, () => {
        for (const first of [start, end - 4, end - 1, end]) {
            const mark = { ...origin, x: origin.x + range };
            const move = motionPlan(action, first, origin, mark, 90);
            const span = end - first;
            const reach = Math.sign(travel) * Math.min(Math.abs(travel), span * 0.35);
            const floor = origin.y - 0.25;
            const stop = { ...origin, x: origin.x + reach, y: floor };

            mark.z += 8;
            assert.deepEqual(rootAt(move, first - 1, origin.y), origin);
            assert.deepEqual(rootAt(move, first, origin.y), origin);
            assert.deepEqual(rootAt(move, end, floor), stop);
            assert.deepEqual(rootAt(move, end + 2, floor), stop);

            for (let frame = first + 1; frame <= end; frame++) {
                const point = rootAt(move, frame, floor);
                const step = Math.sign(travel) * (point.x - rootAt(move, frame - 1, floor).x);

                assert.ok(step > 0 && step <= 0.6);
                assert.equal(point.y, floor);
                assert.equal(point.z, origin.z);
                assert.deepEqual(rootAt(move, frame, floor), point, 'a stalled clock must not slide');
            }

            if (!span) {
                continue;
            }

            // At either plant a 1% interval should cover less than 0.002% of the lane.
            const tick = span / 100;
            const firstStep = (rootAt(move, first + tick, floor).x - origin.x) / reach;
            const lastStep = (stop.x - rootAt(move, end - tick, floor).x) / reach;

            assert.ok(firstStep > 0 && firstStep < 0.000_02);
            assert.ok(lastStep > 0 && lastStep < 0.000_02);

            for (const join of [first + span / 3, end - span / 3]) {
                const before = rootAt(move, join - tick, floor).x;
                const at = rootAt(move, join, floor).x;
                const after = rootAt(move, join + tick, floor).x;

                assert.ok(Math.abs((at - before) / reach - 0.015) < 0.000_02);
                assert.ok(Math.abs((after - at) / reach - 0.015) < 0.000_02);
            }
        }
    });
}

test('the linked cane advances only on its frozen line and stops before the swing', () => {
    const from = { ...origin };
    const target = { ...origin, z: 79.25 };
    const plan = motionPlan(3_016, 13, from, target, 0);

    target.x += 5;
    from.z += 1;
    assert.deepEqual(rootAt(plan, 12, 146), origin);
    assert.equal(rootAt(plan, 13, 146).z, 74);
    const end = rootAt(plan, 24, 146.1);

    assert.deepEqual(end, { x: -90, y: 146.1, z: 75.5 });
    assert.deepEqual(rootAt(plan, 30, 146.1), end);
    const late = motionPlan(3_016, 23, origin, target, 0);

    assert.ok(rootAt(late, 24, 146).z - origin.z < 0.6);
    const near = motionPlan(3_016, 13, origin, { ...origin, z: 76 }, 0);

    assert.deepEqual(rootAt(near, 24, 146), origin);
});
