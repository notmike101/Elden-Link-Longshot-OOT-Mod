import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { distance, margitCenter, margitRadius } from '../encounter/src/duel.ts';
import { actors, api, loadEntry, p } from './entry-host.mjs';

const terrain = api['longshot/world'].ray;

/**
 * Leave the horizontal pursuit sweep clear above the fixture floor.
 *
 * @param {Point} from - Probe origin.
 * @param {Point} to - Probe endpoint.
 * @returns {Promise<object>} Floor contact or a clear lane.
 */
api['longshot/world'].ray = (from, to) => from.y === to.y ? Promise.resolve({ hit: false }) : terrain(from);

await loadEntry('../encounter/src/margit-controller.ts');
const { createStaffController } = await import('../encounter/src/margit-controller.ts');

/** @typedef {import("../encounter/src/duel.ts").Point} Point */

/**
 * Record controller movement corrections for a boss with a heading, draining the footing
 * probe between frames. The fixture floor sits at the host fallback height, so the test
 * positions use p.y to keep the lane probe's floor check honest.
 *
 * @param {import("node:test").TestContext} t - Mock and cleanup scope.
 * @param {number} yaw - Initial body heading in degrees.
 * @returns {(name: string, position: Point, target: Point, behaviour?: string, dt?: number) => Promise<Point>} Frame step returning the corrected position.
 */
function movement(t, yaw) {
    const controller = createStaffController({ stage: 'Active', phase: 1 }, undefined, () => {
    });
    const boss = { key: 'K', actor: {}, frame: 0, onGround: true, rotation: { yaw, pitch: 0, roll: 0 } };
    const slot = { rate: 1 };
    let next;

    t.mock.method(actors, 'animation', () => [slot]);
    t.mock.method(actors, 'setPosition', (actor, point, options) => {
        assert.equal(actor, boss.actor);
        assert.ok(!options?.exact);
        assert.equal(point.y, boss.position.y);
        next = point;

        return true;
    });
    t.after(() => controller.clear());

    return async (name, position, target, behaviour, dt = 1 / 60) => {
        boss.behaviour = behaviour;
        slot.name = name;
        boss.frame++;
        boss.position = position;
        next = position;
        controller.update(boss, target, dt);
        // Let the footing lane probe resolve before the next frame, as the game loop would.
        await setImmediate();

        return next;
    };
}

/**
 * Place a point near the eastern boundary at the fixture floor height.
 *
 * @param {number} room - Metres inside the ring, negative outside.
 * @returns {Point} Position on the east-west axis.
 */
const east = (room) => ({ ...margitCenter, y: p.y, x: margitCenter.x + margitRadius - room });

test('an unpressured phase-one Walk closes a clear lane to staff range without flanking', async (t) => {
    const step = movement(t, 90);
    const target = east(8);
    let position = east(11.6);

    for (let frame = 0; frame < 44; frame++) {
        const next = await step('Walk', position, target, undefined, 1 / 30);

        assert.equal(next.z, position.z, 'a clear approach should not start a lateral dodge');
        assert.ok(next.x >= position.x && next.x - position.x <= 0.051, 'keep the walking stride');
        position = next;
    }

    const gap = distance(position, target);

    assert.ok(gap >= 2.5 && gap < 2.55, `expected to stop at staff range, got ${gap} m`);
});

test('pursuit reports a refused stride outside dev mode without flooding the log', async (t) => {
    const warn = t.mock.method(api['longshot/log'].default, 'warn');
    const info = t.mock.method(api['longshot/log'].default, 'info');
    const step = movement(t, 90);
    const start = east(12);
    const target = east(8);

    t.mock.method(actors, 'setPosition', () => false);

    for (let frame = 0; frame < 24; frame++) {
        await step('Walk', start, target);
    }

    const refusals = warn.mock.calls.filter((call) => call.arguments[0] === 'Margit movement refused');

    assert.equal(refusals.length, 1);
    const [, key, frame, attempted] = refusals[0].arguments;

    assert.equal(key, 'K');
    assert.ok(frame > 0 && attempted.x > start.x);
    const samples = info.mock.calls.filter((call) => call.arguments[0] === 'DIAG pursuit');

    assert.ok(samples.some((call) => call.arguments[3] === 'step'));
    assert.ok(samples.length <= 3);
});

test('a wide pivot steps along its heading instead of gliding toward Link', async (t) => {
    const step = movement(t, 270);
    /* Boss six metres inside the eastern rim facing due west, Link due east: the pivot must
       carry the body along the rotating heading, so the opening steps move away from Link. */
    const start = east(6);
    const target = east(-0.5);
    let position = start;

    for (let frame = 0; frame < 10; frame++) {
        position = await step('QuickTurn', position, target);
    }

    assert.ok(position.x < start.x - 0.04,
        `the opening steps must follow the facing away from Link, moved ${start.x - position.x} m outward`);
    // Ride the whole 40-frame carrier: the body must keep stepping through the arc.
    let path = 0;

    for (let frame = 0; frame < 72; frame++) {
        const next = await step('QuickTurn', position, target);

        path += distance(position, next);
        position = next;
    }

    assert.ok(path > 2, `the pivot must step through the turn, path was ${path} m`);
    assert.ok(distance(position, margitCenter) <= margitRadius, 'the pivot must stay inside the ring');
});

for (const [name, frames] of [['Turn', 35], ['QuickTurn', 40]]) {
    test(`${name} cannot keep stepping along the final bearing after its curve ends`, async (t) => {
        const step = movement(t, 270);
        const start = east(8);
        const target = east(0);
        let position = start;

        for (let frame = 0; frame < 2 * frames; frame++) {
            position = await step(name, position, target);
        }

        assert.ok(distance(position, start) > 0.5);
        const end = position;

        for (let frame = 0; frame < 95; frame++) {
            position = await step(name, position, target);
        }

        assert.deepEqual(position, end);
    });
}

test('a close reversal keeps its in-place half-second turn', async (t) => {
    const step = movement(t, 0);
    // Two and a half metres apart: the melee band reverses at 480 deg/s without a step lane.
    const start = east(3);
    const target = east(0.5);
    let position = start;

    for (let frame = 0; frame < 20; frame++) {
        position = await step('Turn', position, target);
    }

    assert.ok(distance(position, start) < 0.001, 'a close reversal must not add a step lane');
});

test('a rim excursion returns during a wide turn instead of stepping through it', async (t) => {
    const step = movement(t, 90);
    /* Half a metre past the rim facing due east (outward): containment must win, the pivot
       lane must not add an outward step on top of the recovery. */
    const start = east(-0.5);
    const target = east(8);
    const next = await step('QuickTurn', start, target);

    assert.ok(next.x < start.x, 'the recovery must pull toward the centre');
    assert.equal(next.z, start.z, 'the pivot may not trade radius for angle during recovery');
});

test('a native jump or retreat takes the root even before a stale turn slot clears', async (t) => {
    const step = movement(t, 270);
    const start = east(8);
    const target = east(1);

    for (const behaviour of ['JumpAttack', 'BackStep']) {
        await step('Walk', start, target);
        await step('QuickTurn', start, target);

        for (let frame = 0; frame < 5; ++frame) {
            assert.deepEqual(await step('QuickTurn', start, target, behaviour), start);
        }
    }
});
