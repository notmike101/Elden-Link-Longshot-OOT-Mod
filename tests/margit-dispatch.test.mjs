import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { Duel, margitCenter, margitRadius, margitReserve } from '../encounter/src/duel.ts';
import { bodyRules } from '../encounter/src/margit-motion.ts';
import { spectral } from '../encounter/src/margit-moves.ts';

import { actors, api, host, live, loadEntry, shapes } from './entry-host.mjs';

const cues = [];
const impacts = [];
const staffMarks = [];
let flare;
const recoils = [];

// Track both ends of a rotating stroke, not just the translation used by a flying dagger.
const { world } = api['longshot/gfx'];
const makeLine = world.line;

/**
 * Observe light attached to the grip separately from the single held mesh.
 *
 * @param {object} from - First endpoint.
 * @param {object} to - Second endpoint.
 * @param {object} [style] - Appearance validated by the host.
 * @returns {object} Movable stroke.
 */
world.line = (from, to, style) => Object.assign(makeLine(from, to, style), {
    from: { ...from }, to: { ...to },
    /**
     * Capture both ends as the hand turns.
     *
     * @param {object} a - First endpoint.
     * @param {object} b - Second endpoint.
     */
    setPoints(a, b) {
        this.from = { ...a };
        this.to = { ...b };
    },
});

/**
 * Require one weapon and only its attached light, never a second mesh or a landing ring.
 *
 * @param {string} weapon - Visible grip model.
 * @returns {Array<object>} Active light strokes.
 */
function heldWeapon(weapon) {
    const strokes = [...shapes].filter((shape) => shape.setPoints);
    const props = [...shapes].filter((shape) => !shape.setPoints);

    assert.deepEqual(props.map((shape) => shape.model), [`art/M2611da7a_Margit${weapon}.glb`]);
    assert.ok(strokes.length > 0, `missing held ${weapon} light`);
    const { x, y, z } = props[0].point;

    for (const { from, to } of strokes) {
        for (const point of [from, to]) {
            assert.ok(Math.hypot(point.x - x, point.y - y, point.z - z) <= (weapon === 'Dagger' ? 1.17 : 2.5));
        }
    }

    return strokes;
}

api['./margit-vfx.ts'] = {
    /**
     * Track the shared transition on the confirmed pose clock.
     *
     * @param {object} point - Current root.
     * @param {number} frame - Confirmed source sample.
     * @param {number} end - Last sample in the take.
     */
    rise(point, frame, end) {
        flare = { point, frame, end };
    },
    /** End the transition on body exit or disposal. */
    clearFlare() {
        flare = undefined;
    },
    /**
     * Record the staff independently of the damaging hammer.
     *
     * @param {object} point - Confirmed ground contact.
     */
    staffImpact(point) {
        staffMarks.push({ ...point });
    },
    /**
     * Capture impact locations independently of the renderer.
     *
     * @param {object} point - Ground strike in world space.
     * @param {boolean} [light] - Ordinary leap rather than the phase transition.
     */
    hammerImpact(point, light = false) {
        impacts.push({ point: { ...point }, light });
    },
    /** Release the attempt's remaining impacts. */
    clearImpact() {
        impacts.length = 0;
        staffMarks.length = 0;
    },
};

/**
 * Exercise the real selector without an optional animated-event observer.
 *
 * @param {string} feature - Feature identifier.
 * @returns {boolean} Whether the test host supplies the feature.
 */
api.longshot.has = (feature) => feature !== 'actors.animated';
api['./margit-audio.ts'] = {
    /**
     * Capture the progress consumed by weapon audio.
     *
     * @returns {object} Audio observer.
     */
    staffAudio: () => ({
        /**
         * Record only confirmed private progress.
         *
         * @param {object} _actor - Boss handle.
         * @param {string} _name - Slot command.
         * @param {number | null} _rate - Staff playback rate.
         * @param {object} [progress] - Private source samples.
         */
        update(_actor, _name, _rate, progress) {
            if (progress) {
                cues.push(progress);
            }
        },
        /** No actual voices exist in the simulated host. */
        clear() {
        },
    }),
};
/**
 * Distinguish downward terrain probes from the dagger's flight lane.
 *
 * @param {object} from - Probe start.
 * @param {object} to - Probe end.
 * @returns {Promise<object>} Native ray result.
 */
api['longshot/world'].ray = (from, to) => {
    if (from.x === to.x && from.z === to.z && from.y > to.y) {
        const y = host.floorProbe ? host.floorProbe(from) : margitCenter.y;

        return Promise.resolve(y === null
            ? { hit: false }
            : { hit: true, kind: 'ground', normal: { y: 0.98 }, position: { ...from, y } });
    }

    return Promise.resolve(host.shotRay ?? { hit: false, distance: 10 });
};

await loadEntry('../encounter/src/margit-controller.ts');
const { createStaffController } = await import('../encounter/src/margit-controller.ts');
const { StaffCombat } = await import('../encounter/src/margit-combat.ts');

/**
 * Drive the controller with observed native slot and joint samples.
 *
 * @param {object} t - Test context.
 * @param {number} range - Neutral spacing.
 * @param {number} [roll] - Chosen point in the eligible attack distribution.
 * @returns {object} The attempt and clock driver.
 */
function attempt(t, range, roll = 0.99) {
    t.mock.method(Math, 'random', () => roll);
    cues.length = 0;
    recoils.length = 0;
    const run = new Duel(false);

    run.begin();
    run.activate();
    const controller = run.own(createStaffController(run, undefined, () => {
    }));
    const rotation = { yaw: 0, pitch: 0, roll: 0 };
    const boss = { key: 'boss', frame: 0, actor: {}, position: margitCenter, onGround: true, rotation };
    const target = { ...margitCenter, z: margitCenter.z + range };
    const clock = { name: 'L_Spear', translation: { x: 0, y: 0, z: 0 } };
    const hand = { name: 'L_Dagger', rotation, translation: { x: 0, y: 1, z: 1 }, parent: -1 };
    let rules = [];
    const slot = { name: 'Walk', rate: 1 };
    let selector = 0;

    Object.assign(actors, {
        /**
         * Drive the clone's selector independently of the observed pose.
         *
         * @param {object} actor - Target body.
         * @param {string} name - Graph variable.
         * @param {number} action - Zero selects the native staff.
         * @returns {boolean} Accepted.
         */
        setAnimVar(actor, name, action) {
            assert.equal(actor, boss.actor);
            assert.equal(name, 'MargitAction');
            selector = action;

            return true;
        },
        /**
         * Enqueue the requested body reaction without prematurely changing the observed pose.
         *
         * @param {object} actor - Target body.
         * @param {number} body - Requested slot.
         * @param {string} name - Requested reaction.
         * @returns {boolean} Accepted.
         */
        play(actor, body, name) {
            assert.ok(!name.startsWith('Z_Margit') || /^Z_MargitStaff(3005|3011|3012|3020)$/.test(name), 'unregistered state');
            const leaf = name === 'WeaponAttack' && spectral.find((move) => move.action === selector);

            recoils.push([actor, body, leaf ? leaf.command : name]);

            return true;
        },
        /**
         * Record the slot release separately from any later native request.
         *
         * @param {object} actor - Target body.
         * @param {number} body - Requested slot.
         * @returns {boolean} Whether the slot could be cleared.
         */
        stopAnimation(actor, body) {
            const rule = rules.find((r) => r.key === boss.key && r.slot === body && r.name === 'Walk');
            const settling = slot.name === 'Z_SettleCrouch' || slot.name === 'Z_SettleRise';

            assert.ok(rule?.replace || settling, 'a valid redirect must precede slot release');
            assert.ok(!rules.some((r) => !r.name || (['Die', 'BigDamageBack'].includes(r.name) && r.replace)));
            assert.ok(!rules.some((r) => r.replace && /BackStep|JumpAttack/.test(r.name)),
                'a leap must retain its own takeoff and landing events');
            recoils.push([actor, body, settling ? slot.name : rule.replace]);

            return true;
        },
        /**
         * Return the sampled weapon and clock joints.
         *
         * @returns {Array<object>} Joint snapshots.
         */
        pose: () => [clock, hand, { ...hand, name: 'L_Sword' }, { ...hand, name: 'L_Hammer' }],
        /**
         * Report the injected native command.
         *
         * @returns {Array<object>} Body slot.
         */
        animation: () => [slot],
        /**
         * Observe the offered opener.
         *
         * @param {Array<object>} next - New native rules.
         * @returns {boolean} Registration succeeded.
         */
        setAnimationRules(next) {
            // Resolve the native request to its leaf for the move-by-move dispatch assertions.
            const leaf = spectral.find((move) => move.action === selector && move.weapon !== 'Staff');

            rules = next.map((rule) => {
                if (!rule.replace) {
                    return rule;
                }

                if (rule.replace.startsWith('Z_MargitStaff')) {
                    assert.equal(selector, 0);

                    return rule;
                }

                assert.equal(rule.replace, 'WeaponAttack');
                assert.ok(leaf);

                return { ...rule, replace: leaf.command };
            });

            return true;
        },
        /**
         * Retire the previous offer.
         *
         * @returns {boolean} Removal succeeded.
         */
        clearAnimationRules() {
            rules = [];

            return true;
        },
        /**
         * Apply a native movement request to its actual owner.
         *
         * @param {object} actor - Native handle.
         * @param {object} position - New world position.
         * @returns {boolean} Movement queued.
         */
        setPosition(actor, position) {
            if (actor === boss.actor) {
                boss.position = position;
            }

            for (const item of live.values()) {
                if (item.actor === actor) {
                    item.position = position;
                }
            }

            return true;
        },
        /**
         * A standalone hazard has no shooter to maintain linear velocity.
         *
         * @returns {boolean} No velocity write available.
         */
        setVelocity: () => false,
        /**
         * Accept a heading lock.
         *
         * @returns {boolean} Write queued.
         */
        setRotation: () => true,
    });
    /**
     * Advance one native sample and capture the next offer.
     *
     * @param {string} [name] - Body command.
     * @param {number} [action] - Source action suffix.
     * @param {number} [frame] - Source sample.
     * @param {number} [dt] - Elapsed seconds per sample.
     * @returns {Array<object>} Active rules.
     */
    const step = (name = 'Walk', action = 0, frame = 0, dt = 1 / 30) => {
        slot.name = name.startsWith('Z_Margit') && !name.startsWith('Z_MargitStaff') ? 'WeaponAttack' : name;
        boss.frame++;
        clock.translation = { x: frame / 1_000, y: action / 10_000, z: 0 };
        controller.revoke();
        assert.equal(selector, 0, 'unconsumed offers must not hijack a later staff attack');
        controller.update(boss, { ...target }, dt);

        return rules;
    };

    t.after(() => {
        run.reset();
        host.pending = null;
        delete host.shotRay;
        assert.deepEqual(impacts, []);
        assert.deepEqual(staffMarks, []);
        assert.equal(flare, undefined);
        delete host.floorProbe;
        assert.equal(shapes.size, 0);
        assert.equal(live.size, 0);
        assert.deepEqual(rules, []);
        assert.equal(selector, 0);
    });

    for (let index = 0; index < 16; index++) {
        step();
    }

    return { run, controller, step, rules, boss, target, hand };
}

/**
 * Close in on a pending ranged opener before the donor asks for an attack.
 *
 * @param {object} t - Test context.
 * @param {number} range - Separation at the attack request.
 * @param {number} [phase] - Phase at selection.
 * @returns {object} Attempt at the requested separation.
 */
function volley(t, range, phase = 1) {
    const duel = attempt(t, 8);

    duel.run.phase = phase;
    duel.step('BackStep');
    duel.step('Run');
    duel.target.z = margitCenter.z + range;
    duel.rules = duel.step('Run');

    return duel;
}

// 3027 owns tickets 50–99 of 230 on a closing stride at 5.2 m and 20–69 of 170 at 7.4 m.
const hammerRoll = 0.25;

test('every private entry finishes blending before its own aim lock', () => {
    for (const move of spectral) {
        const entries = move.action === 3_024 ? ['Turn', 'QuickTurn'] : ['Walk', 'WeaponAttack'];
        const rules = bodyRules('boss', entries, move);

        for (const name of entries) {
            const rule = rules.find((entry) => entry.name === name);

            assert.ok(rule.blend > 0 && rule.blend < move.lock, `${move.action} from ${name}`);
        }
    }
});

for (const [phase, roll, command] of [
    [1, 0.2, 'Z_MargitStaff3029'],
    [1, 0.99, 'Z_MargitThrow'],
    [2, hammerRoll, 'Z_MargitHammer3027'],
]) {
    test(`a grounded approach keeps ${command} on weapon starts and only throws on a new stride`, (t) => {
        const { step, run, target, boss } = attempt(t, phase === 2 ? 7.4 : 8, roll);

        run.phase = phase;
        step('BackStep');
        step('Run');
        target.z = margitCenter.z + 6.8;
        const rules = step('Run');

        assert.ok(rules.length <= 16);
        assert.equal(rules.find((r) => r.name === 'WeaponAttack')?.replace, command);

        assert.equal(rules.find((r) => r.name === 'Walk' && r.key === boss.key && r.slot === 0)?.replace, command);
        assert.equal(rules.find((r) => r.name === 'Run')?.replace, command === 'Z_MargitThrow' ? command : undefined);

        assert.ok(!rules.some((r) => (r.replace || r.cancel) && /JumpAttack|BackStep/.test(r.name)));

        // If native takeoff won the race, leave all three commands alone even before ground contact is lost.
        for (const name of ['JumpAttack_St', 'JumpAttack_Lp', 'JumpAttack']) {
            assert.ok(!step(name).some((r) => r.replace || r.cancel));
        }

        assert.deepEqual(recoils, []);
    });
}

test('an early neutral substitution answers at once and leaves native escapes alone', (t) => {
    const { rules, step, boss } = attempt(t, 3, 0);
    const link = { behaviour: 'BasicAttack', onGround: true };
    const target = boss;

    t.mock.method(api['longshot/player'].default, 'actor', () => link);
    t.mock.method(api['longshot/player'].default, 'target', () => target);
    step(rules[0].replace, 3_000, 2);
    link.behaviour = 'LockOnMove';

    /* C2 removed the port-added global neutral gap: the source Lua gates only per-move
       SetCoolTime (GT:119), so the first grounded neutral step already answers. ER's
       SetCoolTime reduces the spent 3000 to its fallback weight but never bans it, so the
       answer may be the same opener again. The old 23-step silence and the stance/target
       silences pinned the approach-delay lane the gap removal retired; the ordinary offer
       path never consulted the player stance or target lock. */
    const offered = step().filter((rule) => rule.replace);

    assert.ok(offered.some((rule) => rule.name === 'WeaponAttackChance'));
    assert.ok(offered.every((rule) => /Walk|Run|Weapon/.test(rule.name)));
    assert.deepEqual(recoils, []);
});

for (const enabled of [false, true]) {
    test(`detailed attack diagnostics follow developer mode: ${enabled}`, (t) => {
        t.mock.method(api['longshot/dev'].default, 'enabled', () => enabled);
        const info = t.mock.method(api['longshot/log'].default, 'info');
        const { step } = attempt(t, 3, 0);

        for (let index = 0; index < 60; index++) {
            step('Run');
        }

        step('Z_MargitStaff3000', 3_000, 2);
        const logged = new Set(info.mock.calls.map((call) => call.arguments[0]));

        for (const tag of ['spectral ctor', 'offer-in', 'offer-move', 'offer-gates', 'draw', 'anims', 'present']) {
            assert.equal(logged.has(`DIAG ${tag}`), enabled, tag);
        }
    });
}

test('a standing stride offer starts once, only when the issued command and pose agree', (t) => {
    const info = t.mock.method(api['longshot/log'].default, 'info');
    const { step, boss } = attempt(t, 3, 0);

    // An uninterrupted Run can hold one offer until the donor requests Walk.
    for (let index = 0; index < 30; index++) {
        assert.equal(step('Run').find((rule) => rule.name === 'Walk')?.replace, 'Z_MargitStaff3000');
    }

    assert.deepEqual(recoils, [], 'do not empty the body to manufacture a request');
    step('Z_MargitStaff3000');
    step('Z_MargitStaff3000');
    assert.deepEqual(cues, [], 'the new slot name alone does not confirm the attack');
    step('Z_MargitStaff3000', 3_000, 2);
    assert.ok(!step('Z_MargitStaff3000', 3_000, 5).some((rule) => rule.replace));
    assert.deepEqual(cues, [{ action: 3_000, previous: -1, frame: 2 }, { action: 3_000, previous: 2, frame: 5 }]);

    // Stay ineligible through the first diagnostic sample.
    while (boss.frame < 300) {
        step('BackStep');
    }

    const report = info.mock.calls.find((call) => call.arguments[0] === 'DIAG commit-chain');

    assert.deepEqual(report?.arguments.slice(1), ['offered', 1, 'issued', 1, 'committed', 1, 'clockMismatchFrames', 2]);
});

test('after a plunge the next safe stride can throw instead of another native jump', (t) => {
    const { step, target, boss } = attempt(t, 6.8, 0);

    assert.ok(!step('Run').some((rule) => rule.name === 'Run' && rule.replace));
    step('JumpAttack_St');
    step('JumpAttack_Lp');
    target.z = boss.position.z + 2;

    for (let frame = 0; frame < 71; frame++) {
        step('JumpAttack');
    }

    step('Walk');
    step('BackStep');
    target.z = boss.position.z + 8.63;
    const armed = step('BackStep_Ed');

    assert.equal(armed.find((rule) => rule.name === 'Run')?.replace, 'Z_MargitThrow');
    assert.ok(!armed.some((rule) => (rule.cancel || rule.replace) && /BackStep|JumpAttack/.test(rule.name)));
    assert.ok(!step('JumpAttack_St').some((rule) => rule.replace || rule.cancel));
    assert.deepEqual(recoils, []);
});

test('pressure can replace the next distant Run after a retreat, never a committed J1', (t) => {
    const { step, boss, controller, target } = attempt(t, 3, 0);

    for (let i = 0; i < 2; i++) {
        controller.guarded({ type: 'Player', reaction: 'held', frame: boss.frame, sourceKey: boss.key, ownerKey: boss.key });
        step('WeaponAttackChance');
    }

    step('BackStep');
    target.z = boss.position.z + 8.16;
    const rules = step('BackStep_Ed');

    assert.equal(rules.find((rule) => rule.name === 'Run')?.replace, 'Z_MargitThrow');
    assert.ok(!step('JumpAttack_St').some((rule) => rule.replace || rule.cancel));
    assert.deepEqual(recoils, []);
});

for (const [phase, expected] of [[1, 'Z_MargitKnife3014'], [2, 'Z_MargitSword3030']]) {
    test(`a grounded Walk after a spent J1 can commit ${expected} once without stealing the jump`, (t) => {
        const { step, boss, run } = attempt(t, 2.4);
        const link = { actor: {}, behaviour: 'LockOnMove', onGround: true };

        t.mock.method(api['longshot/player'].default, 'actor', () => link);
        t.mock.method(api['longshot/player'].default, 'target', () => boss);
        run.phase = phase;
        boss.life = 20;
        boss.behaviour = 'JumpAttack';
        step('JumpAttack_St');
        step('JumpAttack_Lp');

        for (let frame = 0; frame <= 24; ++frame) {
            step('JumpAttack');
        }

        boss.behaviour = 'Walk';
        assert.equal(step().find((r) => r.name === 'Walk')?.replace, expected);
        assert.deepEqual(recoils, []);
        step();
        step();
        assert.deepEqual(recoils, [[boss.actor, 0, expected]]);
    });
}

/**
 * Finish a missed J1. The Walk slot arrives one update before its Strafe donor.
 *
 * @param {object} t - Test context.
 * @returns {object} Live attempt and adjustable player state.
 */
function landedStrafe(t) {
    const fight = attempt(t, 2.4);
    const { step, boss } = fight;
    const link = { actor: {}, behaviour: 'JumpAttack', onGround: true };

    t.mock.method(api['longshot/player'].default, 'actor', () => link);
    t.mock.method(api['longshot/player'].default, 'target', () => boss);
    boss.life = 40;
    boss.behaviour = 'JumpAttack';
    step('JumpAttack_St');
    step('JumpAttack_Lp');

    for (let frame = 0; frame < 77; ++frame) {
        step('JumpAttack');
    }

    step('Walk');
    boss.behaviour = 'Strafe';

    return { ...fight, link };
}

for (const donor of ['Walk', 'Strafe']) {
    test(`post-J1 ${donor} waits for the player punish to finish before forcing a sustained Walk`, (t) => {
        const { step, boss, link } = landedStrafe(t);

        boss.behaviour = donor;
        step();
        step();
        step();
        assert.deepEqual(recoils, []);
        link.behaviour = 'LockOnMove';
        assert.equal(step().find((r) => r.name === 'Walk')?.replace, 'Z_MargitKnife3014');
        assert.deepEqual(recoils, []);
        step();
        step();
        assert.deepEqual(recoils, [[boss.actor, 0, 'Z_MargitKnife3014']]);
    });
}

test('a distant landing Walk still answers without the close punish check', (t) => {
    const { boss, step, target } = landedStrafe(t);

    boss.behaviour = 'Walk';
    target.z = boss.position.z + 9;
    step();
    step();
    step();
    assert.deepEqual(recoils, [[boss.actor, 0, 'Z_MargitThrow']]);
});

for (const loss of ['donor', 'airborne', 'jumping player', 'dodge', 'phase', 'gap', 'jump']) {
    test(`post-J1 Strafe cannot reuse a Walk offer across ${loss}`, (t) => {
        const { step, boss, link, run } = landedStrafe(t);

        link.behaviour = 'LockOnWait';
        step();
        boss.behaviour = loss === 'donor' ? 'Walk' : 'Strafe';
        boss.onGround = loss !== 'airborne';
        link.onGround = loss !== 'jumping player';
        link.behaviour = loss === 'dodge' ? 'SideStep' : 'LockOnWait';
        run.phase = loss === 'phase' ? 2 : 1;

        if (loss === 'gap') {
            boss.frame++;
        }

        step(loss === 'jump' ? 'JumpAttack_St' : 'Walk');
        boss.behaviour = 'Strafe';
        boss.onGround = true;
        link.onGround = true;
        link.behaviour = 'LockOnWait';
        step();
        assert.deepEqual(recoils, []);
    });
}

test('a phase-two backstep cannot start a hammer leap on Run before the donor commits to J1', (t) => {
    const { step, run, target } = attempt(t, 8, hammerRoll);

    run.phase = 2;
    target.z = margitCenter.z + 6.34;
    const rules = step('BackStep_Ed');

    assert.equal(rules.find((r) => r.name === 'WeaponAttack')?.replace, 'Z_MargitHammer3027');
    assert.ok(!rules.some((r) => r.replace && r.name === 'JumpAttack_St'));
    assert.ok(!step('Run').some((r) => r.name === 'Run' && (r.replace || r.cancel)));
    assert.ok(!step('JumpAttack_St').some((r) => r.replace || r.cancel));
    assert.deepEqual(recoils, []);
});

test('stride substitution expires at melee range even when the same throw remains eligible', (t) => {
    const { step, target } = volley(t, 6.8);

    target.z = margitCenter.z + 5;
    const rules = step('Run');

    assert.equal(rules.find((r) => r.name === 'WeaponAttack')?.replace, 'Z_MargitThrow');
    assert.ok(rules.some((r) => r.replace && ['Walk', 'Run'].includes(r.name)));
});

test('a ranged strike returns a displaced stride once and never redirects a native jump', (t) => {
    const { step, boss, rules } = volley(t, 6.8);
    const command = rules.find((r) => r.name === 'Run')?.replace;

    assert.equal(command, 'Z_MargitThrow');
    boss.behaviour = 'Run';

    for (const frame of [5, 9, 70, 71, 95]) {
        if (frame >= 71) {
            boss.behaviour = 'Strafe';
        }

        const next = step(command, 3_017, frame);

        assert.ok(!next.some((r) => (r.replace || r.cancel) && r.name.startsWith('JumpAttack')));
    }

    assert.deepEqual(recoils, [[boss.actor, 0, 'Walk']], 'resume the current strafe, not the run at throw entry');
});

for (const [donor, supported] of [['BackStep', true], ['Run', false]]) {
    test(`a trailing attack slot cannot force a stride over ${donor} without grounded control`, (t) => {
        const { step, boss } = volley(t, 6.8);

        step('Z_MargitThrow', 3_017, 5);
        boss.behaviour = donor;
        boss.onGround = supported;
        step('Z_MargitThrow', 3_017, 71);
        boss.onGround = true;
        step('Z_MargitThrow', 3_017, 72);
        assert.deepEqual(recoils, []);
    });
}

test('a late hammer recovery sample cannot start a crouch over a native retreat', (t) => {
    const { step, boss, controller } = attempt(t, 6.5);

    controller.phaseTwo();
    assert.equal(step()[0].replace, 'Z_MargitHammer3026');
    step('WeaponAttack', 3_026, 13);
    boss.behaviour = 'BackStep';
    step('WeaponAttack', 3_026, 199);
    step('BackStep');
    assert.deepEqual(recoils, []);
});

test('a displaced JumpAttack donor can finish instead of waiting on a looping Walk', (t) => {
    const { step, boss } = volley(t, 6.8);
    const release = t.mock.method(actors, 'stopAnimation', () => true);

    step('Z_MargitThrow', 3_017, 5);
    boss.behaviour = 'JumpAttack';
    step('Z_MargitThrow', 3_017, 71);
    step('JumpAttack_St');
    assert.equal(release.mock.callCount(), 1);
    assert.deepEqual(recoils, []);
});

test('a natural Run redirected to a distant throw stays planted through the windup', (t) => {
    const { step, boss } = attempt(t, 8.5);

    step('BackStep');
    const command = step('BackStep_Ed').find((r) => r.name === 'Run')?.replace;

    assert.equal(command, 'Z_MargitThrow');
    boss.behaviour = 'Run';
    step(command, 3_017, 5);
    const planted = boss.position;

    for (let frame = 6; frame < 23; frame++) {
        boss.position = { ...boss.position, z: boss.position.z + 0.07 };
        step(command, 3_017, frame);
        assert.deepEqual(boss.position, planted, 'a zero-distance retreat must not let Run carry the throw into J1 range');
    }
});

test('brief slope contact gaps cannot walk a volley into jump range during delayed position writes', (t) => {
    const { step, boss } = volley(t, 10.41);
    const origin = boss.position;
    const corrections = new Map();
    let peak = 0;

    boss.behaviour = 'Run';
    t.mock.method(actors, 'setPosition', (actor, point) => {
        if (actor === boss.actor) {
            assert.equal(boss.onGround, true);
            assert.equal(point.z, origin.z, 'never rebase the plant on accumulated Run displacement');
            assert.equal(point.y, origin.y, 'use the slope height at the planted Z, not the later Run step');
            corrections.set(boss.frame + 3, point.z);
        }

        return true;
    });
    step('Z_MargitThrow', 3_017, 5);

    for (let frame = 6; frame <= 71; frame++) {
        const z = (corrections.get(boss.frame + 1) ?? boss.position.z) + 0.107;
        const gap = frame >= 10 && (frame - 10) % 7 < (frame >= 31 ? 2 : 1);

        boss.onGround = !gap;
        boss.position = { ...origin, y: origin.y + 0.06 * (z - origin.z), z };
        peak = Math.max(peak, z - origin.z);
        step('Z_MargitThrow', 3_017, frame);
    }

    assert.ok(peak < 0.45, `grounded-reference drift: ${peak}`);
    assert.deepEqual(recoils, [[boss.actor, 0, 'Z_ResumeRun']], 'restore the running stride through its playable alias');
});

/**
 * Allow the donor jump to blend, never to be redirected, retimed or cancelled.
 *
 * @param {object} rule - Active animation rule.
 * @returns {boolean} Whether a private move interferes with a native interruption.
 */
function unsafeInterrupt(rule) {
    if (rule.name === 'JumpAttack_St') {
        return !!(rule.cancel || rule.replace || rule.rate !== undefined || !(rule.blend > 0));
    }

    return /BackStep|JumpAttack|Damage|Die/.test(rule.name);
}

