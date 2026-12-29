import assert from 'node:assert/strict';
import test from 'node:test';
import { distance, margitCenter, margitRadius, margitReserve } from '../encounter/src/duel.ts';
import { spectral, qualified } from '../encounter/src/margit-moves.ts';
import { actors, loadEntry } from './entry-host.mjs';

await loadEntry('../encounter/src/margit-controller.ts');
const { createStaffController } = await import('../encounter/src/margit-controller.ts');
const { StaffCombat } = await import('../encounter/src/margit-combat.ts');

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
 * @returns {import("../encounter/src/duel.ts").Point} Position on the east-west axis.
 */
const east = (room) => ({ ...margitCenter, x: margitCenter.x + margitRadius - room });

test('airborne BackStep and its sliding exit stay inside even with continued native travel', (t) => {
    const step = movement(t);
    let position = east(3);

    // Up to 4.41 m in BackStep plus 0.96 m on exit. Apply native movement AFTER each correction.
    for (let i = 0; i < 21; i++) {
        const next = step(i < 15 ? 'BackStep' : 'BackStep_Ed', position, east(6), false);

        assert.ok(distance(next, position) <= 0.33);
        position = { ...next, x: next.x + (i < 15 ? 0.29 : 0.16) };
        assert.ok(distance(position, margitCenter) < margitRadius, `escaped at update ${i}`);
    }

    assert.ok(position.x > east(3).x, 'shorten the retreat, don\'t cancel it');
});

test('relocations brake at the rim without tracking Link or dragging a planted strike', (t) => {
    const step = movement(t);

    for (const name of ['JumpAttack_Lp', 'Z_MargitHammer3026', 'Z_MargitHammer3027', 'Z_MargitKnife3009']) {
        const pos = east(0.6);

        step(name, east(0.75), margitCenter, false);
        const next = step(name, pos, { ...east(0.5), z: pos.z + 3 }, false);

        assert.ok(next.x < pos.x, name);
        assert.equal(next.z, pos.z);
        assert.deepEqual(step(name, east(7), margitCenter, false), east(7));
    }

    for (const name of ['WeaponAttack', 'WeaponTripleAttackChance', 'JumpAttack', 'Repel', 'BigDamageBack',
        'Wait', 'QuickTurn', 'Brake_L', 'Brake_R']) {
        assert.deepEqual(step(name, east(0.2), east(3)), east(0.2));
    }
});

test('grounded recovery returns from overshoot, flanks a blocker and leaves a moving Run alone', (t) => {
    const step = movement(t);
    let position = east(-2);

    for (let i = 0; i < 60; i++) {
        position = step('Walk', position, margitCenter);
    }

    assert.ok(distance(position, margitCenter) < margitRadius - 1);

    for (let i = 0; i < 20; i++) {
        const running = east(8 - i * 0.05);

        assert.deepEqual(step('Run', running, east(0.2)), running, 'do not supplement a native stride');
    }

    assert.deepEqual(step('Run', east(3), east(0.2)), east(3), 'keep pressing a rim target');
    const approach = step('Run', east(1), east(0.2));

    assert.ok(approach.x < east(1).x);
    const flank = step('Walk', approach, east(2));

    assert.ok(distance(flank, east(2)) >= distance(approach, east(2)) && flank.z !== approach.z);
    assert.ok(distance(step('Wait', east(-2), margitCenter, true, 1), east(-2)) < 0.2);
});

test('knockback at the hard reserve returns before the boss-only grace expires', (t) => {
    const step = movement(t);
    let position = { ...margitCenter, z: margitCenter.z - margitReserve };

    for (let frame = 0; frame < 60 && distance(position, margitCenter) > margitRadius; frame++) {
        const next = step('BigDamageBack', position, margitCenter, false, 1 / 30);

        assert.ok(distance(next, margitCenter) < distance(position, margitCenter));
        position = next;
    }

    assert.ok(distance(position, margitCenter) <= margitRadius);
});

const triple = 'WeaponTripleAttackChance';

/**
 * Prime a fresh combat observer with sixteen idle frames.
 *
 * @returns {object} Combat observer and its frame stepper.
 */
function attempt() {
    const combat = new StaffCombat();
    let frame = 0;

    /**
     * Advance the observer at thirty frames per second.
     *
     * @param {string} name - Current native animation name.
     * @param {number} count - Frames to observe.
     * @param {number} phase - Current combat phase.
     * @param {number} rate - Native animation rate.
     * @param {number} range - Horizontal separation from the player in metres.
     * @param {boolean} movingAway - Whether the player is retreating.
     * @returns {number} Last observed frame number.
     */
    function step(name, count = 1, phase = 1, rate = 1, range = 3, movingAway = false) {
        for (let i = 0; i < count; i++) {
            combat.observe(++frame, name, rate, phase, 1 / 30, range, movingAway);
        }

        return frame;
    }

    step('Wait', 16);

    return {
        combat, step,
        /** Drop one native sample without advancing the observer. */
        skip() {
            frame++;
        },
    };
}

test('a block, a hit and a phase change do not cut off the fixed triple', () => {
    const { combat, step } = attempt();
    const start = step(triple);

    step(triple, 39);
    assert.equal(combat.contact(start + 39, 'held'), 'B1');
    step(triple, 43, 2);
    assert.equal(combat.contact(start + 82, 'hit'), 'B2');
    assert.equal(combat.suggest(3, 0, 0, 10), null);
    step(triple, 106, 2);
    // adjacent windows share U188
    assert.equal(combat.beat, 'E1');
    step(triple, 2, 2);
    assert.equal(combat.current.phase, 1);
    assert.equal(combat.contact(start + 190, 'knockedBack'), 'E1');
    step(triple, 65, 2);
    step('Wait', 8, 2);
    assert.equal(combat.phase, 2);
    assert.equal(combat.suggest(3, 0, 0, 10), 'single');
});

test('reaction retires cues, late guard belongs to the previous frame, not the next attack', () => {
    const { combat, step } = attempt();
    const hit = step(triple, 40);

    step('Repel');
    assert.equal(combat.current, null);
    assert.equal(combat.contact(hit, 'held'), 'B1');
    step('WeaponAttack', 40);
    assert.equal(combat.contact(hit, 'hit'), null);
    assert.equal(combat.beat, 'A4');
    combat.clear();
    step(triple, 40);
    assert.equal(combat.current, null);
    assert.equal(combat.suggest(3, 0, 0, 10), null);
});

test('landing has its own clock even after a long airborne hold', () => {
    const { combat, step } = attempt();

    step('JumpAttack_St', 25);
    step('JumpAttack_Lp', 80, 2);
    assert.equal(combat.beat, null);
    step('JumpAttack', 4, 2);
    assert.equal(combat.current.phase, 1);
    assert.equal(combat.beat, 'J1');
    step('JumpAttack', 20, 2, 0);
    assert.equal(combat.beat, 'J1');
    step('JumpAttack', 4, 2);
    assert.equal(combat.beat, null);
});

test('only completed strings count; sustained guarding prefers pressure and unsafe spacing yields no proposal', () => {
    const { combat, step } = attempt();

    for (const name of [triple, 'WeaponAttack']) {
        const guard = step(name, 40);

        combat.contact(guard, 'held');
        step(name, name === triple ? 215 : 9);
        step('Walk', 16);
    }

    assert.equal(combat.aggression, 'pressure');
    assert.equal(combat.suggest(3, 0, 0, 10), 'triple');
    assert.equal(combat.suggest(3, 0, 0, 0), null);
    assert.equal(combat.suggest(3, 150, 0, 10), null);
    assert.equal(combat.suggest(7, 0, 0, 10), 'jump');
    assert.ok(spectral.every((action) => !qualified(action)));
});

