import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { Duel } from '../encounter/src/duel.ts';
import { actors, host, live, loadEntry, reset } from './entry-host.mjs';

await loadEntry('../encounter/src/margit-strike.ts');
const { Strike } = await import('../encounter/src/margit-strike.ts');

const target = { x: 10, y: 0, z: 10 };

test('a wave places its spike at torso height and retires on contact', async (t) => {
    reset();
    const run = new Duel(false);

    run.begin();
    run.activate();
    const sets = t.mock.method(actors, 'setPosition');
    const strike = run.own(new Strike('maul', target));

    t.after(() => strike.clear());
    await setImmediate();

    const spikeKey = strike.actorKey;

    assert.ok(spikeKey, 'the native spike spawns');
    assert.equal(strike.step(1 / 60), true, 'a live strike keeps tracking');
    assert.equal(run.contact(spikeKey), false, 'a parked spike cannot earn a guard or hit');
    strike.landAt(target);
    assert.deepEqual(sets.mock.calls[0].arguments[1], { ...target, y: 0.9 });
    await setImmediate();

    assert.equal(run.contact(spikeKey), true, 'the duel routes the spike contact to the strike');
    assert.equal(strike.actorKey, null, 'contact disarms the spike');
    assert.equal(strike.step(1 / 60), false, 'a landed strike retires');
    run.stepWeapons(1 / 60);
    assert.equal(strike.actorKey, null);

    strike.landAt(target);
    assert.equal(sets.mock.callCount(), 1, 'a spent wave cannot damage twice');
});

for (const failure of ['missing body', 'refused placement']) {
    test(`a ${failure} disarms the spike instead of accepting a phantom hit`, async (t) => {
        reset();
        const strike = new Strike('sword', target);

        t.after(() => strike.clear());
        await setImmediate();
        const key = strike.actorKey;

        if (failure === 'missing body') {
            live.delete(key);
        } else {
            t.mock.method(actors, 'setPosition', () => false);
        }

        strike.landAt(target);
        assert.equal(strike.actorKey, null);
        assert.equal(strike.contact(key), false);
        assert.equal(strike.step(), false);
        assert.equal(live.has(key), false);
    });
}

test('a cancelled wave never replays a queued touch when its spike finally spawns', async (t) => {
    reset();
    let finish;

    host.pending = new Promise((resolve) => {
        finish = resolve;
    });
    const sets = t.mock.method(actors, 'setPosition');
    const strike = new Strike('maul', target);

    strike.landAt(target);
    strike.clear();
    finish();
    await setImmediate();
    assert.equal(sets.mock.callCount(), 0);
    assert.equal(live.size, 0);
});

test('a burst never follows an escape and accepts one delayed receipt from its own spike', async (t) => {
    reset();
    const sets = t.mock.method(actors, 'setPosition');
    const strike = new Strike('sword', target);

    t.after(() => strike.clear());
    await setImmediate();
    const key = strike.actorKey;

    strike.landAt(target);
    strike.landAt({ ...target, z: target.z + 2 });
    assert.equal(sets.mock.callCount(), 1);
    assert.equal(strike.withdraw(), true);
    assert.equal(strike.step(), true);
    assert.equal(strike.contact('other'), false);
    assert.equal(strike.contact(key), true);
    assert.equal(strike.contact(key), false);
    assert.equal(strike.step(), false);
});
