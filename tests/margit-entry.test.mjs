import assert from 'node:assert/strict';
import test from 'node:test';
import { Duel, margitRadius, margitReserve } from '../encounter/src/duel.ts';
import { api, host, loadEntry, game, actors, caps, dealt, dealtDamage, link, live, rates, shapes, data, save, writes, plays, reset, tick, QuotaError } from './entry-host.mjs';

/**
 * Expose live targeting evidence without bypassing the invitation or safety checks.
 *
 * @param {string} feature - Requested capability.
 * @returns {boolean} Whether the host advertises that capability.
 */
api.longshot.has = (feature) => (feature === 'actors.info.target' && !host.noTargets)
    || (feature === 'game.flags.text' && !!game.flags)
    || (host.camera && ['camera.state', 'camera.override', 'input.pointer.capture'].includes(feature))
    || (host.combat && ['actors.pose', 'actors.setAnimVar', 'actors.setAnimationRules', 'actors.clearAnimationRules'].includes(feature))
    || (host.pose && ['actors.play', 'actors.setAnimationRules', 'actors.clearAnimationRules'].includes(feature));
const terrain = api['longshot/world'].ray;

/**
 * Let an approach test distinguish a horizontal obstruction from a floor sample.
 *
 * @param {object} from - Probe origin.
 * @param {object} to - Probe end.
 * @returns {Promise<object>} Fixture contact.
 */
api['longshot/world'].ray = (from, to) => host.lane ? host.lane(from, to) : terrain(from, to);
const { installMargit } = await import('../encounter/src/main.ts');
const p = { x: -74, y: 146.45, z: 74 };
const center = { x: -90, y: 145.87, z: 74 };
const field = { singlePlayer: true, onFoot: true, eventsIdle: true };

api['./main.ts'] = {
    /**
     * Supply controlled field evidence without bypassing the real invitation.
     *
     * @param {object} options - Original encounter settings.
     */
    installMargit(options) {
        installMargit({
            ...options,
            /**
             * Apply the fixture field checks to the current Poe scan.
             *
             * @param {object} _link - Player snapshot, unused by the fixed field.
             * @param {object[]} poes - Poes found by the current scan.
             * @returns {object} Field status with pursuit clearance only for an empty scan.
             */
            fieldStatus: (_link, poes) => ({ ...field, noPursuit: poes.length === 0 }),
        });
    },
};
await loadEntry('../encounter/src/margit.ts');
const { Cast } = await import('../encounter/src/cast.ts');
const win = 'audio/death.wav';
const loss = 'audio/victory.wav';
/**
 * Place a test point on the east-west arena axis.
 *
 * @param {number} distance - Signed distance east of centre in metres.
 * @returns {object} Invitation-height world position.
 */
const at = (distance) => ({ ...p, x: center.x + distance });
const keys = ['margit.intro', 'margit.cleared', 'margit.rematch'];

/**
 * Move onto the marker and hold a fresh targeting press.
 *
 * @param {object} position - Stationary invitation point.
 * @returns {Promise<void>} Resolves after the required hold.
 */
async function invite(position = p) {
    link.position = position;
    host.zl = false;
    await tick(6);
    host.zl = true;
    await tick(58);
}

/**
 * Accept a challenge and verify its single spawn.
 *
 * @returns {Promise<object>} Spawned boss snapshot.
 */
async function challenge() {
    await invite();
    game.update.fire({ dt: 25 });
    await tick(15);
    assert.equal(live.size, 1);
    assert.equal(live.values().next().value.type, 'Enemy_M2611da7a_MargitFight');
    assert.deepEqual(live.values().next().value.position, { ...center, y: center.y + 0.1 });

    return live.values().next().value;
}

/**
 * Track the live Duel across replacements and validate its opening state.
 *
 * @param {import("node:test").TestContext} t - Scoped mocks and cleanup hooks.
 * @param {boolean} cleared - Whether the save already records a victory.
 * @returns {Promise<object>} Boss, initial run, assertions and current-run accessor.
 */
async function start(t, cleared = false) {
    reset();
    host.map = 'HyruleField_Adult';

    if (cleared) {
        for (const key of keys) {
            data.set(key, true);
        }
    }

    // Observe the real Duel instances, including the replacement returned on withdrawal.
    let run;

    for (const [owner, method] of [[Duel, 'enter'], [Duel.prototype, 'reset']]) {
        const original = owner[method];

        t.mock.method(owner, method, function (...args) {
            run = original.apply(this, args);

            return run;
        });
    }

    const boss = await challenge();

    /**
     * Check stage, outcome cues, persistent progress and rematch writes.
     *
     * @param {string} stage - Expected lifecycle stage.
     * @param {string[]} cues - Expected victory or loss clips in order.
     * @param {boolean} won - Whether a clear should be persisted.
     */
    function check(stage, cues = [], won = cleared) {
        assert.equal(run.stage, stage);
        assert.deepEqual(plays.filter((path) => path === win || path === loss), cues);
        assert.deepEqual(keys.map((key) => data.get(key)), won ? [true, true, true] : [true, undefined, undefined]);

        if (cleared) {
            assert.deepEqual(writes, []);
        }
    }

    check('Active');

    return {
        boss, check, run,
        /**
         * Read the latest Duel after any reset.
         *
         * @returns {Duel} Current encounter attempt.
         */
        current: () => run,
    };
}

test('Margit: invitation hold is separate from native health and resets if Link moves', async () => {
    reset();
    host.map = 'HyruleField_Adult';
    link.position = p;
    const { hud } = api['./hud.tsx'];

    await tick(8);
    assert.match(hud.hint, /Hold ZL/);
    host.zl = true;
    await tick(24);
    assert.equal(hud.max, 0);
    assert.ok(Math.abs(hud.charge - 0.5) < 0.01);
    link.velocity = { x: 1, y: 0, z: 0 };
    await tick(1);
    assert.equal(hud.charge, 0);
    assert.doesNotMatch(hud.hint, /Hold ZL/);
    link.velocity = { x: 0, y: 0, z: 0 };
    await tick(1);
    assert.match(hud.hint, /Release ZL/);
    const boss = await challenge();

    assert.equal(hud.charge, 0);
    assert.equal(hud.life, boss.maxLife);
    boss.life -= 7;
    await tick(1);
    assert.equal(hud.life / hud.max, boss.life / boss.maxLife);
    boss.life = 0;
    await tick(1);
    assert.equal(hud.life, 0);
    reset();
});

test('Margit: an off-screen summon is framed once and manual look takes priority through the intro', async (t) => {
    reset();
    host.map = 'HyruleField_Adult';
    const view = cameraScene(t);

    await invite();
    assert.equal(view.grabs, 1);
    assert.ok(view.position.x > p.x && view.target.x < p.x, 'Link and Margit share the shot');
    view.stick.x = 0.8;
    await tick(1);
    assert.equal(view.releases, 1);
    view.stick.x = 0;
    await tick(20);
    assert.equal(view.grabs, 1);
    assert.equal(live.size, 1);
});

test('Margit: a mouse move immediately returns a keyboard user’s view and never steals it back mid-intro', async (t) => {
    reset();
    host.map = 'HyruleField_Adult';
    const view = cameraScene(t);

    await invite();
    assert.equal(view.grabs, 1);
    view.mouse({ dx: 1, dy: 0 });
    assert.equal(view.releases, 1);
    assert.equal(view.mouse, null);
    assert.equal(view.captures, 0);
    await tick(12);
    assert.equal(view.grabs, 1);
});

test('Margit: the entrance eases back to the native view before the approach', async (t) => {
    reset();
    host.map = 'HyruleField_Adult';
    const view = cameraScene(t);
    const eye = view.position;

    await invite();
    assert.ok(view.position.x > p.x + 3);
    let previous = view.position;

    for (let frame = 0; frame < 48; frame++) {
        await tick(1);
        assert.ok(Math.hypot(previous.x - view.position.x, previous.z - view.position.z) < 0.75, 'no single-frame swing');
        previous = view.position;
    }

    assert.equal(view.releases, 1);
    assert.ok(Math.hypot(eye.x - previous.x, eye.z - previous.z) < 0.15);
    assert.equal(view.grabs, 1);
});

test('Margit: a held lock bridges three missing target samples but never a sustained loss', async (t) => {
    const { boss } = await start(t);
    const view = cameraScene(t);

    host.target = boss;
    view.position.y = p.y + 0.5;
    await tick(6);
    host.target = null;
    await tick(3);
    assert.equal(view.releases, 0);
    host.target = boss;
    await tick(1);
    assert.equal(view.grabs, 1);
    host.target = null;
    await tick(4);
    assert.equal(view.releases, 1);
});

test('Margit: manual unlock or retarget cancels the lift without grace', async (t) => {
    const { boss } = await start(t);
    const view = cameraScene(t);

    for (const other of [null, { key: 'other' }]) {
        host.zl = true;
        host.target = boss;
        view.position.y = p.y + 0.5;
        await tick(4);
        assert.equal(view.grabs, view.releases + 1);
        host.zl = !!other;
        host.target = other;
        await tick(1);
        assert.equal(view.grabs, view.releases);
    }
});

test('Margit: a low lock correction gives the camera back without chasing override feedback', async (t) => {
    const { boss } = await start(t);
    const view = cameraScene(t);

    host.target = boss;
    view.position.y = p.y + 0.5;
    await tick(95);
    assert.equal(view.grabs, 1);
    assert.equal(view.releases, 1, 'a low-eye correction must end even while ZL stays held');
    assert.equal(view.captures, 0);
    view.position.y = p.y + 2;
    await tick(2);
    view.position.y = p.y + 0.25;
    await tick(3);
    assert.equal(view.grabs, 2, 'a new dip can trigger after the native view recovers');
    game.mapLoading.fire();
    assert.equal(view.releases, 2);
});

test('Margit: a lift preserves both native shoulder angles through close guard contact', async (t) => {
    const { boss } = await start(t);
    const view = cameraScene(t);

    host.target = boss;
    boss.position = at(13);

    for (const side of [-1, 1]) {
        const eye = { x: p.x + 3.35, y: p.y + 0.75, z: p.z + side * 1.29 };

        view.position = eye;
        await tick(30);
        assert.ok(view.position.y > p.y + 1.6);
        await tick(61);
        assert.equal(view.grabs, view.releases);
        assert.ok(Math.hypot(view.position.x - eye.x, view.position.z - eye.z) < 0.35,
            'hand back on the original side of Link, not the centre line');
        view.position.y = p.y + 2;
        await tick(2);
    }
});

test('Margit: a low lock follows the current boss only and releases on pause or death', async (t) => {
    const { boss } = await start(t);
    const view = cameraScene(t);

    view.position.y = p.y + 0.3;
    host.target = { key: 'other' };
    await tick(2);
    host.target = boss;
    view.external = true;
    await tick(2);
    assert.equal(view.grabs, 0);
    view.external = false;
    host.target = null;
    await tick(1);
    host.target = boss;
    await tick(30);
    assert.ok(view.position.y > p.y + 1.4);
    assert.equal(view.grabs, 1);
    assert.equal(view.releases, 0);
    const eye = view.position;
    const aim = view.target;

    boss.position = { x: p.x + 0.25, y: p.y + 4, z: p.z };
    await tick(1);
    assert.equal(view.releases, 0, 'passing through Link must not snap the view back');
    assert.ok(Math.hypot(eye.x - view.position.x, eye.y - view.position.y, eye.z - view.position.z) < 0.45);
    const previous = Math.atan2(aim.x - eye.x, aim.z - eye.z);
    const current = Math.atan2(view.target.x - view.position.x, view.target.z - view.position.z);

    assert.ok(Math.cos(current - previous) > 0.995, 'bound the turn when Margit crosses over Link');
    boss.position = center;
    host.mode = 'paused';
    await tick(1);
    assert.equal(view.releases, 1);
    host.mode = 'play';
    view.position.y = p.y + 0.5;
    await tick(1);
    assert.equal(view.grabs, 2);
    actors.died.fire(boss);
    assert.equal(view.releases, 2, 'give back the view before the death sequence');
    assert.equal(view.captures, 0);
    assert.equal(view.mouse, null);
    await tick(2);
    assert.equal(view.grabs, 2);
});

/**
 * Model an eye that reports the last overridden pose back to the mod.
 *
 * @param {import('node:test').TestContext} t - Scope for the host callbacks.
 * @returns {object} Rig observations and live right stick.
 */
