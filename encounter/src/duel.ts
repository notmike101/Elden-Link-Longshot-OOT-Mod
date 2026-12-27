import type { Store } from 'longshot';

type Point = { x: number; y: number; z: number };
const margitCenter = { x: -90, y: 145.87, z: 74 };
// Keep the recovery band inside both adult meshes' first open edge (26.258 m).
const margitRadius = 24;
const margitReserve = 26;

/**
 * Measure horizontal separation without counting elevation.
 *
 * @param a - First position.
 * @param b - Second position.
 * @returns Distance in metres.
 */
function distance(a: Point, b: Point): number {
    return Math.hypot(a.x - b.x, a.z - b.z);
}

/**
 * Face a target in the horizontal plane.
 *
 * @param from - Observer position.
 * @param to - Target position.
 * @returns Yaw in degrees from positive Z toward positive X.
 */
function bearing(from: Point, to: Point): number {
    return (Math.atan2(to.x - from.x, to.z - from.z) * 180) / Math.PI;
}

type Stage = 'Available' | 'Initializing' | 'Active' | 'PlayerDefeated' | 'BossDefeated' | 'Completed';

type EncounterKeys = { cleared: string; rematch: string; intro: string };

/**
 * Namespace progress flags for one encounter.
 *
 * @param id - Encounter identifier.
 * @returns Save keys for completion, rematches and the introduction.
 */
function encounterKeys(id: string): EncounterKeys {
    return { cleared: `${id}.cleared`, rematch: `${id}.rematch`, intro: `${id}.intro` };
}

type SpectralWeapon = {
    readonly name: Technique;
    readonly recovering: boolean;
    readonly actorKey?: string | null;
    step(dt: number): boolean;
    contact(source: string | null): boolean;
    clear(): void;
};
type Transient = SpectralWeapon | { clear(): void; step?: never };

/** Track a single attempt, its combat resources and persistent unlocks. */
class Duel {
    stage: Stage;
    readonly tactics = new Tactics();
    phase = 1;
    swings = 0;
    guards = 0;
    delay = 0;
    opening = 0;
    threat?: Technique;
    recovery = 0;
    /** First failed retirement, reported when the attempt is replaced. */
    cleanupError?: unknown;
    private owned? = new Set<Transient>();
    private disarmed = false;
    // Keep native keys during asynchronous removal, even after controller disposal.
    readonly shotKeys = new Set<string>();

    cleared: boolean;
    rematchAvailable: boolean;
    /**
     * Initialize a fresh attempt from the current unlocks.
     *
     * @param cleared - Whether the encounter was previously won.
     * @param rematchAvailable - Whether the player may challenge a cleared encounter again.
     */
    constructor(cleared: boolean, rematchAvailable = cleared) {
        this.cleared = cleared;
        this.rematchAvailable = rematchAvailable;
        this.stage = cleared ? 'Completed' : 'Available';
    }

    /**
     * Restore progress, allowing rematches on older saves with only a clear flag.
     *
     * @param save - Reader for the active slot.
     * @param keys - Progress keys for this encounter.
     * @returns Fresh attempt with the slot’s unlocks.
     */
    static enter(save: Pick<Store, 'get'>, keys: EncounterKeys): Duel {
        const cleared = save.get(keys.cleared) === true;
        const rematch = save.get(keys.rematch) === true;

        // Early saves had no unlock; a partial write must never lock out a cleared fight.
        return new Duel(cleared, rematch || cleared);
    }

    /**
     * Register a temporary resource or clear it immediately after disarmament.
     *
     * @param item - Resource belonging to this attempt.
     * @returns The supplied resource, even if already retired.
     */
    own<T extends Transient>(item: T): T {
        if (this.owned && !this.disarmed) {
            this.owned.add(item);
        } else {
            item.clear();
        }

        return item;
    }

    /**
     * Remove and clear a resource only if this attempt still owns it.
     *
     * @param item - Weapon, effect or controller to retire.
     */
    release(item: Transient) {
        if (this.owned?.delete(item)) {
            item.clear();
        }
    }

    /**
     * Check the attempt's native weapons, including shots awaiting deletion.
     *
     * @param key - Actor found inside the reserve.
     * @returns Whether the attempt owns that exact actor.
     */
    ownsCollider(key: string): boolean {
        if (this.shotKeys.has(key)) {
            return true;
        }

        if (this.owned) {
            for (const item of this.owned) {
                if (item.step && item.actorKey === key) {
                    return true;
                }
            }
        }

        return false;
    }

