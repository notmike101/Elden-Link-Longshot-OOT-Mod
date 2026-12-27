import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { zstdDecompressSync } from 'node:zlib';
import { api, host, loadEntry, reset, tick, game, link, p, live, shapes, plays, writes, actors, save } from './entry-host.mjs';

const { installMargit } = await import('../encounter/src/main.ts');
let registration;

api['./main.ts'] = {
    /**
     * Capture registration before handing it to the production installer.
     *
     * @param {object} options - Margit encounter settings.
     */
    installMargit(options) {
        registration = options;
        installMargit(options);
    },
};
await loadEntry('../encounter/src/margit.ts');

test('Production has no operator clearance or automatic challenge', () => {
    assert.equal(Object.hasOwn(registration, 'clearTrial'), false);
    assert.equal(Object.hasOwn(registration, 'autoChallenge'), false);
    assert.equal(globalThis.margitTrial, undefined);
});

/**
 * Read an asset relative to the encounter directory.
 *
 * @param {string} path - Mod-relative path.
 * @returns {Buffer} Raw file bytes.
 */
const file = (path) => readFileSync(new URL(`../encounter/${path}`, import.meta.url));
/**
 * Decode one compressed game resource.
 *
 * @param {string} path - Path relative to romfs without the compression suffix.
 * @returns {Buffer} Decompressed resource.
 */
const asset = (path) => zstdDecompressSync(file(`romfs/${path}.zs`));

/**
 * Resolve a string-table entry in one actor parameter file.
 *
 * @param {Buffer} bytes - Parameter data.
 * @param {number} table - Offset of the string table.
 * @param {number} index - Zero-based entry index.
 * @returns {string} Decoded table value.
 */
function string(bytes, table, index) {
    const start = table + bytes.readUInt32LE(table + 4 + 4 * index);

    return bytes.toString('ascii', start, bytes.indexOf(0, start));
}

/**
 * Resolve a live root field and verify the BYML type before reading it.
 *
 * @param {Buffer} bytes - Parameter data.
 * @param {string} name - Key to find.
 * @param {number} type - Expected BYML node type.
 * @returns {number} Inline value or string index.
 */
function parameter(bytes, name, type) {
    const root = bytes.readUInt32LE(12);
    const keys = bytes.readUInt32LE(4);
    const end = root + 4 + 8 * bytes.readUIntLE(root + 1, 3);

    for (let p = root + 4; p < end; p += 8) {
        if (string(bytes, keys, bytes.readUIntLE(p, 3)) === name) {
            assert.equal(bytes[p + 3], type, name);

            return bytes.readUInt32LE(p + 4);
        }
    }

    return assert.fail(`Missing actor parameter ${name}`);
}