function cameraScene(t) {
    const camera = api['longshot/camera'].default;
    const view = {
        position: { ...p, y: p.y + 2, z: p.z - 4 }, target: { ...p, y: p.y + 1.4 },
        external: false, grabs: 0, releases: 0, captures: 0, mouse: null, stick: { x: 0, y: 0 },
    };

    host.camera = true;
    t.mock.method(api['longshot/input'].pad, 'state', () => ({
        connected: true, device: 'keyboard', buttons: { zl: host.zl }, left: { x: 0, y: 0 }, right: view.stick,
    }));
    const { pointer } = api['longshot/input'];

    pointer.capture = t.mock.fn(() => {
        view.captures++;

        return {
            moved: {
                on: t.mock.fn((listener) => {
                    view.mouse = listener;

                    return {
                        off: t.mock.fn(() => {
                            view.mouse = null;
                        }),
                    };
                }),
            },
            release: t.mock.fn(() => {
                view.captures--;
            }),
        };
    });
    t.mock.method(camera, 'state', () => ({
        position: view.position, target: view.target, overridden: view.external || view.grabs !== view.releases, fov: 50,
    }));
    camera.override = t.mock.fn(() => {
        view.grabs++;

        return {
            setPosition: t.mock.fn((eye) => {
                view.position = eye;
            }),
            setTarget: t.mock.fn((target) => {
                view.target = target;
            }),
            release: t.mock.fn(() => {
                view.releases++;
            }),
        };
    });
    t.after(() => {
        delete pointer.capture;
        reset();
        delete host.camera;
        delete camera.override;
    });

    return view;
}

test('Margit: entry capacity scales native life, blows and daggers once, even when wounded', async (t) => {
    t.after(() => {
        link.maxLife = 12;
        reset();
    });
    let previous = 0;

    for (const capacity of [12, 40, 80]) {
        reset();
        host.map = 'HyruleField_Adult';
        link.maxLife = capacity;
        await tick(3);
        link.life = 4;
        const boss = await challenge();
        const rules = [...caps].map(({ rule }) => rule);

        assert.equal(link.life, capacity);
        assert.equal(boss.life, boss.maxLife);
        assert.ok(boss.maxLife > previous);
        assert.equal(host.lifeRule, undefined);
        assert.deepEqual(rules.map((rule) => rule.where.source.type).sort(), [boss.type, 'Obj_M2611da7a_MargitDagger']);

        for (const rule of rules) {
            assert.equal(Math.round(40 * rule.scale), boss.maxLife);
            assert.ok(rule.max > 0 && rule.max <= capacity / 3);
        }

        previous = boss.maxLife;
        link.maxLife = 84;
        link.life = 8;
        await tick(4);
        assert.equal(api['./hud.tsx'].hud.max, previous);
        assert.deepEqual([...caps].map(({ rule }) => rule), rules);
        game.mapLoading.fire();
        assert.equal(caps.size, 0);
        assert.equal(dealt.size, 0);
    }
});

test('Margit: only self-owned spike damage is suppressed, including lethal and mixed-kind hits', async (t) => {
    const { boss } = await start(t);
    const hit = {
        target: boss.type, sourceKind: 'other', sourceType: 'Obj_MoveSpike', ownerType: 'Obj_MoveSpike',
        kinds: ['spike'], amount: 2,
    };

    assert.equal(dealt.size, 1);
    assert.equal([...dealt][0].last, true);
    assert.equal(dealtDamage(hit), 0);
    assert.equal(dealtDamage({ ...hit, amount: boss.life, kinds: ['smallWeapon', 'spike'] }), 0);

    for (const change of [
        { target: 'Player' }, { target: 'Enemy_Stalfos' }, { sourceKind: 'player' }, { sourceKind: null },
        { sourceType: 'Enemy_Octorok' }, { sourceType: null }, { ownerType: 'Player' }, { ownerType: null },
        { sourceType: 'Weapon_Sword_001', ownerType: 'Player', sourceKind: 'player', kinds: ['smallWeapon'] },
        { kinds: ['smallWeapon'] }, { kinds: [] },
    ]) {
        assert.equal(dealtDamage({ ...hit, ...change }), 2, JSON.stringify(change));
    }

    actors.died.fire(boss);
    assert.equal(dealtDamage(hit), 2, 'a death event disarms the rule before the victory sequence');
});

for (const failure of ['rule', 'spawn', 'activation']) {
    test(`Margit: ${failure} failure leaves neither a boss nor damage rules`, async (t) => {
        reset();
        host.map = 'HyruleField_Adult';
        const errors = [];

        t.mock.method(api['longshot/log'].default, 'error', (message) => errors.push(message));

        if (failure === 'rule') {
            t.mock.method(api['longshot/rules'].damageDealt, 'add', () => {
                throw new Error('rule limit');
            });
        } else if (failure === 'spawn') {
            host.refuse = true;
        } else {
            const activate = Duel.prototype.activate;

            t.mock.method(Duel.prototype, 'activate', function () {
                activate.call(this);
                throw new Error('activation failed');
            });
        }

        const spawn = t.mock.method(actors, 'spawn');

        await invite();
        assert.equal(spawn.mock.callCount(), failure === 'rule' ? 0 : 1);

        if (failure === 'activation') {
            assert.equal(live.size, 1);
            assert.equal(dealt.size, 1);
            game.update.fire({ dt: 25 });
        }

        if (failure !== 'spawn') {
            assert.ok(errors[0].includes(failure));
        }

        assert.equal(live.size, 0);
        assert.equal(dealt.size, 0);
        assert.equal(caps.size, 0);
        reset();
    });
}

test('Margit: only a confirmed native Die slows, and the seal follows the fall rather than the hit', async (t) => {
    const { boss, check } = await start(t);
    const pace = t.mock.method(actors, 'setAnimRate');
    const slot = { name: 'Damage', rate: 1 };
    const { hud } = api['./hud.tsx'];

    t.mock.method(actors, 'animation', () => [slot]);

    boss.life = 0;
    await tick(10);
    assert.equal(pace.mock.callCount(), 0);
    assert.ok(!rates.has(boss.actor));
    check('Active');
    actors.died.fire(boss);
    await tick(1);
    assert.equal(pace.mock.callCount(), 0);
    assert.ok(!rates.has(boss.actor));
    check('BossDefeated', [win], true);

    slot.name = 'Die';
    await tick(1);
    assert.equal(pace.mock.callCount(), 1);
    const [actor, body, rate] = pace.mock.calls[0].arguments;

    assert.equal(actor, boss.actor);
    assert.equal(body, 0);
    assert.ok(rate > 0 && rate < 1);
    slot.rate = rate;
    await tick(100);
    assert.ok(![...shapes].some((s) => s.model === 'art/cinders.glb'));
    const duration = Math.ceil(100 / rate);

    assert.ok(duration >= 210 && duration < 270, '100 native steps should occupy 3.5–4.5 seconds at 60 Hz');
    await tick(duration - 100);
    assert.ok(rates.has(boss.actor));
    assert.ok([...shapes].some((s) => s.model === 'art/cinders.glb'));
    assert.notEqual(hud.title, 'Margit defeated');
    assert.equal(pace.mock.callCount(), 1);
    slot.name = null;
    await tick(16);
    assert.ok(!rates.has(boss.actor));
    assert.equal(hud.title, 'Margit defeated');
    check('BossDefeated', [win], true);
});

test('Margit: a refused Die override keeps the normal-speed seal and rematch', async (t) => {
    const { boss, check } = await start(t);

    t.mock.method(actors, 'animation', () => [{ name: 'Die', rate: 1 }]);
    t.mock.method(actors, 'setAnimRate', () => false);
    actors.died.fire(boss);
    await tick(126);
    check('BossDefeated', [win], true);
    assert.equal(api['./hud.tsx'].hud.title, 'Margit defeated');
    await tick(120);
    check('Completed', [win], true);
});

test('Margit: refill only on the first playable adult Field frame and each validated summon', async () => {
    reset();
    link.life = 2;
    host.map = 'KokiriForest';
    await tick(2);
    host.map = 'HyruleField_Adult';
    host.age = 'child';
    await tick(2);
    host.age = 'adult';
    host.mode = 'paused';
    await tick(2);
    assert.equal(link.life, 2);
    host.mode = 'play';
    await tick(1);
    assert.equal(link.life, link.maxLife);
    link.life = 3;
    await tick(3);
    assert.equal(link.life, 3, 'walking in the field must not regenerate health');
    await challenge();
    assert.equal(link.life, link.maxLife);
    link.life = 1;
    await tick(2);
    assert.equal(link.life, 1, 'combat damage must stick');
    game.mapLoading.fire();
    link.life = 0;
    await tick(1);
    assert.equal(link.life, 0, 'never revive a dead player');
    link.life = 4;
    await tick(1);
    assert.equal(link.life, link.maxLife);
});

test('Margit: a cleared slot needs a fresh gesture on revisit, reload, loss and repeated wins', async (t) => {
    const { boss, check } = await start(t);

    data.set('watch.cleared', true);
    data.set('story', { chapter: 7, route: ['well', 'lake'] });
    actors.died.fire(boss);
    await tick(1);
    check('BossDefeated', [win], true);
    await tick(245);
    check('Completed', [win], true);
    const saved = new Map([
        ['watch.cleared', true], ['story', { chapter: 7, route: ['well', 'lake'] }],
        ...keys.map((k) => [k, true]),
    ]);
    const cues = [win];
    const previous = new Set([boss.key]);

    for (const outcome of [loss, win, win]) {
        link.position = at(80);
        await tick(2);
        link.position = p;
        host.zl = true;
        save.loaded.fire();
        await tick(300);
        check('Completed', cues, true);
        assert.equal(live.size, 0);
        host.zl = false;
        await tick(60);
        host.zl = true;
        await tick(30);
        link.position = at(margitRadius + 1);
        await tick(1);
        link.position = p;
        await tick(250);
        check('Completed', cues, true);
        assert.equal(live.size, 0);
        await invite();
        check('Initializing', cues, true);
        assert.deepEqual(plays.slice(-2), ['audio/intro.wav', 'audio/phase1.ogg']);
        game.update.fire({ dt: 4 });
        await tick(1);
        check('Active', cues, true);
        game.update.fire({ dt: 21 });
        await tick(8);
        check('Active', cues, true);
        assert.equal(live.size, 1);
        const next = live.values().next().value;

        assert.ok(!previous.has(next.key));
        previous.add(next.key);
        assert.equal(next.life, 40);
        assert.equal(next.maxLife, 40);

        if (outcome === loss) {
            link.life = 0;
        } else {
            actors.died.fire(next);
        }

        await tick(1);
        cues.push(outcome);
        check(outcome === loss ? 'PlayerDefeated' : 'BossDefeated', cues, true);
        link.life = 12;
        await tick(245);
        check('Completed', cues, true);
        assert.deepEqual(data, saved);
        assert.deepEqual(writes, keys);
    }

    assert.equal(plays.filter((path) => path === 'audio/intro.wav').length, 4);
});

/**
 * Queue the phase-two transform through the entry's audio hook and let it reach the latch.
 *
 * @param {import("node:test").TestContext} t - Test lifetime.
 * @param {object} slot - Mutable body command.
 * @returns {(boss: object, latch?: number) => Promise<void>} Enter phase two on this attempt.
 */
function transformClock(t, slot) {
    const clock = { name: 'L_Spear', translation: { x: 0, y: 0.302_6, z: 0 } };
    const hand = { name: 'L_Hammer', parent: -1, translation: { x: 0, y: 1, z: 0 }, rotation: { yaw: 0, pitch: 0, roll: 0 } };
    let rules = [];

    host.combat = true;
    t.mock.method(actors, 'animation', () => [slot]);
    /**
     * Serve the private transform clock joint and grip bones to the spectral updater.
     *
     * @returns {Array<object>} The pose bone list observed for this attempt.
     */
    actors.pose = () => [clock, hand];
    actors.setAnimVar = t.mock.fn(() => true);
    actors.setAnimationRules = t.mock.fn((next) => {
        rules = next;

        return true;
    });
    actors.clearAnimationRules = t.mock.fn(() => {
        rules = [];

        return true;
    });
    t.after(() => {
        reset();
        delete host.combat;
        delete actors.pose;
        delete actors.setAnimVar;
        delete actors.setAnimationRules;
        delete actors.clearAnimationRules;
    });

    return async (boss, latch = 13) => {
        const lines = plays.filter((path) => path === 'audio/transition.wav').length;
        const music = plays.filter((path) => path === 'audio/phase2.ogg').length;

        boss.onGround = true;
        boss.rotation = { yaw: 90, pitch: 0, roll: 0 };
        link.position = at(6.5);
        slot.name = 'Walk';
        await tick(1);
        slot.name = rules.find((r) => r.name === 'WeaponAttack')?.replace;
        assert.equal(slot.name, 'WeaponAttack');
        assert.deepEqual(actors.setAnimVar.mock.calls.at(-1).arguments, [boss.actor, 'MargitAction', 3_026]);
        clock.translation.x = 0.012;
        await tick(1);
        assert.equal(plays.filter((path) => path === 'audio/transition.wav').length, lines,
            'frame 12 has not latched yet');
        assert.equal(plays.filter((path) => path === 'audio/phase2.ogg').length, music);
        clock.translation.x = latch / 1_000;
        await tick(1);
        assert.equal(plays.filter((path) => path === 'audio/transition.wav').length, lines + 1,
            'the heat-up effect latches phase two at leap frame 13');
        assert.equal(plays.filter((path) => path === 'audio/phase2.ogg').length, music + 1);
        slot.name = 'Walk';
    };
}