test('the transition waits for neutral, chains the plunge into the leap slam, then resumes offers', (t) => {
    t.mock.method(Math, 'random', () => 0.99);
    const { combat, step } = attempt();

    assert.equal(combat.offer(2, 0, 0, 10)?.action, 3_014);
    assert.equal(combat.offer(3.2, 0, 0, 10)?.action, 3_021);
    assert.equal(combat.offer(2, 0, 0, 1)?.action, 3_014, 'tight room no longer silences the draw');
    step(triple, 35);
    combat.phaseTwo();
    step(triple, 160, 2);
    assert.equal(combat.offer(3, 0, 0, 10), null, 'the running string keeps its recovery');
    step(triple, 61, 2);
    step('Walk', 8, 2);
    const setup = combat.offer(3, 0, 0, 10);

    assert.equal(setup.action, 3_025, 'close range opens with the staff plunge');
    combat.committed(setup);
    assert.equal(combat.transforming, true);
    const transition = combat.follow(setup.action, 67, 68, 3, 0, 10);

    assert.equal(transition.action, 3_026, 'the plunge chains into the leap slam at frame 68');
    combat.exited(setup);
    assert.equal(combat.transforming, false, 'the handoff must confirm its own pose');
    combat.committed(transition);
    combat.heated();
    assert.equal(combat.transforming, true, 'heat does not release the landing');
    step(transition.command, 150, 2);
    combat.exited(transition);
    assert.equal(combat.transforming, false);
    step('Wait', 96, 2);
    assert.ok(combat.offer(3, 0, 0, 10), 'phase-two offers resume after the leap slam');
});

const middle = { 3_000: 20, 3_006: 30, 3_011: 10, 3_014: 30, 3_021: 40 };
const distant = { 3_029: 20, 3_017: 40 };

for (const [phase, range, expected, cue] of [
    [1, 2.6, middle],
    [2, 2.6, { ...middle, 3_030: 100 }],
    [1, 8, distant],
    [2, 8, { ...distant, approach: 100 }],
    [2, 7.4, { 3_029: 20, 3_027: 100, approach: 100 }, [3_025, 77, 78]],
    [1, 8, { ...distant, 3_017: 70 }, [3_009, 102, 104]],
    [1, 8, distant, [3_009, 101, 102]],
    [1, 8, distant, [3_025, 77, 78, 31]],
    [1, 9.96, distant],
    [1, 10.95, { 3_017: 50 }],
    [1, 20, { 3_017: 80 }, [3_025, 77, 78]],
    [1, 21, { 3_017: 50 }, [3_025, 77, 78]],
    [2, 24, { 3_017: 50, approach: 20 }],
]) {
    const context = cue ? `after ${cue[0]} f${cue[2]} +${cue[3] ?? 1} ticks` : 'without a cue';

    test(`phase ${phase} at ${range} m ${context} uses the expected weights even under pressure`, (t) => {
        const total = Object.values(expected).reduce((sum, weight) => sum + weight, 0);
        const counts = {};
        let roll;

        t.mock.method(Math, 'random', () => roll);

        for (let i = 0; i < total; i++) {
            const { combat, step } = attempt();

            roll = (i + 0.5) / total;
            combat.pressure = i % 2 === 0;
            combat.offer(3, 0, 0, 10);

            if (cue) {
                const [action, previous, frame] = cue;
                const move = spectral.find((candidate) => candidate.action === action);

                step(move.command, 1, phase);
                combat.committed(move);
                combat.observeSpectral(action, previous, frame);
                combat.exited(move);
            } else {
                step('BackStep', 1, phase);
            }

            step('Run', cue?.[3] ?? 1, phase);
            const id = combat.offer(range, 0, 0, 10)?.action ?? 'approach';

            counts[id] = (counts[id] ?? 0) + 1;
        }

        assert.deepEqual(counts, expected);
    });
}

test('16202 spends timer 0 only inside the far band and blocks another bias for 12 seconds', (t) => {
    t.mock.method(Math, 'random', () => 0.25);
    const { combat, step } = attempt();

    combat.offer(3, 0, 0, 10);
    step('BackStep');
    combat.observeSpectral(3_009, 102, 103);
    step('Run');
    assert.equal(combat.offer(6.5, 0, 0, 10), null);
    assert.equal(combat.offer(21, 0, 0, 10)?.action, 3_017);

    for (const [ticks, expected] of [[1, 3_017], [60, 3_029], [310, 3_017]]) {
        step('BackStep', ticks);

        if (ticks > 1) {
            combat.observeSpectral(3_025, 77, 78);
        }

        step('Run');
        assert.equal(combat.offer(8, 0, 0, 10).action, expected);
    }
});

test('phase two draws a grab once on the flank and waits for the native turn to line up', (t) => {
    let roll;
    const rng = t.mock.method(Math, 'random', () => roll);

    // Count every ticket, including the competing attacks and Act47 turn, before the pivot.
    for (const [range, bearing, total, sweep, weight] of [
        [2.6, 90, 190, 0, 50],
        [2.6, -90, 190, 0, 50],
        [1.5, 90, 100, 0, 50],
        [1.5, -90, 80, 0, 50],
        [2.6, 160, 80, 30, 40],
        [3, -160, 50, 0, 40],
        [3.5, 135, 140, 0, 70],
        [3.5, 160, 130, 0, 70],
        [3.9, -160, 130, 0, 70],
        [5, 120, 190, 0, 50],
    ]) {
        let grabs = 0;

        for (let ticket = 0; ticket < total; ticket++) {
            const { combat, step } = attempt();

            roll = (ticket + 0.5) / total;
            step('Walk', 1, 2);
            const first = combat.offer(range, bearing, 0, 6);

            assert.equal(first?.action, ticket < sweep ? 3_024 : undefined);
            const draws = rng.mock.callCount();

            step('QuickTurn', 1, 2);
            combat.offer(range, bearing, 0, 6);
            assert.equal(rng.mock.callCount(), draws, 'a held turn cannot reroll the side decision');
            step('Walk', 1, 2);
            const move = combat.offer(Math.min(range, 3.7), 0, 0, 6);

            assert.notEqual(move?.action, 3_013, '3013 is an interrupt, never an opener');

            if (move?.action === 3_010) {
                grabs++;
            }
        }

        assert.equal(grabs, weight, `${range} m at ${bearing} degrees`);
    }
});

test('a side grab outside its 3.7 m reach does not substitute the interrupt hammer', (t) => {
    t.mock.method(Math, 'random', () => 0.7);

    for (const [phase, range] of [[1, 2.6], [2, 4.15]]) {
        const { combat, step } = attempt();

        step('Walk', 1, phase);
        assert.equal(combat.offer(range, 90, 0, 6), null);
        step('Walk', 1, phase);
        const offered = combat.offer(range, 0, 0, 6);

        assert.notEqual(offered?.action, 3_010);
        assert.notEqual(offered?.action, 3_013);
    }
});

test('a cooling grab gets one ticket on the flank and no fallback ticket straight ahead', (t) => {
    let roll;

    t.mock.method(Math, 'random', () => roll);

    for (const bearing of [60, 61]) {
        for (const ticket of [120, 121]) {
            const { combat, step } = attempt();

            roll = (ticket + 0.5) / 141;
            step('Walk', 1, 2);
            combat.committed(spectral.find(({ action }) => action === 3_010));
            combat.offer(2.6, bearing, 0, 6);
            step('Walk', 1, 2);
            assert.equal(combat.offer(2.6, 0, 0, 6)?.action === 3_010, bearing > 60 && ticket === 120);
        }
    }
});

test('the transition takes the next safe opener regardless of spacing or cooldown', () => {
    const { combat, step } = attempt();
    const knife = combat.offer(2, 0, 0, 10);

    combat.phaseTwo();
    combat.committed(knife);
    combat.exited(knife);
    step('Walk', 6, 2);
    assert.equal(combat.offer(2, 0, 0, 2)?.action, 3_025, 'close range takes the plunge even at the rim');
    assert.equal(combat.offer(6.1, 0, 0, 10)?.action, 3_026, 'beyond 6 m the leap goes directly');
});

test('the arena rim no longer silences the ordinary pool at mid range', (t) => {
    t.mock.method(Math, 'random', () => 0.99);
    const { combat, step } = attempt();

    step('Walk', 10);
    const offered = combat.offer(4.08, 0, 0, 2.18);

    assert.ok(offered, 'an opener still answers at room 2.18 where the room-gated pool used to zero out');
});

