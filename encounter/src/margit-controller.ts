import { has } from 'longshot';
import type { Actor, ActorDamage, ActorGuard, ActorInfo, Subscription } from 'longshot';
import actors from 'longshot/actors';
import dev from 'longshot/dev';
import log from 'longshot/log';
import player from 'longshot/player';
import { ray } from 'longshot/world';
import { bearing, distance, margitCenter, margitRadius } from './duel.ts';
import type { Duel, Point } from './duel.ts';
import type { MargitController, MargitFight } from './main.ts';
import { staffAudio } from './margit-audio.ts';
import { StaffCombat } from './margit-combat.ts';
import { Locomotion, closeReversal } from './margit-motion.ts';
import { retire, SpectralCombat } from './margit-spectral.ts';
import { Strike } from './margit-strike.ts';
import { clearFlare, rise, staffImpact } from './margit-vfx.ts';

/* BackStep traveled up to 4.41 m plus 0.96 m on exit, with 0.291 m in one update.
   The donor step isn't a dagger attack. 3009 is the separate slash → retreat → release candidate. */
const retreatRoom = 5.5;
const waveRadius = 6.5;
/* An excursion past the ring is an emergency, not a pursuit: return at a faster stride so
   a knockback slide or stagger pin cannot stretch the recovery band into an abandonment.
   The min(dt, 1/30) cap keeps one update below 0.2 m. */
const returnStride = 5;
const poiseLimit = 6;
const quietPeriod = 2.75;
const breakCooldown = 2.5;
const staggerDuration = 1.1;
const timerTolerance = 1e-9;
/* The settle beats sustain at their last frame: MargitSettleCrouch holds 30 source frames and
   MargitSettleRise 23, both at 30 Hz. The controller times the release on the slot name. */
const settleCrouch = 1;
const settleRise = 23 / 30;

/**
 * Expire a timer on its last tick despite fractional 30 or 60 Hz updates.
 *
 * @param remaining - Seconds left before this update.
 * @param dt - Elapsed gameplay seconds.
 * @returns Seconds still to wait.
 */
function countdown(remaining: number, dt: number) {
    return remaining - dt > timerTolerance ? remaining - dt : 0;
}

/**
 * Trim only the outward excess of a measured retreat. The snapshot trails a write
 * by three updates: two free steps, then one native integration after the setter.
 *
 * @param p - Observed position.
 * @param velocity - Native velocity in metres per second.
 * @param radius - Observed arena radius.
 * @param landing - The exit already decays by 0.7 per update.
 * @param airborne - Only an airborne retreat follows the ballistic arc.
 * @returns Pre-integration goal when the projected retreat would cross the rim.
 */
function brakeRetreat(p: Point, velocity: Point, radius: number, landing: boolean, airborne: boolean) {
    const x = (p.x - margitCenter.x) / radius;
    const z = (p.z - margitCenter.z) / radius;
    const dx = velocity.x / 60;
    const dz = velocity.z / 60;
    const outward = x * dx + z * dz;

    if (outward <= 0) {
        return;
    }

    // Leave enough room for the native landing coast, including its first full step.
    const reach = (landing ? 0 : 3) + 1 / (1 - 0.7);
    const tangent = reach * (z * dx - x * dz);
    /* Ground contact changes the sampled speed. Keep 3 cm of clearance so a
       pending flight brake does not queue another correction for rounding noise. */
    const limit = Math.sqrt(Math.max(0, (margitRadius - (landing ? 0 : 0.03)) ** 2 - tangent ** 2));
    const excess = radius + reach * outward - limit;

    if (excess <= 0) {
        return;
    }

    // The 60 Hz carrier loses 29 m/s². Reusing the old Y rewinds the jump.
    const lead = landing ? 1 + 0.7 : 2;

    return {
        x: p.x + lead * dx - excess * x,
        y: airborne ? p.y + (2 * velocity.y - 3 * 29 / 60) / 60 : p.y,
        z: p.z + lead * dz - excess * z,
    };
}

/**
 * Keep committed movement inside the arena without steering a leap at a moving player.
 *
 * @param p - Current boss position.
 * @param target - Player position.
 * @param range - Horizontal separation.
 * @param radius - Current distance to the arena center.
 * @param priorRadius - Previous corrected distance.
 * @param name - Body command.
 * @param grounded - Native foot contact.
 * @param dt - Elapsed seconds.
 * @param velocity - Native body velocity, if available.
 * @returns Corrected position if braking or returning.
 */
function containment(p: Point, target: Point, range: number, radius: number, priorRadius: number,
    name: string, grounded: boolean | null, dt: number, velocity: Point | null) {
    const room = margitRadius - radius;

    if (room >= retreatRoom || dt <= 0) {
        return;
    }

    const backstep = name === 'BackStep' || name === 'BackStep_Ed';

    if (backstep && velocity && room >= 0) {
        return brakeRetreat(p, velocity, radius, name === 'BackStep_Ed', grounded === false);
    }

    const flight = name === 'JumpAttack_Lp' || name === 'Z_MargitKnife3009' || name === 'Z_MargitStaff3029'
        || name === 'Z_MargitHammer3027' || name === 'Z_MargitHammer3026';
    const mobile = grounded && (name === 'Walk' || name === 'Run');

    /* Brake only the outward component, even in midair. Leave room for the next native
       update after the controller write. Never aim a committed leap at Link's new position. */
    const outward = radius > priorRadius + 0.001;
    const buffer = backstep ? 2 : 1.5;
    let step = 0;

    if (room < buffer && outward && (backstep || (flight && !grounded) || mobile)) {
        step = Math.min(backstep || flight ? 0.32 : 0.12, (buffer - room) / 2);
    }

    const braking = step > 0;

    /* Leave a full retreat when possible, but close to staff range against a rim target.
       Outside the ring, start returning immediately at the recovery stride, including during
       knockback recovery: the band is grace, not footing. */
    if (mobile || room < 0) {
        const desired = Math.min(retreatRoom, margitRadius - distance(target, margitCenter) + 2.5);

        // A soft retreat margin must not consume the next pursuit stride or fight a rim approach.
        if (room >= buffer && (range > 2.5 || desired - room < (name === 'Run' ? 0.107 : 0.05))) {
            return;
        }

        const stride = (room < 0 ? returnStride : 3.5) * Math.min(dt, 1 / 30);

        // Don't add a second stride when native pursuit is already carrying him inside.
        step = Math.max(step, Math.min(desired - room, stride - Math.max(0, priorRadius - radius)));
    }

    if (step <= 0) {
        return;
    }

    const x = (margitCenter.x - p.x) / radius;
    const z = (margitCenter.z - p.z) / radius;

    if (!braking && !flight && !backstep && room >= 0 && range < 2.5 && range > 0) {
    // Link blocks the inside line: circle around him, not through him. Never orbit outside the ring.
        const tx = (target.x - p.x) / range;
        const tz = (target.z - p.z) / range;

        if (tx * x + tz * z > 0) {
            const side = tx * z >= tz * x ? step : -step;
            const inset = step * step / radius;

            return { x: p.x - tz * side + x * inset, y: p.y, z: p.z + tx * side + z * inset };
        }
    }

    return { x: p.x + x * step, y: p.y, z: p.z + z * step };
}