for (const exit of ['loss', 'win', 'withdrawal']) {
    test(`Margit: ${exit} resets combat resources before the next attempt`, async (t) => {
        const transform = transformClock(t, { name: 'WeaponAttack', rate: 1 });
        const { boss, run, current } = await start(t);

        boss.life = 6;
        run.createOpening(10);
        run.tactics.commit('maul', 2);
        run.tactics.respite = 8;
        run.windup('WeaponAttack', 4);
        run.guards = 2;
        run.delay = 0.5;
        actors.setAnimRate(boss.actor, 0, 0.18);

        for (const name of ['dart', 'sword', 'maul']) {
            run.own(new Cast(name, boss.position, p));
        }

        await transform(boss);
        assert.equal(run.phase, 2);
        assert.ok(run.threat);
        /* The transform now runs in real time and outlives the sword cast's flight, so the
           sword hazard has already landed by the latch; the boss plus a longer-lived hazard
           must still be up for the exit cleanup below to have actors and shapes to clear. */
        assert.ok(live.has(boss.key), 'the boss survives the transform');
        assert.ok(live.size >= 2, 'a spectral hazard survives the transform');
        const oldShapes = [...shapes];

        assert.ok(oldShapes.length > 0);

        if (exit === 'loss') {
            link.life = 0;
        } else if (exit === 'win') {
            actors.died.fire(boss);
        } else {
            link.position = at(margitReserve + 1);
        }

        await tick(1);
        assert.equal(run.threat, undefined);
        assert.equal(dealt.size, 0);
        assert.deepEqual(oldShapes.filter((shape) => shapes.has(shape)),
            exit === 'loss' ? oldShapes.filter((shape) => shape.model === 'art/veil.glb') : []);
        link.life = 12;
        await tick(250);
        assert.equal(live.size, 0);
        assert.equal(api['./hud.tsx'].hud.life, 0);
        const fresh = await challenge();
        const next = current();

        assert.notEqual(next, run);
        assert.equal(next.stage, 'Active');
        assert.equal(dealt.size, 1);
        assert.equal(next.phase, 1);
        assert.equal(next.opening, 0);
        assert.equal(next.recovery, 0);
        assert.equal(next.threat, undefined);
        assert.equal(next.guards, 0);
        assert.equal(next.delay, 0);
        assert.equal(next.swings, 0);
        assert.deepEqual(next.tactics, new Duel(false).tactics);
        assert.equal(run.finish(true), false);
        assert.notEqual(fresh.key, boss.key);
        assert.notEqual(fresh.actor, boss.actor);
        assert.equal(api['./hud.tsx'].hud.life, fresh.maxLife);
        assert.ok(!rates.has(boss.actor));
        assert.ok(!plays.some((path) => /\/(?:bark[1-3]|224477165|282648422|1018868649|945721783)\.wav$/.test(path)),
            'neither attempt should grunt on native staff entry');
        assert.equal(plays.filter((path) => path === 'audio/phase1.ogg').length, 2);
        assert.equal(plays.filter((path) => path === 'audio/intro.wav').length, 2);
        assert.ok(oldShapes.every((shape) => !shapes.has(shape)));
        actors.died.fire(boss);
        fresh.life = 24;
        await transform(fresh);
        assert.deepEqual([...live.values()], [fresh]);
        assert.equal(plays.filter((path) => path === 'audio/transition.wav').length, 2);
    });
}

test('Margit: a rematch flag by itself cannot grant a first clear or skip the opening', async () => {
    reset();
    host.map = 'HyruleField_Adult';
    data.set('margit.rematch', true);
    data.set('watch.intro', true);
    await challenge();
    assert.equal(plays[0], 'audio/intro.wav');
    assert.ok(!data.has('margit.cleared'));
    assert.deepEqual(writes, ['margit.intro']);
});

test('Margit: a partial clear survives reload and rematching never rewrites it', async (t) => {
    reset();
    host.map = 'HyruleField_Adult';
    data.set('watch.intro', true);
    const first = await challenge();
    const set = save.set;
    const limited = t.mock.method(save, 'set', (key, value) => {
        if (key === 'margit.rematch') {
            throw new QuotaError();
        }

        set(key, value);
    });

    actors.died.fire(first);
    await tick(1);
    limited.mock.restore();
    save.loaded.fire();
    await tick(120);
    assert.equal(live.size, 0);
    const repeat = await challenge();

    actors.died.fire(repeat);
    await tick(1);
    assert.deepEqual(writes, ['margit.intro', 'margit.cleared']);
    assert.deepEqual([...data], [['watch.intro', true], ['margit.intro', true], ['margit.cleared', true]]);
});

test('Margit: loading an uncleared slot during a rematch cannot inherit a victory or its dialogue', async (t) => {
    const { boss } = await start(t, true);

    actors.died.fire(boss);
    data.clear();
    data.set('story', { chapter: 1 });
    save.loaded.fire();
    await tick(250);
    assert.equal(live.size, 0);
    assert.ok(!plays.includes(win));
    assert.deepEqual(writes, []);
    const first = await challenge();

    assert.notEqual(first.actor, boss.actor);
    assert.equal(plays.filter((path) => path === 'audio/intro.wav').length, 2);
    assert.deepEqual([...data], [['story', { chapter: 1 }], ['margit.intro', true]]);
});

test('Margit: fog stops sustained outward movement and recoil without changing jump height', async (t) => {
    const { boss, check } = await start(t);
    const move = t.mock.method(api['longshot/player'].default, 'setPosition');

    for (const [opponent, player] of [
        [{ x: center.x - 8, y: center.y, z: center.z - 15 }, at(12.5)],
        [at(16.5), at(13)],
        [{ ...at(11), z: center.z - 2 }, { ...at(18), z: center.z - 4 }],
        [at(15), at(21.2)],
    ]) {
        boss.position = opponent;
        link.position = player;
        await tick(1);
        check('Active');
    }

    assert.equal(api['./hud.tsx'].hud.hint, '');
    assert.equal(move.mock.callCount(), 0);
    link.position = { x: center.x + 15, y: center.y + 2, z: center.z + 20 };
    await tick(1);
    check('Active');
    const point = link.position;
    const dx = point.x - center.x;
    const dz = point.z - center.z;

    assert.equal(move.mock.calls[0].arguments.length, 1);
    assert.equal(point.y, center.y + 2);
    assert.ok(Math.abs(dx / dz - 0.75) < 1e-6);
    assert.ok(Math.hypot(dx, dz) <= margitRadius - 0.6 && Math.hypot(dx, dz) > margitRadius - 1);
    await tick(3);
    assert.equal(move.mock.callCount(), 1);
    link.position = at(margitReserve);
    host.mode = 'paused';
    game.update.fire({ dt: 10 });
    assert.equal(move.mock.callCount(), 1);
    host.mode = 'play';
    await tick(1);
    assert.ok(link.position.x < center.x + margitRadius);

    for (let i = 0; i < 120; i++) {
        link.position = at(margitRadius + 0.05);
        await tick(1);
        assert.ok(link.position.x < center.x + margitRadius);
    }

    check('Active');
    const count = move.mock.callCount();

    actors.died.fire(boss);
    link.position = at(margitRadius + 1);
    await tick(2);
    check('BossDefeated', [win], true);
    assert.equal(move.mock.callCount(), count);
});

test('Margit: outward recoil leaves room for two frames of native travel before a correction lands', async (t) => {
    const { check } = await start(t);

    link.velocity = { x: 15, y: 3, z: 0 };
    link.position = at(margitRadius - 1);
    await tick(1);
    assert.ok(link.position.x + 2 * link.velocity.x / 60 + 0.6 < center.x + margitRadius);
    link.velocity = { x: 45, y: 0, z: 0 };
    link.position = at(margitRadius - 2);
    await tick(1);
    assert.ok(link.position.x + 3 * link.velocity.x / 60 + 0.6 < center.x + margitRadius);
    link.velocity = { ...link.velocity, x: -15 };
    link.position = at(margitRadius - 1);
    await tick(1);
    assert.deepEqual(link.position, at(margitRadius - 1), 'do not resist retreat from the fog');
    check('Active');
});

test('Margit: equipment and props cannot end a live duel or disable the fog after a hit', async (t) => {
    const { boss, check } = await start(t, true);
    const sheath = { key: '168.1', file: 'Weapon_Sheath_070', rotation: wornRotation };
    const sword = { key: '212.1', file: 'Weapon_Sword_Master', rotation: wornRotation };

    t.after(() => {
        delete game.flags;
        live.clear();
        reset();
    });
    game.flags = {
        /**
         * Keep the Master Sword equipped throughout the recoil samples.
         *
         * @param {string} name - Player status flag.
         * @returns {string|null} Equipped weapon file, or null for an unrelated flag.
         */
        text: (name) => name === 'PlayerStatus.EquipWeapon' ? sword.file : null,
    };
    live.set(sheath.key, sheath);
    live.set(sword.key, sword);
    boss.life = 24;
    // Cross from a falling pose to recoil: the sheath drops below Link as the hand swings wide.
    link.behaviour = 'SlippingDown';

    for (let frame = 0; frame < 12; frame++) {
        const t = frame / 11;
        const x = center.x + 0.5 - 1.5 * t;
        const y = center.y + 1.1 * (1 - t * t);
        const z = center.z - 2 + t * 2;

        link.position = { x, y, z };
        sheath.position = { x: x - 0.5, y: y + 0.5 - 0.7 * t, z: z + 0.3 };
        sword.position = { x: x - (frame === 11 ? 0.9 : 0.6), y: y + 0.5 - 0.4 * t, z: z - 0.2 };
        await tick(1);
        check('Active');
    }

    live.set('prop', { key: 'prop', file: 'Obj_CameraWall', position: at(13) });
    live.set('dropped', { ...sheath, key: 'dropped', lift: 'fell' });
    live.set('holder', { key: 'holder', file: 'Item_Ocarina_Time_Holder', position: at(17.03) });
    link.position = at(margitRadius + 0.2);
    await tick(3);
    check('Active');
    assert.ok(link.position.x < center.x + margitRadius);
    assert.equal(live.get(boss.key), boss);
    assert.equal(boss.life, 24);

    // The noncombatants must not hide a real intruder later in the same scan.
    live.set('enemy', { key: 'enemy', file: 'Enemy_Stalfos', position: at(17.03) });
    await tick(1);
    check('Completed');
    assert.ok(!live.has(boss.key));
});

const wornRotation = { yaw: -71, pitch: 22, roll: 16 };

for (const [file, companion, slot, key, gap] of [
    ['Item_Ocarina_Time_Holder', 'Item_Ocarina_Time', 'EquipOcarina', '23.64', 1.7],
    ['Weapon_Sheath_070', 'Weapon_Sword_Master', 'EquipWeapon', '7.30', 1.7],
    ['Weapon_Sheath_070', 'Weapon_Sword_Master', 'EquipWeapon', '23.31', 2.45],
]) {
    test(`Margit: a stationary loose ${file} ${key} blocks a summon at ${gap} m`, async (t) => {
        reset();
        host.map = 'HyruleField_Adult';
        const position = { ...at(15.21), y: p.y + 0.82 };
        const fitting = { key: 'native', file, position, rotation: wornRotation, lift: null, actor: {} };
        const item = { key: 'equipped', file: companion, position: { ...position }, rotation: { ...wornRotation } };
        const loose = { ...fitting, key, position: { ...at(15 + gap), y: p.y + 0.85 }, rotation: { yaw: 0, pitch: 0, roll: 0 }, actor: {} };
        const animation = actors.animation;
        const pose = file.startsWith('Item_') ? [{ name: 'Carry' }] : null;

        game.flags = {
            /**
             * Select the equipped item that owns the native fitting.
             *
             * @param {string} name - Player status flag.
             * @returns {string|null} Companion file for this slot, or null for any other flag.
             */
            text: (name) => name === `PlayerStatus.${slot}` ? companion : null,
        };
        t.mock.method(actors, 'animation', (a) => a === fitting.actor || a === loose.actor ? pose : animation(a));
        t.after(() => {
            live.delete(fitting.key);
            live.delete(item.key);
            live.delete(key);
            delete game.flags;
            reset();
        });
        live.set(item.key, item);
        live.set(fitting.key, fitting);
        live.set(key, loose);
        await invite(at(15));
        assert.match(api['./hud.tsx'].hud.hint, /loose items/i);
        assert.equal(actors.list({ file: 'Enemy_M2611da7a_MargitFight' }).length, 0);
    });
}