for (const frame of [41.5, 61]) {
    test(`a native J1 can blend out of the staff windup at f${frame} without taking the follow-up`, (t) => {
        const { step, boss, target, rules } = staffOpener(t, 3_021, 3.8);
        const startup = rules.find((rule) => rule.name === 'JumpAttack_St');

        boss.behaviour = 'Strafe';
        target.z = boss.position.z + 5.95;
        const winding = step('Z_MargitStaff3021', 3_021, frame);
        const run = winding.find((rule) => rule.name === 'Run');

        assert.ok(frame < 61 ? run.cancel : run.replace === 'Z_MargitStaff3022');
        assert.ok(startup.blend > 0 && !startup.replace && !startup.cancel);
        assert.deepEqual(winding.find((rule) => rule.name === 'JumpAttack_St'), startup);
        boss.behaviour = 'Run';
        target.z = boss.position.z + 6.08;
        assert.ok(!step('JumpAttack_St').some((rule) => rule.cancel || rule.replace));
        assert.deepEqual(recoils, []);
    });
}

test('a planted windup keeps the same footing through delayed writes and two shallow contact gaps', (t) => {
    const { step, boss } = staffOpener(t, 3_021, 3);
    const origin = boss.position;
    const writes = new Map();

    boss.behaviour = 'Strafe';
    t.mock.method(actors, 'setPosition', (_actor, point) => {
        assert.ok(boss.onGround);
        writes.set(boss.frame + 3, point.x);

        return true;
    });

    for (let frame = 6; frame < 44; frame++) {
        boss.onGround = frame !== 10 && frame !== 11;
        boss.position = { ...origin, x: writes.get(boss.frame + 1) ?? boss.position.x + 0.07 };
        step('Z_MargitStaff3021', 3_021, frame);

        if (frame >= 15) {
            assert.equal(boss.position.x, origin.x);
        }
    }
});

for (const [action, start] of [[3_017, 5], [3_009, 28]]) {
    test(`${action} draws the retreating dagger at the rendered step but launches from the measured grip`, async (t) => {
        const { boss, step, hand } = action === 3_017 ? volley(t, 3.84) : attempt(t, 2.9, 55 / 130);

        if (action === 3_009) {
            step('Z_MargitStaff3011', 3_011, 36);
            step('Z_MargitStaff3011', 3_011, 37);
            assert.equal(recoils.at(-1)[2], 'Z_MargitKnife3009');
        }

        const writes = [boss.position, boss.position, boss.position];

        for (let frame = start; frame <= start + 10; frame++) {
            boss.position = writes.at(-3);
            const rendered = writes.at(-1);

            hand.translation.x += 0.01;
            step('WeaponAttack', action, frame);
            writes.push(boss.position);
            await setImmediate();

            if (frame >= start + 6) {
                heldWeapon('Dagger');
                const blade = [...shapes].find((shape) => !shape.setPoints);

                assert.deepEqual(blade.point, { x: rendered.x + hand.translation.x, y: rendered.y + 1, z: rendered.z + 1 });
            }
        }

        assert.ok(writes.at(-3).z > writes.at(-1).z + 0.1);
        boss.position = writes.at(-3);

        if (action === 3_009) {
            step('WeaponAttack', action, 58);
            await setImmediate();
        }

        const origin = boss.position;

        step('WeaponAttack', action, action === 3_017 ? 23 : 70);
        await setImmediate();
        assert.deepEqual(live.values().next().value.position, { x: origin.x + hand.translation.x, y: origin.y + 1, z: origin.z + 1 });
    });
}

for (const loss of ['air', 'BackStep', 'displacement', 'gap']) {
    test(`a retreat grip drops its last accepted root after ${loss}`, async (t) => {
        const { boss, step } = volley(t, 3.84);
        const origin = boss.position;

        for (const frame of [5, 8, 11]) {
            step('WeaponAttack', 3_017, frame);
            await setImmediate();
        }

        assert.ok(boss.position.z < origin.z);
        boss.position = { ...origin, x: origin.x + (loss === 'displacement' ? 1 : 0) };
        boss.frame += loss === 'gap' ? 1 : 0;
        boss.onGround = loss !== 'air';
        boss.behaviour = loss === 'BackStep' ? loss : 'Strafe';
        const measured = boss.position;

        step('WeaponAttack', 3_017, 11);
        heldWeapon('Dagger');
        const blade = [...shapes].find((shape) => !shape.setPoints);

        assert.equal(blade.point.z, measured.z + 1);
        step('Repel');
        assert.equal(shapes.size, 0);
    });
}

test('a delayed retreat plants at the last supported step, not the earlier actor snapshot', async (t) => {
    const { step, boss } = volley(t, 3.84);
    const origin = boss.position;
    const writes = new Map();

    boss.behaviour = 'Strafe';
    t.mock.method(actors, 'setPosition', (actor, point) => {
        if (actor === boss.actor) {
            writes.set(boss.frame + 3, point);
        }

        return true;
    });

    for (let frame = 5; frame <= 26; frame++) {
        if (frame > 5) {
            boss.position = writes.get(boss.frame + 1) ?? { ...boss.position, x: boss.position.x + 0.05 };
        }

        step('Z_MargitThrow', 3_017, frame);
        await setImmediate();
    }

    assert.ok(Math.abs(origin.z - boss.position.z - 1.96) < 0.01);
    assert.ok(Math.abs(origin.x - boss.position.x) < 0.01);
});

test('the resumed running stride still brakes at the arena edge', (t) => {
    const { step, boss } = attempt(t, 8);
    const edge = margitCenter.x + margitRadius - 1;

    boss.position = { ...margitCenter, x: edge };
    step('Z_ResumeRun');
    assert.ok(boss.position.x < edge);
});

test('a stalled Walk at staff range turns into the attack lane without moving through Link', (t) => {
    const { step, boss } = attempt(t, 2.505);
    const start = boss.position;

    boss.speed = 0;
    boss.rotation.yaw = -79;
    t.mock.method(actors, 'setRotation', (actor, rotation) => {
        assert.equal(actor, boss.actor);
        assert.ok(Math.abs(rotation.yaw - boss.rotation.yaw) <= 16);
        boss.rotation = rotation;

        return true;
    });

    for (let frame = 0; frame < 30; frame++) {
        step('Walk');
    }

    assert.ok(Math.abs(boss.rotation.yaw) < 30);
    assert.deepEqual(boss.position, start);
    assert.ok(step('Walk').some((rule) => rule.replace));
});

test('a stalled rear approach turns before stepping, even with a three-tick stride in flight', async (t) => {
    const { step, boss, target } = attempt(t, 7.8);
    const writes = [];
    const turns = t.mock.method(actors, 'setRotation', (_actor, rotation) => {
        boss.rotation = rotation;

        return true;
    });

    boss.speed = 0;
    step('BackStep');
    t.mock.method(actors, 'setPosition', (_actor, point) => {
        writes.push(point);

        return true;
    });

    for (let i = 0; i < 12 && !writes.length; i++) {
        step();
        await setImmediate();
    }

    assert.equal(writes.length, 1);
    target.z = boss.position.z - 7.8;
    step();
    step();
    assert.equal(writes.length, 1);
    boss.position = writes[0];

    for (let i = 0; i < 60 && writes.length === 1; i++) {
        step();
        await setImmediate();
    }

    assert.ok(turns.mock.callCount() > 1);
    assert.ok(Math.abs(boss.rotation.yaw) >= 150, 'the first assisted step faces the new lane');
    assert.equal(writes.length, 2);
    assert.ok(writes[1].z < writes[0].z);
    assert.equal(writes[1].x, writes[0].x, 'time spent aiming is not a blocked lane');
});

test('native travel away from Link does not trigger assisted pursuit or rotation', async (t) => {
    const { step, boss } = attempt(t, 8);
    const turns = t.mock.method(actors, 'setRotation');
    const writes = t.mock.method(actors, 'setPosition');

    boss.speed = 0;
    boss.rotation.yaw = 160;

    for (let i = 0; i < 24; i++) {
        boss.position = { ...boss.position, z: boss.position.z - 0.05 };
        step('Run');
        await setImmediate();
    }

    assert.equal(turns.mock.callCount(), 0);
    assert.equal(writes.mock.callCount(), 0);
});

test('a stalled close approach cannot step backward during its in-place turn', async (t) => {
    const { step, boss } = attempt(t, 3.7);
    const move = t.mock.method(actors, 'setPosition');

    step('BackStep');
    boss.speed = 0;
    boss.rotation.yaw = 145;
    t.mock.method(actors, 'setRotation', (_actor, rotation) => {
        boss.rotation = rotation;

        return true;
    });

    for (let i = 0; i < 30 && !move.mock.callCount(); i++) {
        step();
        await setImmediate();
    }

    assert.equal(move.mock.callCount(), 1);
    assert.ok(Math.abs(boss.rotation.yaw) <= 30);
});

test('a planted turn holds its side across the rear seam and eases into walking', (t) => {
    const { boss, target, step } = attempt(t, 4);
    const turns = t.mock.method(actors, 'setRotation');

    target.z -= 8;

    for (let i = 0; i < 5; i++) {
        target.x = boss.position.x + (i ? -0.2 : 0.01);
        step('QuickTurn');
    }

    const angles = turns.mock.calls.map(({ arguments: args }) => args[1].yaw);

    assert.ok(angles.length >= 3 && angles.every((yaw, i) => !i || yaw > angles[i - 1]));

    for (let i = 0; i < 23; i++) {
        step('QuickTurn');
    }

    const pivot = turns.mock.calls.at(-1).arguments[1].yaw;

    assert.ok(pivot > 145 && pivot < 184);
    boss.rotation = { ...boss.rotation, yaw: pivot - 8 };
    target.x = boss.position.x - 1.4;
    step('Walk');
    const eased = turns.mock.calls.at(-1).arguments[1].yaw;

    assert.ok(eased > pivot && eased - pivot <= 6);
    step('BackStep');
    assert.equal(turns.mock.calls.at(-1).arguments[1].yaw, eased);
});

for (const [turn, cancel, behaviour, gait] of [['Turn', 18, 'Run', 'Z_ResumeRun'], ['QuickTurn', 26, 'Strafe', 'Walk']]) {
    test(`${turn} returns a lost ${behaviour} stride only after planting and alignment`, (t) => {
        const { boss, step } = attempt(t, 10);
        const turns = t.mock.method(actors, 'setRotation');

        boss.life = 25;
        boss.behaviour = behaviour;

        for (let i = 0; i < cancel; i++) {
            step(turn);
        }

        boss.rotation.yaw = 80;
        step(turn);
        boss.rotation.yaw = 0;
        boss.onGround = false;
        step(turn);
        boss.onGround = true;
        boss.behaviour = 'Turn';
        step(turn);
        assert.deepEqual(recoils, []);

        boss.behaviour = behaviour;
        const writes = turns.mock.calls.length;

        step(turn);
        step(turn);
        step(gait);
        assert.deepEqual(recoils, [[boss.actor, 0, gait]]);
        assert.equal(turns.mock.calls.length, writes, 'do not carry the pivot yaw into the resumed stride');
    });

    test(`${turn} returns a displaced ${behaviour} at the first heading crossing, before the arc overshoots`, (t) => {
        const { boss, step } = attempt(t, 9.82);
        const turns = t.mock.method(actors, 'setRotation');

        boss.life = 25;
        boss.behaviour = 'Turn';
        boss.rotation.yaw = 51.42;
        step(turn);
        boss.behaviour = behaviour;
        boss.rotation.yaw = 11.27;
        step(turn);
        assert.deepEqual(recoils, []);
        const writes = turns.mock.callCount();

        boss.rotation.yaw = turn === 'QuickTurn' ? 0.02 : -2;
        step(turn);
        step(turn);
        assert.deepEqual(recoils, [[boss.actor, 0, gait]]);
        assert.equal(turns.mock.callCount(), writes);
    });

    test(`${turn} does not sweep past a narrow displaced ${behaviour} while the hammer is reserved`, (t) => {
        const { boss, step, controller } = attempt(t, 6.5);
        const turns = t.mock.method(actors, 'setRotation');

        controller.phaseTwo();
        assert.equal(step()[0].replace, 'Z_MargitHammer3026');
        boss.life = 25;
        boss.behaviour = 'Turn';
        boss.rotation.yaw = 14;
        step(turn);
        boss.behaviour = behaviour;
        boss.rotation.yaw = -0.4;
        const writes = turns.mock.callCount();

        step(turn);
        step(turn);
        assert.deepEqual(recoils, [[boss.actor, 0, gait]]);
        assert.equal(turns.mock.callCount(), writes);
    });

    test(`${turn} releases an aligned ${behaviour} even while Link circles inside three metres`, (t) => {
        const { boss, step, target } = attempt(t, 3);
        const stop = t.mock.method(actors, 'stopAnimation');

        boss.life = 25;
        boss.behaviour = behaviour;
        const turns = t.mock.method(actors, 'setRotation', (_actor, rotation) => {
            boss.rotation = rotation;

            return true;
        });

        for (let tick = 1; tick <= 120; tick++) {
            const angle = tick * Math.PI / 180;

            target.x = boss.position.x + 3 * Math.sin(angle);
            target.z = boss.position.z + 3 * Math.cos(angle);
            step(turn);

            if (tick <= cancel) {
                assert.deepEqual(recoils, []);
            }
        }

        assert.deepEqual(recoils, [[boss.actor, 0, gait]]);
        assert.equal(stop.mock.callCount(), 0);
        assert.equal(turns.mock.callCount(), cancel, 'discard the old pivot as soon as the stride is accepted');
    });

    test(`${turn} retains one cancel window across wide and close steering`, (t) => {
        const { boss, step, target } = attempt(t, 4.83);

        boss.life = 40;
        boss.behaviour = 'Turn';
        boss.rotation.yaw = 25;

        for (let tick = 0; tick < cancel; tick++) {
            if (tick === 10) {
                boss.behaviour = behaviour;
                target.z = boss.position.z + 3;
            }

            target.x += 0.06;
            const rules = step(turn);

            assert.ok(rules.some((rule) => rule.name === 'WeaponTripleAttackChance' && rule.cancel));
            assert.ok(!rules.some((rule) => rule.name === 'WeaponAttackChance'));
        }

        assert.deepEqual(recoils, []);
        boss.rotation.yaw = 27;
        target.x += 0.06;
        const rules = step(turn);

        assert.ok(rules.some((rule) => rule.name === 'WeaponTripleAttackChance' && !rule.cancel && !rule.replace));
        assert.deepEqual(recoils, [[boss.actor, 0, gait]]);
        boss.behaviour = 'ConsecutiveAttack';
        step('WeaponTripleAttackChance');
        assert.equal(recoils.length, 1);
    });
}

test('a spent QuickTurn cannot cancel native attacks again when a stalled donor leaves close range', (t) => {
    const { boss, step, target } = attempt(t, 3);

    boss.behaviour = 'Turn';
    boss.life = 40;

    for (let i = 0; i < 27; i++) {
        target.x += 0.06;
        step('QuickTurn');
    }

    target.z = boss.position.z + 12;

    for (let i = 0; i < 10; i++) {
        const rules = step('QuickTurn');

        assert.ok(rules.some((rule) => rule.name === 'WeaponAttackChance' && !rule.cancel && !rule.replace));
    }

    assert.deepEqual(recoils, []);
});

for (const outcome of ['stranded', 'native opener', 'reaction', 'air', 'gap', 'death']) {
    test(`a suppressed attack under QuickTurn recovers only its own stranded slot: ${outcome}`, (t) => {
        const { boss, step } = attempt(t, 7);
        const stop = t.mock.method(actors, 'stopAnimation');

        boss.life = 40;
        boss.behaviour = 'Strafe';
        assert.ok(step('QuickTurn').some((rule) => rule.name === 'WeaponAttack' && rule.cancel));
        boss.behaviour = 'BasicAttack';
        boss.frame += outcome === 'gap' ? 1 : 0;
        boss.life = outcome === 'death' ? 0 : 40;
        const slot = { 'native opener': 'WeaponAttack', reaction: 'Repel' }[outcome] ?? 'QuickTurn';

        for (let i = 1; i < 26; i++) {
            step(slot);
        }

        assert.deepEqual(recoils, []);
        boss.onGround = outcome !== 'air';
        const rules = step(slot);

        if (slot === 'QuickTurn' && boss.life) {
            assert.ok(!rules.some((rule) => rule.cancel));
        }

        assert.equal(recoils.length, outcome === 'stranded' ? 1 : 0);
        boss.onGround = true;
        step(slot);
        step(slot);
        assert.equal(stop.mock.callCount(), 0);
        assert.deepEqual(recoils, ['stranded', 'air'].includes(outcome) ? [[boss.actor, 0, 'NoGuardWait']] : []);
    });
}

test('a planted pivot keeps its attack mask while airborne or on an attacking donor', (t) => {
    const { boss, step } = attempt(t, 7);

    boss.life = 40;
    boss.behaviour = 'Wait';
    assert.ok(!step('Turn').some((rule) => rule.name === 'WeaponAttackChance'));
    boss.onGround = false;
    assert.ok(step('Turn').some((rule) => rule.name === 'WeaponAttackChance' && rule.cancel));
    boss.onGround = true;

    for (const behaviour of ['BasicAttack', 'ConsecutiveAttack', 'InterruptRepelled']) {
        boss.behaviour = behaviour;
        assert.ok(step('Turn').some((rule) => rule.name === 'WeaponAttackChance' && rule.cancel));
    }
});

test('crossing the target inside a reserved flank does not cut the planted turn', (t) => {
    const { boss, step, run } = attempt(t, 4.5);

    run.phase = 2;
    boss.life = 25;
    boss.behaviour = 'Turn';
    boss.rotation.yaw = 85;
    step('QuickTurn');
    boss.behaviour = 'Strafe';
    boss.rotation.yaw = -1;
    assert.ok(step('QuickTurn').some((rule) => rule.name === 'Walk' && rule.cancel));
    assert.deepEqual(recoils, []);
});

test('a stalled turn realigns a waiting gait instead of dropping its slot at the watchdog', (t) => {
    const { boss, step } = attempt(t, 10);
    const turns = t.mock.method(actors, 'setRotation');

    boss.life = 25;
    boss.behaviour = 'Walk';
    boss.rotation.yaw = 70;

    for (let i = 0; i < 37; i++) {
        step('Turn');
    }

    assert.deepEqual(recoils, []);
    const yaw = turns.mock.calls.at(-1).arguments[1].yaw;

    assert.ok(yaw < 70 && yaw >= 65, 'correct from the observed heading without snapping');
    boss.rotation.yaw = 20;
    step('Turn');
    assert.deepEqual(recoils, [[boss.actor, 0, 'Walk']]);
});

for (const [name, incoming, rate] of [['Turn', 'QuickTurn', 75 / 40], ['QuickTurn', 'Turn', 90 / 35]]) {
    test(`a planted ${name} lets the native single start before the donor reports JumpAttack`, (t) => {
        const { step, boss, target } = attempt(t, 7.6);

        boss.life = 31;
        boss.behaviour = 'Turn';
        boss.rotation.yaw = 80;

        for (let age = 0; age < 4; age++) {
            const rules = step(name);

            assert.ok(!rules.some((rule) => !rule.name || rule.name === 'WeaponAttackChance'));
            assert.ok(rules.some((rule) => rule.name === 'WeaponTripleAttackChance' && rule.cancel));
            assert.deepEqual(rules.find((rule) => rule.name === 'JumpAttack_St'),
                { key: boss.key, slot: 0, name: 'JumpAttack_St', blend: 14 });
        }

        target.z = boss.position.z + 3.4;
        boss.behaviour = 'JumpAttack';
        const rules = step('WeaponAttackChance');

        assert.ok(!rules.some((rule) => rule.cancel || rule.replace));
        assert.deepEqual(recoils, []);
    });

    test(`a native ${incoming} can correct a wide ${name} without releasing its other planted rules`, (t) => {
        const { step, boss, target } = attempt(t, 12);

        boss.life = 25;
        boss.behaviour = 'Turn';
        boss.rotation.yaw = -96;
        const rules = step(name);

        assert.equal(rules.find((rule) => rule.name === incoming && !rule.cancel)?.rate, rate);

        for (const blocked of [name, 'Walk', 'Run', 'WeaponAttack']) {
            assert.ok(rules.some((rule) => rule.name === blocked && rule.cancel));
        }

        target.z = boss.position.z + 4.5;
        assert.ok(step(name).some((rule) => rule.name === incoming && rule.cancel));
        assert.deepEqual(recoils, []);
    });
}

test('an expired wide Turn returns a waiting donor to idle without clearing the body on refusal', (t) => {
    const { step, boss } = attempt(t, 12);
    const stop = t.mock.method(actors, 'stopAnimation');
    const play = t.mock.method(actors, 'play', () => false, { times: 1 });

    boss.life = 25;
    boss.behaviour = 'Wait';
    boss.rotation.yaw = -94;

    for (let i = 0; i < 100; ++i) {
        step('Turn');
    }

    assert.equal(stop.mock.callCount(), 0);
    assert.equal(play.mock.calls[0].arguments[2], 'NoGuardWait');
    assert.deepEqual(recoils, [[boss.actor, 0, 'NoGuardWait']]);
});

test('a new pivot has its own watchdog and cannot release a dying or attacking donor', (t) => {
    const { boss, step } = attempt(t, 11);
    const stop = t.mock.method(actors, 'stopAnimation', () => true);

    boss.life = 25;
    boss.behaviour = 'Turn';

    for (let i = 0; i < 34; ++i) {
        step('Turn');
    }

    for (let i = 0; i < 30; ++i) {
        step('QuickTurn');
    }

    assert.equal(stop.mock.calls.length, 0);
    assert.deepEqual(recoils, []);

    for (let i = 0; i < 65; ++i) {
        step('QuickTurn');
    }

    assert.deepEqual(recoils, [[boss.actor, 0, 'NoGuardWait']]);

    for (const behaviour of ['JumpAttack', 'BackStep', 'BasicAttack', 'BigDamageBack', 'Run']) {
        boss.behaviour = behaviour;
        boss.life = behaviour === 'Run' ? 0 : 25;
        step('Turn');

        for (let i = 0; i < 95; ++i) {
            step('QuickTurn');
        }
    }

    assert.deepEqual(recoils, [[boss.actor, 0, 'NoGuardWait']]);
    assert.equal(stop.mock.callCount(), 0);
});

test('pressure after Repel leaves native Strafe alone and waits for a stalled stride to land', async (t) => {
    const { step, boss, run } = attempt(t, 3);
    const corrections = [];

    run.phase = 2;
    t.mock.method(actors, 'setPosition', (_actor, position) => {
        corrections.push(position);

        return true;
    });
    step('Repel');
    boss.behaviour = 'Strafe';

    for (let i = 0; i < 24; i++) {
        const x = boss.position.x - Math.min(0.05, Math.max(0, i - 1) * 0.005);

        boss.position = { ...boss.position, x };
        step('Walk');
        await setImmediate();
    }

    assert.deepEqual(corrections, [], 'a native stride must not be pulled back to a stale position');

    for (let i = 0; i < 20 && !corrections.length; i++) {
        step('Walk');
        await setImmediate();
    }

    assert.equal(corrections.length, 1, 'a genuinely stalled approach still gets help');
    step('Walk');
    step('Walk');
    assert.equal(corrections.length, 1, 'do not queue more writes against the same snapshot');
    boss.position = corrections[0];
    step('Walk');
    assert.ok(corrections[1].z > corrections[0].z, 'the next step starts at the confirmed position');
});

test('a stationary volley gives up its foothold after a real relocation or a drop', (t) => {
    const { step, boss } = volley(t, 8.41);
    const move = t.mock.method(actors, 'setPosition');

    step('Z_MargitThrow', 3_017, 5);
    boss.position = { ...boss.position, z: boss.position.z + 0.46 };
    step('Z_MargitThrow', 3_017, 6);
    boss.onGround = false;
    boss.position = { ...boss.position, y: boss.position.y - 0.5, z: boss.position.z + 0.2 };
    step('Z_MargitThrow', 3_017, 7);
    boss.onGround = true;
    step('Z_MargitThrow', 3_017, 8);
    assert.equal(move.mock.callCount(), 0);
});

test('no stride substitution starts off the ground or during donor jumps', (t) => {
    const { step, boss } = volley(t, 6.8);

    boss.onGround = false;
    assert.ok(!step('Run').some((r) => r.replace));
    boss.onGround = true;
    boss.behaviour = 'JumpAttack';
    assert.ok(!step('Run').some((r) => r.replace));
});

for (const room of [5.2, 3.2]) {
    test(`a closing volley with ${room} m of room needs a safe retreat`, (t) => {
        const { step, boss, target } = volley(t, 6.8);

        target.z = margitCenter.z + margitRadius - room;
        boss.position = { ...margitCenter, z: target.z - 6.8 };
        const rules = step('Run');

        assert.equal(rules.some((r) => r.name === 'Run' && r.replace === 'Z_MargitThrow'), room >= 5);
    });
}

test('a continuous Run with no fresh stride retains its body until genuine jump startup', (t) => {
    const { boss, step, target } = attempt(t, 12);

    boss.behaviour = 'Run';
    step('BackStep');

    for (const range of [8.91, 8.71, 7.8, 7.1]) {
        target.z = margitCenter.z + range;
        assert.equal(step('Run').find((r) => r.name === 'Run')?.replace, 'Z_MargitThrow');
        assert.deepEqual(recoils, [], 'an ongoing Run does not request another animation when stopped');
    }

    assert.ok(!step('JumpAttack_St').some((r) => r.replace || r.cancel));
    assert.deepEqual(recoils, []);
});

test('a melee plan cannot replace J1 before the chosen opener is in reach', (t) => {
    const { step, target } = attempt(t, 6.9, 0.01);

    target.z = margitCenter.z + 6.8;
    assert.ok(!step('Run').some((r) => r.replace));
    target.z = margitCenter.z + 3.5;
    assert.equal(step('Run').find((r) => r.name === 'WeaponAttack')?.replace, 'Z_MargitStaff3000');
});

test('a planned dagger arms only on the grounded stride inside its strike range', (t) => {
    const { step, boss, target } = attempt(t, 4.25, 0.55);

    // Phase one: tickets 60–89 of 130 belong to the dagger.
    assert.ok(!step('Run').some((rule) => rule.replace));
    target.z = boss.position.z + 2.61;
    assert.ok(!step('Walk').some((rule) => rule.replace));
    target.z = boss.position.z + 2.505;
    boss.onGround = false;
    assert.ok(!step('Walk').some((rule) => rule.replace));
    boss.onGround = true;
    assert.equal(step('Walk')[0].replace, 'Z_MargitKnife3014');
});

test('a private blade follows the confirmed clip, not elapsed updates or an unconfirmed rule', (t) => {
    const { rules, step } = attempt(t, 2);

    assert.equal(rules[0].replace, 'Z_MargitKnife3014');
    assert.ok(rules.every(({ key, slot, name, replace }) => key === 'boss' && slot === 0
        && (!replace || /Walk|Run|Weapon/.test(name))));
    const unconfirmed = step('WeaponAttack');

    assert.ok(unconfirmed.every(({ key, slot, replace }) => key === 'boss' && slot === 0 && !replace));
    assert.deepEqual(cues, []);
    step('WeaponAttack', 3_014, 2);
    step('WeaponAttack', 3_014, 12);
    assert.deepEqual(cues, [{ action: 3_014, previous: -1, frame: 2 }, { action: 3_014, previous: 2, frame: 12 }]);
    heldWeapon('Dagger');
    step('BigDamageBack');
    assert.equal(shapes.size, 0);
    assert.equal(cues.length, 2);
});

