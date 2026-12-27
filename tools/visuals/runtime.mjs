/* Validate converted assets and upgrade the private combat graph, never the original overlay. */
import { crc32 } from 'node:zlib';
import { spectral } from '../../encounter/src/margit-moves.ts';

const staff = new Set(['Attack', 'Attack_Ed', 'Attack_1', 'Attack_2', 'Attack_3', 'Attack_3_Ed',
    'Attack_Jump_St', 'Attack_Jump_Fa', 'Attack_Jump', 'Attack_Jump_Ed']);
// Native leaf names (including the two Damege spellings), not AS command aliases.
const reactions = new Set(`Appear Appear_1
Damage_B Damage_BR Damage_F Damage_L Damage_L_Cba Damage_R Damage_R_Cba Damege_LF Damege_RF
Die Falling GuardShock GuardShockQuick Intimidation Intimidation_1 Intimidation_2
Jump Jump_Ed Jump_St Landing QuickTurn_L_270 QuickTurn_R_270 Repel
Run_F Run_F_Slow Run_Lean_L Run_Lean_L_Slow Run_Lean_R Run_Lean_R_Slow
Search SideWalk_L SideWalk_R Sleep Step_B Step_B_Ed Step_L Step_L_Ed Step_R Step_R_Ed
Stun_Air_B_Lp Stun_Air_C_Lp Stun_Air_Lp Stun_Air_St Stun_B_Lp Stun_C_Lp Stun_Ed
Stun_Land Stun_Land_B Stun_Land_C Stun_Lp Stun_St Turn_L_270 Turn_R_270
Wait Walk_B Walk_BL Walk_BR Walk_F Walk_FL Walk_FR Walk_LF Walk_RB Walk_St`.split(/\s+/u));
const moves = new Map(spectral.map((move) => [move.action === 3_017 ? 'MargitThrow3017' : move.command.slice(2), move]));
// Authored recovery-crouch beats: a leap slam settles low, a capped string drops into its combo-end crouch.
const settles = new Set(['MargitSettleCrouch', 'MargitSettleRise']);

/**
 * Resolve an in-file pointer to a length-prefixed BFRES name.
 *
 * @param {Buffer} data - Decoded resource.
 * @param {number} field - Address of the pointer.
 * @returns {string} Nonempty name.
 */
function nameAt(data, field) {
    const start = Number(data.readBigUInt64LE(field));
    const length = data.readUInt16LE(start);

    if (!length || data[start + 2 + length] !== 0) {
        throw new Error('Expected an intact BFRES name table.');
    }

    return data.toString('utf8', start + 2, start + 2 + length);
}

/**
 * Check both the character rig and the anchors used by the native actor.
 *
 * @param {Buffer} data - Body BFRES.
 * @param {string} model - Registered model name.
 * @returns {Set<string>} Valid joint names for the private clips.
 */
function rig(data, model) {
    const mesh = data.readUInt32LE(40);
    const skeleton = data.readUInt32LE(mesh + 24);
    const table = data.readUInt32LE(skeleton + 16);
    const count = data.readUInt16LE(skeleton + 56);

    if (data.toString('ascii', mesh, mesh + 4) !== 'FMDL' || data.toString('ascii', skeleton, skeleton + 4) !== 'FSKL'
        || count !== 301 || table + count * 88 > data.length || nameAt(data, mesh + 8) !== model) {
        throw new Error(`Expected ${model} with the full 301-joint combat rig, not a bare conversion (found ${count} joints).`);
    }

    const bones = new Set();

    for (let i = 0; i < count; i++) {
        const entry = table + i * 88;
        const parent = data.readInt16LE(entry + 34);
        const name = nameAt(data, entry);

        if (parent < -1 || parent >= i || bones.has(name)) {
            throw new Error(`Invalid parent or duplicate joint ${name} in the 301-joint combat rig.`);
        }

        bones.add(name);
    }

    for (const name of ['Weapon_R', 'Arm_2_R', 'R_Wand', 'L_Spear', 'L_Dagger', 'L_Sword', 'L_Hammer']) {
        if (!bones.has(name)) {
            throw new Error(`The full 301-joint combat rig requires anchor ${name}.`);
        }
    }

    return bones;
}

