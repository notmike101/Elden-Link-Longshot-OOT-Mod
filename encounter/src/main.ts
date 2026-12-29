import { has, NewerDataError, QuotaError } from 'longshot';
import type { Actor, ActorDamage, ActorGuard, ActorInfo, GameState, PlayerState, Voice } from 'longshot';
import actors from 'longshot/actors';
import game from 'longshot/game';
import { pad } from 'longshot/input';
import log from 'longshot/log';
import player from 'longshot/player';
import { actorLife, damageDealt, damageTaken } from 'longshot/rules';
import { save } from 'longshot/storage';
import { overlap, ray } from 'longshot/world';
import { Cast } from './cast.ts';
import { Duel, bearing, distance, encounterKeys, margitCenter, margitRadius, margitReserve, spells } from './duel.ts';
import type { Point, Technique } from './duel.ts';
import { Sigil, Boundary, Apparition, DuelView } from './effects.ts';
import { hud } from './hud.tsx';
import { reset as resetAudio, playIntro, playBark, startPhase1, playVictory, playDeath, startPhase2 } from './margit-audio.ts';
import { daggerType } from './margit-shots.ts';
import { clearFlare, dissolve } from './margit-vfx.ts';
import { Score } from './score.ts';

/* Private entry integration: supply the registered actor type and a fresh attack
   controller per attempt. Watchman remains the selectable build's default. */
type MargitFight = {
    type: string;
    maxLife: number;
    autoChallenge?: () => boolean;
    // No host-only, behaviour-name or empty-list fallback for unverified live signals.
    fieldStatus: (link: ActorInfo, poes: ReadonlyArray<ActorInfo>) => {
        singlePlayer: boolean;
        onFoot: boolean;
        eventsIdle: boolean;
        noPursuit: boolean;
    } | null;
    createController(
        run: Duel,
        cast: (name: Technique, origin: Point, target: Point) => void,
        bark: (actor: Actor) => void,
    ): MargitController;
};
type MargitController = {
    update(boss: ActorInfo, target: Point, dt: number): void;
    /** Open the one-time hammer opportunity after the phase threshold. */
    phaseTwo?(): void;
    /** Keep only released impacts when disarming a lethal blow. */
    onPlayerDeath?(): void;
    /** Remove the previous update's native attack substitution. */
    revoke?(): void;
    /**
     * Check a native projectile without consuming the contact.
     *
     * @param source - Native damaging actor.
     * @param owner - Owner reported by the native collision.
     * @returns Whether the projectile belongs to this attempt.
     */
    ownsShot?(source: string | null, owner: string | null): boolean;
    guarded?(event: ActorGuard): void;
    damaged?(event: ActorDamage): void;
    clear(): void;
};

const stone = { x: 123, y: 156.54, z: 234 };
let center = stone;
let spawn = { x: 120, y: 156.9, z: 230 };
const margitFile = 'Enemy_M2611da7a_MargitFight';
const margitEntrance = { x: -74, y: 146.45, z: 74 };
const invitationLimit = distance(margitEntrance, margitCenter);
const watchman = {
    title: 'The Gilded Watch', type: ':Watchman', keys: encounterKeys('watch'), maxLife: 24,
    radius: 17,
};
let boss: typeof watchman & Partial<MargitFight> = watchman;
let trialConsumed = false;
let controller: MargitController | undefined;
let dialogue: Voice | undefined;

/**
 * Select Margit once during initialization, before reading the current save.
 *
 * @param fight - Encounter settings and host callbacks.
 * @param fight.type - Registered opponent type.
 * @param fight.maxLife - Expected initial and maximum life.
 * @param fight.createController - Factory for each attempt’s combat controller.
 * @param fight.fieldStatus - Check live field conditions before and during combat.
 * @param fight.autoChallenge - Optional automatic entry for validation runs.
 */
function installMargit({ type, maxLife, createController, fieldStatus, autoChallenge }: MargitFight) {
    if (slot !== 'unread' || boss !== watchman) {
        throw new Error('Select the encounter once, before entering the field');
    }

    spawn = margitCenter;
    center = spawn;
    boss = {
        title: 'Margit, the Fell Omen', keys: encounterKeys('margit'), type, maxLife,
        createController, fieldStatus, autoChallenge, radius: margitRadius,
    };
}

/* Provisional ceiling in unpaused seconds, not the missing-actor tolerance.
   Calibration pending: replace 15 with the production clone's longest zero-HP → died interval plus margin. */
const deathTimeout = 15;
let spawnLife: ReturnType<typeof actorLife.add> | undefined;
let attemptLife = watchman.maxLife;
// Appear took 59 updates in the field. Allow six playable seconds, independent of the longer speech.
const appearanceTimeout = 6;
/* A recorded phase-two fight expired the old three-second band grace mid knockback chain
   while both fighters were fully engaged. Six seconds lets recoil, stagger pins and combo
   re-centre; crossing margitReserve still cancels at once. */
const bossReturnGrace = 6;
const sigil = new Sigil();
const perimeter = new Boundary();
const sign = new Apparition();
const score = new Score();
let duel = new Duel(false);
let slot: 'unread' | 'ready' | 'newer' = 'unread';
let refillOnLoad = true;
// A win unlocks rematches immediately, even if the current slot refuses the write.
let clearRecorded = false;
// A cancelled native spawn can still settle after reset. Never overlap two requests.
let summoning = false;
let checking = false;
let heldCaster: Actor | undefined;
let lossFrozen: Actor | undefined;
let lossHoldArmed = false;
let lossHoldElapsed = 0;
let cap: ReturnType<typeof damageTaken.add> | undefined;
let key: string | null = null;
// save.loaded replaces the Duel, so its identity also identifies this save session.
let pendingDeath: { run: Duel; key: string } | undefined;
// Link can die after the last playable update. Keep his validated frame until adjudication.
let activeLink: { key: string; frame: number; died: boolean; view: DuelView } | undefined;
let deathElapsed: number | undefined;
const resultHold = 4;
const lossFade = 0.4;
/* Bounded backstop for the loss hold: the committed attack's name normally leaves the set
   after the native recovery (~1.5s), but if it never does, freeze anyway once this elapses. */
const lossHoldRecovery = 2.5;
let deathPoint: Point | undefined;
let collapse: { actor: Actor; held: boolean } | undefined;
let bossReturnElapsed = 0;
let wait = 0;
let hold = 0;
let misses = 0;
let notice = '';
let intro = 0;
let total = 0;
let armed = false;
let fbThrowLogged = false;
let skipArmed = false;
let seen = false;
let lastMove = '';
// The committed attacks whose completion the loss hold waits for.
const committedAttack = /^(Weapon|Jump|Repel|Z_MargitStaff|Z_MargitHammer)/;

/**
 * Update the HUD, clearing any omitted rows.
 *
 * @param title - Encounter name or result.
 * @param hint - Instruction or status message.
 * @param life - Current life or progress.
 * @param max - Bar scale, or zero to hide the bar.
 * @param charge - Fraction of a completed summon hold, independent of boss life.
 */
function banner(title = '', hint = '', life = 0, max = 0, charge = 0) {
    Object.assign(hud, { title, hint, life, max, charge, margit: !!boss.createController, opacity: 1 });
}

/**
 * Advance casts and release the caster when the last threat ends.
 *
 * @param dt - Elapsed seconds since the previous update.
 */
function stepWeapons(dt: number) {
    const wasRecovering = duel.recovery > 0;
    const error = duel.stepWeapons(dt);

    if (error) {
        log.warn('cast failed', String(error));
    }

    if (heldCaster && !duel.threat) {
        actors.freeze(heldCaster, false);
        heldCaster = undefined;
    }

    if (!controller && !wasRecovering && duel.recovery) {
        duel.createOpening(duel.recovery);
    }
}