/**
 * Project a rim-hugging Strafe three snapshots ahead and trim only its outward excess.
 *
 * A queued write lands where the native body will be, not where it stands, so the goal
 * keeps the tangent and cancels the drift past the safety ring instead of fighting the
 * current root. The walk rate scales to the travel that survives the trim, so a pinned
 * strafe steps with its slide instead of marching in place.
 *
 * @param p - Current boss position.
 * @param velocity - Native body velocity in metres per second.
 * @param radius - Current distance to the arena center.
 * @returns The clamped goal and its matching walk rate when the strafe risks the rim.
 */
function strafeClamp(p: Point, velocity: Point, radius: number) {
    if (radius <= 0) {
        return;
    }

    const ux = (p.x - margitCenter.x) / radius;
    const uz = (p.z - margitCenter.z) / radius;
    const outward = velocity.x * ux + velocity.z * uz;

    if (outward <= 0) {
        return;
    }

    /* The snapshot trails a queued write by three updates: two free steps, then the native
       integration after the setter. Project past that lag or the correction lands behind. */
    const lead = 3;
    const qx = p.x + lead * velocity.x / 60;
    const qz = p.z + lead * velocity.z / 60;
    const dx = qx - margitCenter.x;
    const dz = qz - margitCenter.z;
    const projected = Math.hypot(dx, dz);
    const limit = margitRadius - 1.5;

    if (projected <= limit) {
        return;
    }

    const excess = projected - limit;
    const speed = Math.hypot(velocity.x, velocity.z);
    const retained = Math.sqrt(Math.max(0, speed * speed - outward * outward));

    return {
        goal: { x: qx - excess * ux, y: p.y, z: qz - excess * uz },
        rate: Math.max(retained / speed, 0.05),
    };
}

/**
 * Probe the supporting floor under a short lane goal. A failed or late probe never moves an actor.
 *
 * @param origin - Grounded root at request time.
 * @param goal - End of the short lane.
 * @returns Supported destination, or no destination for unsupported ground.
 */
async function groundAt(origin: Point, goal: Point) {
    const floor = await ray({ ...goal, y: goal.y + 0.6 }, { ...goal, y: goal.y - 0.6 },
        { ground: true, water: true, objects: false, characters: false });

    if (floor?.hit && !floor.inside && floor.kind === 'ground' && floor.normal && floor.normal.y >= 0.85
        && Math.abs(floor.position.y - origin.y) <= 0.32) {
        return floor.position;
    }
}

/**
 * Probe a short pursuit lane and its supporting floor, including the obstruction sweep.
 *
 * @param origin - Grounded root at request time.
 * @param goal - End of the short lane.
 * @param key - Owner to exclude from the obstruction probe.
 * @returns Supported destination, or no destination for a blocked lane.
 */
async function footing(origin: Point, goal: Point, key: string) {
    const top = { ...goal, y: goal.y + 0.6 };
    const [floor, obstacle] = await Promise.all([
        groundAt(origin, goal),
        ray({ ...origin, y: top.y }, top, { ignore: key, player: true, water: true }),
    ]);

    if (floor && obstacle?.hit === false && !obstacle.inside) {
        return floor;
    }
}

/** Supplement movement the native body does not carry: a stalled stride or a root-less pivot. */
class Pursuit {
    private previous?: Point;
    private expected?: Point;
    private due = 0;
    private stalled = 0;
    private flank = 0;
    private side = 1;
    private lane?: { from: Point; goal?: Point; ready: boolean };
    private pivotLane?: { from: Point; yaw: number; goal?: Point; ready: boolean };
    private refused = false;
    private diagFrame = -99;

    /** Record an accepted position write without invalidating the queued snapshot. */
    noteApplied() {
        this.refused = false;
    }

    /** Discard the unsupported destination when the host refuses a write. */
    noteRefusal() {
        this.refused = true;
        this.lane = undefined;
        this.pivotLane = undefined;
        this.expected = undefined;
    }

    /**
     * Sample pursuit outcomes on one clock per attempt, including non-dev runs.
     *
     * @param boss - Active actor snapshot.
     * @param tag - Decision that ended this update.
     * @param detail - Reason or measurement for this decision.
     */
    private diagnose(boss: ActorInfo, tag: string, detail = '') {
        this.diagFrame = boss.frame;
        log.info('DIAG pursuit', boss.key, boss.frame, tag, detail, 'refused', this.refused);
    }

    /** Invalidate the lane on a command change or loss of ground. */
    reset() {
        this.previous = undefined;
        this.expected = undefined;
        this.stalled = 0;
        this.flank = 0;
        this.lane = undefined;
        this.pivotLane = undefined;
    }

