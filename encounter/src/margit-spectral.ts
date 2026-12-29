import { has } from 'longshot';
import type { ActorInfo, AnimationRule, BoneState, Rotation } from 'longshot';
import actors from 'longshot/actors';
import game from 'longshot/game';
import { model, world } from 'longshot/gfx';
import log from 'longshot/log';
import { ray } from 'longshot/world';

import { bearing, distance, margitCenter, margitRadius } from './duel.ts';
import type { Duel, Point } from './duel.ts';
import type { SpectralProgress } from './margit-audio.ts';
import type { StaffCombat } from './margit-combat.ts';
import { bodyRules, closeReversal, jumpStartBlend, leaps, motionPlan, rootAt, rootYaw, turnPlayback } from './margit-motion.ts';
import { spectral } from './margit-moves.ts';
import type { Armament, SpectralAction } from './margit-moves.ts';
import { DaggerFlight } from './margit-shots.ts';
import { Strike } from './margit-strike.ts';
import { clearImpact, hammerImpact, staffImpact } from './margit-vfx.ts';

type Shape = ReturnType<typeof world.model>;
type Model = Awaited<ReturnType<typeof model>>;
const models = new Map<Armament, Model>();
const degrees = 180 / Math.PI;
const openers = ['WeaponAttackChance', 'WeaponAttack', 'WeaponTripleAttackChance', 'WeaponTripleAttack'];
const turns = ['Turn', 'QuickTurn'];
const landingExits = ['NoGuardWait', ...turns];
// The donor launches even if its startup clip is replaced. Never redirect any part of a native jump.
const transitions = ['Walk', 'Run', ...openers];
const handoffs = [...landingExits, 'Wait', ...transitions];
// The ranged Run donor can launch J1 underneath a replacement. Walk and weapon requests stay usable.
const leapEntries = transitions.filter((name) => name !== 'Run');
const leapHandoffs = handoffs.filter((name) => name !== 'Run');
const blendFrames = 6;
// These continuation commands occupy directly playable slots in the private graph.
const directStaff = new Set([3_005, 3_011, 3_012, 3_020]);
// Light cane contact intervals on the confirmed private clock, not extra damage windows.
const caneContacts: Partial<Record<number, ReadonlyArray<number>>> = {
    3_000: [35, 40], 3_001: [45, 49], 3_005: [35, 40], 3_006: [43, 49], 3_007: [43, 48],
    3_010: [48, 57], 3_011: [21, 25], 3_016: [25, 30], 3_018: [28, 34, 50, 53],
    3_019: [28, 32, 58, 62], 3_022: [34, 40, 80, 85], 3_023: [48, 51], 3_025: [26, 30],
    3_034: [45, 50, 84, 89],
};

/**
 * Match the next update to an active light hit, not the rest of the swing.
 *
 * @param action - Confirmed attack.
 * @param frame - Clip frame just sampled.
 * @returns Whether this cane can contact a shield.
 */
function caneActive(action: number, frame: number) {
    const windows = caneContacts[action];

    if (windows) {
        for (let i = 0; i < windows.length; i += 2) {
            if (frame >= windows[i] - 1 && frame < windows[i + 1]) {
                return true;
            }
        }
    }

    return false;
}

/**
 * The guard callback arrives after Repel. Check the shield before the next native contact.
 *
 * @returns Whether Link has a shield equipped.
 */
function shieldEquipped() {
    return has('game.flags.text') && !!game.flags.text('PlayerStatus.EquipShield');
}

/**
 * Load the same grip-local meshes used for the baked collision alignment.
 *
 * @param weapon - Private model suffix.
 */
async function preload(weapon: Armament) {
    try {
        models.set(weapon, await model(`art/M2611da7a_Margit${weapon}.glb`));
    } catch (error) {
        log.warn('Margit weapon unavailable', weapon, String(error));
    }
}

for (const weapon of ['Sword', 'Dagger', 'Hammer'] as const) {
    void preload(weapon);
}

/**
 * Apply Longshot's local Ry(yaw) Rx(-pitch) Rz(roll) to a rigid point or axis.
 *
 * @param point - Vector to transform in place.
 * @param angles - Bone or actor rotation.
 * @param [offset] - Translation for a point, omitted for an axis.
 */
function rotate(point: Point, angles: Rotation, offset?: Point) {
    const yaw = angles.yaw / degrees;
    const pitch = angles.pitch / degrees;
    const roll = angles.roll / degrees;
    const x = point.x * Math.cos(roll) - point.y * Math.sin(roll);
    const y = point.x * Math.sin(roll) + point.y * Math.cos(roll);
    const z = point.z * Math.cos(pitch) - y * Math.sin(pitch);

    point.x = x * Math.cos(yaw) + z * Math.sin(yaw) + (offset?.x ?? 0);
    point.y = y * Math.cos(pitch) + point.z * Math.sin(pitch) + (offset?.y ?? 0);
    point.z = z * Math.cos(yaw) - x * Math.sin(yaw) + (offset?.z ?? 0);
}

type Grip = { position: Point; rotation: Rotation; right: Point; forward: Point };
type BodySample = { frame: number; pose: Grip | undefined; end: number; protectedTake: boolean };

// Grip-local x/z in metres: the curved cutting edge, the sword bevels and the two striking faces.
const edges: Record<Armament, Array<[number, number, number, number]>> = {
    Dagger: [[0.17, 0.08, 0.62, 0.08], [0.62, 0.08, 0.91, 0.13], [0.91, 0.13, 1.13, 0.25]],
    Sword: [[0.34, -0.09, 2.45, 0], [0.34, 0.09, 2.45, 0]],
    Hammer: [[1.6, -0.79, 2.33, -0.79], [1.6, 0.79, 2.33, 0.79]],
    Staff: [],
};
const radiance = [
    { width: 16, color: '#ffac3224' },
    { width: 7, color: '#ffcd5458' },
    { width: 1.8, color: '#fff6c4ce' },
];

/**
 * Project an edge endpoint with the same joint basis as its mesh, without a second Euler conversion.
 *
 * @param out - Reusable endpoint for the native draw call.
 * @param pose - Current grip transform.
 * @param x - Along the weapon.
 * @param z - Across its face.
 */
function endpoint(out: Point, pose: Grip, x: number, z: number) {
    const { position, right, forward } = pose;

    out.x = position.x + x * right.x + z * forward.x;
    out.y = position.y + x * right.y + z * forward.y;
    out.z = position.z + x * right.z + z * forward.z;
}

/**
 * Compose only the ancestry of the active grip, including the moving hammer joint.
 *
 * @param boss - Current boss snapshot.
 * @param bones - Parent-local evaluated skeleton.
 * @param weapon - Joint suffix.
 * @param [root] - Actor origin used to render this pose.
 * @returns World pose if the chain is available.
 */
function grip(boss: ActorInfo, bones: ReadonlyArray<BoneState>, weapon: Armament, root = boss.position): Grip | undefined {
    let joint = bones.find((bone) => bone.name === `L_${weapon}`);

    if (!joint || !boss.rotation || !root) {
        return;
    }

    const position = { x: 0, y: 0, z: 0 };
    const forward = { x: 0, y: 0, z: 1 };
    const right = { x: 1, y: 0, z: 0 };
    const up = { x: 0, y: 1, z: 0 };

    for (;;) {
        rotate(position, joint.rotation, joint.translation);
        rotate(forward, joint.rotation);
        rotate(right, joint.rotation);
        rotate(up, joint.rotation);

        if (joint.parent < 0) {
            break;
        }

        joint = bones[joint.parent];
    }

    rotate(position, boss.rotation, root);
    rotate(forward, boss.rotation);
    rotate(right, boss.rotation);
    rotate(up, boss.rotation);
    const horizontal = Math.hypot(forward.x, forward.z);

    return {
        position, right, forward,
        rotation: {
            yaw: degrees * (horizontal < 0.000_001 ? Math.atan2(-right.z, right.x) : Math.atan2(forward.x, forward.z)),
            pitch: degrees * Math.atan2(forward.y, horizontal),
            roll: horizontal < 0.000_001 ? 0 : degrees * Math.atan2(right.y, up.y),
        },
    };
}