for (const [phase, initial, expected] of [
    [2, 4.25, { ...middle, 3_030: 100 }],
    [1, 6.8, { 3_000: 10, 3_006: 10, 3_011: 30, 3_021: 30 }],
]) {
    test(`phase ${phase} keeps each frontal ticket from ${initial} m until actual reach`, (t) => {
        const total = Object.values(expected).reduce((sum, weight) => sum + weight, 0);
        const counts = {};
        let roll;
        const rng = t.mock.method(Math, 'random', () => roll);

        for (let ticket = 0; ticket < total; ++ticket) {
            const { combat, step } = attempt();

            roll = (ticket + 0.5) / total;

            for (const range of [initial, 4.1, 3.9, 3.3, 2.6]) {
                step(ticket % 2 ? 'Run' : 'Walk', 1, phase, 1, range);
                const move = combat.offer(range, 0, 0, 10);

                if (move) {
                    assert.ok(range >= move.range[0] && range <= move.range[1], `early ${move.action} at ${range}`);
                    counts[move.action] = (counts[move.action] ?? 0) + 1;
                    break;
                }
            }
        }

        assert.deepEqual(counts, expected);
        assert.equal(rng.mock.callCount(), total, 'no rerolls across bands');
    });
}

test('a stalled plan draws a reachable attack, while a closing dagger can take longer than two seconds', (t) => {
    const rng = t.mock.method(Math, 'random', () => 0.3);
    const { combat, step } = attempt();

    for (const range of [4.25, 3.8, 3.1, 2.65]) {
        step('Walk', 30, 2, 1, range);
        assert.equal(combat.offer(range, 0, 0, 10), null);
    }

    assert.equal(combat.offer(2.505, 0, 0, 10)?.action, 3_014);
    assert.equal(rng.mock.callCount(), 1);
    step('Repel', 1, 2);
    step('Walk', 1, 2);
    assert.equal(combat.offer(4.25, 0, 0, 10), null);
    step('Walk', 61, 2);
    assert.equal(combat.offer(4.25, 0, 0, 10)?.action, 3_021);
    assert.equal(rng.mock.callCount(), 3, 'the stalled dagger cannot immediately win again');
});

test('a closing 3006 yields after overshoot, unsafe geometry or a retreat to the distant pool', (t) => {
    let roll = 0.2;

    t.mock.method(Math, 'random', () => roll);

    for (const reason of ['overshoot', 'height', 'room', 'bearing', 'retreat']) {
        const { combat, step } = attempt();

        step('Run');
        roll = 0.2;
        assert.equal(combat.offer(6.8, 0, 0, 10), null);
        roll = 0;

        if (reason === 'retreat') {
            assert.equal(combat.offer(21, 0, 0, 3)?.action, 3_017);
        } else {
            if (reason !== 'overshoot') {
                assert.equal(combat.offer(4.25, reason === 'bearing' ? 59 : 0, reason === 'height' ? 1 : 0,
                    reason === 'room' ? -1 : 10), null);
            }

            assert.equal(combat.offer(reason === 'overshoot' ? 2.505 : 3, 0, 0, 10)?.action, 3_000);
        }
    }
});

test('a stalled sword approach yields to the reachable hammer, not another deferred ticket', (t) => {
    const rng = t.mock.method(Math, 'random', () => 0.99);
    const { combat, step } = attempt();

    step('Run', 1, 2);
    assert.equal(combat.offer(6.8, 0, 0, 10), null);

    for (let frame = 1; frame <= 61; ++frame) {
        step('Run', 1, 2);
        combat.offer(frame % 2 ? 6.79 : 6.8, 0, 0, 10);
    }

    assert.equal(combat.offer(6.8, 0, 0, 10)?.action, 3_027);
    assert.equal(rng.mock.callCount(), 2);
});

test('a distant sword plan yields one reachable volley on a stall, not during genuine progress', (t) => {
    const { combat, step } = attempt();
    const roll = t.mock.method(Math, 'random', () => 0.99);

    step('Run', 1, 2);
    assert.equal(combat.offer(9, 0, 0, 10), null);
    step('Run', 45, 2);
    assert.equal(combat.offer(8, 0, 0, 10), null);
    step('Run', 30, 2);
    assert.equal(combat.offer(8.01, 0, 0, 10), null);
    step('Run', 31, 2);
    assert.equal(combat.offer(8, 0, 0, 10)?.action, 3_017);
    step('Walk', 1, 2);
    assert.equal(combat.offer(7.9, 0, 0, 10)?.action, 3_017);
    assert.equal(roll.mock.callCount(), 2);
});

test('a stalled approach with a cooling volley keeps the lane open until the volley is ready', (t) => {
    const { combat, step } = attempt();

    t.mock.method(Math, 'random', () => 0);
    combat.committed(spectral.find(({ action }) => action === 3_017));
    step('Walk', 1, 2);
    assert.equal(combat.offer(12, 0, 0, 10), null);
    step('Walk', 65, 2);
    assert.equal(combat.offer(12, 0, 0, 10), null);
    step('Walk', 380, 2);
    assert.equal(combat.offer(12, 0, 0, 10), null);
    step('Walk', 10, 2);
    assert.equal(combat.offer(12, 0, 0, 10)?.action, 3_017);
});

test('flex approaches require a stride and yield to the distant threshold, guard and transition', (t) => {
    t.mock.method(Math, 'random', () => 0);
    const { combat, step } = attempt();

    assert.equal(combat.offer(4.25, 0, 0, 10)?.action, 3_021, 'no deferred melee from Wait');
    step('BackStep');
    step('Walk');
    assert.equal(combat.offer(7.299, 0, 0, 10), null);
    assert.equal(combat.offer(7.3, 0, 0, 10)?.action, 3_029);
    step('Run', 1, 2);
    assert.equal(combat.offer(4.25, 0, 0, 10), null);
    combat.pressure = true;
    combat.guardPressure = true;
    assert.equal(combat.offer(3.5, 0, 0, 10)?.action, 3_031);
    combat.phaseTwo();
    assert.equal(combat.offer(3.5, 0, 0, 10)?.action, 3_025);
});

test('approach draws stay armed across native Run samples and yield to an unsafe lane', (t) => {
    const { combat, step } = attempt();

    combat.offer(3, 0, 0, 10);
    step('BackStep');
    const rng = t.mock.method(Math, 'random', () => 0.99);

    step('Run');
    assert.equal(combat.offer(8, 0, 0, 10)?.action, 3_017);
    step('Run', 40);
    assert.equal(combat.offer(3.2, 0, 0, 10)?.action, 3_017);
    assert.equal(rng.mock.callCount(), 1);
    assert.notEqual(combat.offer(3.2, 0, 0, 1)?.action, 3_017, 'a retreat needs clearance once the target closes');
    assert.notEqual(combat.offer(2, 0, 0, 10)?.action, 3_017);
});

test('Act15 reserves its sword at range and draws it only after closing to melee', (t) => {
    const { combat, step } = attempt();
    const rng = t.mock.method(Math, 'random', () => 0.8);

    step('Run', 1, 2);
    assert.equal(combat.offer(7, 0, 0, 10), null);
    step('Run', 6, 2);
    assert.equal(combat.offer(4, 0, 0, 10), null);
    step('Run', 6, 2);
    assert.equal(combat.offer(3.2, 0, 0, 10)?.action, 3_032);
    assert.equal(rng.mock.callCount(), 1);
});

test('only a later neutral decision at or beyond 7.3 metres can draw a fresh staff plunge', (t) => {
    t.mock.method(Math, 'random', () => 0.55);
    const { combat, step } = attempt();

    combat.pressure = true;

    for (const lane of [[7.4, 0, 0, 8], [7.29, 0, 0, 8], [7.4, 36, 0, 8], [7.4, 0, 0.76, 8]]) {
        assert.notEqual(combat.offer(...lane)?.action, 3_029);
        step('GuardShock');
        step('Walk');
    }

    step('Run');
    const plunge = combat.offer(7.3, 35, 0, 5);

    assert.equal(plunge?.action, 3_029);
    combat.committed(plunge);
    step(plunge.command, 182);
    combat.exited(plunge);
    step('Walk', 90);
    assert.notEqual(combat.offer(7.4, 0, 0, 5)?.action, 3_029);
    step('Walk', 900, 2);
    assert.notEqual(combat.offer(7.4, 0, 0, 5)?.action, 3_029);
});

