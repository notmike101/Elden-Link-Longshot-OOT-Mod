import assert from 'node:assert/strict';
import test from 'node:test';
import { Duel } from '../encounter/src/duel.ts';
import { actors, api, data, enter, live, loadEntry, QuotaError, reset, save, tick, writes } from './entry-host.mjs';

await loadEntry('../encounter/src/main.ts');

/**
 * Reject the first victory write after the opening has already been recorded.
 *
 * @throws {QuotaError} The current slot has no space for another key.
 */
function fullSlot() {
    throw new QuotaError();
}

test('a quota failure keeps the rematch available and the next victory records the clear only once', async (t) => {
    reset();
    await enter();
    const blocked = t.mock.method(save, 'set', fullSlot);

    actors.died.fire(live.values().next().value);
    await tick(1);
    assert.match(api['./hud.tsx'].hud.hint, /not saved/i);
    blocked.mock.restore();
    await tick(300);
    assert.match(api['./hud.tsx'].hud.title, /Rematch/);
    assert.deepEqual(writes, ['watch.intro']);

    for (let win = 0; win < 2; win++) {
        await enter();
        actors.died.fire(live.values().next().value);
        await tick(300);
        assert.deepEqual(writes, ['watch.intro', 'watch.cleared', 'watch.rematch']);
    }

    save.loaded.fire();
    await tick(1);
    assert.equal(data.get('watch.cleared'), true);
    assert.equal(data.get('watch.rematch'), true);
    assert.match(api['./hud.tsx'].hud.title, /Rematch/);
});

test('a failing cleanup cannot strand later hazards or repeat disposal on victory and reset', () => {
    const run = new Duel(false);
    const released = [];

    run.begin();
    run.activate();

    for (const name of ['blade', 'staff', 'dart']) {
        run.own({
            /**
             * Record each retirement attempt even when the native prop is unavailable.
             *
             * @throws {Error} The blade cannot be released.
             */
            clear() {
                released.push(name);

                if (name === 'blade') {
                    throw new Error('blade unavailable');
                }
            },
        });
    }

    run.disarm();
    assert.deepEqual(released, ['blade', 'staff', 'dart']);
    run.disarm();
    assert.equal(run.finish(true), true);
    assert.equal(run.reset().begin(), true);
    assert.deepEqual(released, ['blade', 'staff', 'dart']);
});