/**
 * Release independent attempt resources even when a native handle is already gone.
 *
 * @param release - Resource-specific retirement operation.
 */
export function retire(release: () => void) {
    try {
        release();
    } catch (error) {
        log.warn('Margit cleanup failed', String(error));
    }
}

/** One attempt's scoped substitutions, grip and released daggers. */
export class SpectralCombat {
    private readonly combat: StaffCombat;
    private readonly run: Duel;
    private readonly trace: boolean;
    private readonly enabled = has('actors.pose') && has('actors.setAnimationRules') && has('actors.clearAnimationRules');
    private armed = false;
    private selector?: ActorInfo['actor'];
    private ruleMove?: SpectralAction;
    private ruleEntries?: Array<string>;
    private rules?: ReturnType<typeof bodyRules>;
    private staggerRules?: ReturnType<typeof bodyRules>;
    private plantRules?: ReturnType<typeof bodyRules>;
    private readonly shieldRules: Partial<Record<'single' | 'strike' | 'setup', Array<AnimationRule>>> = {};
    private readonly pivotRules: Partial<Record<keyof typeof turnPlayback, Array<AnimationRule>>> = {};
    private readonly idlePivotRules: Partial<Record<keyof typeof turnPlayback | 'fixed', Array<AnimationRule>>> = {};
    private transformRules?: ReturnType<typeof bodyRules>;
    private landingRules?: Array<AnimationRule>;
    private flightRules?: Array<AnimationRule>;
    private pending?: SpectralAction;
    private staffHandoff?: 'issued' | { rules: Array<AnimationRule>; phase: number };
    private blending = 0;
    private missingPose = false;
    private conflictingClock = false;
    private late?: { move: SpectralAction; next: number; previous: number; expires: number };
    private landingWalk = 0;
    private landingDonor?: ActorInfo['behaviour'];
    private linked = false;
    private stride = false;
    private recovery?: {
        donor: ActorInfo['behaviour']; phase: number; frame: number; setup: boolean; releaseAt?: number; vacancyUntil?: number;
        stationary?: boolean;
    };

    private resumeTurn = false;
    blockingPivot = false;
    private interrupted = false;
    private offered?: SpectralAction;
    private diagWaiting?: SpectralAction;
    private diagOffered = 0;
    private diagIssued = 0;
    private diagCommitted = 0;
    private diagClockMismatch = 0;
    private diagReport = 0;
    private diagPresentAction = -1;
    private diagOfferWrap = 0;
    private diagOfferMove = 0;
    private active?: SpectralAction;
    private readonly body: BodySample = { frame: 0, pose: undefined, end: 0, protectedTake: false };
    private previous = -1;
    private serial = 0;
    private held?: Shape;
    private readonly glow: Array<Shape> = [];
    private readonly from = { x: 0, y: 0, z: 0 };
    private readonly to = { x: 0, y: 0, z: 0 };
    private aim?: Point;
    private heading?: Rotation;
    private planted?: Point;
    private groundedFrame = 0;
    private takeoff?: ReturnType<typeof motionPlan>;
    private hammerRoot?: Point;
    private retreatRoot?: Point;
    private retreatFrame = 0;
    private landed = false;
    private footing?: { point?: Point; origin: Point };
    private ready = false;
    private shots = new Set<DaggerFlight>();
    private strike?: Strike;
    private receipt?: Strike;
    private pulseWindow = -1;
    private pulseFrame = 0;
    private burstPlaced = false;

    /**
     * Keep attack choice and native resources local to this duel.
     *
     * @param run - Active attempt.
     * @param combat - Shared selector and recovery history.
     * @param trace - Record transition offers and native requests in developer mode.
     */
    constructor(run: Duel, combat: StaffCombat, trace: boolean) {
        this.run = run;
        this.combat = combat;
        this.trace = trace;

        if (trace) {
            log.info('DIAG spectral ctor', 'enabled', this.enabled, 'pose', has('actors.pose'),
                'setRules', has('actors.setAnimationRules'), 'clearRules', has('actors.clearAnimationRules'));
        }
    }

    /** Withdraw native rules before any update can return early. */
    revoke() {
        if (this.selector) {
            actors.setAnimVar(this.selector, 'MargitAction', 0);
            this.selector = undefined;
        }

        if (this.armed) {
            actors.clearAnimationRules();
            this.armed = false;
        }
    }

    /**
     * Keep the selected clip's identity for timing. Only its pose clock can commit the move.
     *
     * @param name - Actual slot-zero request.
     * @returns Logical clip name, or the untouched native staff request.
     */
    command(name: string) {
        // A delayed staff handoff still has the previous spectral leaf on slot zero.
        const move = this.pending?.weapon === 'Staff' ? this.active : this.pending ?? this.active ?? this.offered;

        return name === 'WeaponAttack' && move && move.weapon !== 'Staff' ? move.command : name;
    }

    /**
     * The clone reads MargitAction on entry to WeaponAttack; zero leaves A4 intact.
     *
     * @param boss - Owner of this attempt's native graph.
     * @param move - Selected leaf.
     * @returns Request name, or undefined when the leaf cannot be selected.
     */
    private select(boss: ActorInfo, move: SpectralAction) {
        if (move.weapon === 'Staff') {
            return move.command;
        }

        if (has('actors.setAnimVar') && actors.setAnimVar(boss.actor, 'MargitAction', move.action)) {
            this.selector = boss.actor;

            return 'WeaponAttack';
        }
    }

    /**
     * Look up a released shot without consuming an event or allowing reflected ownership.
     *
     * @param source - Native projectile key.
     * @param owner - Native owner when present.
     * @returns Matching attempt-local projectile.
     */
    shot(source: string | null, owner: string | null): DaggerFlight | undefined {
        for (const shot of this.shots) {
            if (shot.matches(source, owner, this.serial)) {
                return shot;
            }
        }
    }

    /**
     * The model tint can only darken. Layer unlit strokes from a soft amber fringe to a narrow ivory core.
     *
     * @param weapon - Currently visible prop.
     * @param pose - Confirmed hand pose.
     */
    private illuminate(weapon: Armament, pose: Grip) {
        let index = 0;

        for (const [x, z, endX, endZ] of edges[weapon]) {
            endpoint(this.from, pose, x, z);
            endpoint(this.to, pose, endX, endZ);

            for (const style of radiance) {
                const stroke = this.glow.at(index++);

                if (stroke) {
                    stroke.setPoints(this.from, this.to);
                } else {
                    this.glow.push(world.line(this.from, this.to, style));
                }
            }
        }
    }

    /** Retire the spectral strike, if one is active, back to the attempt. */
    private retireStrike() {
        const strike = this.strike;

        this.strike = undefined;

        const placed = this.burstPlaced;

        this.burstPlaced = false;

        if (strike && placed && strike.withdraw()) {
            if (this.receipt) {
                this.run.release(this.receipt);
            }

            this.receipt = strike;
        } else if (strike) {
            this.run.release(strike);
        }
    }

