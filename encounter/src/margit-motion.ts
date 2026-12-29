import type { AnimationRule } from 'longshot';
import { bearing, distance } from './duel.ts';
import type { Point } from './duel.ts';

const jumpStartBlend = 14;
/* Use command transitions, not held rates: preserve stride and contact clocks. The native
   backstep landing and recoil both interrupt large poses before the last blend has settled. */
const blends = [
    ['Walk', 12], ['Run', 8], ['JumpAttack_St', jumpStartBlend],
    ['JumpAttack_Lp', 3], ['JumpAttack', 1], ['BackStep', 6], ['BackStep_Ed', 5], ['GuardShock', 7],
    ['BigDamageBack', 9], ['Repel', 9],
] as const;

// A pivot can release to a stride after planting. Otherwise finish the full step.
const turns = {
    Turn: { cancel: 18, duration: 35, degrees: 90 },
    QuickTurn: { cancel: 26, duration: 40, degrees: 180 },
};

const reversalRate = 480;
// A full reversal needs 0.375 s at cruise, plus 0.1 s for the two ramps.
const reversalAcceleration = reversalRate / 0.1;

/**
 * Ease into and out of a movement, holding both endpoints across missed frames.
 *
 * @param phase - Elapsed fraction of the movement.
 * @returns Progress with zero velocity at both ends.
 */
function smooth(phase: number) {
    const t = Math.max(0, Math.min(1, phase));

    return t * t * (3 - 2 * t);
}

/**
 * Integrate smoothstep velocity ramps around a constant-speed middle third.
 *
 * @param phase - Elapsed fraction of the ground move.
 * @returns Distance fraction with zero speed and acceleration at both plants.
 */
function groundTravel(phase: number) {
    const v = 3 * Math.max(0, Math.min(phase, 1 - phase));

    if (v >= 1) {
        return 1.5 * phase - 0.25;
    }

    const ramp = 0.5 * v * v * v * (1 - 0.5 * v);

    return phase < 0.5 ? ramp : 1 - ramp;
}

// The feet can touch before the movement command ends. Hold them there through impact.
type Leap = {
    start: number; apex: number; touch: number; end: number; impact: number;
    height: number; reach: number; side: number;
};
export { jumpStartBlend };
export const leaps: Partial<Record<number, Leap>> = {
    3_026: { start: 85, apex: 110, touch: 128, end: 128, impact: 129, height: 5.5, reach: 3.9, side: 0.95 },
    3_027: { start: 15, apex: 36, touch: 55, end: 57, impact: 58, height: 6.5, reach: 3.9, side: 0.95 },
    3_029: { start: 15, apex: 46, touch: 55, end: 55, impact: 55, height: 3, reach: 3.29, side: 0.004 },
};

// Close-range reversal: the observed window (DER-M1, <= 0.5 s) and the melee band it reuses.
export const closeReversal = 4.1;

/**
 * Wind back, plant for three frames, then sweep through the rear contact without re-aiming.
 *
 * @param frame - Attack clock at 30 Hz.
 * @returns Unwrapped degrees relative to the planted heading.
 */
export function rootYaw(frame: number) {
    return -115 * smooth(frame / 20) + 270 * smooth((frame - 23) / 21);
}

/** Per-attempt velocity state. The native actor still owns normal walking and all attacks. */
export class Locomotion {
    private pivot?: { name: keyof typeof turns; start: number; frame: number; angle: number };
    private carrier = '';
    private plantFrames = 0;
    planted = false;
    private heading?: number;
    private reversalSpeed = 0;
    private speed = 0;
    private settle = 0;

    /**
     * A donor can retain the turn command after the last step.
     *
     * @returns Whether the authored pivot still supplies forward steps.
     */
    get stepping() {
        return this.pivot !== undefined && this.pivot.frame <= turns[this.pivot.name].duration;
    }

    /** Forget the last supported stride when leaving grounded pursuit. */
    stop() {
        this.speed = 0;
    }

    /** A native stride can already face Link while the cancelled pivot's curve points elsewhere. */
    endTurn() {
        this.carrier = '';
        this.pivot = undefined;
        this.heading = undefined;
        this.reversalSpeed = 0;
        this.settle = 0;
        this.planted = false;
    }

    /**
     * Ease a released turn toward the stride without snapping to Link.
     *
     * @param yaw - Heading to start from.
     * @param delta - Signed heading error in degrees.
     * @param dt - Seconds this update.
     * @returns Heading for the next step.
     */
    align(yaw: number, delta: number, dt: number) {
        const limit = 150 * Math.min(dt, 1 / 30);

        this.reversalSpeed = 0;
        this.heading = yaw + Math.max(-limit, Math.min(limit, delta));

        return this.heading;
    }

