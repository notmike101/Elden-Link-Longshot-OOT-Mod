import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { zstdDecompressSync } from 'node:zlib';
import { spectral } from '../encounter/src/margit-moves.ts';

/**
 * Read a private compressed asset from the mod overlay.
 *
 * @param {string} path - Overlay path without the compression suffix.
 * @returns {Buffer} Decoded bytes.
 */
const asset = (path) => zstdDecompressSync(readFileSync(new URL(`../encounter/romfs/${path}.zs`, import.meta.url)));
const commands = [
    'Hammer3010', 'Hammer3013', 'Hammer3026', 'Hammer3027', 'Knife3003', 'Knife3004', 'Knife3009',
    'Knife3014', 'Knife3015', 'Knife3038', 'Knife3039', 'Spin3034', 'Staff3000', 'Staff3001', 'Staff3002',
    'Staff3005', 'Staff3006', 'Staff3007', 'Staff3008', 'Staff3011', 'Staff3012', 'Staff3016', 'Staff3018',
    'Staff3019', 'Staff3020', 'Staff3021', 'Staff3022', 'Staff3023', 'Staff3024', 'Staff3025', 'Staff3029',
    'Sword3030', 'Sword3031', 'Sword3032', 'Sword3033', 'Sword3035', 'Throw',
];

test('point-blank retaliation covers the shield line but does not spend escape room on ordinary openers', () => {
    const pair = spectral.find(({ action }) => action === 3_014);

    assert.ok(pair.range[0] <= 0.7 && pair.range[1] >= 2.1 && pair.room > 0);
});

test('native spectral leaves retain their own events except the cue-only charge and double throw', () => {
    const graph = asset('AS/M2611da7a_Rct.root.asb');
    /**
     * Read a graph offset or index.
     *
     * @param {number} i - Byte position.
     * @returns {number} Unsigned field.
     */
    const u = (i) => graph.readUInt32LE(i);
    /**
     * Resolve a graph string reference.
     *
     * @param {number} i - Reference position.
     * @returns {string} Null-terminated name.
     */
    const str = (i) => {
        const p = u(60) + u(i);

        return graph.toString('ascii', p, graph.indexOf(0, p));
    };

    const states = Array.from({ length: u(12) }, (_, i) => str(u(16) + i * 48));

    const attacks = states.slice(45, 45 + commands.length);

    assert.deepEqual(attacks, commands.map((name) => `Z_Margit${name}`));
    assert.deepEqual(attacks, spectral.map(({ command }) => command).toSorted());
    // WeaponAttack must branch to each existing spectral leaf, not shadow A4 or the triple.
    /**
     * Resolve the command's graph root.
     *
     * @param {string} name - Native command.
     * @returns {number} Root node index.
     */
    const native = (name) => u(u(16) + states.indexOf(name) * 48 + 44);
    /**
     * Follow the node header to its child table.
     *
     * @param {number} node - Node index.
     * @returns {number} Absolute node body offset.
     */
    const body = (node) => u(u(24) + node * 36 + 8);
    const selector = u(u(body(native('WeaponAttack')) + 36));
    const branches = body(selector);

    assert.equal(graph[u(24) + selector * 36], 8, 'integer leaf selector');
    assert.equal(str(u(56) + 56 + (u(branches) & 0xFF_FF) * 4), 'MargitAction');
    const routes = spectral.filter(({ weapon }) => weapon !== 'Staff');

    assert.equal(graph[branches + 24], routes.length + 1);

    for (const [i, move] of routes.entries()) {
        const child = u(branches + 32 + i * 4);

        assert.equal(u(child + 4), move.action);
        assert.equal(u(child + 8), native(move.command));
    }

    const fallback = u(u(branches + 32 + routes.length * 4) + 8);

    assert.equal(str(body(fallback) + 4), 'Attack');
    assert.equal(u(u(body(native('WeaponAttackChance')) + 36)), fallback);
    assert.equal(str(body(u(u(body(native('WeaponTripleAttack')) + 36))) + 4), 'Attack_1');
    const staff = [
        [7, 'Attack_Jump', [0]], [8, 'Attack', [1]], [9, 'Attack_Ed', [22]], [10, 'Attack_2', [2, 46]],
        [15, 'Attack_3', [16]], [20, 'Attack_Jump_Ed', [21]], [27, 'Attack_1', [46, 49]],
        [28, 'Attack_3_Ed', [43]], [47, 'Attack_Jump_St', [48]], [52, 'Attack_Jump_Fa', [53, 141]],
    ];

    for (const [node, clip, events] of staff) {
        const offset = body(node);

        assert.equal(str(offset + 4), clip);
        assert.deepEqual(Array.from({ length: graph[offset + 40] }, (_, i) => u(u(offset + 44 + i * 4))), events, clip);
    }

    const aliases = ['Z_ProbeQuickTurn', 'Z_ProbeWalk', 'Z_ResumeRun'];
    const settles = ['Z_SettleCrouch', 'Z_SettleHold', 'Z_SettleIdle', 'Z_SettleRise'];

    assert.deepEqual(states.slice(45 + commands.length, 45 + commands.length + aliases.length), aliases);
    assert.deepEqual(states.slice(45 + commands.length + aliases.length), settles);

    for (const [i, donor] of ['QuickTurn', 'Walk', 'Run'].entries()) {
        const entry = u(16) + states.indexOf(aliases[i]) * 48;
        const source = u(16) + states.indexOf(donor) * 48;

        assert.equal(u(entry + 44), u(source + 44), `alias must select the ${donor} node`);
    }

    for (const name of ['QuickTurn', 'Walk', 'BigDamageBack', 'Z_ResumeRun', 'Z_SettleCrouch', 'Z_SettleRise',
        'Z_MargitStaff3005', 'Z_MargitStaff3011', 'Z_MargitStaff3012', 'Z_MargitStaff3020']) {
        const index = states.indexOf(name);

        assert.ok(index !== -1 && index % 4 < 2, `Longshot must accept direct play of ${name}`);
    }

    assert.deepEqual(states, states.toSorted());
    const bank = asset('Model/M2611da7a_Spc.anim.bfres');
    /**
     * Read a native bank offset.
     *
     * @param {number} i - Byte position.
     * @returns {number} Bank field.
     */
    const p = (i) => bank.readUInt32LE(i);
    /**
     * Resolve a length-prefixed bank name.
     *
     * @param {number} at - String position.
     * @returns {string} Name without its length prefix.
     */
    const text = (at) => bank.toString('ascii', at + 2, at + 2 + bank.readUInt16LE(at));
    const clips = new Map();

    for (let i = 0; i < bank.readUInt16LE(226); i++) {
        const a = p(88) + 80 * i;
        const joints = new Map();

        for (let j = 0; j < bank.readUInt16LE(a + 76); j++) {
            const joint = p(a + 40) + j * 56;

            joints.set(text(p(joint)), joint);
        }

        clips.set(text(p(a + 8)), { joints, frames: p(a + 64) });
    }

    for (const [i, name] of commands.entries()) {
        const node = u(24) + 36 * u(u(16) + (45 + i) * 48 + 44);
        const body = u(node + 8);
        const clip = str(body + 4);
        const id = name === 'Throw' ? 3_017 : Number(name.slice(-4));

        assert.equal(graph[node], 3);
        assert.equal(clip, `Margit${name === 'Throw' ? 'Throw3017' : name}`);
        const { joints, frames } = clips.get(clip);
        const move = spectral.find(({ action }) => action === id);
        const clock = joints.get('L_Spear');

        assert.equal(move.end, frames, `${clip} has a different clock length`);
        assert.ok(move.recover > 0 && move.recover < frames, `${clip} needs a movement cancel before clip end`);
        assert.ok(joints.has(move.weapon === 'Staff' ? 'R_Wand' : `L_${move.weapon}`));
        assert.equal(Math.round(bank.readFloatLE(p(clock + 16) + 32) * 10_000), id);
        const curve = p(clock + 8);
        const samples = p(curve + 8);

        // FSKA translation X targets runtime pose offset 16, not the packed base offset.
        assert.equal(p(curve + 20), 16);
        assert.equal(bank.readUInt16LE(curve + 18), frames * 2 + 1);

        for (const frame of [0, move.lock, ...move.releases, frames]) {
            assert.ok(Math.abs(bank.readFloatLE(samples + 16 * frame) * 1_000 - frame) < 0.001, `${clip} f${frame}`);
        }

        if (name === 'Throw' || id === 3_004) {
            assert.equal(u(body + 40), 0);
            continue;
        }

        const event = u(24) + 36 * u(u(body + 44));

        assert.equal(graph[event], 10);
        assert.equal(u(event + 20), 0x4D_00_00_00 + id);
    }
});