    /**
     * Only 3035 has independent sword bursts. A charge's follow-up cues never deal damage.
     *
     * @param boss - Current boss snapshot.
     * @param target - Player position.
     * @param move - Confirmed private action.
     * @param frame - Current source sample.
     * @param range - Horizontal separation.
     * @param dt - Unpaused seconds since the previous update.
     */
    private pulseDamage(boss: ActorInfo, target: Point, move: SpectralAction, frame: number, range: number, dt: number) {
        if (move.action !== 3_035) {
            return;
        }

        // Native spawn takes four updates here. Park early, but never queue a future burst hit.
        const active = move.pulses.findIndex(([start, end]) => frame >= start - 8 && frame <= end);

        if (active === -1) {
            this.retireStrike();
            this.pulseWindow = -1;

            return;
        }

        if (active !== this.pulseWindow) {
            this.pulseWindow = active;
            // A skipped gap must retire the previous window, including an unresolved spawn.
            this.retireStrike();
            this.strike = this.run.own(new Strike('sword', target));
        }

        const [start, end] = move.pulses[active];

        if (frame < start || !this.strike) {
            return;
        }

        // A stalled pose cannot extend the inclusive 30 Hz window, even while the spawn is pending.
        this.pulseFrame = this.previous < start ? frame : Math.max(frame, this.pulseFrame + 30 * dt);

        if (this.pulseFrame >= end + 1) {
            this.retireStrike();

            return;
        }

        if (!this.strike.actorKey) {
            return;
        }

        if (!this.inSwing(move, boss, target, range)) {
            if (this.burstPlaced) {
                this.retireStrike();
            }
        } else if (!this.burstPlaced) {
            this.strike.landAt(target);
            this.burstPlaced = true;
        }
    }

    /**
     * Whether Link stands inside this swing's authored reach for the current pulse window.
     *
     * @param move - Confirmed private action.
     * @param boss - Current boss snapshot.
     * @param target - Player position.
     * @param range - Horizontal separation.
     * @returns True when the sweep's range band and heading cone both cover Link.
     */
    private inSwing(move: SpectralAction, boss: ActorInfo, target: Point, range: number) {
        if (!boss.position || !boss.rotation || Math.abs(target.y - boss.position.y) > 0.75
            || distance(target, margitCenter) >= margitRadius || range < move.range[0] || range > move.range[1]) {
            return false;
        }

        const angle = ((bearing(boss.position, target) - boss.rotation.yaw + 540) % 360) - 180;

        return Math.abs(angle) <= move.angle;
    }

    /** Retire the grip and its light together, including on player loss. */
    private releaseGrip() {
        const held = this.held;

        this.held = undefined;

        for (const stroke of this.glow) {
            retire(() => stroke.release());
        }

        this.glow.length = 0;

        held?.release();
    }

    /** A hit or heavy guard recoil ends optional extensions, not the current native take. */
    stopLinks() {
        // A linked slot can change one sample before its pose confirms the new take.
        if (this.active || this.linked) {
            this.interrupted = true;
            this.combat.cancelFollow();

            // Withdraw an unconsumed redirect, but never stop a take the donor already began.
            if (this.pending && this.staffHandoff !== 'issued') {
                this.revoke();
            }
        }
    }

    /**
     * Retire this take without taking an already flying dagger away.
     *
     * @param [continuing] - Carry the current string through a pending slot change.
     */
    private exit(continuing = false) {
        if (this.active || this.linked) {
            this.combat.exited(this.active, continuing);
        }

        if (!continuing) {
            this.combat.reserved = undefined;
        }

        const carry = continuing && !this.interrupted && this.pending?.weapon === this.active?.weapon
            && this.pending?.visible[0]?.[0] === 0;

        this.late = undefined;
        this.active = undefined;
        this.pending = undefined;
        this.staffHandoff = undefined;
        this.blending = 0;
        this.linked = continuing;
        this.stride = false;
        this.interrupted &&= continuing;
        this.previous = -1;
        this.aim = undefined;
        this.heading = undefined;
        this.planted = undefined;
        this.takeoff = undefined;
        this.hammerRoot = undefined;
        this.retreatRoot = undefined;
        this.footing = undefined;
        this.landed = false;
        this.pulseWindow = -1;

        if (!carry) {
            retire(() => this.releaseGrip());
        }

        this.retireStrike();

        for (const shot of this.shots) {
            if (!shot.launched) {
                retire(() => shot.clear());
            }
        }
    }

    /**
     * Retire all weapons, including delayed spawns and flight after a stagger.
     *
     * @param playerDied - Keep only the released, self-expiring hammer burst on loss.
     */
    clear(playerDied: boolean) {
        retire(() => this.revoke());
        this.recovery = undefined;

        if (!playerDied) {
            retire(clearImpact);
        }

        this.offered = undefined;
        this.burstPlaced = false;

        if (this.receipt) {
            this.run.release(this.receipt);
            this.receipt = undefined;
        }

        this.exit();

        for (const shot of this.shots) {
            retire(() => shot.clear());
        }

        this.shots.clear();
    }

    /**
     * Choose a one-update substitution before a native opener begins.
     *
     * @param boss - Live boss in a grounded neutral state.
     * @param target - Local player position.
     * @param range - Horizontal separation.
     * @param room - Remaining movement and escape space inside the ring.
     * @returns Eligible opener, if its animation and any required model are ready.
     */
    private offer(boss: ActorInfo, target: Point, range: number, room: number) {
        if (this.trace && ++this.diagOfferWrap % 30 === 0) {
            log.info('DIAG offer-in', 'onGround', boss.onGround, 'shots', this.shots.size,
                'behaviour', boss.behaviour, 'pos', !!boss.position, 'rot', !!boss.rotation, 'ready', this.ready);
        }

        if (!boss.position || !boss.rotation || !boss.onGround || boss.life === 0 || this.shots.size
            || (boss.behaviour === 'JumpAttack' && this.combat.current?.action.id !== 'jump')) {
            this.combat.reserved = undefined;

            return;
        }

        const angle = bearing(boss.position, target) - boss.rotation.yaw;
        const move = this.combat.offer(range, ((angle + 540) % 360) - 180, target.y - boss.position.y, room);

        if (this.trace && ++this.diagOfferMove % 30 === 0) {
            let model: boolean | null = null;

            if (move && move.weapon !== 'Staff') {
                model = models.has(move.weapon);
            }

            log.info('DIAG offer-move', 'move', move ? move.weapon : 'null', 'model', model, 'ready', this.ready);
        }

        if (!move || (move.weapon !== 'Staff' && !models.has(move.weapon))) {
            this.combat.reserved = undefined;

            return;
        }

        if (!this.ready) {
            const bones = actors.pose(boss.actor);

            if (!bones?.some((bone) => bone.name === 'L_Spear')) {
                this.combat.reserved = undefined;

                return;
            }

            this.ready = true;
        }

        return move;
    }

    /**
     * Native blends and private replacements share one mod-wide table. Reuse it until the offer changes.
     *
     * @param boss - Attempt-owned actor.
     * @param move - Optional opener; absent during attacks and recovery.
     * @param [range] - Separation for the donor's running jump decision.
     * @param [shield] - Preserve the native single swing through a shield contact.
     * @returns Whether an opener can replace the next grounded stride.
     */
    private arm(boss: ActorInfo, move?: SpectralAction, range = 0, shield = false) {
        const attacks = move && leaps[move.action] && range > closeReversal ? leapEntries : transitions;
        const exits = this.combat.current?.action.id === 'jump' ? landingExits : turns;
        const requests = move?.action === 3_024 ? exits : attacks;

        const command = move && this.select(boss, move);

        if (move && !command) {
            this.combat.reserved = undefined;

            return false;
        }

        if (!this.rules || this.ruleMove !== move || this.ruleEntries !== requests) {
            this.rules = bodyRules(boss.key, requests, move && command ? { command, lock: move.lock } : undefined);
            this.ruleMove = move;
            this.ruleEntries = requests;
        }

        let rules = this.rules;

        if (shield) {
            this.shieldRules.single ??= rules.map((rule) => rule.name === 'Repel'
                ? { key: boss.key, slot: 0, name: 'Repel', cancel: true }
                : rule);
            rules = this.shieldRules.single;
        }

        this.armed = actors.setAnimationRules(rules);

        if (this.armed) {
            this.offered = move;
        } else {
            this.combat.reserved = undefined;
            this.revoke();
        }

        return this.armed && requests === attacks;
    }

