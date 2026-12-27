// Longshot's headless runner cannot inject the targeting stance or summon ray.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { setImmediate } from 'node:timers/promises';

const host = { map: 'HyruleField_Child', mode: 'play', refuse: false, pending: null, age: 'adult', zl: false, connected: true };

/**
 * Build a synchronous event channel for the fake host.
 *
 * @returns {object} Subscription and dispatch methods sharing one listener list.
 */
function event() {
    const listeners = new Set();

    return {
        /**
         * Subscribe in dispatch order.
         *
         * @param {(event: unknown) => void} fn - Handler invoked by the next event.
         * @returns {object} The subscription for this listener.
         */
        on(fn) {
            listeners.add(fn);

            return {
                /** Unsubscribe before the next event. */
                off() {
                    listeners.delete(fn);
                },
            };
        },
        /**
         * Deliver an event to each registered handler.
         *
         * @param {unknown} e - Payload for the simulated host event.
         */
        fire: (e) => {
            for (const fn of [...listeners]) {
                if (listeners.has(fn)) {
                    fn(e);
                }
            }
        },
    };
}

const p = { x: 123, y: 156.54, z: 234 };
const game = {
    mapLoading: event(), update: event(),
    /**
     * Read the simulated map and play state.
     *
     * @returns {object} Current frame, map, mode, age and loading flags.
     */
    state: () => ({ frame: 20, map: host.map, mode: host.mode, age: host.age, loading: false }),
};
const link = { life: 12, maxLife: 12, position: p, behaviour: 'Wait' };
const player = {
    /**
     * Read the fixture’s player state.
     *
     * @returns {object} Player state shared by this scenario.
     */
    state: () => link,
    /**
     * Apply an in-play health change to the simulated player.
     *
     * @param {{life: number}} changes - Requested health.
     * @returns {boolean} Whether the game accepted the write.
     */
    set({ life }) {
        if (host.mode !== 'play') {
            return false;
        }

        link.life = life;

        return true;
    },
    /**
     * Apply a collision-aware player move on the current map.
     *
     * @param {object} position - Destination in metres.
     * @returns {boolean} Whether the move was accepted.
     */
    setPosition(position) {
        link.position = position;

        return true;
    },
    /**
     * Use the fixture player as the actor snapshot.
     *
     * @returns {object} Player state shared by this scenario.
     */
    actor: () => link,
    /**
     * Read the scenario’s target lock.
     *
     * @returns {object|null|undefined} Selected actor, if any.
     */
    target: () => host.target,
};
const plays = [];
const removed = [];
const casts = [];
const live = new Map();
const data = new Map();
const writes = [];
const shapes = new Set();
const rates = new Set();
const caps = new Set();
const dealt = new Set();

/**
 * Apply the encounter's final damage ceilings to a native hit, before its callback.
 *
 * @param {object} hit - Target and source types, attribution, damage kinds and raw amount.
 * @returns {number} Damage remaining on the non-player side.
 */
function dealtDamage(hit) {
    let amount = hit.amount;

    for (const { where, max } of dealt) {
        if (hit.target !== 'Player' && (!where?.target || where.target === hit.target)
            && (!where?.sourceKind || where.sourceKind === hit.sourceKind)
            && (!where?.source?.type || where.source.type === hit.sourceType)
            && (!where?.source?.owner || where.source.owner === hit.ownerType)
            && (!where?.damageType || hit.kinds.includes(where.damageType))) {
            amount = Math.min(amount, max);
        }
    }

    return amount;
}

const save = {
    /**
     * Look up a saved value.
     *
     * @param {string} k - Storage key.
     * @returns {unknown} Saved value, or null when absent.
     */
    get: (k) => data.get(k) ?? null,
    /**
     * Record a write and update the in-memory save.
     *
     * @param {string} k - Storage key.
     * @param {unknown} v - Value to persist.
     */
    set: (k, v) => {
        data.set(k, v);
        writes.push(k);
    }, loaded: event(),
};

/** Simulate a slot written by a newer mod version. */
class NewerDataError extends Error {
}