test('only committed volleys cool down; a single neutral sample can arm the staff plunge instead', (t) => {
    let roll = 0.99;

    t.mock.method(Math, 'random', () => roll);
    const combat = new StaffCombat();

    combat.observe(0, 'Run', 1, 1, 1 / 60, 8);
    assert.notEqual(combat.offer(8, 0, 0, 8)?.action, 3_017);
    combat.observe(0, 'BackStep', 1, 1, 1 / 60, 8);
    combat.observe(1, 'Run', 1, 1, 1 / 60, 8);
    const volley = combat.offer(8, 0, 0, 8);

    assert.equal(volley?.action, 3_017);
    combat.committed(volley);
    combat.exited(volley);
    combat.observe(2, 'BackStep', 1, 1, 3, 6);
    assert.equal(combat.offer(6, 0, 0, 8), null);
    combat.observe(3, 'Run', 1, 1, 1 / 60, 8);
    roll = 0.6;
    combat.offer(8, 0, 0, 8);
    assert.equal(combat.offer(6, 0, 0, 8)?.action, 3_029);
});

test('guard pressure cannot force a grab from the front or outside the rear band', (t) => {
    t.mock.method(Math, 'random', () => 0);

    for (const [range, bearing] of [[3.6, 0], [3.6, -30], [4.15, 0], [4, 160], [5.01, 90]]) {
        const { combat, step } = attempt();

        step('Run', 1, 2);
        combat.pressure = true;
        combat.guardPressure = true;

        for (const move of spectral) {
            combat.committed(move);
        }

        for (const angle of [bearing, 0]) {
            const offered = combat.offer(angle === bearing ? range : 3.6, angle, 0, 6);

            assert.notEqual(offered?.action, 3_010);
            assert.notEqual(offered?.action, 3_013);
        }
    }
});

test('a turn into recoil or a retreat beyond reach cancels a pending grab', (t) => {
    t.mock.method(Math, 'random', () => 0.7);

    for (const recoil of ['Repel', 'GuardShockQuick', 'QuickTurn']) {
        const { combat, step } = attempt();

        step('Walk', 1, 2);
        assert.equal(combat.offer(2.6, 90, 0, 6), null);
        step(recoil, 1, 2);
        assert.equal(combat.offer(6, 90, 0, 6), null);
        step('Walk', 1, 2);
        assert.notEqual(combat.offer(2.6, 0, 0, 6)?.action, 3_010);
    }
});

test('a spent opener answers at once through its fallback weight and rides the plan', (t) => {
    const { combat, step } = attempt();
    const rng = t.mock.method(Math, 'random', () => 0);
    const spent = spectral.find(({ action }) => action === 3_000);

    combat.committed(spent);
    combat.exited(spent);

    step('Walk');
    assert.equal(combat.offer(2.6, 0, 0, 10)?.action, 3_000, 'the base gap is gone; the spent opener answers at its fallback weight');
    step('Run');
    assert.equal(combat.offer(2.6, 0, 0, 10)?.action, 3_000);
    assert.equal(rng.mock.callCount(), 1, 'one draw arms the lane across samples');
    step('Walk');
    assert.equal(combat.offer(2.6, 0, 0, 2.99)?.action, 3_000, 'the rim no longer silences the lane');
});

test('a long neutral opening recycles only through the reduced fallback column', (t) => {
    t.mock.method(Math, 'random', () => 0);
    const { combat, step } = attempt();

    for (const move of spectral) {
        combat.committed(move);
        combat.exited(move);
    }

    for (let i = 0; i < 40; i++) {
        step('Wait');
        const offered = combat.offer(2.6, 0, 0, 10);

        assert.ok(offered, 'a fully cooled pool still answers a sustained neutral lane');
        assert.ok([3_000, 3_006, 3_011, 3_014, 3_025, 3_027].includes(offered.action),
            'only the fallback column survives the cooldown');
    }
});

test('hammer counters never bypass phase, reach or bearing', (t) => {
    t.mock.method(Math, 'random', () => 0);

    for (const [phase, range, angle, room] of [[1, 4.15, 0, 4], [2, 4.21, 0, 4], [2, 4.15, 36, 4]]) {
        const { combat, step } = attempt();

        step('Walk', 1, phase);
        combat.pressure = true;
        combat.committed(spectral.find(({ action }) => action === 3_021));
        assert.notEqual(combat.offer(range, angle, 0, room)?.action, 3_013);
    }
});

test('the slam can follow a miss without spending any overlapping counter', () => {
    const { combat, step } = attempt();

    step('Run', 1, 2);

    for (const [action, cue] of [[3_005, 51], [3_007, 59]]) {
        combat.committed(spectral.find((move) => move.action === action));
        assert.equal(combat.follow(action, cue - 1, cue, 4, 0, 4)?.action, 3_013);
    }
});

for (const [action, cue, next, range, angle, room, escapeAngle] of [
    [3_010, 93, 3_034, 4.1, 50, 7, 101],
    [3_014, 44, 3_015, 5.5, 60, 3, 101],
    [3_011, 34, 3_012, 4.2, 45, 3, 81],
    [3_030, 22, 3_033, 3.6, 40, 4, 101],
    [3_032, 29, 3_033, 3.6, 40, 4, 101],
]) {
    test(`${action} can catch a return to ${next}'s lane, but not a sustained escape`, () => {
        const { combat, step } = attempt();

        step('Walk', 1, 2);

        for (const offset of [6, 8.9, 9]) {
            assert.equal(combat.follow(action, cue - 1, cue, 10, 0, room), undefined);
            assert.equal(combat.follow(action, cue, cue + offset, range, angle, room)?.action,
                offset < 9 ? next : undefined);
            assert.equal(combat.follow(action, cue + offset, cue + offset + 0.05, range, angle, room), undefined);
        }

        assert.equal(combat.follow(action, cue - 1, cue, range, escapeAngle, room), undefined);
        assert.equal(combat.follow(action, cue, cue + 6, range, escapeAngle, room), undefined);
        assert.equal(combat.follow(action, cue + 6, cue + 9, range, angle, room), undefined);
        assert.equal(combat.follow(action, cue - 1, cue + 9, range, angle, room), undefined);
    });
}

for (const [parent, first, last, child] of [
    [3_008, 62, 98, 3_038], [3_023, 64, 90, 3_038], [3_033, 45, 61, 3_038],
    [3_012, 67, 91, 3_039], [3_015, 67, 89, 3_039],
]) {
    test(`${parent} reacts only on authored pulses, including a skipped sample and the last pulse`, (t) => {
        const { combat, step } = attempt();
        const roll = t.mock.method(Math, 'random', () => 0.59);

        step('Walk', 1, 2);
        assert.equal(combat.follow(parent, first - 1, first, 4.1, 0, 8), undefined);
        assert.equal(combat.follow(parent, first, first + 1, 2, 0, 8), undefined);
        assert.equal(combat.follow(parent, first + 1, first + 6, 8, 0, 8), undefined);
        assert.equal(combat.follow(parent, first + 6, first + 6.5, 8, 0, 8), undefined);
        assert.equal(roll.mock.callCount(), 1);
        assert.equal(combat.follow(parent, first + 6.5, last, 2, 0, 8)?.action, child);
        assert.equal(combat.follow(parent, last, last + 2, 2, 0, 8), undefined);
        assert.equal(combat.follow(parent, last - 1, last + 2, 2, 0, 8), undefined);
    });

    test(`${parent} chooses the P2 volley only in a safe frontal withdrawal lane`, (t) => {
        const { combat, step } = attempt();

        t.mock.method(Math, 'random', () => 0.58);
        assert.equal(combat.follow(parent, first - 1, first, 8, 0, 8), undefined);
        step('Walk', 1, 2);

        for (const [range, angle, room] of [[7.49, 0, 8], [7.5, 60.1, 8], [8, 0, 4], [24.1, 0, 8], [2, 0, 2]]) {
            assert.equal(combat.follow(parent, first - 1, first, range, angle, room), undefined);
        }

        assert.equal(combat.follow(parent, first - 1, first, 7.5, 60, 5)?.action, 3_017);
    });
}