test('a new take owns the blend and windup, never a native escape or reaction', (t) => {
    const { step } = attempt(t, 2);

    for (const rules of [step('WeaponAttack'), step('WeaponAttack', 3_014, 8)]) {
        for (const name of ['Walk', 'QuickTurn', 'WeaponTripleAttackChance']) {
            assert.equal(rules.find((rule) => rule.name === name)?.cancel, true);
        }

        assert.ok(!rules.some((rule) => /BackStep|JumpAttack|BigDamageBack|Repel|Die/.test(rule.name)
            && (rule.cancel || rule.replace)));
    }

    const committed = step('WeaponAttack', 3_014, 20);

    assert.ok(committed.some((rule) => rule.name === 'Walk' && rule.cancel));
    assert.ok(!committed.some((rule) => rule.cancel && /Repel|BackStep|JumpAttack|Die/.test(rule.name)));
    step('Repel');
    assert.equal(shapes.size, 0);
});

test('a wrong selector clock cannot hold the donor past the blend', (t) => {
    const { step } = attempt(t, 2);

    for (let frame = 0; frame < 6; frame++) {
        step('WeaponAttack', 3_030, frame);
    }

    assert.ok(!step('WeaponAttack', 3_030, 6).some((rule) => rule.cancel));
    assert.deepEqual(cues, []);
});

test('a missing clip clock lets the drawn blade follow the hand without advancing the attack', (t) => {
    const { step, hand } = attempt(t, 2);

    step('WeaponAttack', 3_014, 12);
    const [stroke] = heldWeapon('Dagger');
    const x = stroke.from.x;
    const pose = actors.pose;

    t.mock.method(actors, 'pose', () => pose().filter((bone) => bone.name !== 'L_Spear'), { times: 1 });
    hand.translation.x += 0.2;
    step('WeaponAttack', 3_014, 13);
    assert.equal(heldWeapon('Dagger')[0], stroke);
    assert.ok(Math.abs(stroke.from.x - x - 0.2) < 0.001);
    assert.equal(cues.at(-1).frame, 12);
    step('WeaponAttack', 3_014, 14);
    assert.deepEqual(cues.at(-1), { action: 3_014, previous: 12, frame: 14 });
});

for (const loss of ['missing hand', 'unavailable pose']) {
    test(`an active dagger resumes on the next measured sample after two frames of ${loss}`, (t) => {
        const { step, hand } = attempt(t, 2);

        step('WeaponAttack', 3_014, 12);
        const [stroke] = heldWeapon('Dagger');
        const x = stroke.from.x;
        const pose = actors.pose;

        t.mock.method(actors, 'pose', () => loss === 'missing hand' ? pose().filter((bone) => bone.name !== 'L_Dagger') : null,
            { times: 2 });
        hand.translation.x += 0.2;

        for (const frame of [13, 14]) {
            step('WeaponAttack', 3_014, frame);
            assert.equal(cues.at(-1).frame, 12);

            if (loss === 'missing hand') {
                assert.equal(shapes.size, 0);
            } else {
                assert.equal(heldWeapon('Dagger')[0], stroke);
            }
        }

        step('WeaponAttack', 3_014, 15);
        assert.ok(Math.abs(heldWeapon('Dagger')[0].from.x - x - 0.2) < 0.001);
        assert.deepEqual(cues.at(-1), { action: 3_014, previous: 12, frame: 15 });
    });
}

test('a third unavailable pose retires the active dagger instead of leaving it suspended', (t) => {
    const { step } = attempt(t, 2);

    step('WeaponAttack', 3_014, 12);
    heldWeapon('Dagger');
    t.mock.method(actors, 'pose', () => null, { times: 3 });

    for (const frame of [13, 14, 15]) {
        step('WeaponAttack', 3_014, frame);
    }

    assert.equal(shapes.size, 0);
    step('WeaponAttack', 3_014, 16);
    assert.equal(shapes.size, 0);
    assert.equal(cues.at(-1).frame, 12);
});

test('a direct sword handoff cannot carry the old grip through a confirmed clock with no hand', (t) => {
    const { step, run } = attempt(t, 2.4);

    run.phase = 2;
    step();
    step('WeaponAttack', 3_030, 19);
    step('WeaponAttack', 3_030, 22);
    heldWeapon('Sword');
    const pose = actors.pose;

    t.mock.method(actors, 'pose', () => pose().filter((bone) => bone.name !== 'L_Sword'), { times: 1 });
    step('WeaponAttack', 3_033, 3);
    assert.equal(shapes.size, 0);
    assert.equal(cues.at(-1).action, 3_030);
    step('WeaponAttack', 3_033, 4);
    heldWeapon('Sword');
    assert.deepEqual(cues.at(-1), { action: 3_033, previous: -1, frame: 4 });
});

for (const loss of ['conflicting clock', 'slot', 'death', 'missing hand', 'refused play']) {
    test(`an unconfirmed dagger handoff cannot keep a floating grip after ${loss}`, (t) => {
        const { step, target, boss } = staffOpener(t, 3_014, 2.3);

        target.z = boss.position.z + 5.34;
        step('WeaponAttack', 3_014, 44);
        heldWeapon('Dagger');

        if (loss === 'refused play') {
            t.mock.method(actors, 'play', () => false);
        }

        step('');

        if (loss === 'missing hand') {
            const pose = actors.pose;

            t.mock.method(actors, 'pose', () => pose().filter((bone) => bone.name !== 'L_Dagger'));
        }

        boss.life = loss === 'death' ? 0 : 30;
        step(loss === 'slot' ? 'BackStep' : 'WeaponAttack', loss === 'conflicting clock' ? 3_030 : 0, 5);
        assert.equal(shapes.size, 0);
    });
}

test('a conflicting private clock during a long blend invalidates the old visual candidate', (t) => {
    const { step, run } = attempt(t, 2.3);

    run.phase = 2;
    step();

    for (let frame = 0; frame < 10; frame++) {
        step('WeaponAttack');
    }

    step('WeaponAttack', 3_014, 11);
    step('WeaponAttack', 3_030, 14);
    assert.equal(shapes.size, 0);
});

for (const loss of ['mask', 'clock', 'slot', 'rewind', 'gap', 'death']) {
    test(`a delayed replacement shows the confirmed sword but cannot keep it after ${loss}`, (t) => {
        const { step, run, boss } = attempt(t, 2.3);

        run.phase = 2;
        assert.equal(step()[0].replace, 'Z_MargitSword3030');

        for (let frame = 0; frame < 19; frame++) {
            const rules = step('WeaponAttack');

            if (frame >= 6) {
                assert.ok(!rules.some((rule) => rule.cancel), 'the blend cannot pin the donor');
            }

            assert.equal(shapes.size, 0);
        }

        step('WeaponAttack', 3_030, 14.11);
        const strokes = heldWeapon('Sword');

        step('WeaponAttack', 3_030, 22.04);
        assert.deepEqual(heldWeapon('Sword'), strokes);
        assert.deepEqual(recoils, [], 'visual recovery cannot create a continuation');
        assert.deepEqual(cues, []);
        boss.frame += loss === 'gap' ? 1 : 0;
        boss.life = loss === 'death' ? 0 : 19;
        const frame = { mask: 58, rewind: 15 }[loss] ?? 23;

        step(loss === 'slot' ? 'BackStep' : 'WeaponAttack', loss === 'clock' ? 3_014 : 3_030, frame);
        assert.equal(shapes.size, 0);
        step('WeaponAttack', 3_030, 24);
        assert.equal(shapes.size, 0);
    });
}

test('a dagger follows the hand across the empty slot and incoming 3015 blend without replaying 3014', (t) => {
    const { step, target, boss, hand } = staffOpener(t, 3_014, 2.3);

    target.z = boss.position.z + 5.34;
    step('WeaponAttack', 3_014, 43);
    step('WeaponAttack', 3_014, 44);
    const [stroke] = heldWeapon('Dagger');

    for (const name of ['', 'WeaponAttack', 'WeaponAttack', 'WeaponAttack']) {
        const x = stroke.from.x;

        hand.translation.x += 0.1;
        step(name);
        assert.equal(heldWeapon('Dagger')[0], stroke);
        assert.ok(stroke.from.x > x);
        assert.equal(cues.at(-1).action, 3_014);
    }

    step('WeaponAttack', 3_015, 4.14);
    assert.equal(heldWeapon('Dagger')[0], stroke);
    assert.deepEqual(cues.at(-1), { action: 3_015, previous: -1, frame: 4.14 });
    step('WeaponAttack', 3_015, 16);
    assert.equal(shapes.size, 0);
});

test('a close return after the second knife draws 3039 and releases its blade on interruption', (t) => {
    const { step, target, boss, rules } = attempt(t, 2);

    assert.equal(rules[0].replace, 'Z_MargitKnife3014');
    step('WeaponAttack', 3_014, 12);
    target.z = boss.position.z + 5;
    step('WeaponAttack', 3_014, 44);
    assert.equal(recoils.at(-1)[2], 'Z_MargitKnife3015');
    step('WeaponAttack', 3_015, 3);
    step('WeaponAttack', 3_015, 66);
    assert.equal(shapes.size, 0);
    target.z = boss.position.z + 2.4;
    step('WeaponAttack', 3_015, 67);
    assert.equal(recoils.at(-1)[2], 'Z_MargitKnife3039');
    step('WeaponAttack', 3_039, 3);
    assert.deepEqual(cues.at(-1), { action: 3_039, previous: -1, frame: 3 });
    heldWeapon('Dagger');
    step('BackStep');
    assert.equal(shapes.size, 0);
});

test('a tight rear punish catches the next turn or idle, never the jump or its live landing', (t) => {
    const { boss, step, target } = attempt(t, 2);

    // Adult Field f130719: 0.714 m behind a grounded NoGuardWait, 124.72 degrees off axis.
    target.x += 0.587;
    target.z = boss.position.z - 0.407;
    const rear = step('NoGuardWait');

    assert.equal(rear.find((rule) => rule.name === 'Turn')?.replace, 'Z_MargitStaff3024');
    boss.behaviour = 'JumpAttack';
    boss.onGround = false;
    step('JumpAttack_St');
    step('JumpAttack_Lp');
    boss.onGround = true;

    for (let frame = 0; frame < 24; frame++) {
        assert.ok(!step('JumpAttack').some((rule) => rule.replace));
    }

    // The native landing can finish into a turn or a redundant 62-frame wait.
    const late = step('JumpAttack');

    for (const name of ['Turn', 'QuickTurn', 'NoGuardWait']) {
        assert.equal(late.find((rule) => rule.name === name)?.replace, 'Z_MargitStaff3024');
    }

    assert.ok(!late.some((rule) => rule.replace && rule.name.startsWith('JumpAttack')));
    target.z = boss.position.z + 1;
    assert.ok(!step('JumpAttack').some((rule) => rule.replace), 'Link left the rear arc');
    target.z = boss.position.z - 1;
    boss.onGround = false;
    assert.ok(!step('JumpAttack').some((rule) => rule.replace));
    boss.onGround = true;
    step('JumpAttack');
    boss.behaviour = 'Wait';
    const windingUp = step('Z_MargitStaff3024', 3_024, 5);

    assert.ok(windingUp.some((rule) => rule.cancel && rule.name === 'NoGuardWait'));
    assert.ok(!windingUp.some((rule) => rule.cancel && rule.name.startsWith('JumpAttack')));
    assert.deepEqual(recoils, []);
});

test('rear pressure in landing recovery redirects the next turn without clearing a live body', (t) => {
    const { step, target } = attempt(t, 2);

    target.z -= 4;
    const armed = step('NoGuardWait');

    for (const turn of ['Turn', 'QuickTurn']) {
        assert.equal(armed.find((r) => r.name === turn)?.replace, 'Z_MargitStaff3024');
    }

    assert.ok(!armed.some((r) => !r.name || (r.replace && !r.name.endsWith('Turn'))));
    step('QuickTurn');
    assert.deepEqual(recoils, [], 'the native controller need not reissue an interrupted turn');
    step('Z_MargitStaff3024', 3_024, 25);
    assert.deepEqual(cues.at(-1), { action: 3_024, previous: -1, frame: 25 });
    assert.ok(!step('QuickTurn').some((r) => r.replace), 'no repeated swipe on exit');
});

test('a rear sweep winds up and crosses behind the planted body without tracking a dodge', (t) => {
    const { boss, step, target } = attempt(t, 2);
    const turns = t.mock.method(actors, 'setRotation');

    target.z -= 4;
    step('NoGuardWait');
    step('Z_MargitStaff3024', 3_024, 13);
    const arc = [];

    for (let frame = 14; frame <= 49; frame++) {
        target.x += 0.2;
        step('Z_MargitStaff3024', 3_024, frame);
        boss.rotation = turns.mock.calls.at(-1)?.arguments[1] ?? boss.rotation;
        arc.push(boss.rotation.yaw);
    }

    assert.ok(Math.max(...arc) > 150 && Math.min(...arc) < -110);
    assert.ok(arc.every((yaw, i) => !i || Math.abs(yaw - arc[i - 1]) < 21));
    assert.ok(arc[11] < -105 && arc[21] > 30, 'cross the rear during the native tail contact');
});

test('a completed tail cannot lock the native turn facing away from Link', (t) => {
    const { step, target, boss } = attempt(t, 2);

    target.z -= 4;
    step('NoGuardWait');
    step('Z_MargitStaff3024', 3_024, 25);
    const facing = t.mock.method(actors, 'setRotation');

    boss.rotation = { ...boss.rotation, yaw: 7 };
    step('Z_MargitStaff3024', 3_024, 30);
    const yaw = facing.mock.calls.at(-1).arguments[1].yaw;

    assert.ok(yaw < -30 && yaw > -80, 'the tail is still wound back before its reversal');
    step('Z_MargitStaff3024', 3_024, 57);
    boss.rotation = { ...boss.rotation, yaw: 12 };
    step('Z_MargitStaff3024', 3_024, 95);
    assert.equal(facing.mock.callCount(), 1, 'the donor must be free to finish its turn');
    assert.deepEqual(recoils, [[boss.actor, 0, 'QuickTurn']], 'resume the native turn once');
});

for (const outcome of ['Turn', 'Tail', 'Run', 'Die', 'JumpAttack_St']) {
    test(`a poise break resumes a displaced turn only if it is still owed: ${outcome}`, (t) => {
        const { step, target, boss, controller } = attempt(t, 2);

        boss.life = 34;
        boss.behaviour = 'Turn';
        target.z -= 4;
        step('NoGuardWait');

        for (let frame = 5; frame <= 54; frame++) {
            if (frame === 12 || frame === 33 || frame === 54) {
                boss.life -= 2;
                controller.damaged({ key: boss.key, frame: boss.frame, sourceKind: 'player', amount: 2, life: boss.life });
            }

            if (outcome === 'Turn') {
                step('Turn');
            } else {
                step('Z_MargitStaff3024', 3_024, frame);
            }
        }

        for (let i = 0; i < 33; i++) {
            step('BigDamageBack');
        }

        assert.deepEqual(recoils, [[boss.actor, 0, 'BigDamageBack']], 'preserve the full poise opening');
        boss.behaviour = outcome === 'Run' ? 'Run' : 'Turn';
        boss.life = outcome === 'Die' ? 0 : boss.life;
        boss.onGround = false;
        step(outcome === 'JumpAttack_St' ? outcome : 'BigDamageBack');
        assert.equal(recoils.length, 1, 'never turn in the air');
        boss.onGround = true;

        for (let i = 0; i < 10; i++) {
            step(outcome === 'JumpAttack_St' ? outcome : 'BigDamageBack');
        }

        const owed = outcome === 'Turn' || outcome === 'Tail';

        assert.deepEqual(recoils.slice(1), owed ? [[boss.actor, 0, 'QuickTurn']] : []);
    });
}

test('the staff landing keeps one foothold across two-tick floor gaps without overriding a real drop', async (t) => {
    const { boss, step } = attempt(t, 7.8, 0.2);
    const command = 'Z_MargitStaff3029';

    step('BackStep');
    step('Wait');
    step(command, 3_029, 12);
    await setImmediate();
    step(command, 3_029, 15);
    step(command, 3_029, 52);
    step(command, 3_029, 55);
    assert.equal(staffMarks.length, 1);
    const landed = boss.position;

    boss.behaviour = 'Run';
    const hold = t.mock.method(actors, 'setPosition');

    for (let frame = 58; frame < 93; frame++) {
        const tick = (frame - 58) % 7;

        boss.onGround = tick < 5;
        boss.position = { ...landed, z: landed.z + (frame === 58 ? 0 : (tick + 1) * 0.03) };
        const count = hold.mock.callCount();

        step(command, 3_029, frame);
        assert.equal(hold.mock.callCount(), count + Number(boss.onGround));

        if (boss.onGround) {
            assert.deepEqual(boss.position, landed);
        }
    }

    boss.onGround = true;
    const moved = { ...landed, z: landed.z + 0.2, y: landed.y - 0.16 };

    boss.position = moved;
    step(command, 3_029, 93);
    assert.deepEqual(boss.position, moved);
    assert.equal(staffMarks.length, 1);
});

test('a redirected Strafe cannot replay the height of a later uphill step at the planted foot', (t) => {
    const { boss, step } = staffOpener(t, 3_021, 3.8);
    const origin = boss.position;

    boss.behaviour = 'Strafe';
    boss.position = { ...origin, x: origin.x + 0.05, y: origin.y + 0.003 };
    step('Z_MargitStaff3021', 3_021, 49);
    assert.deepEqual(boss.position, origin);
    boss.position = { ...origin, x: origin.x + 1 };
    step('Z_MargitStaff3021', 3_021, 50);
    assert.equal(boss.position.x, origin.x + 1);
});

test('a fresh midrange staff leap hangs above its committed mark and recovers on the ground', async (t) => {
    const { boss, step, target } = attempt(t, 7.8, 0.2);

    step('BackStep');
    const rules = step('Wait');

    assert.equal(rules.find((r) => r.name === 'WeaponAttack')?.replace, 'Z_MargitStaff3029');
    assert.equal(rules.find((r) => r.name === 'Walk')?.replace, 'Z_MargitStaff3029');
    const mark = target.z;

    step('Z_MargitStaff3029', 3_029, 12);
    await setImmediate();
    step('Z_MargitStaff3029', 3_029, 15);
    assert.ok(boss.position.y > margitCenter.y);
    target.x += 5;

    for (let frame = 30; frame <= 46; frame++) {
        step('Z_MargitStaff3029', 3_029, frame);
        assert.ok(boss.position.y - margitCenter.y > 2.3);
    }

    const suspended = boss.position;

    step('Z_MargitStaff3029', 3_029, 52);
    assert.ok(boss.position.y - margitCenter.y > 1.5);
    assert.ok(boss.position.y < suspended.y && boss.position.z >= suspended.z,
        'the downswing descends without reversing through the committed lane');
    step('Z_MargitStaff3029', 3_029, 55);
    assert.ok(Math.abs(boss.position.z + 3.29 - mark) < 0.001);
    assert.ok(Math.abs(boss.position.x - 0.004 - margitCenter.x) < 0.001);
    assert.equal(boss.position.y, margitCenter.y);
    assert.ok(Math.abs(boss.position.x - target.x) > 4);
    assert.deepEqual(staffMarks, [{ ...margitCenter, z: mark }]);
    const recovery = step('Z_MargitStaff3029', 3_029, 79);

    assert.ok(recovery.some((r) => r.cancel && r.name === 'WeaponAttack'));
    assert.ok(recovery.some((r) => r.cancel && r.name === 'Intimidation'));
    assert.ok(!recovery.some((r) => r.cancel && /BackStep|JumpAttack|Damage|Die/.test(r.name)));
});

test('an evaded volley chains into a committed staff plunge without losing the second live dagger', async (t) => {
    const { step, boss, target, controller } = volley(t, 6);

    step('Z_MargitThrow', 3_017, 41);
    await setImmediate();
    step('Z_MargitThrow', 3_017, 53);
    await setImmediate();
    const [shot] = live.keys();

    step('Z_MargitThrow', 3_017, 57);
    assert.deepEqual(recoils, []);

    for (const frame of [58, 59, 65]) {
        const rules = step('Z_MargitThrow', 3_017, frame);

        assert.equal(rules.find((rule) => rule.name === 'Walk')?.replace, 'Z_MargitStaff3029');
        assert.ok(!rules.some((rule) => rule.name === 'Run' && rule.replace));
        assert.deepEqual(recoils, [], 'the throw must keep playing until the donor requests a stride');
    }

    step('Z_MargitStaff3029', 3_029, 12);
    await setImmediate();
    assert.ok(controller.ownsShot(shot, null));
    const z = target.z;

    target.z += 4;
    step('Z_MargitStaff3029', 3_029, 15);
    step('Z_MargitStaff3029', 3_029, 40);
    assert.ok(boss.position.y > margitCenter.y + 2.5);
    step('Z_MargitStaff3029', 3_029, 55);
    assert.ok(Math.abs(boss.position.z + 3.29 - z) < 0.001);
    assert.equal(boss.position.y, margitCenter.y);
    const landed = boss.position;

    for (let frame = 56; frame < 147; frame++) {
        // Walk still supplies a native 5 cm stride even while its body slot shows the plunge.
        boss.position = { ...boss.position, x: boss.position.x + 0.05 };
        step('Z_MargitStaff3029', 3_029, frame);
    }

    assert.ok(Math.abs(boss.position.x - landed.x) < 0.06, 'the planted recovery cannot drift across the field');
    step('Z_MargitStaff3029', 3_029, 147);
    assert.deepEqual(recoils, []);
    step('Z_MargitStaff3029', 3_029, 148);
    step('Z_MargitStaff3029', 3_029, 182);
    assert.deepEqual(recoils, [[boss.actor, 0, 'Z_SettleCrouch']], 'settle without a competing stride');
});

test('the long windup converts once into a straight advancing double cut on retreat', async (t) => {
    const { step, boss, target } = attempt(t, 3.5);

    target.x += 2.6;
    step();
    step('Z_MargitStaff3021', 3_021, 60);
    target.x = boss.position.x;
    target.z = boss.position.z + 7;
    const rules = step('Z_MargitStaff3021', 3_021, 61);

    assert.equal(rules.find((rule) => rule.name === 'Walk')?.replace, 'Z_MargitStaff3022');
    assert.ok(rules.every((rule) => !rule.replace || (rule.blend > 0 && rule.blend < 6)));
    assert.deepEqual(recoils, []);
    const origin = boss.position;

    for (let frame = 6; frame <= 34; frame++) {
        step('Z_MargitStaff3022', 3_022, frame);
        target.x += 0.25;
        await setImmediate();
    }

    assert.equal(boss.position.x, origin.x);
    assert.ok(boss.position.z > origin.z + 3);
    assert.deepEqual(recoils, []);
});

/**
 * Begin a particular opener, then leave every continuation to the combat controller.
 *
 * @param {object} t - Test context.
 * @param {number} [action] - Opener.
 * @param {number} [range] - Separation at the cue.
 * @returns {object} Attempt on the confirmed clock.
 */
function staffOpener(t, action = 3_006, range = 3.84) {
    const duel = attempt(t, range);
    const move = spectral.find((candidate) => candidate.action === action);
    const offer = t.mock.method(StaffCombat.prototype, 'offer', () => move);

    duel.step();
    offer.mock.restore();
    duel.step(move.command, action, 5);
    assert.equal(cues.at(-1).action, action);

    return duel;
}

test('the 4.18 m volley queues 3005 on f26 and the standing hammer on f51 without losing the dagger', async (t) => {
    const { step, boss, controller, rules } = volley(t, 4.18, 2);

    assert.equal(rules[0].replace, 'Z_MargitThrow');
    step('WeaponAttack', 3_017, 11);
    await setImmediate();
    step('WeaponAttack', 3_017, 23);
    await setImmediate();
    const [shot] = live.keys();
    const roll = t.mock.method(Math, 'random');
    const spend = t.mock.method(StaffCombat.prototype, 'committed');

    step('WeaponAttack', 3_017, 25);
    assert.deepEqual(recoils, []);

    for (const held of [step('WeaponAttack', 3_017, 26), step('WeaponAttack', 3_017, 27), step('Z_MargitStaff3005', 3_017, 28)]) {
        assert.ok(held.some((rule) => rule.name === 'Walk' && rule.cancel));
        assert.ok(!held.some((rule) => rule.replace || unsafeInterrupt(rule)));
    }

    assert.deepEqual(recoils, [[boss.actor, 0, 'Z_MargitStaff3005']]);
    assert.equal(spend.mock.callCount(), 0);
    step('Z_MargitStaff3005', 3_005, 4);
    assert.deepEqual(cues.at(-1), { action: 3_005, previous: -1, frame: 4 });
    assert.ok(controller.ownsShot(shot, boss.key));
    step('Z_MargitStaff3005', 3_005, 50);
    assert.equal(recoils.length, 1);
    step('Z_MargitStaff3005', 3_005, 51);
    assert.deepEqual(recoils.at(-1), [boss.actor, 0, 'Z_MargitHammer3013']);
    step('WeaponAttack', 3_013, 3);
    step('WeaponAttack', 3_013, 59);
    assert.deepEqual(impacts, []);
    step('WeaponAttack', 3_013, 60);
    step('WeaponAttack', 3_013, 61);
    assert.equal(impacts.length, 1);
    assert.equal(boss.position.y, margitCenter.y);
    assert.deepEqual(spend.mock.calls.map(({ arguments: [move, linked] }) => [move.action, linked]), [[3_005, true], [3_013, true]]);
    assert.equal(roll.mock.callCount(), 0);
});

for (const outcome of ['escape', 'hit', 'refusal', 'BackStep', 'Repel', 'Die', 'second throw']) {
    test(`an issued 3005 tracks the body, not a fresh range check: ${outcome}`, (t) => {
        const { step, boss, target, controller } = volley(t, 4.18, 2);
        const child = 'Z_MargitStaff3005';
        const refused = outcome === 'refusal';
        const play = refused ? t.mock.method(actors, 'play', () => false) : t.mock.method(actors, 'play');

        step('WeaponAttack', 3_017, 25);
        const spend = t.mock.method(StaffCombat.prototype, 'committed');
        const rule = step('WeaponAttack', 3_017, 26).find((entry) => entry.name === 'Walk');

        assert.equal(refused ? rule.replace : rule.cancel, refused ? child : true);
        target.z = boss.position.z + 4.45;

        if (outcome === 'hit') {
            controller.damaged({ type: 'Player', frame: boss.frame, sourceKey: boss.key, ownerKey: boss.key, amount: 0 });
        }

        assert.ok(!step('WeaponAttack', 3_017, 27).some((entry) => entry.replace));
        const accepted = outcome === 'escape' || outcome === 'hit';

        if (outcome === 'second throw') {
            step('WeaponAttack', 3_017, 53);
        } else if (!accepted && !refused) {
            step(outcome);
        }

        step(child, 3_017, 28);
        assert.equal(spend.mock.callCount(), 0);
        step(child, 3_005, 4);
        step(child, 3_005, 50);
        assert.equal(spend.mock.callCount(), accepted ? 1 : 0);
        assert.deepEqual(play.mock.calls.map((call) => call.arguments[2]), [child]);
        target.z = boss.position.z + 4;
        step(child, 3_005, 51);
        assert.equal(recoils.some((entry) => entry[2] === 'Z_MargitHammer3013'), outcome === 'escape');
    });
}

test('a refused 3005 waits for a donor only until the second throw', (t) => {
    const { step } = volley(t, 4.18, 2);
    const play = t.mock.method(actors, 'play', () => false);

    step('WeaponAttack', 3_017, 25);

    for (const frame of [26, 27, 52]) {
        assert.equal(step('WeaponAttack', 3_017, frame)[0].replace, 'Z_MargitStaff3005');
    }

    assert.ok(!step('WeaponAttack', 3_017, 53).some((rule) => rule.replace));
    step('Z_MargitStaff3005', 3_005, 3);
    assert.equal(cues.at(-1).action, 3_017);
    assert.deepEqual(play.mock.calls.map((call) => call.arguments[2]), ['Z_MargitStaff3005']);
    assert.deepEqual(recoils, []);
});

test('a refused charge has no stride fallback and cannot retry on a later pulse', (t) => {
    const { step } = staffOpener(t, 3_004, 2.4);
    const play = t.mock.method(actors, 'play', () => false);

    for (const frame of [41, 47, 54]) {
        assert.ok(!step('WeaponAttack', 3_004, frame).some((rule) => rule.replace));
    }

    assert.deepEqual(play.mock.calls.map((call) => call.arguments[2]), ['Z_MargitStaff3020']);
    assert.deepEqual(recoils, []);
});