/** Simulate a rejected save write when the quota is exhausted. */
class QuotaError extends Error {
}
let counter = 0;
const actors = {
    died: event(), guarded: event(), damaged: event(),
    /**
     * Select live actors by key or by file and proximity.
     *
     * @param {object} root0 - Actor query.
     * @param {string} root0.key - Exact key, if specified.
     * @param {string} root0.file - Optional actor file filter.
     * @param {object} root0.near - Optional position and distance constraint.
     * @returns {object[]} Matching live actor snapshots.
     */
    list: ({ key, file, near }) => {
        if (key) {
            return live.has(key) ? [live.get(key)] : [];
        }

        return [...live.values()].filter((a) => (!file || a.file === file) && (!near
            || Math.hypot(a.position.x - near.position.x, a.position.y - near.position.y, a.position.z - near.position.z) <= near.within));
    },
    /**
     * Provide a neutral walking animation unless a scenario overrides it.
     *
     * @returns {object[]} Native slot snapshots.
     */
    animation: () => [{ name: 'Walk' }],
    /**
     * Accept the simulated freeze request.
     *
     * @returns {boolean} Always true in this host.
     */
    freeze: () => true,
    /**
     * Leave native actors present unless the scenario simulates their removal.
     *
     * @returns {boolean} Native deletion was refused.
     */
    despawn: () => false,
    /**
     * Acknowledge movement without simulating native physics.
     *
     * @returns {boolean} Whether the write was accepted.
     */
    setPosition: () => true,
    /**
     * Accept a visibility change without rendering.
     *
     * @returns {boolean} Whether the write was accepted.
     */
    setVisible: () => true,
    /**
     * Track actors with playback rate overrides.
     *
     * @param {object} actor - Actor being adjusted.
     * @returns {boolean} Whether the override succeeded.
     */
    setAnimRate: (actor) => {
        rates.add(actor);

        return true;
    },
    /**
     * Remove an actor’s playback override.
     *
     * @param {object} actor - Actor whose animation is restored.
     * @returns {boolean} Whether the actor had an override.
     */
    clearAnimRate: (actor) => rates.delete(actor),
    /**
     * Record a removal and retire the matching live actor.
     *
     * @param {string} key - Actor key.
     * @returns {boolean} Whether the actor was still live.
     */
    remove: (key) => {
        removed.push(key);

        return live.delete(key);
    },
    /**
     * Honor deferred or refused spawn requests before allocating a new actor key.
     *
     * @param {object} root0 - Spawn request.
     * @param {string} root0.type - Actor file to instantiate.
     * @param {object} root0.position - Initial world position.
     * @returns {Promise<string|null>} New key, or null if the host refused the spawn.
     */
    spawn: async ({ type, position }) => {
        if (host.refuse) {
            return null;
        }

        if (host.pending) {
            await host.pending;
        }

        const key = String(++counter);

        const base = type === 'Enemy_M2611da7a_MargitFight' ? 40 : 24;
        const maxLife = host.lifeRule?.where.target === type ? host.lifeRule.min : base;

        live.set(key, { actor: {}, key, type, file: type, position, velocity: { x: 0, y: 0, z: 0 }, life: maxLife, maxLife });

        return key;
    },
};
/** Accept an ignored renderer or log operation. */
const noop = () => {
};

/**
 * Register a drawable with observable release behavior.
 *
 * @returns {object} Handle for the simulated world shape.
 */
const shape = () => {
    const s = {
        /**
         * Remove this shape from the active set.
         *
         * @returns {boolean} Whether this was the first release.
         */
        release: () => shapes.delete(s), setRotation: noop, setText: noop,
        /**
         * Record an animated mesh's size.
         *
         * @param {number} scale - Uniform scale.
         */
        setScale(scale) {
            s.scale = scale;
        },
        /**
         * Retain the placement from this frame.
         *
         * @param {object} point - World position.
         */
        moveTo(point) {
            s.point = { ...point };
        },
        /**
         * Apply changed style fields without resetting the rest.
         *
         * @param {object} style - Fields supplied by the mod.
         */
        setStyle(style) {
            Object.assign(s, style);
        },
    };

    shapes.add(s);

    return s;
};

/**
 * Apply the game's pixel bounds before registering a line or circle.
 *
 * @param {object} _origin - First endpoint or centre.
 * @param {object|number} _extent - Other endpoint or radius.
 * @param {object} [style] - Stroke appearance.
 * @returns {object} Handle for the simulated stroke.
 */
function stroke(_origin, _extent, style) {
    const width = style?.width;

    assert.ok(width === undefined || (Number.isFinite(width) && width >= 0.5 && width <= 16),
        `Longshot stroke width must be 0.5 to 16 pixels, got ${width}`);

    return shape();
}