for (const changed of ['position', 'rotation']) {
    test(`Margit: a Carry holder that does not share the ocarina's ${changed} blocks a summon`, async (t) => {
        reset();
        host.map = 'HyruleField_Adult';
        const position = { ...at(15.21), y: p.y + 0.82 };
        const holder = { key: '241.1', file: 'Item_Ocarina_Time_Holder', actor: {}, position, rotation: wornRotation };
        const item = { key: '230.1', file: 'Item_Ocarina_Time', position, rotation: wornRotation };
        const animation = actors.animation;

        game.flags = {
            /**
             * Keep the ocarina equipped while its holder moves out of alignment.
             *
             * @param {string} name - Player status flag.
             * @returns {string|null} Equipped ocarina file, or null for an unrelated flag.
             */
            text: (name) => name === 'PlayerStatus.EquipOcarina' ? item.file : null,
        };
        t.mock.method(actors, 'animation', (a) => a === holder.actor ? [{ name: 'Carry' }] : animation(a));
        t.after(() => {
            live.delete(holder.key);
            live.delete(item.key);
            delete game.flags;
            reset();
        });
        live.set(holder.key, holder);
        live.set(item.key, item);
        holder[changed] = changed === 'position' ? { ...position, y: position.y + 0.1 } : { ...wornRotation, roll: 0 };
        await invite(at(15));
        assert.match(api['./hud.tsx'].hud.hint, /loose items/i);
    });
}

test('Margit: a drawn Master Sword must be paired with the sheath before entry', async (t) => {
    reset();
    host.map = 'HyruleField_Adult';
    const sheath = { key: '211.1', file: 'Weapon_Sheath_070', position: { ...at(15.175), y: p.y + 1.42 }, rotation: wornRotation };
    const sword = { key: '250.1', file: 'Weapon_Sword_Master', position: { ...at(15.35), y: p.y + 0.84 }, rotation: wornRotation };

    game.flags = {
        /**
         * Report the drawn sword independently of its distance from the sheath.
         *
         * @param {string} name - Player status flag.
         * @returns {string|null} Equipped weapon file, or null for an unrelated flag.
         */
        text: (name) => name === 'PlayerStatus.EquipWeapon' ? sword.file : null,
    };
    t.after(() => {
        delete game.flags;
        live.delete(sheath.key);
        live.delete(sword.key);
        reset();
    });
    live.set(sheath.key, sheath);
    const position = sword.position;

    for (const detached of [{ lift: 'fell' }, { position: { ...position, x: position.x + 1 } }]) {
        live.set(sword.key, { ...sword, ...detached });
        await invite(at(15));
        assert.match(api['./hud.tsx'].hud.hint, /loose items/i);
    }

    live.set(sword.key, sword);
    await invite(at(15));
    assert.equal(actors.list({ file: 'Enemy_M2611da7a_MargitFight' }).length, 1);
});

test('Margit: return time resets on re-entry, pauses with gameplay and expires outside', async (t) => {
    const { boss, check } = await start(t);

    boss.position = at(margitReserve);
    game.update.fire({ dt: 2 });
    host.mode = 'paused';
    game.update.fire({ dt: 5 });
    host.mode = 'play';
    game.update.fire({ dt: 0.5 });
    check('Active');
    boss.position = at(margitRadius);
    await tick(1);
    boss.position = at(margitRadius + 0.01);
    game.update.fire({ dt: 2.5 });
    check('Active');
    // A recorded active fight outlived the old three-second grace during a knockback chain.
    game.update.fire({ dt: 3 });
    check('Active');
    game.update.fire({ dt: 0.5 });
    check('Available');
    assert.equal(live.size, 0);
});

test('Margit: leaving the reserve ends the attempt immediately, before a pending win', async (t) => {
    const { boss, check } = await start(t);

    boss.position = at(margitReserve + 0.01);
    actors.died.fire(boss);
    await tick(1);
    check('Available');
    assert.equal(live.size, 0);
});

test('Margit: a confirmed clear lets the collapse finish before the seal, even after despawn', async (t) => {
    const { boss, check } = await start(t);
    const { hud } = api['./hud.tsx'];

    host.playing = win;
    actors.died.fire(boss);
    await tick(1);
    check('BossDefeated', [win], true);
    assert.equal(hud.life, 0);
    assert.ok(hud.max > 0);
    live.delete(boss.key);
    host.mode = 'paused';
    await tick(120);
    assert.notEqual(hud.title, 'Margit defeated');
    host.mode = 'play';
    await tick(90);
    assert.ok([...shapes].some((s) => s.model === 'art/cinders.glb' && s.point.x === boss.position.x));
    assert.notEqual(hud.title, 'Margit defeated');
    await tick(36);
    assert.equal(hud.title, 'Margit defeated');
    await tick(90);
    assert.equal(shapes.size, 0);
    assert.equal(host.playing, win);
    save.loaded.fire();
    assert.equal(host.playing, null);
    assert.equal(hud.title, '');
});

test('Margit: an exhausted renderer cannot block the clear or its result line', async (t) => {
    const { boss, check } = await start(t);

    t.mock.method(api['longshot/gfx'].world, 'model', () => {
        throw Object.assign(new Error('out of world shapes'), { name: 'LimitError' });
    });
    actors.died.fire(boss);
    await tick(130);
    check('BossDefeated', [win], true);
    assert.equal(api['./hud.tsx'].hud.title, 'Margit defeated');
    await tick(120);
    check('Completed', [win], true);
});

for (const order of ['before', 'after']) {
    test(`Margit: death event ${order} zero HP on the perimeter wins once, even after despawn`, async (t) => {
        const { boss, check } = await start(t);

        link.position = at(margitRadius);

        if (order === 'after') {
            boss.life = 0;
            await tick(15);
            check('Active');
        }

        actors.died.fire(boss);
        actors.died.fire(boss);
        check('Active');
        boss.life = 0;
        live.delete(boss.key);
        await tick(1);
        check('BossDefeated', [win], true);
        actors.died.fire(boss);
        link.position = at(30);
        link.life = 0;
        await tick(1);
        check('BossDefeated', [win], true);
        await tick(245);
        check('Completed', [win], true);
        assert.deepEqual(writes, keys);
    });
}

for (const cleared of [false, true]) {
    const attempt = cleared ? 'rematch' : 'first attempt';

    test(`Margit ${attempt}: loss fades the last health reading during Game Over without a Link snapshot`, async (t) => {
        const { boss, check } = await start(t, cleared);
        const removed = [];
        const logs = [];

        t.mock.method(api['longshot/log'].default, 'info', (label) => logs.push(label));
        host.playing = loss;
        t.mock.method(actors, 'remove', (key) => {
            removed.push(key);

            return true;
        });
        const death = { key: link.key, type: 'Player', frame: game.state().frame };

        const hold = t.mock.method(actors, 'freeze');

        actors.died.fire(death);
        actors.damaged.fire({ ...death, life: 0, sourceKey: boss.key, ownerKey: boss.key });
        assert.deepEqual(removed, []);
        assert.equal(hold.mock.callCount(), 0);
        host.mode = 'movie';
        const player = api['longshot/player'].default;
        const state = t.mock.method(player, 'state', () => null);
        const actor = t.mock.method(player, 'actor', () => null);

        await tick(1);
        check('PlayerDefeated', [loss]);
        const mist = [...shapes].find((shape) => shape.model === 'art/veil.glb');
        const opacity = Number.parseInt(mist.color.slice(-2), 16);

        assert.ok(opacity > 0);
        await tick(12);
        const fading = Number.parseInt(mist.color.slice(-2), 16);

        assert.ok(fading > 0 && fading < opacity, 'the wall fades during the movie');
        const { hud } = api['./hud.tsx'];

        assert.equal(hud.life, boss.life);
        assert.ok(hud.opacity > 0 && hud.opacity < 1, 'the health bar fades before unmount');
        actors.died.fire(death);
        game.update.fire({ dt: 4 });
        assert.equal(hud.title, '');
        assert.equal(shapes.size, 0);
        assert.deepEqual(removed, []);
        host.playing = null;
        await tick(1);
        assert.equal(hold.mock.callCount(), 0);
        assert.deepEqual(removed, []);
        assert.deepEqual(logs.filter((s) => s.startsWith('trial ')), ['trial lost']);
        state.mock.restore();
        actor.mock.restore();
        host.mode = 'play';
        link.life = 0;
        await tick(1);
        check('PlayerDefeated', [loss]);
        link.life = 12;
        await tick(1);
        assert.equal(hold.mock.callCount(), 0);
        assert.deepEqual(removed, [boss.key]);
        assert.equal(live.delete(boss.key), true);
        check(cleared ? 'Completed' : 'Available', [loss]);
    });
    test(`Margit ${attempt}: crossing the reserve withdraws before death even with no actor`, async (t) => {
        const { boss, check } = await start(t, cleared);

        actors.died.fire(boss);
        live.delete(boss.key);
        link.position = at(margitReserve + 0.01);
        await tick(1);
        actors.died.fire(boss);
        await tick(1);
        check(cleared ? 'Completed' : 'Available');
    });
    test(`Margit ${attempt}: simultaneous deaths inside produce only the loss cue`, async (t) => {
        const { boss, check } = await start(t, cleared);

        actors.died.fire(boss);
        link.life = 0;
        await tick(1);
        check('PlayerDefeated', [loss]);
        link.position = at(30);
        await tick(2);
        check('PlayerDefeated', [loss]);
        link.life = 12;
        await tick(1);
        check(cleared ? 'Completed' : 'Available', [loss]);
    });
    test(`Margit ${attempt}: no death event times out without a clear or a cue`, async (t) => {
        const { boss, check } = await start(t, cleared);

        boss.life = 0;
        await tick(15);
        live.delete(boss.key);
        await tick(15);
        check('Active');
        host.mode = 'paused';
        game.update.fire({ dt: 60 });
        check('Active');
        host.mode = 'play';

        for (let i = 0; i < 60; ++i) {
            game.update.fire({ dt: 1 });
        }

        actors.died.fire(boss);
        await tick(1);
        check(cleared ? 'Completed' : 'Available');
    });
}

test('Margit: a released slam survives immediate death disarm and expires during the movie', async (t) => {
    const { check } = await start(t);
    const { hammerImpact } = await import('../encounter/src/margit-vfx.ts');

    hammerImpact(center);
    const wave = [...shapes].find((shape) => shape.model === 'art/surge.glb');
    const initial = wave.scale;

    actors.died.fire({ key: link.key, type: 'Player', frame: game.state().frame });
    assert.ok(shapes.has(wave), 'the native event disarms weapons, not the released impact');
    host.mode = 'movie';
    link.life = 0;
    await tick(5);
    check('PlayerDefeated', [loss]);
    assert.ok(shapes.has(wave) && wave.scale > initial);
    await tick(90);
    assert.equal(shapes.size, 0);
});

test('Margit: a zero-life movie sample without the event still resolves a loss', async (t) => {
    const { boss, check } = await start(t);

    link.life = 0;
    host.mode = 'movie';
    await tick(2);
    check('PlayerDefeated', [loss]);
    assert.equal(live.get(boss.key), boss);
    game.update.fire({ dt: 4 });
    assert.equal(live.get(boss.key), boss);
    save.loaded.fire();
    assert.equal(live.size, 0);
});

for (const cause of ['movie', 'retreat', 'load', 'conflict']) {
    test(`Margit: ${cause} cannot turn a stale or ineligible death into a result`, async (t) => {
        const { check } = await start(t);

        actors.died.fire({ key: cause === 'movie' ? 'other' : link.key, frame: game.state().frame });

        if (cause === 'retreat') {
            link.position = at(margitReserve + 0.01);
        }

        if (cause === 'load') {
            save.loaded.fire();
        }

        if (cause === 'conflict') {
            live.set('npc', { key: 'npc', file: 'Npc_Guide', position: p });
        } else {
            host.mode = 'movie';
        }

        await tick(2);

        if (cause === 'conflict') {
            assert.ok(live.delete('npc'));
        }

        check('Available');
        assert.equal(live.size, 0);
    });
}