    /**
     * Turn a refused lane into a brief lateral step before trying the direct line again.
     *
     * @param boss - Current body.
     * @param p - Grounded position.
     * @param target - Current player position.
     * @param range - Horizontal separation.
     * @param stride - Maximum displacement for this locomotion command.
     * @param dt - Unpaused time.
     * @param locomotion - Attempt-local easing for a supported correction.
     * @returns An eased heading to face the lane, or a supported step once aligned.
     */
    step(boss: ActorInfo, p: Point, target: Point, range: number, stride: number, dt: number, locomotion: Locomotion) {
        const sample = boss.frame - this.diagFrame >= 10;

        /* A queued position can take three frames to reach the actor snapshot. Do not
           stack absolute writes on the old root or count our own step as native travel. */
        if (this.expected && boss.frame < this.due && distance(p, this.expected) > 0.001) {
            if (sample) {
                this.diagnose(boss, 'queue-wait', `delta=${boss.frame - this.due} gap=${distance(p, this.expected).toFixed(3)}`);
            }

            return;
        }

        const origin = this.expected ?? this.previous;
        const native = origin ? distance(p, origin) : 0;

        if (!origin || native >= 0.35 * dt) {
            if (sample) {
                this.diagnose(boss, 'native', `travel=${native.toFixed(3)} dt=${dt}`);
            }

            this.reset();
            this.previous = p;
            locomotion.stop();

            return;
        }

        this.stalled = this.expected ? 0 : this.stalled + dt;
        this.previous = p;
        this.expected = undefined;
        this.flank = Math.max(0, this.flank - dt);

        // Turn only after native travel and the last queued stride have both stopped.
        if (boss.rotation) {
            const delta = (bearing(p, target) - boss.rotation.yaw + 540) % 360 - 180;

            if (Math.abs(delta) > 30) {
                this.stalled = Math.min(this.stalled, 0.1);
                this.lane = undefined;
                this.flank = 0;
                locomotion.stop();

                // At staff range the planted reversal already owns the turn of a stopped gait.
                if (this.stalled >= 0.1 && (range > closeReversal || boss.speed !== 0)) {
                    return locomotion.align(boss.rotation.yaw, delta, dt);
                }

                return;
            }
        }

        if (this.stalled >= 0.45 || (this.lane?.ready && !this.lane.goal)) {
            if (this.flank > 0) {
                this.side *= -1;
            }

            this.flank = 0.65;
            this.stalled = 0;
            this.lane = undefined;
        }

        const budget = Math.min(stride - native, (range - 2.5) / 2);

        // A stalled Walk needs controller travel even before shield pressure or phase two.
        const closing = this.lane || this.stalled >= 0.1;

        if ((!this.flank && !closing) || budget < 0.005) {
            if (sample) {
                this.diagnose(boss, 'no-close', `flank=${this.flank > 0} budget=${budget.toFixed(3)} stalled=${this.stalled}`);
            }

            this.lane = undefined;

            return;
        }

        const lane = this.lane;

        if (!lane) {
            const x = (target.x - p.x) / range;
            const z = (target.z - p.z) / range;
            const forward = this.flank ? 0.16 : 0.65;
            const side = this.flank ? this.side * 0.6 : 0;
            const goal = { x: p.x + forward * x - side * z, y: p.y, z: p.z + forward * z + side * x };
            const probe: NonNullable<typeof this.lane> = { from: p, ready: false };

            this.lane = probe;
            footing(p, goal, boss.key).then((floor) => {
                probe.goal = floor;
                probe.ready = true;
            }, (error) => {
                probe.ready = true;
                log.warn('Margit pursuit probe', String(error));
            });

            if (sample) {
                this.diagnose(boss, 'probe-pending', 'requested');
            }

            return;
        }

        if (!lane.goal) {
            if (sample) {
                this.diagnose(boss, 'probe-pending');
            }

            return;
        }

        const remaining = distance(lane.goal, p);

        let invalid = '';

        if (remaining < 0.12) {
            invalid = 'end';
        } else if (distance(lane.from, p) > 0.7) {
            invalid = 'drift';
        } else if (Math.abs(lane.goal.y - p.y) > 0.32) {
            invalid = 'height';
        } else if (distance(lane.goal, margitCenter) > margitRadius - 1) {
            invalid = 'rim';
        } else if (distance(lane.goal, target) > range + 0.2) {
            invalid = 'target';
        }

        if (invalid) {
            if (sample) {
                this.diagnose(boss, 'lane-invalid', invalid);
            }

            this.lane = undefined;

            return;
        }

        const fraction = Math.min(0.5, budget / remaining);

        const eased = locomotion.ease(p, {
            x: p.x + (lane.goal.x - p.x) * fraction,
            y: p.y + (lane.goal.y - p.y) * fraction,
            z: p.z + (lane.goal.z - p.z) * fraction,
        }, dt);

        this.expected = eased;
        this.due = boss.frame + 3;

        if (sample && eased) {
            this.diagnose(boss, 'step', `travel=${distance(p, eased).toFixed(3)}`);
        }

        return eased;
    }