/**
 * Check the clip table and the spectral dispatch contract against the active rig.
 *
 * @param {Buffer} data - Animation BFRES.
 * @param {Set<string> | Map<string, object>} expected - Required clip names.
 * @param {Set<string>} bones - Full combat rig.
 */
function bank(data, expected, bones) {
    const count = expected.size;
    const table = data.readUInt32LE(88);
    const clips = new Set();

    if (data.readUInt16LE(226) !== count || table + count * 80 > data.length) {
        throw new Error(`Expected ${count} skeletal clips; found ${data.readUInt16LE(226)}.`);
    }

    for (let i = 0; i < count; i++) {
        const entry = table + i * 80;
        const name = nameAt(data, entry + 8);
        const tracks = data.readUInt32LE(entry + 40);
        const size = data.readUInt16LE(entry + 76);

        if (data.toString('ascii', entry, entry + 4) !== 'FSKA' || !expected.has(name) || clips.has(name) || !size
            || size > bones.size || tracks + size * 56 > data.length) {
            throw new Error(`Expected ${count} unique FSKA clips with joint tracks; invalid clip ${name}.`);
        }

        clips.add(name);
        const joints = new Set();

        for (let j = 0; j < size; j++) {
            const joint = nameAt(data, tracks + j * 56);

            if (!bones.has(joint) || joints.has(joint)) {
                throw new Error(`Clip ${name} references an unknown or duplicate joint: ${joint}. Use banks for this rig.`);
            }

            joints.add(joint);
        }

        if (expected === moves) {
            const move = moves.get(name);

            if (data.readUInt32LE(entry + 64) !== move.end || !joints.has('L_Spear')
                || !joints.has(move.weapon === 'Staff' ? 'R_Wand' : `L_${move.weapon}`)) {
                throw new Error(`Incompatible spectral clip ${name}. Check the command, final frame, weapon and L_Spear tracks.`);
            }
        }
    }
}

/**
 * Validate the active SARC directory, not orphaned strings from older packs.
 *
 * @param {Buffer} data - Decompressed actor pack.
 * @param {string} actor - Registered actor.
 * @param {string[]} links - Resource references required in live members.
 */
function pack(data, actor, links) {
    const count = data.readUInt16LE(26);
    const names = 40 + count * 16;
    const payload = data.readUInt32LE(12);
    const required = new Set(links);
    let found = false;

    if (data.toString('ascii', 0, 4) !== 'SARC' || data.readUInt32LE(8) !== data.length
        || data.toString('ascii', 20, 24) !== 'SFAT' || data.toString('ascii', names - 8, names - 4) !== 'SFNT'
        || names >= payload || payload >= data.length) {
        throw new Error(`Expected an intact SARC pack for ${actor}.`);
    }

    for (let i = 0; i < count; i++) {
        const entry = 32 + 16 * i;
        const start = names + 4 * data.readUIntLE(entry + 4, 3);
        const end = data.indexOf(0, start);
        const first = payload + data.readUInt32LE(entry + 8);
        const last = payload + data.readUInt32LE(entry + 12);

        if (end < start || end >= payload || first >= last || last > data.length) {
            throw new Error(`Invalid SARC member ${i} in ${actor}.`);
        }

        const member = data.subarray(first, last);

        if (data.toString('ascii', start, end).startsWith(`Actor/${actor}.`) && member.toString('ascii', 0, 2) === 'YB') {
            found = true;
        }

        for (const key of required) {
            if (member.includes(`${key}\0`)) {
                required.delete(key);
            }
        }
    }

    if (!found || required.size) {
        throw new Error(`Expected SARC actor ${actor} with ${found ? [...required].join(', ') : `Actor/${actor} parameters`}.`);
    }
}

/**
 * Append an ASB 0x41b integer selector to the converted clone. The ten staff leaves
 * stay put; only WeaponAttack's child changes. The old board is not safe to grow in place.
 *
 * @param {Buffer} source - Original decompressed clone graph.
 * @param {string[]} commands - Ordered private commands.
 * @returns {Buffer} Updated decompressed graph.
 */