    /**
     * Start playable continuations directly. Other staff commands require a donor request.
     *
     * @param boss - Owner of the body slot.
     * @param move - Eligible follow-up.
     * @param range - Separation at the follow-up cue.
     * @returns Whether the handoff was queued, not whether the move started.
     */
    private redirect(boss: ActorInfo, move: SpectralAction, range: number): boolean {
        const blend = Math.min(blendFrames, move.lock - 1);

        if (directStaff.has(move.action)) {
            // The donor can request a stride before either the new slot or its pose is visible.
            this.holdStrike(boss.key);

            if (this.armed && actors.play(boss.actor, 0, move.command, { blend })) {
                this.staffHandoff = 'issued';

                return true;
            }

            this.revoke();

            // The charge must not restart from a later pulse or a delayed stride.
            if (move.action === 3_020) {
                return false;
            }
        }

        const replace = this.select(boss, move);

        if (!replace) {
            return false;
        }

        // Releasing a cane at 16213 lets the donor turn instead of retreating.
        if (this.active?.weapon === 'Staff' && move.weapon !== 'Staff') {
            this.holdStrike(boss.key, this.body.protectedTake);

            if (actors.play(boss.actor, 0, replace, { blend })) {
                return true;
            }

            this.revoke();

            return false;
        }

        const entries = leaps[move.action] && range > closeReversal ? leapHandoffs : handoffs;
        const rules: Array<AnimationRule> = entries.map((name) => ({ key: boss.key, slot: 0, name, replace, blend }));

        rules.push({ key: boss.key, slot: 0, name: 'JumpAttack_St', blend: jumpStartBlend });
        this.armed = actors.setAnimationRules(rules);

        if (this.armed && move.weapon === 'Staff') {
            // Clearing an uninterrupted stride can leave the body empty until the next attack.
            this.staffHandoff = { rules, phase: this.run.phase };

            return true;
        }

        if (this.armed && actors.stopAnimation(boss.actor, 0, { blend })) {
            return true;
        }

        this.revoke();
        this.arm(boss);

        return false;
    }

    /**
     * Keep a repeated wait, turn or walk request from erasing a planted strike.
     * Never cancel a native BackStep: replaying the landing cannot restart the donor's behaviour.
     *
     * @param key - Attempt-owned body.
     * @param [protectedTake] - A transition, leap or settle holds through taunts; an idle pivot allows a native single.
     * @param [alternate] - Let the native donor correct a wide turn with the other pivot.
     * @param [shield] - Keep a light cane stroke playing through a held block.
     */
    private holdStrike(key: string, protectedTake: boolean | 'flight' | 'landing' | 'pivot' = false,
        alternate?: keyof typeof turnPlayback, shield = false) {
        if (!this.plantRules) {
            this.plantRules = handoffs.map((name) => ({ key, name, slot: 0, cancel: true }));
            // Cancelling Run does not cancel the donor's jump. Keep its native startup blend.
            this.plantRules.push({ key, slot: 0, name: 'JumpAttack_St', blend: jumpStartBlend });
        }

        let rules = this.plantRules;

        if (alternate) {
            this.pivotRules[alternate] ??= this.plantRules.map((rule) => rule.name === alternate
                ? { key, slot: 0, name: alternate, ...turnPlayback[alternate] }
                : rule);
            rules = this.pivotRules[alternate];
        }

        if (protectedTake === 'pivot') {
            // Cancelling this one-shot opener can strand the JumpAttack donor on its turn slot.
            const pivot = alternate ?? 'fixed';

            this.idlePivotRules[pivot] ??= rules.filter((rule) => rule.name !== 'WeaponAttackChance');
            rules = this.idlePivotRules[pivot];
        } else if (protectedTake) {
            this.transformRules ??= [
                ...this.plantRules,
                { key, name: 'Intimidation', slot: 0, cancel: true },
            ];
            rules = this.transformRules;

            if (protectedTake !== true) {
                this.landingRules ??= [...rules, { key, slot: 0, name: 'Land', cancel: true }];
                rules = this.landingRules;
            }

            if (protectedTake === 'flight') {
                this.flightRules ??= [...rules, { key, slot: 0, name: 'Fall', cancel: true }];
                rules = this.flightRules;
            }
        }

        if (shield) {
            const kind = protectedTake ? 'setup' : 'strike';

            this.shieldRules[kind] ??= [...rules, { key, name: 'Repel', slot: 0, cancel: true }];
            rules = this.shieldRules[kind];
        }

        this.armed = actors.setAnimationRules(rules);
    }

    /**
     * Resolve one step or landing. An unsupported destination blocks the movement.
     * Exit detaches the result; only the active animation tick can move the body.
     *
     * @param next - Committed horizontal destination.
     * @param origin - Last accepted ground step, before actor feedback arrives.
     * @param [depth] - Vertical search distance on either side of the takeoff elevation.
     */
    private async probeStep(next: Point, origin: Point, depth = 0.5) {
        const step: { point?: Point; origin: Point } = { origin };

        this.footing = step;
        try {
            const hit = await ray(
                { ...next, y: next.y + depth }, { ...next, y: next.y - depth },
                { ground: true, objects: false, characters: false, water: true },
            );

            if (hit?.hit && !hit.inside && hit.kind === 'ground' && hit.normal && hit.normal.y >= 0.85) {
                step.point = { ...next, y: hit.position.y };
            }
        } catch (error) {
            log.warn('Margit movement probe failed', String(error));
        }
    }