for (const refused of [false, true]) {
    test(`a hammer with six metres of room chooses 3011 once (refused: ${refused})`, (t) => {
        const { step, run, boss, target } = staffOpener(t, 3_010, 5);

        run.phase = 2;
        target.z = margitCenter.z + margitRadius - 6;
        boss.position = { ...target, z: target.z - 5 };
        const play = refused ? t.mock.method(actors, 'play', () => false) : t.mock.method(actors, 'play');

        for (const frame of [93, 94]) {
            const rule = step('WeaponAttack', 3_010, frame).find((entry) => entry.name === 'Run');

            assert.equal(refused ? rule.replace : rule.cancel, refused ? 'Z_MargitStaff3011' : true);
        }

        assert.deepEqual(play.mock.calls.map((call) => call.arguments[2]), ['Z_MargitStaff3011']);
        step('Z_MargitStaff3011', 3_011, 3);
        assert.deepEqual(cues.at(-1), { action: 3_011, previous: -1, frame: 3 });
    });
}

for (const outcome of ['confirmed', 'wrong clock', 'retreat', 'expired refusal', 'lost lane']) {
    test(`3011 plays 3012 once at f34 without spending on a stale pose: ${outcome}`, (t) => {
        const { step, target, boss } = attempt(t, 2.9, 55 / 130);
        const parent = 'Z_MargitStaff3011';
        const child = 'Z_MargitStaff3012';

        step(parent, 3_011, 33);
        assert.equal(cues.at(-1)?.action, 3_011);
        const spend = t.mock.method(StaffCombat.prototype, 'committed');
        const refused = outcome === 'expired refusal' || outcome === 'lost lane';
        const play = refused ? t.mock.method(actors, 'play', () => false, { times: 1 }) : t.mock.method(actors, 'play');
        const stop = t.mock.method(actors, 'stopAnimation');
        const rule = step(parent, 3_011, 34).find((entry) => entry.name === 'Walk');

        assert.equal(refused ? rule.replace : rule.cancel, refused ? child : true);
        assert.equal(play.mock.calls[0].arguments[2], child);

        if (refused) {
            assert.equal(step(parent, 3_011, 68)[0].replace, child);
            target.z = boss.position.z + (outcome === 'lost lane' ? 6.1 : 3);
            assert.ok(!step(parent, 3_011, outcome === 'lost lane' ? 68.5 : 69).some((entry) => entry.replace));
        } else if (outcome === 'retreat') {
            step('BackStep');
        } else {
            for (let frame = 35; frame < (outcome === 'confirmed' ? 37 : 42); frame++) {
                step(child, 3_011, frame);
            }
        }

        assert.equal(spend.mock.callCount(), 0);
        step(child, 3_012, 3);
        step(child, 3_012, 4);
        assert.equal(spend.mock.callCount(), outcome === 'confirmed' ? 1 : 0);
        assert.equal(play.mock.calls.filter((call) => call.arguments[2] === child).length, 1);
        assert.equal(stop.mock.callCount(), 0);
    });
}

for (const [parent, cue, range, child] of [[3_006, 52, 3.84, 3_007], [3_011, 34, 5.8, 3_012]]) {
    test(`${parent} preserves the parent until a natural stride accepts ${child}`, (t) => {
        const { step } = staffOpener(t, parent, range);
        const roll = t.mock.method(Math, 'random', () => 0);
        const play = t.mock.method(actors, 'play', () => false);
        let stride;

        for (const frame of [cue, cue + 1, cue + 10]) {
            const rules = step(`Z_MargitStaff${parent}`, parent, frame);

            stride = rules.find((rule) => rule.name === 'Walk')?.replace;
            assert.equal(stride, `Z_MargitStaff${child}`);
            assert.ok(!rules.some((rule) => rule.name === 'Repel' || unsafeInterrupt(rule)));
            assert.equal(cues.at(-1).frame, frame);
        }

        assert.equal(play.mock.callCount(), child === 3_012 ? 1 : 0);
        assert.equal(roll.mock.callCount(), 0);
        assert.deepEqual(recoils, []);
        step(stride, parent, cue + 11);
        assert.equal(cues.at(-1).action, parent);
        step(stride, child, 5);
        assert.deepEqual(cues.at(-1), { action: child, previous: -1, frame: 5 });
    });
}

for (const frame of [83, 84, 104]) {
    test(`a natural 3007 request can still win at 3006 f${frame}`, (t) => {
        const { step } = staffOpener(t);
        const spend = t.mock.method(StaffCombat.prototype, 'committed');
        const roll = t.mock.method(Math, 'random');

        for (const source of [52, 83, frame]) {
            const rules = step('Z_MargitStaff3006', 3_006, source);

            assert.equal(rules.find((rule) => rule.name === 'Walk')?.replace, 'Z_MargitStaff3007');
        }

        assert.deepEqual(recoils, []);
        assert.equal(roll.mock.callCount(), 0);
        step('Z_MargitStaff3007', 3_006, frame);
        assert.equal(spend.mock.callCount(), 0);
        step('Z_MargitStaff3007', 3_007, 4);
        step('Z_MargitStaff3007', 3_007, 45);
        assert.equal(spend.mock.callCount(), 1);
        assert.deepEqual(cues.at(-1), { action: 3_007, previous: 4, frame: 45 });
    });
}

for (const donor of ['BasicAttack', 'ConsecutiveAttack']) {
    test(`a spent volley returns ${donor} to native pursuit when Link retreats beyond attack range`, (t) => {
        const { step, boss, target } = volley(t, 6.8);
        const release = t.mock.method(actors, 'stopAnimation', () => true);

        boss.behaviour = donor;
        boss.life = 40;
        step('Z_MargitThrow', 3_017, 5);
        step('Z_MargitThrow', 3_017, 71);
        target.z = boss.position.z + 11;

        for (let tick = 0; tick < 30; tick++) {
            assert.ok(!step().some((rule) => rule.replace), 'do not bypass the dagger cooldown');
        }

        assert.equal(release.mock.callCount(), 1);
        step('Run');
        step('JumpAttack_St');
        assert.deepEqual(recoils, [[boss.actor, 0, 'Walk']]);
    });

    test(`contact on 3000 releases one owned ${donor} Walk only when the sword is in range`, (t) => {
        const { step, boss, target, run, controller } = staffOpener(t, 3_000, 3);

        boss.behaviour = donor;
        boss.life = 25;
        run.phase = 2;
        step('Z_MargitStaff3000', 3_000, 30);
        controller.damaged({ type: 'Player', frame: boss.frame, sourceKey: boss.key, ownerKey: boss.key, amount: 3 });
        step('Z_MargitStaff3000', 3_000, 72);
        const roll = t.mock.method(Math, 'random', () => 0.99);

        for (const gap of [4.24, 4.1, 3.8, 3.31]) {
            target.z = boss.position.z + gap;
            assert.ok(!step().some((rule) => rule.replace));
        }

        assert.deepEqual(recoils, [[boss.actor, 0, 'Walk']]);
        target.z = boss.position.z + 3.29;
        assert.equal(step()[0].replace, 'Z_MargitSword3030');
        step();
        step();
        assert.equal(roll.mock.callCount(), 1);
        assert.deepEqual(recoils.slice(1), [[boss.actor, 0, 'Z_MargitSword3030']]);
        step('WeaponAttack', 3_000, 73);
        assert.equal(cues.at(-1).action, 3_000);
        step('WeaponAttack', 3_030, 5);
        assert.equal(cues.at(-1).action, 3_030);
    });
}

test('a late first pose cannot pin an unconfirmed attack to an unowned Walk', (t) => {
    const { step, boss } = volley(t, 6.8);

    boss.behaviour = 'BasicAttack';
    boss.life = 40;
    step('Z_MargitThrow', 3_017, 71);
    assert.deepEqual(recoils, []);
});

test('an expired cane recovery waits for support when the player is out of reach', (t) => {
    const { step, boss, target } = staffOpener(t, 3_000, 3);
    const release = t.mock.method(actors, 'stopAnimation', () => true);

    boss.behaviour = 'ConsecutiveAttack';
    boss.life = 35;
    step('Z_MargitStaff3000', 3_000, 72);
    target.y += 1;

    for (let tick = 1; tick < 12; tick++) {
        step();
    }

    boss.onGround = false;
    step();
    assert.equal(release.mock.callCount(), 0);
    boss.onGround = true;
    step();
    step('');
    step('');
    assert.equal(release.mock.callCount(), 1);
    assert.deepEqual(recoils.map((entry) => entry[2]), ['Walk', 'NoGuardWait']);
});

for (const [x, z, expected] of [[4.13e-8, 4.52e-10, 'NoGuardWait'], [0, -0.2, 'Walk']]) {
    test(`a BasicAttack donor at (${x}, ${z}) m/s recovers into ${expected}`, (t) => {
        const { step, boss } = staffOpener(t, 3_000, 3);

        boss.behaviour = 'BasicAttack';
        boss.life = 35;
        boss.velocity = { x, y: 0.08, z };
        step('Z_MargitStaff3000', 3_000, 72);
        assert.deepEqual(recoils, [[boss.actor, 0, expected]]);
    });
}

test('an immobile attack donor plants through recovery and releases on the original clock', (t) => {
    const { step, boss, target } = staffOpener(t, 3_000, 3);
    const release = t.mock.method(actors, 'stopAnimation', () => true);

    boss.behaviour = 'ConsecutiveAttack';
    boss.life = 35;
    boss.velocity = { x: 0, y: 0, z: 0 };
    step('Z_MargitStaff3000', 3_000, 72);
    assert.deepEqual(recoils, [[boss.actor, 0, 'NoGuardWait']]);
    target.y += 1;

    for (let tick = 1; tick < 12; tick++) {
        step('NoGuardWait');
    }

    assert.equal(release.mock.callCount(), 0);
    step('NoGuardWait');
    assert.equal(release.mock.callCount(), 1);
});

test('an expired staff reservation still releases its recovery Walk and fills a delayed vacancy only once', (t) => {
    const { step, boss } = staffOpener(t);

    boss.behaviour = 'ConsecutiveAttack';
    assert.equal(step('Z_MargitStaff3006', 3_006, 52)[0].replace, 'Z_MargitStaff3007');
    step('Z_MargitStaff3006', 3_006, 105);
    const opener = step()[0].replace;

    assert.ok(opener && opener !== 'Z_MargitStaff3007');
    step();
    step();
    step('');
    step('');
    step();
    assert.deepEqual(recoils.map((entry) => entry[2]), ['Walk', opener, 'NoGuardWait']);
});

for (const ticks of [1, 8]) {
    test(`the same attack Walk waits through ${ticks} unsupported samples before releasing once`, (t) => {
        const { step, boss } = staffOpener(t, 3_000, 3);
        const stop = t.mock.method(actors, 'stopAnimation');

        boss.behaviour = 'BasicAttack';
        boss.life = 35;
        step('Z_MargitStaff3000', 3_000, 72);
        boss.onGround = false;

        for (let i = 0; i < ticks; i++) {
            assert.ok(!step().some((rule) => rule.replace));
        }

        assert.deepEqual(recoils, [[boss.actor, 0, 'Walk']]);
        boss.onGround = true;
        const opener = step().find((rule) => rule.name === 'Walk')?.replace;

        assert.ok(opener);
        step();
        assert.equal(stop.mock.callCount(), 1);
        boss.onGround = false;
        step('');
        boss.onGround = true;
        step('');
        assert.deepEqual(recoils.map((entry) => entry[2]), ['Walk', opener]);
    });
}

for (const loss of ['Walk', 'Strafe', 'Run', 'Wait', 'changed donor', 'phase', 'gap', 'airborne interruption', 'death',
    'refused', 'BackStep', 'QuickTurn', 'Repel', 'transition', 'native opener']) {
    test(`ordinary recovery cannot stop a new body after ${loss}`, (t) => {
        const { step, boss, controller, run, target } = staffOpener(t, 3_000, 3);
        const stop = t.mock.method(actors, 'stopAnimation');
        const interrupt = loss === 'native opener' ? 'WeaponAttackChance' : 'Walk';

        boss.behaviour = ['Walk', 'Run', 'Strafe', 'Wait'].includes(loss) ? loss : 'BasicAttack';
        boss.life = 35;

        if (loss === 'refused') {
            t.mock.method(actors, 'play', () => false, { times: 1 });
        }

        step('Z_MargitStaff3000', 3_000, 72);

        if (loss === 'transition') {
            controller.phaseTwo();
        }

        boss.onGround = loss !== 'airborne interruption';
        boss.life = loss === 'death' ? 0 : 35;
        boss.frame += loss === 'gap' ? 1 : 0;
        run.phase = loss === 'phase' ? 2 : 1;

        if (loss === 'changed donor' || loss === 'airborne interruption') {
            boss.behaviour = 'ConsecutiveAttack';
        }

        step(['BackStep', 'QuickTurn', 'Repel'].includes(loss) ? loss : interrupt);
        boss.life = 35;
        boss.onGround = true;
        boss.behaviour = 'BasicAttack';
        target.z = boss.position.z + 2.5;

        for (let i = 0; i < 8; i++) {
            step();
        }

        assert.equal(stop.mock.callCount(), 0);
    });
}

test('a missed cue still releases 3006 on f84 and cannot select a late 3007', (t) => {
    const { step, target, boss } = staffOpener(t, 3_006, 5);

    step('Z_MargitStaff3006', 3_006, 52);
    target.z = boss.position.z + 3.8;
    step('Z_MargitStaff3006', 3_006, 83);
    step('Z_MargitStaff3006', 3_006, 84);
    assert.deepEqual(recoils, [[boss.actor, 0, 'Walk']]);
    step('Z_MargitStaff3007', 3_007, 4);
    assert.equal(cues.at(-1).action, 3_006);
});

test('3021 withdraws 3022 before its second contact even when the donor is quiet', (t) => {
    const { step } = staffOpener(t, 3_021, 7);

    for (const frame of [61, 80]) {
        assert.equal(step('Z_MargitStaff3021', 3_021, frame)[0].replace, 'Z_MargitStaff3022');
    }

    assert.ok(!step('Z_MargitStaff3021', 3_021, 81).some((rule) => rule.replace));
    step('Z_MargitStaff3022', 3_022, 3);
    assert.equal(cues.at(-1).action, 3_021);
});

const staffLoss = ['retreat', 'turn', 'air', 'height', 'heavy guard', 'hit', 'phase', 'transition',
    'clock', 'gap', 'death', 'declined', 'JumpAttack', 'BackStep'];

for (const [frame, reason] of [[2, 'rewind'], [105, 'no donor'], ...staffLoss.flatMap((loss) => [[53, loss], [85, loss]])]) {
    test(`an outstanding 3007 cannot outlive ${reason} on f${frame}`, (t) => {
        const { step, boss, target, run, controller } = staffOpener(t);
        const parent = 'Z_MargitStaff3006';

        assert.equal(step(parent, 3_006, 52).find((rule) => rule.name === 'Walk')?.replace, 'Z_MargitStaff3007');

        if (frame >= 84) {
            assert.equal(step(parent, 3_006, 84)[0].replace, 'Z_MargitStaff3007');
        }

        const contact = { type: 'Player', sourceKey: boss.key, ownerKey: boss.key, frame: boss.frame };
        const z = { retreat: 4.5, turn: -3 }[reason] ?? 3.84;

        target.z = boss.position.z + z;
        target.y = boss.position.y + (reason === 'height' ? 1 : 0);
        boss.onGround = reason !== 'air';
        boss.life = reason === 'death' ? 0 : 40;
        boss.frame += reason === 'gap' ? 1 : 0;
        run.phase = reason === 'phase' ? 2 : 1;

        switch (reason) {
            case 'JumpAttack':
            case 'BackStep': {
                boss.behaviour = reason;

                break;
            }
            case 'heavy guard': {
                controller.guarded({ ...contact, reaction: 'knockedBack', nayrusLove: false });

                break;
            }
            case 'hit': {
                controller.damaged({ ...contact, amount: 1 });

                break;
            }
            case 'transition': {
                controller.phaseTwo();

                break;
            }
            case 'declined': {
                const register = actors.setAnimationRules;

                t.mock.method(actors, 'setAnimationRules', (rules) =>
                    !rules.some((rule) => rule.replace === 'Z_MargitStaff3007') && register(rules));

                break;
            }
            // No default
        }

        const rules = step(parent, reason === 'clock' ? 0 : 3_006, frame);

        assert.ok(!rules.some((rule) => rule.replace === 'Z_MargitStaff3007'));
        boss.onGround = true;
        target.y = boss.position.y;
        target.z = boss.position.z + 3;
        assert.ok(!step(parent, 3_006, frame + 1).some((rule) => rule.replace === 'Z_MargitStaff3007'));
        step('Z_MargitStaff3007', 3_007, 4);
        assert.notEqual(cues.at(-1)?.action, 3_007);
        const released = frame >= 84 && !['clock', 'death', 'air', 'JumpAttack', 'BackStep'].includes(reason);

        assert.deepEqual(recoils.map((entry) => entry[2]), released ? ['Walk'] : []);
        const stop = t.mock.method(actors, 'stopAnimation');

        for (let i = 0; i < 30; i++) {
            step();
        }

        assert.equal(stop.mock.callCount(), 0);
    });
}

for (const [behaviour, stride] of [['Run', 'Z_ResumeRun'], ['Strafe', 'Walk'], ['JumpAttack', null], ['BackStep', null]]) {
    test(`a real vacancy during ${behaviour} never replays a private staff state`, (t) => {
        const { step, boss } = staffOpener(t);

        step('Z_MargitStaff3006', 3_006, 52);
        boss.behaviour = behaviour;
        step('');
        step('');
        assert.deepEqual(recoils, stride ? [[boss.actor, 0, stride]] : []);
        assert.equal(cues.at(-1).action, 3_006);
    });
}

test('the first volley can advance into 3016, stop on the committed lane and link to 3008', async (t) => {
    const { step, boss, target } = volley(t, 4.8);
    const origin = boss.position;

    step('WeaponAttack', 3_017, 25);
    const advance = step('WeaponAttack', 3_017, 26).find((rule) => rule.name === 'Walk')?.replace;

    assert.equal(advance, 'Z_MargitStaff3016');
    step(advance, 3_016, 5);
    assert.deepEqual(cues.at(-1), { action: 3_016, previous: -1, frame: 5 });
    step(advance, 3_016, 13);
    target.x += 2;

    for (let frame = 14; frame <= 25; frame++) {
        step(advance, 3_016, frame);
        await setImmediate();
    }

    assert.equal(boss.position.x, origin.x);
    assert.ok(Math.abs(boss.position.z - origin.z - 1.5) < 0.001);
    target.x = origin.x;
    const swipe = step(advance, 3_016, 40).find((rule) => rule.name === 'Walk')?.replace;

    assert.equal(swipe, 'Z_MargitStaff3008');
    step(swipe, 3_008, 33);
    assert.deepEqual(cues.at(-1), { action: 3_008, previous: -1, frame: 33 });
    step(swipe, 3_008, 119);
    assert.deepEqual(recoils, []);
    step(swipe, 3_008, 120);
    step(swipe, 3_008, 121);
    assert.deepEqual(recoils, [[boss.actor, 0, 'Walk']]);
});

test('backing out of the 3001 sweep earns 3018, not a late recovery restart', (t) => {
    const { step, boss, target, rules } = attempt(t, 3.55, 0);

    assert.equal(rules[0].replace, 'Z_MargitStaff3000');
    step('Z_MargitStaff3000', 3_000, 5);
    const sweep = step('Z_MargitStaff3000', 3_000, 49)[0].replace;

    assert.equal(sweep, 'Z_MargitStaff3001');
    step(sweep, 3_001, 5);
    target.z = boss.position.z + 6;
    const reach = step(sweep, 3_001, 65)[0].replace;

    assert.equal(reach, 'Z_MargitStaff3018');
    step(reach, 3_018, 16);
    assert.deepEqual(cues.at(-1), { action: 3_018, previous: -1, frame: 16 });
    step('Repel');
    step(reach, 3_018, 106);
    assert.deepEqual(recoils, []);
    assert.equal(cues.at(-1).frame, 16);
});

test('a distant volley preserves its second release rather than advancing into empty space', (t) => {
    const { step } = volley(t, 7.63);

    step('WeaponAttack', 3_017, 25);
    assert.ok(!step('WeaponAttack', 3_017, 26).some((r) => r.replace));
    step('WeaponAttack', 3_017, 53);
    assert.equal(cues.at(-1).frame, 53);
    assert.deepEqual(recoils, []);
});

for (const [range, frame] of [[3.5, 27], [5, 53]]) {
    test(`the first volley cannot keep its advance at ${range} m on frame ${frame}`, (t) => {
        const { step, boss, target } = volley(t, 5);

        step('WeaponAttack', 3_017, 25);
        assert.equal(step('WeaponAttack', 3_017, 26)[0].replace, 'Z_MargitStaff3016');
        target.z = boss.position.z + range;
        assert.ok(!step('WeaponAttack', 3_017, frame).some((rule) => rule.replace));
        assert.deepEqual(recoils, []);
    });
}

test('a reserved plunge cannot follow Link back inside six metres', (t) => {
    const { step, boss, target } = volley(t, 6.79);

    step('WeaponAttack', 3_017, 57);
    assert.equal(step('WeaponAttack', 3_017, 58)[0].replace, 'Z_MargitStaff3029');
    target.z = boss.position.z + 5.9;
    assert.ok(!step('WeaponAttack', 3_017, 59).some((rule) => rule.replace));
    target.z = boss.position.z + 6.79;
    assert.ok(!step('WeaponAttack', 3_017, 60).some((rule) => rule.replace));
    assert.deepEqual(recoils, []);
});

test('the delayed staff strike cannot also convert to a double cut after contact', (t) => {
    const { step, target, boss } = staffOpener(t, 3_021, 4);

    target.z = boss.position.z + 7;
    assert.equal(step('Z_MargitStaff3021', 3_021, 61)[0].replace, 'Z_MargitStaff3022');
    assert.ok(!step('Z_MargitStaff3021', 3_021, 81).some((rule) => rule.replace));
    assert.equal(cues.at(-1).frame, 81);
    assert.deepEqual(recoils, []);
});

test('sword into cane chains only on a confirmed opening, never on a hit or a late sample', (t) => {
    const { step, boss, run, controller } = attempt(t, 2.4);

    run.phase = 2;
    step();
    step('Z_MargitSword3030', 3_030, 19);
    step('Z_MargitSword3030', 3_030, 23);
    assert.deepEqual(recoils, [[boss.actor, 0, 'Z_MargitSword3033']]);
    step('Z_MargitSword3033', 3_033, 31);
    controller.damaged({ key: 'link', type: 'Player', sourceKey: boss.key, ownerKey: boss.key, frame: boss.frame });
    step('Z_MargitSword3033', 3_033, 45);
    assert.equal(recoils.length, 1);
});

test('a donor that leaves the released slot empty gets one explicit continuation, not a stale clock', (t) => {
    const { step, run } = attempt(t, 2.4);

    run.phase = 2;
    step();
    step('Z_MargitSword3030', 3_030, 19);
    const handoff = step('Z_MargitSword3030', 3_030, 22);

    assert.equal(handoff.find((rule) => rule.name === 'QuickTurn')?.replace, 'Z_MargitSword3033');
    step('', 3_030, 22);
    assert.equal(recoils.at(-1)[2], 'Z_MargitSword3033');
    assert.equal(cues.at(-1).action, 3_030);
    step('WeaponAttack', 3_033, 5);
    assert.deepEqual(cues.at(-1), { action: 3_033, previous: -1, frame: 5 });
});

for (const [outcome, donor, stride] of [
    ['hit', 'Strafe', 'Walk'], ['heavy guard', 'Run', 'Z_ResumeRun'], ['hit', 'Walk', 'Walk'],
    ['hit', 'JumpAttack'], ['hit', 'BackStep'], ['air', 'Strafe'], ['death', 'Strafe'], ['occupied', 'Strafe'],
]) {
    test(`sword contact at f22 restores only a vacant grounded gait: ${outcome} on ${donor}`, (t) => {
        const { step, run, boss, controller } = attempt(t, 2.4);

        run.phase = 2;
        boss.life = 25;
        boss.behaviour = 'Strafe';
        step();
        step('WeaponAttack', 3_030, 21);
        assert.equal(step('WeaponAttack', 3_030, 22)[0].replace, 'Z_MargitSword3033');
        const contact = { type: 'Player', key: 'link', sourceKey: boss.key, ownerKey: boss.key, frame: boss.frame };

        if (outcome === 'heavy guard') {
            controller.guarded({ ...contact, reaction: 'knockedBack', nayrusLove: false });
        } else {
            controller.damaged({ ...contact, amount: 0 });
        }

        boss.onGround = outcome !== 'air';
        boss.life = outcome === 'death' ? 0 : 25;
        boss.behaviour = donor;
        step(outcome === 'occupied' ? 'Run' : '', 3_030, 22);
        boss.onGround = true;
        boss.life = 25;
        boss.behaviour = 'Strafe';
        step('');
        step('');
        assert.deepEqual(recoils.slice(1), stride ? [[boss.actor, 0, stride]] : []);
        assert.equal(cues.at(-1).action, 3_030);
    });
}

for (const outcome of ['return', 'hit', 'heavy guard', 'Repel', 'airborne', 'height', 'failed redirect']) {
    test(`a missed sword follow-up respects ${outcome} before the window closes`, (t) => {
        const { step, boss, target, run, controller } = attempt(t, 2.4);
        const sword = 'Z_MargitSword3030';

        run.phase = 2;
        step();
        step(sword, 3_030, 19);
        // Beyond the 3033 cone (6 m) so the follow-up misses and defers.
        target.z = boss.position.z + 7.5;
        step(sword, 3_030, 22);
        assert.deepEqual(recoils, []);
        const contact = { key: 'link', type: 'Player', sourceKey: boss.key, ownerKey: boss.key, frame: boss.frame };

        switch (outcome) {
            case 'hit': {
                controller.damaged({ ...contact, amount: 1 });

                break;
            }
            case 'heavy guard': {
                controller.guarded({ ...contact, reaction: 'knockedBack', nayrusLove: false });

                break;
            }
            case 'failed redirect': {
                t.mock.method(actors, 'stopAnimation', () => false, { times: 1 });

                break;
            }
            // No default
        }

        target.z = boss.position.z + 2.4;
        boss.onGround = outcome !== 'airborne';
        target.y = boss.position.y + (outcome === 'height' ? 1 : 0);
        step(outcome === 'Repel' ? 'Repel' : sword, 3_030, 27);
        boss.onGround = true;
        target.y = boss.position.y;
        step(sword, 3_030, 29);
        assert.deepEqual(recoils, outcome === 'return' ? [[boss.actor, 0, 'Z_MargitSword3033']] : []);
    });
}