/** Stop tracking combat, restore native movement and remove combat-only effects. */
function endCombat() {
    pendingDeath = undefined;
    activeLink = undefined;
    deathElapsed = undefined;

    spawnLife?.remove();
    spawnLife = undefined;
    bossReturnElapsed = 0;
    controller = undefined;

    if (heldCaster) {
        actors.freeze(heldCaster, false);
    }

    heldCaster = undefined;
    cap?.remove();
    cap = undefined;

    if (key && duel.delay > 0) {
        const boss = actors.list({ key }).at(0);

        if (boss) {
            actors.clearAnimRate(boss.actor, { slot: 0 });
        }

        duel.delay = 0;
    }

    sign.clear();
}

/** Restore the body slot before a skip, reload or transition out of Die. */
function endCollapse() {
    if (collapse?.held) {
        actors.clearAnimRate(collapse.actor, { slot: 0 });
    }

    collapse = undefined;
}

/** Release the loss hold so the next encounter or revive starts unfrozen. */
function releaseLossHold() {
    lossHoldArmed = false;
    lossHoldElapsed = 0;

    if (lossFrozen) {
        actors.freeze(lossFrozen, false);
        lossFrozen = undefined;
    }
}

/** Release any held animation rate and retire this attempt's native actor. */
function removeOpponent() {
    endCollapse();
    releaseLossHold();

    if (key) {
        actors.remove(key);
        key = null;
    }
}

/** Reset the arena, leaving field clearance to the field monitors. */
function clearArena() {
    endCombat();
    perimeter.clear();
    removeOpponent();

    sigil.clear();
    seen = false;
    dialogue = undefined;

    if (boss.createController) {
        resetAudio();
        deathPoint = undefined;
        clearFlare();
    } else {
        score.reset();
    }

    hold = 0;
    wait = 0;
    misses = 0;
    intro = 0;
    total = 0;
    notice = '';
    lastMove = '';
    checking = false;
    armed = false;
    skipArmed = false;
    banner();
}

/** Retire the attempt and report any resource that failed to clear. */
function reset() {
    clearArena();
    const retired = duel;

    duel = retired.reset();

    if (retired.cleanupError !== undefined) {
        log.warn('Encounter cleanup failed', String(retired.cleanupError));
    }
}

game.mapLoading.on(() => {
    trialConsumed = false;
    refillOnLoad = true;
    reset();
});
save.loaded.on(() => {
    trialConsumed = false;
    refillOnLoad = true;
    reset();
    slot = 'unread';
});

/**
 * Restore missing hearts without changing containers or reviving Link.
 *
 * @param link - Living player in the adult Field.
 */
function refillHearts(link: PlayerState) {
    if (link.maxLife && link.life > 0 && link.life < link.maxLife) {
        player.set({ life: link.maxLife });
    }
}

/** Read completion from the current slot, discarding any previous slot's pending write. */
function loadSlot() {
    try {
        duel = Duel.enter(save, boss.keys);
        clearRecorded = duel.cleared;
        slot = 'ready';
    } catch (error) {
        if (!(error instanceof NewerDataError)) {
            throw error;
        }

        log.warn('Newer encounter data', String(error));
        slot = 'newer';
    }
}

/**
 * Write a completion flag without interrupting play on a full save.
 *
 * @param flag - Slot key to set.
 * @returns False if the save quota prevented the write.
 */
function remember(flag: string): boolean {
    try {
        save.set(flag, true);

        return true;
    } catch (e) {
        if (!(e instanceof QuotaError)) {
            throw e;
        }

        log.warn('Mod storage full', flag, String(e));

        return false;
    }
}

/**
 * Cancel the attempt and display a temporary notice at the marker.
 *
 * @param message - Reason shown to the player.
 */
function stop(message: string) {
    reset();
    wait = 3;

    if (!boss.createController) {
        sigil.caption({ ...stone, y: stone.y + 1.8 }, message);
    }

    notice = message;
    log.info(message);
}

/** Start the appropriate introduction and light the arena boundary. */
function introduce() {
    sigil.clear();
    // Margit's phase transition can cut the first speech short even on a winning attempt.
    seen = (!boss.createController && duel.cleared) || save.get(boss.keys.intro) === true;

    if (boss.createController) {
        dialogue = playIntro();
        intro = 24.06;
    } else {
        intro = Math.max(2.4, score.cue('intro'));
    }

    total = intro;
    perimeter.light(center, boss.radius).catch((e) => log.warn('perimeter', String(e)));
    banner(boss.title, 'The earth stirs…');
}

/**
 * Check for a loaded adult field, including the drained-lake variant.
 *
 * @param g - Current world snapshot.
 * @returns Whether the scene supports this encounter.
 */
function adultField(g: GameState): boolean {
    return !g.loading && g.age === 'adult' && (g.map === 'HyruleField_Adult'
        || g.map === 'HyruleField_Adult_WithLakeHyliaDrained');
}

const companions = new Set(['Npc_Navi', 'CameraXLinkControl', 'EventCamera', 'PlayerCamera']);
const props = /^(?:Item|Weapon|Obj)_/;
const playerGear = /^Weapon_(?:(?:Sword|Sheath)_(?:Kokiri|Master|Giant|Biggoron)|Shield_(?:Deku|Hylian|Mirror))$/;
const wornGear = new Set(['Item_Ocarina_Time', 'Item_Ocarina_Time_Holder', 'Weapon_Sheath_070']);

/**
 * Match the fitting to the current equipment actor, not just its slot name.
 *
 * @param a - Ocarina, holder or Master Sword sheath.
 * @param nearby - The same reserve scan, independent of actor order.
 * @returns Whether this fitting is still paired with Link's equipment.
 */
function pairedFitting(a: ActorInfo, nearby: ReadonlyArray<ActorInfo>): boolean {
    const p = a.position;
    const sheath = a.file === 'Weapon_Sheath_070';
    const item = sheath ? 'Weapon_Sword_Master' : 'Item_Ocarina_Time';

    if (!p || !a.rotation || !has('game.flags.text')
        || game.flags.text(sheath ? 'PlayerStatus.EquipWeapon' : 'PlayerStatus.EquipOcarina') !== item) {
        return false;
    }

    // A loose twin reports Carry too. Reject its key even before Link walks away.
    if (nearby.some((other) => other.file === a.file && other.key !== a.key
        && other.position && distance(other.position, center) <= margitReserve)) {
        return false;
    }

    if (a.file === item) {
        return nearby.some((other) => other.file === 'Item_Ocarina_Time_Holder'
            && other.position?.x === p.x && other.position.y === p.y && other.position.z === p.z);
    }

    const other = nearby.find((candidate) => candidate.file === item);
    const q = other?.position;

    if (!other?.rotation || !q || (other.lift && other.lift !== 'carried')) {
        return false;
    }

    if (sheath && nearby.some((candidate) => candidate.file === item && candidate.key !== other.key
        && candidate.position && distance(candidate.position, center) <= margitReserve)) {
        return false;
    }

    // Stowed weapons and the ocarina share position AND rotation with the fitting.
    const samePosition = p.x === q.x && p.y === q.y && p.z === q.z;

    if (samePosition) {
        return a.rotation.yaw === other.rotation.yaw && a.rotation.pitch === other.rotation.pitch
            && a.rotation.roll === other.rotation.roll;
    }

    // With the sword drawn, the two joints are normally up to 0.79 m apart at rest.
    return sheath && Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) <= 1;
}