test('private commands resolve their own native contact windows, including delayed and multi-hit attacks', () => {
    const bank = asset('AnimationEvent/AsNode/M2611da7a_Rct.root.baev');
    const name = bank.indexOf('AtCollision\0');
    const nodes = bank.readUInt32LE(288);
    const groups = new Map();

    for (let node = nodes; node < nodes + 24 * bank.readUInt32LE(296); node += 24) {
        const i = bank.readUInt32LE(node);

        if (bank.readUInt32LE(i) !== name) {
            continue;
        }

        const holds = [];
        const start = bank.readUInt32LE(i + 24);
        const count = bank.readUInt32LE(i + 32);

        for (let n = 0; n < count; n++) {
            const hold = start + n * 24;
            const params = bank.readUInt32LE(hold);
            const slot = bank.readUInt32LE(bank.readUInt32LE(params + 8) + 8);

            holds.push([bank.readFloatLE(hold + 16), bank.readFloatLE(hold + 20), slot]);
        }

        groups.set(bank.readUInt32LE(node + 16), holds);
    }

    for (const { action, lock } of spectral) {
        const guid = `${(0x4D_00_00_00 + action).toString(16)}-4110-4e1a-93a2-13491d08a9ed`;
        let hash = 0x81_1C_9D_C5;

        for (const byte of Buffer.from(`AsNode/${guid}`)) {
            hash = Math.imul(hash ^ byte, 0x01_00_01_93) >>> 0;
        }

        const holds = groups.get(hash);

        if (action === 3_017) {
            assert.equal(holds, undefined);
            continue;
        }

        assert.ok(holds?.length && holds[0][0] > lock, `${action}: no contact or no dodge window`);
        groups.set(action, holds);
    }

    assert.ok([...groups.values()].some((holds) => holds.length === 1 && holds[0].join() === '0,6,22'));
    assert.deepEqual(groups.get(3_002), [[99, 104, 22]]);
    assert.deepEqual(groups.get(3_004), [[112, 114, 22]]);
    assert.deepEqual(groups.get(3_014), [[26, 30, 1], [37, 41, 1]]);
    assert.deepEqual(groups.get(3_022), [[34, 40, 9], [80, 85, 9]]);
    assert.deepEqual(groups.get(3_024), [[25, 35, 11]]);
    assert.deepEqual(groups.get(3_026), [[78, 85, 10], [128, 130, 3]]);
    assert.deepEqual(groups.get(3_029), [[52, 57, 22]], 'the staff stays heavy through the f55 landing');
    assert.deepEqual(groups.get(3_027), [[57, 59, 3]]);
    assert.deepEqual(groups.get(3_034), [[35, 40, 2], [45, 50, 9], [62, 67, 2], [84, 89, 9]]);
});