const gfx = {
    /**
     * Simulate loading model data without a renderer.
     *
     * @param {string} path - Model asset.
     * @returns {Promise<string>} Asset identifier.
     */
    model: (path) => Promise.resolve(path),
    world: {
        line: stroke, billboard: shape, circle: stroke,
        /**
         * Track a world mesh with its initial transform and tint.
         *
         * @param {string} model - Asset identifier.
         * @param {object} point - World position.
         * @param {object} options - Rendering options.
         * @returns {object} World handle.
         */
        model: (model, point, options) => Object.assign(shape(), { model, point: { ...point }, ...options }),
    },
};
const audio = {
    /**
     * Prepare a track whose playback is observable by the scenario.
     *
     * @param {string} name - Asset path.
     * @returns {object} Sound with positional and non-positional playback methods.
     */
    load: (name) => ({
        /**
         * Record the cue and expose its playback controls.
         *
         * @returns {object} Voice handle for the recorded track.
         */
        play() {
            plays.push(name);

            return {
                setVolume: noop,
                /** End playback only if this track still owns the active voice. */
                stop: () => {
                    if (host.playing === name) {
                        host.playing = null;
                    }
                },
                /**
                 * Check the active cue against this asset.
                 *
                 * @returns {boolean} Whether the scenario still reports this track as playing.
                 */
                playing: () => host.playing === name,
            };
        },
        /**
         * Route actor-bound playback through the same cue recorder.
         *
         * @returns {object} Recorded voice handle.
         */
        playOn() {
            return this.play();
        },
    }),
};
const heights = new Map([
    [-74, 146.45], [-75, 146.41], [-90, 145.87], [-69, 146.69],
    [-84.086_4, 145.824_4], [-74.664_5, 146.404_5],
    [-82.452_9, 145.855_3],
]);
const api = {
    longshot: {
        /**
         * Disable optional capabilities until the test supplies them.
         *
         * @returns {boolean} False for the default host.
         */
        has: () => false, NewerDataError, QuotaError,
    },
    'longshot/dev': {
        default: {
            /**
             * Run production code unless the scenario enables validation.
             *
             * @returns {boolean} False in ordinary play.
             */
            enabled: () => false,
        },
    },
    'longshot/audio': { default: audio }, 'longshot/log': {
        default: {
            info: noop, warn: noop,
            /**
             * Surface an error log as a test failure.
             *
             * @param {string} e - Failure message.
             */
            error: (e) => {
                throw new Error(e);
            },
        },
    },
    'longshot/actors': { default: actors }, 'longshot/game': { default: game },
    'longshot/camera': {
        default: {
            /**
             * Supply a gameplay camera when set by a scenario.
             *
             * @returns {object|null} Eye position or unavailable camera.
             */
            state: () => host.eye ? { position: host.eye } : null,
        },
    },
    'longshot/player': { default: player }, 'longshot/storage': { save }, 'longshot/gfx': gfx,
    'longshot/input': {
        pointer: {},
        pad: {
            /**
             * Read the simulated controller and targeting button.
             *
             * @returns {object} Connection state and button snapshot.
             */
            state: () => ({ connected: host.connected, buttons: { zl: host.zl } }),
        },
    },
    'longshot/world': {
        /**
         * Project a ray onto the fixture’s fixed terrain.
         *
         * @param {object} from - Ray origin.
         * @returns {Promise<object>} Ground contact with the fixture height and upward normal.
         */
        ray: (from) => Promise.resolve({ hit: true, kind: 'ground', normal: { y: 1 }, position: { ...from, y: heights.get(from.x) ?? p.y } }),
        /**
         * Distinguish spawn clearance from general arena obstruction queries.
         *
         * @param {object} shape - Probe shape.
         * @param {object} _at - Probe centre.
         * @param {object} options - Actor exclusion and collision layers.
         * @returns {Promise<object[]|null|undefined>} Configured overlaps, or an unavailable result.
         */
        overlap: (shape, _at, options) => {
            const hits = shape.kind === 'capsule' ? host.spawnHits : host.obstructions;

            return Promise.resolve(typeof hits === 'function' ? hits(options) : hits);
        },
        /**
         * Sweep a shape along its centre path and settle with the scenario's configured first touch.
         *
         * @param {object} shape - Swept CastShape.
         * @param {object} from - Sweep start, in metres.
         * @param {object} to - Sweep end, in metres.
         * @param {object} options - Query options, including whether Link counts as a target.
         * @returns {Promise<object|null>} The configured ShapeHit, or null when the scenario sets none.
         */
        cast: (shape, from, to, options) => {
            casts.push({ shape, from, to, options });

            const result = typeof host.castResult === 'function'
                ? host.castResult({ shape, from, to, options })
                : host.castResult;

            return Promise.resolve(result ?? null);
        },
    },
    'longshot/rules': {
        actorLife: {
            /**
             * Give matching future spawns the rule's health floor.
             *
             * @param {object} rule - Scoped actor-life rule.
             * @returns {object} Handle for withdrawing the spawn rule.
             */
            add(rule) {
                host.lifeRule = rule;

                return {
                    /** Withdraw the rule without changing existing actors. */
                    remove() {
                        delete host.lifeRule;
                    },
                };
            },
        },
        damageDealt: {
            /**
             * Keep actor damage ceilings separate from Link's damage caps.
             *
             * @param {object} rule - Non-player hit constraints.
             * @returns {object} Handle for retiring this rule.
             */
            add(rule) {
                dealt.add(rule);

                return {
                    /**
                     * Remove this ceiling at the end of the attempt.
                     *
                     * @returns {boolean} Whether it was still registered.
                     */
                    remove: () => dealt.delete(rule),
                };
            },
        },
        damageTaken: {
            /**
             * Track a temporary damage cap.
             *
             * @param {object} rule - Native hit constraints.
             * @returns {object} Handle that can remove the cap.
             */
            add: (rule) => {
                const cap = {
                    rule,
                    /**
                     * Release this damage cap.
                     *
                     * @returns {boolean} Whether it was still active.
                     */
                    remove: () => caps.delete(cap),
                };

                caps.add(cap);

                return cap;
            },
        },
    },
    './hud.tsx': { hud: {} },
};