test('dagger extensions use their own close cones and refresh rather than consult the retreat timer', () => {
    const { combat, step } = attempt();

    for (const parent of [3_012, 3_015]) {
        assert.equal(combat.follow(parent, 66, 67, 3.81, 55, 5), undefined);
        assert.equal(combat.follow(parent, 66, 67, 2.71, 56, 5), undefined);
        assert.equal(combat.follow(parent, 66, 67, 3.8, 55, 5)?.action, 3_039);
        const knife = combat.follow(parent, 66, 67, 2.7, 72.5, 5);

        assert.equal(knife.action, 3_039);
        combat.committed(knife, true);
        combat.exited(knife);
        assert.equal(combat.follow(3_011, 36, 37, 2, 0, 8), undefined);
        step('Walk', 460);
    }

    const knife = combat.follow(3_033, 44, 45, 4, 72.5, 3);

    assert.equal(knife.action, 3_038);
    combat.committed(knife, true);
    combat.exited(knife);
    assert.equal(combat.follow(3_008, 61, 62, 4, 72.5, 3)?.action, 3_038);
    assert.equal(combat.follow(3_011, 36, 37, 2, 0, 8), undefined);
    step('Walk', 460);
    assert.equal(combat.follow(3_011, 36, 37, 2, 0, 8)?.action, 3_009);
});

test('a missed first branch leaves the retreat open on every 16213 source, including Act15', () => {
    for (const [action, first, retreat] of [
        [3_000, 49, 56], [3_001, 65, 68], [3_005, 51, 54], [3_006, 52, 55],
        [3_007, 59, 62], [3_011, 34, 37], [3_016, 40, 46], [3_032, 29, 37],
    ]) {
        const { combat, step } = attempt();

        step('Walk', 1, 2);
        assert.equal(combat.follow(action, first - 1, first, 7, 150, 8), undefined);
        const retreatMove = combat.follow(action, first, retreat, 2.5, 105, 8);

        assert.equal(retreatMove.action, 3_009);
        combat.committed(retreatMove, true);
        combat.exited(retreatMove);
        assert.notEqual(combat.follow(action, retreat - 1, retreat, 2.5, 105, 8)?.action, 3_009);
    }
});

test('retreat at 37 beats a deferred cane, and missing the retreat cannot reroll it', () => {
    const { combat } = attempt();

    // A sustained escape beyond the 3012 cone (6 m) misses and defers the cane.
    assert.equal(combat.follow(3_011, 33, 34, 7, 0, 8), undefined);
    // At frame 37 the retreat's own cone (3.5 m, 140 half-angle) fires despite the deferred cane.
    const retreat = combat.follow(3_011, 34, 37, 2, 0, 8);

    assert.equal(retreat.action, 3_009);
    combat.committed(retreat, true);
    combat.exited(retreat);
    // The retreat is one-shot: its shared 15 s chain timer bars a reroll, and the cone still misses.
    assert.equal(combat.follow(3_011, 33, 34, 7, 0, 8), undefined);
    assert.equal(combat.follow(3_011, 34, 37, 7, 0, 8), undefined);
    assert.equal(combat.follow(3_011, 37, 38, 2, 0, 8)?.action, 3_012);
});

test('a retreat needs clearance on the actual cue and cannot be revived on the next sample', () => {
    const { combat } = attempt();

    assert.equal(combat.follow(3_011, 36, 37, 2, 0, 5.99), undefined);
    assert.equal(combat.follow(3_011, 37, 38, 2, 0, 8), undefined);
    assert.equal(combat.follow(3_011, 36, 37, 2, 0, 6)?.action, 3_009);
});

test('a committed volley cools both the staff branch and the withdrawal pulses', (t) => {
    const { combat, step } = attempt();

    t.mock.method(Math, 'random', () => 0);
    step('Walk', 1, 2);
    const volley = combat.follow(3_006, 51, 52, 9, 0, 6);

    assert.equal(volley.action, 3_017);
    assert.equal(combat.follow(3_033, 44, 45, 9, 0, 6), volley, 'a proposal alone does not spend it');
    combat.committed(volley, true);
    combat.exited(volley);
    step('Run', 449, 2);
    assert.equal(combat.follow(3_006, 51, 52, 9, 0, 6), undefined);
    assert.equal(combat.follow(3_033, 44, 45, 9, 0, 6), undefined);
    step('Run', 2, 2);
    assert.equal(combat.follow(3_033, 44, 45, 9, 0, 6), volley);
});

test('a missed spin cannot reopen on cooldown expiry or after leaving the take', () => {
    const { combat, step } = attempt();
    const hammer = spectral.find(({ action }) => action === 3_010);

    step('Run', 1, 2);
    combat.committed(hammer);
    // 7 m is past the 3034 cone (6 m): the spin misses and defers.
    assert.equal(combat.follow(3_010, 92, 93, 7, 0, 7), undefined);
    combat.exited(hammer);
    combat.committed(hammer);
    assert.equal(combat.follow(3_010, 93, 99, 3, 0, 7), undefined);
    combat.committed(combat.follow(3_010, 92, 93, 3, 0, 7));
    step('Run', 749, 2);
    assert.equal(combat.follow(3_010, 92, 93, 3, 0, 7)?.action, 3_005);
    step('Run', 2, 2);
    assert.equal(combat.follow(3_010, 93, 99, 3, 0, 7), undefined);
    assert.equal(combat.follow(3_010, 92, 93, 3, 0, 7)?.action, 3_034);
});

test('branch cones open a reach punish and reserve guard follow-ups for pressure', (t) => {
    const { combat, step } = attempt();

    t.mock.method(Math, 'random', () => 0.39);
    assert.equal(combat.follow(3_001, 64, 65, 5.51, 60, 5)?.action, 3_018);
    assert.equal(combat.follow(3_014, 43, 44, 5.5, 60, 5)?.action, 3_015);
    assert.equal(combat.follow(3_014, 43, 44, 8, 60, 5)?.action, 3_016);
    assert.equal(combat.follow(3_017, 25, 26, 5.25, 60, 5)?.action, 3_016);
    assert.equal(combat.follow(3_004, 4, 5, 8, 0, 5), undefined);
    assert.equal(combat.follow(3_004, 40, 41, 8, 60, 5)?.action, 3_020);
    step('Walk', 1, 2);
    assert.equal(combat.follow(3_017, 25, 26, 5.25, 60, 5), undefined);
    assert.equal(combat.follow(3_014, 43, 44, 5.9, 90, 5)?.action, 3_030);
    assert.equal(combat.follow(3_008, 60, 61, 5, 80, 5), undefined);
    combat.guardPressure = true;
    assert.equal(combat.follow(3_008, 60, 62, 3, 0, 4)?.action, 3_031);
    assert.equal(combat.follow(3_008, 60, 61, 5, 80, 5)?.action, 3_031);
    assert.equal(combat.follow(3_039, 38, 39, 6, 80, 5)?.action, 3_021);
    assert.equal(combat.follow(3_010, 92, 93, 6.5, 95, 5)?.action, 3_013);
});

test('a missed branch cannot start late, skip phase checks or chase a player beyond the lane', (t) => {
    let roll = 0.58;

    t.mock.method(Math, 'random', () => roll);
    const { combat, step } = attempt();

    assert.equal(combat.follow(3_021, 60, 61, 3, 0, 10), undefined);
    assert.equal(combat.follow(3_021, 60, 65, 7, 0, 10), undefined);
    assert.equal(combat.follow(3_021, 60, 61, 7, 59, 10), undefined);
    assert.equal(combat.follow(3_021, 60, 61, 7, 0, 1), undefined);
    assert.equal(combat.follow(3_017, 25, 26, 9.51, 0, 8), undefined);
    assert.equal(combat.follow(3_017, 57, 58, 6, 0, 8)?.action, 3_029);
    assert.equal(combat.follow(3_000, 48, 49, 2.5, 0, 8)?.action, 3_003);
    roll = 0.59;
    assert.equal(combat.follow(3_000, 48, 49, 2.5, 0, 8)?.action, 3_001);
    assert.equal(combat.follow(3_001, 64, 65, 3.1, 0, 8)?.action, 3_005);
    assert.equal(combat.follow(3_011, 33, 34, 2.5, 0, 8)?.action, 3_012);
    assert.equal(combat.follow(3_011, 36, 37, 2.5, 0, 8)?.action, 3_009);
    step('Walk', 1, 2);
    assert.equal(combat.follow(3_017, 57, 58, 6, 0, 8)?.action, 3_027);
    assert.equal(combat.follow(3_031, 48, 49, 3.1, 0, 8)?.action, 3_027);
    assert.equal(combat.follow(3_033, 44, 45, 2.5, 0, 8)?.action, 3_038);
    assert.equal(combat.follow(3_010, 92, 93, 3.1, 0, 8)?.action, 3_034);
});

