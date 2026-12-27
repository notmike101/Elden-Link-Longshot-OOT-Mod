import type { ActorInfo, Rule } from 'longshot';
import actors from 'longshot/actors';
import dev from 'longshot/dev';
import game from 'longshot/game';
import log from 'longshot/log';
import player from 'longshot/player';
import { damageTaken } from 'longshot/rules';
import { save } from 'longshot/storage';
import { distance, margitCenter, margitReserve } from './duel.ts';
import type { MargitFight } from './main.ts';
import { installMargit } from './main.ts';
import { createStaffController } from './margit-controller.ts';

const waterFlag = 'HavePlayedEvent.Dm_Awake_Water';
const field = 'HyruleField_Adult';
const drained = 'HyruleField_Adult_WithLakeHyliaDrained';

/**
 * Read the water-event flag without treating an absent flag as zero.
 *
 * @returns Flag value, or null if unavailable.
 */
function readWater(): number | null {
    return game.flags.has(waterFlag) ? game.flags.get(waterFlag) : null;
}

type Evidence = {
    confirmed: boolean;
    trigger: string;
    checkedFrame: number;
    screenshot: string;
    field: string;
    actors: string;
    completionFlags: string;
};

/**
 * Classify a streamed Poe using its motion, target and current animation.
 * An idle snapshot alone cannot rule out pursuit by an off-screen actor.
 *
 * @param poe - Observed Poe.
 * @param animation - Slot-zero animation, read from the actor by default.
 * @returns Pursuit evidence for the arena veto.
 */
function poeSignal(poe: ActorInfo, animation = actors.animation(poe.actor)?.[0]?.name ?? null): 'chase' | 'idle-distant' | 'unknown' {
    const { behaviour, position, velocity, target } = poe;

    if (/WalkBackwards|BackWalk|RailMove/.test(`${behaviour}:${animation}`)) {
        return 'chase';
    }

    if (position && distance(position, margitCenter) > margitReserve
        && behaviour === 'None' && animation === 'Wait' && target === null
        && velocity?.x === 0 && velocity.y === 0 && velocity.z === 0) {
        return 'idle-distant';
    }

    return 'unknown';
}

/**
 * Reject chasing and ambiguous Poes alike.
 *
 * @param poe - Observed Poe.
 * @returns Whether this observation rules out a challenge.
 */
function vetoesField(poe: ActorInfo) {
    return poeSignal(poe) !== 'idle-distant';
}

/**
 * Remember observed pursuit until a map or save load.
 * The SDK cannot rule out off-screen hunts. Keep the veto through actor streaming,
 * hit reactions, withdrawal and rematches.
 *
 * @returns Production field checks with no operator override.
 */
function production(): Pick<MargitFight, 'fieldStatus'> {
    let vetoed = false;
    let previousMap: string | null = null;
    let previousWater: number | null = null;

    /** Forget pursuit and map evidence from the previous load. */
    function reset() {
        vetoed = false;
        previousMap = null;
        previousWater = null;
    }

    game.mapLoading.on(reset);
    save.loaded.on(reset);
    // Also watch approaches before the marker comes into range.
    game.update.on(() => {
        if (vetoed) {
            return;
        }

        const { map, age, loading } = game.state();

        if (!loading && age === 'adult' && (map === field || map === drained)) {
            vetoed = actors.list({ file: 'Enemy_Poe_Big' }).some(vetoesField);
        }
    });

    return {
        /**
         * Check the current map, player count, mount, events and observed pursuits.
         *
         * @param link - Current player snapshot.
         * @param poes - Big Poes currently visible to the actor query.
         * @returns Field checks for this attempt, or null if the map cannot be verified.
         */
        fieldStatus(link, poes) {
            vetoed ||= poes.some(vetoesField);
            const { map, mode, age, loading } = game.state();
            const water = readWater();

            if (age !== 'adult' || (map !== field && map !== drained)
                || (water !== 0 && water !== 1) || (map === drained && water !== 0)
                || !game.flags.has('Horse_IsRide') || !game.flags.has('IsBossBattle')) {
                return null;
            }

            const changed = previousMap !== null && (previousMap !== map || previousWater !== water);

            previousMap = map;
            previousWater = water;

            if (changed) {
                return null;
            }

            const players = actors.list({ type: 'Player', limit: 2 });

            return {
                singlePlayer: players.length === 1 && players[0].key === link.key,
                onFoot: game.flags.get('Horse_IsRide') === 0,
                eventsIdle: !loading && mode === 'play' && game.flags.get('IsBossBattle') === 0,
                noPursuit: !vetoed,
            };
        },
    };
}

/**
 * Expose operator attestation only in a validation build.
 * An off-screen hunt may disappear from the actor list without ending.
 *
 * @returns Trial checks bound to the most recent clearance.
 */
