import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { inventory } from '../tools/inventory.mjs';
import { inspect, locate } from '../tools/source.mjs';

test('manual and discovered paths, missing files and protected indexes', (t) => {
    const tmp = mkdtempSync(join(tmpdir(), 'watch-fixture-'));

    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    const game = join(tmp, 'steamapps/common/ELDEN RING/Game');

    mkdirSync(join(game, 'sd'), { recursive: true });
    assert.throws(() => locate(tmp, []), /eldenring.exe/);
    writeFileSync(join(game, 'eldenring.exe'), 'mock');
    assert.equal(locate(null, [tmp]), game);
    assert.equal(locate(join(game, '..'), []), game);
    assert.equal(inspect(game).missing.length, 10);

    for (const pair of ['Data0', 'Data1', 'Data2', 'Data3', 'sd/sd']) {
        writeFileSync(join(game, `${pair}.bhd`), 'BHD5');
        writeFileSync(join(game, `${pair}.bdt`), 'mock');
    }

    const result = spawnSync(process.execPath, ['tools/source.mjs', game], { cwd: new URL('../', import.meta.url), encoding: 'utf8' });

    assert.equal(result.status, 2);
    assert.match(JSON.parse(result.stdout).reason, /Packed-only.*authorized loose/);
    assert.equal(inspect(game).supported, false);
    assert.deepEqual(inspect(game).opaque, []);
    const header = join(game, 'sd/sd.bhd');

    writeFileSync(header, 'opaque');
    assert.deepEqual(inspect(game).opaque, ['sd/sd.bhd']);
    assert.equal(readFileSync(header, 'utf8'), 'opaque');
});

test('loose inventory requires a directory before probing files', () => {
    const result = spawnSync(process.execPath, ['tools/inventory.mjs'], {
        cwd: new URL('../', import.meta.url), encoding: 'utf8', env: { ...process.env, ERH_ASSETS: '' },
    });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /ERH_ASSETS/);
});

test('loose inventory validates the sampled signatures without accepting containers as playback files', (t) => {
    const tmp = mkdtempSync(join(tmpdir(), 'inventory-'));

    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    assert.throws(() => inventory(tmp), /Missing directory/);
    mkdirSync(join(tmp, 'chr'));
    mkdirSync(join(tmp, 'sd/enus'), { recursive: true });

    for (const ext of ['ani', 'chr', 'tex']) {
        writeFileSync(join(tmp, 'chr', `sample.${ext}bnd.dcx`), 'DCX\0');
    }

    assert.throws(() => inventory(tmp), /Missing .bnk/);
    const file = join(tmp, 'sd/enus/sample.bnk');

    writeFileSync(file, 'B');
    assert.throws(() => inventory(tmp), /truncated/);
    writeFileSync(file, 'BKHD');
    assert.equal(inventory(tmp).directImport, false);
    assert.equal(inventory(tmp).samples.length, 4);
});