test('a volley cannot spend its second throw on an out-of-reach advance', (t) => {
    const { combat, step } = attempt();

    t.mock.method(Math, 'random', () => 0.99);
    step('Z_MargitThrow');
    assert.equal(combat.follow(3_017, 25, 26, 7.63, 0, 6), undefined);
    assert.equal(combat.follow(3_017, 26, 27, 5, 0, 6), undefined, 'the cue has passed');
    assert.equal(combat.follow(3_017, 57, 58, 6.9, 0, 6)?.action, 3_029);
    const move = combat.follow(3_017, 25, 26, 5, 0, 6);

    assert.equal(move.action, 3_016);
    assert.equal(combat.keepStaff(3_017, move, 27, 5.25, 0, 6), true);
    assert.equal(combat.keepStaff(3_017, move, 27, 5.26, 0, 6), false);
    assert.equal(combat.keepStaff(3_017, move, 53, 5, 0, 6), false);
});

for (const [phase, leap, limit] of [[1, 3_029, 7], [2, 3_027, 7.5]]) {
    test(`phase ${phase} volley ends below six metres and never substitutes the other leap`, () => {
        const { combat, step } = attempt();

        step('Walk', 1, phase);

        for (const [range, angle, room] of [[5.99, 0, 8], [limit + 0.01, 0, 8], [6, 36, 8], [6, 0, 4]]) {
            assert.equal(combat.follow(3_017, 57, 58, range, angle, room), undefined);
        }

        assert.equal(combat.follow(3_017, 57, 58, 6, 35, 5)?.action, leap);
        assert.equal(combat.follow(3_017, 57, 59, limit, 0, 8)?.action, leap);
    });
}

test('only confirmed links spend the weighted budget; an interruption frees the next string', () => {
    const { combat } = attempt();

    for (let i = 0; i < 6; i++) {
        assert.equal(combat.follow(3_011, 36, 37, 2, 0, 8)?.action, 3_009);
    }

    const first = combat.follow(3_000, 48, 49, 3.6, 0, 8);

    combat.committed(first, true);
    combat.exited(first, true);
    const second = combat.follow(3_001, 64, 65, 2, 0, 8);

    combat.committed(second, true);
    combat.exited(second, true);
    const retreat = combat.follow(3_005, 53, 54, 2, 0, 8);

    combat.committed(retreat, true);
    assert.equal(combat.follow(3_011, 33, 34, 2, 0, 8), undefined);
    combat.exited();
    assert.equal(combat.follow(3_011, 33, 34, 2, 0, 8)?.action, 3_012);
});

test('a guard counter catches a one-frame opener after recoil, without cutting into the active string', (t) => {
    t.mock.method(Math, 'random', () => 0.99);
    const { combat, step } = attempt();

    combat.offer(3, 0, 0, 10);
    step('BackStep');
    step('Run');
    const shot = combat.offer(8, 0, 0, 10);

    combat.committed(shot);
    combat.exited(shot);
    combat.pressure = true;
    step('WeaponTripleAttackChance', 60);
    assert.equal(combat.offer(3, 0, 0, 6), null);
    step('BigDamageBack');
    assert.equal(combat.offer(3, 0, 0, 6), null);
    step('BackStep_Ed');
    assert.equal(combat.offer(3, 0, 0, 6)?.action, 3_021);
    step('Run');
    assert.equal(combat.offer(3, 0, 0, 0)?.action, 3_021);
    assert.equal(combat.offer(3, 0, 0, -0.01), null);
    assert.equal(combat.offer(3, 56, 0, 6), null);
    assert.equal(combat.offer(3, 0, 0.8, 6), null);
    const heavy = combat.offer(3, 0, 0, 6);

    combat.committed(heavy);
    combat.exited(heavy);
    // 3021 spent: 3011 owns tickets 50–59 of the remaining 90, including the dagger approach.
    t.mock.method(Math, 'random', () => 55 / 90);
    step('Walk', 10);
    assert.equal(combat.offer(3, 0, 0, 6)?.action, 3_011, 'the base gap is gone; a fresh opener answers at once');
    step('Walk', 60);
    assert.equal(combat.offer(3, 0, 0, 6)?.action, 3_011, 'do not recycle the overhead on cooldown');
});

test('a face-hug at the rim offers the rooted dagger string in either phase; bearing and height still veto', () => {
    for (const phase of [1, 2]) {
        const { combat, step } = attempt();

        step('Walk', 10, phase, 1, 1);
        assert.equal(combat.offer(1, 0, 0, 0)?.action, 3_014, 'the rim no longer silences the dagger string');
        assert.equal(combat.offer(1, 60, 0, 0), null, 'bearing still vetoes');
        assert.equal(combat.offer(1, 0, 1, 0), null, 'height still vetoes');
        step('BackStep_Ed', 12, phase, 1, 3);
        assert.ok(combat.offer(3, 0, 0, 0), 'a stride out of the hug still draws at the rim');
    }
});

test('crowding earns one close reply, not a lingering plan after a sidestep or disengagement', () => {
    const { combat, step } = attempt();

    step('Walk', 12, 1, 1, 2);
    assert.notEqual(combat.offer(2, 0, 0, 6)?.action, 3_023);
    step('Walk', 14, 1, 1, 2);
    const reply = combat.offer(2, 0, 0, 6);

    assert.equal(reply.action, 3_023);
    assert.notEqual(combat.offer(2, 36, 0, 6)?.action, 3_023);
    assert.notEqual(combat.offer(2, 0, 0, 2.9)?.action, 3_023);
    step('Walk', 1, 1, 1, 3);
    assert.notEqual(combat.offer(3, 0, 0, 6)?.action, 3_023);
    step('Walk', 25, 1, 1, 2);
    assert.equal(combat.offer(2, 0, 0, 6), reply, 'unplayed offers spend nothing');
    combat.committed(reply);
    combat.exited(reply);
    step('Walk', 30, 1, 1, 2);
    assert.notEqual(combat.offer(2, 0, 0, 6)?.action, 3_023);
    combat.phaseTwo();
    assert.equal(combat.offer(2, 0, 0, 6)?.action, 3_025);
});

test('only repeated blocked exchanges can replace a cooling guard answer', () => {
    const { combat, step } = attempt();

    combat.guardPressure = true;
    combat.pressure = true;
    combat.canRespond = true;
    const usual = combat.offer(3, 0, 0, 6);

    assert.equal(usual.action, 3_021);
    combat.committed(usual);
    combat.exited(usual);
    step('Walk', 50);

    for (let n = 0; n < 2; n++) {
        assert.notEqual(combat.offer(3, 0, 0, 6)?.action, 3_002);
        combat.contact(step('WeaponAttack', 40), 'held');
        assert.equal(combat.offer(3, 0, 0, 6), null);
        step('WeaponAttack', 9);
        step('Walk', 2);
    }

    const sweep = combat.offer(3, 0, 0, 6);

    assert.equal(sweep.action, 3_002);
    assert.equal(combat.offer(2.5, 0, 0, 6)?.action, 3_002, 'the close dagger cannot displace an earned sweep');
    assert.notEqual(combat.offer(3, 0, 0, 3.9)?.action, 3_002);
    combat.guardPressure = false;
    assert.notEqual(combat.offer(3, 0, 0, 6)?.action, 3_002);
    combat.guardPressure = true;
    assert.equal(combat.offer(3, 0, 0, 6), sweep);
    combat.committed(sweep);
    combat.exited(sweep);
    assert.notEqual(combat.offer(3, 0, 0, 6)?.action, 3_002);
});