for (const [outcome, expected] of [
    ['stay', 'Z_MargitKnife3038'], ['guard', 'Z_MargitSword3031'], ['withdraw', 'Z_MargitThrow'],
    ['turn', undefined], ['stop', undefined], ['heavy guard', undefined],
]) {
    test(`the same sword string responds to ${outcome} without selecting another opener`, (t) => {
        const { step, boss, run, target, controller } = attempt(t, 2.4);

        run.phase = 2;
        step();
        step('WeaponAttack', 3_030, 19);
        const roll = t.mock.method(Math, 'random', () => outcome === 'stop' ? 0.59 : 0.58);

        step('WeaponAttack', 3_030, 22);
        step('WeaponAttack', 3_033, 5);

        for (const frame of [30, 41]) {
            step('WeaponAttack', 3_033, frame);

            if (outcome === 'guard' || outcome === 'heavy guard') {
                controller.guarded({
                    type: 'Player', sourceKey: boss.key, ownerKey: boss.key, frame: boss.frame,
                    reaction: outcome === 'guard' ? 'held' : 'knockedBack', nayrusLove: false,
                });
            }
        }

        step('WeaponAttack', 3_033, 42);
        const far = outcome === 'withdraw' || outcome === 'stop';

        const close = outcome === 'turn' ? -3 : 2.4;

        target.z = boss.position.z + (far ? 8 : close);

        const handoff = step('WeaponAttack', 3_033, 45);

        assert.deepEqual(recoils.map((entry) => entry[2]), expected
            ? ['Z_MargitSword3033', expected]
            : ['Z_MargitSword3033']);
        assert.equal(roll.mock.callCount(), far ? 1 : 0);

        if (!expected) {
            step('WeaponAttack', 3_033, 46);
            assert.equal(roll.mock.callCount(), far ? 1 : 0);
            step('WeaponAttack', 3_033, 89);
            assert.deepEqual(recoils.slice(1), [[boss.actor, 0, 'Walk']]);
        } else if (outcome === 'stay') {
            assert.ok(handoff.every((rule) => !rule.replace || (rule.blend > 0 && rule.blend < 5)));

            const play = t.mock.method(actors, 'play');

            step('');

            const { blend } = play.mock.calls[0].arguments[3];

            assert.ok(blend > 0 && blend < 5);
            step('WeaponAttack', 3_038, 3);

            for (const frame of [7, 19, 32]) {
                const rules = step('WeaponAttack', 3_038, frame);

                for (const name of ['WeaponTripleAttackChance', 'WeaponAttack', 'Run', 'Walk']) {
                    assert.ok(rules.some((rule) => rule.name === name && rule.cancel));
                }

                assert.ok(!rules.some((rule) => rule.name === 'Repel' || unsafeInterrupt(rule)));
            }

            step('WeaponAttack', 3_038, 33);
            assert.equal(recoils.at(-1)[2], 'Z_MargitHammer3010');
            step('WeaponAttack', 3_010, 34);
            heldWeapon('Hammer');
            target.z = boss.position.z + 3;
            step('WeaponAttack', 3_010, 93);
            assert.equal(recoils.at(-1)[2], 'Z_MargitSpin3034');
            step('WeaponAttack', 3_034, 29);
            assert.deepEqual(cues.at(-1), { action: 3_034, previous: -1, frame: 29 });
            heldWeapon('Sword');
        } else if (outcome === 'withdraw') {
            step('WeaponAttack', 3_017, 3);
            step('WeaponAttack', 3_017, 26);
            target.z = boss.position.z + 6.5;
            step('WeaponAttack', 3_017, 53);
            step('WeaponAttack', 3_017, 58);
            assert.equal(recoils.at(-1)[2], 'Z_MargitHammer3027');
        }
    });
}

for (const finish of ['charge', 'retreat', 'interruption']) {
    test(`confirmed links reach the weighted cap and recover once: ${finish}`, (t) => {
        const { step, boss, run, target } = attempt(t, 3, 0);

        run.phase = 2;
        step();
        step('Z_MargitStaff3000', 3_000, 2);
        assert.equal(cues.at(-1)?.action, 3_000);
        t.mock.method(Math, 'random', () => 0.99, { times: 1 });
        assert.equal(step('Z_MargitStaff3000', 3_000, 49)[0].replace, 'Z_MargitStaff3001');
        assert.equal(step('Z_MargitStaff3000', 3_000, 56)[0].replace, 'Z_MargitStaff3001');
        step('Z_MargitStaff3001', 3_001, 3);
        assert.equal(step('Z_MargitStaff3001', 3_001, 65)[0].cancel, true);
        assert.equal(step('Z_MargitStaff3001', 3_001, 70)[0].cancel, true);
        step('Z_MargitStaff3005', 3_005, 3);
        const charge = finish === 'charge';

        target.z = boss.position.z + (charge ? 2.4 : 7);
        step('Z_MargitStaff3005', 3_005, 51);
        target.z = boss.position.z + 2.4;

        if (charge) {
            step('WeaponAttack', 3_003, 3);
            step('WeaponAttack', 3_003, 26);
            step('WeaponAttack', 3_004, 3);
            assert.equal(step('WeaponAttack', 3_004, 41).find((rule) => rule.name === 'Walk')?.cancel, true);
            step('Z_MargitStaff3020', 3_020, 3);
            step('Z_MargitStaff3020', 3_020, 64);
        } else {
            step('Z_MargitStaff3005', 3_005, 54);
            step('WeaponAttack', 3_009, 3);
            step('WeaponAttack', 3_009, 20);
        }

        assert.deepEqual(recoils.map((entry) => entry[2]), charge
            ? ['Z_MargitStaff3005', 'Z_MargitKnife3003', 'Z_MargitKnife3004', 'Z_MargitStaff3020']
            : ['Z_MargitStaff3005', 'Z_MargitKnife3009']);
        const count = recoils.length;

        if (finish === 'interruption') {
            step('Repel');
            step('WeaponAttack', 3_009, 105);
            assert.equal(recoils.length, count);
        } else {
            for (const offset of [0, 1]) {
                if (charge) {
                    step('Z_MargitStaff3020', 3_020, 93 + offset);
                } else {
                    step('WeaponAttack', 3_009, 105 + offset);
                }
            }

            assert.deepEqual(recoils.slice(count), [[boss.actor, 0, 'Z_SettleRise']]);
        }
    });
}

for (const failure of ['refused', 'vacant', 'wrong clock', 'interrupted', 'confirmed']) {
    test(`timer 2 requires a matching dagger pose: ${failure}`, (t) => {
        const { step, run } = attempt(t, 2.4);

        run.phase = 2;
        step();
        step('WeaponAttack', 3_030, 19);
        step('WeaponAttack', 3_030, 22);
        step('WeaponAttack', 3_033, 5);

        if (failure === 'refused') {
            t.mock.method(actors, 'stopAnimation', () => false, { times: 1 });
        }

        step('WeaponAttack', 3_033, 45);

        switch (failure) {
            case 'vacant': {
                t.mock.method(actors, 'play', () => false, { times: 1 });
                step('');

                break;
            }
            case 'wrong clock': {
                for (let frame = 0; frame < 7; frame++) {
                    step('WeaponAttack', 3_033, 46 + frame);
                }

                break;
            }
            case 'confirmed': {
                step('WeaponAttack', 3_033, 46);
                step('WeaponAttack', 3_038, 3);

                break;
            }
            case 'refused': {
                step('WeaponAttack', 3_033, 47);
                assert.equal(recoils.length, 1, 'do not retry the rejected request on the next pulse');

                break;
            }
            // No default
        }

        step('Repel');
        t.mock.method(StaffCombat.prototype, 'offer', () => spectral.find((move) => move.action === 3_011));
        step();
        step('Z_MargitStaff3011', 3_011, 36);
        assert.equal(cues.at(-1)?.action, 3_011);
        step('Z_MargitStaff3011', 3_011, 37);
        assert.equal(recoils.at(-1)[2] === 'Z_MargitKnife3009', failure !== 'confirmed');
    });
}

test('a refused direct retreat leaves the next retreat cue available', (t) => {
    const { step } = attempt(t, 3, 0);

    step('Z_MargitStaff3000', 3_000, 55);
    const play = t.mock.method(actors, 'play', () => false, { times: 1 });

    step('Z_MargitStaff3000', 3_000, 56);
    assert.equal(play.mock.calls[0].arguments[2], 'WeaponAttack');
    step('Repel');
    step();
    step('Z_MargitStaff3000', 3_000, 55);
    step('Z_MargitStaff3000', 3_000, 56);
    assert.equal(recoils.at(-1)?.[2], 'Z_MargitKnife3009');
});

test('late extensions chain a third strike under the five-link cap', (t) => {
    const { step, boss, target, run } = attempt(t, 2.4);

    run.phase = 2;
    step();
    step('Z_MargitSword3030', 3_030, 19);
    // Beyond the 3033 cone (6 m) so the follow-up misses and defers.
    target.z = boss.position.z + 7.5;
    step('Z_MargitSword3030', 3_030, 22);
    target.z = boss.position.z + 2.4;
    step('Z_MargitSword3030', 3_030, 28);
    step('Z_MargitSword3033', 3_033, 41);
    target.z = boss.position.z + 3;
    step('Z_MargitSword3033', 3_033, 45);
    target.z = boss.position.z + 2.4;
    step('Z_MargitSword3033', 3_033, 51);
    // Frame 32 precedes the 3038 branch cue; frame 33 catches 3010 inside its record band.
    step('Z_MargitKnife3038', 3_038, 32);
    step('Z_MargitKnife3038', 3_038, 33);
    assert.deepEqual(recoils, [[boss.actor, 0, 'Z_MargitSword3033'], [boss.actor, 0, 'Z_MargitKnife3038'], [boss.actor, 0, 'Z_MargitHammer3010']]);
});

for (const timing of ['before slot change', 'before pose confirmation']) {
    test(`contact ${timing} prevents another link even if the native take already started`, (t) => {
        const { step, boss, run, controller } = attempt(t, 2.4);

        run.phase = 2;
        step();
        step('Z_MargitSword3030', 3_030, 19);
        step('Z_MargitSword3030', 3_030, 22);

        if (timing === 'before pose confirmation') {
            step('Z_MargitSword3033', 3_030, 23);
        }

        controller.damaged({ type: 'Player', sourceKey: boss.key, ownerKey: boss.key, frame: boss.frame, amount: 1 });
        step('Z_MargitSword3033', 3_033, 41);
        step('Z_MargitSword3033', 3_033, 45);
        assert.deepEqual(recoils, [[boss.actor, 0, 'Z_MargitSword3033']]);
    });
}

test('only accumulated player hits break a windup; the opening cannot be chained by hitting through it', (t) => {
    const { step, controller, boss } = attempt(t, 1.3, 0.01);
    const hit = { key: boss.key, actor: boss.actor, amount: 1, life: 35, sourceKind: 'player' };

    step('Z_MargitKnife3014', 3_014, 13);
    controller.guarded({ actor: boss.actor, key: boss.key, sourceKind: 'player', reaction: 'held', nayrusLove: false });
    controller.damaged({ ...hit, sourceKind: 'other' });
    controller.damaged({ ...hit, key: 'outsider' });
    controller.damaged({ ...hit, amount: 0 });

    for (let i = 0; i < 5; i++) {
        controller.damaged({ ...hit, frame: boss.frame, life: 39 - i });

        for (let j = 0; j < 17; j++) {
            step('Z_MargitKnife3014', 3_014, 14 + i * 8 + j / 2);
        }
    }

    assert.deepEqual(recoils, []);
    heldWeapon('Dagger');
    controller.damaged({ ...hit, frame: boss.frame });
    const held = step('Z_MargitKnife3014', 3_014, 55);

    assert.deepEqual(recoils, [[boss.actor, 0, 'BigDamageBack']]);
    assert.equal(shapes.size, 0);
    assert.ok(held.some(({ key, slot, cancel }) => key === boss.key && slot === 0 && cancel));
    assert.ok(!held.find(({ name }) => !name || name === 'Die')?.cancel);

    for (let i = 0; i < 76; i++) {
        if (i % 18 === 0) {
            controller.damaged({ ...hit, frame: boss.frame, amount: 2 });
        }

        step(i < 34 ? 'BigDamageBack' : 'Walk');
    }

    assert.equal(recoils.length, 1);
    assert.ok(!step().some(({ cancel }) => cancel));

    for (let i = 0; i < 2; i++) {
        controller.damaged({ ...hit, frame: boss.frame, amount: 2 });

        for (let j = 0; j < 17; j++) {
            step();
        }
    }

    assert.equal(recoils.length, 1);
    controller.damaged({ ...hit, frame: boss.frame, amount: 2 });
    step();
    assert.equal(recoils.length, 2);
});

for (const landing of ['BackStep_Ed', 'JumpAttack', 'Die']) {
    test(`earned poise break preserves native flight and landing: ${landing}`, (t) => {
        const { step, controller, boss } = attempt(t, 2);
        const hit = { key: boss.key, amount: 2, life: 30, sourceKind: 'player' };

        for (let i = 0; i < 2; i++) {
            controller.damaged({ ...hit, frame: boss.frame });

            for (let j = 0; j < 17; j++) {
                step();
            }
        }

        const flight = landing === 'JumpAttack' ? 'JumpAttack_Lp' : 'BackStep';

        boss.onGround = false;
        controller.damaged({ ...hit, frame: boss.frame });

        if (landing === 'JumpAttack') {
            boss.onGround = true;
            step('JumpAttack_St');
            boss.onGround = false;
        }

        step(flight);
        step(flight);
        boss.onGround = true;
        step(flight);

        if (landing === 'BackStep_Ed') {
            boss.speed = 7;
            step(landing);
        }

        assert.deepEqual(recoils, [], 'stagger must not cancel the landing brake');
        boss.life = landing === 'Die' ? 0 : 30;
        boss.speed = 0;
        step(landing);

        if (landing === 'JumpAttack') {
            for (let frame = 1; frame <= 6; ++frame) {
                step(landing);
            }

            assert.deepEqual(recoils, [], 'the whole J1 contact window belongs to the landing');
            t.mock.method(actors, 'play', () => false, { times: 1 });
            step('Walk');
            assert.deepEqual(recoils, []);
            step('Walk');
        }

        assert.deepEqual(recoils, boss.life ? [[boss.actor, 0, 'BigDamageBack']] : []);

        if (landing === 'BackStep_Ed') {
            // Even a successful play leaves the native BackStep controller running.
            const planted = boss.position.x;

            for (let i = 0; i < 33; i++) {
                boss.position = { ...boss.position, x: boss.position.x + 0.131 };
                step('BigDamageBack');
                assert.equal(boss.position.x, planted);
            }

            boss.position = { ...boss.position, x: planted + 0.11 };
            step('BigDamageBack');
            step('BigDamageBack');
            assert.equal(boss.position.x, planted + 0.11, 'a delayed native exit cannot pin the root indefinitely');
            step('Run');
            assert.equal(boss.position.x, planted + 0.11, 'release into normal pursuit');
        }
    });
}

for (const hz of [30, 60]) {
    test(`distinct sword contacts earn one finite opening and return to pursuit at ${hz} Hz`, async (t) => {
        const { step, boss, controller } = attempt(t, 6);
        const dt = 1 / hz;
        // Four early hits decay before six steady strikes. Keep hitting through the opening.
        let hit = 0;
        let recoilAt;

        boss.life = 40;
        boss.behaviour = 'Run';

        for (let tick = 0; tick <= 780; tick += 60 / hz) {
            if (tick % 30 === 0 && (tick < 120 || tick >= 480)) {
                boss.life--;
                controller.damaged({ key: boss.key, sourceKind: 'player', amount: 1, life: boss.life, frame: boss.frame });
                hit++;
            }

            const age = tick - recoilAt;
            const rules = step(age <= 72 ? 'BigDamageBack' : 'Run', 0, 0, dt);

            if (recoils.length && recoilAt === undefined) {
                assert.equal(hit, 10);
                recoilAt = tick;
            }

            if (age === 64 || age === 72) {
                assert.equal(rules.some((rule) => rule.cancel && !rule.name), age === 64);
            }
        }

        assert.deepEqual(recoils, [[boss.actor, 0, 'BigDamageBack'], [boss.actor, 0, 'Z_ResumeRun']]);
        const start = boss.position.z;

        for (let i = 0; i < hz / 2; ++i) {
            step('Run', 0, 0, dt);
            await setImmediate();
        }

        assert.ok(boss.position.z > start);
    });

    test(`the lockout starts at recoil confirmation and expires on time at ${hz} Hz`, (t) => {
        const { step, controller, boss } = attempt(t, 2);
        const hit = { key: boss.key, sourceKind: 'player', life: 30, amount: 1 };
        /**
         * Follow one light swing with the shortest legal interval.
         *
         * @param {number} count - Sword hits.
         */
        const swings = (count) => {
            for (let i = 0; i < count; i++) {
                controller.damaged({ ...hit, frame: boss.frame });

                for (let j = 0; j < 0.3 * hz; j++) {
                    step('Walk', 0, 0, 1 / hz);
                }
            }
        };

        swings(6);
        assert.equal(recoils.length, 1);
        step('BigDamageBack', 0, 0, 1 / hz);

        for (let i = 0; i < 2.5 * hz; i++) {
            if (i === 2.5 * hz - 1) {
                controller.damaged({ ...hit, frame: boss.frame, amount: 2 });
            }

            step(i < 1.2 * hz ? 'BigDamageBack' : 'Walk', 0, 0, 1 / hz);
        }

        swings(5);
        assert.equal(recoils.length, 1, 'damage just before expiry cannot earn a new break');
        swings(1);
        assert.deepEqual(recoils.map(([, , name]) => name), ['BigDamageBack', 'BigDamageBack']);
    });
}

for (const outcome of ['absent', 'interrupted', 'death', 'confirmed', 'delayed', 'unrelated']) {
    test(`an accepted recoil waits for its slot without replaying: ${outcome}`, (t) => {
        const { step, controller, boss } = attempt(t, 3);
        const hit = { key: boss.key, sourceKind: 'player', sourceKey: 'arrow', ownerKey: 'link', amount: 5, life: 20 };

        for (let i = 0; i < 3; i++) {
            controller.damaged({ ...hit, frame: boss.frame });
            step();

            if (i < 2) {
                for (let j = 0; j < 16; j++) {
                    step();
                }
            }
        }

        for (let i = 0; i < 4; i++) {
            step();
        }

        if (outcome === 'death') {
            controller.onPlayerDeath();
        }

        if (outcome === 'absent' || outcome === 'delayed' || outcome === 'unrelated') {
            for (let i = 0; i < 30; i++) {
                step();
            }

            const moved = boss.position.x + 0.15;

            boss.position = { ...boss.position, x: moved };
            assert.ok(!step().some((rule) => rule.cancel && !rule.name));
            assert.equal(boss.position.x, moved);

            if (outcome === 'unrelated') {
                step('WeaponTripleAttack');
            }
        } else {
            step('BigDamageBack');
        }

        const next = outcome === 'interrupted' ? 'JumpAttack_St' : 'BigDamageBack';
        const rules = step(outcome === 'absent' ? 'Walk' : next);

        assert.equal(rules.some((rule) => rule.cancel && !rule.name), outcome === 'confirmed' || outcome === 'delayed');
        assert.deepEqual(recoils, [[boss.actor, 0, 'BigDamageBack']]);
    });
}

test('widely spaced pokes and duplicate damage reports cannot manufacture a break', (t) => {
    const { step, controller, boss } = attempt(t, 3);
    const hit = { key: boss.key, sourceKind: 'player', amount: 1, life: 30 };

    for (let i = 0; i < 7; i++) {
        controller.damaged({ ...hit, frame: boss.frame });

        for (let j = 0; j < 120; j++) {
            step();
        }
    }

    const frame = boss.frame;

    for (let i = 0; i < 7; i++) {
        controller.damaged({ ...hit, frame });

        for (let j = 0; j < 18; j++) {
            step();
        }
    }

    assert.deepEqual(recoils, []);
});

test('rapid heavy hits cannot compress a poise break into the first second', (t) => {
    const { step, controller, boss } = attempt(t, 2);

    for (let i = 0; i < 34; i++) {
        controller.damaged({ key: boss.key, amount: 2, life: 20, sourceKind: 'player', frame: boss.frame });
        step();
    }

    assert.deepEqual(recoils, []);
    controller.damaged({ key: boss.key, amount: 2, life: 18, sourceKind: 'player', frame: boss.frame });
    step();
    assert.deepEqual(recoils, [[boss.actor, 0, 'BigDamageBack']]);
});

test('poise recovery after the quiet period is gradual, not an instant reset', (t) => {
    const { step, controller, boss } = attempt(t, 2);
    const hit = { key: boss.key, actor: boss.actor, amount: 2, life: 30, sourceKind: 'player' };

    controller.damaged({ ...hit, frame: boss.frame });

    for (let i = 0; i < 17; i++) {
        step();
    }

    controller.damaged({ ...hit, frame: boss.frame });

    for (let i = 0; i < 97; i++) {
        step();
    }

    controller.damaged({ ...hit, frame: boss.frame, life: 28 });

    for (let i = 0; i < 17; i++) {
        step();
    }

    assert.deepEqual(recoils, []);
    controller.damaged({ ...hit, frame: boss.frame, amount: 1, life: 27 });
    step();
    assert.deepEqual(recoils, [[boss.actor, 0, 'BigDamageBack']]);
});

test('lethal player damage does not replace native death with stagger', (t) => {
    const { step, controller, boss } = attempt(t, 2);
    const hit = { key: boss.key, actor: boss.actor, amount: 2, life: 2, sourceKind: 'player' };

    for (let i = 0; i < 2; i++) {
        controller.damaged({ ...hit, frame: boss.frame, life: 4 - i * 2 });

        for (let j = 0; j < 17; j++) {
            step();
        }
    }

    assert.deepEqual(recoils, []);
    controller.damaged({ ...hit, frame: boss.frame, life: 0 });
    step('Die');
    assert.deepEqual(recoils, []);
});

test('a crowded stride redirects through the normal staff slot and spends the reply only on confirmation', (t) => {
    const { step, boss } = attempt(t, 2);

    for (let i = 0; i < 12; i++) {
        step();
    }

    const command = step().find((r) => r.name === 'Walk')?.replace;

    assert.equal(command, 'Z_MargitStaff3023');
    assert.equal(step().find((r) => r.name === 'Walk')?.replace, command);
    step(command, 3_023, 3);
    assert.deepEqual(cues.at(-1), { action: 3_023, previous: -1, frame: 3 });
    assert.deepEqual(recoils, []);
    boss.behaviour = 'Walk';
    assert.notEqual(step().find((r) => r.name === 'Walk')?.replace, command);
});

for (const [pattern, action] of [['block', 3_002], ['withdrawal', 3_019]]) {
    test(`two completed exchanges with a repeated ${pattern} earn a standalone staff reply`, (t) => {
        const { step, boss, controller, target, rules } = attempt(t, 3);
        const reply = `Z_MargitStaff${action}`;

        if (pattern === 'block') {
            assert.equal(rules[0].replace, 'Z_MargitStaff3021');
            step(rules[0].replace, 3_021, 5);
        }

        for (let n = 0; n < 2; n++) {
            target.z = boss.position.z + 2;
            const recovery = step('Repel');

            assert.ok(!recovery.some((rule) => rule.replace || rule.cancel), 'allow the native opener');

            for (let i = 0; i < 105; i++) {
                if (pattern === 'withdrawal' && i === 35) {
                    target.z = boss.position.z + 5;
                }

                step('WeaponAttackChance');

                if (pattern === 'block' && i === 39) {
                    controller.guarded({
                        type: 'Player', sourceKey: boss.key, ownerKey: boss.key, frame: boss.frame, reaction: 'held',
                    });
                }
            }

            step();
            target.z = boss.position.z + 3;
            const offer = step().find((r) => r.name === 'Walk')?.replace;

            if (n === 0) {
                assert.notEqual(offer, reply);
            } else {
                assert.equal(offer, reply);
                step(offer, action, 4);
            }
        }

        assert.deepEqual(cues.at(-1), { action, previous: -1, frame: 4 });
        assert.deepEqual(recoils, []);
        const turn = t.mock.method(actors, 'setRotation');

        step(reply, action, 85);
        target.x += 2;
        step(reply, action, 90);
        assert.equal(turn.mock.callCount(), 0, 'a late sidestep cannot turn a committed reply');
    });
}

for (const [name, action] of [['WeaponAttack', 0], ['Z_MargitStaff3000', 3_000]]) {
    test(`${name} eases into alignment without chasing jitter, rear movement or a late dodge`, (t) => {
        const { step, boss } = attempt(t, 3, 0);
        const turn = t.mock.method(actors, 'setRotation');

        if (!action) {
            assert.ok(!step('Repel').some((rule) => rule.replace || rule.cancel));
        }

        boss.rotation.yaw = 0.5;
        step(name, action, 1);
        boss.rotation.yaw = -91;
        step(name, action, 2);
        assert.equal(turn.mock.callCount(), 0);
        boss.rotation.yaw = -40;
        step(name, action, 3);
        assert.equal(turn.mock.calls[0].arguments[1].yaw, -36);
        boss.rotation.yaw = 3;
        step(name, action, 4);
        const near = turn.mock.calls[1].arguments[1].yaw;

        assert.ok(near > 0 && near < 3, 'a small error must not snap straight to the target');
        boss.rotation.yaw = 0;

        for (let frame = 5; frame < 24; frame++) {
            step(name, action, frame);
        }

        boss.rotation.yaw = -25;
        step(name, action, 24);
        assert.deepEqual(turn.mock.calls.slice(2).map((call) => call.arguments[1].yaw), action ? [0] : [],
            'restore the private heading once, but leave native recovery alone');
    });
}

test('each native triple windup stops turning twelve samples before its own first contact', (t) => {
    const { step, target } = attempt(t, 3);
    const turn = t.mock.method(actors, 'setRotation');

    step('Repel');
    target.x += 1;

    for (let frame = 0; frame <= 192; frame++) {
        const before = turn.mock.callCount();

        step('WeaponTripleAttack');
        const tracking = frame < 23 || (frame >= 46 && frame < 65) || (frame >= 142 && frame < 174);

        assert.equal(turn.mock.callCount() - before, Number(tracking), `native frame ${frame}`);
    }
});

for (const [action, range, lock, weapon] of [[3_014, 2, 20, 'Dagger'], [3_032, 7, 19, 'Sword'], [3_026, 6.5, 65, 'Hammer']]) {
    test(`${action} keeps the heading but follows the moving hand on a repeated lock sample`, (t) => {
        const { step, run, controller, boss, target, hand } = attempt(t, range, action === 3_032 ? 0.8 : 0.99);

        if (action === 3_032) {
            run.phase = 2;
            step('BackStep');
            assert.ok(!step('Run').some((rule) => rule.replace));
            target.z = boss.position.z + 3.2;
        } else if (action === 3_026) {
            controller.phaseTwo();
        }

        const command = step('Run').find((rule) => rule.name === 'Walk')?.replace;

        assert.equal(command, spectral.find((move) => move.action === action).command);
        const turn = t.mock.method(actors, 'setRotation');

        target.x += 0.8;
        step(command, action, lock - 1);
        assert.ok(turn.mock.calls[0].arguments[1].yaw > 0);
        boss.rotation = { ...boss.rotation, yaw: 7 };
        step(command, action, lock);
        const [stroke] = heldWeapon(weapon);
        const y = stroke.from.y;

        target.x -= 3;
        boss.rotation.yaw = -25;
        hand.translation.y += 0.2;
        step(command, action, lock);
        assert.equal(turn.mock.callCount(), 2);
        assert.equal(turn.mock.calls[1].arguments[1].yaw, 7);
        assert.equal(heldWeapon(weapon)[0], stroke);
        assert.ok(Math.abs(stroke.from.y - y - 0.2) < 0.001);
        assert.deepEqual(cues.at(-1), { action, previous: lock, frame: lock });
        step('Repel');
        assert.equal(shapes.size, 0);
    });
}

test('windup can correct a flank, but a committed attack cannot chase a sidehop', (t) => {
    const { step, target } = attempt(t, 2);
    const turn = t.mock.method(actors, 'setRotation');

    target.x += 0.8;
    step('Z_MargitKnife3014', 3_014, 12);
    assert.ok(turn.mock.calls[0].arguments[1].yaw > 0 && turn.mock.calls[0].arguments[1].yaw < 10);
    step('Z_MargitKnife3014', 3_014, 20);
    target.x -= 3;
    step('Z_MargitKnife3014', 3_014, 26);
    assert.equal(turn.mock.callCount(), 1);
});

test('a skinned cane attack confirms on its clip clock without loading a spectral prop', (t) => {
    const { step, target } = attempt(t, 3.5);

    target.x += 2.6;
    assert.equal(step()[0].replace, 'Z_MargitStaff3021');
    step('Z_MargitStaff3021', 3_021, 65);
    step('Z_MargitStaff3021', 3_021, 84);
    assert.deepEqual(cues.at(-1), { action: 3_021, previous: 65, frame: 84 });
    assert.equal(shapes.size, 0);
});