/**
 * Distinguish companions and nearby equipment from loose reserve actors.
 *
 * @param a - Actor under examination.
 * @param link - Local player actor.
 * @param nearby - Current reserve roster when checking actor ownership.
 * @returns Whether to exempt this actor from the occupancy scan.
 */
function accompaniesLink(a: ActorInfo, link: ActorInfo, nearby?: ReadonlyArray<ActorInfo>): boolean {
    if (companions.has(a.file)) {
        return true;
    }

    /* Once both placement checks pass, recoil can separate carried joints. Props
       are not combatants; their poses or drops must never dissolve the fog. */
    if (activeLink) {
        return props.test(a.file);
    }

    const worn = wornGear.has(a.file);

    if ((!worn && !playerGear.test(a.file)) || !a.position || !link.position) {
        return false;
    }

    if (a.lift && a.lift !== 'carried') {
        return false;
    }

    if (distance(a.position, link.position) > 2 || Math.abs(a.position.y - link.position.y) > 3) {
        return false;
    }

    return !worn || (a.position.y > link.position.y + 0.3
        && pairedFitting(a, nearby ?? actors.list({ near: { position: center, within: margitReserve + 4 } })));
}

const tektites = new Map([['Enemy_Tektite_Blue', 'Blue Tektite'], ['Enemy_Tektite_Red', 'Red Tektite']]);
let lastBlocker: string | undefined;
let lastReason = '';
let fieldHint = '';
let blockingWildlife: string | undefined;

/**
 * Report a new obstruction once per reason and actor.
 *
 * @param reason - Reason for rejecting the site.
 * @param actor - Blocking actor, if identified.
 * @param position - Contact position or actor location.
 * @param actorKey - Native key of the blocker.
 * @returns Rejection result for the calling safety check.
 */
function blocked(reason: string, actor?: ActorInfo, position = actor?.position, actorKey = actor?.key): false {
    blockingWildlife = actor && tektites.get(actor.file);

    if (actorKey !== lastBlocker || reason !== lastReason) {
        lastBlocker = actorKey;
        lastReason = reason;

        if (blockingWildlife) {
            fieldHint = reason === 'near Link\'s path'
                ? `Move away from the ${blockingWildlife}`
                : `Wait for the ${blockingWildlife} to leave`;
        } else if (actor?.file.startsWith('Enemy_') || reason === 'Poe pursuit veto') {
            fieldHint = 'Wait for nearby enemies to leave';
        } else if (actor?.file.startsWith('Item_') || actor?.file.startsWith('Weapon_')) {
            fieldHint = 'Clear loose items from the arena';
        } else if (actor?.file.startsWith('Npc_')) {
            fieldHint = 'Wait for nearby people to leave';
        } else {
            fieldHint = 'Arena blocked • try again when clear';
        }

        log.info('clearing blocked', actor?.file || 'unknown', actorKey ?? '-', 'radius m',
            position ? distance(position, center).toFixed(2) : 'unknown', reason);
    }

    return false;
}

/**
 * Check the closest horizontal approach over the next half-second.
 *
 * @param p - Starting position.
 * @param v - Velocity in metres per second.
 * @param other - Other starting position.
 * @param margin - Required horizontal clearance in metres.
 * @param motion - Velocity of the other body, stationary by default.
 * @returns Whether the predicted separation stays above the margin.
 */
function pathClear(p: Point, v: Point, other: Point, margin: number, motion?: Point): boolean {
    const x = p.x - other.x;
    const z = p.z - other.z;
    const vx = v.x - (motion?.x ?? 0);
    const vz = v.z - (motion?.z ?? 0);
    const speed2 = vx * vx + vz * vz;
    const t = speed2 ? Math.max(0, Math.min(0.5, -(x * vx + z * vz) / speed2)) : 0;

    return Math.hypot(x + vx * t, z + vz * t) > margin;
}

/**
 * Keep the fighter's path outside the Tektite's current sight radius. A hop can
 * land this frame, so predict relative motion for physical clearance, not sight.
 *
 * @param p - Tektite position in the recovery band.
 * @param v - Tektite velocity.
 * @param fighter - Fighter position.
 * @param motion - Fighter velocity.
 * @returns Whether sight and four metres of physical separation stay clear.
 */
function clearOfFighter(p: Point, v: Point, fighter: Point, motion: Point): boolean {
    return pathClear(fighter, motion, p, 15)
        && pathClear(p, v, fighter, 4, motion);
}

const hostileAction = /attack|battle|chase|discover|finding|pursu/iu;

/**
 * Admit only identified, untargeted Tektites clear of both fighters and the ring.
 *
 * @param a - Wildlife candidate in the outer reserve.
 * @param link - Local player actor.
 * @returns Whether the actor can safely remain in the reserve.
 */
function wildlifeClear(a: ActorInfo, link: ActorInfo): boolean {
    // Exact ambient Field files only. No generic Enemy_ exception for quests, bosses or projectiles.
    if (!tektites.has(a.file)) {
        return blocked('foreign reserve actor', a);
    }

    const p = a.position;
    const v = a.velocity;

    if (!p || !v || !a.key || !has('actors.info.target') || !link.position || !link.velocity) {
        return blocked('incomplete wildlife scan', a);
    }

    if (a.target !== null || player.target()?.key === a.key) {
        return blocked('wildlife targeted', a);
    }

    const animation = actors.animation(a.actor)?.[0]?.name;

    // Native action names vary by build. Explicit combat is a veto; an unfamiliar landing is not.
    if (hostileAction.test(a.behaviour ?? '') || hostileAction.test(animation ?? '')) {
        return blocked('wildlife in combat', a);
    }

    /* Keep the whole current body out (EnemyBlock extends 0.85 m). Forecast the root separately:
       extrapolating both the jump and a full extra metre vetoes short hops that land outside the ring. */
    if (distance(p, center) <= margitRadius + 1 || !pathClear(p, v, center, margitRadius)) {
        return blocked('path into playable disk', a);
    }

    if (!clearOfFighter(p, v, link.position, link.velocity)) {
        return blocked('near Link\'s path', a);
    }

    if (key) {
        const opponent = actors.list({ key }).at(0);

        if (!opponent?.position || !opponent.velocity) {
            return blocked('unknown opponent path', a);
        }

        if (opponent.target && actors.info(opponent.target)?.key !== link.key) {
            return blocked('opponent targeting another actor', a);
        }

        if (!clearOfFighter(p, v, opponent.position, opponent.velocity)) {
            return blocked('near Margit\'s path', a);
        }
    }

    return true;
}

/**
 * Check local player identity, pursuit, event and reserve conditions.
 *
 * @param ward - Intercept roaming Tektites during a challenge request or a live duel.
 * @returns True for a clear field, false for a veto or null for unavailable field signals.
 */
function fieldClear(ward = false): boolean | null {
    blockingWildlife = undefined;
    const link = player.actor();

    if (!link || !boss.fieldStatus || (activeLink && activeLink.key !== link.key)) {
        return null;
    }

    const poes = actors.list({ file: 'Enemy_Poe_Big' });
    const status = boss.fieldStatus(link, poes);

    if (!status) {
        return null;
    }

    if (poes.length === 1_024) {
        return blocked('incomplete Poe scan');
    }

    if (!status.noPursuit) {
        return blocked('Poe pursuit veto', poes.length === 1 ? poes[0] : undefined);
    }

    if (!status.singlePlayer || !status.onFoot || !status.eventsIdle) {
        lastReason = '';
        fieldHint = !status.onFoot ? 'Dismount to summon Margit' : 'Come alone and finish nearby events';

        return false;
    }

    return reserveClear(link, ward);
}

