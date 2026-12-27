import assert from 'node:assert/strict';
import test from 'node:test';
import { api, actors, caps, game, host, link, live, loadEntry, plays, reset, save, tick, writes } from './entry-host.mjs';

let water;
const readings = [];
const attestations = [];
const evidence = {
    checkedFrame: 17,
    confirmed: true, screenshot: 'fixture-frame-17', field: 'fresh adult field; no scripted events',
    actors: 'field-wide Big Poe query empty', completionFlags: '01-10 inspected against fixture save',
};

/**
 * Submit the fixture evidence to the validation entry point.
 *
 * @param {string} trigger - Requested challenge mode.
 * @returns {boolean} Whether the evidence was accepted.
 */
function attest(trigger = 'auto') {
    return globalThis.margitTrial.attest({ ...evidence, trigger });
}

const flag = 'HavePlayedEvent.Dm_Awake_Water';

game.flags = {
    /**
     * Report only an available water-event flag.
     *
     * @param {string} name - Flag identifier.
     * @returns {boolean} Whether the flag has a non-null value.
     */
    has: (name) => name === flag && water !== null && water !== undefined,
    /**
     * Return the configured water flag without inventing other flags.
     *
     * @param {string} name - Flag identifier.
     * @returns {number|null|undefined} Fixture value or null for another flag.
     */
    get: (name) => name === flag ? water : null,
};
/**
 * Resolve only the controlled player handle.
 *
 * @param {object} actor - Native actor handle.
 * @returns {object|null} Player snapshot or null for an unknown handle.
 */
actors.info = (actor) => actor === link.actor ? link : null;
/**
 * Collect field observations and accepted attestations separately.
 *
 * @param {string} label - Log event name.
 * @param {string} json - Serialized evidence accompanying a validation event.
 */
api['longshot/log'].default.info = (label, json) => {
    if (label === 'Margit trial field') {
        readings.push(JSON.parse(json));
    }

    if (label === 'Margit trial attestation') {
        attestations.push(JSON.parse(json));
    }
};

const world = api['longshot/world'];
const ray = world.ray;
let noGround = false;

/**
 * Optionally remove ground at the summon point.
 *
 * @param {object} from - Probe origin.
 * @returns {Promise<object>} Miss at the disabled point or the original ground result.
 */
world.ray = (from) => noGround && from.x === -90 ? Promise.resolve({ hit: false }) : ray(from);
/**
 * Enable the operator-only validation path.
 *
 * @returns {boolean} True for the trial fixture.
 */
api['longshot/dev'].default.enabled = () => true;
await loadEntry('../encounter/src/margit.ts');

/**
 * Reset evidence and place the adult player near the trial marker.
 *
 * @param {number|null|undefined} value - Simulated water flag.
 */
function enter(value) {
    reset();
    readings.length = 0;
    attestations.length = 0;
    water = value;
    noGround = false;
    host.map = 'HyruleField_Adult';
    host.connected = false;
    link.actor = {};
    link.position = { x: -75, y: 146.45, z: 74 };
}

/**
 * Cross the invitation zone and advance through the summon delay.
 *
 * @returns {Promise<void>} Resolves after the spawn opportunity.
 */
async function summon() {
    link.position = { ...link.position, x: -73 };
    await tick(3);
    link.position = { ...link.position, x: -75 };
    await tick(55);
    game.update.fire({ dt: 25 });
    await tick(5);
}

for (const [value, scene] of [[0, 'HyruleField_Adult_WithLakeHyliaDrained'], [1, 'HyruleField_Adult']]) {
    test(`Trial: record the actual water flag ${value}, then permit a staff summon`, async () => {
        enter(value);
        assert.equal(attest(), true);
        await summon();
        assert.equal(readings[0]?.water, value);
        assert.equal(readings[0].map, 'HyruleField_Adult');
        assert.equal(readings[0].expectedScene, scene);
        assert.deepEqual([...live.values()].map((a) => a.file), ['Enemy_M2611da7a_MargitFight']);
        assert.equal(attestations[0].water, value);
        assert.equal(attestations[0].screenshot, evidence.screenshot);
        assert.equal(attestations[0].checkedFrame, 17);
        assert.equal(attestations[0].frame, 20);
        assert.equal(attestations[0].trigger, 'auto');
    });
}

const fightRules = [
    { scale: 1, max: 4, where: { source: { type: 'Enemy_M2611da7a_MargitFight' } } },
    { scale: 1, max: 4, where: { source: { type: 'Obj_M2611da7a_MargitDagger' } } },
];