test('an owned dagger is registered before entering the reserve and retires exactly once', async (t) => {
    const { run, controller, step, rules } = volley(t, 6);

    assert.equal(rules[0].replace, 'Z_MargitThrow');
    /**
     * Advance the double throw.
     *
     * @param {number} frame - Source sample.
     * @returns {Array<object>} Offered rules.
     */
    const sample = (frame) => step('Z_MargitThrow', 3_017, frame);

    sample(1);
    sample(11);
    await setImmediate();
    const first = live.values().next().value;

    assert.ok(first.position.y > margitCenter.y + margitReserve + 4);
    assert.equal(run.ownsCollider(first.key), true);
    sample(18);
    sample(23);
    await setImmediate();
    sample(24);
    assert.ok(first.position.y < margitCenter.y + 3);
    assert.equal(controller.ownsShot(first.key, 'stranger'), false);
    assert.equal(controller.ownsShot(first.key, 'boss'), true);
    assert.equal(controller.ownsShot(first.key, 'boss'), true);
    step('Repel');
    assert.equal(controller.ownsShot(first.key, 'boss'), true);
    const event = { type: 'Player', key: 'link', sourceKey: first.key, ownerKey: 'boss', reaction: 'held' };

    controller.guarded(event);
    controller.damaged(event);
    assert.equal(controller.ownsShot(first.key, 'boss'), false);
    assert.equal(run.ownsCollider(first.key), true);
    step();
    assert.equal(run.ownsCollider(first.key), false);
    assert.equal(live.size, 0);
});

test('an interrupted pending throw cannot enter the arena after reset', async (t) => {
    let resolve;

    host.pending = new Promise((done) => {
        resolve = done;
    });
    const { run, step } = volley(t, 6);
    const spawn = t.mock.method(actors, 'spawn');

    step('Z_MargitThrow', 3_017, 1);
    step('Z_MargitThrow', 3_017, 11);
    assert.equal(spawn.mock.callCount(), 1);
    step('BigDamageBack');
    run.reset();
    resolve();
    await setImmediate();
    assert.equal(live.size, 0);
});

test('phase two converts a sustained melee approach into an opener without stealing jumps', (t) => {
    const { step, run, boss } = attempt(t, 3);

    /**
     * Read the next walking substitution.
     *
     * @param {string} [name] - Currently sampled command.
     * @returns {string | undefined} Armed replacement.
     */
    const stride = (name) => step(name).find((rule) => rule.name === 'Walk')?.replace;

    assert.equal(stride(), 'Z_MargitStaff3021');
    run.phase = 2;

    for (let i = 0; i < 20; ++i) {
        step();
    }

    const rules = step();

    // Stormveil AI-03: the final frontal ticket belongs to Act14; the spin enters through a combo.
    assert.equal(stride(), 'Z_MargitSword3030');
    assert.ok(!rules.some((rule) => rule.replace && /JumpAttack|BackStep|Die/.test(rule.name)));
    boss.onGround = false;
    assert.equal(stride(), undefined);
    boss.onGround = true;
    assert.equal(stride('JumpAttack_St'), undefined);
});

test('pressured native landing keeps the live clip at normal speed, then recovers faster', (t) => {
    const { step, run, boss, target } = attempt(t, 3);
    const rates = t.mock.method(actors, 'setAnimRate');
    const clear = t.mock.method(actors, 'clearAnimRate');
    const turn = t.mock.method(actors, 'setRotation');

    run.phase = 2;
    step('JumpAttack_St');
    step('JumpAttack_Lp');
    target.x += 1;

    for (let frame = 0; frame < 24; ++frame) {
        step('JumpAttack');
    }

    assert.equal(turn.mock.callCount(), 0, 'native flight and landing cannot track a late sidehop');
    assert.equal(rates.mock.callCount(), 0);
    step('JumpAttack');
    assert.equal(rates.mock.calls[0].arguments[0], boss.actor);
    assert.ok(rates.mock.calls[0].arguments[2] > 1);
    step('Walk');
    assert.equal(clear.mock.callCount(), 1);
});

test('after repeated blocks native A4 protects only its light contact, independent of the shoulder buttons', (t) => {
    const { step, boss, controller } = attempt(t, 3);
    const block = { type: 'Player', sourceKey: boss.key, ownerKey: boss.key, reaction: 'held' };
    const game = api['longshot/game'].default;

    game.flags = {
        /**
         * Report a shield for this attempt.
         *
         * @returns {string} Equipped shield.
         */
        text: () => 'Weapon_Shield_Hylia',
    };
    t.after(() => {
        delete game.flags;
    });
    const buttons = { zl: true, r: false, zr: false };

    t.mock.method(api['longshot/input'].pad, 'state', () => ({ connected: true, buttons }));
    t.mock.method(api['longshot/player'].default, 'actor', () => ({ onGround: true, behaviour: 'LockOnWait' }));

    controller.guarded({ ...block, frame: boss.frame });
    step('Repel');
    controller.guarded({ ...block, frame: boss.frame });

    for (let frame = 0; frame < 48; frame++) {
        buttons.r = frame % 2 === 1;
        const rules = step('WeaponAttackChance');
        const blocked = rules.filter((r) => r.cancel);

        assert.ok(rules.length <= 16);
        assert.deepEqual(blocked, frame >= 34 && frame < 42 ? [{ key: boss.key, name: 'Repel', slot: 0, cancel: true }] : []);
    }
});

for (const [action, frame] of [[3_000, 37], [3_006, 45], [3_011, 23], [3_025, 27], [3_034, 86]]) {
    test(`repeated guards keep ${action} playing through the cane contact only`, (t) => {
        const { step, boss, controller, run } = attempt(t, 3, 0);
        const move = spectral.find((row) => row.action === action);
        const input = { connected: true, buttons: { zl: true, r: false, zr: true } };
        const block = { type: 'Player', sourceKey: boss.key, ownerKey: boss.key, reaction: 'held' };
        const link = { onGround: true, behaviour: 'LockOnWait' };
        const game = api['longshot/game'].default;
        let shield = 'Weapon_Shield_Hylia';

        game.flags = {
            /**
             * Report the equipped shield independently of the guard button.
             *
             * @param {string} flag - Equipment slot.
             * @returns {string} Equipped shield or empty slot.
             */
            text: (flag) => flag === 'PlayerStatus.EquipShield' ? shield : '',
        };
        t.after(() => {
            delete game.flags;
        });
        t.mock.method(api['longshot/input'].pad, 'state', () => input);
        t.mock.method(api['longshot/player'].default, 'actor', () => link);

        if (action === 3_025) {
            controller.phaseTwo();
        } else {
            run.phase = move.minimumPhase;
            t.mock.method(StaffCombat.prototype, 'offer', () => move);
        }

        step();
        /**
         * Inspect the actor-specific recoil rule during contact.
         *
         * @returns {object | undefined} Rule protecting this attack only.
         */
        const repelled = () => step(move.command, action, frame).find((r) => r.name === 'Repel' && r.cancel);

        assert.ok(!repelled(), 'even a held shoulder button does not remove the first opening');
        controller.guarded({ ...block, frame: boss.frame });
        assert.ok(!repelled(), 'one guard is not repeated pressure');
        controller.guarded({ ...block, frame: boss.frame });
        input.buttons.zr = false;
        boss.onGround = action !== 3_006;
        assert.deepEqual(repelled(), { key: boss.key, name: 'Repel', slot: 0, cancel: true });
        boss.onGround = true;
        boss.behaviour = 'BackStep';
        assert.ok(!repelled());
        boss.behaviour = 'BasicAttack';
        link.behaviour = 'SideStep';
        assert.ok(repelled(), 'the grounded end of a shielded sidestep can still block');
        link.onGround = false;
        assert.ok(!repelled(), 'never suppress recoil for a sidehop in flight');
        link.onGround = true;
        input.buttons.r = true;
        assert.ok(repelled(), 'ZL with R guards just like ZL alone');
        link.behaviour = 'BackFlip';
        assert.ok(!repelled());
        link.behaviour = 'LockOnWait';
        shield = '';
        assert.ok(!repelled());
        shield = 'Weapon_Shield_Hylia';

        if (action === 3_025) {
            boss.behaviour = 'InterruptRepelled';
            step(move.command, action, frame + 1);
            controller.guarded({ type: 'Player', sourceKey: boss.key, ownerKey: boss.key, reaction: 'held', frame: boss.frame });
        }

        const recovery = step(move.command, action, frame + 6);

        assert.ok(!recovery.some((r) => r.cancel && /Repel|Damage|GuardShock|Die/.test(r.name)));
        assert.deepEqual(recoils, [], 'do not replay a strike after guard');

        if (action === 3_025) {
            step(move.command, action, 68);
            assert.deepEqual(recoils, [[boss.actor, 0, 'Z_MargitHammer3026']], 'finish the setup without a retry');
        }
    });
}

test('a repelled cane leaves the non-looping body to finish instead of pinning the donor in Walk', (t) => {
    const { step, boss } = attempt(t, 3);
    const move = spectral.find((row) => row.action === 3_000);

    t.mock.method(StaffCombat.prototype, 'offer', () => move);
    step();
    step(move.command, move.action, 37);
    boss.behaviour = 'InterruptRepelled';
    step(move.command, move.action, 38);
    step(move.command, move.action, move.recover);
    assert.deepEqual(recoils, []);
});

for (const respite of ['damage', 'expiry']) {
    test(`a poke preserves repeated guard pressure but ${respite} restores the next light opening`, (t) => {
        const { step, boss, controller } = attempt(t, 2, 0);
        const block = { type: 'Player', sourceKey: boss.key, ownerKey: boss.key, reaction: 'held' };
        const link = { behaviour: 'InterruptGuard', onGround: true };
        const game = api['longshot/game'].default;

        t.mock.method(api['longshot/player'].default, 'actor', () => link);
        game.flags = {
            /**
             * Keep the shield equipped during recovery.
             *
             * @returns {string} Current shield.
             */
            text: () => 'Weapon_Shield_Hylia',
        };
        t.after(() => {
            delete game.flags;
        });
        controller.guarded({ ...block, frame: boss.frame });
        step('Repel');
        controller.guarded({ ...block, frame: boss.frame });
        controller.damaged({ key: boss.key, frame: boss.frame, amount: 1, life: 39, sourceKind: 'player' });
        assert.notEqual(step()[0].replace, 'Z_MargitKnife3014', 'wait for control after guard impact');
        link.behaviour = 'LockOnMove';
        assert.equal(step()[0].replace, 'Z_MargitKnife3014');

        for (let frame = 0; frame < 36; frame++) {
            step('WeaponAttackChance');
        }

        assert.ok(step('WeaponAttackChance').some((r) => r.name === 'Repel' && r.cancel));

        if (respite === 'damage') {
            controller.damaged({ type: 'Player', sourceKey: boss.key, ownerKey: boss.key, frame: boss.frame, amount: 4 });
        } else {
            for (let i = 0; i < 215; i++) {
                step('Repel');
            }
        }

        step('Walk');

        for (let frame = 0; frame < 36; frame++) {
            step('WeaponAttackChance');
        }

        assert.ok(!step('WeaponAttackChance').some((r) => r.name === 'Repel' && r.cancel));
    });
}

test('held shield contact keeps native recoil speed and a second hold draws the phase-one counter', (t) => {
    const { step, controller, boss } = attempt(t, 3, 0);
    const rates = t.mock.method(actors, 'setAnimRate');
    const clear = t.mock.method(actors, 'clearAnimRate');
    const held = { type: 'Player', sourceKey: boss.key, ownerKey: boss.key, reaction: 'held' };

    step('Repel');
    assert.equal(rates.mock.callCount(), 0);
    controller.guarded({ ...held, frame: boss.frame });
    step('Repel');
    step('Repel');
    assert.equal(rates.mock.callCount(), 0);
    step('BigDamageBack');
    assert.equal(clear.mock.callCount(), 0);
    assert.equal(rates.mock.callCount(), 0, 'do not speed up the actual punish opening');
    controller.guarded({ ...held, frame: boss.frame });
    assert.equal(step()[0].replace, 'Z_MargitStaff3021');
    assert.deepEqual(recoils, []);
});

for (const reaction of ['held', 'staggered', 'knockedBack']) {
    test(`confirmed guard pressure (${reaction}) reserves one simultaneous cane and sword slash`, (t) => {
        const { step, run, controller, boss, target } = attempt(t, 3);
        const block = { type: 'Player', sourceKey: boss.key, ownerKey: boss.key, frame: boss.frame, reaction };
        const slash = 'Z_MargitSword3031';

        run.phase = 2;
        controller.guarded({ ...block, nayrusLove: true });
        assert.notEqual(step()[0].replace, slash);

        controller.guarded(block);
        controller.guarded(block);
        assert.notEqual(step()[0].replace, slash, 'one block cannot earn a response twice');

        controller.guarded({ ...block, frame: boss.frame });
        assert.ok(!step('Repel').some((rule) => rule.replace));
        target.z += 2;
        assert.notEqual(step()[0].replace, slash);
        target.z -= 2;
        assert.equal(step()[0].replace, slash);
        step(slash, 3_031, 28);
        heldWeapon('Sword');
        step(slash, 3_031, 30);
        assert.notEqual(step()[0].replace, slash);
    });
}

/**
 * Bait the phase-two pressure response just outside the frontal sword lanes.
 *
 * @param {object} t - Test context.
 * @returns {object} Controller driver and movable target.
 */
function spread(t) {
    const duel = attempt(t, 1.6);

    duel.run.phase = 2;
    duel.boss.rotation.yaw = 53;

    for (let i = 0; i < 30; i++) {
        duel.step();
    }

    assert.equal(duel.step()[0].replace, 'Z_MargitSword3035');
    duel.boss.rotation.yaw = 0;
    duel.target.z = margitCenter.z + 2.5;

    return duel;
}

/**
 * Native collisions alone may damage Link, even when a spike misses or is late.
 *
 * @param {object} t - Test context.
 */
function requireNativeDamage(t) {
    const damage = t.mock.fn();

    actors.damage = damage;
    t.after(() => {
        delete actors.damage;
        assert.equal(damage.mock.callCount(), 0);
    });
}

for (const [action, lock, end] of [[3_038, 5, 17], [3_010, 34, 63], [3_031, 19, 34]]) {
    test(`${action} cannot chase a post-lock escape or add a synthetic hit`, async (t) => {
        const { step, boss, target } = staffOpener(t, action, 2.5);

        requireNativeDamage(t);
        step('WeaponAttack', action, lock);
        const turn = t.mock.method(actors, 'setRotation');
        const spawn = t.mock.method(actors, 'spawn');

        boss.rotation = { ...boss.rotation, yaw: -12 };
        target.x += 7.5;

        for (let frame = lock + 1; frame <= end + 2; frame++) {
            step('WeaponAttack', action, frame);
            assert.equal(cues.at(-1).frame, frame);
            assert.equal(cues.at(-1).action, action);
        }

        await setImmediate();
        assert.ok(turn.mock.callCount() > 0);
        assert.ok(turn.mock.calls.every(({ arguments: args }) => args[1].yaw === 0));
        assert.equal(spawn.mock.callCount(), 0);
        assert.deepEqual(impacts, []);
    });
}

for (const hit of [15, 69, null]) {
    test(`3035 isolates the in-range burst at ${hit ?? 'neither window'}`, async (t) => {
        const { step, target, run, boss } = spread(t);

        requireNativeDamage(t);

        for (const start of [15, 69]) {
            target.z = boss.position.z + (hit === start ? 2.5 : 4.5);
            step('WeaponAttack', 3_035, start - 6);
            await setImmediate();
            const [spike] = live.values();

            assert.ok(run.ownsCollider(spike.key));

            for (let frame = start; frame <= start + 3; frame++) {
                step('WeaponAttack', 3_035, frame);
                run.stepWeapons(1 / 30);
                assert.equal(spike.position.y, target.y + (hit === start ? 0.9 : 4.6));
            }

            assert.equal(run.contact(spike.key), hit === start);
            target.z = boss.position.z + 2.5;
            step('WeaponAttack', 3_035, start + 4);
            run.stepWeapons(1 / 30);
            assert.equal(run.ownsCollider(spike.key), false);
            assert.equal(run.contact(spike.key), false);
            assert.equal(live.size, 0);
        }

        step('WeaponAttack', 3_035, 105);
        await setImmediate();
        assert.equal(live.size, 0);
    });
}

for (const [start, hz] of [[15, 30], [69, 60]]) {
    test(`3035 f${start} expires on a stalled active pose at ${hz} Hz without rearming`, async (t) => {
        const { step, target, run } = spread(t);
        const dt = 1 / hz;

        let first;

        if (start === 69) {
            step('WeaponAttack', 3_035, 9);
            await setImmediate();
            [first] = live.values();
            step('WeaponAttack', 3_035, 15, dt);
            assert.equal(first.position.y, target.y + 0.9);

            for (let frame = 19; frame <= 21; frame++) {
                step('WeaponAttack', 3_035, frame, dt);
                run.stepWeapons(dt);
            }

            assert.equal(run.ownsCollider(first.key), false);
            assert.equal(run.contact(first.key), false);
            assert.equal(live.size, 0);
        }

        step('WeaponAttack', 3_035, start - 6);
        await setImmediate();
        const [spike] = live.values();

        assert.ok(spike.position.y > target.y + 4);
        assert.notEqual(spike.key, first?.key);
        step('WeaponAttack', 3_035, start, first ? 0.2 : dt);
        assert.equal(spike.position.y, target.y + 0.9);

        for (let i = 0; i < 10; i++) {
            step('WeaponAttack', 3_035, start, 0);
        }

        for (let i = 1; i < 4 * hz / 30; i++) {
            step('WeaponAttack', 3_035, start, dt);
            run.stepWeapons(dt);
            assert.equal(spike.position.y, target.y + 0.9);
        }

        for (let i = 0; i < 3; i++) {
            step('WeaponAttack', 3_035, start, dt);
            run.stepWeapons(dt);
            assert.ok(spike.position.y > target.y + 4);
            assert.equal(run.ownsCollider(spike.key), i < 2);
        }

        step('WeaponAttack', 3_035, start + 3, dt);
        await setImmediate();
        assert.equal(run.contact(spike.key), false);
        assert.equal(live.size, 0);
    });

    test(`3035 cannot acquire Link after stalling on the last sample of f${start}'s burst`, async (t) => {
        const { step, target, run } = spread(t);

        target.z += 2;
        step('WeaponAttack', 3_035, start - 6);
        await setImmediate();
        const [spike] = live.values();

        step('WeaponAttack', 3_035, start + 3);
        target.z -= 2;
        step('WeaponAttack', 3_035, start + 3);
        assert.equal(run.ownsCollider(spike.key), false);
        assert.equal(run.contact(spike.key), false);
        assert.equal(live.size, 0);
    });
}

test('3035 parks before each burst, spends each contact once and leaves the blade tail native', async (t) => {
    const { step, run, target } = spread(t);
    const command = 'Z_MargitSword3035';

    for (const start of [15, 69]) {
        step(command, 3_035, start - 6);
        await setImmediate();
        const [spike] = live.values();

        assert.ok(spike && spike.position.y > target.y + 4);
        step(command, 3_035, start - 1);
        assert.ok(spike.position.y > target.y + 4);
        step(command, 3_035, start);
        assert.deepEqual(spike.position, { ...target, y: target.y + 0.9 });
        assert.ok(run.contact(spike.key));
        step(command, 3_035, start + 1);
        await setImmediate();
        assert.equal(live.size, 0);
        step(command, 3_035, start + 4);
    }

    step(command, 3_035, 105);
    await setImmediate();
    assert.equal(live.size, 0);
});

test('3035 never plays back a cached in-cone position when a spawn resolves late', async (t) => {
    const { step, target, boss } = spread(t);
    const command = 'Z_MargitSword3035';

    step(command, 3_035, 10);
    step(command, 3_035, 15);
    boss.rotation.yaw = 70;
    step(command, 3_035, 16);
    await setImmediate();
    const [spike] = live.values();

    assert.ok(spike && spike.position.y > target.y + 4);
    boss.rotation.yaw = 0;
    target.z += 0.5;
    step(command, 3_035, 17);
    assert.deepEqual(spike.position, { ...target, y: target.y + 0.9 });
    step(command, 3_035, 19);
    assert.ok(spike.position.y > target.y + 4);
});

test('escaping a placed 3035 spike retires it even if Link reenters the same burst', async (t) => {
    const { step, run, target } = spread(t);
    const command = 'Z_MargitSword3035';

    step(command, 3_035, 11);
    await setImmediate();
    step(command, 3_035, 15);
    await setImmediate();
    const [spike] = live.values();

    assert.equal(spike.position.y, target.y + 0.9);
    target.z += 2;
    step(command, 3_035, 16);
    assert.ok(spike.position.y > target.y + 4);
    run.stepWeapons(1 / 60);
    target.z -= 2;
    step(command, 3_035, 18);
    await setImmediate();
    run.stepWeapons(1 / 60);
    assert.ok(spike.position.y > target.y + 4);
    run.stepWeapons(1 / 60);
    assert.equal(run.contact(spike.key), false);
    assert.equal(live.size, 0);
});

for (const stop of ['interrupt', 'expire', 'skip to next burst']) {
    test(`3035 discards a pending spike on ${stop}`, async (t) => {
        const { step, target } = spread(t);
        const command = 'Z_MargitSword3035';
        let resolve;

        host.pending = new Promise((done) => {
            resolve = done;
        });
        const spawn = t.mock.method(actors, 'spawn');

        step(command, 3_035, 9);
        assert.equal(spawn.mock.callCount(), 1);
        step(command, 3_035, 15);

        if (stop === 'interrupt') {
            step('BigDamageBack');
        } else {
            step(command, 3_035, stop === 'expire' ? 19 : 69);
        }

        resolve();
        await setImmediate();

        if (stop === 'skip to next burst') {
            const [next] = live.values();

            assert.equal(live.size, 1);
            assert.ok(next.position.y > target.y + 4);
            step(command, 3_035, 70);
            assert.deepEqual(next.position, { ...target, y: target.y + 0.9 });
            step(command, 3_035, 73);
            assert.ok(next.position.y > target.y + 4);

            return;
        }

        assert.equal(live.size, 0);
    });
}

test('3035 routes a late block once without consuming the next burst', async (t) => {
    const { step, run, target } = spread(t);
    const command = 'Z_MargitSword3035';

    step(command, 3_035, 10);
    await setImmediate();
    step(command, 3_035, 18);
    const [first] = live.values();

    assert.equal(first.position.y, target.y + 0.9);
    step(command, 3_035, 63);
    run.stepWeapons(1 / 60);
    await setImmediate();
    assert.ok(first.position.y > target.y + 4);
    step(command, 3_035, 69);
    run.stepWeapons(1 / 60);
    assert.ok(run.contact(first.key));
    assert.equal(run.contact(first.key), false);
    const [second] = live.values();

    assert.equal(second.position.y, target.y + 0.9);
    assert.ok(run.contact(second.key));
    assert.equal(run.contact(second.key), false);
});

for (const frame of [15, 19]) {
    test(`3035 controller teardown drops a placed or parked key at frame ${frame}`, async (t) => {
        const { step, run, controller } = spread(t);
        const command = 'Z_MargitSword3035';

        step(command, 3_035, 10);
        await setImmediate();
        step(command, 3_035, 15);
        step(command, 3_035, frame);
        const [spike] = live.values();

        controller.clear();
        assert.equal(run.ownsCollider(spike.key), false);
        assert.equal(run.contact(spike.key), false);
        assert.equal(live.size, 0);
    });
}

for (const refused of [false, true]) {
    test(`3035 interrupt retains only parked receipts until teardown (parking refused: ${refused})`, async (t) => {
        const { step, run, target } = spread(t);

        step('Z_MargitSword3035', 3_035, 10);
        await setImmediate();
        step('Z_MargitSword3035', 3_035, 15);
        const [spike] = live.values();

        if (refused) {
            t.mock.method(actors, 'setPosition', () => false);
        }

        step('BigDamageBack');
        assert.equal(run.ownsCollider(spike.key), !refused);

        if (!refused) {
            assert.ok(spike.position.y > target.y + 4);
        }

        const next = run.reset();

        assert.equal(live.size, 0);
        assert.equal(run.contact(spike.key), false);
        assert.equal(next.contact(spike.key), false);
    });
}

/**
 * Start a close phase change through the native retreating slash.
 *
 * @param {object} controller - Attempt-local controller.
 * @param {(command?: string, action?: number, frame?: number) => Array<object>} step - Sample the supplied command.
 * @returns {void}
 */
function heat(controller, step) {
    controller.phaseTwo();
    assert.equal(step()[0].replace, 'Z_MargitStaff3025');
    step('Z_MargitStaff3025', 3_025, 26);
    step('Z_MargitStaff3025', 3_025, 68);
    assert.equal(recoils.at(-1)[2], 'Z_MargitHammer3026');
}

for (const attack of ['JumpAttack', 'Z_MargitStaff3029']) {
    for (const result of ['miss', 'guard', 'direct', 'roll', 'air', 'out of range', 'interrupted',
        'wall', 'no floor', 'late dodge', 'late guard', 'no feedback']) {
        test(`${attack} delivers one short non-damaging shove on a supported miss: ${result}`, async (t) => {
            const native = attack === 'JumpAttack';
            const { step, boss, target, controller } = attempt(t, 7.8, 0.2);
            const link = { actor: {}, key: 'link', behaviour: 'LockOnWait', onGround: true, life: 12 };
            const velocity = t.mock.method(actors, 'setVelocity', () => true);
            const move = actors.setPosition;
            const pushes = [];
            const queue = [];

            t.mock.method(actors, 'setPosition', (actor, position, options) => {
                if (actor !== link.actor) {
                    return move(actor, position, options);
                }

                assert.ok(!options?.exact && !queue.length, 'never teleport or stack displacements');
                assert.ok(position.y === target.y && Math.abs(position.x - target.x) < 0.001);
                assert.ok(position.z > target.z && position.z <= target.z + 0.135);
                pushes.push(position);
                queue.push({ frame: boss.frame + 3, position });

                return true;
            });
            const mark = { ...target };

            t.mock.method(api['longshot/player'].default, 'actor', () => link);

            if (native) {
                boss.life = 25;
                boss.rotation.yaw = 90;
                mark.x = boss.position.x + 2.4;
                mark.z = boss.position.z + 0.05;
                step('JumpAttack_St');
                step('JumpAttack_Lp');
                boss.onGround = false;
                step(attack);
                boss.onGround = true;
                step(attack);
                await setImmediate();
                step(attack);
            } else {
                step('BackStep');
                step('Wait');
                step(attack, 3_029, 12);
                await setImmediate();
                step(attack, 3_029, 15);
                step(attack, 3_029, 52);
            }

            assert.deepEqual(staffMarks, []);
            Object.assign(target, mark);
            target.z += result === 'out of range' ? 2.1 : 1.65;
            link.onGround = result !== 'air';
            link.behaviour = result === 'roll' ? 'RollingAttack' : 'LockOnWait';
            step(attack, 3_029, 55, 1 / 60);
            assert.deepEqual(staffMarks, [mark]);
            assert.deepEqual(pushes, []);
            link.onGround = true;
            link.behaviour = 'LockOnWait';
            const slot = result === 'interrupted' ? 'BigDamageBack' : attack;

            if (result === 'wall') {
                host.shotRay = { hit: true, kind: 'object' };
            } else if (result === 'no floor') {
                /**
                 * A drop beyond the supported impact point.
                 *
                 * @returns {null} No floor.
                 */
                host.floorProbe = () => null;
            }

            step(slot, 3_029, 56, 1 / 60);
            const contact = { type: 'Player', frame: boss.frame, sourceKey: boss.key, ownerKey: boss.key };

            if (result === 'guard') {
                controller.guarded({ ...contact, reaction: 'held' });
            } else if (result === 'direct') {
                controller.damaged({ ...contact, amount: 8 });
            }

            for (let i = 57; i <= 83; ++i) {
                if (result !== 'no feedback' && queue[0]?.frame === boss.frame + 1) {
                    Object.assign(target, queue.shift().position);
                }

                link.behaviour = result === 'late dodge' && i === 64 ? 'BackFlip' : 'LockOnWait';

                if (result === 'late guard' && i === 64) {
                    controller.guarded({ ...contact, frame: boss.frame, reaction: 'held' });
                }

                step(slot, 3_029, i, 1 / 60);
                await setImmediate();
            }

            await setImmediate();
            assert.deepEqual(staffMarks, [mark]);
            assert.equal(live.size, 0, 'native contact alone owns staff damage');
            assert.equal(velocity.mock.callCount(), 0, 'do not compound a controller step with velocity');

            if (result === 'miss') {
                assert.ok(pushes.length > 1);
                assert.ok(target.z - mark.z > 1.8 && target.z - mark.z <= 2.001);
            } else if (result === 'no feedback') {
                assert.equal(pushes.length, 1, 'do not shove twice while the prior write is pending');
            } else {
                assert.deepEqual(pushes, []);
            }
        });
    }
}