globalThis.__fieldTest = api;
const hooks = registerHooks({
    /**
     * Redirect known host imports to fixture URLs.
     *
     * @param {string} id - Requested module specifier.
     * @param {object} ctx - Node resolution context.
     * @param {(id: string, context: object) => object} next - Next resolver in the chain.
     * @returns {object} Fixture URL or the next resolver’s result.
     */
    resolve(id, ctx, next) {
        return Object.hasOwn(api, id) ? { url: `mock:${id}`, shortCircuit: true } : next(id, ctx);
    },
    /**
     * Expose fixture object properties as ESM exports.
     *
     * @param {string} url - Resolved module URL.
     * @param {object} ctx - Node loading context.
     * @param {(url: string, context: object) => object} next - Next loader in the chain.
     * @returns {object} Module source or the next loader’s result.
     */
    load(url, ctx, next) {
        if (!url.startsWith('mock:')) {
            return next(url, ctx);
        }

        const id = url.slice(5);
        const source = Object.keys(api[id]).map((k) => `export ${k === 'default' ? 'default ' : `const ${k}=`}globalThis.__fieldTest[${JSON.stringify(id)}].${k};`).join('\n');

        return { source, shortCircuit: true, format: 'module' };
    },
});

/**
 * Drain pending spawns before each simulated frame.
 *
 * @param {number} n - Number of updates at sixty frames per second.
 * @returns {Promise<void>} Resolves after the last update.
 */
async function tick(n) {
    // Let a resolved spawn deliver its key to the owning attempt before the next frame.
    for (let i = 0; i < n; i++) {
        await setImmediate();
        game.update.fire({ dt: 1 / 60 });
    }
}

/**
 * Hold targeting after an idle approach to the Watchman ring.
 *
 * @returns {Promise<void>} Resolves after the invitation and introduction.
 */
async function enter() {
    link.behaviour = 'Wait';
    await tick(3);
    link.behaviour = 'LockOnWait';
    await tick(245);
}

/** Clear scenario state and notify listeners of the new save. */
function reset() {
    game.mapLoading.fire();
    link.life = 12;
    link.behaviour = 'Wait';
    link.position = p;
    plays.length = 0;
    writes.length = 0;
    casts.length = 0;
    host.castResult = null;
    data.clear();
    host.refuse = false;
    host.pending = null;
    host.mode = 'play';
    Object.assign(host, { age: 'adult', zl: false, connected: true, target: null, obstructions: [], spawnHits: [], playing: null });
    Object.assign(link, { key: 'link', onGround: true, velocity: { x: 0, y: 0, z: 0 } });
    save.loaded.fire();
}

/**
 * Import an entry point and always detach the temporary module hooks.
 *
 * @param {string} entry - Entry specifier relative to this fixture.
 * @returns {Promise<void>} Settles once the entry finishes evaluating and hooks are removed.
 */
export async function loadEntry(entry) {
    try {
        await import(entry);
    } finally {
        hooks.deregister();
        delete globalThis.__fieldTest;
    }
}

export { host, p, game, actors, api, link, live, shapes, caps, dealt, dealtDamage, rates, data, save, writes, plays, casts, reset, enter, tick, NewerDataError, QuotaError };