/**
 * Reject incomplete scans, foreign occupants and duplicate opponents.
 *
 * @param link - Local player actor.
 * @param ward - Clear Tektites in the full scan, including its advance warning band.
 * @returns Whether the reserve is clear.
 */
function reserveClear(link: ActorInfo, ward = false): boolean {
    // The list's near filter is spherical. Include headroom above the uphill edge, then clip in XZ.
    const nearby = actors.list({ near: { position: center, within: margitReserve + 4 } });

    if (nearby.length === 1_024) {
        return blocked('incomplete reserve scan');
    }

    for (const a of nearby) {
        if (a.key === link.key || a.key === key || duel.ownsCollider(a.key) || accompaniesLink(a, link, nearby)) {
            continue;
        }

        if (!a.position) {
            return blocked('unknown actor position', a);
        }

        /* Intercept arrivals in the 30 m scan, outside the 26 m veto. ModelOnlyLOD
           can acknowledge deletion and wake later. Keep clearing each live sighting;
           never skip the safety checks while native removal is pending. */
        if (ward && tektites.has(a.file)) {
            actors.despawn(a.actor);
        }

        const radius = distance(a.position, center);

        if (radius > margitReserve) {
            continue;
        }

        if (radius <= margitRadius) {
            return blocked('inside playable disk', a);
        }

        if (!wildlifeClear(a, link)) {
            return false;
        }
    }

    const duplicate = actors.list({ file: margitFile, limit: 2 }).find((a) => a.key !== key);

    if (duplicate) {
        return blocked('duplicate opponent', duplicate);
    }

    lastReason = '';

    return true;
}

/**
 * Require a stationary, grounded player in the summon area without a target.
 *
 * @param link - Current player snapshot.
 * @returns Whether the player can start or continue the challenge hold.
 */
function eligibleRing(link: Partial<PlayerState>) {
    const p = link.position;
    const v = link.velocity;

    return !!p && !!v && distance(p, center) <= invitationLimit
        && Math.abs(p.y - center.y) < 5 && Math.hypot(v.x, v.z) <= 0.1
        && player.actor()?.onGround === true && !player.target();
}

/**
 * Probe vertically for terrain and water around a candidate point.
 *
 * @param point - Centre of the six-metre probe.
 * @returns Pending world intersection result.
 */
function ground(point: Point) {
    return ray(
        { ...point, y: point.y + 3 }, { ...point, y: point.y - 3 },
        { ground: true, objects: false, characters: false, water: true },
    );
}

/**
 * Reject inside hits, steep slopes and non-ground contacts.
 *
 * @param hit - Result of the vertical probe.
 * @returns Usable terrain contact or null.
 */
function solid(hit: Awaited<ReturnType<typeof ground>>): Point | null {
    return hit?.hit && !hit.inside && hit.kind === 'ground' && hit.normal && hit.normal.y >= 0.85
        ? hit.position
        : null;
}

const reserveBox = { kind: 'box', halfExtents: { x: margitReserve, y: 8, z: margitReserve } } as const;
const charactersOnly = { ground: false, objects: false, characters: true, water: false, player: false };

/**
 * ModelOnlyLOD can hide the hit key, but native exclusion still sees the body.
 * Require the same contact to disappear when only the approved Tektite is ignored.
 *
 * @param position - Anonymous character contact outside the playable disk.
 * @param link - Local player snapshot.
 * @returns Whether the paired probes establish safe ownership.
 */
async function wildlifeContact(position: Point, link: ActorInfo): Promise<boolean> {
    const nearby = actors.list({ near: { position, within: 1 } });
    const candidate = nearby[0];

    if (nearby.length !== 1 || !candidate.position) {
        return blocked('reserve collision', undefined, position);
    }

    if (!wildlifeClear(candidate, link)) {
        return false;
    }

    // Query together. After spawn, exclude Margit separately to prove that no third body remains.
    const all = overlap(reserveBox, center, charactersOnly);
    const [before, after, withoutBoss] = await Promise.all([
        all,
        overlap(reserveBox, center, { ...charactersOnly, ignore: candidate.key }),
        key ? overlap(reserveBox, center, { ...charactersOnly, ignore: key }) : all,
    ]);

    if (!before || before.length === 16 || !after || after.length !== before.length - 1 || withoutBoss?.length !== 1) {
        return blocked('reserve collision', undefined, position);
    }

    const contact = withoutBoss[0];

    const verified = contact.kind === 'character' && contact.actorKey === null
        && distance(contact.position, center) > margitRadius
        && distance(contact.position, position) < 0.01 && Math.abs(contact.position.y - position.y) < 0.01
        && before.some((h) => h.kind === 'character' && h.actorKey === null
            && distance(h.position, position) < 0.01 && Math.abs(h.position.y - position.y) < 0.01)
        && !after.some((h) => distance(h.position, position) <= 1);

    return verified || blocked('reserve collision', undefined, position);
}

/**
 * Probe Link's footing and the selected spawn without moving the surveyed reserve.
 *
 * @param p - Link's position at the start of this scan.
 * @returns Grounded spawn position or null for an unsafe or incomplete scan.
 */
async function checkSite(p: Point): Promise<Point | null> {
    const ignore = key ? { ignore: key } : {};
    const [floor, entrance, hits, capsule] = await Promise.all([
        ground(spawn), ground(p),
        overlap(reserveBox, center, { ground: false, objects: true, characters: true, water: true, player: false, ...ignore }),
        // Include Link's collision body, not just his origin. Calibrate this envelope on both water states.
        overlap({ kind: 'capsule', radius: 1.8, height: 4 }, { ...spawn, y: spawn.y + 2 },
            { ground: false, objects: true, characters: true, water: true, player: true, ...ignore }),
    ]);
    const ring = solid(entrance);
    const link = player.actor();

    if (!ring || Math.abs(ring.y - p.y) > 0.2 || !link) {
        return null;
    }

    if (!capsule || capsule.length === 16 || !hits || hits.length === 16) {
        blocked('incomplete collision scan');

        return null;
    }

    let anonymous: Point | undefined;

    for (const scan of [capsule, hits]) {
        for (const h of scan) {
            const radius = distance(h.position, center);

            if (scan === hits && radius > margitReserve) {
                continue;
            }

            const actor = h.actorKey ? actors.list({ key: h.actorKey }).at(0) : undefined;

            if (actor && accompaniesLink(actor, link)) {
                continue;
            }

            if (!anonymous && scan === hits && radius > margitRadius && h.kind === 'character' && h.actorKey === null) {
                anonymous = h.position;

                continue;
            }

            if (scan === capsule || radius <= margitRadius || !actor || h.kind !== 'character') {
                blocked(scan === capsule ? 'spawn capsule' : 'reserve collision', actor, h.position, h.actorKey ?? undefined);

                return null;
            }

            if (!wildlifeClear(actor, link)) {
                return null;
            }
        }
    }

    if (anonymous && !await wildlifeContact(anonymous, link)) {
        return null;
    }

    return solid(floor);
}

/**
 * Reject a missing life reading without treating zero as missing.
 *
 * @param life - Life reported by the current native snapshot.
 * @returns Whether the snapshot omitted the reading.
 */
function missingLife(life: number | null | undefined): life is null | undefined {
    return life === null || life === undefined;
}

/**
 * Revalidate the player and field after asynchronous work.
 *
 * @param run - Attempt that started this request.
 * @returns Living player in the current initializing attempt, or null.
 */
function currentLink(run: Duel): PlayerState | null {
    if (run !== duel || slot !== 'ready' || run.stage !== 'Initializing') {
        return null;
    }

    const g = game.state();
    const link = player.state();

    if (!adultField(g) || g.mode !== 'play' || !link?.position || missingLife(link.life) || link.life <= 0
        || distance(link.position, center) > boss.radius || !fieldClear()) {
        return null;
    }

    return link;
}