    /**
     * Ramp up only along a supported correction. Never coast across a refused lane.
     *
     * @param from - Current body position.
     * @param goal - Probed correction after the native stride has been deducted.
     * @param dt - Seconds this update.
     * @returns Position on the approved segment, or no correction.
     */
    ease(from: Point, goal: Point | undefined, dt: number) {
        if (!goal || dt <= 0) {
            this.stop();

            return;
        }

        const length = distance(from, goal);
        const tick = Math.min(dt, 1 / 30);

        this.speed = Math.min(length / tick, this.speed + 12 * tick);
        const step = this.speed * tick;

        if (step >= length) {
            return goal;
        }

        const weight = step / length;

        return {
            x: from.x + (goal.x - from.x) * weight,
            y: from.y + (goal.y - from.y) * weight,
            z: from.z + (goal.z - from.z) * weight,
        };
    }

    /**
     * Commit a wide pivot to one side, but let an in-place reversal align at melee range.
     *
     * @param yaw - Observed actor heading in degrees.
     * @param from - Current body position.
     * @param target - Player position.
     * @param name - Slot-zero command.
     * @param dt - Seconds this update.
     * @returns Eased heading during the pivot and the first steps out of it.
     */
    turn(yaw: number | undefined, from: Point, target: Point, name: string, dt: number) {
        const turning = name === 'QuickTurn' || name === 'Turn';
        const leaving = this.settle > 0 && (name === 'Walk' || name === 'Run');

        this.planted = false;

        if (yaw === undefined || (!turning && !leaving) || dt <= 0) {
            this.endTurn();

            return;
        }

        // Integrate from the command, not the actor snapshot which can trail it by three updates.
        const heading = this.heading ?? yaw;
        let delta = ((bearing(from, target) - heading) % 360 + 540) % 360 - 180;

        if (turning) {
            // Only a different carrier restarts the cancel window, not a change in steering range.
            if (this.carrier !== name) {
                this.carrier = name;
                this.plantFrames = 0;
                this.reversalSpeed = 0;
            }

            const close = distance(from, target) <= closeReversal;
            const tick = close ? Math.min(dt, 1 / 30) : dt;

            this.planted = this.plantFrames < turns[name].cancel;
            this.plantFrames += 30 * tick;

            /* DER-M1: a close-range reversal completes within half a second. The bound
               carriers have no root tracks to step on, so inside the melee band cut the
               reversal to the observed window instead of trailing the 35/40-frame curve. */
            if (close) {
                this.pivot = undefined;

                // A target crossing the rear seam within one capped step must not reverse the plant.
                if (Math.abs(delta) > 180 - reversalRate / 30 && delta * this.reversalSpeed < 0) {
                    delta += 360 * Math.sign(this.reversalSpeed);
                }

                const direction = Math.sign(delta);
                const error = Math.abs(delta);
                const prior = Math.max(0, this.reversalSpeed * direction);
                const gain = reversalAcceleration * tick;
                const speed = Math.min(reversalRate, prior + gain);

                // Brake on the stopping-distance curve, including a partial last tick.
                const brake = Math.max(0, Math.sqrt(2 * reversalAcceleration * error) - gain);
                const step = Math.min((prior + speed) * tick / 2, error - brake * brake / (2 * reversalAcceleration));

                this.reversalSpeed = direction * Math.min(speed, brake);
                this.heading = heading + direction * step;
                this.planted &&= error > 0.5;
                this.settle = 0.15;

                return this.heading;
            }

            this.reversalSpeed = 0;
            const turn = turns[name];

            if (this.pivot?.name !== name) {
                // Recoil can request QuickTurn when the next strafe needs only a shallow correction.
                const angle = Math.abs(delta) < turn.degrees / 2 ? delta : Math.sign(delta) * turn.degrees;

                this.pivot = { name, start: heading, frame: 0, angle };
            }

            const pivot = this.pivot;
            const t = Math.min(1, pivot.frame / turn.duration);

            // Bias rotation toward the opening step so the planted foot can brake into the stride.
            this.heading = pivot.start + pivot.angle * smooth(t * (1.5 - 0.5 * t));
            pivot.frame += 30 * dt;
            this.settle = 0.15;
        } else {
            this.carrier = '';
            this.pivot = undefined;
            this.settle -= dt;

            return this.align(heading, delta, dt);
        }

        return this.heading;
    }
}

// Keep the carrier clips and their steps on one clock.
export const turnPlayback = {
    Turn: { blend: 5, rate: 90 / turns.Turn.duration },
    QuickTurn: { blend: 4, rate: 75 / turns.QuickTurn.duration },
};