    /**
     * Supply the missing actor-root travel of the in-place takes. Use native collision
     * movement and a frozen landing target, never teleportation or input tracking.
     *
     * @param boss - Current body.
     * @param move - Active action.
     * @param frame - Source clock.
     * @param target - Player position before commitment.
     * @returns Accepted hammer leap origin for the next rendered pose.
     */
    private travel(boss: ActorInfo, move: SpectralAction, frame: number, target: Point) {
        let position = boss.position;
        const heading = this.heading ?? boss.rotation;
        const leap = leaps[move.action];

        if (!position || !heading) {
            return;
        }

        // Keep one grounded reference across brief slope gaps, never pull an airborne actor back.
        const drift = this.planted ? distance(position, this.planted) : 0;

        const displaced = this.planted && (drift > 0.45 || boss.frame - this.groundedFrame > 3
            || Math.abs(position.y - this.planted.y) > 0.02);

        /* A redirected Walk keeps advancing its controller beneath the private pose.
           Hold only the planted portions; take a fresh foothold after each flight or lunge. */
        const canPlant = this.takeoff
            ? this.previous >= this.takeoff.end && (leap ? frame > this.takeoff.end : !this.footing)
            : !leap || frame < leap.start || !this.footing?.point;

        if (canPlant && this.planted && !displaced && !boss.onGround && (!leap || this.landed)) {
            return;
        }

        if ((this.linked || this.stride) && boss.onGround && canPlant && !displaced && boss.life !== 0
            && boss.behaviour !== 'BackStep' && boss.behaviour !== 'JumpAttack') {
            this.groundedFrame = boss.frame;
            this.planted ??= position;

            if (drift > 0.001 || boss.behaviour === 'Run' || boss.behaviour === 'Walk' || boss.behaviour === 'Strafe') {
                // A later stride's height at the original XZ lifts the body off sloping ground.
                actors.setPosition(boss.actor, this.planted);
            }
        } else {
            this.planted = undefined;
        }

        const advance = move.action === 3_022 || (this.linked && move.action === 3_016);
        const retreat = move.action === 3_009;

        if (!leap && !retreat && move.action !== 3_017 && !advance) {
            return;
        }

        const groundStart = advance ? move.lock : 0;
        const start = leap?.start ?? (retreat ? 28 : groundStart);

        // Aim fixes the feet several metres behind the impact. Probe there once before takeoff.
        if (leap && this.aim && this.previous < move.lock) {
            const arc = motionPlan(move.action, frame, position, this.aim, heading.yaw);
            const feet = rootAt(arc, arc.end, position.y);

            if (distance(feet, margitCenter) < margitRadius - 1) {
                void this.probeStep(feet, position, 3);
            }
        }

        // Never enter midway through a leap if the terrain query missed the launch window.
        if (frame < start || (leap && !this.takeoff && (!boss.onGround || !this.footing?.point || frame > start + 3))) {
            return;
        }

        if (leap && (boss.life === 0 || (this.takeoff && position.y < Math.min(this.takeoff.origin.y, this.footing!.point!.y) - 0.32))) {
            this.takeoff = undefined;
            this.footing = undefined;
            this.landed = false;

            return;
        }

        this.takeoff ??= motionPlan(move.action, frame, position, this.aim ?? target, heading.yaw);
        const plan = this.takeoff;

        if (!leap && this.footing) {
            const point = this.footing.point;

            if (!point || frame > plan.end + 1 || distance(position, this.footing.origin) > 0.6 || !actors.setPosition(boss.actor, point)) {
                return;
            }

            // This snapshot predates the write. Probe from the step just accepted, not two steps back.
            position = point;
            this.footing = undefined;

            // The hand renders the accepted step one update before the actor reports it.
            if (move.releases.length && boss.onGround && boss.behaviour !== 'BackStep' && boss.behaviour !== 'JumpAttack') {
                this.retreatRoot = point;
                this.retreatFrame = boss.frame + 1;
            }

            if (frame > plan.end && (this.linked || this.stride)) {
                this.planted = point;
                this.groundedFrame = boss.frame;
            }
        }

        // A skipped last descent sample still owes one landing write, not another tracking update.
        const landing = leap && this.previous >= start && this.previous < plan.end && frame <= leap.impact + 2;

        if ((frame > plan.end && !landing) || (!leap && (frame === plan.start || (!plan.dx && !plan.dz)))) {
            return;
        }

        const next = rootAt(plan, frame, leap ? this.footing!.point!.y : position.y);

        if (distance(next, margitCenter) < margitRadius - 1 && distance(position, margitCenter) < margitRadius - 1) {
            if (leap) {
                if (actors.setPosition(boss.actor, next)) {
                    this.landed = frame >= plan.end;

                    return next;
                }
            } else if (distance(position, next) <= 0.6) {
                // Bound catch-up after missed samples; never jump across untested terrain.
                void this.probeStep(next, position);
            }
        }
    }

    /**
     * Turn during the windup only. Do not pivot through a player who got behind the swing.
     *
     * @param boss - Current actor and body rotation.
     * @param target - Last observed player location.
     * @param dt - Active update time in seconds.
     */
    private face(boss: ActorInfo, target: Point, dt: number) {
        if (!boss.rotation || !boss.position) {
            return;
        }

        const yaw = boss.rotation.yaw;
        const delta = ((bearing(boss.position, target) - yaw + 540) % 360) - 180;
        const error = Math.abs(delta);

        if (error > 0.5 && error <= 90 && dt > 0) {
            // Brake inside the last 12 degrees instead of snapping through the remaining arc.
            const step = Math.min(120, error * 10) * Math.min(dt, 0.05);

            actors.setRotation(boss.actor, { ...boss.rotation, yaw: yaw + Math.sign(delta) * step });
        }
    }

    /**
     * Show the real evaluated grip and arm native throws at their authored samples.
     *
     * @param boss - Confirmed boss.
     * @param target - Player position before tracking locks.
     * @param move - Confirmed private action.
     * @param pose - Observed prop grip. The cane is already skinned to the body.
     * @param frame - Current source sample.
     * @param rootBlocked - The controller already supplied a correction this update.
     */
    private present(boss: ActorInfo, target: Point, move: SpectralAction, pose: Grip | undefined, frame: number, rootBlocked: boolean) {
        if (!this.aim && (frame >= move.lock || move.action === 3_024)) {
            this.aim = { ...target };
            this.heading = boss.rotation ? { ...boss.rotation } : undefined;
        }

        if (rootBlocked) {
            // A containment correction invalidates the old path, including any pending floor probe.
            this.takeoff = undefined;
            this.planted = undefined;
            this.footing = undefined;
            this.landed = false;
        } else if (this.heading && move.action === 3_024) {
            const yaw = this.heading.yaw + rootYaw(frame);

            if (yaw !== boss.rotation?.yaw) {
                actors.setRotation(boss.actor, { ...this.heading, yaw });
            }
        } else if (this.heading && boss.rotation?.yaw !== this.heading.yaw && !move.releases.length) {
            actors.setRotation(boss.actor, this.heading);
        }

        this.hammerRoot = rootBlocked ? undefined : this.travel(boss, move, frame, target);

        const mesh = models.get(move.weapon);

        if (this.trace && this.diagPresentAction !== move.action) {
            this.diagPresentAction = move.action;
            log.info('DIAG present', 'action', move.action, 'weapon', move.weapon, 'mesh', !!mesh,
                'pose', !!pose, 'gripToTarget', pose ? distance(pose.position, target).toFixed(2) : 'nopose');
        }

        if (!mesh || !pose) {
            return;
        }

        for (const release of move.releases) {
            const draw = release - 12;

            if (this.previous < draw && frame >= draw && frame < release) {
                this.shots.add(new DaggerFlight(this.run, boss.key, this.serial, release, mesh));
            }

            if (this.previous >= release || frame < release) {
                continue;
            }

            for (const shot of this.shots) {
                if (shot.marker !== release) {
                    continue;
                }

                if (frame < release + 2 && distance(target, margitCenter) < margitRadius) {
                    shot.launch(pose.position, target);
                } else {
                    shot.clear();
                }
            }
        }

        this.showGrip(move, mesh, pose, frame);
    }

    /**
     * Bind only the model and its light. A late pose must not issue a second attack.
     *
     * @param move - Issued leaf.
     * @param mesh - Loaded grip model.
     * @param pose - Current hand transform.
     * @param frame - Confirmed sample, or zero during a continuous handoff.
     */
    private showGrip(move: SpectralAction, mesh: Model, pose: Grip, frame: number) {
        const visible = move.visible.some(([start, end]) => frame >= start && (frame < end || (frame === end && !move.releases.includes(end))));

        if (!visible) {
            this.releaseGrip();

            return;
        }

        if (this.held) {
            this.held.moveTo(pose.position);
            this.held.setRotation(pose.rotation);
        } else {
            this.held = world.model(mesh, pose.position, pose.rotation);
        }

        this.illuminate(move.weapon, pose);
    }

