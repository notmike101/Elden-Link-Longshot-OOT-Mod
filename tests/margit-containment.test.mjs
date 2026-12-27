import assert from 'node:assert/strict';
import test from 'node:test';
import { distance, margitCenter, margitRadius } from '../encounter/src/duel.ts';
import { actors, loadEntry } from './entry-host.mjs';

await loadEntry('../encounter/src/margit-controller.ts');
const { createStaffController } = await import('../encounter/src/margit-controller.ts');

/** @typedef {import("../encounter/src/duel.ts").Point} Point */

/**
 * Record controller movement corrections without moving a live actor.
 *
 * @param {import("node:test").TestContext} t - Mock and cleanup scope.
 * @returns {(name: string, position: Point, target: Point, onGround?: boolean, dt?: number) => Point} Frame step returning the corrected position.
 */
function movement(t) {
    const controller = createStaffController({ stage: 'Active', phase: 1 }, undefined, () => {
    });
    const boss = { key: 'K', actor: {}, frame: 0 };
    const slot = { rate: 1 };
    let next;

    t.mock.method(actors, 'animation', () => [slot]);
    t.mock.method(actors, 'setPosition', (actor, point, options) => {
        assert.equal(actor, boss.actor);
        assert.ok(!options?.exact);
        assert.equal(point.y, boss.position.y);
        assert.equal(next, boss.position, 'only one owner may move the root in an update');
        next = point;

        return true;
    });
    t.after(() => controller.clear());

    return (name, position, target, onGround = true, dt = 1 / 60) => {
        slot.name = name;
        boss.frame++;
        boss.position = position;
        next = position;
        boss.onGround = onGround;
        controller.update(boss, target, dt);

        return next;
    };
}

/**
 * Place a point near the eastern boundary.
 *
 * @param {number} room - Metres inside the ring, negative outside.
 * @returns {Point} Position on the east-west axis.
 */
const east = (room) => ({ ...margitCenter, x: margitCenter.x + margitRadius - room });

test('an excursion outside the ring returns at the recovery stride, not the approach stride', (t) => {
    const step = movement(t);
    const position = east(-1);
    const next = step('Wait', position, margitCenter);
    const pulled = distance(next, position);

    assert.ok(next.x < position.x, 'the correction must pull toward the centre');
    assert.ok(pulled * 60 > 4, `expected the 5 m/s recovery stride, measured ${pulled * 60} m/s`);
    assert.ok(pulled * 60 < 5.5, 'one update must stay under the 1/30 s teleport guard');
});

test('a close Link outside the ring never turns recovery into an orbit', (t) => {
    const step = movement(t);
    // Both fighters slide out together: Margit past the ring, Link 1.1 m inside her.
    const position = east(-0.5);
    const next = step('Wait', position, east(0.6));

    assert.equal(next.z, position.z, 'flanking may not trade radius for angle outside the ring');
    assert.ok(next.x < position.x);
});

test('a knockback chain at the rim re-centres between blows instead of stacking outside', (t) => {
    const step = movement(t);
    const target = east(0.5);
    let position = east(-1);

    // Six blows, one every half second: each slide carries Margit 1.2 m further out.
    for (let blow = 0; blow < 6; blow++) {
        for (let frame = 0; frame < 30; frame++) {
            position = step('BigDamageBack', position, target, false, 1 / 60);
        }

        assert.ok(distance(position, margitCenter) <= margitRadius,
            `recovery must re-enter the disk between blows, stuck at ${distance(position, margitCenter)} m`);
        position = { ...position, x: position.x + 1.2 };
    }
});

test('inside the ring the rim press and a committed strike stay untouched', (t) => {
    const step = movement(t);

    // The containment change must not slow the approach or drag a planted strike inward.
    assert.deepEqual(step('Run', east(3), east(0.2)), east(3));
    assert.deepEqual(step('WeaponAttack', east(0.2), east(3)), east(0.2));
});

test('outward leap braking is radial and does not drag the landing toward a dodging player', (t) => {
    const step = movement(t);

    for (const name of ['JumpAttack_Lp', 'Z_MargitStaff3029', 'Z_MargitHammer3026', 'Z_MargitHammer3027']) {
        step(name, east(2), margitCenter, false);
        const origin = east(1);
        const next = step(name, origin, { ...margitCenter, z: margitCenter.z + 6 }, false);

        assert.ok(next.x < origin.x && next.x >= origin.x - 0.32);
        assert.equal(next.z, origin.z);
        assert.equal(next.y, origin.y);
    }
});