for (const interruption of ['gap', 'other attack', 'interrupted native', 'phase change']) {
    for (const guard of [false, true]) {
        test(`${interruption} breaks a repeated ${guard ? 'block' : 'withdrawal'} without erasing aggression`, () => {
            const { combat, step, skip } = attempt();
            const action = guard ? 3_002 : 3_019;
            let phase = 1;

            combat.guardPressure = guard;
            combat.pressure = guard;

            if (guard) {
                const usual = combat.offer(3, 0, 0, 6);

                combat.committed(usual);
                combat.exited(usual);
            }

            for (let n = 0; n < 3; n++) {
                const frame = step('WeaponAttack', 40, phase, 1, 2);

                if (guard) {
                    assert.equal(combat.contact(frame, 'held'), 'A4');
                }

                step('WeaponAttack', 10, phase, 1, 5, !guard);
                step('Walk', 2, phase);

                if (n === 0) {
                    switch (interruption) {
                        case 'gap': {
                            skip();
                            step('Walk');

                            break;
                        }
                        case 'interrupted native': {
                            step('WeaponAttack', 8);
                            step('Walk', 2);

                            break;
                        }
                        case 'other attack': {
                            const other = combat.offer(2.6, 0, 0, 6);

                            combat.committed(other);
                            combat.exited(other);

                            break;
                        }
                        case 'phase change': {
                            phase = 2;
                            step('Walk', 1, phase);

                            if (guard) {
                                const usual = combat.offer(3, 0, 0, 6);

                                assert.equal(usual.action, 3_031);
                                combat.committed(usual);
                                combat.exited(usual);
                            }

                            break;
                        }
                        // No default
                    }
                } else {
                    assert.equal(combat.aggression, guard ? 'pressure' : 'pursuit');
                    assert.equal(combat.offer(3, 0, 0, 6)?.action === action, n === 2);
                }
            }
        });
    }
}

test('the spread requires escape space on the draw and every retained offer', () => {
    const { combat, step } = attempt();

    step('Walk', 30, 2, 1, 1.6);
    assert.equal(combat.offer(1.6, 53, 0, 3.9), null);
    assert.equal(combat.offer(1.6, 53, 0, 4)?.action, 3_035);
    assert.equal(combat.offer(1.6, 53, 0, 3.9), null);
    assert.ok(combat.offer(1.6, 0, 0, 0), 'ordinary attacks remain available at the rim');
});

test('a rear tail sweep can catch a flanker, never a frontal guard or an unsafe rim', () => {
    const { combat, step } = attempt();

    step('Walk', 26, 1, 1, 1.5);

    for (const sign of [-1, 1]) {
        assert.notEqual(combat.offer(1.5, sign * 109, 0, 5)?.action, 3_024);
        assert.equal(combat.offer(1.5, sign * 110, 0, 5)?.action, 3_024);
        assert.equal(combat.offer(1.5, sign * 160, 0, 1), null);
    }
});

test('confirmed guards prefer a fresh delayed opening, not a passive stance or a recoil', (t) => {
    const { combat, step } = attempt();

    t.mock.method(Math, 'random', () => 0);
    combat.pressure = true;
    assert.equal(combat.offer(3, 0, 0, 6)?.action, 3_000);
    combat.guardPressure = true;
    step('Repel');
    assert.equal(combat.offer(3, 0, 0, 6), null);
    step('Walk');
    assert.notEqual(combat.offer(3, 0, 0, 3)?.action, 3_021);
    const delayed = combat.offer(3, 0, 0, 6);

    assert.equal(delayed.action, 3_021);
    combat.committed(delayed);
    combat.exited(delayed);
    step('Walk', 46);
    assert.notEqual(combat.offer(3, 0, 0, 6)?.action, 3_021);
    step('Walk', 1, 2);
    assert.equal(combat.offer(3, 0, 0, 6)?.action, 3_031);
});

test('the phase-one close pressure reply needs a fresh dagger, a legal lane and a recovered neutral', (t) => {
    t.mock.method(Math, 'random', () => 0);
    const { combat, step } = attempt();

    combat.canRespond = true;
    combat.pressure = true;
    assert.notEqual(combat.offer(2, 0, 0, 6)?.action, 3_014, 'passive pressure alone');
    combat.guardPressure = true;
    assert.equal(combat.offer(2.1, 0, 0, 6)?.action, 3_021);
    assert.equal(combat.offer(0.7, 50, 0.75, 3)?.action, 3_014);
    assert.notEqual(combat.offer(0.69, 0, 0, 6)?.action, 3_014);
    assert.notEqual(combat.offer(2, 51, 0, 6)?.action, 3_014);
    assert.notEqual(combat.offer(2, 0, 0, 2.99)?.action, 3_014);
    assert.notEqual(combat.offer(2, 0, 0.76, 6)?.action, 3_014);
    assert.notEqual(combat.offer(2.2, 0, 0, 3)?.action, 3_014, 'a fresh cane short on room does not force the knife');
    const cane = combat.offer(3, 0, 0, 6);

    combat.committed(cane);
    combat.exited(cane);
    step('Walk', 44);
    assert.notEqual(combat.offer(2.6, 0, 0, 6)?.action, 3_014, 'do not chain guaranteed answers');
    step('BackStep_Ed', 3);
    assert.notEqual(combat.offer(2.6, 0, 0, 6)?.action, 3_014);
    step('Run');
    assert.notEqual(combat.offer(2.61, 0, 0, 6)?.action, 3_014);
    const dagger = combat.offer(2.6, 0, 0, 6);

    assert.equal(dagger.action, 3_014);
    combat.committed(dagger);
    combat.exited(dagger);
    step('Wait', 899);
    assert.notEqual(combat.offer(2, 0, 0, 6)?.action, 3_014);
    step('Wait', 2);
    assert.equal(combat.offer(2, 0, 0, 6), dagger);
    step('Walk', 1, 2);
    assert.notEqual(combat.offer(2, 0, 0, 6)?.action, 3_014);
});

test('guard pressure does not convert landing recovery or the phase change to a close dagger', (t) => {
    t.mock.method(Math, 'random', () => 0);
    const { combat, step } = attempt();

    combat.guardPressure = true;
    combat.pressure = true;
    combat.canRespond = true;
    step('JumpAttack', 25);
    step('Run');
    assert.notEqual(combat.offer(2, 0, 0, 6)?.action, 3_014);
    combat.phaseTwo();
    assert.equal(combat.offer(2, 0, 0, 6)?.action, 3_025);
});

test('only an observed, spent native landing opens a short grounded alternative to another jump', (t) => {
    const { combat, step } = attempt();

    t.mock.method(Math, 'random', () => 0);
    step('JumpAttack', 24);
    step('Walk');
    assert.equal(combat.afterLanding, false);
    step('JumpAttack', 25);
    assert.equal(combat.afterLanding, false);
    assert.equal(combat.offer(1.56, 0, 0, 8), null);
    step('Walk');
    assert.equal(combat.afterLanding, true);
    const close = combat.offer(1.56, 0, 0, 8);

    assert.equal(close.action, 3_014);
    step(close.command);
    combat.committed(close);
    assert.equal(combat.afterLanding, false);
    combat.exited(close);
    step('JumpAttack', 25);
    step('Walk');
    assert.equal(combat.offer(1.56, 0, 0, 8)?.action, 3_011, 'the prior dagger is cooling');
    step('Walk', 151);
    assert.equal(combat.afterLanding, false);
});

test('gaps, phase changes and new strings invalidate the post-landing opportunity', () => {
    for (const loss of ['gap', 'phase', 'attack']) {
        const { combat, step } = attempt();

        step('JumpAttack', 30);
        const tick = step('Walk');

        assert.equal(combat.afterLanding, true);
        combat.observe(tick + (loss === 'gap' ? 2 : 1), loss === 'attack' ? triple : 'Walk',
            1, loss === 'phase' ? 2 : 1, 1 / 30, 2);
        assert.equal(combat.afterLanding, false);
    }
});

