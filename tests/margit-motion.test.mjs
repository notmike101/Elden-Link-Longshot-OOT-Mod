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