test('Trial: damage protection requires an attested duel, is reversible and never crosses a reload', async () => {
    enter(1);
    const trial = globalThis.margitTrial;

    assert.equal(typeof trial.setInvincible, 'function');
    assert.equal(trial.setInvincible(true), false);
    assert.equal(attest(), true);
    assert.equal(trial.setInvincible('false'), false);
    assert.equal(trial.setInvincible(true), true);
    assert.equal(caps.size, 0, 'arming the trial must not protect exploration');
    assert.equal(trial.invincible, false);
    await summon();
    assert.equal(trial.invincible, true);
    assert.equal(trial.setInvincible(true), true);
    assert.deepEqual([...caps].map((cap) => cap.rule), [...fightRules, { max: 0, last: true }]);
    assert.equal(trial.setInvincible(false), true);
    assert.equal(trial.invincible, false);
    assert.deepEqual([...caps].map((cap) => cap.rule), fightRules);
    assert.equal(trial.setInvincible(true), true);
    save.loaded.fire();
    assert.equal(trial.invincible, false);
    assert.equal(caps.size, 0);
    assert.equal(trial.setInvincible(true), false);
    assert.equal(attest(), true);
    await summon();
    assert.deepEqual([...caps].map((cap) => cap.rule), fightRules, 'the next ordinary duel takes damage');
    assert.equal(trial.setInvincible(true), true);
    game.mapLoading.fire();
    assert.equal(caps.size, 0);
});

test('Trial: a withdrawal retires the zero-damage rule without needing a new map', async () => {
    enter(1);
    assert.equal(attest(), true);
    await summon();
    assert.equal(globalThis.margitTrial.setInvincible(true), true);
    assert.deepEqual([...caps].map((cap) => cap.rule), [...fightRules, { max: 0, last: true }]);
    link.position = { ...link.position, x: -40 };
    await tick(1);
    assert.equal(caps.size, 0);
});

test('Trial: missing water flag is unknown, not a drained scene', async () => {
    enter(null);
    assert.equal(attest(), false);
    await tick(5);
    assert.equal(readings[0]?.water, null);
    assert.equal(readings[0].expectedScene, null);
    water = 1;
    await tick(1);
    assert.equal(readings.at(-1).water, 1);
});

test('Trial: distant Poe blocks entry, cancels a fight and is never removed by cleanup', async () => {
    enter(1);
    const poe = {
        key: 'poe', file: 'Enemy_Poe_Big', life: 8, visible: true, behaviour: 'Chase', target: link.actor,
        position: { x: 10, y: 146, z: 74 }, velocity: { x: -4, y: 0, z: 0 },
    };

    live.set(poe.key, poe);
    assert.equal(attest(), false);
    await summon();
    assert.deepEqual(plays, []);
    assert.deepEqual(writes, []);
    assert.equal(readings[0]?.poes[0].targetKey, 'link');
    assert.equal(readings[0].poes[0].behaviour, 'Chase');
    assert.deepEqual(readings[0].poes[0].position, poe.position);
    assert.ok(live.delete(poe.key));
    await tick(60);
    assert.equal(live.size, 0);
    assert.equal(attest(), true);
    await summon();
    const first = [...live.keys()][0];

    assert.ok(first);
    live.set(poe.key, poe);
    await tick(1);
    assert.deepEqual([...live.values()], [poe]);
    assert.deepEqual(writes, ['margit.intro']);
    assert.ok(live.delete(poe.key));
    await tick(190);
    assert.equal(attest(), true);
    await summon();
    assert.equal(live.size, 1);
    assert.ok(!live.has(first));
    assert.deepEqual(writes, ['margit.intro']);
});

test('Trial: a fresh ZL gesture starts an in-session rematch after a win', async () => {
    enter(1);
    host.connected = true;
    assert.equal(attest('zl'), true);
    host.zl = false;
    await summon();
    assert.equal(live.size, 0, 'a released ZL never summons');

    host.zl = true;
    await tick(60);
    game.update.fire({ dt: 25 });
    await tick(5);
    assert.equal(live.size, 1);
    const first = live.values().next().value;

    assert.ok(first);
    assert.equal(globalThis.margitTrial.setInvincible(true), true);
    assert.equal(globalThis.margitTrial.invincible, true);
    actors.died.fire(first);
    await tick(1);
    assert.equal(globalThis.margitTrial.invincible, false, 'a victory retires its combat protection');
    await tick(610);
    assert.equal(live.size, 0, 'a held ZL never auto-restarts the cleared trial');

    host.zl = false;
    await tick(5);
    host.zl = true;
    await tick(60);
    game.update.fire({ dt: 25 });
    await tick(5);
    assert.equal(live.size, 1, 'a fresh targeting hold starts an in-session rematch');
    assert.ok(!live.has(first.key));
    assert.equal(globalThis.margitTrial.invincible, false, 'protection is scoped to one attempt');
});

