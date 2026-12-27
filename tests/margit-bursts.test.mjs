import assert from 'node:assert/strict';
import test from 'node:test';
import { margitCenter } from '../encounter/src/duel.ts';
import { game, host, link, loadEntry, save, shapes, tick } from './entry-host.mjs';

await loadEntry('../encounter/src/margit-vfx.ts');
const { clearFlare, clearImpact, hammerImpact, rise, staffImpact } = await import('../encounter/src/margit-vfx.ts');

await tick(1);

test('the transition follows sampled frames, not elapsed time, and never erases the slam', async () => {
    rise(margitCenter, 13, 199);
    const embers = [...shapes].find((s) => s.model === 'art/cinders.glb');
    const opening = embers.scale;

    await tick(45);
    rise(margitCenter, 13, 199);
    assert.equal(embers.scale, opening, 'a held pose must hold its effect');
    const leap = { ...margitCenter, y: margitCenter.y + 2 };

    rise(leap, 108, 199);
    assert.ok(embers.scale > opening && embers.point.y > leap.y);
    assert.ok(![...shapes].some((s) => s.model === 'art/fracture.glb'), 'no contact flash on the way up');
    hammerImpact(margitCenter);
    rise(margitCenter, 146, 199);
    clearFlare();
    assert.ok(!shapes.has(embers));
    assert.ok([...shapes].some((s) => s.model === 'art/fracture.glb'));
    clearImpact();
    rise(margitCenter, 40, 199);
    save.loaded.fire();
    assert.equal(shapes.size, 0);
});

test('the staff landing kicks up local grit without the hammer shockwave', async () => {
    staffImpact(margitCenter);
    assert.ok([...shapes].some((s) => s.model === 'art/talus.glb'));
    assert.ok([...shapes].every((s) => !/surge|fracture|crown/.test(s.model)));
    await tick(48);
    assert.equal(shapes.size, 0);
});

test('debris clears the view from the eye to Link without erasing the rest of the burst', async (t) => {
    const before = link.position;

    t.after(() => {
        link.position = before;
        delete host.eye;
        clearImpact();
    });
    link.position = margitCenter;
    host.eye = { ...margitCenter, z: margitCenter.z + 4, y: margitCenter.y + 1.5 };
    hammerImpact(margitCenter);
    await tick(14);
    const rocks = [...shapes].filter((s) => s.model === 'art/talus.glb');
    const front = rocks.find((s) => s.point.x === margitCenter.x && s.point.z > margitCenter.z);

    assert.ok(front.color?.endsWith('00'));
    assert.ok(rocks.some((s) => !s.color?.endsWith('00') && s.point.z < margitCenter.z));
});

test('the impact begins on the frozen mark, expands in active time and clears on expiry or cancellation', async () => {
    const mark = { ...margitCenter, x: margitCenter.x + 5 };

    hammerImpact(mark);
    const wave = [...shapes].find((s) => s.model === 'art/surge.glb');

    assert.equal(wave.point.x, mark.x);
    assert.equal(wave.point.z, mark.z);
    const initial = wave.scale;
    const rocks = [...shapes].filter((s) => s.model === 'art/talus.glb');

    assert.ok(rocks.length > 0 && rocks.every((s) => Math.hypot(s.point.x - mark.x, s.point.z - mark.z) > 0.4),
        'leave the bright center of the hammer strike clear of flying rock clusters');

    host.mode = 'paused';
    await tick(15);
    assert.equal(wave.scale, initial);
    host.mode = 'play';
    await tick(15);
    assert.ok(wave.scale > initial + 2, 'the moving front escapes melee range');
    assert.ok([...shapes].some((s) => s.point.y > mark.y + 1), 'debris rises above the ground');
    await tick(90);
    assert.equal(shapes.size, 0);
    hammerImpact(mark);
    clearImpact();
    await tick(1);
    assert.equal(shapes.size, 0);
});

test('the repeat hammer leap sends out a smaller single wave and clears sooner', async () => {
    hammerImpact(margitCenter);
    await tick(20);
    const transition = [...shapes].filter((s) => s.model === 'art/surge.glb');
    const debris = [...shapes].filter((s) => s.model === 'art/talus.glb');

    assert.equal(transition.length, 2);
    hammerImpact(margitCenter, true);
    const waves = [...shapes].filter((s) => s.model === 'art/surge.glb');
    const rocks = [...shapes].filter((s) => s.model === 'art/talus.glb');

    assert.equal(waves.length, 1);
    assert.ok(rocks.length > 0 && rocks.length < debris.length);
    await tick(20);
    assert.ok(waves[0].scale > 2 && waves[0].scale < transition[0].scale);
    await tick(40);
    assert.equal(shapes.size, 0);
});

test('a lethal slam completes during the death movie and never survives reload', async () => {
    hammerImpact(margitCenter);
    await tick(1);
    const wave = [...shapes].find((s) => s.model === 'art/surge.glb');
    const atDeath = wave.scale;

    host.mode = 'movie';
    await tick(15);
    assert.ok(shapes.has(wave) && wave.scale > atDeath + 2);
    await tick(75);
    assert.equal(shapes.size, 0);

    for (const event of [game.mapLoading, save.loaded]) {
        host.mode = 'play';
        hammerImpact(margitCenter);
        await tick(1);
        host.mode = 'movie';
        event.fire();
        assert.equal(shapes.size, 0);
    }

    host.mode = 'play';
});