test('MargitFight resolves one private boss with the registered HP, both banks, graph and material maps', () => {
    const actor = 'Enemy_M2611da7a_MargitFight';
    const model = 'M2611da7a_Margit';

    assert.equal(registration.type, actor);

    for (const table of ['ActorInfo', 'GameActorInfo']) {
        const { target, rows } = JSON.parse(file(`patches/rows-${table}.json`));

        assert.equal(target, `RSDB/${table}.Product.111.rstbl.byml.zs`);
        assert.deepEqual(rows.map((r) => [r.op, r.key, r.from]), [
            ['add', actor, 'Enemy_Stalfos'],
            ['add', 'Obj_M2611da7a_MargitDagger', 'Obj_MoveSpike_A_01'],
        ]);

        if (table === 'ActorInfo') {
            assert.deepEqual(rows[0].set, { ModelProjectName: model, FmdbName: model });
        }
    }

    // Resolve live SARC members: the pack also contains donor records and stale payloads.
    const pack = asset(`Pack/Actor/${actor}.pack`);

    /**
     * Find a live SARC member rather than a stale copy of its bytes.
     *
     * @param {string} prefix - Leading portion of the member path.
     * @param {Buffer} [archive] - Private actor pack or unmodified extraction.
     * @returns {Buffer} Byte range of the selected member.
     */
    function member(prefix, archive = pack) {
        const names = 32 + archive.readUInt16LE(26) * 16 + 8;
        const data = archive.readUInt32LE(12);

        for (let node = 32; node < names - 8; node += 16) {
            const start = names + archive.readUIntLE(node + 4, 3) * 4;

            if (archive.toString('ascii', start, start + prefix.length) === prefix) {
                return archive.subarray(data + archive.readUInt32LE(node + 8), data + archive.readUInt32LE(node + 12));
            }
        }

        return assert.fail(`Missing actor member ${prefix}`);
    }

    const life = member(`Life/LifeParameters/${actor}.`);
    const fields = life.readUInt32LE(12);

    assert.equal(life.readInt32LE(fields + 16), registration.maxLife);
    // Ordinary incoming damage must leave the animation running until the hidden poise break.
    const interrupt = member('BSA/InterruptSeqParam/Enemy_Stalfos.');

    assert.ok(interrupt.includes('game__life__ExternalDamageReactionTable_NoReaction.pp__CombinationDataTableData.gyml\0'));
    assert.ok(!interrupt.includes('game__life__ExternalDamageReactionTable_Stalfos.'));

    const attacks = 'M2611da7a_MargitFight_A0';
    const reactions = 'M2611da7a_Rct';

    assert.ok(pack.includes(`Enemy_Stalfos_Animation\0${attacks}\0${reactions}\0`));
    assert.ok(pack.includes(`${reactions}.root.asb`));
    /* The AI-only table allowed loot and removal while BigDamageBack was still playing.
       Check the actual DeathProcedures value, not the EnemyCommon parent or an orphan string. */
    const death = member('Component/DeathParam/Enemy_Stalfos.');

    // A victory or rematch must not count as a Stalfos kill in the player's save.
    const enemy = 'GameParameter/EnemyCommonParam/Enemy_Stalfos.';
    const donor = file('extracted-assets/Pack/Actor/Enemy_Stalfos.pack');
    const defeat = 'IsIncrementDefeatedNumOnDeath';

    assert.equal(parameter(member(enemy, donor), defeat, 0xD0), 1, 'stock Stalfos kills must still count');
    assert.equal(parameter(member(enemy), defeat, 0xD0), 0, 'Margit must not credit a Stalfos kill');
    assert.equal(string(death, death.readUInt32LE(8), parameter(death, 'DeathProcedures', 0xA0)),
        'Work/System/CombinationDataTableData/EnemyCommon_game__death__DeathReasonProcedures.pp__CombinationDataTableData.gyml');
    assert.equal(asset(`AS/${reactions}.root.asb`).toString('ascii', 0, 4), 'ASB ');
    assert.equal(asset(`AnimationEvent/AsNode/${reactions}.root.baev`).toString('ascii', 0, 4), 'BFFH');

    for (const [bank, count] of [[attacks, 10], [reactions, 65]]) {
        assert.equal(asset(`Model/${bank}.anim.bfres`).readUInt16LE(226), count);
    }

    const rig = asset(`Model/${model}.${model}.bfres`);

    for (const suffix of ['Solid', 'Cloth', 'SolidN', 'ClothN', 'Rough', 'AO']) {
        const name = `${model}_${suffix}`;

        assert.ok(rig.includes(name), name);
        const texture = asset(`Tex/${name}.bntx`);

        assert.ok(texture.includes(name), name);
        // BRTI format: sRGB for colour, linear for normal and scalar maps.
        assert.equal(texture.readUInt32LE(texture.indexOf('BRTI') + 28),
            suffix === 'Solid' || suffix === 'Cloth' ? 0x20_06 : 0x20_01, name);
    }
});

game.flags = {
    /**
     * Simulate unavailable world flags.
     *
     * @returns {boolean} False for every flag.
     */
    has: () => false,
};

for (const map of ['HyruleField_Child', 'HyruleField_Adult']) {
    test(`Production ${map}: absent field flags cannot authorize a challenge`, async () => {
        reset();
        host.map = map;

        for (const position of [p, { x: -74, y: 146.45, z: 74 }]) {
            link.position = position;
            link.behaviour = 'Wait';
            host.zl = false;
            await tick(2);
            link.behaviour = 'LockOnWait';
            host.zl = true;
            await tick(90);
            game.update.fire({ dt: 25 });
            await tick(5);
            assert.equal(live.size, 0);
            assert.equal(shapes.size, 0);
            assert.deepEqual(plays, []);
            assert.deepEqual(writes, []);
        }
    });
}

test('Production: even a stationary adult on the inner ring with no controller cannot auto-start', async (t) => {
    field(t, 1);
    host.connected = false;
    link.position = { x: -75, y: 146.45, z: 74 };
    await tick(90);
    game.update.fire({ dt: 25 });
    await tick(5);
    assert.deepEqual(plays, []);
    assert.deepEqual(writes, []);
    assert.equal(live.size, 0);
});

