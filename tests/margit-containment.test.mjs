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
 * @returns {(name: string, position: Point, target: Point, onGround?: boolean, dt?: number, velocity?: Point, behaviour?: string) => Point} Frame step.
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

        if (!boss.velocity || boss.onGround) {
            assert.equal(point.y, boss.position.y);
        }

        assert.equal(next, boss.position, 'only one owner may move the root in an update');
        next = point;

        return true;
    });
    t.after(() => controller.clear());

    return (name, position, target, onGround = true, dt = 1 / 60, velocity = null, behaviour = name) => {
        slot.name = name;
        boss.frame++;
        boss.position = position;
        boss.velocity = velocity;
        boss.behaviour = behaviour;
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

test('a delayed rim brake keeps the native backstep arc and sideways travel without an inward sawtooth', (t) => {
    const step = movement(t);
    const queued = [];
    let position = east(3.75);
    let vertical = 6.65;
    let height = position.y;

    for (let frame = 0; frame < 41; ++frame) {
        const landed = frame >= 27;
        const speed = 17.35 * 0.7 ** Math.max(0, frame - 28);
        const velocity = { x: speed, y: landed ? 0 : vertical, z: 1 };
        const request = step(landed ? 'BackStep_Ed' : 'BackStep', position, east(8), landed, 1 / 60, velocity);

        queued.push(request === position ? undefined : request);
        // Two more snapshots can arrive before the controller consumes the goal and integrates.
        const root = queued.length > 2 ? queued.shift() ?? position : position;

        vertical -= 29 / 60;
        height += vertical / 60;
        const next = { x: root.x + speed / 60, y: landed ? height : root.y + vertical / 60, z: root.z + 1 / 60 };

        assert.ok(distance(next, margitCenter) < margitRadius, `outside on frame ${frame}`);
        assert.ok(next.x >= position.x - 0.01, `reversed on frame ${frame}`);
        assert.ok(Math.abs(next.z - position.z - 1 / 60) < 0.01, `lost tangent on frame ${frame}`);
        assert.ok(Math.abs(next.y - height) < 0.001, `lost arc on frame ${frame}`);
        position = next;
    }

    assert.ok(position.x > east(1).x, 'do not suppress the retreat');
});

test('a safe native backstep exit, an inward landing and a paused flight need no position writes', (t) => {
    const step = movement(t);
    const point = east(0.8);

    assert.equal(step('BackStep_Ed', point, east(8), true, 1 / 60, { x: 8, y: 0, z: 0 }), point);
    assert.equal(step('BackStep', point, east(8), false, 1 / 60, { x: -11, y: -3, z: 1 }), point);
    assert.equal(step('BackStep', point, east(8), false, 0, { x: 17, y: 1, z: 0 }), point);
});

test('a sustained outward Strafe follows the rim with delayed snapshots and releases its rate on exit', (t) => {
    const step = movement(t);
    const rates = t.mock.method(actors, 'setAnimRate', () => true);
    const clear = t.mock.method(actors, 'clearAnimRate', () => true);
    const queue = [];
    const velocity = { x: 2.96, y: 0, z: 0.48 };
    const target = east(4.5);
    let position = east(1.8);

    for (let frame = 0; frame < 90; ++frame) {
        const request = step('Walk', position, target, true, 1 / 60, velocity, 'Strafe');

        queue.push(request === position ? undefined : request);
        const root = queue.length > 2 ? queue.shift() ?? position : position;
        const next = { x: root.x + velocity.x / 60, y: root.y, z: root.z + velocity.z / 60 };

        assert.ok(next.x > position.x - 0.005, `stale strafe reversal at ${frame}`);
        assert.ok(next.z > position.z + 0.004, `lost the tangent at ${frame}`);
        assert.ok(distance(next, margitCenter) < margitRadius - 1.4);
        position = next;
    }

    const pace = rates.mock.calls.at(-1)?.arguments[2];

    assert.ok(pace > 0 && pace < 0.3, `expected a shorter step, not a freeze or full gait: ${pace}`);
    assert.equal(clear.mock.callCount(), 0);
    const inward = { ...velocity, x: -2.96 };

    assert.equal(step('Walk', position, target, true, 1 / 60, inward, 'Strafe'), position);
    assert.equal(clear.mock.callCount(), 1);
    assert.equal(step('WeaponAttack', position, target, true, 1 / 60, velocity, 'BasicAttack'), position);
});

for (const exit of ['WeaponAttack', 'Z_MargitStaff3006', 'JumpAttack_St', 'BackStep', 'Run']) {
    test(`a rim Strafe never holds its rate on ${exit}`, (t) => {
        const step = movement(t);
        const clear = t.mock.method(actors, 'clearAnimRate', () => true);
        const velocity = { x: 3, y: 0, z: 0 };

        t.mock.method(actors, 'setAnimRate', () => true);

        for (let tick = 0; tick < 8; tick++) {
            step('Walk', east(1.5), east(4.5), true, 1 / 60, velocity, 'Strafe');
        }

        assert.equal(clear.mock.callCount(), 0);
        step(exit, east(1.5), east(4.5));
        assert.equal(clear.mock.callCount(), 1);
    });
}