function validation(): Pick<MargitFight, 'fieldStatus' | 'autoChallenge' | 'createController'> {
    let clearance: { trigger: 'zl' | 'auto'; map: string; water: number; invincible: boolean } | undefined;
    let active = false;
    let protection: Rule | undefined;

    /** Release the final damage rule as soon as the duel disarms. */
    function disarm() {
        active = false;

        if (clearance) {
            clearance.invincible = false;
        }

        protection?.remove();
        protection = undefined;
    }

    /**
     * Arm the next validated challenge or toggle protection during combat.
     *
     * @param enabled - Whether to suppress damage to Link.
     * @returns False for an invalid request or a missing attestation.
     */
    function setInvincible(enabled: boolean): boolean {
        if (!clearance || typeof enabled !== 'boolean') {
            return false;
        }

        clearance.invincible = enabled;

        if (active && enabled) {
            protection ??= damageTaken.add({ max: 0, last: true });
        } else {
            protection?.remove();
            protection = undefined;
        }

        return true;
    }

    /** Revoke the current trial clearance. */
    function clearTrial() {
        if (clearance) {
            /* Name the revoking context: fieldClear failures are otherwise silent, and a stale
               attestation reads as a permanent 'Poe pursuit veto' with no observable cause. */
            const { mode, map } = game.state();

            log.info('Margit trial clearance revoked', 'mode', mode, 'map', map, 'water', readWater());
        }

        disarm();
        clearance = undefined;
    }

    /**
     * Accept operator evidence only for an idle adult field without a conflicting actor.
     *
     * @param e - Untrusted trial submission from the operator.
     * @returns Whether the submission authorized the current map and water state.
     */
    function attest(e: Evidence | null | undefined): boolean {
        const { map, mode, frame, age, loading } = game.state();

        if (loading || mode !== 'play' || age !== 'adult' || (map !== field && map !== drained)) {
            return false;
        }

        if (e?.confirmed !== true || (e.trigger !== 'zl' && e.trigger !== 'auto')
            || !Number.isSafeInteger(e.checkedFrame) || e.checkedFrame < 0 || e.checkedFrame > frame
            || ![e.screenshot, e.field, e.actors, e.completionFlags].every((v) => typeof v === 'string' && v.trim())) {
            return false;
        }

        const water = readWater();

        if ((water !== 0 && water !== 1) || actors.list({ file: 'Enemy_Poe_Big' }).some(vetoesField)
            || actors.list({ file: 'Enemy_M2611da7a_MargitFight', limit: 1 }).length) {
            return false;
        }

        log.info('Margit trial attestation', JSON.stringify({
            ...e, frame, map, water,
            statement: 'Environment verified Poe-free to the extent observable; attesting for this controlled trial.',
        }));
        clearance = { trigger: e.trigger, map, water, invincible: false };

        return true;
    }

    const margitTrial = {
        attest,
        setInvincible,
        /**
         * Read current protection, not a request armed for the next challenge.
         *
         * @returns True when the zero-damage rule is active.
         */
        get invincible() {
            return protection !== undefined;
        },
        /**
         * Validation aid: land one native damage event on the active Margit so
         * her life crosses the 65% spectral phase threshold and the phase-2
         * spectral armaments become drawable. Single event; no loops and no
         * animation-rule injection.
         *
         * @param amount - Life to remove; 20 leaves 20 of the boss's 40.
         * @returns Whether a damage event was applied to the boss actor.
         */
        forcePhase(amount = 20) {
            const boss = actors.list({ file: 'Enemy_M2611da7a_MargitFight', limit: 1 }).at(0);
            const link = player.actor();

            if (!boss || !link?.actor) {
                return false;
            }

            return actors.damage(boss.actor, amount, link.actor);
        },

        /**
         * Validation aid: move Link into the summon ring so the automated trial
         * can restart after a hot-reload reset left him outside it. Uses the
         * game's own controller move, which grounds him at the destination.
         *
         * @param x - Destination x in metres.
         * @param y - Destination y in metres.
         * @param z - Destination z in metres.
         * @returns Whether the move was taken.
         */
        placeLink(x: number, y: number, z: number) {
            const ok = player.setPosition({ x, y, z });

            log.info('DIAG placeLink', x, y, z, ok);

            return ok;
        },

        /**
         * Diagnostic aid: log Link's life, protection state and the active Margit
         * once, so the operator can verify the zero-damage rule held before the
         * spectral phase is forced.
         *
         * @returns Link's current life, or undefined when Link is absent.
         */
        diag() {
            const link = player.actor();
            const boss = actors.list({ file: 'Enemy_M2611da7a_MargitFight', limit: 1 }).at(0);
            const { mode } = game.state();

            log.info('DIAG state', 'mode', mode, 'link', link ? `${link.life}/${link.maxLife}` : 'none',
                'inv', protection !== undefined, 'active', active, 'clear', !!clearance,
                'margit', boss ? `${boss.life}/${boss.maxLife}` : 'absent');

            return link?.life;
        },
    };

    Object.assign(globalThis, { margitTrial });
    log.info('Margit validation only: operator attestation required; no authoritative pursuit signal');

    /* DIAG: while a validated duel is active, sample Link HP, protection and the
       boss about every two seconds, so a protection drop (a 'movie' frame revoking
       clearance disarms it) shows in the log instead of silently killing Link. */
    let pollFrame = -120;

    game.update.on(() => {
        if (!active) {
            return;
        }

        const { frame, mode } = game.state();

        if (frame - pollFrame < 600) {
            return;
        }

        pollFrame = frame;
        const link = player.actor();
        const boss = actors.list({ file: 'Enemy_M2611da7a_MargitFight', limit: 1 }).at(0);

        log.info('DIAG poll', 'mode', mode, 'link', link ? `${link.life}/${link.maxLife}` : 'none',
            'inv', protection !== undefined, 'margit', boss ? `${boss.life}/${boss.maxLife}` : 'absent');
    });

    observeField(clearTrial);

    return {
        /**
         * Check whether the operator requested automatic entry.
         *
         * @returns True only while an automatic trial remains cleared.
         */
        autoChallenge: () => clearance?.trigger === 'auto',
        /**
         * Bind test protection to combat, not to field exploration.
         *
         * @param run - Validated duel.
         * @param cast - Attack callback.
         * @param bark - Voice callback.
         * @returns The normal combat controller.
         */
        createController(run, cast, bark) {
            active = true;
            run.own({ clear: disarm });

            if (clearance?.invincible) {
                setInvincible(true);
            }

            return createStaffController(run, cast, bark);
        },
        /**
         * Revoke clearance after a pursuit or a change to the validated field.
         *
         * @param _link - Player snapshot; the operator checks mount and party status.
         * @param poes - Big Poes currently visible to the actor query.
         * @returns Operator-controlled checks and the current pursuit clearance.
         */
        fieldStatus(_link, poes) {
            if (poes.some(vetoesField) || !clearance || clearance.map !== game.state().map || clearance.water !== readWater()) {
                clearTrial();
            }

            // The operator also controls single-player, on-foot and event conditions.
            return { singlePlayer: true, onFoot: true, eventsIdle: true, noPursuit: !!clearance };
        },
    };
}