/**
 * Configure the adult field through the live player and flag APIs rather than overriding the installer.
 *
 * @param {import("node:test").TestContext} t - Scoped mocks and cleanup hooks.
 * @param {number} water - Water-event flag selecting the field variant.
 * @returns {object} Flag map and player list used by the host.
 */
function field(t, water = 0) {
    reset();
    host.map = water ? 'HyruleField_Adult' : 'HyruleField_Adult_WithLakeHyliaDrained';
    link.position = { x: -75, y: 146.45, z: 74 };
    const flags = new Map([
        ['HavePlayedEvent.Dm_Awake_Water', water], ['Horse_IsRide', 0], ['IsBossBattle', 0],
    ]);

    game.flags = flags;
    const players = [link];
    const list = actors.list;

    t.mock.method(actors, 'list', (filter) => filter.type === 'Player' ? players : list(filter));

    return { flags, players };
}

/**
 * Make a fresh stationary challenge gesture and finish the introduction.
 *
 * @returns {Promise<void>} Resolves after the spawn opportunity.
 */
async function gesture() {
    host.zl = false;
    await tick(6);
    host.zl = true;
    await tick(55);
    game.update.fire({ dt: 25 });
    await tick(6);
}

for (const water of [0, 1]) {
    test(`Production water ${water}: fresh gesture only, new conflict cancels`, async (t) => {
        field(t, water);
        host.zl = true;
        await tick(90);
        assert.deepEqual(plays, []);
        await gesture();
        assert.deepEqual([...live.values()].map((a) => a.type), ['Enemy_M2611da7a_MargitFight']);
        live.set('poe', { key: 'poe', file: 'Enemy_Poe_Big', behaviour: 'WalkBackwards', position: { x: 20, y: 145, z: 74 } });
        await tick(1);
        assert.ok(live.delete('poe'));
        assert.equal(live.size, 0);
        assert.deepEqual(writes, ['margit.intro']);
    });
}

test('Production: a saved clear requires a fresh ZL rematch without operator input', async (t) => {
    field(t, 1);
    await gesture();
    const [first] = live.values();

    actors.died.fire(first);
    await tick(245);
    assert.deepEqual(writes, ['margit.intro', 'margit.cleared', 'margit.rematch']);
    save.loaded.fire();
    await tick(100);
    assert.equal(live.size, 0);
    const pad = api['longshot/input'].pad;
    const missing = t.mock.method(pad, 'state', () => null);

    await tick(90);
    missing.mock.restore();
    assert.equal(live.size, 0);
    assert.equal(plays.filter((path) => path === 'audio/intro.wav').length, 1);
    await gesture();
    const [repeat] = live.values();

    assert.notEqual(repeat.key, first.key);
    assert.equal(repeat.life, registration.maxLife);
    assert.equal(plays.filter((path) => path === 'audio/intro.wav').length, 2);
    assert.deepEqual(writes, ['margit.intro', 'margit.cleared', 'margit.rematch']);
});

test('Production: mounted Link, a native boss, missing flags and a second player all prevent entry', async (t) => {
    const { flags, players } = field(t);

    for (const name of flags.keys()) {
        const original = flags.get(name);

        flags.set(name, 1);
        await gesture();
        assert.deepEqual(plays, [], name);
        flags.set(name, original);
    }

    flags.delete('Horse_IsRide');
    await gesture();
    assert.deepEqual(plays, []);
    flags.set('Horse_IsRide', 0);
    players.push({ key: 'other' });
    await gesture();
    assert.deepEqual(plays, []);
    players.shift();
    await gesture();
    assert.deepEqual(plays, []);
    assert.deepEqual(writes, []);
});

test('Production: a known pursuit remains blocked after its actor stops updating', async (t) => {
    field(t);
    link.position = { x: 0, y: 146, z: 74 };
    live.set('poe', { key: 'poe', file: 'Enemy_Poe_Big', behaviour: 'WalkBackwards', position: { x: 20, y: 145, z: 74 } });
    await tick(4);
    assert.ok(live.delete('poe'));
    link.position = { x: -75, y: 146.45, z: 74 };
    await gesture();
    assert.deepEqual(plays, []);
    assert.deepEqual(writes, []);
});