test('a post-jump volley respects its lane, cooldown and any intervening rear swipe', (t) => {
    t.mock.method(Math, 'random', () => 0);
    const { combat, step } = attempt();

    /** Simulate a full landing that exits before its nominal ending. */
    const land = () => {
        step('JumpAttack_St');
        step('JumpAttack_Lp');
        step('JumpAttack', 71);
    };

    land();
    step('BackStep_Ed');
    assert.equal(combat.offer(8, 0, 0, 4)?.action, 3_017, 'room no longer suppresses the post-jump volley');
    assert.notEqual(combat.offer(8, 31, 0, 6)?.action, 3_017);
    assert.equal(combat.offer(8, 0, 0.8, 6), null);
    step('BackStep');
    step('BackStep_Ed');
    const volley = combat.offer(8, 0, 0, 6);

    assert.equal(volley?.action, 3_017);
    combat.committed(volley);
    combat.exited(volley);
    land();
    step('Run', 20);
    assert.notEqual(combat.offer(8, 0, 0, 6)?.action, 3_017);
    step('Walk', 450);
    land();
    step('Walk', 180);
    assert.notEqual(combat.offer(8, 0, 0, 6)?.action, 3_017, 'a stale landing cannot bias a later approach');
    land();
    const tail = combat.offer(1, 160, 0, 6);

    assert.equal(tail?.action, 3_024);
    step(tail.command);
    combat.committed(tail);
    combat.exited(tail);
    step('Run');
    assert.notEqual(combat.offer(8, 0, 0, 6)?.action, 3_017, 'the swipe clears the post-jump preference');
    step('Run', 90);
    assert.notEqual(combat.offer(8, 0, 0, 6)?.action, 3_017);
    land();
    combat.phaseTwo();
    step('BackStep_Ed', 1, 2);
    assert.equal(combat.offer(8, 0, 0, 6), null, 'a queued transition leaves a distant landing to pursuit');
    assert.equal(combat.offer(6.5, 0, 0, 6)?.action, 3_026, 'the queue still outranks the next draw');
    assert.equal(combat.transforming, false);
});

test('a spent opener keeps ER fallback weight instead of locking out, then returns to full band weight', (t) => {
    let roll = 0;

    t.mock.method(Math, 'random', () => roll);
    const { combat, step } = attempt();
    const first = combat.offer(2.6, 0, 0, 10);

    assert.equal(first.action, 3_000);
    combat.committed(first);
    step('Run', 90);

    /* ER SetCoolTime replaces the weight with the fallback (1); it never removes the move.
       Ticket 0 lands on the first weighted row in source order: the spent 3000. */
    const spent = combat.offer(2.6, 0, 0, 10);

    assert.equal(spent.action, 3_000, 'reduced weight, not a ban');
    combat.committed(spent);
    roll = 0.1;
    step('BigDamageBack');
    step('Run');
    const yielding = combat.offer(2.6, 0, 0, 10);

    assert.equal(yielding.action, 3_006, 'the reduced row yields the ticket while cooling');
    combat.committed(yielding);
    step('Run', 900);
    assert.equal(combat.offer(2.6, 0, 0, 10)?.action, 3_000, 'full band weight returns as the cooldown expires');
});

test('a spent follow-up repeats while the phase-two hammer still needs its lane', (t) => {
    const { combat, step } = attempt();

    t.mock.method(Math, 'random', () => 0.95);

    /**
     * Revisit the same second stroke after using its first continuation.
     *
     * @returns {object} First safe continuation.
     */
    const follow = () => combat.follow(3_007, 58, 59, 3.2, 0, 6);
    const swipe = follow();

    assert.equal(swipe.action, 3_008);
    combat.committed(swipe);
    // ER has no continuation cooldown: the spent stroke still answers inside its lane.
    assert.equal(follow().action, 3_008);
    // The hammer alternative stays phase-gated and needs its own clearance either way.
    assert.equal(combat.follow(3_007, 58, 59, 3.8, 0, 6), undefined, 'no phase-one hammer');
    step('Walk', 1, 2);
    assert.equal(combat.follow(3_007, 58, 59, 3.8, 0, 6)?.action, 3_013);
    assert.equal(combat.follow(3_007, 58, 59, 3.8, 0, 3), undefined, 'hammer needs clearance');
});

test('a reserved opener waits for safe footing and facing without yielding to pressure', () => {
    const { combat, step } = attempt();

    combat.phaseTwo();
    combat.pressure = true;
    combat.guardPressure = true;
    step('Wait', 30, 1, 1, 1);
    assert.equal(combat.offer(2, 0, 0.76, 3), null);
    assert.equal(combat.offer(2, 0, 0, -0.1), null);
    assert.equal(combat.offer(2, -91, 0, 8), null);
    assert.equal(combat.offer(2, 160, 0, 8), null);

    for (const [range, angle, action] of [
        [0.8, 0, 3_026], [1.1, 50, 3_025], [2.5, 0, 3_025], [3.6, -50, 3_025],
        [4.5, 0, 3_026], [6, 0, 3_026], [7.5, -50, 3_026],
    ]) {
        combat.phaseTwo();
        assert.equal(combat.offer(range, angle, 0, 8)?.action, action);
        assert.equal(combat.transforming, false);
    }
});

test('a retreat can disarm a transition without spending it or accepting a stale pose', () => {
    const { combat, step } = attempt();

    combat.phaseTwo();
    const initial = combat.offer(6, 0, 0, 8);

    step('BackStep_Ed');
    assert.equal(combat.offer(12.744, 0, 0, 8), null);
    assert.equal(combat.reserved, undefined);
    step('Run');
    assert.equal(combat.offer(12.626, 0, 0, 8), null);
    assert.equal(combat.offer(6.5, 51, 0, 8), null);
    combat.committed(initial);
    assert.equal(combat.transforming, false);
    combat.exited(initial);
    step('Walk');
    assert.equal(combat.offer(6.5, 0, 0, 8), initial);
    combat.committed(initial);
    assert.equal(combat.transforming, true);
});

for (const crossing of ['offered', 'playing']) {
    test(`a 3025 already ${crossing} when HP crosses cannot trigger the reserved link`, () => {
        const { combat, step } = attempt();
        const ordinary = spectral.find((move) => move.action === 3_025);

        if (crossing === 'offered') {
            combat.phaseTwo();
        }

        combat.committed(ordinary);
        combat.phaseTwo();
        assert.equal(combat.transforming, false);
        assert.equal(combat.follow(3_025, 67, 68, 3, 0, 8), undefined);
        combat.exited(ordinary);
        step('Walk');
        assert.equal(combat.offer(3, 0, 0, 8)?.action, 3_025);
    });
}

test('a missed lead-in cue retries the hammer directly without protecting the gap', () => {
    const { combat, step } = attempt();

    combat.phaseTwo();
    const setup = combat.offer(2, 0, 0, 8);

    combat.committed(setup);
    assert.equal(combat.follow(3_025, 67, 68, 3, 110, 8), undefined);
    combat.exited(setup);
    combat.phaseTwo();
    step('Walk');
    assert.equal(combat.offer(2, 0, 0, 8)?.action, 3_026);
    assert.equal(combat.transforming, false);
});

test('two player retreats prompt earlier pursuit; boss movement alone must not', () => {
    for (const retreat of [false, true]) {
        const { combat, step } = attempt();

        for (let n = 0; n < 2; n++) {
            step('WeaponAttack', 35, 1, 1, 2);
            step('WeaponAttack', 15, 1, 1, 5, retreat);
            step('Walk', 10);
            assert.notEqual(combat.offer(5, 0, 0, 10)?.action, 3_019);

            if (!retreat || n === 0) {
                assert.notEqual(combat.offer(3, 0, 0, 10)?.action, 3_019);
            }
        }

        assert.equal(combat.suggest(5, 0, 0, 10), retreat ? 'jump' : null);

        if (retreat) {
            assert.equal(combat.offer(3, 0, 0, 4)?.action, 3_019);
            assert.notEqual(combat.offer(3, 0, 0, 3.9)?.action, 3_019);
            assert.notEqual(combat.offer(3, 56, 0, 4)?.action, 3_019);
            step('Walk', 90);
            assert.notEqual(combat.offer(3, 0, 0, 4)?.action, 3_019, 'the return opportunity expired');
        }
    }
});

test('lost progress and repeated requests do not manufacture the next beat', () => {
    const { combat, step } = attempt();
    const frame = step(triple, 39);

    combat.request(frame, triple, 'played');
    step(triple);
    assert.equal(combat.beat, null);
    step('Wait');
    const start = step('WeaponAttack');

    combat.observe(start + 39, 'WeaponAttack', 1, 1, 1 / 30, 3);
    assert.equal(combat.beat, null);
});