for (const loss of ['gap', 'no floor', 'death', 'air', 'exit']) {
    test(`J1 cannot resolve a stale or unsupported mark after ${loss}`, async (t) => {
        const { step, boss } = attempt(t, 3);

        if (loss === 'no floor') {
            /**
             * Report an unsupported landing.
             *
             * @returns {null} No floor under the staff.
             */
            host.floorProbe = () => null;
        }

        boss.life = 25;
        step('JumpAttack');
        await setImmediate();
        boss.frame += loss === 'gap' ? 1 : 0;
        boss.onGround = loss !== 'air';
        boss.life = loss === 'death' ? 0 : 25;

        for (let i = 0; i < 8; ++i) {
            step(loss === 'exit' ? 'Repel' : 'JumpAttack');
        }

        if (loss === 'exit') {
            // A second J1 cannot inherit the abandoned probe, even at the same root.
            for (let i = 0; i < 5; ++i) {
                step('JumpAttack');
            }
        }

        assert.deepEqual(staffMarks, []);
    });
}

test('rim containment owns the landing write instead of a second 3029 root and impact', async (t) => {
    const { step, boss } = attempt(t, 7.8, 0.2);

    step('BackStep');
    step('Wait');
    step('Z_MargitStaff3029', 3_029, 12);
    await setImmediate();
    step('Z_MargitStaff3029', 3_029, 15);
    boss.position = { ...margitCenter, x: margitCenter.x + margitRadius + 0.3 };
    const move = t.mock.method(actors, 'setPosition');

    step('Z_MargitStaff3029', 3_029, 55);
    assert.equal(move.mock.callCount(), 1);
    assert.ok(boss.position.x > margitCenter.x + margitRadius);
    assert.deepEqual(staffMarks, []);
    boss.position = margitCenter;
    step('Z_MargitStaff3029', 3_029, 56);
    assert.equal(move.mock.callCount(), 1, 'do not resume a superseded arc when the root comes back inside');
});

for (const [action, lock, launch, impact] of [[3_013, 41, null, 60], [3_026, 65, 85, 129], [3_027, 10, 15, 58]]) {
    for (const outcome of ['contact', 'expire', 'outside', 'air', 'roll', 'direct', 'guard', 'pending escape']) {
        test(`${action} wave uses the f${lock} mark and retires after ${outcome}`, async (t) => {
            const { step, run, boss, target, controller } = staffOpener(t, action, 3.2);
            const link = { actor: {}, behaviour: 'LockOnMove', onGround: true, life: 12 };

            requireNativeDamage(t);
            t.mock.method(api['longshot/player'].default, 'actor', () => link);
            const pushes = t.mock.method(actors, 'setVelocity', () => true);
            const spawn = t.mock.method(actors, 'spawn');

            step('WeaponAttack', action, lock - 1);
            target.z += 0.5;
            const mark = { ...target };

            step('WeaponAttack', action, lock);
            await setImmediate();
            target.x += outcome === 'outside' ? 6.51 : 5;

            if (launch) {
                step('WeaponAttack', action, launch);
            }

            step('WeaponAttack', action, impact - 1);
            assert.equal(spawn.mock.callCount(), 0);
            assert.deepEqual(impacts, []);
            link.onGround = outcome !== 'air';
            link.behaviour = outcome === 'roll' ? 'RollingAttack' : 'LockOnMove';
            const contact = { type: 'Player', sourceKey: boss.key, ownerKey: boss.key, frame: boss.frame };

            if (outcome === 'direct') {
                controller.damaged({ ...contact, amount: 4 });
            }

            step('WeaponAttack', action, impact);
            assert.deepEqual(impacts, [{ point: mark, light: action !== 3_026 }]);

            if (outcome === 'guard') {
                controller.guarded({ ...contact, reaction: 'held', frame: boss.frame });
            }

            link.onGround = true;
            link.behaviour = 'LockOnMove';
            target.x = mark.x + 5;
            let resolve;

            if (outcome === 'pending escape') {
                host.pending = new Promise((done) => {
                    resolve = done;
                });
            }

            const armed = outcome === 'contact' || outcome === 'expire' || outcome === 'pending escape';

            for (let i = 1; i <= 16; i++) {
                step('WeaponAttack', action, impact + i);
                run.stepWeapons(1 / 30);

                if (i === 5 && armed) {
                    assert.equal(spawn.mock.callCount(), 1);

                    if (resolve) {
                        target.x = mark.x + 7.5;
                    } else {
                        await setImmediate();
                        const [spike] = live.values();

                        assert.ok(run.ownsCollider(spike.key));
                        assert.deepEqual(spike.position, { ...target, y: target.y + 0.9 });

                        if (outcome === 'contact') {
                            assert.ok(run.contact(spike.key));
                        }
                    }
                }

                if (i === 6 && resolve) {
                    resolve();
                    await setImmediate();
                    assert.equal(live.size, 0);
                    target.x = mark.x + 5;
                }
            }

            await setImmediate();
            assert.equal(spawn.mock.callCount(), armed ? 1 : 0);
            assert.equal(pushes.mock.callCount() > 0, armed);

            if (armed) {
                const key = await spawn.mock.calls[0].result;

                assert.equal(run.ownsCollider(key), false);
                assert.equal(run.contact(key), false);
            }

            assert.equal(live.size, 0);
        });
    }
}

for (const outcome of ['miss', 'direct', 'blocked', 'sidehop', 'roll', 'backflip', 'airborne', 'escaped']) {
    test(`a hammer landing reserves one dodgeable wave for a missed swing: ${outcome}`, async (t) => {
        const { step, run, boss, controller, target } = attempt(t, 3.2);
        const link = { actor: {}, behaviour: 'LockOnMove', onGround: true };
        const pushes = [];

        t.mock.method(api['longshot/player'].default, 'actor', () => link);
        t.mock.method(actors, 'setVelocity', (actor, velocity) => {
            assert.equal(actor, link.actor);
            pushes.push(velocity);

            return true;
        });
        run.phase = 2;
        heat(controller, step);
        step('Z_MargitHammer3026', 3_026, 65);
        await setImmediate();
        step('Z_MargitHammer3026', 3_026, 85);
        target.x += outcome === 'escaped' ? 6.51 : 6.5;
        link.onGround = outcome !== 'airborne';
        link.behaviour = { sidehop: 'SideStep', roll: 'RollingAttack', backflip: 'BackFlip' }[outcome] ?? 'LockOnMove';
        step('Z_MargitHammer3026', 3_026, 128);
        const contact = { type: 'Player', sourceKey: boss.key, ownerKey: boss.key, frame: boss.frame };

        if (outcome === 'direct') {
            controller.damaged({ ...contact, amount: 5 });
        }

        step('Z_MargitHammer3026', 3_026, 129);
        assert.equal(impacts.length, 1);
        assert.deepEqual(pushes, []);
        link.onGround = true;
        link.behaviour = 'LockOnMove';
        step('Z_MargitHammer3026', 3_026, 130);

        if (outcome === 'blocked') {
            controller.guarded({ ...contact, frame: boss.frame, reaction: 'held' });
        }

        for (let frame = 131; frame <= 160; ++frame) {
            if (frame === 140) {
                await setImmediate();
                const spikes = [...live.values()].filter((body) => body.type === 'Obj_MoveSpike_A_01'
                    && body.position.x === target.x && body.position.y === target.y + 0.9);

                assert.equal(spikes.length, outcome === 'miss' ? 1 : 0);

                if (spikes.length) {
                    assert.ok(run.ownsCollider(spikes[0].key));
                }
            }

            step('Z_MargitHammer3026', 3_026, frame);
        }

        if (outcome === 'miss') {
            assert.ok(pushes.length >= 3 && pushes.length < 12);
            assert.ok(pushes[0].x > 10 && pushes.at(-1).x < pushes[0].x);
            assert.ok(pushes.every((v) => v.x > 0 && v.y === 0 && v.z === 0));
        } else {
            assert.deepEqual(pushes, []);
        }
    });
}

test('the transition chains the closing staff plunge into the leap slam at close range', (t) => {
    const { step, controller } = attempt(t, 3.2);

    controller.phaseTwo();
    assert.equal(step()[0].replace, 'Z_MargitStaff3025');
    step('Z_MargitStaff3025', 3_025, 26);
    step('Z_MargitStaff3025', 3_025, 68);
    assert.equal(recoils.at(-1)[2], 'Z_MargitHammer3026');
});

test('the reserved hammer waits through a distant backstep and Run for an aligned approach', (t) => {
    const { step, controller, boss, target } = attempt(t, 12.744);

    controller.phaseTwo();
    assert.ok(!step('BackStep_Ed').some((r) => r.replace));
    target.z = boss.position.z + 12.626;
    assert.ok(!step('Run').some((r) => r.replace));
    target.z = boss.position.z + 6.5;
    boss.rotation.yaw = 61;
    assert.ok(!step('Run').some((r) => r.replace));
    boss.rotation.yaw = 0;
    const armed = step('Run');

    assert.equal(armed.find((r) => r.name === 'Walk')?.replace, 'Z_MargitHammer3026');
    assert.ok(!armed.some((r) => r.name === 'Run' && (r.replace || r.cancel)));
    assert.deepEqual(recoils, []);
});

test('the transition leaps the golden hammer directly beyond 6 m', (t) => {
    const { step, controller } = attempt(t, 6.5);

    controller.phaseTwo();
    assert.equal(step()[0].replace, 'Z_MargitHammer3026');
});

test('the leap slam latches phase two at frame 13, not before', (t) => {
    const { step, run, controller } = attempt(t, 6.5);

    controller.phaseTwo();
    assert.equal(step()[0].replace, 'Z_MargitHammer3026');
    step('Z_MargitHammer3026', 3_026, 12);
    assert.equal(flare, undefined, 'no glow before heat');
    assert.equal(run.phase, 1);
    step('Z_MargitHammer3026', 3_026, 13);
    assert.equal(run.phase, 2);
    assert.deepEqual(flare, { point: margitCenter, frame: 13, end: 199 });
    step('Walk');
    assert.equal(flare, undefined, 'a lost body releases the flare immediately');
});

test('a stalled hammer clock holds its flare and poise until the actual body exits', (t) => {
    const { step, controller, boss } = attempt(t, 6);

    controller.phaseTwo();
    step();
    step('WeaponAttack', 3_026, 13);

    for (let frame = 13; frame <= 185; frame++) {
        if ([13, 85, 129, 173].includes(frame)) {
            controller.damaged({ key: boss.key, frame: boss.frame, amount: 2, life: 20, sourceKind: 'player' });
        }

        step('WeaponAttack', 3_026, frame);
    }

    assert.equal(flare.frame, 185);
    const held = flare;

    for (let i = 0; i < 90; i++) {
        step('WeaponAttack', 3_026, 185);
    }

    assert.deepEqual(flare, held);
    assert.deepEqual(recoils, []);
    step('Walk');
    assert.deepEqual(recoils, [[boss.actor, 0, 'BigDamageBack']]);
    assert.equal(flare, undefined);
});

test('an unavailable hammer leaves pursuit free until a safe direct retry', async (t) => {
    const { step, controller, boss } = attempt(t, 7);
    const start = boss.position.z;

    controller.revoke();
    const unavailable = t.mock.method(actors, 'setAnimVar', () => false);

    controller.phaseTwo();

    for (let i = 0; i < 30; ++i) {
        assert.ok(!step().some((rule) => rule.replace));
        await setImmediate();
    }

    assert.ok(boss.position.z > start);
    assert.equal(shapes.size, 0);
    unavailable.mock.restore();
    assert.equal(step()[0].replace, 'Z_MargitHammer3026');
});

for (const chained of [false, true]) {
    test(`a confirmed transform holds intimidation but not a native retreat (chained: ${chained})`, (t) => {
        const { step, controller, boss } = attempt(t, chained ? 3 : 4.497);
        /**
         * Check only voluntary donor requests are held.
         *
         * @param {Array<object>} rules - Current body request rules.
         * @param {boolean} expected - Whether a confirmed transition owns the body.
         * @returns {void}
         */
        const held = (rules, expected) => {
            assert.ok(rules.length <= 16);

            assert.equal(rules.some((r) => r.name === 'Intimidation' && r.key === boss.key && r.slot === 0 && r.cancel), expected);

            if (expected) {
                assert.ok(rules.some((r) => r.name === 'WeaponAttackChance' && r.cancel));
            }

            assert.ok(!rules.some((r) => (r.cancel || r.replace)
                && (!r.name || /BackStep|JumpAttack|BigDamageBack|Repel|GuardShock|Die/.test(r.name))));
        };

        controller.phaseTwo();
        held(step(), false);

        if (chained) {
            held(step('Z_MargitStaff3025', 3_025, 26), true);
            held(step('Z_MargitStaff3025', 3_025, 68), true);
        }

        held(step('WeaponAttack', 3_027, 4), false);

        for (const frame of [5, 13, 125, 129, 173, 198.172]) {
            held(step('WeaponAttack', 3_026, frame), true);
        }

        held(step('WeaponAttack', 3_026, 199), true);
        assert.equal(recoils.at(-1)[2], 'Z_SettleCrouch');
        held(step('Z_SettleCrouch'), true);
        impacts.length = 0;
    });
}

for (const [action, range, lock, launch, descent, impact] of [
    [3_026, 2.82, 65, 85, 123, 129], [3_027, 7.4, 10, 15, 52, 58], [3_029, 8, 12, 15, 51, 55],
]) {
    test(`supported ${action} descent releases Fall at impact and Land on ground feedback`, async (t) => {
        const { step, boss, controller, run, target } = attempt(t, range, action === 3_027 ? hammerRoll : 0.2);
        const command = action === 3_029 ? 'Z_MargitStaff3029' : `Z_MargitHammer${action}`;

        boss.life = 25;

        if (action === 3_026) {
            heat(controller, step);
            boss.behaviour = 'InterruptRepelled';
            target.z = boss.position.z + 3.75;
        } else {
            run.phase = action === 3_027 ? 2 : 1;
            step('BackStep');
            step('Wait');
        }

        const windup = step(command, action, lock);

        assert.ok(!windup.some((rule) => /^(Fall|Land)$/.test(rule.name) && rule.cancel));
        await setImmediate();

        if (action === 3_026) {
            step(command, action, 81);
            controller.damaged({ type: 'Player', sourceKey: boss.key, ownerKey: boss.key, amount: 4, frame: boss.frame });
        }

        step(command, action, launch);
        boss.onGround = false;

        for (let frame = descent; frame < impact; frame++) {
            const rules = step(command, action, frame);

            for (const name of ['Fall', 'Land']) {
                assert.ok(rules.some((rule) => rule.name === name && rule.key === boss.key && rule.slot === 0 && rule.cancel),
                    `${name} at ${frame}`);
            }

            assert.ok(!rules.some((rule) => rule.cancel && /Die|BigDamage|GuardShock|Repel|BackStep|JumpAttack/.test(rule.name)));
        }

        boss.behaviour = 'InterruptFall';
        const landed = step(command, action, impact);

        assert.ok(!landed.some((rule) => rule.name === 'Fall' && rule.cancel));
        assert.ok(landed.some((rule) => rule.name === 'Land' && rule.cancel));
        boss.onGround = true;
        const recovered = step(command, action, impact + 1);

        assert.ok(!recovered.some((rule) => /^(Fall|Land)$/.test(rule.name) && rule.cancel));

        if (action === 3_026) {
            step(command, action, 199);
            assert.equal(recoils.at(-1)[2], 'Z_SettleCrouch');
        }

        assert.equal(action === 3_029 ? staffMarks.length : impacts.length, 1);
    });
}

for (const loss of ['no floor', 'unsupported takeoff', 'refused movement', 'death', 'lost clock', 'below footing']) {
    test(`a leap leaves native falling alone after ${loss}`, async (t) => {
        const { step, boss, controller } = attempt(t, 6.5);

        boss.life = 25;
        controller.phaseTwo();
        step();

        if (loss === 'no floor') {
            /**
             * Simulate a landing probe over open air.
             *
             * @returns {null} No ground beneath the committed landing.
             */
            host.floorProbe = () => null;
        }

        step('WeaponAttack', 3_026, 65);
        await setImmediate();
        boss.onGround = loss !== 'unsupported takeoff';
        step('WeaponAttack', 3_026, 85);
        boss.onGround = false;

        if (loss === 'refused movement') {
            t.mock.method(actors, 'setPosition', () => false);
        }

        if (loss === 'below footing') {
            boss.position = { ...boss.position, y: margitCenter.y - 2 };
        }

        boss.life = loss === 'death' ? 0 : 25;
        const rules = step('WeaponAttack', loss === 'lost clock' ? 3_027 : 3_026, 123);

        assert.ok(!rules.some((rule) => /^(Fall|Land|Die)$/.test(rule.name) && rule.cancel));
        step('Fall');
        assert.deepEqual(impacts, []);
    });
}

test('no other attack is armed while the leap slam flies', (t) => {
    const { step, controller } = attempt(t, 6.5);

    controller.phaseTwo();
    assert.equal(step()[0].replace, 'Z_MargitHammer3026');
    step('Z_MargitHammer3026', 3_026, 5);

    for (let frame = 6; frame <= 40; frame++) {
        const rules = step('Z_MargitHammer3026', 3_026, frame);

        assert.ok(rules.every((rule) => !rule.replace), 'the planted slam arms no second attack');
    }
});

test('a leap slam settles into an authored crouch, rises on the timer and releases to the stride', (t) => {
    const { step, controller, boss } = attempt(t, 6.5);

    controller.phaseTwo();
    assert.equal(step()[0].replace, 'Z_MargitHammer3026');

    for (let frame = 5; frame <= 198; frame++) {
        step('Z_MargitHammer3026', 3_026, frame);
    }

    assert.deepEqual(recoils, [], 'no stride or settle at the ordinary f173 cancel');
    assert.equal(cues.at(-1).frame, 198);
    assert.equal(flare.frame, 198, 'the flare follows the take, not a countdown');
    const entry = step('Z_MargitHammer3026', 3_026, 199);

    assert.equal(flare, undefined);

    assert.deepEqual(recoils, [[boss.actor, 0, 'Z_SettleCrouch']]);

    for (const stride of ['Walk', 'Run']) {
        assert.ok(entry.some((rule) => rule.name === stride && rule.cancel), 'hold the first crouch sample');
    }

    impacts.length = 0;

    // The hold is 30 source frames; accumulated 1/30 samples cross one second on the 31st.
    for (let i = 0; i < 30; i++) {
        step('Z_SettleCrouch');
    }

    assert.ok(!recoils.some(([, , name]) => name === 'Z_SettleRise'), 'the crouch holds its last frame');
    step('Z_SettleCrouch');
    assert.equal(recoils.at(-1)[2], 'Z_SettleRise', 'the crouch rises when the settle timer expires');

    // The rise holds 23 source frames, then releases the body to the donor's request stream.
    for (let i = 0; i < 23; i++) {
        step('Z_SettleRise');
    }

    assert.equal(recoils.filter(([, , name]) => name === 'Z_SettleRise').length, 1, 'the rise holds before releasing');
    step('Z_SettleRise');
    assert.equal(recoils.filter(([, , name]) => name === 'Z_SettleRise').length, 2, 'the rise releases the body once');

    step('Walk');
    assert.equal(recoils.filter(([, , name]) => name === 'Z_SettleCrouch').length, 1, 'one crouch per landing');
});

test('crouch and rise hold one ground reference across delayed Strafe snapshots until handoff', (t) => {
    const { boss, step } = attempt(t, 6);
    const origin = boss.position;
    const corrections = [];
    const turns = t.mock.method(actors, 'setRotation');

    boss.life = 25;
    boss.behaviour = 'Strafe';
    t.mock.method(actors, 'setPosition', (_actor, point, options) => {
        assert.equal(point.y, boss.position.y);
        assert.ok(!options?.exact);
        corrections.push(point);

        return true;
    });
    step('Z_SettleCrouch');

    for (let i = 1; i <= 30; i++) {
        boss.position = { ...origin, x: origin.x + (1 + i % 3) * 0.05, y: origin.y + i / 1_000 };
        boss.rotation = { ...boss.rotation, yaw: 10 };
        step('Z_SettleCrouch');
    }

    assert.deepEqual(recoils.map((entry) => entry[2]), ['Z_SettleRise']);
    const crouch = corrections.length;

    for (let i = 0; i < 23; i++) {
        step('Z_SettleRise');
    }

    assert.ok(crouch && corrections.length > crouch);
    assert.ok(corrections.every((point) => point.x === origin.x && point.z === origin.z));
    assert.ok(turns.mock.callCount() && turns.mock.calls.every((call) => call.arguments[1].yaw === 0));
    const held = corrections.length;

    step('Z_SettleRise');
    step('Z_SettleRise');
    step('Walk');
    assert.deepEqual(recoils.map((entry) => entry[2]), ['Z_SettleRise', 'Walk']);
    assert.equal(corrections.length, held, 'the stride owns the root as soon as handoff succeeds');
});

for (const interruption of ['JumpAttack', 'air']) {
    test(`a continuing crouch anchors fresh ground after ${interruption}, never the abandoned root`, (t) => {
        const { step, boss } = attempt(t, 6);
        const move = t.mock.method(actors, 'setPosition');
        const turns = t.mock.method(actors, 'setRotation');
        const origin = boss.position;

        boss.life = 25;
        boss.behaviour = 'Strafe';
        step('Z_SettleCrouch');
        boss.behaviour = interruption === 'air' ? 'Strafe' : interruption;
        boss.onGround = interruption !== 'air';
        boss.position = { ...origin, x: origin.x + 0.15 };
        step('Z_SettleCrouch');
        boss.onGround = true;
        boss.behaviour = 'Strafe';
        boss.speed = 3;
        const landed = { ...origin, x: origin.x + 2 };

        boss.position = landed;
        boss.rotation = { ...boss.rotation, yaw: 17 };
        step('Z_SettleCrouch');
        assert.deepEqual(move.mock.calls.map((call) => call.arguments[1]), [landed]);
        assert.equal(turns.mock.callCount(), 0);
        boss.position = { ...landed, x: landed.x + 0.05, y: landed.y + 0.01 };
        boss.rotation = { ...boss.rotation, yaw: 19 };
        step('Z_SettleCrouch');
        assert.deepEqual(move.mock.calls.at(-1)?.arguments[1], { ...landed, y: landed.y + 0.01 });
        assert.equal(turns.mock.calls[0]?.arguments[1].yaw, 17);
    });
}

test('Strafe holds through repeated support gaps and three-sample feedback without an extra stride and recoil', (t) => {
    const { step, boss } = attempt(t, 6);
    const queue = [];
    const velocity = t.mock.method(actors, 'setVelocity');

    boss.life = 25;
    boss.behaviour = 'Strafe';
    boss.velocity = { x: 3, y: 0, z: 0 };
    t.mock.method(actors, 'setPosition', (_actor, point, options) => {
        assert.ok(boss.onGround && !options?.exact);
        assert.equal(point.y, boss.position.y);
        queue[boss.frame + 3] = point;

        return true;
    });

    for (let tick = 0; tick < 50; tick++) {
        boss.onGround = tick % 8 !== 3;
        const base = queue[boss.frame + 1] ?? boss.position;
        const x = base.x + (tick < 3 ? 0 : 0.05);

        assert.ok(x >= boss.position.x - 0.001, `a delayed correction reversed Strafe at tick ${tick}`);
        boss.position = { ...base, x, y: boss.position.y + 0.001 };
        step(recoils.length ? 'Z_SettleRise' : 'Z_SettleCrouch');
    }

    assert.ok(boss.position.x - margitCenter.x < 0.36, 'only unsupported samples may add another stride');
    assert.deepEqual(recoils, [[boss.actor, 0, 'Z_SettleRise']]);
    assert.equal(velocity.mock.callCount(), 0);
});

test('a quiet settle needs no writes and moving holds yield to containment and a real jump', (t) => {
    const { step, boss } = attempt(t, 6);
    const move = t.mock.method(actors, 'setPosition', () => true);

    boss.behaviour = 'Strafe';
    boss.life = 25;
    boss.velocity = { x: 0, y: 0, z: 0 };

    for (let tick = 0; tick < 6; tick++) {
        step('Z_SettleCrouch');
    }

    assert.equal(move.mock.callCount(), 0);
    boss.velocity.x = 3;
    step('Z_SettleCrouch');
    assert.deepEqual(move.mock.calls[0].arguments[1], boss.position);
    boss.position = { ...boss.position, x: boss.position.x + 0.5 };
    step('Z_SettleCrouch');
    assert.equal(move.mock.callCount(), 1);
    boss.position = { ...boss.position, x: margitCenter.x + margitRadius + 0.1 };
    step('Z_SettleCrouch');
    assert.equal(move.mock.callCount(), 2);
    assert.ok(move.mock.calls[1].arguments[1].x < boss.position.x);
    boss.position = margitCenter;
    step('JumpAttack_St');
    assert.equal(move.mock.callCount(), 2);
});

test('a Run replant under rise does not recoil a stride when position writes arrive three samples late', (t) => {
    const { step, boss } = attempt(t, 7);
    const queue = [];

    boss.life = 25;
    boss.behaviour = 'Run';
    t.mock.method(actors, 'setPosition', (_actor, point, options) => {
        assert.ok(boss.onGround && !options?.exact);
        assert.equal(point.y, boss.position.y);
        queue[boss.frame + 3] = point;

        return true;
    });
    step('Z_SettleRise');
    boss.onGround = false;
    step('Z_SettleRise');
    boss.onGround = true;
    boss.speed = 3.67;
    const landed = { ...boss.position, z: boss.position.z + 0.2 };

    boss.position = landed;
    step('Z_SettleRise');

    // The last queued hold still covers the first update. Then Run adds a stride after each write.
    for (const stride of [0.005, 0.071, 0.075, 0.079, 0.082]) {
        const base = queue[boss.frame + 1] ?? boss.position;
        const next = { ...base, z: base.z + stride };

        assert.ok(next.z >= boss.position.z - 0.002, 'a delayed hold must not pull the body back a stride');
        boss.position = next;
        step('Z_SettleRise');
    }

    assert.ok(boss.position.z - landed.z < 0.09, 'the hold still arrests forward travel');
});

for (const escape of ['BackStep', 'air', 'relocation', 'death']) {
    test(`a standalone rise abandons its ground reference on ${escape}`, (t) => {
        const { step, boss } = attempt(t, 6);
        const move = t.mock.method(actors, 'setPosition');
        const turns = t.mock.method(actors, 'setRotation');
        const origin = boss.position;

        step('Z_SettleRise');
        boss.position = { ...origin, x: origin.x + 0.1 };
        boss.rotation = { ...boss.rotation, yaw: 8 };
        step('Z_SettleRise');
        assert.equal(move.mock.callCount(), 1);
        assert.equal(turns.mock.callCount(), 1);
        boss.position = { ...origin, x: origin.x + (escape === 'relocation' ? 0.46 : 0.15) };
        boss.life = escape === 'death' ? 0 : 25;
        boss.onGround = escape !== 'air';
        step(escape === 'BackStep' ? escape : 'Z_SettleRise');
        boss.position = { ...origin, x: origin.x + 0.2 };
        boss.onGround = true;
        boss.life = 25;
        step(escape === 'BackStep' ? 'BackStep_Ed' : 'Z_SettleRise');
        assert.equal(move.mock.callCount(), 1);
        assert.equal(turns.mock.callCount(), 1);
    });
}