function routeSpectral(source, commands) {
    // The four trailing settle bodies have no pointers. Never relocate an unknown graph.
    if (crc32(source) !== 0xF8_81_20_90) {
        throw new Error('Expected the converted 291-node Margit graph or its MargitAction upgrade.');
    }

    const routes = spectral.filter(({ weapon }) => weapon !== 'Staff');
    const pool = source.readUInt32LE(60);
    const table = source.readUInt32LE(24);
    const board = source.readUInt32LE(56);
    const selector = table + 291 * 36;
    const body = pool + 36;
    const count = routes.length + 1;
    const nextBoard = body + 32 + count * 16;
    const strings = nextBoard + 128;
    const variable = 'MargitAction\0';
    const out = Buffer.alloc(strings + source.length - pool + variable.length);

    source.copy(out, 0, 0, selector);
    source.copy(out, selector + 36, selector, pool);

    for (let i = 287; i <= 290; i++) {
        const field = table + 36 * i + 8;

        out.writeUInt32LE(source.readUInt32LE(field) + 36, field);
    }

    out.writeUInt32LE(292, 20);
    out.writeUInt32LE(291, source.readUInt32LE(table + 5 * 36 + 8) + 40);
    const header = [0x01_01_00_08, 0, body, 0, 2, 0x4E_00_17_21, 0x4A_BB_CB_B8, 0x21_B9_E8_81, 0xEF_1D_AF_6A];

    for (const [i, word] of header.entries()) {
        out.writeUInt32LE(word, selector + 4 * i);
    }

    out.writeUInt32LE(0x80_00_00_01, body);
    out.writeUInt32LE(1, body + 12);
    out.writeUInt32LE(count * 0x01_00_00_01, body + 24);
    out.writeUInt32LE(count * 0x01_00_01_00, body + 28);

    for (let i = 0; i < count; i++) {
        const child = body + 32 + count * 4 + i * 12;
        const move = routes[i];
        const entry = move && source.readUInt32LE(16) + (45 + commands.indexOf(move.command)) * 48;
        const leaf = entry ? source.readUInt32LE(entry + 44) : 8;

        out.writeUInt32LE(child, body + 32 + i * 4);
        out.writeUInt32LE(move?.action ?? 0, child + 4);
        out.writeUInt32LE(leaf, child + 8);

        if (move?.action === 3_004) {
            // 5033 branches to 3020. Its old staff event at f112–114 is not a melee judge.
            const node = table + leaf * 36;
            const link = source.readUInt32LE(node + 8) + 40;

            out.writeUInt16LE(0x03_00, node + 2);
            out.fill(0, link, link + 12);
        }
    }

    // Insert a second integer reference and initial value after Inputint, before the other types.
    out.writeUInt32LE(nextBoard, 56);
    source.copy(out, nextBoard, board, board + 60);
    source.copy(out, nextBoard + 64, board + 60, board + 92);
    source.copy(out, nextBoard + 100, board + 92, board + 120);
    out.writeUInt16LE(2, nextBoard + 8);
    out.writeUInt32LE(source.length - pool, nextBoard + 60);

    for (let i = 16; i < 56; i += 8) {
        out.writeUInt16LE(source.readUInt16LE(board + i + 2) + 1, nextBoard + i + 2);
        out.writeUInt32LE(source.readUInt32LE(board + i + 4) + 4, nextBoard + i + 4);
    }

    out.writeUInt32LE(strings, 60);
    out.writeUInt32LE(out.length - strings, 96);
    source.copy(out, strings, pool);
    out.write(variable, out.length - variable.length);

    return out;
}

/**
 * Resolve the sorted, live AS command table.
 *
 * @param {Buffer} data - Decompressed ASB.
 * @returns {Buffer | undefined} Replacement graph only when the selector is missing.
 */
