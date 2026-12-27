/* Run the actual entry and event handlers with a deterministic host.
   Longshot 4.2's headless test runner cannot inject player.actor().behaviour
   or the ground ray used by the summon. This test does not simulate physics. */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
    host, loadEntry, p, game, actors, api, link, live, shapes, caps, rates, data, save, writes, plays,
    reset, enter, tick, NewerDataError, QuotaError,
} from './entry-host.mjs';

await loadEntry('../encounter/src/main.ts');

test('clear, duplicate death, slot reload, deliberate rematch, active cast cleanup and loss', async () => {
    reset();
    data.set('other', 42);
    await enter();
    assert.equal(live.size, 1);
    const first = [...live.values()][0];

    first.life = 12;
    await tick(5);
    actors.died.fire(first);
    actors.died.fire(first);
    await tick(470);
    assert.equal(live.size, 0);
    assert.equal(data.get('watch.cleared'), true);
    assert.equal(data.get('watch.intro'), true);
    assert.equal(plays.filter((x) => x === 'art/clear.wav').length, 1);
    assert.equal(plays.filter((x) => x === 'art/break.wav').length, 1);
    save.loaded.fire();
    await tick(250);
    assert.equal(live.size, 0);
    await enter();
    assert.equal(live.size, 1);
    assert.equal(plays.filter((x) => x === 'art/summon.wav').length, 2);
    assert.ok(!live.has(first.key));
    await tick(88);
    assert.equal(live.size, 2);
    link.life = 0;
    await tick(4);
    assert.equal(live.size, 0);
    assert.equal(data.get('watch.cleared'), true);
    assert.equal(data.get('other'), 42);
});
test('refused summon and late completion after map change both leave an empty field', async () => {
    reset();
    host.refuse = true;
    await enter();
    assert.equal(live.size, 0);
    reset();
    let resolve;

    host.pending = new Promise((r) => {
        resolve = r;
    });
    await enter();
    game.mapLoading.fire();
    resolve();
    await tick(5);
    assert.equal(live.size, 0);
    assert.ok(!data.has('watch.cleared'));
});
test('interrupting the first intro never unlocks skip or spawns the boss', async () => {
    reset();
    await tick(2);
    link.behaviour = 'LockOnWait';
    await tick(115);
    assert.equal(plays.length, 1);
    link.position = { ...p, x: p.x + 20 };
    await tick(180);
    assert.equal(live.size, 0);
    assert.ok(!data.has('watch.intro'));
});
test('only the summoned guard takes counter damage and a real hit consumes the window', async () => {
    reset();
    const scores = [];
    const oldAnimation = actors.animation;

    /**
     * Record a counter-damage request.
     *
     * @param {object} actor - Target actor.
     * @param {number} amount - Requested damage.
     * @param {object} source - Actor credited with the hit.
     * @returns {boolean} True to accept the request.
     */
    actors.damage = (actor, amount, source) => {
        scores.push([actor, amount, source]);

        return true;
    };

    link.actor = {};

    try {
        await enter();
        const foe = [...live.values()][0];
        const strike = { ...foe, sourceKind: 'player', sourceType: 'Weapon_Sword_Kokiri' };

        /**
         * Expose the first counter opening.
         *
         * @returns {object[]} Repel animation slot.
         */
        actors.animation = () => [{ name: 'Repel' }];
        await tick(1);
        actors.guarded.fire({ ...strike, key: 'unrelated' });
        actors.guarded.fire({ ...strike, sourceType: 'Weapon_Bow' });
        assert.equal(scores.length, 0);
        actors.guarded.fire(strike);
        actors.guarded.fire(strike);
        assert.deepEqual(scores, [[foe.actor, 1, link.actor]]);
        actors.animation = oldAnimation;
        await tick(1);
        /**
         * Expose a fresh counter after recovery.
         *
         * @returns {object[]} Repel animation slot.
         */
        actors.animation = () => [{ name: 'Repel' }];
        await tick(1);
        actors.damaged.fire(strike);
        actors.guarded.fire(strike);
        assert.equal(scores.length, 1);
        game.mapLoading.fire();
        actors.guarded.fire(strike);
        assert.equal(scores.length, 1);
    } finally {
        actors.animation = oldAnimation;
        delete actors.damage;
        delete link.actor;
        reset();
    }
});
test('first-clear title and rematch unlock persist separately; repeated wins never pay again', async () => {
    reset();
    data.set('unrelated', { chapter: 7 });
    await enter();
    const first = [...live.values()][0];

    first.life = 0;
    await tick(1);
    actors.died.fire(first);
    await tick(1);
    assert.match(api['./hud.tsx'].hud.hint, /Watchbreaker/);
    assert.equal(data.get('watch.cleared'), true);
    assert.equal(data.get('watch.rematch'), true);
    const saved = new Map(data);

    data.clear();
    save.loaded.fire();
    await tick(4);
    assert.doesNotMatch(api['./hud.tsx'].hud.title, /Rematch/);

    for (const [k, v] of saved) {
        data.set(k, v);
    }

    save.loaded.fire();

    for (let i = 0; i < 3; i++) {
        await enter();
        const next = [...live.values()][0];

        assert.equal(live.size, 1);
        assert.notEqual(next.key, first.key);
        assert.equal(next.life, 24);
        actors.died.fire(first);
        await tick(1);
        assert.equal(api['./hud.tsx'].hud.life, 24);
        actors.died.fire(next);
        await tick(1);
        assert.doesNotMatch(api['./hud.tsx'].hud.hint, /Watchbreaker/);
        await tick(300);
        assert.equal(live.size, 0);
        assert.match(api['./hud.tsx'].hud.title, /Rematch/);
    }

    assert.deepEqual(data, saved);
    assert.deepEqual(writes.sort(), ['watch.cleared', 'watch.intro', 'watch.rematch']);
});
test('legacy clears require a fresh stance inside the ring, even after leaving mid-hold', async () => {
    reset();
    data.set('watch.cleared', true);
    data.set('watch.intro', true);
    save.loaded.fire();
    const outside = { ...p, x: p.x + 55 };

    link.position = outside;
    await tick(2);
    link.behaviour = 'LockOnWait';
    link.position = p;
    await tick(300);
    assert.equal(live.size, 0);
    link.behaviour = 'Wait';
    await tick(2);
    link.behaviour = 'LockOnWait';
    await tick(55);
    link.position = outside;
    await tick(1);
    link.position = p;
    await tick(300);
    assert.equal(plays.length, 0);
    await enter();
    assert.equal(live.size, 1);
    actors.died.fire([...live.values()][0]);
    await tick(300);
    assert.equal(live.size, 0);
    assert.deepEqual(writes, []);
});
test('a loss releases held animation, cap, arena and effects; revival requires a fresh challenge', async () => {
    reset();
    const walk = actors.animation;

    try {
        await enter();
        const boss = [...live.values()][0];

        boss.life = 6;
        /**
         * Simulate a committed single attack.
         *
         * @returns {object[]} Slot containing the native attack request.
         */
        actors.animation = () => [{ name: 'WeaponAttackChance' }];
        await tick(1);
        assert.ok(rates.has(boss.actor));
        assert.ok(shapes.size >= 24);
        assert.equal(caps.size, 1);
        link.life = 0;
        actors.died.fire(boss);
        await tick(1);
        assert.equal(rates.size + shapes.size + caps.size + live.size, 0);
        assert.ok(!data.has('watch.cleared'));
        link.life = 12;
        await tick(300);
        assert.equal(live.size, 0);
        await enter();
        const fresh = [...live.values()][0];

        assert.ok(rates.has(fresh.actor));
        assert.equal(api['./hud.tsx'].hud.life, 24);
        fresh.life = 12;
        await tick(1);
        assert.equal(plays.filter((x) => x === 'art/break.wav').length, 2);
    } finally {
        actors.animation = walk;
        reset();
    }
});
test('a cancelled summon must settle before a new boss request can start', async () => {
    reset();
    let resolve;

    host.pending = new Promise((r) => {
        resolve = r;
    });
    await enter();
    save.loaded.fire();
    await enter();
    resolve();
    await tick(5);
    assert.equal(live.size, 0);
    await enter();
    assert.equal(live.size, 1);
});
test('late projectile completion after a slot change removes only the old cast', async () => {
    reset();
    await enter();
    let resolve;

    host.pending = new Promise((r) => {
        resolve = r;
    });
    await tick(88);
    save.loaded.fire();
    host.pending = null;
    await enter();
    const boss = [...live.values()][0];

    resolve();
    await tick(4);
    assert.deepEqual([...live.values()], [boss]);
    assert.equal(boss.type, ':Watchman');
    await tick(88);
    assert.equal(live.size, 2);
    game.mapLoading.fire();
    assert.equal(shapes.size + caps.size + live.size, 0);
});
test('a newer slot is read-only and cannot leak its state into the next playthrough', async () => {
    reset();
    const get = save.get;

    try {
        /** Reject a read from a newer save version. */
        save.get = () => {
            throw new NewerDataError();
        };

        await enter();
        assert.equal(live.size, 0);
        assert.deepEqual(writes, []);
    } finally {
        save.get = get;
    }

    save.loaded.fire();
    await enter();
    assert.equal(live.size, 1);
});
test('storage quota cannot strand the fight or falsely report a persistent reward', async () => {
    reset();
    data.set('unrelated', 17);
    const set = save.set;

    try {
        /** Simulate exhausting the storage quota. */
        save.set = () => {
            throw new QuotaError();
        };

        await enter();
        actors.died.fire([...live.values()][0]);
        await tick(1);
        assert.match(api['./hud.tsx'].hud.hint, /not saved/i);
        await tick(300);
        assert.equal(live.size, 0);
        assert.deepEqual([...data], [['unrelated', 17]]);
        await enter();
        assert.equal(live.size, 1);
    } finally {
        save.set = set;
    }

    save.loaded.fire();
    await tick(1);
    assert.doesNotMatch(api['./hud.tsx'].hud.title, /Rematch/);
});