test('Margit: old K cannot finish a rematch and pending evidence cannot cross a save load', async (t) => {
    const { boss, check } = await start(t);

    actors.died.fire(boss);
    await tick(245);
    check('Completed', [win], true);
    const next = await challenge();

    assert.notEqual(next.key, boss.key);
    actors.died.fire(boss);
    await tick(1);
    check('Active', [win], true);
    actors.died.fire(next);
    save.loaded.fire();
    await tick(2);
    check('Completed', [win], true);
    const third = await challenge();

    assert.notEqual(third.key, next.key);
    check('Active', [win], true);
    assert.deepEqual(writes, keys);
});

test('Margit: pause defers a pending death, missing player life on resume cancels', async (t) => {
    const { boss, check } = await start(t, true);

    host.mode = 'paused';
    actors.died.fire(boss);
    await tick(3);
    check('Active');
    host.mode = 'play';
    link.life = null;
    await tick(1);
    check('Completed');
});

test('Margit: confirmed death on resume beats the unconfirmed death timeout', async (t) => {
    const { boss, check } = await start(t);

    boss.life = 0;
    await tick(1);
    host.mode = 'paused';
    actors.died.fire(boss);
    await tick(1);
    check('Active');
    host.mode = 'play';
    game.update.fire({ dt: 60 });
    check('BossDefeated', [win], true);
});

for (const victim of ['boss', 'link']) {
    test(`Margit: lethal ${victim} event disarms before another update or adjudication`, async (t) => {
        const { boss, run } = await start(t);
        let clears = 0;

        run.own({
            /** Count automatic cleanup on the tracked attempt. */
            clear() {
                clears++;
            },
        });
        const event = victim === 'boss' ? boss : { key: link.key, frame: 20 };

        actors.died.fire(event);
        actors.died.fire(event);
        assert.equal(clears, 1);
        assert.equal(run.stage, 'Active');
        await tick(1);
        assert.equal(clears, 1);
    });
}

test('Margit: zero HP disarms live and pending weapons before a later confirmed death', async (t) => {
    const { boss, check, run } = await start(t);
    const boundary = new Set(shapes);
    const trail = {
        /** Record how often the trial retires its trail. */
        clear() {
            ++this.clears;
        }, clears: 0,
    };

    run.own(trail);

    for (const name of ['dart', 'sword', 'maul']) {
        run.own(new Cast(name, boss.position, p));
    }

    await tick(2);
    assert.equal(live.size, 4);
    assert.ok(shapes.size > boundary.size);
    let release;

    host.pending = new Promise((resolve) => {
        release = resolve;
    });
    run.own(new Cast('dart', boss.position, p));
    boss.life = 0;
    await tick(1);
    check('Active');
    assert.ok(!rates.has(boss.actor), 'the authored collapse runs at its own rate before the death event');
    assert.equal(dealt.size, 0);
    assert.deepEqual([...live.values()], [boss]);
    assert.deepEqual(shapes, boundary);
    assert.equal(trail.clears, 1);
    assert.equal(run.threat, undefined);
    assert.deepEqual(writes, ['margit.intro']);
    release();
    await tick(3);
    assert.deepEqual([...live.values()], [boss]);
    assert.deepEqual(shapes, boundary);
    check('Active');
    actors.died.fire(boss);
    await tick(1);
    check('BossDefeated', [win], true);
    assert.equal(trail.clears, 1);
});

test('Margit: loss lets a moving attack finish naturally and releases the boss on revival', async (t) => {
    const { boss, check } = await start(t);
    const hold = t.mock.method(actors, 'freeze');

    host.pose = true;
    actors.setAnimationRules = t.mock.fn(() => true);
    actors.clearAnimationRules = t.mock.fn();
    actors.play = t.mock.fn(() => true);
    t.after(() => {
        delete host.pose;
        delete actors.setAnimationRules;
        delete actors.clearAnimationRules;
        delete actors.play;
    });
    boss.velocity.x = 1.4;
    link.life = 0;
    actors.died.fire({ key: link.key, type: 'Player', frame: game.state().frame });
    await tick(1);
    check('PlayerDefeated', [loss]);
    assert.equal(actors.play.mock.callCount(), 0);
    assert.equal(actors.setAnimationRules.mock.callCount(), 0);
    assert.equal(hold.mock.callCount(), 0);
    assert.ok(live.has(boss.key));
    link.life = 12;
    await tick(1);
    assert.equal(hold.mock.callCount(), 0);
    assert.ok(!live.has(boss.key));
    check('Available', [loss]);

    const next = await challenge();

    link.life = 0;
    actors.died.fire({ key: link.key, type: 'Player', frame: game.state().frame });
    await tick(1);
    assert.equal(actors.play.mock.callCount(), 0);
    assert.equal(hold.mock.callCount(), 0);
    assert.ok(live.has(next.key));
    link.life = 12;
    await tick(1);
    assert.equal(hold.mock.callCount(), 0);
    assert.ok(!live.has(next.key));
});

test('Margit: Walk tries the direct lane before flanking, never off a ledge or during stagger', async (t) => {
    const { boss } = await start(t);
    const move = t.mock.method(actors, 'setPosition', (actor, position) => {
        assert.equal(actor, boss.actor);
        assert.equal(position.y, boss.position.y);
        assert.ok(Math.hypot(position.x - boss.position.x, position.z - boss.position.z) <= 0.051);
        boss.position = position;

        return true;
    });
    const slot = { name: 'Walk', rate: 1 };

    t.mock.method(actors, 'animation', () => [slot]);
    boss.onGround = true;
    let supported = false;

    host.lane = t.mock.fn((from, to) => Promise.resolve(from.y === to.y
        ? { hit: Math.abs(from.z - to.z) < 0.1 }
        : { hit: supported, kind: 'ground', normal: { y: 1 }, position: { ...from, y: boss.position.y } }));
    t.after(() => {
        delete host.lane;
    });
    await tick(12);
    const sweep = host.lane.mock.calls.find(({ arguments: [from, to] }) => from.y === to.y);

    assert.ok(sweep, 'probe the direct lane before the fallback flank window');
    const [from, to] = sweep.arguments;

    assert.ok(to.x > from.x);
    assert.equal(to.z, from.z);
    await tick(26);
    assert.equal(move.mock.callCount(), 0);
    supported = true;
    await tick(6);
    const first = move.mock.calls[0].arguments[1];
    const second = move.mock.calls[1].arguments[1];

    assert.ok(Math.abs(first.z - center.z) < Math.abs(second.z - first.z));
    assert.ok(Math.abs(boss.position.z - center.z) > 0.03);
    const count = move.mock.callCount();

    slot.name = 'BigDamageBack';
    await tick(40);
    slot.name = 'Run';
    boss.onGround = false;
    await tick(40);
    assert.equal(move.mock.callCount(), count);
});

test('Margit: stationary shielding invites pressure; movement clears it without changing a running attack', async (t) => {
    const { boss } = await start(t);
    const slot = { name: 'Wait', rate: 1 };

    t.mock.method(actors, 'animation', () => [slot]);
    link.behaviour = 'LockOnWait';
    await tick(155);
    slot.name = 'WeaponAttackChance';
    await tick(1);
    assert.ok(rates.has(boss.actor));
    link.position = at(12);
    await tick(1);
    assert.ok(rates.has(boss.actor));
    slot.name = 'Wait';
    await tick(1);
    slot.name = 'WeaponAttackChance';
    await tick(1);
    assert.ok(!rates.has(boss.actor));
});

test('Margit: a native staff attack neither grunts nor schedules a spectral actor', async (t) => {
    const transform = transformClock(t, { name: 'WeaponAttack', rate: 1 });
    const { boss, check, run } = await start(t);

    await tick(90);
    assert.ok(!plays.some((path) => /\/(?:bark[1-3]|224477165|282648422|1018868649|945721783)\.wav$/.test(path)));
    assert.deepEqual([...live.values()], [boss]);
    boss.life = 27;
    await tick(1);
    assert.equal(run.phase, 1);
    boss.life = 26;
    await tick(1);
    assert.equal(run.phase, 1);
    boss.life = 25;
    await tick(1);
    assert.equal(run.phase, 1, 'the HP threshold must not interrupt the staff attack');
    await transform(boss);
    assert.equal(run.phase, 2);
    assert.equal(api['./hud.tsx'].hud.life, boss.life);
    assert.deepEqual(plays.filter((path) => path === 'audio/transition.wav'), ['audio/transition.wav']);
    assert.deepEqual([...live.values()], [boss]);
    check('Active');
});

test('Margit: idle 26/40 does not reserve; skipping over heat below half plays both cues once', async (t) => {
    const slot = { name: 'Walk', rate: 1 };
    const transform = transformClock(t, slot);
    const { boss, run } = await start(t);

    boss.onGround = true;
    boss.rotation = { yaw: 90, pitch: 0, roll: 0 };
    link.position = at(6.5);
    boss.life = 26;
    await tick(2);
    assert.ok(!actors.setAnimVar.mock.calls.some((call) => call.arguments[2] === 3_026));
    boss.life = 19;
    await transform(boss, 15);
    assert.equal(run.phase, 2);
    await tick(5);
    assert.deepEqual(plays.filter((path) => path === 'audio/transition.wav' || path === 'audio/phase2.ogg'),
        ['audio/transition.wav', 'audio/phase2.ogg']);
});

test('Margit: actual native openers answer repeated shields and face-hugging, not an evasive step', async (t) => {
    t.mock.method(Math, 'random', () => 0.99);
    let rules = [];

    host.combat = true;
    actors.pose = t.mock.fn(() => [{ name: 'L_Spear' }]);
    actors.setAnimVar = t.mock.fn(() => true);
    actors.setAnimationRules = t.mock.fn((next) => {
        rules = next;

        return true;
    });
    actors.clearAnimationRules = t.mock.fn(() => {
        rules = [];

        return true;
    });
    t.after(() => {
        reset();
        delete host.combat;
        delete actors.pose;
        delete actors.setAnimVar;
        delete actors.setAnimationRules;
        delete actors.clearAnimationRules;
    });
    const { boss } = await start(t);
    const guard = { key: link.key, type: 'Player', reaction: 'held', sourceKey: boss.key, ownerKey: boss.key };
    const slot = { name: 'WeaponTripleAttackChance', rate: 1 };

    boss.onGround = true;
    boss.rotation = { yaw: 90, pitch: 0, roll: 0 };
    t.mock.method(actors, 'animation', () => [slot]);
    link.position = at(3);
    await tick(1);
    actors.guarded.fire({ ...guard, frame: 8_117 });
    actors.guarded.fire({ ...guard, frame: 8_162 });
    actors.damaged.fire({ ...boss, sourceKind: 'player', frame: 8_220 });
    await tick(1);
    assert.ok(rules.every((rule) => !rule.replace));
    slot.name = 'Run';
    await tick(1);
    assert.equal(rules.find((rule) => rule.name === 'WeaponAttackChance')?.replace, 'Z_MargitStaff3021');
    assert.ok(rules.some((rule) => rule.replace && /Walk|Run/.test(rule.name)));
    assert.ok(!rules.some((rule) => rule.replace && /JumpAttack/.test(rule.name)));
    link.position = at(-3);
    await tick(1);
    assert.ok(rules.every((rule) => !rule.replace));
    actors.damaged.fire({ key: link.key, type: 'Player', sourceKey: boss.key, ownerKey: boss.key, frame: 8_300, amount: 6 });
    link.position = at(1);
    link.behaviour = 'BasicAttack';
    await tick(47);
    assert.equal(rules.find((rule) => rule.name === 'WeaponTripleAttack')?.replace, 'WeaponAttack');
    assert.deepEqual(actors.setAnimVar.mock.calls.at(-1).arguments, [boss.actor, 'MargitAction', 3_014]);
});

test('Margit: a single poke cannot cancel the answer to two held guards; a real hit ends the pressure', async (t) => {
    const { boss } = await start(t);
    const slot = { name: 'Walk', rate: 1 };
    const speed = t.mock.method(actors, 'setAnimRate');
    const guard = { key: link.key, type: 'Player', reaction: 'held', sourceKey: boss.key, ownerKey: boss.key };

    t.mock.method(actors, 'animation', () => [slot]);
    actors.guarded.fire({ ...guard, frame: 100 });
    actors.guarded.fire({ ...guard, frame: 100 });
    slot.name = 'WeaponAttackChance';
    await tick(1);
    assert.equal(speed.mock.callCount(), 0);
    actors.guarded.fire({ ...guard, frame: 140 });
    slot.name = 'Walk';
    actors.guarded.fire({ ...boss, sourceKind: 'player', reaction: 'held' });
    actors.damaged.fire({ ...boss, sourceKind: 'player' });
    await tick(1);
    slot.name = 'WeaponTripleAttackChance';
    await tick(1);
    assert.ok(speed.mock.calls.at(-1).arguments[2] > 1);
    slot.name = 'BigDamageBack';
    await tick(1);
    assert.ok(!rates.has(boss.actor));
    actors.damaged.fire({ key: link.key, type: 'Player', sourceKey: boss.key, ownerKey: boss.key, frame: 200, amount: 6, life: 6 });
    slot.name = 'WeaponAttackChance';
    await tick(1);
    assert.ok(!rates.has(boss.actor));
});