    /**
     * Carry a committed wide pivot along its eased heading. The bound turn carriers play
     * without root tracks, so rotation alone would glide the body (OBS-M1/M2). Step the
     * full authored curve, not just the planted window: an unstepped tail is the same
     * glide. The lane follows the heading, never the player — stepping at Link while the
     * facing rotates is the lateral slide this removes. Only the floor is probed: the
     * pivot stays beyond the melee band, so a step cannot reach Link, and the rim is
     * containment's job.
     *
     * @param boss - Current body.
     * @param p - Grounded position.
     * @param yaw - This update's eased heading in degrees.
     * @param stride - Maximum displacement for this update, the walk stride.
     * @param dt - Unpaused time.
     * @param locomotion - Attempt-local easing for a supported correction.
     * @returns A collision-respecting controller step, if one is needed.
     */
    pivot(boss: ActorInfo, p: Point, yaw: number, stride: number, dt: number, locomotion: Locomotion) {
        /* Same queue guard as step(): the actor snapshot can trail our own write by three frames. */
        if (this.expected && boss.frame < this.due && distance(p, this.expected) > 0.001) {
            return;
        }

        const origin = this.expected ?? this.previous;
        const native = origin ? distance(p, origin) : 0;

        if (!origin || native >= 0.35 * dt) {
            this.reset();
            this.previous = p;
            locomotion.stop();

            return;
        }

        this.previous = p;
        this.expected = undefined;

        const budget = stride - native;

        if (budget < 0.005) {
            return;
        }

        /* The heading rotates through the pivot; a lane aimed more than a quarter turn ago
           drags the step sideways, so re-probe on drift, travel or a refused floor. */
        const lane = this.pivotLane;

        if (lane && ((lane.ready && !lane.goal) || distance(lane.from, p) > 0.5
            || Math.abs(yaw - lane.yaw) > 25)) {
            this.pivotLane = undefined;
        }

        const active = this.pivotLane;

        if (active) {
            if (!active.goal) {
                return;
            }

            const remaining = distance(active.goal, p);

            if (remaining < 0.12 || Math.abs(active.goal.y - p.y) > 0.32
                || distance(active.goal, margitCenter) > margitRadius - 1) {
                this.pivotLane = undefined;

                return;
            }

            const fraction = Math.min(0.5, budget / remaining);
            const eased = locomotion.ease(p, {
                x: p.x + (active.goal.x - p.x) * fraction,
                y: p.y + (active.goal.y - p.y) * fraction,
                z: p.z + (active.goal.z - p.z) * fraction,
            }, dt);

            this.expected = eased;
            this.due = boss.frame + 3;

            return eased;
        }

        const radians = yaw * Math.PI / 180;
        const goal = { x: p.x + Math.sin(radians) * 0.65, y: p.y, z: p.z + Math.cos(radians) * 0.65 };
        const probe: NonNullable<typeof this.pivotLane> = { from: p, yaw, ready: false };

        this.pivotLane = probe;
        groundAt(p, goal).then((floor) => {
            probe.goal = floor;
            probe.ready = true;
        }, (error) => {
            probe.ready = true;
            log.warn('Margit pivot probe', String(error));
        });
    }
}

// main.ts already owns this controller via run.own(). No second update loop or ownership registration.
/**
 * Create one controller for this attempt's native boss.
 *
 * @param run - Owning attempt.
 * @param _cast - Watchman-only cast callback.
 * @param bark - Shared vocal channel.
 * @returns Attempt-local combat handlers.
 */