test('Trial: standing in the ring after a win does not auto-restart; re-entry rearms the visit', async () => {
    enter(1);
    assert.equal(attest(), true);
    await summon();
    const first = live.values().next().value;

    assert.ok(first);
    actors.died.fire(first);
    await tick(610);
    assert.equal(live.size, 0);
    assert.deepEqual(writes, ['margit.intro', 'margit.cleared', 'margit.rematch']);
    await tick(120);
    assert.equal(live.size, 0, 'a cleared visit stays cleared while the player remains in the ring');
    await summon();
    assert.equal(live.size, 1, 'leaving and re-entering the ring rearms the automatic trial');
    assert.ok(!live.has(first.key));
});

test('Trial: automatic entry still checks stance, targeting, occupancy, collision and ground', async () => {
    enter(0);
    const ring = link.position;

    for (const [obj, key, invalid] of [
        [host, 'age', 'child'], [host, 'target', {}], [link, 'position', { ...ring, x: -73.9 }],
        [link, 'onGround', false], [link, 'velocity', { x: 0.12, y: 0, z: 0 }],
    ]) {
        enter(0);
        assert.equal(attest(), true);
        const before = obj[key];

        obj[key] = invalid;
        await tick(58);
        obj[key] = before;
        assert.deepEqual(plays, [], key);
    }

    enter(0);
    assert.equal(attest(), true);
    live.set('other', { key: 'other', file: 'Enemy_Tektite_Blue', position: { ...ring, x: -110 } });
    await summon();
    assert.deepEqual(plays, []);
    assert.ok(live.delete('other'));
    enter(0);
    assert.equal(attest(), true);
    host.obstructions = [{ position: ring }];
    await summon();
    assert.deepEqual(plays, []);
    enter(1);
    assert.equal(attest(), true);
    noGround = true;
    await summon();
    assert.deepEqual(plays, []);
    assert.equal(live.size, 0);
    assert.deepEqual(writes, []);
});

test('Trial: an empty scan alone never clears either trigger', async () => {
    enter(1);
    await summon();
    host.connected = true;
    host.zl = false;
    await tick(10);
    host.zl = true;
    await tick(90);
    assert.deepEqual(plays, []);
    assert.deepEqual(writes, []);
    assert.equal(live.size, 0);
    assert.equal(readings[0].pursuit, 'unknown');
});

test('Trial: rail movement, damage and missed actor frames never release a hunt veto', async (t) => {
    enter(1);
    const poe = { actor: {}, key: 'chase', file: 'Enemy_Poe_Big', position: { x: 100, y: 145, z: 150 }, behaviour: 'WalkBackwards' };
    let animation = 'BackWalk';

    t.mock.method(actors, 'animation', () => [{ name: animation }]);
    live.set(poe.key, poe);
    await tick(3);
    assert.equal(readings.at(-1).pursuit, 'chase');
    assert.equal(readings.at(-1).poes[0].animation, 'BackWalk');
    animation = 'SmallDamage';
    poe.behaviour = 'RailMove';
    await tick(1);
    assert.equal(readings.at(-1).pursuit, 'chase');
    poe.behaviour = null;
    await tick(1);
    assert.equal(readings.at(-1).pursuit, 'unknown');
    assert.ok(live.delete(poe.key));
    await tick(120);
    assert.equal(readings.at(-1).pursuit, 'unknown');
    assert.deepEqual(plays, []);
    assert.deepEqual(writes, []);
});