/**
 * Log a failed request and cancel only the attempt that issued it.
 *
 * @param run - Attempt that started this request.
 * @param e - Reason for the failed request.
 */
function failed(run: Duel, e: unknown) {
    log.error(String(e));

    if (run === duel) {
        stop('Summon failed');
    }
}

/**
 * Check whether automatic entry or a connected controller still requests the challenge.
 *
 * @returns Whether the challenge input is held.
 */
function holdingChallenge(): boolean {
    const automatic = boss.autoChallenge?.();
    const input = automatic ? null : pad.state();

    return !!automatic || (!!input?.connected && input.buttons.zl);
}

/**
 * Recheck the site and challenge input before starting the introduction.
 *
 * @param run - Attempt that started this request.
 * @param p - Position at which Link completed the hold.
 * @param capacity - Heart containers in quarter hearts at the end of the challenge hold.
 * @returns Resolves after accepting, cancelling or discarding the request.
 */
async function accept(run: Duel, p: Point, capacity: number): Promise<void> {
    checking = true;
    // Three hearts is the baseline. Each additional container adds 10% to life and native damage.
    const scale = 1 + (capacity - 12) / 40;

    // The game applies rules next frame. Install before the terrain queries, not on the spawn frame.
    attemptLife = Math.round(boss.maxLife * scale);

    if (attemptLife !== boss.maxLife) {
        spawnLife = actorLife.add({ where: { target: boss.type }, min: attemptLife, max: attemptLife });
    }

    // Both positions are inside the fixed fog wall. Keep at least half their separation.
    spawn = distance(p, center) < invitationLimit / 2 ? margitEntrance : center;
    const floor = await checkSite(p);

    if (run !== duel) {
        return;
    }

    checking = false;

    if (!floor) {
        return stop(lastReason ? fieldHint : 'Find level ground and try again');
    }

    const link = currentLink(run);

    if (!link?.position || distance(link.position, p) > 0.2 || !eligibleRing(link) || !holdingChallenge()) {
        return stop('Stand still and hold ZL');
    }

    // The standalone dagger has its own native source, not a guaranteed shooter.
    for (const type of [boss.type, daggerType]) {
        const rule = damageTaken.add({ scale, max: Math.floor(capacity / 3), where: { source: { type } } });

        run.own({
            /** Restore native damage when this attempt disarms. */
            clear() {
                rule.remove();
            },
        });
    }

    // The dagger shares the spike's actor type but deals smallWeapon damage.
    const spikeGuard = damageDealt.add({
        max: 0, last: true,
        where: {
            target: boss.type, sourceKind: 'other', damageType: 'spike',
            source: { type: 'Obj_MoveSpike', owner: 'Obj_MoveSpike' },
        },
    });

    run.own({
        /** Stop protecting this opponent when the duel disarms. */
        clear() {
            spikeGuard.remove();
        },
    });

    spawn = floor;
    await summon(run, link.position);
}

/**
 * Update the summon popover and request entry when the hold completes.
 *
 * @param link - Current player snapshot.
 * @param p - Link's current position in the summon area.
 * @param dt - Elapsed seconds since the previous update.
 */
function invitation(link: PlayerState, p: Point, dt: number) {
    const automatic = boss.autoChallenge?.() === true;
    const input = automatic ? null : pad.state();
    const ready = (automatic || !!input?.connected) && eligibleRing(link);
    const clear = fieldClear(ready && (automatic ? !trialConsumed : armed && !!input?.buttons.zl));

    if (!clear) {
        if (automatic) {
            /* Consume the visit; a fresh one retries. Never revoke the attestation here: the
               fieldStatus guard and observeField already revoke it on every pursuit, map, water,
               movie or load change that invalidates it. A blanket revoke destroyed the clearance
               on any transient reserve or scan block, and noPursuit reads !!clearance, so
               automatic entry stayed dead ('Poe pursuit veto') until a full re-attestation. */
            trialConsumed = true;
        }

        // A resident Tektite can prevent arming. Let a fresh press clear it; never count a blocked hold.
        armed = ready && input?.buttons.zl === false && !!blockingWildlife;
        hold = 0;
        const hint = armed ? `Press ZL to clear the ${blockingWildlife}` : fieldHint;

        banner(boss.title, clear === null ? 'Field safety unavailable' : hint);

        return;
    }

    if (automatic) {
        // Test input injection need not be visible to pad.state(). Require a fresh visit after each attempt.
        hold = ready && !trialConsumed ? hold + dt : 0;
    } else if (!ready || !input?.buttons.zl) {
        armed = ready;
        hold = 0;
    } else if (armed) {
        hold += dt;
    }

    let prompt: string;

    if (!ready) {
        prompt = player.target() ? 'Release your target to summon' : 'Stand still to summon';
    } else if (automatic) {
        prompt = trialConsumed ? 'Leave and re-enter the area' : 'Stand still to summon';
    } else if (!armed) {
        prompt = 'Release ZL to prepare';
    } else {
        prompt = duel.cleared ? 'Hold ZL to challenge once more' : 'Hold ZL to summon';
    }

    const duration = 0.8;

    banner(boss.title, prompt, 0, 0, Math.min(1, hold / duration));

    if (hold < duration || !link.maxLife || !duel.begin()) {
        return;
    }

    if (automatic) {
        trialConsumed = true;
    }

    armed = false;
    hold = 0;
    const run = duel;

    accept(run, p, link.maxLife).catch((e) => failed(run, e));
}

/**
 * Validate Margit before his first words, or summon the Watchman after its introduction.
 *
 * @param run - Attempt that started this request.
 * @param p - Player position used to face the opponent toward the player.
 * @returns Resolves after placement or cancellation.
 */
async function summon(run: Duel, p: Point): Promise<void> {
    if (run !== duel || run.stage !== 'Initializing' || summoning) {
        return;
    }

    summoning = true;
    try {
        let floor = spawn;

        if (!boss.createController) {
            const hit = await ground(spawn);

            if (run !== duel) {
                return;
            }

            if (!hit?.hit || (hit.normal && hit.normal.y < 0.85)) {
                return stop('Unstable ground • try again');
            }

            floor = hit.position;
        }

        const k = await actors.spawn({
            type: boss.type,
            position: { ...spawn, y: floor.y + 0.1 },
            rotation: { yaw: bearing(spawn, p) },
        });

        if (run !== duel) {
            if (k) {
                actors.remove(k);
            }

            return;
        }

        if (!k) {
            return stop('Summon failed • check the mod log');
        }

        key = k;

        if (boss.createController) {
            spawnLife?.remove();
            spawnLife = undefined;

            if (!currentLink(run)) {
                return stop('Return to the summon area');
            }

            const valid = await checkSite(p);

            if (run !== duel) {
                return;
            }

            if (!valid) {
                return stop(lastReason ? fieldHint : 'Find level ground and try again');
            }

            const link = currentLink(run);
            const actor = actors.list({ key: k }).at(0);
            const local = player.actor();

            if (!local || !link?.position || distance(link.position, spawn) <= 1.8
                || actor?.file !== margitFile || !actor.position || distance(actor.position, center) > boss.radius
                || actor.life !== attemptLife || actor.maxLife !== attemptLife) {
                return stop('Summon failed • unsafe placement or invalid opponent');
            }

            refillHearts(link);
            activeLink = { key: local.key, frame: game.state().frame, died: false, view: run.own(new DuelView()) };
            introduce();

            return;
        }
    } finally {
        summoning = false;
    }

    activate(run);
}

/**
 * Enable combat after Margit's entrance or the Watchman introduction.
 *
 * @param run - Attempt that owns the validated opponent.
 */