    /**
     * Offer a native contact to the first matching weapon.
     *
     * @param source - Source actor key reported by the engine.
     * @returns Whether a weapon consumed the contact.
     */
    contact(source: string | null): boolean {
        if (!source || !this.owned) {
            return false;
        }

        for (const item of this.owned) {
            if (item.step && item.contact(source)) {
                return true;
            }
        }

        return false;
    }

    /**
     * Advance weapons and expose the caster only when the entire volley is recovering.
     *
     * @param dt - Elapsed seconds since the previous update.
     * @returns First recorded step failure, or undefined when none was recorded.
     */
    stepWeapons(dt: number): unknown {
        if (!this.owned || this.stage !== 'Active') {
            return;
        }

        let threat: Technique | undefined;
        let recovery = 0;
        let failure: unknown;

        for (const item of this.owned) {
            if (!item.step) {
                continue;
            }

            try {
                if (!item.step(dt)) {
                    this.release(item);
                } else if (item.recovering) {
                    recovery = Math.max(recovery, spells[item.name].recovery);
                } else {
                    threat ??= item.name;
                }
            } catch (e) {
                this.release(item);
                failure ??= e;
            }
        }

        this.threat = threat;
        this.recovery = threat ? 0 : recovery;

        return failure;
    }

    /**
     * Retire each hazard once, even if another resource fails to clear.
     * A zero-HP snapshot still needs a confirmed win or loss.
     */
    disarm() {
        if (this.disarmed) {
            return;
        }

        this.disarmed = true;
        this.threat = undefined;
        this.recovery = 0;

        if (this.owned) {
            for (const item of this.owned) {
                try {
                    this.release(item);
                } catch (error) {
                    this.cleanupError ??= error;
                }
            }
        }
    }

    /** Disarm the attempt and close its resource registry. */
    private dispose() {
        this.disarm();
        this.owned = undefined;
    }

    /**
     * Dispose of this attempt without losing the current unlocks.
     *
     * @returns Replacement attempt with fresh combat state.
     */
    reset(): Duel {
        this.dispose();

        return new Duel(this.cleared, this.rematchAvailable);
    }

    /**
     * Open a counter window during active combat.
     *
     * @param duration - Duration of the opening in seconds.
     */
    createOpening(duration: number) {
        if (this.stage === 'Active') {
            this.opening = duration;
        }
    }

    /**
     * Count down the counter window without going below zero.
     *
     * @param dt - Elapsed seconds since the previous update.
     */
    tick(dt: number) {
        this.opening = Math.max(0, this.opening - dt);
    }

    /**
     * Consume one counter opportunity when the opponent defends against a player sword strike.
     *
     * @param source - Native damage source kind.
     * @param weapon - Weapon type reported by the guard event.
     * @returns Whether to award counter damage.
     */
    counter(source: string | null, weapon: string | null): boolean {
        if (this.stage !== 'Active' || !this.opening || source !== 'player' || !weapon?.startsWith('Weapon_Sword_')) {
            return false;
        }

        this.opening = 0;

        return true;
    }

    /**
     * Start an available encounter or unlocked rematch.
     *
     * @returns Whether the attempt entered initialization.
     */
    begin(): boolean {
        if (!this.owned) {
            return false;
        }

        if (this.stage !== 'Available' && !(this.stage === 'Completed' && this.rematchAvailable)) {
            return false;
        }

        this.stage = 'Initializing';

        return true;
    }

    /**
     * Enable combat after a successful summon.
     *
     * @returns Whether the initializing attempt became active.
     */
    activate(): boolean {
        if (!this.owned || this.stage !== 'Initializing') {
            return false;
        }

        this.stage = 'Active';

        return true;
    }

    /**
     * Resolve an active attempt once and unlock rematches after victory.
     *
     * @param win - True for a boss defeat, false for a player defeat.
     * @returns Whether this call recorded the outcome.
     */
    finish(win: boolean): boolean {
        if (!this.owned || this.stage !== 'Active') {
            return false;
        }

        this.stage = win ? 'BossDefeated' : 'PlayerDefeated';

        if (win) {
            this.cleared = true;
            this.rematchAvailable = true;
        }

        this.dispose();

        return true;
    }

    /**
     * Choose a startup delay while leaving native combo and contact handling intact.
     *
     * @param move - Current native animation name.
     * @param range - Horizontal separation from the player in metres.
     * @returns Delay in seconds, or zero to leave the animation alone.
     */
    windup(move: string, range: number): number {
        // A leap spans startup, loop and landing slots. Only delay its initial tell.
        if (move === 'JumpAttack_Lp' || move === 'JumpAttack') {
            return 0;
        }

        this.swings++;

        if (range > 5) {
            return 0;
        }

        if (this.swings === 1) {
            return 0.48;
        }

        if (move.includes('Triple')) {
            return this.phase === 1 ? 0.32 : 0.15;
        }

        if (this.guards >= 2) {
            this.guards = 0;

            return 0.62;
        }

        if (this.swings % 3 === 0) {
            return 0;
        }

        return this.phase === 1 ? 0.4 : 0.23;
    }