test('Margit: shorten spent staff and landing recovery without speeding up a leap or its hits', async (t) => {
    const { boss } = await start(t);
    const slot = { name: 'WeaponAttackChance', rate: 1 };
    const speed = t.mock.method(actors, 'setAnimRate');

    t.mock.method(actors, 'animation', () => [slot]);
    await tick(43);
    assert.ok(!rates.has(boss.actor));
    await tick(7);
    assert.ok(speed.mock.calls.at(-1)?.arguments[2] > 1);

    const staffRates = speed.mock.callCount();

    for (const name of ['JumpAttack_St', 'JumpAttack_Lp']) {
        slot.name = name;
        await tick(77);
        assert.ok(!rates.has(boss.actor));
    }

    slot.name = 'JumpAttack';
    await tick(24);
    assert.ok(!rates.has(boss.actor));
    assert.equal(speed.mock.callCount(), staffRates, 'no rate change during flight or the live landing');
    await tick(1);
    assert.equal(speed.mock.callCount(), staffRates + 1);
    assert.ok(rates.has(boss.actor) && speed.mock.calls.at(-1).arguments[2] > 1,
        'a stationary target invites pressure once the landing is spent');
    await tick(52);
    assert.equal(speed.mock.callCount(), staffRates + 1, 'do not stack the recovery rate');

    slot.name = 'NoGuardWait';
    await tick(3);
    assert.ok(rates.has(boss.actor));
    slot.name = 'Turn';
    await tick(1);
    assert.ok(!rates.has(boss.actor));
});

test('Margit: phase two shortens staff recovery and releases its rate before the hammer', async (t) => {
    const slot = { name: 'Walk', rate: 1 };
    const transform = transformClock(t, slot);
    const { boss } = await start(t);
    const speed = t.mock.method(actors, 'setAnimRate');

    boss.life = 24;
    await transform(boss);
    slot.name = 'WeaponAttackChance';
    await tick(1);
    const attack = speed.mock.calls.at(-1).arguments[2];

    assert.ok(attack > 1);
    await tick(49);
    assert.ok(speed.mock.calls.at(-1).arguments[2] > attack);
    slot.name = 'Z_MargitHammer3026';
    await tick(1);
    assert.ok(!rates.has(boss.actor));
});

/**
 * Filter playback history to weapon sound effects.
 *
 * @returns {string[]} Played effect paths in order.
 */
const effects = () => plays.filter((p) => p.startsWith('audio/sfx/'));

test('staff cues follow active command progress, not elapsed time or generic contact', async (t) => {
    const { boss } = await start(t);
    const slot = { name: 'WeaponTripleAttackChance', rate: 1 };

    t.mock.method(actors, 'animation', () => [slot]);

    // B1 plus B2 up to, but not including, its swing.
    await tick(77);
    actors.guarded.fire(boss);
    actors.damaged.fire(boss);
    slot.rate = 0;
    await tick(10);
    assert.deepEqual(effects(), []);
    slot.rate = 1;
    await tick(1);
    assert.match(effects()[0], /\/(942308602|611883669)\.wav$/);
    await tick(105);
    assert.equal(effects().length, 1);
    await tick(1);
    assert.ok(effects().includes('audio/sfx/807534563.wav'));
    assert.equal(effects().length, 3);
    slot.name = 'GuardShock';
    // Interrupted before the E1 impacts.
    await tick(12);
    assert.equal(effects().length, 3);
    slot.name = 'JumpAttack_Lp';
    await tick(8);
    assert.equal(effects().length, 3);
    slot.name = 'JumpAttack';
    await tick(5);
    assert.match(effects()[3], /\/(184450458|866125569)\.wav$/);
    assert.equal(effects().length, 4);
    await tick(1);
    assert.match(effects()[4], /\/(784028008|393390108)\.wav$/);
    assert.match(effects()[5], /\/(73208393|994829532)\.wav$/);
    assert.match(effects()[6], /\/(296583547|311076231)\.wav$/);
    slot.name = 'Stun_St';
    await tick(3);
    slot.name = 'Stun_Lp';
    await tick(4);
    assert.match(effects()[7], /\/(224477165|282648422|1018868649|945721783)\.wav$/);
    assert.equal(effects().length, 8);
});

test('Margit: a blocked summon identifies enemies, mounting and unsafe ground separately', async (t) => {
    const { hud } = api['./hud.tsx'];
    const enemy = roamingTektite(t);

    reset();
    host.map = 'HyruleField_Adult';
    link.position = p;
    enemy.file = 'Enemy_Stalfos';
    enemy.position = at(12);
    live.set(enemy.key, enemy);
    await tick(3);
    assert.match(hud.hint, /enemies/i);
    live.delete(enemy.key);
    field.onFoot = false;
    await tick(1);
    assert.match(hud.hint, /dismount/i);
    field.onFoot = true;
    host.obstructions = [{ kind: 'object', actorKey: null, position: center }];
    await invite();
    assert.match(hud.title, /blocked/i);
    assert.deepEqual(plays, []);
});

test('Margit: the popover covers the entire summon disk, with clear space even at its centre', async () => {
    const { hud } = api['./hud.tsx'];

    for (const spot of [center, { ...center, z: center.z - 14 }, { ...center, z: center.z + 13 }]) {
        reset();
        host.map = 'HyruleField_Adult';
        link.position = at(16.01);
        await tick(5);
        assert.equal(hud.title, '');
        link.position = spot;
        await tick(5);
        assert.match(hud.hint, /Hold ZL/);
        assert.equal(shapes.size, 0, 'no misleading seal at the old entry point');
        host.zl = true;
        await tick(60);
        const [opponent] = live.values();

        assert.ok(opponent);
        assert.ok(Math.hypot(opponent.position.x - spot.x, opponent.position.z - spot.z) >= 8);
        assert.deepEqual(link.position, spot);
    }

    reset();
});

test('Margit: the summon zone requires fresh uninterrupted ZL on a safe adult field', async () => {
    reset();
    host.map = 'HyruleField_Adult';
    link.position = p;
    host.zl = true;
    await tick(65);
    assert.match(api['./hud.tsx'].hud.hint, /Release ZL/);
    assert.deepEqual(plays, []);

    for (const [obj, prop, bad] of [
        [host, 'age', 'child'], [host, 'connected', false], [host, 'target', {}],
        [link, 'velocity', null], [link, 'velocity', { x: 0.11, y: 0, z: 0 }], [link, 'onGround', false],
        [link, 'position', at(16.01)], [link, 'position', { ...p, y: p.y + 8 }],
        [field, 'singlePlayer', false], [field, 'onFoot', false], [field, 'eventsIdle', false],
        [host, 'mode', 'paused'],
    ]) {
        host.zl = false;
        await tick(5);
        host.zl = true;
        await tick(25);
        const prev = obj[prop];

        obj[prop] = bad;
        await tick(1);
        obj[prop] = prev;
        await tick(60);
        assert.deepEqual(plays, [], prop);
    }

    host.zl = false;
    await tick(2);
    host.zl = true;
    await tick(47);
    assert.deepEqual(plays, []);
    await tick(8);
    assert.deepEqual(plays, ['audio/intro.wav', 'audio/phase1.ogg']);
    assert.equal(live.size, 1);
});

test('Margit: distant active hunt, nearby enemy and uncertain collision each refuse entry', async () => {
    reset();
    host.map = 'HyruleField_Adult';

    for (const [file, position] of [['Enemy_Poe_Big', at(100)], ['Enemy_Tektite_Blue', { ...at(25.9), y: 151 }]]) {
        live.set('other', { key: 'other', file, position });
        await invite();
        assert.deepEqual(plays, []);
        assert.ok(live.delete('other'));
    }

    for (const hits of [null, [{ position: center }]]) {
        host.obstructions = hits;
        await invite();
        assert.deepEqual(plays, []);
        await tick(190);
    }

    assert.deepEqual(writes, []);
});

/**
 * Create a wandering Tektite and hook its animation for this test.
 *
 * @param {import("node:test").TestContext} t - Scoped mocks and cleanup hooks.
 * @returns {object} Mutable roaming enemy snapshot.
 */
function roamingTektite(t) {
    const enemy = {
        key: '158.5', file: 'Enemy_Tektite_Blue', actor: {}, target: null, behaviour: 'Wander',
        position: { x: -83.632_3, y: 146.608_2, z: 48.896_1 }, velocity: { x: 0, y: 0, z: 0 }, animation: 'Wait',
    };
    const animation = actors.animation;

    t.mock.method(actors, 'animation', (a) => a === enemy.actor ? [{ name: enemy.animation }] : animation(a));
    t.after(() => {
        reset();
        live.delete(enemy.key);
        delete host.noTargets;
    });

    return enemy;
}

test('Margit: a challenge clears roaming Tektites before entry and intercepts later arrivals outside the reserve', async (t) => {
    reset();
    host.map = 'HyruleField_Adult';
    link.position = p;
    const enemy = roamingTektite(t);
    const approaching = { ...enemy, actor: {}, key: '56.1', position: at(31) };
    const distant = { ...enemy, actor: {}, key: 'far', position: at(45) };
    const unrelated = { ...enemy, actor: {}, key: 'other', file: 'Enemy_Tektite_Blue_Dictionary', position: at(27) };
    const pending = new Set();

    t.mock.method(actors, 'despawn', (actor, options) => {
        assert.equal(options, undefined, 'leave native respawn flags untouched');

        if (actor === enemy.actor && enemy.behaviour === 'ModelOnlyLOD') {
            return true;
        }

        pending.add(actor);

        return true;
    });

    for (const a of [enemy, approaching, distant, unrelated]) {
        live.set(a.key, a);
        t.after(() => live.delete(a.key));
    }

    await tick(60);
    assert.equal(pending.size, 0, 'walking into the invitation is not a summon');
    host.zl = true;
    // ModelOnlyLOD can acknowledge the request without deleting the actor. It later wakes and targets Link.
    enemy.behaviour = 'ModelOnlyLOD';
    await tick(17);
    assert.equal(pending.size, 0);
    enemy.behaviour = 'Wander';
    await tick(1);
    assert.equal(pending.size, 1);
    assert.ok(pending.has(enemy.actor));
    live.delete(enemy.key);
    pending.clear();
    await tick(65);
    const boss = actors.list({ file: 'Enemy_M2611da7a_MargitFight' })[0];

    assert.ok(boss);
    boss.position = at(18);
    approaching.position = at(28);
    approaching.velocity = { x: -9, y: -3, z: 0 };
    await tick(1);
    assert.equal(pending.size, 1);
    assert.ok(pending.has(approaching.actor));
    live.delete(approaching.key);
    pending.clear();
    await tick(90);
    assert.equal(live.get(boss.key), boss);
    actors.died.fire(boss);
    await tick(1);
    assert.equal(data.get('margit.cleared'), true);
    assert.equal(pending.size, 0);
});

test('Margit: the player can clear a resident Tektite before a fresh summon, but not by arriving with ZL held', async (t) => {
    reset();
    host.map = 'HyruleField_Adult';
    link.position = p;
    const enemy = roamingTektite(t);
    const clear = t.mock.method(actors, 'despawn', () => true);

    enemy.position = at(12);
    live.set(enemy.key, enemy);
    host.zl = true;
    await tick(60);
    assert.equal(clear.mock.callCount(), 0);
    host.zl = false;
    await tick(1);
    host.zl = true;
    await tick(1);
    assert.equal(clear.mock.callCount(), 1);
    live.delete(enemy.key);
    await tick(60);
    assert.deepEqual(plays, []);
    await challenge();
});

test('Margit: a queued native deletion never suppresses a real intrusion', async (t) => {
    const { check } = await start(t);
    const enemy = roamingTektite(t);

    t.mock.method(actors, 'despawn', () => true);
    enemy.position = at(25.56);
    live.set(enemy.key, enemy);
    await tick(1);
    check('Available');
});

