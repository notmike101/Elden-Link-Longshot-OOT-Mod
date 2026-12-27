import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { margitCenter } from '../encounter/src/duel.ts';
import { actors, api, live, loadEntry, shapes } from './entry-host.mjs';

let obstruction;

/**
 * Supply a flight ray, not the host's default vertical floor probe.
 *
 * @returns {Promise<object>} First obstruction on the committed lane, if any.
 */
api['longshot/world'].ray = () => Promise.resolve(obstruction ?? { hit: false, distance: 30 });

await loadEntry('../encounter/src/margit-shots.ts');
const { DaggerFlight } = await import('../encounter/src/margit-shots.ts');

test('the dagger wake stays behind the observed blade, never the queued shot or staging point', async (t) => {
    const lines = t.mock.method(api['longshot/gfx'].world, 'line');
    const run = { stage: 'Active', shotKeys: new Set() };
    const origin = { ...margitCenter, y: margitCenter.y + 0.95 };
    const shot = new DaggerFlight(run, 'boss', 1, 23, 'blade');

    t.after(() => shot.clear());
    await setImmediate();
    const body = live.values().next().value;

    shot.launch(origin, { ...margitCenter, z: origin.z + 5 });
    await setImmediate();
    shot.step(1 / 60);
    body.position = origin;
    shot.step(1 / 60);
    assert.equal(lines.mock.callCount(), 0, 'neither the staging snapshot nor a stationary blade leaves a trail');
    body.position = { ...origin, z: origin.z + 2 };
    shot.step(1 / 60);
    const blade = [...shapes].find((s) => s.model === 'blade');

    assert.ok(Math.abs(blade.point.z + 1.13 - body.position.z) < 0.001, 'the cutting tip rides the collider, not a metre ahead');
    assert.ok(Math.abs(blade.point.x - 0.25 - body.position.x) < 0.001, 'the curved tip is centred on the flight lane');
    const wake = lines.mock.calls;

    assert.ok(wake.length > 0, 'the moving dagger should leave a visible wake');

    for (const { arguments: [head, tail] } of wake) {
        assert.deepEqual(head, body.position);
        assert.ok(tail.z >= origin.z && tail.z < head.z);
    }

    body.position = { ...origin, z: origin.z + 2.25 };
    shot.step(1 / 60);
    assert.equal(lines.mock.callCount(), wake.length, 'move existing strokes rather than leaving a line each frame');
    assert.ok(wake.every(({ result }) => result.point.z === body.position.z));
    live.delete(body.key);
    shot.step(1 / 60);
    assert.equal(shapes.size, 0, 'the blade and its wake vanish if native collision retires the shot');
});

test('a clear throw crosses the far camper before retiring at the reserve', async (t) => {
    const run = { stage: 'Active', shotKeys: new Set() };
    const origin = { ...margitCenter, y: margitCenter.y + 0.95 };
    const target = { ...margitCenter, z: origin.z + 23.9 };
    const shot = new DaggerFlight(run, 'boss', 1, 23, 'blade');

    t.after(() => shot.clear());
    await setImmediate();
    const body = live.get([...run.shotKeys][0]);

    t.mock.method(actors, 'setPosition', (actor, point) => {
        assert.equal(actor, body.actor);
        body.position = point;

        return true;
    });

    shot.launch(origin, target);
    await setImmediate();
    assert.equal(body.position, origin);

    for (let frame = 1; frame <= 66; frame++) {
        assert.ok(shot.step(1 / 60));
    }

    assert.ok(shot.matches(body.key, body.key, 1), 'the collider is still armed at the rim');
    assert.ok(body.position.z >= target.z);

    for (let frame = 0; frame < 10; frame++) {
        shot.step(1 / 60);
    }

    assert.equal(live.has(body.key), false);
});

test('a throw spends one release and accepts only its own live, unreflected contact', async (t) => {
    const run = { stage: 'Active', shotKeys: new Set() };
    const origin = { ...margitCenter, y: margitCenter.y + 0.95 };
    const shot = new DaggerFlight(run, 'boss', 7, 53, 'blade');
    const moves = t.mock.method(actors, 'setPosition');

    t.after(() => shot.clear());
    await setImmediate();
    const [key] = run.shotKeys;

    assert.equal(shot.matches(key, null, 7), false);
    shot.launch(origin, { ...margitCenter, z: origin.z + 8 });
    shot.launch(origin, { ...margitCenter, x: origin.x + 8 });
    await setImmediate();
    assert.equal(moves.mock.callCount(), 1, 'no second launch while the ray is pending');
    assert.equal(shot.matches(key, 'link', 7), false);
    assert.equal(shot.matches(key, 'boss', 8), false);
    assert.equal(shot.matches('other', 'boss', 7), false);
    assert.ok(shot.matches(key, key, 7) && shot.matches(key, null, 7));
    live.get(key).position = origin;
    shot.step(0.1);
    const next = moves.mock.calls.at(-1).arguments[1];

    assert.equal(next.x, origin.x);
    assert.ok(next.z - origin.z > 0.5 && next.z - origin.z <= 0.75, 'a slow tick cannot tunnel through the shield');
    shot.clear();
    assert.equal(shot.matches(key, 'boss', 7), false);
    assert.equal(shot.step(1 / 60), false);
    assert.equal(run.shotKeys.has(key), false);
    assert.equal(shapes.size, 0);
});

test('the locked flight ends short of a wall, without dropping the shot at the hand', async (t) => {
    const run = { stage: 'Active', shotKeys: new Set() };
    const origin = { ...margitCenter, y: margitCenter.y + 0.95 };
    const shot = new DaggerFlight(run, 'boss', 4, 23, 'blade');

    obstruction = { hit: true, inside: false, distance: 3.5 };
    t.after(() => {
        obstruction = undefined;
        shot.clear();
    });
    await setImmediate();
    const body = live.get([...run.shotKeys][0]);

    t.mock.method(actors, 'setPosition', (_actor, point) => {
        body.position = point;

        return true;
    });
    shot.launch(origin, { ...margitCenter, z: origin.z + 6 });
    await setImmediate();

    for (let i = 0; i < 12; i++) {
        shot.step(1 / 60);
    }

    assert.ok(body.position.z > origin.z + 2 && body.position.z <= origin.z + 3.25);
    assert.equal(shot.matches(body.key, 'boss', 4), false);
    assert.equal(live.has(body.key), false);
    assert.equal(shapes.size, 0);
});

for (const failure of ['late result', 'left combat', 'refused placement']) {
    test(`a dagger cannot become live after ${failure}`, async (t) => {
        const run = { stage: 'Active', shotKeys: new Set() };
        const origin = { ...margitCenter, y: margitCenter.y + 0.95 };
        const shot = new DaggerFlight(run, 'boss', 2, 23, 'blade');

        t.after(() => shot.clear());
        await setImmediate();
        const [key] = run.shotKeys;
        const moves = t.mock.method(actors, 'setPosition', () => false);

        shot.launch(origin, { ...margitCenter, z: origin.z + 6 });

        if (failure === 'left combat') {
            run.stage = 'PlayerDefeated';
        } else if (failure === 'late result') {
            shot.step(0.16);
        }

        await setImmediate();
        assert.equal(moves.mock.callCount(), failure === 'refused placement' ? 1 : 0);
        assert.equal(shot.matches(key, null, 2), false);
        assert.equal(live.has(key), false);
        assert.equal(shapes.size, 0);
    });
}