function graph(data) {
    const table = data.readUInt32LE(16);
    const strings = data.readUInt32LE(60);
    const commands = spectral.map((move) => move.command).sort();
    const aliases = new Map([['Z_ProbeQuickTurn', 180], ['Z_ProbeWalk', 66], ['Z_ResumeRun', 128],
        ['Z_SettleCrouch', 287], ['Z_SettleHold', 288], ['Z_SettleIdle', 289], ['Z_SettleRise', 290]]);

    commands.push(...aliases.keys());

    if (data.toString('ascii', 0, 4) !== 'ASB ' || data.readUInt32LE(12) !== 45 + commands.length) {
        throw new Error(`Expected an ASB with 45 native and ${commands.length} private commands.`);
    }

    for (const [i, command] of commands.entries()) {
        const entry = table + (45 + i) * 48;
        const start = strings + data.readUInt32LE(entry);

        if (data.toString('ascii', start, start + command.length + 1) !== `${command}\0`) {
            throw new Error(`Missing or misplaced ASB command ${command}.`);
        }

        if (aliases.has(command) && data.readUInt32LE(entry + 44) !== aliases.get(command)) {
            throw new Error(`Incorrect donor node for ASB alias ${command}.`);
        }
    }

    if (!data.includes('MargitAction\0', strings)) {
        return routeSpectral(data, commands);
    }
}

/**
 * Require live native contact events, excluding the projectile-only command.
 *
 * @param {Buffer} data - Decompressed BAEV.
 */
function events(data) {
    const nodes = data.readUInt32LE(288);
    const count = data.readUInt32LE(296);
    const collision = data.indexOf('AtCollision\0');
    const hashes = new Set();

    if (data.toString('ascii', 0, 4) !== 'BFFH' || collision === -1 || nodes + count * 24 > data.length) {
        throw new Error('Expected a complete BAEV (BFFH) with AtCollision events.');
    }

    for (let i = 0; i < count; i++) {
        const node = nodes + 24 * i;
        const event = data.readUInt32LE(node);

        if (data.readUInt32LE(event) === collision && data.readUInt32LE(event + 32)) {
            hashes.add(data.readUInt32LE(node + 16));
        }
    }

    for (const { action, command } of spectral) {
        let hash = 0x81_1C_9D_C5;

        for (const byte of Buffer.from(`AsNode/${(0x4D_00_00_00 + action).toString(16)}-4110-4e1a-93a2-13491d08a9ed`)) {
            hash = Math.imul(hash ^ byte, 0x01_00_01_93) >>> 0;
        }

        if (hashes.has(hash) !== (action !== 3_017)) {
            throw new Error(`Incorrect AtCollision event binding for ${command}. Use the event bank matching this ASB.`);
        }
    }
}

/**
 * Attach checks to the existing visual stage; the body precedes its banks.
 *
 * @param {string} model - Registered body name.
 * @returns {Map<string, (data: Buffer) => Buffer | void>} Checks or upgrades keyed by runtime path.
 */
function combat(model) {
    const boss = 'Enemy_M2611da7a_MargitFight';
    const dagger = 'Obj_M2611da7a_MargitDagger';
    const attack = 'M2611da7a_MargitFight_A0';
    const reaction = 'M2611da7a_Rct';
    const special = 'M2611da7a_Spc';
    const settle = 'M2611da7a_Sctl';
    let bones;

    return new Map([
        [`romfs/Model/${model}.${model}.bfres.zs`, (data) => {
            bones = rig(data, model);
        }],
        [`romfs/Model/${attack}.anim.bfres.zs`, (data) => bank(data, staff, bones)],
        [`romfs/Model/${reaction}.anim.bfres.zs`, (data) => bank(data, reactions, bones)],
        [`romfs/Model/${special}.anim.bfres.zs`, (data) => bank(data, moves, bones)],
        [`romfs/Model/${settle}.anim.bfres.zs`, (data) => bank(data, settles, bones)],
        [`romfs/Pack/Actor/${boss}.pack.zs`, (data) => pack(data, boss, [attack, reaction, special, settle, `${reaction}.root.asb`])],
        [`romfs/Pack/Actor/${dagger}.pack.zs`, (data) => pack(data, dagger, [])],
        [`romfs/AS/${reaction}.root.asb.zs`, graph],
        [`romfs/AnimationEvent/AsNode/${reaction}.root.baev.zs`, events],
    ]);
}

export { combat, reactions, settles, staff };