export const createStaffController: MargitFight['createController'] = (run: Duel, _cast, bark): MargitController => {
    const trace = dev.enabled();
    const combat = new StaffCombat(trace);
    const spectral = new SpectralCombat(run, combat, trace);
    const audio = staffAudio(bark);
    let traceReservation = false;
    let key: string | undefined;
    let requests: Subscription | undefined;
    let cleared = false;
    let playerDied = false;
    let command = '';
    let proposal: string | null = null;
    let previousTarget: Point | undefined;
    let priorRadius = 0;
    const pursuit = new Pursuit();
    const locomotion = new Locomotion();
    let guarded = 0;
    let guardFrame = -1;
    let contactFrame = -Infinity;
    let landing: { origin: Point; point?: Point } | undefined;
    let wave: {
        center: Point;
        age: number;
        staff?: string;
        strike?: Strike;
        step?: { origin: Point; goal?: Point };
        expected?: Point;
    } | undefined;
    let stalledWalk = 0;
    let passive = 0;
    let anchor: Point | undefined;
    let pressure = 0;
    let poiseDamage = 0;
    let poiseFrame = -1;
    let recoverAfter = 0;
    let breakRemaining = 0;
    let recoilFrom: string | undefined;
    let recoilWait = 0;
    let opening = 0;
    let staggerRoot: Point | undefined;
    let settle: { root: Point; yaw: number } | undefined;
    let paced: Actor | undefined;
    let pace = 1;
    let rimPaced: Actor | undefined;
    let strafeHeld = false;
    let diagAnimN = 0;
    let diagRefusalFrame = -99;
    // Undefined once the handoff is queued, until the observed body slot changes.
    let heldFor: number | undefined = 0;
    let pivotSide: number | undefined;
    let blockedOpenerAt = -1;
    let lastTransformFrame = -1;
    let flaring = false;

    /** Restore the native slot rate before another action takes this body. */
    function releaseRate() {
        if (paced) {
            actors.clearAnimRate(paced, { slot: 0 });
            paced = undefined;
            pace = 1;
        }
    }

    /** End the rim strafe's held walk rate exactly once, when the block releases. */
    function releaseRim() {
        if (rimPaced) {
            actors.clearAnimRate(rimPaced, { slot: 0 });
            rimPaced = undefined;
        }
    }

    /**
     * Latch pressure at entry, keep native hit windows and accelerate only the spent ending further.
     *
     * @param actor - Body owning the staff string.
     * @param name - Observed body command.
     */
    function paceStaff(actor: Actor, name: string) {
        const entering = name !== command;
        const string = combat.current;

        if (entering) {
            releaseRate();
        }

        const wait = command === 'JumpAttack' && name === 'NoGuardWait';

        if (wait && !paced && actors.setAnimRate(actor, 0, 1.35)) {
            paced = actor;
            pace = 1.35;
        }

        if (!string) {
            return;
        }

        const last = string.action.beats.at(-1)!;
        const recovery = string.clock !== null && string.clock >= last.offset + last.length;
        let rate = string.phase === 2 ? 1.12 : 1;

        if (string.action.id === 'jump') {
            if (name !== 'JumpAttack' || !recovery || (string.phase === 1 && !combat.pressure)) {
                return;
            }

            rate = 1.2;
        } else if (recovery) {
            rate = string.phase === 2 ? 1.35 : 1.2;
        } else if (combat.pressure) {
            rate = string.phase === 2 ? 1.18 : 1.1;
        }

        if (rate > pace && (entering || recovery) && actors.setAnimRate(actor, 0, rate)) {
            paced = actor;
            pace = rate;
        }
    }

    /**
     * Probe the bank's R_Wand tip at landing entry, not Link's later position.
     * Only a still-live J1 can consume the result, once at or after its strike pose.
     *
     * @param boss - Native landing snapshot.
     * @param origin - Current grounded root.
     * @returns The supported staff mark on the impact update.
     */
    function nativeImpact(boss: ActorInfo, origin: Point) {
        const attack = combat.current;

        if (combat.beat !== 'J1' || !attack || attack.clock === null || !boss.rotation || !boss.onGround || !boss.life) {
            landing = undefined;

            return;
        }

        if (!landing && attack.clock < attack.action.beats[0].contact.pose) {
            const yaw = boss.rotation.yaw * Math.PI / 180;
            const sin = Math.sin(yaw);
            const cos = Math.cos(yaw);
            const goal = {
                x: origin.x + 2.4 * sin - 0.05 * cos,
                y: origin.y,
                z: origin.z + 2.4 * cos + 0.05 * sin,
            };
            const probe: { origin: Point; point?: Point } = { origin };

            landing = probe;
            groundAt(origin, goal).then((floor) => {
                probe.point = floor;
            }, (error) => log.warn('Margit landing probe', String(error)));
        }

        if (landing?.point && attack.clock >= attack.action.beats[0].contact.pose) {
            const { point, origin: start } = landing;

            landing = undefined;

            if (distance(start, origin) <= 0.45 && distance(point, margitCenter) <= margitRadius) {
                staffImpact(point);

                return contactFrame < attack.entered ? point : undefined;
            }
        }
    }

    /** Retire the wave collider even when a delayed native hit cancels the shove. */
    function clearWave() {
        if (wave?.strike) {
            run.release(wave.strike);
        }

        wave = undefined;
    }

    /**
     * Link rewrites velocity during lock-on. Move only along a freshly checked short lane,
     * and wait for the observed root before requesting another step.
     *
     * @param link - Grounded player.
     * @param target - Current root.
     * @param from - Shock origin.
     * @param reach - Available travel this tick.
     */
    function slide(link: ActorInfo, target: Point, from: Point, reach: number) {
        if (!wave || reach <= 0 || (wave.expected && distance(wave.expected, target) > 0.01)) {
            return;
        }

        const step = wave.step;

        if (!step) {
            const scale = Math.min(0.13, reach) / Math.max(0.05, distance(target, from));
            const goal = { x: target.x + (target.x - from.x) * scale, y: target.y, z: target.z + (target.z - from.z) * scale };
            const probe: NonNullable<typeof wave.step> = { origin: target };

            wave.step = probe;
            footing(target, goal, link.key).then((floor) => {
                if (floor && Math.abs(floor.y - target.y) <= 0.08) {
                    probe.goal = goal;
                }
            }, (error) => log.warn('Margit staff footing', String(error)));
        } else if (distance(step.origin, target) > 0.01 || Math.abs(step.origin.y - target.y) > 0.01) {
            clearWave();
        } else if (step.goal) {
            if (actors.setPosition(link.actor, step.goal)) {
                wave.expected = step.goal;
                wave.step = undefined;
            } else {
                clearWave();
            }
        }
    }

    /**
     * Resolve each released dagger before checking native staff contact windows.
     *
     * @param e - Encounter-filtered contact.
     */
    function contact(e: ActorGuard | ActorDamage) {
        if (cleared || playerDied || !key || run.stage !== 'Active') {
            return;
        }

        const outcome = 'reaction' in e ? e.reaction : 'hit';

        if (e.key === key) {
            if (e.sourceKind === 'player' && 'amount' in e && e.amount > 0 && e.life > 0) {
                // A poke during a blocked combo is not a dodge. Keep the queued answer.
                passive = 0;

                // Native damage still applies to every contact. Only distinct strikes build poise.
                if (e.frame > poiseFrame) {
                    poiseFrame = e.frame;
                    const interval = e.amount >= 2 ? 0.55 : 0.3;

                    if (!recoilWait && !breakRemaining && recoverAfter <= quietPeriod - interval + timerTolerance) {
                        poiseDamage = Math.min(poiseLimit, poiseDamage + Math.min(2, e.amount));
                        recoverAfter = quietPeriod;
                    }
                }
            }

            // The private actor's NoReaction table leaves ordinary hit interruption to poise.
            if (trace && e.sourceKind === 'player') {
                log.info('staff received', key, e.frame, outcome, 'poise damage', poiseDamage);
            }

            return;
        }

        const shot = spectral.shot(e.sourceKey, e.ownerKey);

        // A direct hit, shield or spell owns the result, even when it arrives after the impact pose.
        if (e.type === 'Player' && e.sourceKey === key && e.ownerKey === key) {
            contactFrame = e.frame;
            clearWave();
        }

        if (e.type === 'Player' && (shot || (e.sourceKey === key && e.ownerKey === key))
            && !('nayrusLove' in e && e.nayrusLove)) {
            if (outcome === 'hit' || outcome === 'knockedBack' || outcome === 'staggered') {
                spectral.stopLinks();
            }

            if ((outcome === 'held' || outcome === 'knockedBack' || outcome === 'staggered') && e.frame > guardFrame) {
                if (guarded > 0) {
                    pressure = 7;
                }

                guardFrame = e.frame;
                guarded = 6;
            } else if (outcome === 'hit') {
                guardFrame = Math.max(guardFrame, e.frame);
                pressure = 0;
                guarded = 0;
                passive = 0;
            }
        }

        if (shot) {
            shot.clear();

            if (trace) {
                log.info('Margit shot contact', key, shot.marker, e.frame, e.sourceKey, e.ownerKey, outcome);
            }

            return;
        }

        if (e.type !== 'Player' || e.sourceKey !== key || e.ownerKey !== key
            || ('nayrusLove' in e && e.nayrusLove)) {
            return;
        }

        const beat = combat.contact(e.frame, outcome);

        if (trace) {
            log.info('staff contact', key, e.frame, e.key, beat, outcome, 'amount' in e ? e.amount : null);
        }
    }

    return {
        /** Reserve the hammer without interrupting a running string. */
        phaseTwo() {
            if (combat.phaseTwo() && trace) {
                traceReservation = true;
            }
        },
        /** Let the released impact finish, but retire the grip with its attack. */
        onPlayerDeath() {
            playerDied = true;
        },
        /** Drop rules before the encounter can skip an update. */
        revoke() {
            spectral.revoke();
        },
        /**
         * Check a native projectile without changing its state.
         *
         * @param source - Native shot key.
         * @param owner - Native owner key.
         * @returns Whether this active attempt fired the shot.
         */
        ownsShot(source, owner) {
            return !cleared && !!key && !!spectral.shot(source, owner);
        },
        /**
         * Observe one native update before offering any new attack.
         *
         * @param boss - Attempt-owned boss.
         * @param target - Local player position.
         * @param dt - Unpaused elapsed time.
         */
        update(boss: ActorInfo, target, dt) {
            if (cleared || run.stage !== 'Active' || !boss.position) {
                return;
            }

            if (!key) {
                key = boss.key;

                if (has('actors.animated')) {
                    requests = actors.animated.on((e) => {
                        if (cleared || e.key !== key || e.slot !== 0) {
                            return;
                        }

                        combat.request(e.frame, e.name, e.result);

                        if (trace) {
                            log.info('staff request', key, e.frame, e.name, e.result);
                        }
                    }, { key });
                }
            }

            if (boss.key !== key) {
                return;
            }

            const slots = actors.animation(boss.actor);
            const slot = slots?.[0];
            const name = slot?.name === 'Z_ResumeRun' ? 'Run' : spectral.command(slot?.name ?? '');

            if (traceReservation) {
                traceReservation = false;
                log.info('Margit transform reserved', key, boss.frame, boss.life, boss.maxLife, name, combat.phase, run.phase);
            }

            if (trace && ++diagAnimN % 60 === 0) {
                const animNames = (slots ?? []).map((a) => a.name).join(',');

                log.info('DIAG anims', 'name', name, 'behaviour', boss.behaviour, 'slots', animNames);
            }

            const rate = slot?.rate ?? null;
            const range = distance(boss.position, target);
            // Compare both player positions to the same boss root so backing away by K is not a retreat.
            const movingAway = previousTarget !== undefined && range > 2.5 && distance(boss.position, previousTarget) <= 2.5;
            const link = player.actor();
            const stance = link?.behaviour;
            const waiting = stance === 'InterruptGuard' || stance === 'LockOnWait' || stance === 'LockOnMove' || stance === 'Wait';

            guarded = countdown(guarded, dt);
            pressure = countdown(pressure, dt);

            // Count a stationary shield through small lock-on adjustments, not a real sidestep.
            if (!waiting || !anchor || distance(target, anchor) > 0.85) {
                anchor = target;
                passive = 0;
            } else {
                passive += dt;
            }

            combat.guardPressure = pressure > 0;
            combat.pressure = combat.guardPressure || passive >= 1.5;
            combat.canRespond = waiting && stance !== 'InterruptGuard' && link?.onGround === true && link.life !== 0 && !playerDied;
            combat.actionable = combat.canRespond
                && boss.onGround === true && range >= 1.8 && range <= 4.1 && player.target()?.key === boss.key;

            previousTarget = target;
            combat.observe(boss.frame, name, rate, run.phase, dt, range, movingAway);

            // Native launch and landing events own movement even if the slot snapshot trails the donor.
            const nativeTravel = boss.behaviour === 'JumpAttack' || boss.behaviour === 'BackStep';
            const gait = boss.behaviour === 'Run' || boss.behaviour === 'Walk' || boss.behaviour === 'Strafe';
            const landed = name === 'JumpAttack' && combat.current?.clock !== null && combat.beat !== 'J1';
            const braked = name === 'BackStep_Ed' && (boss.speed ?? 0) < 1;
            const canStagger = boss.onGround && (landed || braked
                || (!nativeTravel && !name.startsWith('BackStep') && !name.startsWith('JumpAttack')));
            const sample = spectral.sample(boss, name);

            breakRemaining = countdown(breakRemaining, dt);
            recoilWait = countdown(recoilWait, dt);
            const alive = !playerDied && link?.life !== 0 && boss.life !== 0 && name !== 'Die';

            const recoil = name === 'BigDamageBack' && boss.onGround;

            // Stop pinning a delayed request before we stop watching for it. A different take retires it.
            if (recoilFrom !== undefined && !recoil && (!canStagger || sample?.protectedTake || (name && name !== recoilFrom))) {
                recoilFrom = undefined;
                recoilWait = 0;
            }

            if (!alive) {
                recoilFrom = undefined;
                poiseDamage = 0;
                recoilWait = 0;
                opening = 0;
            } else if (recoilFrom !== undefined && recoil) {
                recoilFrom = undefined;
                recoilWait = 0;
                poiseDamage = 0;
                recoverAfter = 0;
                staggerRoot ??= boss.position;
                opening = staggerDuration;
                breakRemaining = breakCooldown;

                if (trace) {
                    log.info('Margit poise break', key, boss.frame);
                }
            } else if (opening) {
                opening = recoil ? countdown(opening, dt) : 0;

                // A displaced looping stride may never make another request of its own.
                if (!opening && recoil && gait) {
                    actors.play(boss.actor, 0, boss.behaviour === 'Run' ? 'Z_ResumeRun' : 'Walk', { blend: 9 });
                }
            } else if (poiseDamage >= poiseLimit) {
                if (canStagger && !sample?.protectedTake && name !== 'BigDamageBack'
                    && actors.play(boss.actor, 0, 'BigDamageBack', { blend: 8 })) {
                    poiseDamage = 0;
                    recoverAfter = 0;
                    staggerRoot = boss.position;
                    recoilFrom = name;
                    recoilWait = 0.25;
                    releaseRate();
                }
            } else if (poiseDamage > 0) {
                // Count only the portion of this update beyond the quiet period.
                poiseDamage = Math.max(0, poiseDamage - 1.5 * Math.max(0, dt - recoverAfter));
                recoverAfter = Math.max(0, recoverAfter - dt);
            }

            const staggered = recoilWait > 0 || opening > 0;
            const radius = distance(boss.position, margitCenter);

            if (!staggered) {
                paceStaff(boss.actor, name);
            }

            let next = containment(boss.position, target, range, radius, priorRadius, name, boss.onGround, dt, boss.velocity);

            /* While the rim Strafe is pinned it owns the root: containment's brake would
               land behind the delayed write and sawtooth the tangent. */
            const strafe = boss.onGround && dt > 0 && boss.velocity && boss.behaviour === 'Strafe'
                && (name === 'Walk' || name === 'Run')
                ? strafeClamp(boss.position, boss.velocity, radius)
                : undefined;

            if (strafe) {
                next = strafe.goal;

                if (actors.setAnimRate(boss.actor, 0, strafe.rate)) {
                    rimPaced = boss.actor;
                }

                strafeHeld = true;
            } else if (strafeHeld) {
                // Release: native travel owns the root this update; the brake returns next frame.
                releaseRim();
                next = undefined;
                strafeHeld = false;
            }

            // Hold the donor's horizontal drift only during the opening, never its floor contact.
            const drift = staggerRoot ? distance(staggerRoot, boss.position) : 0;

            if (staggerRoot && (!staggered || next || !boss.onGround || drift > 0.45)) {
                staggerRoot = undefined;
            } else if (staggerRoot && drift > 0.001) {
                next = { ...staggerRoot, y: boss.position.y };
            }

            /* Wide turns beyond the melee band pivot on a carrier whose root track was lost, so the
               body glides instead of stepping (OBS-M1/M2, DER-M1). Step the pivot along its eased
               heading on a footing-probed lane; close reversals already meet DER-M1. */
            const turning = name === 'QuickTurn' || name === 'Turn';
            const wideTurn = turning && range > closeReversal;
            const walking = !nativeTravel && !staggered && !next && boss.onGround && boss.life !== 0 && (name === 'Walk' || name === 'Run');
            const settling = name === 'Z_SettleCrouch' || name === 'Z_SettleRise';

            // The donor can keep Walk at zero speed and a fixed yaw even after pursuit reaches staff range.
            stalledWalk = walking && range <= closeReversal && boss.speed === 0 ? stalledWalk + dt : 0;
            const face = stalledWalk >= 0.45 && boss.rotation
                && Math.abs((bearing(boss.position, target) - boss.rotation.yaw + 540) % 360 - 180) > 30;

            if (command !== name) {
                heldFor = 0;
                pivotSide = undefined;
                landing = undefined;
            }

            const masked = turning && command === name && blockedOpenerAt === boss.frame
                && (boss.behaviour === 'BasicAttack' || boss.behaviour === 'ConsecutiveAttack');

            if (nativeTravel || staggered || boss.life === 0) {
                locomotion.endTurn();
            }

            let yaw = heldFor === undefined || nativeTravel || staggered || boss.life === 0
                ? undefined
                : locomotion.turn(boss.rotation?.yaw, boss.position, target, face ? 'Turn' : name, dt);

            // The native stride may have been requested only once, during the planted frames.
            if (heldFor !== undefined && (turning || settling)
                && !nativeTravel && !staggered && boss.onGround && boss.life !== 0 && dt > 0) {
                heldFor += dt;
                let released = false;
                const delta = boss.rotation ? (bearing(boss.position, target) - boss.rotation.yaw + 540) % 360 - 180 : 0;

                // A pending hammer is not a committed attack. Even a shallow turn can overrun its stride.
                if (range <= 5 || combat.current || (!gait && boss.behaviour !== 'Turn')) {
                    pivotSide = undefined;
                } else if (turning && command !== name && !gait) {
                    pivotSide = Math.sign(delta);
                }

                const crossed = gait && pivotSide !== undefined && (Math.abs(delta) <= 0.5 || pivotSide * delta < 0);
                const spent = wideTurn && boss.rotation ? !locomotion.stepping : heldFor > 3;

                if (name === 'Z_SettleCrouch') {
                    released = heldFor >= settleCrouch && actors.play(boss.actor, 0, 'Z_SettleRise', { blend: 8 });
                } else if (turning ? !locomotion.planted || crossed : heldFor >= settleRise) {
                    if ((gait || masked) && boss.life && boss.rotation) {
                        if (Math.abs(delta) <= 30) {
                            yaw = undefined;
                            const stride = boss.behaviour === 'Run' ? 'Z_ResumeRun' : 'Walk';

                            released = actors.play(boss.actor, 0, masked ? 'NoGuardWait' : stride, { blend: 9, rate: 1 });
                        } else if (!turning || spent) {
                            // Correct from the observed heading as soon as the authored pivot stops.
                            yaw = locomotion.align(boss.rotation.yaw, delta, dt);
                        }
                    } else if (!gait && (!turning || (spent && (boss.behaviour === 'Turn' || boss.behaviour === 'Wait')))) {
                        // A spent wide turn may have no successor queued. Never leave that donor without a body.
                        released = wideTurn
                            ? actors.play(boss.actor, 0, 'NoGuardWait', { blend: 9 })
                            : actors.stopAnimation(boss.actor, 0, { blend: 9 });
                    }
                }

                if (released) {
                    heldFor = undefined;
                    locomotion.endTurn();
                    yaw = undefined;
                }
            }

            // Keep the same absolute reference across queued samples and the crouch-to-rise blend.
            if (!settling || next || staggered || !boss.onGround || boss.life === 0 || nativeTravel
                || (name === 'Z_SettleRise' && heldFor === undefined)) {
                settle = undefined;
            } else if (boss.rotation && dt > 0 && (settle || heldFor !== undefined)) {
                settle ??= { root: boss.position, yaw: boss.rotation.yaw };
                const offset = distance(boss.position, settle.root);

                if (offset > 0.45) {
                    settle = undefined;
                } else {
                    if (offset > 0.001) {
                        next = { ...settle.root, y: boss.position.y };
                    } else if (gait && (boss.velocity ? boss.velocity.x !== 0 || boss.velocity.z !== 0 : (boss.speed ?? 0) > 0)) {
                        // A skipped hold lets the donor advance a full stride three snapshots later.
                        next = boss.position;
                    }

                    if (yaw === undefined && boss.rotation.yaw !== settle.yaw
                        && (name === 'Z_SettleCrouch' || (heldFor !== undefined && heldFor < settleRise))) {
                        yaw = settle.yaw;
                    }
                }
            }

            if (walking && range > 2.5) {
                const stride = name === 'Run' ? 0.107 : 0.05;
                const assist = pursuit.step(boss, boss.position, target, range, stride, dt, locomotion);

                if (typeof assist === 'number') {
                    yaw = assist;
                } else {
                    next = assist;
                }
            } else if (wideTurn && locomotion.stepping && yaw !== undefined && !staggered && !next && boss.onGround) {
                // The walk stride: a pivot steps at the cadence a stalled Walk uses; it does not dash.
                next = pursuit.pivot(boss, boss.position, yaw, 0.05, dt, locomotion);
            } else {
                pursuit.reset();
                locomotion.stop();
            }

            if (yaw !== undefined && boss.rotation && boss.onGround && has('actors.setRotation')) {
                actors.setRotation(boss.actor, { ...boss.rotation, yaw });
            }

            priorRadius = radius;

            if (next) {
                // Compare against the adjusted root next update: our own brake isn't native inward travel.
                if (actors.setPosition(boss.actor, next)) {
                    priorRadius = distance(next, margitCenter);
                    pursuit.noteApplied();
                } else {
                    pursuit.noteRefusal();

                    if (boss.frame - diagRefusalFrame >= 30) {
                        diagRefusalFrame = boss.frame;
                        log.warn('Margit movement refused', key, boss.frame, next);
                    }
                }
            }

            // Keep the existing single bark and marker owner. Never advance old cues on an ambiguous clock.
            const room = margitRadius - Math.max(distance(target, margitCenter), radius);
            const guardStance = combat.guardPressure && (waiting || stance === 'SideStep') && link?.onGround === true && alive;
            const progress = spectral.update(boss, target, name, dt, range, room, staggered, locomotion.planted, sample, !!next, guardStance);

            // The donor can enter its attack even though our pivot cancelled the body request.
            const blocking = spectral.blockingPivot && (gait || boss.behaviour === 'Turn' || boss.behaviour === 'Wait');

            if (turning && heldFor !== undefined && !staggered && boss.life !== 0 && (masked || blocking)) {
                blockedOpenerAt = boss.frame + 1;
            }

            if (progress) {
                combat.observeSpectral(progress.action, progress.previous, progress.frame);
            }

            const native = name === 'JumpAttack' && !staggered && !next && !playerDied ? nativeImpact(boss, boss.position) : undefined;
            const impact = native ?? progress?.impact;

            if (impact && boss.frame - contactFrame > 4) {
                // Give native hits, guards and spells time to arrive before moving a missed target.
                clearWave();
                wave = { center: impact, age: -0.13, staff: native || progress?.action === 3_029 ? name : undefined };
            }

            if (wave) {
                const gap = distance(target, wave.center);
                const space = margitRadius - distance(target, margitCenter) - 0.5;
                const interrupted = wave.staff && (wave.staff !== name || staggered || boss.life === 0 || playerDied
                    || (name === 'JumpAttack' ? combat.current?.clock === null : progress?.action !== 3_029));

                // Dodging through the ring clears it for good, including after landing.
                if (interrupted || !link?.onGround || link.life === 0 || !stance || /Roll|SideStep|BackFlip|Interrupt|StandUp|SlippingDown/.test(stance)
                    || gap > (wave.staff ? 2 : waveRadius) || Math.abs(target.y - wave.center.y) > 1.25 || space <= 0 || wave.age >= 0.24) {
                    clearWave();
                } else {
                    const age = wave.age;

                    wave.age += dt;

                    if (age >= 0 && !(wave.staff && combat.beat === 'J1')) {
                        const from = gap > 0.05 ? wave.center : boss.position;
                        const decay = 1 - age / 0.24;

                        if (!wave.staff && !wave.strike) {
                            wave.strike = run.own(new Strike('maul', target));
                            wave.strike.landAt(target);
                            log.info('Margit wave damage', boss.frame, gap, link.life);
                        }

                        if (wave.staff) {
                            slide(link, target, from, Math.min(8 * dt * decay, space, 2 - gap));
                        } else {
                            const speed = Math.min(16 * decay, space / Math.max(dt, 0.05));
                            const scale = speed / Math.max(0.05, distance(target, from));

                            actors.setVelocity(link.actor, { x: (target.x - from.x) * scale, y: 0, z: (target.z - from.z) * scale });
                        }
                    }
                }
            }

            if (combat.transforming && progress?.action === 3_026 && progress.frame >= 13 && sample) {
                flaring = true;
                rise(boss.position, progress.frame, sample.end);
            } else if (flaring && !combat.transforming) {
                flaring = false;
                clearFlare();
            }

            const silent = staggered || combat.current?.clock === null || name.startsWith('Z_Margit');

            audio.update(boss.actor, name, silent ? null : rate, progress);
            const previousCommand = command;

            command = name;

            if (!trace) {
                return;
            }

            if (combat.transforming && progress) {
                if (progress.previous < 0 || (progress.action === 3_026 && progress.previous < 13 && progress.frame >= 13)) {
                    log.info('Margit transform', key, boss.frame, boss.life, boss.maxLife, name, progress.action,
                        progress.previous, progress.frame, combat.phase, run.phase);
                }

                lastTransformFrame = progress.frame;
            } else if (lastTransformFrame >= 0) {
                log.info('Margit transform exit', key, boss.frame, name, lastTransformFrame, sample?.frame, run.phase);
                lastTransformFrame = -1;
            }

            if (progress && progress.previous < 0) {
                log.info('Margit spectral entry', key, boss.frame, progress.action, progress.frame, range, room);
            }

            if (name !== previousCommand) {
                log.info('staff state', key, boss.frame, previousCommand, name, combat.phase, combat.aggression,
                    'prior proposal', proposal, 'range', range);
            }

            // This is a policy comparison against native choices, not an order to the game.
            proposal = null;

            if (!combat.current && boss.onGround && boss.rotation) {
                const angle = bearing(boss.position, target) - boss.rotation.yaw;

                proposal = combat.suggest(range, ((angle + 540) % 360) - 180, target.y - boss.position.y, room);
            }
        },
        guarded: contact,
        damaged: contact,
        /** Remove attempt-local weapons, rules, observers and audio independently. */
        clear() {
            if (cleared) {
                return;
            }

            cleared = true;
            retire(releaseRate);
            retire(releaseRim);
            retire(clearFlare);
            retire(clearWave);
            pursuit.reset();
            retire(() => spectral.clear(playerDied || run.stage === 'PlayerDefeated'));
            retire(() => requests?.off());
            combat.clear();
            retire(() => audio.clear());
        },
    };
};
