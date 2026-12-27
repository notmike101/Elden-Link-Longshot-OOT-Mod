import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { margitCenter, margitRadius } from '../encounter/src/duel.ts';

import { host, loadEntry, shapes, tick } from './entry-host.mjs';

await loadEntry('../encounter/src/effects.ts');
const { Boundary } = await import('../encounter/src/effects.ts');

test('the HUD renderer accepts both the boss nameplate and the challenge seal', () => {
    for (const name of ['omen-bar', 'omen-seal']) {
        const png = readFileSync(new URL(`../encounter/art/${name}.png`, import.meta.url));
        const width = png.readUInt32BE(16);
        const height = png.readUInt32BE(20);

        assert.ok(Math.max(width, height) <= 2_048, `${name}: Longshot rejects ${width}×${height} HUD images`);
    }
});

/**
 * Read the fog panel's actual rendered positions and retain all headings around the perimeter.
 *
 * @returns {Array<number>} Local vertex headings in degrees.
 */
function fogHeadings() {
    const file = readFileSync(new URL('../encounter/art/veil.glb', import.meta.url));
    const end = 20 + file.readUInt32LE(12);
    const doc = JSON.parse(file.toString('utf8', 20, end));
    const positions = doc.accessors[doc.meshes[0].primitives[0].attributes.POSITION];
    const view = doc.bufferViews[positions.bufferView];
    const start = end + 8 + (view.byteOffset ?? 0) + (positions.byteOffset ?? 0);

    return Array.from({ length: positions.count }, (_, i) => {
        const at = start + i * (view.byteStride ?? 12);
        const x = file.readFloatLE(at);
        const z = file.readFloatLE(at + 8);

        assert.ok(Math.abs(Math.hypot(x, z) - 1) < 0.000_1, 'curved panel follows the collision circle');

        return Math.atan2(x, z) * 180 / Math.PI;
    });
}

test('the wall covers the collision circle but does not blind a camera behind Link', async () => {
    const edge = new Boundary();
    const discarded = edge.light(margitCenter, margitRadius);

    edge.clear();
    await discarded;
    assert.equal(shapes.size, 0);
    // accept() replaces the origin with a fresh terrain sample before summoning.
    await edge.light({ ...margitCenter, y: 145.9 }, margitRadius);
    await tick(40);
    const wall = [...shapes].filter((s) => s.scale === margitRadius);
    const headings = fogHeadings();
    const half = Math.min(Math.max(...headings), -Math.min(...headings));
    // Avoid showing the same bright wisp at perfectly regular intervals around the field.
    const angles = wall.map((s) => s.yaw).toSorted((a, b) => a - b);
    const gaps = angles.map((a, i) => (angles[(i + 1) % angles.length] - a + 360) % 360);

    assert.ok(Math.max(...gaps) - Math.min(...gaps) > 1, 'break up the repeating wall silhouette');

    for (let angle = 0; angle < 360; angle++) {
        assert.ok(wall.some((s) => Math.abs(((s.yaw - angle + 540) % 360) - 180) < half
            && s.point.x === margitCenter.x && s.point.z === margitCenter.z), `gap at ${angle}°`);
    }

    host.eye = { ...margitCenter, z: margitCenter.z + margitRadius - 0.5 };
    await tick(1);
    assert.ok(wall.filter((s) => Math.cos(s.yaw * Math.PI / 180) > Math.cos(half * Math.PI / 180))
        .every((s) => s.color.endsWith('00')), 'even the side of an overlapping sheet clears before the eye reaches it');
    host.eye = { ...margitCenter, z: margitCenter.z + margitRadius + 3 };
    await tick(1);
    assert.ok(wall.some((s) => Math.cos(s.yaw * Math.PI / 180) > 0.95 && Number.parseInt(s.color.slice(-2), 16) < 64));
    assert.ok(wall.some((s) => Math.cos(s.yaw * Math.PI / 180) < -0.95 && Number.parseInt(s.color.slice(-2), 16) > 180));
    host.eye = undefined;
    edge.clear();
    await tick(1);
    assert.equal(shapes.size, 0);
});