test('Margit: distant wildlife in both reserve scans permits a fresh challenge, not an automatic restart', async (t) => {
    reset();
    host.map = 'HyruleField_Adult';
    const enemy = roamingTektite(t);

    live.set(enemy.key, enemy);
    host.obstructions = [{ actorKey: enemy.key, kind: 'character', position: enemy.position }];
    await invite();
    game.update.fire({ dt: 25 });
    await tick(8);
    const boss = [...live.values()].find((a) => a.key !== enemy.key);

    assert.ok(boss);
    enemy.target = link;
    await tick(1);
    assert.deepEqual([...live.values()], [enemy]);
    enemy.target = null;
    await tick(300);
    assert.deepEqual([...live.values()], [enemy]);
    assert.deepEqual(writes, ['margit.intro']);
});

test('Margit: an untargeted Tektite landing in the reserve cannot interrupt a guard or cancel the win', async (t) => {
    const { boss, check } = await start(t);
    const enemy = roamingTektite(t);

    // Live 7.149: the hop ended at 25.92 m. Its airborne velocity did not continue after landing.
    boss.position = { x: -95.110_8, y: 145.747_2, z: 59.693 };
    link.position = { x: -92.110_3, y: 145.680_4, z: 62.190_5 };
    enemy.position = { x: -82.92, y: 146.8, z: 48.995 };
    enemy.velocity = { x: -2.15, y: -6.7, z: 1.17 };
    enemy.behaviour = 'Jump';
    enemy.animation = 'Jump_Lp';
    live.set(enemy.key, enemy);
    await tick(1);
    check('Active');
    enemy.position = { x: -82.993_1, y: 146.608_3, z: 49.043_4 };
    enemy.velocity = { x: 0, y: 0, z: 0 };
    enemy.behaviour = null;
    enemy.animation = null;
    await tick(60);
    check('Active');
    actors.died.fire(boss);
    await tick(1);
    check('BossDefeated', [win], true);
    assert.equal(live.get(enemy.key), enemy);
});

test('Margit: a parked outer Tektite needs no animation name in either pre-spawn scan', async (t) => {
    reset();
    host.map = 'HyruleField_Adult';
    const enemy = roamingTektite(t);

    enemy.behaviour = null;
    enemy.animation = null;
    live.set(enemy.key, enemy);
    host.obstructions = [{ actorKey: enemy.key, kind: 'character', position: enemy.position }];
    await invite();
    game.update.fire({ dt: 25 });
    await tick(8);
    assert.equal(api['./hud.tsx'].hud.life, 40);
    assert.equal(live.get(enemy.key), enemy);
});

test('Margit: a parked ModelOnlyLOD Tektite with an anonymous body clears all three site checks', async (t) => {
    reset();
    host.map = 'HyruleField_Adult';
    const enemy = roamingTektite(t);

    enemy.behaviour = 'ModelOnlyLOD';
    enemy.position = { x: -83.004_2, y: 146.610_7, z: 48.983_7 };
    live.set(enemy.key, enemy);
    const hit = { actorKey: null, kind: 'character', position: { x: -83.029_2, y: 146.900_5, z: 49.321_1 } };

    /**
     * Keep each anonymous body unless the native query excludes its owner.
     *
     * @param {object} options - Query layers and exclusion.
     * @param {string} options.ignore - Excluded actor.
     * @returns {object[]} Remaining contacts.
     */
    host.obstructions = ({ ignore }) => {
        const hits = ignore === enemy.key ? [] : [hit];
        const boss = [...live.values()].find((a) => a !== enemy);

        if (boss && ignore !== boss.key) {
            hits.push({ actorKey: null, kind: 'character', position: boss.position });
        }

        return hits;
    };

    await invite();
    assert.deepEqual(plays, ['audio/intro.wav', 'audio/phase1.ogg']);
    game.update.fire({ dt: 25 });
    await tick(8);
    assert.deepEqual(plays, ['audio/intro.wav', 'audio/phase1.ogg']);
    assert.equal(live.get(enemy.key), enemy);
});

test('Margit: an anonymous reserve contact keeps the nearby Blue Tektite warning and refuses the summon', async (t) => {
    reset();
    host.map = 'HyruleField_Adult';
    const enemy = roamingTektite(t);

    // The root lies outside the reserve, but its collision body reaches inside.
    enemy.behaviour = 'ModelOnlyLOD';
    enemy.position = { x: -82.402_3, y: 146.609_5, z: 48.874_4 };
    live.set(enemy.key, enemy);
    host.obstructions = [{ actorKey: null, kind: 'character', position: { x: -82.380_8, y: 146.886, z: 49.217_9 } }];
    await invite({ x: -82.452_9, y: 145.855_3, z: 62.059_9 });
    assert.match(api['./hud.tsx'].hud.title, /move away from the blue tektite/i);
    assert.deepEqual([...live.values()], [enemy]);
    assert.deepEqual(plays, []);
});

test('Margit: a proven outer Tektite contact permits a stationary rematch even when its root is beyond the reserve', async (t) => {
    const enemy = roamingTektite(t);

    enemy.key = '96.1';
    enemy.behaviour = 'Wait';
    enemy.position = { x: -83.177_4, y: 146.618_6, z: 48.812_3 };
    const contact = { actorKey: null, kind: 'character', position: { x: -83.220_7, y: 146.987_2, z: 49.302_1 } };
    const paired = { ...contact, position: { x: -83.220_7, y: 146.985_5, z: 49.301_5 } };

    for (const point of [{ x: -84.086_4, y: 145.824_4, z: 65.048 }, { x: -74.664_5, y: 146.404_5, z: 73.871_8 }]) {
        reset();
        host.map = 'HyruleField_Adult';

        for (const key of keys) {
            data.set(key, true);
        }

        live.set(enemy.key, enemy);
        host.obstructions = t.mock.fn(({ ignore, objects }) => {
            const hits = ignore === enemy.key ? [] : [objects ? contact : paired];
            const [boss] = actors.list({ file: 'Enemy_M2611da7a_MargitFight' });

            if (boss && ignore !== boss.key) {
                hits.push({ ...contact, actorKey: boss.key, position: boss.position });
            }

            return hits;
        });
        await invite(point);
        game.update.fire({ dt: 25 });
        await tick(8);
        assert.equal(actors.list({ file: 'Enemy_M2611da7a_MargitFight' }).length, 1);
        assert.equal(api['./hud.tsx'].hud.life, 40);
        assert.deepEqual(link.position, point);
        assert.equal(live.get(enemy.key), enemy);
    }
});

test('Margit: a live boss or solid object still blocks a rematch at the same invitation point', async (t) => {
    const existing = { key: 'existing', file: 'Enemy_M2611da7a_MargitFight', position: center, life: 40 };
    const spawn = t.mock.method(actors, 'spawn');

    t.after(() => live.delete(existing.key));

    for (const occupied of [true, false]) {
        reset();
        host.map = 'HyruleField_Adult';

        for (const key of keys) {
            data.set(key, true);
        }

        if (occupied) {
            live.set(existing.key, existing);
        } else {
            live.delete(existing.key);
            host.obstructions = [{ kind: 'object', actorKey: null, position: center }];
        }

        await invite({ x: -84.086_4, y: 145.824_4, z: 65.048 });
        assert.equal(spawn.mock.callCount(), 0);
        assert.deepEqual(plays, []);
        assert.deepEqual(writes, []);
    }
});

test('Margit: an unproven anonymous contact still blocks beside a safe Tektite', async (t) => {
    const enemy = roamingTektite(t);
    const hit = { actorKey: null, kind: 'character', position: enemy.position };

    live.set(enemy.key, enemy);
    const other = { ...hit, position: at(-25) };

    for (const [before, after] of [
        [[hit], [hit]], [[hit], null], [[hit, other], [other]], [[other], []], [[hit, hit], []],
        [Array.from({ length: 16 }).fill(hit), []], [[hit], Array.from({ length: 16 }).fill(other)],
    ]) {
        reset();
        host.map = 'HyruleField_Adult';

        /**
         * Return the original contact, then the paired character-only probes.
         *
         * @param {object} options - Probe options.
         * @returns {object[]|null} Anonymous contacts or an incomplete scan.
         */
        host.obstructions = (options) => {
            if (options.objects) {
                return [hit];
            }

            return options.ignore === enemy.key ? after : before;
        };

        await invite();
        assert.deepEqual(plays, []);
        assert.deepEqual(writes, []);
    }
});

test('Margit: an uninvolved outer hop survives; a projected crossing cancels before contact', async (t) => {
    const { boss, check } = await start(t);
    const enemy = roamingTektite(t);

    boss.position = { x: -79.030_3, y: 146.432_3, z: 85.350_8 };
    link.position = { x: -82.326_5, y: 147.465_5, z: 89.904_6 };
    live.set(enemy.key, enemy);
    enemy.animation = 'JumpSmall';
    enemy.velocity.z = 3;
    await tick(1);
    check('Active');
    enemy.velocity.z = 0;
    enemy.animation = 'Wait';
    await tick(300);
    check('Active');
    enemy.velocity.z = 9;
    await tick(1);
    check('Available');
    assert.equal(live.get(enemy.key), enemy);
});

test('Margit: wildlife cannot occupy either fighter\'s approach, even without a target', async (t) => {
    const { boss, check } = await start(t);
    const enemy = roamingTektite(t);

    live.set(enemy.key, enemy);
    boss.position = { ...center, z: 64 };
    boss.velocity = { x: 0, y: 0, z: -4 };
    await tick(1);
    check('Available');
    assert.equal(live.get(enemy.key), enemy);
});

test('Margit: an adult carrying the Ocarina of Time may summon, but loose items still block', async (t) => {
    reset();
    host.map = 'HyruleField_Adult';
    const carried = { ...p, x: p.x + 0.15, y: p.y + 0.85 };
    const shoulder = { ...p, x: p.x + 0.12, y: p.y + 1.43, z: p.z + 0.21 };
    const gear = [
        { key: '166.1', file: 'Weapon_Sword_Master', position: shoulder, rotation: wornRotation },
        { key: '170.1', file: 'Weapon_Sheath_070', position: shoulder, rotation: wornRotation },
        { key: '215.1', file: 'Item_Ocarina_Time', position: carried, rotation: wornRotation },
        { key: '230.1', file: 'Item_Ocarina_Time_Holder', position: carried, rotation: wornRotation },
    ];
    const item = { key: 'loose', file: 'Item_Arrow_Normal', position: carried };
    const equipped = new Map([['PlayerStatus.EquipWeapon', gear[0].file], ['PlayerStatus.EquipOcarina', gear[2].file]]);

    game.flags = { text: equipped.get.bind(equipped) };

    live.set(item.key, item);
    t.after(() => {
        delete game.flags;
        live.delete(item.key);

        for (const actor of gear) {
            live.delete(actor.key);
        }

        reset();
    });
    await invite();
    assert.match(api['./hud.tsx'].hud.hint, /loose items/i);

    for (const { file, position } of gear.slice(1)) {
        item.file = file;
        item.position = { ...at(10), y: position.y };
        await invite();
        assert.match(api['./hud.tsx'].hud.hint, /loose items/i);
        item.position = p;
        await invite();
        assert.match(api['./hud.tsx'].hud.hint, /loose items/i);
    }

    live.delete(item.key);

    for (const actor of gear) {
        live.set(actor.key, actor);
        host.obstructions.push({ kind: 'object', actorKey: actor.key, position: actor.position });
    }

    await invite();
    assert.equal(actors.list({ file: 'Enemy_M2611da7a_MargitFight' }).length, 1);
});

test('Margit: foreign, engaged, unidentified and inner actors always block; report one reason per blocker', async (t) => {
    const enemy = roamingTektite(t);
    const info = t.mock.method(api['longshot/log'].default, 'info');

    live.set(enemy.key, enemy);

    for (const bad of [
        { file: 'Npc_Guide' }, { file: 'Weapon_Arrow_Normal' }, { file: 'Enemy_Tektite_Blue_Dictionary' },
        { file: 'Enemy_Skulltula_Gold' }, { file: '' }, { target: {} }, { behaviour: 'Attack' },
        { animation: 'Attack' }, { velocity: null }, { position: at(22) }, { position: at(25.9) },
    ]) {
        reset();
        host.map = 'HyruleField_Adult';
        const saved = { ...enemy };

        Object.assign(enemy, bad);
        await invite();
        assert.deepEqual(plays, []);
        Object.assign(enemy, saved);
    }

    host.noTargets = true;
    await invite();
    assert.deepEqual(plays, []);
    const messages = info.mock.calls.map((c) => c.arguments.join(' '));

    assert.equal(messages.filter((m) => m.includes('Npc_Guide') && m.includes('158.5')
        && m.includes('25.90') && m.includes('reserve')).length, 1);
});