function activate(run: Duel): void {
    if (!run.activate()) {
        stop('Summon failed');

        return;
    }

    if (boss.createController) {
        controller = run.own(boss.createController(run, (name, origin, target) => {
            if (run === duel && run.stage === 'Active' && !activeLink?.died && deathElapsed === undefined) {
                run.own(new Cast(name, origin, target));
            }
        }, (actor) => {
            if (run === duel && run.stage === 'Active' && !activeLink?.died && deathElapsed === undefined) {
                playBark(actor);
            }
        }));
        startPhase1();
    } else {
        score.cue('battle');
    }

    log.info('trial active', key);
}

/** Resolve a player loss and play the opponent’s victory line when available. */
function onDefeat() {
    if (controller && !activeLink?.died) {
        controller.onPlayerDeath?.();
    }

    if (duel.finish(false)) {
        log.info('trial lost');

        if (boss.createController) {
            endCombat();
            perimeter.dismiss();
            sigil.clear();
            wait = lossFade;
            dialogue = playVictory();
        } else {
            clearArena();
        }
    } else if (key || hud.title) {
        reset();
    }
}

/**
 * Resolve a confirmed victory and retry an unrecorded clear on the next win.
 *
 * @param run - Attempt that received the death event.
 * @param deadKey - Native actor key reported by that event.
 * @param [opponent] - Last available boss snapshot, absent after despawn.
 */
function onVictory(run: Duel, deadKey: string, opponent?: ActorInfo) {
    if (run !== duel || deadKey !== key || slot !== 'ready' || !run.finish(true)) {
        return;
    }

    endCombat();
    perimeter.clear();
    let hint = boss.createController ? 'Release and press ZL to skip' : 'Return to the gold circle for a rematch';

    if (!clearRecorded) {
        clearRecorded = remember(boss.keys.cleared);

        if (!clearRecorded) {
            hint = 'Mod storage full • victory not saved';
        } else if (!remember(boss.keys.rematch)) {
            hint = 'Victory recorded • rematch flag not saved';
        } else if (!boss.createController) {
            hint = 'Title earned: Watchbreaker';
        }
    }

    log.info('trial won', key);

    skipArmed = false;
    sigil.clear();

    if (boss.createController) {
        dialogue = playDeath();
        wait = resultHold;
        deathPoint = opponent?.position ?? undefined;
        collapse = opponent && { actor: opponent.actor, held: false };
        // The death event is the lethal hit, not the end of the native collapse.
        banner(boss.title, hint, 0, attemptLife);
    } else {
        wait = Math.max(resultHold, score.cue('defeat'));
        banner('Watch broken', hint);
        sigil.caption({ ...stone, y: stone.y + 1.8 }, `Watch broken • ${hint}`);
    }
}

/**
 * Follow slot zero while the native collapse owns the body. The 100-step Die
 * lasted 1.75 seconds at normal speed in the field, not 100 combat frames.
 *
 * @param dt - Elapsed playable seconds.
 */
function stepCollapse(dt: number) {
    if (!collapse) {
        return;
    }

    const body = actors.animation(collapse.actor)?.[0];

    if (body?.name !== 'Die') {
        if (collapse.held) {
            // The host can retire the body before the animation ends.
            wait = Math.min(wait, resultHold - 1.75);
            endCollapse();
        } else if (resultHold - wait >= 0.25) {
            collapse = undefined;
        }
    } else if (collapse.held) {
        // Extend only the fall, not the voice or the trailing gold and seal.
        wait += dt * (1 - Math.max(0.44, Math.min(1, body.rate ?? 0.44)));
    } else if (actors.setAnimRate(collapse.actor, 0, 0.44)) {
        collapse.held = true;
    } else {
        collapse = undefined;
    }
}

actors.died.on((e) => {
    if (slot !== 'ready' || duel.stage !== 'Active' || !key) {
        return;
    }

    if (e.key === key) {
        pendingDeath ??= { run: duel, key };

        if (controller) {
            duel.disarm();
        }
    }

    if (activeLink && !activeLink.died && e.key === activeLink.key && e.frame === activeLink.frame) {
        // Disarm now but let the native strike recover; freezing also stops the body animation.
        activeLink.died = true;
        controller?.onPlayerDeath?.();
        duel.disarm();
    }
});

/**
 * Route boss contacts and local player hits to their owning combat controller.
 *
 * @param e - Native contact report.
 * @returns Whether this controller should receive the report.
 */
function relevant(e: ActorDamage | ActorGuard): boolean {
    if (e.key === key) {
        return true;
    }

    if (e.key !== player.actor()?.key) {
        return false;
    }

    if (controller?.ownsShot?.(e.sourceKey, e.ownerKey)) {
        return true;
    }

    return (e.sourceKey === key && e.ownerKey === key) || duel.contact(e.sourceKey);
}

actors.guarded.on((e) => {
    if (duel.stage !== 'Active' || activeLink?.died || deathElapsed !== undefined) {
        return;
    }

    if (controller) {
        if (relevant(e)) {
            controller.guarded?.(e);
        }

        return;
    }

    if (duel.contact(e.sourceKey)) {
        log.info('cast blocked', e.reaction);
    }

    if (e.key === key && duel.counter(e.sourceKind, e.sourceType)) {
        const link = player.actor();

        if (link && actors.damage(e.actor, 1, link.actor)) {
            log.info('guard counter', e.sourceType);
        }
    }

    if (key && (e.sourceKey === key || e.ownerKey === key)) {
        duel.guards++;
        duel.tactics.respite = 1.25;
        log.info('shield', e.reaction);
    }
});
actors.damaged.on((e) => {
    if (duel.stage !== 'Active' || activeLink?.died || deathElapsed !== undefined) {
        return;
    }

    if (controller) {
        if (relevant(e)) {
            controller.damaged?.(e);
        }

        return;
    }

    if (e.type === 'Player' && duel.contact(e.sourceKey)) {
        log.info('cast hit', e.amount, e.life);
    }

    if (e.key === key || e.type === 'Player') {
        duel.opening = 0;
    }

    if (e.type === 'Player') {
        duel.tactics.respite = 1.8;
    }

    if (e.key === key || e.sourceKey === key || e.ownerKey === key) {
        log.info(e.key === key ? 'watch hit' : 'link hit', e.amount, e.life);
    }
});

/**
 * Require a release before accepting a skip from targeting input.
 *
 * @returns Whether the current press can skip the sequence.
 */
function skip(): boolean {
    const input = boss.createController ? pad.state() : null;

    if (input && !input.connected) {
        skipArmed = false;

        return false;
    }

    const held = input ? input.buttons.zl : player.actor()?.behaviour === 'LockOnWait';

    if (!held) {
        skipArmed = true;
    }

    return held && skipArmed;
}

/**
 * Keep Link's body inside the wall while a collision-aware move waits for his next update.
 * Reserve three frames of outward travel, never tangential or jumping speed.
 *
 * @param p - Current player position.
 * @param d - Horizontal distance from the centre.
 * @param v - Native player velocity in metres per second.
 * @returns Whether Link is inside or the controller accepted the correction.
 */
function insideFog(p: Point, d: number, v: PlayerState['velocity']): boolean {
    if (d === 0) {
        return true;
    }

    const outward = ((p.x - center.x) * v.x + (p.z - center.z) * v.z) / d;
    const limit = Math.max(0, margitRadius - 0.8 - Math.max(0, outward) / 20);

    // Allow a millimetre for native float rounding at resting contact.
    if (d <= limit + 0.001) {
        return true;
    }

    const scale = limit / d;

    return player.setPosition({
        x: center.x + (p.x - center.x) * scale,
        y: p.y,
        z: center.z + (p.z - center.z) * scale,
    });
}