    /**
     * Use the rendered root for the held model only. A throw always leaves the measured hand.
     *
     * @param boss - Current owner.
     * @param move - Sampled attack.
     * @param frame - Confirmed clip sample or the last visible frame during a clock gap.
     * @returns Accepted root for this pose, otherwise use actor telemetry.
     */
    private gripRoot(boss: ActorInfo, move: SpectralAction, frame: number) {
        if (move !== this.active) {
            return;
        }

        const step = this.retreatRoot;

        if (step && this.retreatFrame === boss.frame && frame < move.releases[0]
            && boss.onGround && boss.behaviour !== 'BackStep' && boss.behaviour !== 'JumpAttack'
            && boss.position && distance(boss.position, step) <= 0.6 && Math.abs(boss.position.y - step.y) <= 0.5) {
            return step;
        }

        return this.hammerRoot;
    }

    /**
     * A grip can follow a live hand through a clock gap or a same-weapon blend.
     *
     * @param boss - Current owner.
     * @param move - Current take or accepted successor.
     * @param bones - Current pose, not the last grip in world space.
     */
    private carryGrip(boss: ActorInfo, move: SpectralAction, bones: ReadonlyArray<BoneState> | null | undefined) {
        const active = move === this.active;
        const pose = bones && boss.life !== 0 && move.weapon !== 'Staff'
            && grip(boss, bones, move.weapon, this.gripRoot(boss, move, this.previous));

        if (pose) {
            this.showGrip(move, models.get(move.weapon)!, pose, active ? this.previous : 0);
        } else {
            this.releaseGrip();
        }
    }

    /**
     * Validate the body once, before poise can displace the first confirmed sample.
     *
     * @param boss - Current boss snapshot.
     * @param name - Logical slot-zero command.
     * @returns Matched clock, grip and release boundary, or no confirmed body.
     */
    sample(boss: ActorInfo, name: string) {
        const move = this.pending?.command === name ? this.pending : this.active ?? this.offered ?? this.late?.move;

        this.missingPose = false;
        this.conflictingClock = false;

        if (!move || (this.late ? name !== 'WeaponAttack' : move.command !== name)) {
            return;
        }

        const bones = actors.pose(boss.actor);
        const clock = bones?.find((bone) => bone.name === 'L_Spear')?.translation;

        if (!clock || Math.abs(clock.y * 10_000 - move.action) > 0.01) {
            this.missingPose = !clock;

            this.conflictingClock = !!clock && spectral.some((other) => Math.abs(clock.y * 10_000 - other.action) <= 0.01);

            const handoff = (this.linked && !this.active) || this.pending === move;

            if (this.held && (handoff || (!clock && bones && move === this.active))) {
                this.carryGrip(boss, move, this.conflictingClock ? undefined : bones);
            }

            return;
        }

        const frame = Math.round(clock.x * 1_000_000) / 1_000;
        const pose = move.weapon !== 'Staff'
            ? grip(boss, bones, move.weapon, this.gripRoot(boss, move, frame))
            : undefined;

        if (move.weapon !== 'Staff' && !pose) {
            this.missingPose = true;

            if (this.held) {
                this.releaseGrip();
            }

            return;
        }

        const transition = move === this.active ? this.combat.transforming : move === this.combat.reserved;
        const end = transition && move.action === 3_026 ? move.end : move.recover;
        const leap = leaps[move.action];
        const committed = leap && frame >= move.lock && frame <= leap.impact;

        this.body.frame = frame;
        this.body.pose = pose;
        this.body.end = end;
        this.body.protectedTake = !this.late && (transition || !!committed)
            && (move === this.active ? frame >= this.previous : frame >= 0 && frame < end);

        return this.body;
    }