/**
 * Share the actor's single 16-rule table. Only an eligible opener may replace a native play.
 *
 * @param key - Active Margit instance.
 * @param openers - Native staff entry commands.
 * @param move - Optional one-update replacement and its earliest commitment sample.
 * @param move.command - Private command to play instead.
 * @param move.lock - First sample after which the aim cannot change.
 * @returns Body-only rules; no held rates or animation restarts.
 */
export function bodyRules(key: string, openers: ReadonlyArray<string>, move?: { command: string; lock: number }): Array<AnimationRule> {
    const rules: Array<AnimationRule> = openers.map((name) => move
        ? { key, slot: 0, name, replace: move.command, blend: Math.min(6, move.lock - 1) }
        : { key, slot: 0, name, blend: 9 });

    for (const name of ['Turn', 'QuickTurn'] as const) {
        if (!openers.includes(name)) {
            rules.push({ key, slot: 0, name, ...turnPlayback[name] });
        }
    }

    for (const [name, blend] of blends) {
        // A startup replacement already supplies its blend. Don't spend a second slot in the 16-rule table.
        if (!openers.includes(name)) {
            const rule: AnimationRule = { key, slot: 0, name, blend };

            if (name === 'JumpAttack_Lp') {
                // The airborne leaf loops at 36. Keep its lowered fist through a 40-frame flight.
                rules.push({ ...rule, rate: 0.85 });
            } else {
                rules.push(rule);
            }
        }
    }

    return rules;
}

/**
 * Commit one root displacement. The private clock can first resolve part-way through a throw's blend.
 * Spread the remaining steps over the available samples instead of catching up across untested ground.
 *
 * @param action - Confirmed source action number.
 * @param frame - First observed movement sample.
 * @param origin - Takeoff point.
 * @param mark - Frozen landing mark or current range reference for the retreat.
 * @param yaw - Committed heading in degrees.
 * @returns Translation and timing independent of subsequent player movement.
 */
export function motionPlan(action: number, frame: number, origin: Point, mark: Point, yaw: number) {
    const leap = leaps[action];
    const start = leap?.start ?? frame;
    const advancing = action === 3_016 || action === 3_022;
    const retreatEnd = action === 3_009 ? 46 : 18;
    let end = leap?.end ?? retreatEnd;

    if (advancing) {
        end = action === 3_016 ? 24 : 33;
    }

    const radians = yaw * Math.PI / 180;
    const x = Math.sin(radians);
    const z = Math.cos(radians);
    let dx: number;
    let dz: number;

    if (leap) {
        dx = mark.x - origin.x - leap.reach * x + leap.side * z;
        dz = mark.z - origin.z - leap.reach * z - leap.side * x;
    } else {
        // Ground travel peaks at 1.5 times average speed. Leave margin under the 0.6 m probe limit.
        const range = distance(mark, origin);
        const limit = Math.max(0, end - start) * 0.35;
        let step: number;

        if (advancing) {
            const advance = action === 3_016 ? Math.min(1.5, limit) : limit;

            step = -Math.min(advance, Math.max(0, range - 3));
        } else {
            const retreat = action === 3_009 ? 3 : Math.max(0, 5.8 - range);

            step = Math.min(retreat, limit);
        }

        dx = -step * x;
        dz = -step * z;
    }

    // A stationary throw is planted immediately; it must not inherit the donor's Run until aim lock.
    return { origin: { ...origin }, start, end: leap || dx || dz ? end : start, leap, dx, dz };
}

/**
 * Follow the committed line. Shape the ascent and descent independently around a shared apex.
 *
 * @param move - Committed movement.
 * @param frame - Source animation sample within the movement.
 * @param floor - Probed height at the landing or the current ground step.
 * @returns Proposed body position, before containment and ground checks.
 */
export function rootAt(move: ReturnType<typeof motionPlan>, frame: number, floor: number): Point {
    const { origin, start, end, leap, dx, dz } = move;
    const stop = leap?.touch ?? end;
    const progress = stop > start ? (frame - start) / (stop - start) : 0;
    const weight = leap ? smooth(progress) : groundTravel(progress);
    let lift = 0;

    if (leap && frame >= start && frame < leap.touch) {
        // Start is the first airborne tick. Ease a parabola to soften both push-off and contact.
        const span = frame < leap.apex ? leap.apex - start + 1 : leap.touch - leap.apex;
        const phase = (frame - leap.apex) / span;

        lift = leap.height * smooth(1 - phase * phase);
    }

    return {
        x: origin.x + weight * dx,
        y: leap ? origin.y + weight * (floor - origin.y) + lift : floor,
        z: origin.z + weight * dz,
    };
}