test('Trial: evidence is mandatory, and a gesture attestation never enables auto-entry', async () => {
    enter(1);
    host.connected = true;

    for (const key of ['screenshot', 'field', 'actors', 'completionFlags', 'checkedFrame']) {
        assert.equal(globalThis.margitTrial.attest({ ...evidence, trigger: 'zl', [key]: undefined }), false, key);
    }

    assert.equal(globalThis.margitTrial.attest({ ...evidence, trigger: 'zl', checkedFrame: 21 }), false);
    assert.equal(globalThis.margitTrial.attest({ ...evidence, trigger: 'zl', confirmed: false }), false);
    assert.equal(attestations.length, 0);
    assert.equal(attest('zl'), true);
    await tick(95);
    assert.deepEqual(plays, []);
    host.zl = true;
    await tick(60);
    assert.deepEqual(plays, ['audio/intro.wav', 'audio/phase1.ogg']);
    game.update.fire({ dt: 25 });
    await tick(5);
    assert.equal(live.size, 1);
});

test('Trial: save loads and ambiguous Poe sightings invalidate operator clearance', async () => {
    enter(1);
    assert.equal(attest(), true);
    save.loaded.fire();
    await summon();
    assert.deepEqual(plays, []);
    assert.equal(attest(), true);
    live.set('poe', { actor: {}, key: 'poe', file: 'Enemy_Poe_Big', position: { x: -160, y: 146, z: 74 } });
    await tick(1);
    live.delete('poe');
    await summon();
    assert.deepEqual(plays, []);
});

test('Trial: changing water state invalidates the attestation; fresh checks are required', async () => {
    enter(0);
    assert.equal(attest(), true);
    water = 1;
    await summon();
    assert.deepEqual(plays, []);
    assert.equal(attest(), true);
    await summon();
    assert.equal(live.size, 1);
});

test('Trial: Link\'s companions and gear pass both occupancy scans, not strangers or loose gear', async (t) => {
    enter(0);
    const position = { ...link.position, y: 147.6 };
    const files = ['Npc_Navi', 'CameraXLinkControl', 'EventCamera', 'PlayerCamera',
        'Weapon_Sword_Kokiri', 'Weapon_Sheath_Kokiri', 'Weapon_Shield_Deku'];

    t.after(() => {
        reset();
        live.clear();
    });

    for (const file of files) {
        live.set(file, { key: file, file, position });
    }

    host.obstructions = files.map((actorKey) => ({ actorKey, position }));
    assert.equal(attest(), true);
    await tick(58);
    game.update.fire({ dt: 25 });
    await tick(6);
    assert.ok([...live.values()].some((a) => a.file === 'Enemy_M2611da7a_MargitFight'));
    live.set('other', { key: 'other', file: 'Npc_Kokiri', position });
    await tick(1);
    assert.ok(![...live.values()].some((a) => a.file === 'Enemy_M2611da7a_MargitFight'));
    assert.ok(live.delete('other'));

    for (const file of ['Obj_CameraWall', 'Weapon_Sword_Kokiri', 'Weapon_Arrow_Normal']) {
        enter(0);
        live.set('unowned', { key: 'unowned', file, position: { ...position, x: -90 } });
        assert.equal(attest(), true);
        await tick(58);
        assert.deepEqual(plays, [], file);
        live.delete('unowned');
    }
});

test('Trial: distant None/Wait streaming does not revoke clearance, but a distant rail attack does', async (t) => {
    enter(0);
    let animation = 'Wait';

    t.mock.method(actors, 'animation', () => [{ name: animation }]);
    const poe = {
        actor: {}, key: 'poe', file: 'Enemy_Poe_Big', behaviour: 'None', target: null,
        position: { x: -114.48, y: 154.16, z: 175.05 }, velocity: { x: 0, y: 0, z: 0 },
    };

    t.after(() => {
        reset();
        live.delete(poe.key);
    });
    live.set(poe.key, poe);
    assert.equal(attest(), true);
    await tick(3);
    assert.equal(readings.at(-1).pursuit, 'idle-distant');
    live.delete(poe.key);
    await tick(55);
    game.update.fire({ dt: 25 });
    await tick(6);
    assert.equal(live.size, 1);
    live.set(poe.key, poe);
    await tick(2);
    assert.equal(live.size, 2);
    animation = 'BackWalk';
    await tick(1);
    assert.deepEqual([...live.values()], [poe]);
    assert.equal(readings.at(-1).pursuit, 'chase');
    assert.equal(attest(), false);
    animation = 'Wait';
    poe.position = { x: -116, y: 146, z: 74 };
    assert.equal(attest(), false);
    poe.position.x = -200;
    poe.velocity.z = 1;
    assert.equal(attest(), false);
    poe.velocity.z = 0;
    poe.target = link.actor;
    assert.equal(attest(), false);
});