    /**
     * Accept the exact offered command only when its private clock joint agrees.
     *
     * @param boss - Current boss snapshot.
     * @param target - Player position.
     * @param name - Observed slot-zero command.
     * @param dt - Unpaused elapsed time.
     * @param range - Horizontal separation.
     * @param room - Space available inside the combat ring.
     * @param staggered - Hold the accepted poise break while already released daggers keep flying.
     * @param planted - Hold a native pivot until its authored cancel frame.
     * @param sample - Body observation shared with the poise check.
     * @param [rootBlocked] - A controller correction already owns this update's root.
     * @param [guardStance] - Repeated blocks while Link can still guard on the ground.
     * @returns Sample crossing and any newly confirmed ground impact.
     */
    update(boss: ActorInfo, target: Point, name: string, dt: number, range: number, room: number,
        staggered: boolean, planted: boolean, sample: BodySample | undefined, rootBlocked = false, guardStance = false):
        (SpectralProgress & { impact?: Point }) | undefined {
        this.blockingPivot = false;

        if (!this.enabled && !staggered) {
            return;
        }

        if (++this.diagReport % 300 === 0) {
            log.info('DIAG commit-chain', 'offered', this.diagOffered, 'issued', this.diagIssued,
                'committed', this.diagCommitted, 'clockMismatchFrames', this.diagClockMismatch);
        }

        // Some changed requests blend for 19 updates. Only observe the original slot after rule expiry.
        const late = this.late;

        if (late) {
            if (name !== 'WeaponAttack' || staggered || boss.life === 0 || boss.frame !== late.next || this.conflictingClock
                || (sample
                    ? sample.frame < late.previous || sample.frame > late.move.visible.at(-1)![1]
                    : late.previous >= 0 || boss.frame > late.expires)) {
                this.late = undefined;
                this.releaseGrip();
            } else {
                late.next++;

                if (sample?.pose) {
                    late.previous = sample.frame;
                    this.showGrip(late.move, models.get(late.move.weapon)!, sample.pose, sample.frame);
                }
            }
        }

        for (const shot of this.shots) {
            if (!shot.step(dt)) {
                this.shots.delete(shot);
            }
        }

        // The slot can lead its clock by several frames. Count its first match, not each pose retry.
        const waiting = this.diagWaiting;
        // Contact can outlast a dropped floor sample; only native travel displaces the cane.
        const staffDonor = boss.behaviour !== 'JumpAttack' && boss.behaviour !== 'BackStep';
        const grounded = boss.onGround && staffDonor;

        if (!this.combat.afterLanding) {
            this.landingWalk = 0;
        }

        this.diagWaiting = undefined;

        const recovery = this.recovery;

        if (recovery) {
            // Repel owns the last plunge samples and can release straight into a sustained Strafe.
            const natural = recovery.setup && recovery.donor === 'InterruptRepelled';

            if (natural && name === 'Walk' && (boss.behaviour === 'Walk' || boss.behaviour === 'Strafe')) {
                recovery.donor = boss.behaviour;
            }

            if (recovery.frame !== boss.frame || recovery.donor !== boss.behaviour || recovery.phase !== this.run.phase
                || boss.life === 0 || staggered || (recovery.vacancyUntil !== undefined && boss.frame > recovery.vacancyUntil)) {
                this.recovery = undefined;
            } else if (!name && grounded && recovery.vacancyUntil !== undefined) {
                // Never pin the same one-shot donor again if the stop left its slot empty.
                this.recovery = undefined;
                this.offered = undefined;
                actors.play(boss.actor, 0, 'NoGuardWait', { blend: 9 });

                return;
            } else if (name !== (recovery.stationary ? 'NoGuardWait' : 'Walk') && !(natural && name === 'Z_MargitStaff3025')) {
                this.recovery = undefined;
            } else {
                recovery.frame++;
            }
        }

        const recoveryWalk = this.recovery?.setup && name === 'Walk' && boss.behaviour !== 'InterruptRepelled';

        if (waiting?.command === name || this.pending?.command === name) {
            this.diagIssued++;

            if (this.trace && this.combat.reserved?.command === name) {
                log.info('Margit transform issued', boss.key, boss.frame, name, sample?.frame);
            }
        }

        const vacant = !name && this.pending && this.pending.weapon !== 'Staff'
            && !this.interrupted && !staggered && boss.onGround && boss.life !== 0;

        if (this.pending && (this.pending.command === name || vacant)) {
            const next = this.pending;

            this.exit(true);
            this.offered = next;

            if (vacant) {
                // Replaying WeaponAttack over itself keeps the old leaf. Only fill an actually empty slot.
                const command = this.select(boss, next);

                if (command && actors.play(boss.actor, 0, command, { blend: Math.min(blendFrames, next.lock - 1) })) {
                    this.holdStrike(boss.key);

                    if (this.held) {
                        this.carryGrip(boss, next, actors.pose(boss.actor));
                    }

                    return;
                }

                this.offered = undefined;
                this.revoke();
            }
        }

        const move = this.active ?? this.offered;

        this.offered = undefined;

        if (staggered) {
            // A poise break can displace a native turn or the tail swipe playing in its place.
            this.resumeTurn = boss.behaviour === 'Turn';
            this.combat.reserved = undefined;

            if (this.active || this.linked) {
                this.exit();
            }

            // First matching rule wins. Death must still be able to replace the body immediately.
            this.staggerRules ??= [
                { key: boss.key, slot: 0, name: 'Die', blend: blendFrames },
                { key: boss.key, slot: 0, cancel: true },
            ];
            this.armed = actors.setAnimationRules(this.staggerRules);

            return;
        }

        if (this.resumeTurn) {
            if (name !== 'BigDamageBack' || boss.behaviour !== 'Turn' || !boss.life) {
                this.resumeTurn = false;
            } else if (boss.onGround) {
                actors.play(boss.actor, 0, 'QuickTurn', { blend: 6 });
                this.resumeTurn = false;
            }
        }

        // Contact can revoke a sword redirect after its parent stop was already accepted.
        if (!name && (this.staffHandoff || (this.interrupted && this.active?.weapon === 'Sword' && this.pending))) {
            this.exit();

            if (boss.onGround && boss.life !== 0
                && (boss.behaviour === 'Run' || boss.behaviour === 'Walk' || boss.behaviour === 'Strafe')) {
                actors.play(boss.actor, 0, boss.behaviour === 'Run' ? 'Z_ResumeRun' : 'Walk', { blend: 9 });
            }

            return;
        }

        // The accepted leap can trail its play request by a few Walk samples, then trail its slot by a few poses.
        if (!move || (move.command !== name && !(recoveryWalk && this.blending))) {
            const idle = !this.active && !this.pending;

            if (this.active || this.linked || this.blending) {
                this.exit();
            }

            const staff = this.combat.current;

            if (!rootBlocked && staff && staff.clock !== null && staff.action.id !== 'jump') {
                for (const beat of staff.action.beats) {
                    const age = staff.clock - beat.offset;

                    if (age >= 0 && age < beat.contact.active[0][0] - 12) {
                        this.face(boss, target, dt);
                        break;
                    }
                }
            }

            // Wait for a natural stride request. Stopping an uninterrupted Run leaves the body empty until J1.
            const next = this.offer(boss, target, range, room);

            // A settle beat sustains at its last frame; donor requests must not erase the hold.
            const settling = name === 'Z_SettleCrouch' || name === 'Z_SettleRise';

            if ((planted && !next) || settling) {
                const turning = name === 'Turn' || name === 'QuickTurn';
                const free = turning && grounded && boss.life !== 0 && !staff && !this.combat.reserved;
                const correcting = free && range > 5 && boss.behaviour === 'Turn';
                const idlePivot = free && idle && boss.life && (boss.behaviour === 'Turn' || boss.behaviour === 'Wait'
                    || boss.behaviour === 'Strafe' || boss.behaviour === 'Run' || boss.behaviour === 'Walk');
                const alternate = name === 'Turn' ? 'QuickTurn' : 'Turn';

                this.holdStrike(boss.key, idlePivot ? 'pivot' : settling, correcting ? alternate : undefined);
                this.blockingPivot = this.armed && turning;
            } else {
                // Strafe also carries Walk after J1. Let an active punish finish before taking that stride.
                const landingStride = (boss.behaviour === 'Walk' && range > closeReversal)
                    || (this.combat.actionable && (boss.behaviour === 'Walk' || boss.behaviour === 'Strafe'));
                const postJump = this.combat.afterLanding && grounded && !planted && !rootBlocked && !this.recovery
                    && name === 'Walk' && landingStride && next && next !== this.combat.reserved
                    && (next.weapon !== 'Staff' || next.action === 3_011);
                const stable = postJump && this.landingWalk === boss.frame && this.landingDonor === boss.behaviour;
                const resume = recoveryWalk && next === this.combat.reserved && next?.action === 3_026;

                if (next && next === move && grounded && (resume || stable)) {
                    if (postJump) {
                        this.landingWalk = -1;
                    }

                    const command = this.select(boss, next);

                    this.holdStrike(boss.key);

                    if (!command || !this.armed) {
                        this.combat.reserved = undefined;
                        this.revoke();

                        return;
                    }

                    if (actors.play(boss.actor, 0, command, { blend: Math.min(blendFrames, next.lock - 1) })) {
                        this.offered = next;
                        this.diagWaiting = next;
                        this.blending = 1;
                        this.stride = true;
                        this.recovery ??= { donor: boss.behaviour, phase: this.run.phase, frame: boss.frame + 1, setup: true };

                        return;
                    }

                    this.recovery = undefined;
                    this.revoke();
                }

                const shield = !next && guardStance && staffDonor && boss.life !== 0
                    && staff?.action.id === 'single' && staff.clock !== null
                    && staff.clock >= staff.action.beats[0].contact.active[0][0] - 1
                    && staff.clock < staff.action.beats[0].contact.active[0][1] && shieldEquipped();

                this.stride = this.arm(boss, next, range, shield);

                if (postJump && this.stride && this.landingWalk >= 0) {
                    this.landingWalk = boss.frame + 1;
                    this.landingDonor = boss.behaviour;
                }

                // Reinstalling the same rule on a sustained stride keeps one offer outstanding.
                this.diagWaiting = this.armed ? next : undefined;

                if (this.diagWaiting && this.diagWaiting !== waiting) {
                    this.diagOffered++;

                    if (this.trace && this.diagWaiting === this.combat.reserved) {
                        log.info('Margit transform offered', boss.key, boss.frame, name, this.diagWaiting.action, range, room);
                    }
                }

                // Give a reachable opener first refusal, but the original clip's end must free the donor even on cooldown.
                const expired = this.recovery?.releaseAt !== undefined && boss.frame >= this.recovery.releaseAt;

                if (this.recovery && !recoveryWalk && this.recovery.vacancyUntil === undefined && grounded && !planted
                    && ((next && this.stride) || expired)) {
                    if ((next && next === this.combat.reserved) || !actors.stopAnimation(boss.actor, 0, { blend: 6 })) {
                        this.recovery = undefined;
                    } else {
                        this.recovery.vacancyUntil = boss.frame + 3;
                    }
                }
            }

            return;
        }

        if (!sample) {
            this.diagClockMismatch++;

            if (this.active && this.missingPose && !this.pending && ++this.blending <= 2) {
                // Bridge a dropped pose for two updates. An explicitly missing hand already retired the grip.
                this.retireStrike();
                this.holdStrike(boss.key, this.combat.transforming || !!leaps[move.action]);

                return;
            }

            if (this.active || ++this.blending > blendFrames) {
                this.recovery = undefined;
                const delayed = !this.active && !this.conflictingClock && move.command === name && move.weapon !== 'Staff' && boss.life !== 0;

                this.exit();
                this.arm(boss);

                if (delayed) {
                    this.late = { move, next: boss.frame + 1, previous: -1, expires: boss.frame + move.lock };
                }
            } else {
                // The slot leads its pose. A second donor request must not steal the incoming leaf.
                this.offered = move;

                if (recoveryWalk) {
                    this.diagWaiting = move;
                }

                this.holdStrike(boss.key);
            }

            return;
        }

        this.blending = 0;
        const { frame, pose, protectedTake } = sample;
        const leap = leaps[move.action];
        const handoff = this.staffHandoff;
        let end = sample.end;

        const yaw = !this.interrupted && boss.onGround && boss.life !== 0 && boss.position && boss.rotation
            && Math.abs(target.y - boss.position.y) <= 0.75
            ? bearing(boss.position, target) - boss.rotation.yaw
            : undefined;
        const angle = yaw === undefined ? undefined : Math.abs(((yaw + 540) % 360) - 180);

        // A queued play already owns the incoming slot. Only a donor offer can be withdrawn on a dodge.
        if (handoff === 'issued') {
            if (!grounded || boss.life === 0 || (move.action === 3_017 && frame >= 53)) {
                this.pending = undefined;
                this.staffHandoff = undefined;
                this.stopLinks();
            } else {
                this.holdStrike(boss.key);
            }
        } else if (handoff && this.pending && frame >= this.previous) {
            // A redirect-only choice can wait until the last authored sample.
            const limit = directStaff.has(this.pending.action) ? end : move.end;

            if (frame < limit && grounded && angle !== undefined
                && handoff.phase === this.run.phase && this.combat.keepStaff(move.action, this.pending, frame, range, angle, room)
                && actors.setAnimationRules(handoff.rules)) {
                this.armed = true;
                end = limit;
            } else {
                this.pending = undefined;
                this.staffHandoff = undefined;
                this.stopLinks();

                if (frame < end) {
                    this.holdStrike(boss.key);
                }
            }
        } else if (!leap) {
            // Locking aim is not a recovery cue. Keep the donor from erasing the actual contact.
            const shield = guardStance && staffDonor && boss.life !== 0 && frame >= this.previous
                && caneActive(move.action, frame) && shieldEquipped();

            this.holdStrike(boss.key, protectedTake, undefined, shield);
        }

        const capped = this.combat.terminated;
        const settle = frame >= end && boss.life !== 0 && (leap !== undefined || capped);
        const setup = this.combat.transforming && move.action === 3_025;
        const attackDonor = boss.behaviour === 'BasicAttack' || boss.behaviour === 'ConsecutiveAttack';

        // InterruptRepelled waits for the body to finish. Replacing it with looping Walk pins the donor.
        if (setup && frame >= end && boss.life !== 0 && boss.behaviour === 'InterruptRepelled' && !this.pending) {
            this.recovery = { donor: boss.behaviour, phase: this.run.phase, frame: boss.frame + 1, setup };
        }

        if (frame >= end && boss.life !== 0 && !settle && boss.behaviour !== 'InterruptRepelled'
            && (this.linked || this.stride || move.action === 3_024)
            && (grounded || (boss.behaviour === 'JumpAttack' && !handoff && !setup))) {
            // A stationary attack can outlast the private clip. Do not walk in place on that donor.
            const stationary = attackDonor && !setup && !!boss.velocity
                && boss.velocity.x ** 2 + boss.velocity.z ** 2 < 0.001 ** 2;
            const gait = boss.behaviour === 'Run' ? 'Z_ResumeRun' : 'Walk';
            const stride = stationary ? 'NoGuardWait' : gait;

            if (boss.behaviour === 'JumpAttack') {
                // The donor waits for the displaced take to end. A looping Walk leaves it pinned.
                actors.stopAnimation(boss.actor, 0, { blend: 6 });
            } else if (move.action === 3_024) {
                actors.play(boss.actor, 0, 'QuickTurn', { blend: 6, rate: turnPlayback.QuickTurn.rate });
            } else if ((!attackDonor || (this.active && !this.pending))
                && actors.play(boss.actor, 0, stride, { blend: 9 }) && !this.pending && stride !== 'Z_ResumeRun' && (setup || attackDonor)) {
                this.recovery = {
                    donor: boss.behaviour, phase: this.run.phase, frame: boss.frame + 1, setup, stationary,
                    releaseAt: setup ? undefined : boss.frame + move.end - frame,
                };
            }
        }

        if (frame < this.previous || frame >= end) {
            // Protect the very first settle sample, before the new slot is observable.
            if (settle && grounded && actors.play(boss.actor, 0, leaps[move.action] ? 'Z_SettleCrouch' : 'Z_SettleRise', { blend: 8 })) {
                this.holdStrike(boss.key, true);
                this.exit();

                return;
            }

            this.arm(boss);
            this.exit();

            return;
        }

        if (!this.active) {
            this.active = move;
            this.stride ||= move.action === 3_024;

            // A dagger still in flight keeps its ownership through the following leap.
            if (!this.shots.size) {
                this.serial++;
            }

            this.diagCommitted++;
            this.combat.committed(move, this.linked);
        }

        const previous = this.previous;

        // The heat-up effect (16200) begins at leap frame 13; latch phase two there, not on landing.
        if (this.combat.transforming && move.action === 3_026 && previous < 13 && frame >= 13) {
            this.combat.heated();
            this.run.phase = 2;
        }

        const release = move.releases.at(-1);
        const aiming = release && frame < release && (move.action === 3_017 || frame >= release - 12);

        if (!rootBlocked && (frame < move.lock || aiming) && move.action !== 3_024) {
            this.face(boss, target, dt);
        }

        this.present(boss, target, move, pose, frame, rootBlocked);

        // Native fall detection also sees scripted descent. Only a supported, accepted arc owns the next body request.
        if (leap) {
            // InterruptFall can request Land on the first grounded snapshot, up to three samples after the write.
            const landing = this.landed && boss.behaviour === 'InterruptFall' && !boss.onGround && frame < leap.end + 3;
            const guard = landing ? 'landing' : true;

            this.holdStrike(boss.key, this.hammerRoot && frame < leap.impact ? 'flight' : guard);
        }

        this.pulseDamage(boss, target, move, frame, range, dt);
        this.previous = frame;

        if (!this.pending && !this.interrupted && angle !== undefined) {
            const next = this.combat.follow(move.action, previous, frame, range, angle, room);

            if (next && ((next.weapon === 'Staff' ? !grounded : !models.has(next.weapon)) || !this.redirect(boss, next, range))) {
                this.combat.reserved = undefined;
                this.stopLinks();
            } else if (next) {
                this.pending = next;
                this.diagOffered++;

                if (this.trace && next === this.combat.reserved) {
                    log.info('Margit transform linked', boss.key, boss.frame, name, previous, frame, next.action);
                }
            }
        } else {
            this.combat.cancelFollow();
        }

        // Keep damage native. Only the accepted landing may seed a secondary ground effect.
        const impact = move.action === 3_013 ? 60 : leap?.impact;

        if (impact && this.aim && previous >= 0 && previous < impact && frame >= impact
            && (move.action === 3_013 ? boss.onGround : this.landed)) {
            if (move.action === 3_029) {
                staffImpact(this.aim);
            } else {
                hammerImpact(this.aim, move.action !== 3_026);
            }

            return { action: move.action, previous, frame, impact: this.aim };
        }

        return { action: move.action, previous, frame };
    }
}