test('Margit: wildlife cannot excuse a blocked capsule, inner hit, terrain or incomplete overlap', async (t) => {
    const enemy = roamingTektite(t);

    live.set(enemy.key, enemy);
    const hit = { kind: 'character', actorKey: enemy.key, position: enemy.position };

    for (const [spawnHits, obstructions] of [
        [[hit], []], [[], [{ ...hit, position: at(22) }]], [[], [{ ...hit, kind: 'water' }]],
        [[], [{ ...hit, actorKey: 'other' }]], [[], Array.from({ length: 16 }).fill(hit)], [[], null],
    ]) {
        reset();
        host.map = 'HyruleField_Adult';
        Object.assign(host, { spawnHits, obstructions });
        await invite();
        assert.deepEqual(plays, []);
        assert.deepEqual(writes, []);
    }
});

test('Margit: leaving during a pending summon retires only its late return', async () => {
    reset();
    host.map = 'HyruleField_Adult';
    let release;

    host.pending = new Promise((resolve) => {
        release = resolve;
    });
    await invite();
    game.update.fire({ dt: 25 });
    await tick(10);
    assert.deepEqual(plays, []);
    link.position = at(margitRadius + 1);
    await tick(1);
    release();
    await tick(6);
    assert.equal(live.size, 0);
    assert.deepEqual(plays, []);
});

test('Margit: unrelated field actors cannot start or finish combat on a hunt', async (t) => {
    const { boss, check } = await start(t, true);

    live.set('other', { key: 'other', file: 'Enemy_Poe_Big', position: at(85) });
    actors.died.fire(boss);
    await tick(1);
    check('Completed');
    assert.ok(live.delete('other'));
});

for (const outcome of ['death', 'victory']) {
    test(`Margit: ${outcome} voice outlasts despawn, departure and revival`, async (t) => {
        const { boss, check } = await start(t);
        const won = outcome === 'death';
        const cue = won ? win : loss;

        host.playing = cue;

        if (won) {
            actors.died.fire(boss);
        } else {
            link.life = 0;
        }

        await tick(1);
        live.delete(boss.key);
        link.position = at(42);
        link.life = 12;
        await tick(250);
        check(won ? 'BossDefeated' : 'PlayerDefeated', [cue], won);
        host.playing = null;
        await tick(1);
        check(won ? 'Completed' : 'Available', [cue], won);
    });
}

test('Margit: first clear survives a refused rematch write without claiming a full save', async (t) => {
    const { boss } = await start(t);
    const set = save.set;

    t.mock.method(save, 'set', (key, value) => {
        if (key === 'margit.rematch') {
            throw new QuotaError();
        }

        set(key, value);
    });
    actors.died.fire(boss);
    await tick(1);
    assert.deepEqual(writes, ['margit.intro', 'margit.cleared']);
    assert.match(api['./hud.tsx'].hud.hint, /not saved/i);
    assert.equal(plays.filter((path) => path === win).length, 1);
    await tick(125);
    assert.equal(api['./hud.tsx'].hud.title, 'Margit defeated');
    assert.match(api['./hud.tsx'].hud.hint, /not saved/i);
});

test('Margit: a stuck Appear times out in playable time and a fresh summon works without reloading', async (t) => {
    reset();
    host.map = 'HyruleField_Adult';
    host.playing = 'audio/intro.wav';
    const stuck = t.mock.method(actors, 'animation', () => [{ name: 'Appear' }]);

    await invite();
    const [first] = live.values();

    assert.ok(first && shapes.size > 0);
    host.mode = 'paused';
    game.update.fire({ dt: 30 });
    host.mode = 'play';
    game.update.fire({ dt: 3 });
    assert.ok(live.has(first.key));
    game.update.fire({ dt: 4 });
    assert.equal(live.size, 0);
    assert.equal(shapes.size, 0);
    assert.equal(host.playing, null);
    assert.deepEqual(writes, []);
    stuck.mock.restore();
    game.update.fire({ dt: 4 });
    await tick(60);
    assert.equal(live.size, 0, 'held ZL must not restart the encounter');
    const next = await challenge();

    assert.notEqual(next.key, first.key);
    assert.equal(plays.at(-1), 'audio/phase1.ogg');
});

test('Margit: a win after phase two interrupts the first intro does not unlock skipping it', async (t) => {
    const transform = transformClock(t, { name: 'Walk', rate: 1 });

    reset();
    host.map = 'HyruleField_Adult';
    host.playing = 'audio/intro.wav';
    await invite();
    game.update.fire({ dt: 2 });
    const [boss] = live.values();

    boss.life = 24;
    await transform(boss);
    assert.equal(host.playing, null);
    assert.equal(plays.at(-1), 'audio/phase2.ogg');
    actors.died.fire(boss);
    await tick(1);
    game.update.fire({ dt: 5 });
    assert.deepEqual(writes, ['margit.cleared', 'margit.rematch']);

    host.playing = 'audio/intro.wav';
    await invite();
    host.zl = false;
    await tick(1);
    host.zl = true;
    await tick(1);
    assert.equal(host.playing, 'audio/intro.wav');
    game.update.fire({ dt: 25 });
    assert.ok(!data.has('margit.intro'));
    host.playing = null;
    await tick(1);
    assert.deepEqual(writes, ['margit.cleared', 'margit.rematch', 'margit.intro']);
});

test('Margit: a fresh ZL press skips a seen full introduction, not the initial challenge hold', async () => {
    reset();
    host.map = 'HyruleField_Adult';
    data.set('margit.intro', true);
    await invite();
    link.position = at(8);
    host.playing = 'audio/intro.wav';
    await tick(15);
    assert.deepEqual(plays, ['audio/intro.wav', 'audio/phase1.ogg']);
    assert.equal(live.size, 1);
    host.zl = false;
    await tick(1);
    host.zl = true;
    await tick(1);
    assert.equal(host.playing, null);
    assert.deepEqual(plays, ['audio/intro.wav', 'audio/phase1.ogg']);
    await tick(60);
    assert.deepEqual(plays, ['audio/intro.wav', 'audio/phase1.ogg']);
    assert.equal(live.size, 1);
    assert.deepEqual(writes, []);
});

test('Margit: Appear starts with the first words, then combat runs while the introduction continues', async (t) => {
    reset();
    host.map = 'HyruleField_Adult';
    host.playing = 'audio/intro.wav';
    const hold = t.mock.method(actors, 'freeze');
    let name = 'Appear';

    t.mock.method(actors, 'animation', () => [{ name }]);

    await invite();
    assert.deepEqual(plays, ['audio/intro.wav', 'audio/phase1.ogg']);
    const [appearing] = live.values();

    assert.ok(appearing);
    await tick(40);
    assert.deepEqual(plays, ['audio/intro.wav', 'audio/phase1.ogg']);
    name = 'Walk';
    await tick(25);
    assert.equal(api['./hud.tsx'].hud.life, 40);
    assert.equal(hold.mock.callCount(), 0);
    assert.deepEqual(plays, ['audio/intro.wav', 'audio/phase1.ogg']);
    host.zl = false;
    await tick(1);
    host.zl = true;
    game.update.fire({ dt: 23 });
    await tick(6);
    assert.equal(live.size, 1);
    assert.equal(live.get(appearing.key), appearing);

    game.update.fire({ dt: 2 });
    await tick(3);
    assert.equal(host.playing, 'audio/intro.wav');
    assert.deepEqual(writes, []);
    host.playing = null;
    await tick(3);
    assert.deepEqual([...live.values()], [appearing]);
    assert.equal(hold.mock.callCount(), 0);
    assert.deepEqual(plays, ['audio/intro.wav', 'audio/phase1.ogg']);
    assert.deepEqual(writes, ['margit.intro']);
});

test('Margit: a lock-on press in combat never cuts off rematch dialogue', async (t) => {
    reset();
    host.map = 'HyruleField_Adult';
    data.set('margit.intro', true);
    host.playing = 'audio/intro.wav';
    let name = 'Appear';
    const hold = t.mock.method(actors, 'freeze');

    t.mock.method(actors, 'animation', () => [{ name }]);
    await invite();
    game.update.fire({ dt: 1 });
    await tick(5);
    const [appearing] = live.values();

    assert.equal(hold.mock.callCount(), 0);
    name = 'Wait';
    host.zl = false;
    await tick(2);
    assert.equal(api['./hud.tsx'].hud.life, 40);
    host.zl = true;
    await tick(4);
    assert.equal(hold.mock.callCount(), 0);
    assert.equal(host.playing, 'audio/intro.wav');
    assert.deepEqual([...live.values()], [appearing]);
    assert.deepEqual(plays, ['audio/intro.wav', 'audio/phase1.ogg']);
    assert.deepEqual(writes, []);
});

test('Margit: the fog closes during appearance, but leaving the map releases it without saving the line', async () => {
    reset();
    host.map = 'HyruleField_Adult';
    host.playing = 'audio/intro.wav';
    await invite();
    link.position = at(margitRadius + 1);
    await tick(1);
    assert.ok(link.position.x < center.x + margitRadius);
    assert.equal(live.size, 1);
    host.map = 'Kakariko';
    await tick(2);
    assert.equal(live.size, 0);
    assert.equal(host.playing, null);
    assert.deepEqual(writes, []);
});

test('Margit: skipping defeat needs a new press and preserves completion before the next rematch', async (t) => {
    const { boss, check } = await start(t);

    host.playing = win;
    t.mock.method(actors, 'animation', () => [{ name: 'Die', rate: 1 }]);
    actors.died.fire(boss);
    await tick(3);
    check('BossDefeated', [win], true);
    assert.ok(rates.has(boss.actor));
    assert.equal(host.playing, win);
    assert.deepEqual(writes, keys);
    host.zl = false;
    await tick(1);
    host.zl = true;
    await tick(5);
    check('Completed', [win], true);
    assert.equal(host.playing, null);
    assert.equal(live.size, 0);
    assert.ok(!rates.has(boss.actor));
    await invite();
    assert.deepEqual(plays.slice(-2), ['audio/intro.wav', 'audio/phase1.ogg']);
    assert.deepEqual(writes, keys);
});

test('Margit: withdrawal mid-intro leaves it unseen; a player inside a pending spawn cancels before speech', async () => {
    reset();
    host.map = 'HyruleField_Adult';
    await invite();
    link.position = at(margitReserve + 0.01);
    await tick(1);
    assert.deepEqual(writes, []);
    let release;

    host.pending = new Promise((resolve) => {
        release = resolve;
    });
    await invite();
    link.position = center;
    release();
    game.update.fire({ dt: 25 });
    await tick(6);
    assert.deepEqual(plays, ['audio/intro.wav', 'audio/phase1.ogg']);
    assert.equal(live.size, 0);
});

test('Margit: invalid native clone or new collision before activation cannot enter combat', async (t) => {
    const spawn = actors.spawn;

    for (const bad of [{ file: 'Enemy_Stalfos' }, { life: null }, { maxLife: 23 }, { life: 0 }, null]) {
        reset();
        host.map = 'HyruleField_Adult';
        const mock = t.mock.method(actors, 'spawn', async (options) => {
            const k = await spawn(options);

            if (bad) {
                Object.assign(live.get(k), bad);
            } else {
                host.obstructions = [{ position: at(margitReserve - 0.1) }];
            }

            return k;
        });

        await invite();
        game.update.fire({ dt: 25 });
        await tick(8);
        assert.equal(mock.mock.callCount(), 1);
        assert.equal(live.size, 0);
        assert.deepEqual(plays, []);
        assert.deepEqual(writes, []);
        mock.mock.restore();
    }
});

test('Margit: a stale safety query cannot cross a slot load or accept a held button', async () => {
    reset();
    host.map = 'HyruleField_Adult';
    let release;
    const delayed = new Promise((resolve) => {
        release = resolve;
    });

    host.obstructions = delayed;
    await invite();
    save.loaded.fire();
    host.obstructions = [];
    release([]);
    await tick(90);
    assert.equal(live.size, 0);
    assert.deepEqual(plays, []);
    assert.deepEqual(writes, []);
});

test('Margit: the spawn capsule must be clear even when Link\'s origin is outside it', async () => {
    reset();
    host.map = 'HyruleField_Adult';
    let release;

    host.pending = new Promise((resolve) => {
        release = resolve;
    });
    await invite();
    link.position = at(2);
    host.spawnHits = [{ kind: 'player', position: at(1.65) }];
    release();
    game.update.fire({ dt: 25 });
    await tick(6);
    assert.deepEqual(plays, []);
    assert.equal(live.size, 0);
});