installMargit({
    type: 'Enemy_M2611da7a_MargitFight',
    maxLife: 40,
    createController: createStaffController,
    ...(dev.enabled() ? validation() : production()),
});

/**
 * Record changes to the validation field and revoke stale evidence.
 *
 * @param clearTrial - Callback that withdraws the current attestation.
 */
function observeField(clearTrial: () => void) {
    let last = '';
    let nextSample = 0;

    /** Clear the sample history and attestation after a load. */
    function resetSample() {
        clearTrial();
        last = '';
        nextSample = 0;
    }

    game.mapLoading.on(resetSample);
    save.loaded.on(resetSample);

    // Observe the whole field, including approaches outside marker range and cancelled attempts.
    game.update.on(() => {
        const { frame, map, age, mode, loading, timeOfDay } = game.state();

        if (loading || age !== 'adult' || (map !== field && map !== drained)) {
            return resetSample();
        }

        const water = readWater();
        const poes = actors.list({ file: 'Enemy_Poe_Big' });

        if (mode === 'movie') {
            clearTrial();
        }

        let sample = `${map}:${mode}:${water}`;
        let pursuit = poes.length ? 'idle-distant' : 'unknown';
        const snapshots = [];

        for (const poe of poes) {
            const { actor, key, file, life, behaviour, position, velocity, visible, target } = poe;
            const animation = actors.animation(actor)?.[0]?.name ?? null;
            const targetKey = target ? actors.info(target)?.key ?? null : null;
            const signal = poeSignal(poe, animation);

            if (signal !== 'idle-distant') {
                clearTrial();

                if (pursuit !== 'chase') {
                    pursuit = signal;
                }
            }

            sample += `:${key}:${behaviour}:${animation}:${visible}:${targetKey}:${signal}`;
            snapshots.push({ key, file, life, behaviour, animation, position, velocity, visible, targetKey, signal });
        }

        if (sample === last && (!poes.length || frame < nextSample)) {
            return;
        }

        last = sample;
        nextSample = frame + 30;
        const expectedScene = water === 1 ? field : null;

        log.info('Margit trial field', JSON.stringify({
            frame, map, age, mode, timeOfDay, waterFlag, water,
            // The flag selects a navigation variant; game.state().map is the actual map reading.
            expectedScene: water === 0 ? drained : expectedScene,
            pursuit, poes: snapshots,
        }));
    });
}