test('a rise resumes grounded gait once even when the first request is refused', (t) => {
    const { boss, step } = attempt(t, 6);

    boss.life = 12;
    boss.behaviour = 'Run';
    boss.rotation.yaw = 90;

    for (let i = 0; i < 25; i++) {
        step('Z_SettleRise');
    }

    assert.deepEqual(recoils, [], 'neither stop nor run sideways when the rise ends');
    boss.rotation.yaw = 0;
    t.mock.method(actors, 'play', () => false, { times: 1 });
    step('Z_SettleRise');
    assert.deepEqual(recoils, []);
    step('Z_SettleRise');
    step('Z_SettleRise');
    assert.deepEqual(recoils, [[boss.actor, 0, 'Z_ResumeRun']]);
});

for (const [action, frame] of [[3_025, 26], [3_025, 68], [3_026, 12], [3_026, 63], [3_026, 125]]) {
    test(`native retreat interrupts the transform at ${action} f${frame} and owns its landing`, async (t) => {
        const staff = action === 3_025;
        const heated = !staff && frame >= 13;
        const { step, boss, controller, run, target } = attempt(t, staff ? 3 : 6.5, 0);

        controller.phaseTwo();
        const opener = step()[0].replace;

        step(opener, action, 5);

        if (frame === 125) {
            step(opener, action, 65);
            await setImmediate();
            step(opener, action, 85);
            boss.onGround = false;
        }

        const protectedRules = step(opener, action, frame);

        assert.ok(protectedRules.some((r) => r.name === 'Intimidation' && r.cancel));
        assert.ok(!protectedRules.some((r) => (!r.name || r.name.startsWith('BackStep')) && (r.cancel || r.replace)));
        assert.equal(run.phase, heated ? 2 : 1);

        if (frame === 68) {
            assert.equal(recoils.pop()[2], 'Z_MargitHammer3026', 'the retreat wins over a queued handoff');
        }

        // The old clock can outlive its slot. Neither the impact nor the settle belongs to the retreat.
        boss.behaviour = 'BackStep';
        boss.onGround = false;
        assert.ok(!step('BackStep', action, 129).some((rule) => rule.replace || rule.cancel));
        assert.equal(shapes.size, 0);
        boss.onGround = true;
        boss.position = { ...boss.position, y: margitCenter.y };
        target.z = boss.position.z + 2.62;
        const landing = step('BackStep_Ed', action, 199);

        assert.equal(cues.at(-1).frame, frame);
        assert.deepEqual(impacts, []);
        assert.deepEqual(recoils, []);
        assert.equal(run.phase, heated ? 2 : 1);
        assert.ok(!landing.some((r) => (!r.name || r.name.startsWith('BackStep')) && (r.cancel || r.replace)));
        const next = landing.find((r) => r.name === 'Run')?.replace;
        const move = spectral.find((candidate) => candidate.command === next);

        assert.ok(move);
        assert.notEqual(move.action, 3_025);
        assert.equal(move.action === 3_026, !heated, 'only an unheated transition retries the leap');
        step(next, move.action, 5);
        assert.deepEqual(cues.at(-1), { action: move.action, previous: -1, frame: 5 });
    });
}

test('an ordinary phase-two 3026 still settles at its movement cancel without a flare', (t) => {
    const { step, run } = attempt(t, 5);

    run.phase = 2;
    t.mock.method(StaffCombat.prototype, 'offer', () => spectral.find((move) => move.action === 3_026));
    step();
    const rules = step('WeaponAttack', 3_026, 13);

    assert.ok(rules.some((rule) => rule.cancel && rule.name === 'Intimidation'));
    assert.ok(!rules.some((rule) => rule.cancel && rule.name === 'BackStep'));
    assert.equal(flare, undefined);
    step('WeaponAttack', 3_026, 172);
    assert.deepEqual(recoils, []);
    step('WeaponAttack', 3_026, 173);
    assert.equal(recoils.at(-1)[2], 'Z_SettleCrouch');
});

test('a pending rear reservation turns before arming an opener', (t) => {
    const { step, controller, boss, target } = attempt(t, 4.5);
    const turns = t.mock.method(actors, 'setRotation');

    controller.phaseTwo();
    target.z -= 9;

    for (let i = 0; i < 28; ++i) {
        assert.ok(!step('QuickTurn').some((rule) => rule.replace));
    }

    const yaw = turns.mock.calls.at(-1).arguments[1].yaw;

    assert.ok(Math.abs(yaw) > 145);
    boss.rotation = { ...boss.rotation, yaw };
    assert.equal(step()[0].replace, 'Z_MargitHammer3026');
});

/**
 * Recover the confirmed phase lead after Link takes the f28 staff hit.
 *
 * @param {object} t - Test context.
 * @param {string} [behaviour] - Native state displaced by the lead.
 * @returns {object} Attempt awaiting the recovery Walk.
 */
function recoverLead(t, behaviour = 'ConsecutiveAttack') {
    const duel = attempt(t, 2.21);
    const { step, boss, controller } = duel;
    const lead = 'Z_MargitStaff3025';

    boss.life = 25;
    controller.phaseTwo();
    assert.equal(step()[0].replace, lead);
    boss.behaviour = behaviour;
    step(lead, 3_025, 5);
    step(lead, 3_025, 28);
    controller.damaged({ type: 'Player', frame: boss.frame, sourceKey: boss.key, ownerKey: boss.key, amount: 0 });
    step(lead, 3_025, 68);
    step(lead, 3_025, 83);
    assert.deepEqual(recoils, [], 'contact ends the optional chain');
    step(lead, 3_025, 84);
    assert.deepEqual(recoils, [[boss.actor, 0, 'Walk']]);

    return duel;
}

for (const behaviour of ['BasicAttack', 'ConsecutiveAttack', 'Wait']) {
    test(`a displaced ${behaviour} gets one reserved hammer after the recovery Walk misses its redirect`, async (t) => {
        const { step, boss, run, target } = recoverLead(t, behaviour);
        const stop = t.mock.method(actors, 'stopAnimation');
        const hammer = 'Z_MargitHammer3026';

        assert.equal(step()[0].replace, hammer);
        assert.equal(recoils.length, 1, 'the first safe request belongs to the donor');

        for (const held of [step(), step(), step('WeaponAttack', 3_025, 85)]) {
            assert.ok(held.some((rule) => rule.name === 'Walk' && rule.cancel));
            assert.ok(!held.some((rule) => rule.replace || rule.name === 'Intimidation' || unsafeInterrupt(rule)));
        }

        assert.deepEqual(recoils.slice(1), [[boss.actor, 0, hammer]]);
        assert.equal(cues.at(-1).action, 3_025);
        step('WeaponAttack', 3_026, 5);
        assert.deepEqual(cues.at(-1), { action: 3_026, previous: -1, frame: 5 });
        step('WeaponAttack', 3_026, 12);
        assert.equal(run.phase, 1);
        step('WeaponAttack', 3_026, 13);
        assert.equal(run.phase, 2);
        step('WeaponAttack', 3_026, 65);
        await setImmediate();
        step('WeaponAttack', 3_026, 85);
        step('WeaponAttack', 3_026, 128);
        assert.deepEqual(impacts, []);
        step('WeaponAttack', 3_026, 129);
        assert.equal(impacts.length, 1);
        impacts.length = 0;
        step('WeaponAttack', 3_026, 198);
        step('WeaponAttack', 3_026, 199);
        boss.behaviour = 'Walk';
        target.z = boss.position.z + 2.62;

        for (let i = 0; i < 31; i++) {
            step('Z_SettleCrouch');
        }

        for (let i = 0; i < 24; i++) {
            step('Z_SettleRise');
        }

        assert.deepEqual(recoils.map((entry) => entry[2]), ['Walk', hammer, 'Z_SettleCrouch', 'Z_SettleRise', 'Walk']);
        const opener = step()[0].replace;
        const next = spectral.find((candidate) => candidate.command === opener);

        assert.ok(next && next.action !== 3_026 && next.action !== 3_025);
        step(next.command, next.action, 5);
        assert.deepEqual(cues.at(-1), { action: next.action, previous: -1, frame: 5 });
        assert.equal(stop.mock.callCount(), 0);
        assert.equal(recoils.length, 5);
    });
}

for (const loss of ['angle', 'range', 'height', 'room', 'rules', 'ground']) {
    test(`the same recovery Walk needs fresh eligibility after losing ${loss}`, (t) => {
        const { step, target, boss } = recoverLead(t);
        const origin = boss.position;
        const mark = { ...target };

        assert.equal(step()[0].replace, 'Z_MargitHammer3026');
        boss.onGround = loss !== 'ground';
        target.y += loss === 'height' ? 1 : 0;
        target.z = origin.z + (loss === 'angle' ? -3 : 3);

        if (loss === 'range') {
            target.z = origin.z + 7.6;
        }

        if (loss === 'room') {
            boss.position = { ...origin, z: origin.z + margitRadius - 2 };
            target.z = boss.position.z + 3;
        } else if (loss === 'rules') {
            t.mock.method(actors, 'setAnimationRules', () => false, { times: 1 });
        }

        assert.ok(!step().some((rule) => rule.replace));
        boss.onGround = true;
        boss.position = origin;
        Object.assign(target, mark);
        assert.equal(step()[0].replace, 'Z_MargitHammer3026');
        assert.equal(recoils.length, 1);
        step();
        assert.deepEqual(recoils.slice(1), [[boss.actor, 0, 'Z_MargitHammer3026']]);
    });
}

for (const outcome of ['native', 'refused', 'vacant', 'delayed', 'death', 'BackStep', 'Repel', 'Run', 'gap', 'JumpAttack',
    'airborne donor change']) {
    test(`3025 recovery cannot replay or stop the body after ${outcome}`, (t) => {
        const { step, boss, run } = recoverLead(t);
        const stop = t.mock.method(actors, 'stopAnimation');
        const refused = outcome === 'refused';
        const play = refused ? t.mock.method(actors, 'play', () => false) : t.mock.method(actors, 'play');

        assert.equal(step()[0].replace, 'Z_MargitHammer3026');
        boss.life = outcome === 'death' ? 0 : 25;
        boss.frame += outcome === 'gap' ? 1 : 0;

        if (outcome === 'airborne donor change') {
            boss.onGround = false;
            boss.behaviour = 'BasicAttack';
        }

        if (outcome === 'native') {
            step('WeaponAttack', 3_026, 5);
            assert.equal(cues.at(-1).action, 3_026);
            step('Repel');
        } else if (outcome === 'vacant') {
            step();
            step('');
        } else {
            step(['BackStep', 'Repel', 'Run', 'JumpAttack'].includes(outcome) ? outcome : 'Walk');
        }

        boss.life = 25;
        boss.onGround = true;

        for (let i = 0; i < 12; i++) {
            step();
        }

        assert.equal(stop.mock.callCount(), 0);
        assert.equal(play.mock.callCount(), ['refused', 'delayed', 'vacant'].includes(outcome) ? 1 : 0);
        assert.equal(run.phase, 1);

        if (refused) {
            assert.equal(step()[0].replace, 'Z_MargitHammer3026');
            step('WeaponAttack', 3_026, 5);
            assert.equal(cues.at(-1).action, 3_026);
        }
    });
}

test('a 3025 already playing at the threshold cannot claim the recovery Walk', (t) => {
    const { boss, step, controller, target } = staffOpener(t, 3_025, 2.21);

    controller.phaseTwo();
    boss.behaviour = 'ConsecutiveAttack';
    boss.life = 25;
    target.z = boss.position.z + 6;
    step('Z_MargitStaff3025', 3_025, 68);
    step('Z_MargitStaff3025', 3_025, 84);
    const play = t.mock.method(actors, 'play');

    for (let i = 0; i < 4; i++) {
        assert.equal(step()[0].replace, 'Z_MargitHammer3026');
    }

    assert.equal(play.mock.callCount(), 0);
});

test('a guarded plunge can finish naturally on a slope and use the first safe sustained strafe for the hammer', (t) => {
    const { step, controller, boss, target, run } = attempt(t, 2.78);
    const lead = 'Z_MargitStaff3025';

    controller.phaseTwo();
    step();
    step(lead, 3_025, 5);
    step(lead, 3_025, 28);
    controller.guarded({ type: 'Player', reaction: 'held', frame: boss.frame, sourceKey: boss.key, ownerKey: boss.key });
    boss.behaviour = 'InterruptRepelled';
    target.z = boss.position.z + 3.7;
    target.y -= 0.92;

    for (const frame of [68, 83, 84, 85, 90, 91]) {
        step(lead, 3_025, frame);
    }

    step();
    boss.behaviour = 'Strafe';
    step();
    assert.deepEqual(recoils, []);
    target.y += 0.18;
    assert.equal(step()[0].replace, 'Z_MargitHammer3026');
    assert.deepEqual(recoils, []);
    step();
    step();
    assert.deepEqual(recoils, [[boss.actor, 0, 'Z_MargitHammer3026']]);
    step('WeaponAttack', 3_026, 5);
    assert.equal(run.phase, 1);
    step('WeaponAttack', 3_026, 13);
    assert.equal(run.phase, 2);
});

test('a missed f68 link recovers through Walk without a generic kick or a repeated play', (t) => {
    const { step, controller, boss, target } = attempt(t, 2.5);
    const stop = t.mock.method(actors, 'stopAnimation');

    controller.phaseTwo();
    assert.equal(step()[0].replace, 'Z_MargitStaff3025');
    step('Z_MargitStaff3025', 3_025, 26);
    target.z = boss.position.z - 3;
    step('Z_MargitStaff3025', 3_025, 68);
    step('Z_MargitStaff3025', 3_025, 84);
    assert.ok(!step().some((rule) => rule.replace));
    target.z = boss.position.z + 2.5;
    assert.equal(step()[0].replace, 'Z_MargitHammer3026');
    step();
    step();
    assert.equal(stop.mock.callCount(), 0);
    assert.deepEqual(recoils.map((entry) => entry[2]), ['Walk', 'Z_MargitHammer3026']);
});

test('a refused transition handoff retries only the leap after the lead-in recovers', (t) => {
    const { step, controller } = attempt(t, 2.5);

    controller.phaseTwo();
    assert.equal(step()[0].replace, 'Z_MargitStaff3025');
    step('Z_MargitStaff3025', 3_025, 26);
    const play = t.mock.method(actors, 'play', () => false);

    step('Z_MargitStaff3025', 3_025, 68);
    assert.equal(play.mock.calls[0].arguments[2], 'WeaponAttack');
    play.mock.restore();
    step('Z_MargitStaff3025', 3_025, 84);
    controller.phaseTwo();
    assert.equal(step()[0].replace, 'Z_MargitHammer3026');
});

for (const result of ['direct', 'chained', 'wrong clock', 'missing grip', 'unavailable', 'refused', 'neutral']) {
    test(`only confirmed transition samples defer an earned break: ${result}`, (t) => {
        const { step, controller, boss, run } = attempt(t, result === 'chained' ? 2.5 : 4.5);
        const hit = { key: boss.key, amount: 2, life: 25, sourceKind: 'player' };

        controller.phaseTwo();

        for (let i = 0; i < 2; ++i) {
            controller.damaged({ ...hit, frame: boss.frame });

            for (let j = 0; j < 17; ++j) {
                step();
            }
        }

        if (result === 'unavailable' || result === 'refused') {
            controller.revoke();
            t.mock.method(actors, result === 'unavailable' ? 'setAnimVar' : 'setAnimationRules', () => false);
            step();
        } else if (result === 'missing grip') {
            const pose = actors.pose;

            t.mock.method(actors, 'pose', () => pose().filter((joint) => joint.name !== 'L_Hammer'));
        }

        controller.damaged({ ...hit, frame: boss.frame });

        if (result === 'chained') {
            step('Z_MargitStaff3025', 3_025, 26);
            assert.deepEqual(recoils, []);
            step('Z_MargitStaff3025', 3_025, 68);
            assert.equal(recoils.pop()[2], 'Z_MargitHammer3026');
        }

        step(result === 'neutral' ? 'Walk' : 'WeaponAttack', result === 'wrong clock' ? 3_027 : 3_026, 12);

        if (result === 'direct' || result === 'chained') {
            for (const frame of [14, 85, 128, 129, 173, 198]) {
                step('WeaponAttack', 3_026, frame);
                assert.equal(run.phase, 2);
                assert.deepEqual(recoils, []);
            }

            step('WeaponAttack', 3_026, 199);
            assert.equal(recoils.at(-1)[2], 'Z_SettleCrouch');
            step('Z_SettleCrouch');
        } else {
            assert.equal(run.phase, 1);
        }

        assert.equal(recoils.at(-1)[2], 'BigDamageBack');
    });
}

for (const interruption of ['rewind', 'clock mismatch', 'slot lost']) {
    test(`a pre-heat ${interruption} retries directly but a heated take cannot replay`, (t) => {
        const { step, controller, run } = attempt(t, 6.5);

        controller.phaseTwo();
        step();
        step('WeaponAttack', 3_026, 12);
        step(interruption === 'slot lost' ? 'Repel' : 'WeaponAttack', interruption === 'clock mismatch' ? 3_027 : 3_026, 8);
        assert.equal(run.phase, 1);
        assert.equal(shapes.size, 0);
        assert.equal(step()[0].replace, 'Z_MargitHammer3026');
        step('WeaponAttack', 3_026, 15);
        assert.equal(run.phase, 2);
        step('Repel');
        assert.equal(shapes.size, 0);
        assert.ok(!step().some((rule) => rule.replace === 'Z_MargitHammer3026'));
    });
}

test('a phase-two sword is offered on a grounded opener and withdraws at its own mask', (t) => {
    const { step, run } = attempt(t, 2);

    run.phase = 2;
    const rules = step();

    assert.equal(rules[0].replace, 'Z_MargitSword3030');
    step('Z_MargitSword3030', 3_030, 9);
    const strokes = heldWeapon('Sword');
    const { from } = strokes[0];

    actors.pose()[1].rotation = { yaw: 0, pitch: 0, roll: 90 };
    step('Z_MargitSword3030', 3_030, 10);
    assert.deepEqual(heldWeapon('Sword'), strokes);
    assert.ok(strokes[0].from.y > from.y, 'the light rotates up with the blade');
    step('Z_MargitSword3030', 3_030, 58);
    assert.equal(shapes.size, 0);
    assert.equal(cues.at(-1).frame, 58);
});

test('a lethal slam releases the weapon when the boss resumes moving', async (t) => {
    const { step, run, controller, target } = attempt(t, 3.2, hammerRoll);

    run.phase = 2;
    target.z += 2;
    assert.equal(step()[0].replace, 'Z_MargitHammer3027');
    step('Z_MargitHammer3027', 3_027, 10);
    await setImmediate();
    step('Z_MargitHammer3027', 3_027, 15);
    step('Z_MargitHammer3027', 3_027, 50);
    step('Z_MargitHammer3027', 3_027, 58);
    heldWeapon('Hammer');
    controller.onPlayerDeath();
    controller.clear();
    assert.equal(impacts.length, 1);
    assert.equal(shapes.size, 0);
    impacts.length = 0;
});

for (const action of [3_027]) {
    test(`hammer ${action} commits the landing before Link moves`, async (t) => {
        const { step, run, boss, target } = attempt(t, 3.2, hammerRoll);
        const command = `Z_MargitHammer${action}`;

        run.phase = 2;
        target.z += 2;
        assert.equal(step()[0].replace, command);

        const locked = { ...target };

        step(command, action, 10);
        await setImmediate();
        heldWeapon('Hammer');
        step(command, action, 15);
        heldWeapon('Hammer');
        target.z += 6;
        step(command, action, 26);
        assert.ok(boss.position.y > margitCenter.y + 1);
        step(command, action, 57);
        assert.ok(Math.abs(boss.position.z + 3.9 - locked.z) < 0.001);
        assert.deepEqual(impacts, []);
        step(command, action, 58);
        step(command, action, 59);
        assert.deepEqual(impacts, [{ point: locked, light: true }]);
        heldWeapon('Hammer');
        step('BigDamageBack');
        assert.equal(shapes.size, 0);
    });

    test(`hammer ${action} follows the rendered fist, not the delayed actor snapshot`, async (t) => {
        const { step, run, boss, target, hand } = attempt(t, 3.2, hammerRoll);
        const command = `Z_MargitHammer${action}`;

        run.phase = 2;
        target.z += 2;
        step();

        step(command, action, 10);
        await setImmediate();
        // The body renders the previous write, but actor telemetry reports it three samples later.
        const writes = [boss.position, boss.position, boss.position];
        const descent = [4.65, 5.13, 3.55, 2.05];

        for (let i = 0; i < 43; i++) {
            boss.position = writes.at(-3);
            const rendered = writes.at(-1);
            const height = descent[i - 39] ?? 1;

            hand.translation.y = height;
            step(command, action, 15 + i);
            writes.push(boss.position);
            const strokes = heldWeapon('Hammer');
            const hammer = [...shapes].find((shape) => !shape.setPoints);

            assert.deepEqual(hammer.point, { x: rendered.x, y: rendered.y + height, z: rendered.z + 1 }, `sample ${15 + i}`);
            assert.equal(strokes[0].from.y, hammer.point.y);
        }

        step(command, action, 58);
        assert.deepEqual(impacts, [{ point: target, light: true }]);
    });
}

for (const rise of [0.69, -0.42, null]) {
    test(`the 3027 arc requires support at its frozen foot position (rise: ${rise})`, async (t) => {
        const { step, run, boss, target } = attempt(t, 3.2, hammerRoll);

        run.phase = 2;
        target.z += 2;
        assert.equal(step()[0].replace, 'Z_MargitHammer3027');

        const origin = boss.position;
        const landing = { x: origin.x + 0.95, z: target.z - 3.9 };

        /**
         * Model the measured uphill landing, a downhill landing or a missing surface.
         *
         * @param {object} point - Probe origin.
         * @returns {number | null} Floor height at Margit's feet.
         */
        host.floorProbe = (point) => {
            assert.ok(Math.hypot(point.x - landing.x, point.z - landing.z) < 0.001);

            return rise === null ? null : origin.y + rise;
        };

        step('Z_MargitHammer3027', 3_027, 10);
        target.z += 4;
        await setImmediate();
        step('Z_MargitHammer3027', 3_027, 15);
        await setImmediate();
        step('Z_MargitHammer3027', 3_027, 40);
        const peak = boss.position.y;

        step('Z_MargitHammer3027', 3_027, 57);

        if (rise === null) {
            assert.equal(peak, origin.y);
            assert.deepEqual(boss.position, origin);
        } else {
            assert.ok(peak > origin.y + 4);
            assert.deepEqual(boss.position, { ...landing, y: origin.y + rise });
        }
    });
}

for (const [command, action, range, start] of [['Z_MargitThrow', 3_017, 3.2, 0], ['Z_MargitKnife3009', 3_009, 2.9, 28]]) {
    test(`${command} stays above the rising field through the last retreat step`, async (t) => {
        const { boss, step } = action === 3_017 ? volley(t, range) : attempt(t, range, 55 / 130);

        if (action === 3_009) {
            step('Z_MargitStaff3011', 3_011, 36);
            step('Z_MargitStaff3011', 3_011, 37);
            assert.equal(recoils.at(-1)[2], command);
        }

        /**
         * Approximate the measured 0.74 m rise over 3.51 m along the failed retreat.
         *
         * @param {object} point - Proposed horizontal step.
         * @returns {number} Ground elevation in metres.
         */
        const floor = (point) => margitCenter.y + 0.21 * (margitCenter.z - point.z);

        host.floorProbe = floor;

        for (let frame = start; frame <= start + 19; frame++) {
            step(command, action, frame);
            await setImmediate();
            assert.ok(boss.position.y >= floor(boss.position), `below floor at ${frame}`);
            assert.ok(boss.position.y < floor(boss.position) + 0.1);
        }

        assert.ok(boss.position.z <= margitCenter.z - 2.5);
    });
}

test('a retreat cannot cross unsupported ground or catch up beyond a missed probe', async (t) => {
    const { boss, step } = volley(t, 3.2);

    /**
     * Model a narrow gap with solid ground behind it.
     *
     * @param {object} point - Ray origin.
     * @returns {number | null} Ground elevation or no support.
     */
    host.floorProbe = (point) => point.z < margitCenter.z - 0.6 && point.z > margitCenter.z - 1 ? null : margitCenter.y;

    for (let frame = 0; frame <= 19; frame++) {
        step('Z_MargitThrow', 3_017, frame);
        await setImmediate();
    }

    assert.ok(boss.position.z < margitCenter.z);
    assert.ok(boss.position.z >= margitCenter.z - 0.6);
});

test('a late ground result cannot displace Margit after the throw is interrupted', async (t) => {
    const { boss, step } = volley(t, 3.2);
    const original = boss.position;

    step('Z_MargitThrow', 3_017, 2);
    step('BigDamageBack');
    await setImmediate();
    step('BigDamageBack');
    assert.deepEqual(boss.position, original);
});

test('each throw aims live until release, then flies straight and expires independently', async (t) => {
    const { step, controller, boss, target } = volley(t, 3.2);

    for (let frame = 1; frame <= 19; frame++) {
        step('Z_MargitThrow', 3_017, frame);
        await setImmediate();
    }

    assert.ok(boss.position.z < margitCenter.z - 2);
    target.x += 4;
    const mark = { ...target, y: target.y + 0.95 };

    step('Z_MargitThrow', 3_017, 23);
    target.x -= 6;
    await setImmediate();
    const firstShot = live.values().next().value;
    const hand = firstShot.position;
    const range = mark.z - hand.z;

    for (let frame = 24; frame <= 41; frame++) {
        step('Z_MargitThrow', 3_017, frame);
        const { x, y, z } = firstShot.position;

        assert.ok(Math.abs((x - hand.x) * range - (z - hand.z) * (mark.x - hand.x)) < 0.001);
        assert.ok(Math.abs(Math.hypot(x - hand.x, y - hand.y, z - hand.z) - (frame - 23) * 22 / 30) < 0.001);
    }

    assert.ok(firstShot.position.z > mark.z && range > 4);
    await setImmediate();
    const [first] = live.keys();

    assert.equal(controller.ownsShot(first, first), true);

    for (let frame = 42; frame <= 53; frame++) {
        step('Z_MargitThrow', 3_017, frame);
    }

    await setImmediate();
    const secondShot = [...live.values()].at(-1);

    target.x += 6;

    step('Z_MargitThrow', 3_017, 54);
    assert.ok(secondShot.position.x < hand.x);
    assert.ok(secondShot.position.z > hand.z);

    for (let frame = 55; frame <= 70; frame++) {
        step('Z_MargitThrow', 3_017, frame);
    }

    const [second] = live.keys();

    assert.notEqual(first, second);
    assert.equal(controller.ownsShot(first, first), false);
    assert.equal(controller.ownsShot(second, null), true);
    controller.damaged({ type: 'Player', sourceKey: first, ownerKey: first });
    assert.deepEqual([...live.keys()], [second]);

    for (let frame = 71; frame <= 100; frame++) {
        step('Z_MargitThrow', 3_017, frame);
    }

    assert.equal(live.size, 0);
    assert.equal(controller.ownsShot(second, null), false);
});

test('an obstruction at release does not leave a damaging or visible dagger', async (t) => {
    const { step } = volley(t, 6);

    host.shotRay = { hit: true, inside: true, distance: 0 };
    step('Z_MargitThrow', 3_017, 11);
    await setImmediate();
    step('Z_MargitThrow', 3_017, 23);
    await setImmediate();
    assert.equal(live.size, 0);
    assert.equal(shapes.size, 0);
});

test('the launch update may still see the high staging snapshot before physics applies the write', async (t) => {
    const { step, controller } = volley(t, 6);

    step('Z_MargitThrow', 3_017, 11);
    await setImmediate();
    const first = live.values().next().value;
    const staging = first.position;

    step('Z_MargitThrow', 3_017, 23);
    await setImmediate();
    const launch = first.position;

    first.position = staging;
    step('Z_MargitThrow', 3_017, 24);
    first.position = launch;
    step('Z_MargitThrow', 3_017, 25);
    assert.equal(controller.ownsShot(first.key, first.key), true);
    assert.equal(shapes.size, 1);
});