/**
 * Let the opening speech outlast Appear. Once combat starts ZL is for targeting.
 *
 * @param dt - Elapsed unpaused seconds.
 */
function opening(dt: number) {
    intro -= dt;

    if (dialogue && seen && duel.stage === 'Initializing' && skip()) {
        dialogue.stop();
        dialogue = undefined;
    } else if (dialogue && intro <= 0 && !dialogue.playing()) {
        dialogue = undefined;

        if (!seen) {
            remember(boss.keys.intro);
        }
    }
}

game.update.on(({ dt }) => {
    // Rules persist across skipped updates, including pause and a missing native body.
    controller?.revoke?.();

    // Registration is not permission to start the Watchman trial.
    if (boss.createController && !boss.fieldStatus) {
        return;
    }

    const g = game.state();

    if (g.loading || g.mode === 'loading' || (boss.createController
        ? !adultField(g)
        : g.map !== 'HyruleField_Child' && g.map !== 'HyruleField_Adult')) {
        if (key || sigil.shapes.length || hud.title || dialogue || checking) {
            reset();
        }

        return;
    }

    /* A death movie can revoke field clearance and stop Link's updates in the same frame.
       Only a confirmed loss may use the last eligible sample. A movie alone still cancels. */
    if (activeLink && (g.mode === 'movie' || (g.mode === 'play' && activeLink.died))) {
        const link = player.state();
        const local = player.actor();
        const position = link?.position ?? local?.position;
        const opponent = key ? actors.list({ key }).at(0)?.position : undefined;

        if ((local && local.key !== activeLink.key)
            || (position && distance(position, center) > margitReserve)
            || (opponent && distance(opponent, center) > margitReserve)) {
            return reset();
        }

        if (activeLink.died || (link?.life === 0 && position)) {
            if (local && !(g.mode === 'play' ? fieldClear() : reserveClear(local))) {
                return reset();
            }

            return onDefeat();
        }
    }

    if (boss.createController && g.mode !== 'play') {
        activeLink?.view.clear();
        armed = false;
        skipArmed = false;
        hold = 0;

        if (checking || sigil.shapes.length) {
            reset();
        }
    }

    if (g.mode === 'paused') {
        return;
    }

    if (duel.stage === 'PlayerDefeated') {
        // The opponent belongs to this death sequence, never to the revived player.
        const revived = g.mode === 'play' && (player.state()?.life ?? 0) > 0;

        if (boss.createController && wait > 0) {
            wait = revived ? 0 : Math.max(0, wait - dt);
            hud.opacity = wait / lossFade;

            if (!wait) {
                banner();
            }
        }

        if (revived) {
            removeOpponent();
            perimeter.clear();
        }

        /* Hold the post-attack pose: arm once the committed attack is in progress, then
           freeze when its name leaves the set or the bounded recovery elapses, whichever
           comes first, so a freeze is guaranteed even if the name never exits. A transient
           null name neither arms nor freezes. */
        if (!revived && boss.createController && key && !lossFrozen) {
            const a = actors.list({ key }).at(0);
            const name = a ? actors.animation(a.actor)?.[0]?.name ?? null : null;

            if (a && committedAttack.test(name ?? '')) {
                lossHoldArmed = true;
            }

            if (a && lossHoldArmed) {
                lossHoldElapsed += dt;

                const attackEnded = name !== null && !committedAttack.test(name);

                if ((attackEnded || lossHoldElapsed >= lossHoldRecovery)
                    && actors.freeze(a.actor, true)) {
                    lossFrozen = a.actor;
                    log.info('loss hold', game.state().frame, name, attackEnded ? 'attack-ended' : 'recovery-timeout');
                }
            }
        }

        if (revived && !dialogue?.playing()) {
            reset();
        }

        return;
    }

    if (g.mode !== 'play') {
        if (duel.stage === 'Initializing' || duel.stage === 'Active') {
            reset();
        }

        return;
    }

    // A resolved attempt no longer has a retreat boundary or a second outcome.
    if (wait > 0 || duel.stage === 'BossDefeated') {
        if (!boss.createController) {
            score.mix();
        }

        if (notice) {
            banner(notice);
        }

        wait -= dt;

        if (boss.createController && duel.stage === 'BossDefeated') {
            stepCollapse(dt);
            const age = resultHold - wait;

            if (age >= 1.85 && hud.max > 0) {
                banner('Margit defeated', hud.hint);
            }

            if (deathPoint) {
                dissolve(deathPoint, age);

                if (age >= 3) {
                    deathPoint = undefined;
                }
            }
        }

        if ((wait <= 0 && !dialogue?.playing()) || (duel.stage === 'BossDefeated' && skip())) {
            reset();
        }

        return;
    }

    const link = player.state();

    if (!link?.position || missingLife(link.life)) {
        if (duel.stage === 'Initializing' || duel.stage === 'Active' || (boss.createController && hud.title)) {
            reset();
        }

        return;
    }

    if (refillOnLoad && boss.createController && link.life > 0) {
        refillOnLoad = false;
        refillHearts(link);
    }

    const p = link.position;
    const d = distance(p, center);

    if (boss.createController && (duel.stage === 'Initializing' || duel.stage === 'Active')) {
        const clear = fieldClear(true);

        if (!clear) {
            return stop(clear === null ? 'Field safety unavailable' : fieldHint);
        }

        if (checking) {
            if (!eligibleRing(link) || !holdingChallenge() || !link.life) {
                reset();
            }

            return;
        }
    }

    const a = key ? actors.list({ key }).at(0) : undefined;

    const reserve = activeLink ? margitReserve : boss.radius;

    if (duel.stage === 'Initializing' && d > (boss.createController ? reserve : 10)) {
        reset();

        return;
    }

    // Give native boss recoil a way back in without extending the surveyed reserve.
    let bossOutside = false;

    if (duel.stage === 'Active' && a?.position) {
        const bossDistance = distance(a.position, center);

        if (controller) {
            bossReturnElapsed = bossDistance > boss.radius ? bossReturnElapsed + dt : 0;
            bossOutside = bossDistance > margitReserve || bossReturnElapsed >= bossReturnGrace;
        } else {
            bossOutside = bossDistance > 20 || Math.abs(a.position.y - stone.y) > 5;
        }
    }

    const left = d > reserve;

    if (duel.stage === 'Active' && (left || bossOutside)) {
        stop('Duel abandoned');

        return;
    }

    if (activeLink) {
        activeLink.frame = g.frame;
    }

    if (link.life === 0) {
        onDefeat();

        return;
    }

    if (pendingDeath) {
        onVictory(pendingDeath.run, pendingDeath.key, a);

        return;
    }

    /* A snapshot can precede the event. Do not attack, restart the clock, or
       fall through to the short missing-actor tolerance if the body despawns. */
    if (duel.stage === 'Active' && (a?.life === 0 || deathElapsed !== undefined)) {
        if (deathElapsed === undefined) {
            deathElapsed = 0;

            if (controller) {
                banner(boss.title, '', 0, attemptLife);
            }

            duel.disarm();

            sign.clear();

            if (heldCaster) {
                actors.freeze(heldCaster, false);
            }

            heldCaster = undefined;
        }

        deathElapsed += dt;

        if (deathElapsed >= deathTimeout) {
            stop('Opponent withdrew');
        }

        return;
    }

    if (activeLink) {
        if (a?.position && a.file === margitFile && a.life && a.maxLife === attemptLife) {
            activeLink.view.update(p, a.position, a.key, duel.stage === 'Initializing', dt);
        } else {
            activeLink.view.clear();
        }

        if (!insideFog(p, d, link.velocity)) {
            return stop('The seal was broken');
        }

        if (dialogue || duel.stage === 'Initializing') {
            opening(dt);
        }

        if (duel.stage === 'Initializing') {
            if (!a?.position || a.file !== margitFile || !a.life || a.maxLife !== attemptLife
                || distance(a.position, center) > boss.radius) {
                return stop('Opponent withdrew');
            }

            banner(boss.title, seen && dialogue ? 'Release and press ZL to skip' : '', a.life, a.maxLife);

            if (total - intro >= 1 && actors.animation(a.actor)?.[0]?.name !== 'Appear') {
                const run = duel;

                try {
                    activate(run);
                } catch (error) {
                    failed(run, error);
                }
            } else if (total - intro >= appearanceTimeout) {
                return stop('Summon interrupted • try again');
            }

            return;
        }
    }

    if (duel.stage === 'Initializing') {
        if (intro <= 0) {
            return;
        }

        intro -= dt;
        const progress = Math.min(1, 1 - intro / total);

        sign.show('sword', { ...spawn, y: spawn.y + 1.4 + progress }, 360 * progress, 0, 180, 0.25 + progress);
        banner(boss.title, seen ? 'Release and hold Z-target to skip' : 'The seal opens', progress, 1);
        const finished = intro <= 0 || (seen && skip());

        if (finished) {
            intro = 0;

            if (!seen) {
                remember(boss.keys.intro);
            }

            sign.clear();
        }

        if (!key && !summoning && finished) {
            const run = duel;

            summon(run, p).catch((e) => failed(run, e));
        }

        return;
    }

    if (!key) {
        if (trialConsumed && d > invitationLimit) {
            trialConsumed = false;
        }

        if (d > (boss.createController ? invitationLimit : 48) || summoning) {
            if (sigil.shapes.length) {
                sigil.clear();
            }

            banner();
            armed = false;
            hold = 0;

            return;
        }

        if (slot === 'unread') {
            loadSlot();
        }

        if (slot === 'newer') {
            banner(boss.title, 'This save needs a newer version of the mod');

            return;
        }

        if (boss.createController) {
            invitation(link, p, dt);

            return;
        }

        sigil.marker(stone);
        const near = d < 1.8 && Math.abs(p.y - stone.y) < 1;
        const challenge = duel.cleared ? 'Hold Z-target for rematch' : 'Hold Z-target to challenge';

        sigil.caption(
            { ...stone, y: stone.y + 1.8 },
            near ? challenge : boss.title,
        );
        // Arriving or reloading already in the targeting stance is not an invitation.
        const stance = near ? player.actor()?.behaviour : null;

        if (!stance || stance === 'LockOnMove') {
            armed = false;
        } else if (!stance.startsWith('LockOn')) {
            armed = true;
        }

        hold = armed && stance === 'LockOnWait' ? hold + dt : 0;
        const hint = armed ? 'Stand still and hold Z-target to challenge' : 'Release Z-target to prepare';

        banner(
            duel.cleared ? 'Watchbreaker   /   Rematch' : boss.title,
            near ? hint : `Gold circle   ·   ${Math.ceil(d)} m`,
            hold,
            near ? 1.3 : 0,
        );

        if (hold >= 1.3) {
            armed = false;

            if (duel.begin()) {
                introduce();
            }
        }

        return;
    }

    if (!a?.position) {
        if (++misses > 10) {
            stop('Opponent withdrew');
        }

        return;
    }

    misses = 0;

    if (controller && (missingLife(a.life) || a.maxLife !== attemptLife || a.file !== margitFile)) {
        return stop('Opponent withdrew');
    }

    if (!controller && !cap && link.maxLife <= 12) {
        cap = damageTaken.add({ max: 4, where: { source: { type: a.type } } });
    }

    const life = a.life ?? boss.maxLife;
    const max = a.maxLife ?? boss.maxLife;

    if (g.frame % 300 === 0) {
        log.info('FB', g.frame, duel.stage, `ph${duel.phase}`, key ? 'key' : 'nokey', `${life}/${max}`, distance(p, a.position).toFixed(1));
    }

    duel.tick(dt);

    if (controller) {
        try {
            const firstPhase = duel.phase === 1;

            if (firstPhase && life > 0 && life < max * 0.65) {
                controller.phaseTwo?.();
            }

            controller.update(a, p, dt);

            if (firstPhase && duel.phase === 2) {
                // The transition replaces any unfinished introduction, not a completed listen.
                dialogue = undefined;
                startPhase2();
            }

            stepWeapons(dt);
            banner(boss.title, '', life, max);
        } catch (e) {
            if (!fbThrowLogged) {
                fbThrowLogged = true;
                log.info('FB THROW', String(e), e instanceof Error ? e.stack : '');
            }
        }

        return;
    }

    // Watchman-only native animation names, tactics, counter windows and casting hold.
    score.mix();

    duel.tactics.tick(dt);

    if (duel.advance(life, max)) {
        log.info('second phase');
        score.cue('phase');
        duel.tactics.cooldown = 1.35;
    }

    const move = actors.animation(a.actor)?.[0]?.name ?? '';
    const range = distance(p, a.position);
    const yaw = bearing(a.position, p);

    if (move !== lastMove) {
        if (duel.delay > 0) {
            actors.clearAnimRate(a.actor, { slot: 0 });
        }

        duel.delay = 0;
        lastMove = move;

        if (move === 'Repel') {
            duel.createOpening(1.15);
        }

        if (move.includes('Attack')) {
            const delay = Math.max(duel.windup(move, range), duel.recovery);

            if (delay && actors.setAnimRate(a.actor, 0, 0.18)) {
                duel.delay = delay;
                duel.createOpening(delay + 0.21);
                score.tell(0.82);
            }

            log.info('swing', move, duel.delay);
        }
    }

    if (duel.delay > 0) {
        duel.delay -= dt;

        if (duel.delay <= 0) {
            actors.clearAnimRate(a.actor, { slot: 0 });
        }
    }

    if (duel.delay > 0) {
        const angle = (yaw * Math.PI) / 180;

        sign.show(
            move.startsWith('Jump') ? 'maul' : 'sword',
            {
                x: a.position.x + Math.cos(angle) * 0.86,
                y: a.position.y + 1.1 + duel.delay,
                z: a.position.z - Math.sin(angle) * 0.86,
            },
            yaw,
            0,
            -18,
            0.82,
        );
    } else {
        sign.clear();
    }

    if (!duel.threat && !duel.recovery && a.onGround !== false && player.actor()?.onGround !== false) {
        const name = duel.tactics.choose(duel.phase, duel.guards, range, d, move);

        if (name) {
            if (actors.freeze(a.actor, true)) {
                heldCaster = a.actor;
                duel.tactics.commit(name, duel.phase);
                duel.own(new Cast(name, a.position, p));
                score.tell(spells[name].pitch);
            } else {
                duel.tactics.cooldown = 8;
            }
        }
    }

    stepWeapons(dt);
    let message: string;

    if (d > 13) {
        message = 'Return inside the beacons';
    } else if (duel.recovery) {
        message = 'Recovering';
    } else if (duel.threat) {
        message = { maul: 'Maul • leave the circle', sword: 'Sweep • backflip', dart: 'Dart • step aside' }[duel.threat];
    } else if (duel.delay > 0) {
        message = 'Held strike';
    } else {
        message = duel.opening > 0 ? 'Counter' : '';
    }

    banner(duel.phase === 1 ? 'The Gilded Watch' : 'The Gilded Watch    /    Dusk', message, life, max);
});

export type { MargitController, MargitFight };
export { installMargit };