    /**
     * Enter the Watchman's second phase once at or below half life.
     *
     * @param life - Remaining life.
     * @param max - Maximum life.
     * @returns Whether the phase changed on this call.
     */
    advance(life: number, max: number): boolean {
        if (this.owned && this.phase === 1 && life > 0 && life <= max / 2) {
            this.phase = 2;

            return true;
        }

        return false;
    }
}

type Technique = 'dart' | 'maul' | 'sword';
const spells = {
    dart: { windup: 0.78, recovery: 0.5, radius: 0.72, pitch: 1.45 },
    maul: { windup: 1.08, recovery: 0.77, radius: 0.9, pitch: 0.55 },
    sword: { windup: 0.72, recovery: 0.53, radius: 0.78, pitch: 0.94 },
} as const;

/** Select Watchman casts from current spacing, past guards and recovery timers. */
class Tactics {
    cooldown = 1.35;
    last?: Technique;
    respite = 0;
    casts = 0;
    /**
     * Count down cast cooldown and post-contact respite.
     *
     * @param dt - Elapsed seconds since the previous update.
     */
    tick(dt: number) {
        this.cooldown = Math.max(0, this.cooldown - dt);
        this.respite = Math.max(0, this.respite - dt);
    }

    /**
     * Choose an eligible cast without committing it.
     *
     * @param phase - Current combat phase.
     * @param guards - Recent shield blocks.
     * @param range - Horizontal separation from the player in metres.
     * @param edge - Player distance from the arena centre in metres.
     * @param move - Current native animation name.
     * @returns Proposed technique or undefined when casting is unsafe.
     */
    choose(phase: number, guards: number, range: number, edge: number, move: string): Technique | undefined {
        if (this.cooldown > 0 || this.respite > 0 || edge > 13.5 || range < 1.7 || range > 10) {
            return;
        }

        if (move !== 'Walk' && move !== 'Run' && !move.startsWith('Brake_')) {
            return;
        }

        if (phase === 2 && (guards >= 1 || this.last !== 'maul') && range < 6.5) {
            return 'maul';
        }

        if (range > 4.2 || !this.casts) {
            return 'dart';
        }

        if (guards >= 2 || this.last !== 'sword') {
            return 'sword';
        }

        return phase === 2 ? 'maul' : 'dart';
    }

    /**
     * Record the cast and start its phase-dependent cooldown.
     *
     * @param name - Selected cast.
     * @param phase - Current combat phase.
     */
    commit(name: Technique, phase: number) {
        this.last = name;
        this.casts++;
        this.cooldown = (phase === 1 ? 7.7 : 5.4) + (name === 'maul' ? 1 : 0);
    }
}

/**
 * Sample a fixed aim point, allowing a thrown blade to travel beyond it.
 *
 * @param name - Attack path to sample.
 * @param from - Caster origin at commitment.
 * @param mark - Recorded target position.
 * @param t - Travel fraction clamped to zero through one.
 * @returns Weapon position in world metres.
 */
function trajectory(name: Technique, from: Point, mark: Point, t: number): Point {
    const r = Math.max(0.001, distance(from, mark));
    const dx = (mark.x - from.x) / r;
    const dz = (mark.z - from.z) / r;
    const u = Math.max(0, Math.min(t, 1));

    if (name === 'dart') {
        const along = Math.min(1.3, r * 0.5) + (r + 1.35 - Math.min(1.3, r * 0.5)) * u;
        const a = Math.min(1, along / r);

        return {
            x: from.x + dx * along,
            z: from.z + dz * along,
            y: from.y + (mark.y - from.y) * a + 0.55 + 1.85 * (1 - a),
        };
    }

    if (name === 'maul') {
        return { ...mark, y: mark.y + 0.24 + 3.5 * (1 - u * u * u) };
    }

    const side = 1.7 * (1 - 2 * u);

    return { x: mark.x + dz * side, z: mark.z - dx * side, y: mark.y + 0.45 + 2.4 * Math.max(0, 1 - u * 4) };
}

export type { Point, Stage, EncounterKeys, SpectralWeapon, Technique };
export { margitCenter, margitRadius, margitReserve, distance, bearing, encounterKeys, Duel, spells, Tactics, trajectory };
