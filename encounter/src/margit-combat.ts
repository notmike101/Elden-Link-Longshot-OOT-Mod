import type { AnimationResult, GuardReaction } from 'longshot';
import log from 'longshot/log';
import { spectral, staffActions } from './margit-moves.ts';
import type { SpectralAction, StaffAction } from './margit-moves.ts';

type Route = StaffAction['id'];
type StringState = {
    action: StaffAction; phase: number; entered: number; clock: number | null;
    blocked: boolean; hit: boolean; recoil: boolean; retreated: boolean;
};

/**
 * Look up an incoming staff command without treating a replacement as staff.
 *
 * @param name - Observed body slot.
 * @returns Matching native action.
 */
function nativeAction(name: string) {
    for (const action of staffActions) {
        for (const command of action.requests) {
            if (name === command) {
                return action;
            }
        }
    }

    return null;
}

// Nominal end is a history filter, not permission to attack. Wait for actual neutral too.
/**
 * Check that a native attack reached its ending before crediting its history.
 *
 * @param action - Current route.
 * @param name - Observed command.
 * @param clock - Contiguous progress.
 * @returns Whether the ending was observed.
 */
function throughEnding(action: StaffAction, name: string, clock: number) {
    if (action.id === 'jump') {
        return name === 'JumpAttack' && clock >= action.beats[0].length + action.end[1] - 1;
    }

    const last = action.beats[action.beats.length - 1];

    return clock >= last.offset + last.length + (name === action.requests[1] ? action.chanceEnd[1] : 0) - 1;
}

const volleyCooldown = 15;
const crowdRange = 2.25;
const crowdTime = 0.75;
const landingReplies = [3_030, 3_014, 3_011];

/* Stormveil 213000 Activate, in Act order. Native AI owns movement.
   Action, cooldown, fallback, then weights at <=1.5, <=5, <=10 and beyond.
   moveset-truth §3: Act->move map behavior.txt 57-77; band weights PC 471-478 (<=1.5),
   433-440 (1.5-5), 397-403+411 (5-10), 364-368 (>10); cooldowns SetCoolTime PC 640-850. */
const frontal = [
    [3_000, 30, 1, 25, 20, 10, 0],
    [3_006, 30, 1, 20, 30, 10, 0],
    [3_011, 30, 1, 0, 10, 30, 30],
    [3_014, 30, 1, 20, 30, 0, 0],
    [3_025, 30, 1, 10, 0, 0, 0],
    [3_029, 30, 0, 0, 0, 20, 30],
    [3_027, 40, 1, 0, 0, 50, 50],
    [3_021, 40, 0, 40, 40, 30, 0],
    [3_030, 30, 1, 100, 100, 0, 0],
    [3_032, 30, 1, 0, 0, 100, 20],
    [3_017, volleyCooldown, 0, 0, 0, 40, 50],
] as const;
const flexOpeners = new Set([3_000, 3_006, 3_011, 3_014, 3_021, 3_030]);

type Approach = 'flex' | 'usual' | 'reachable';

// AI-02: F(120,20) caps the overlay; A20 means the dagger volley, not staff action 3020.
const farBias: Partial<Record<number, number>> = { 3_000: 5, 3_021: 65, 3_017: 30 };
const nearFarBias = { ...farBias, 3_027: 50 };

/* Stormveil AI-03, PCs 442–448, 480–494, 510–537. After cooldown/fallback:
   flank <=1.5 (right/other), flank <=5, rear <=3, outer rear <4 (right/other).
   Act47 is the donor's turn, not an attack. Both outer rear branches reach PC 537. */
const flanking = [
    [3_006, 30, 1, 40, 0, 30, 0, 60, 0],
    [3_014, 30, 1, 0, 0, 30, 0, 0, 0],
    [3_025, 30, 1, 0, 0, 20, 0, 0, 0],
    [3_024, 15, 0, 0, 0, 0, 30, 0, 0],
    [3_021, 40, 0, 0, 0, 40, 0, 0, 0],
    [3_010, 15, 1, 50, 50, 50, 40, 70, 70],
    [47, 0, 0, 10, 30, 20, 10, 10, 60],
] as const;

// Source effect frame, then candidate continuations. Missing a branch means terminal recovery.
const branches: Partial<Record<number, ReadonlyArray<number>>> = {
    3_000: [49, 3_003, 3_001],
    3_001: [65, 3_018, 3_005, 3_010],
    3_003: [26, 3_004, 3_015, 3_016],
    3_005: [51, 3_003, 3_008, 3_013],
    3_006: [52, 3_007, 3_017],
    3_007: [59, 3_003, 3_008, 3_013],
    3_010: [93, 3_034, 3_013, 3_011, 3_014, 3_005],
    3_011: [34, 3_012],
    3_014: [44, 3_015, 3_030, 3_016],
    3_016: [40, 3_008],
    3_020: [64, 3_027],
    3_021: [61, 3_022],
    3_030: [22, 3_033],
    3_031: [49, 3_027],
    3_032: [29, 3_033],
    3_038: [33, 3_010],
    3_039: [48, 3_010],
};

/* ER interrupt cones, HALF-angle = ER degrees/2; range = literal meters (ER adds unmeasured
   GetMapHitRadius). Rows only where evidence exists; every other pair keeps its record band.
   3_000>3_003 staged with the outer [80, 5.5] gate (the inner cone binds; rand<60 already
   gates); 3_011>3_012 F(160,6); 3_030/3_032>3_033 F(200,6);
   3_010>3_034 F(140,6) with the elapsed(3034)>25 gate already in place. */
const cones: Partial<Record<number, Partial<Record<number, readonly [number, number]>>>> = {
    3_000: { 3_003: [60, 3.5] },
    3_001: { 3_018: [60, 10.5], 3_005: [80, 6] },
    3_014: { 3_015: [60, 5.5], 3_030: [100, 6], 3_016: [60, 9.5] },
    3_011: { 3_012: [80, 6] },
    3_030: { 3_033: [100, 6] },
    3_032: { 3_033: [100, 6] },
    3_010: { 3_034: [70, 6], 3_013: [100, 7], 3_011: [60, 6], 3_014: [60, 2.5], 3_005: [100, 6] },
};
// SELF effect 16213: a retreat is available only if an earlier link did not replace the clip.
const retreatCue: Partial<Record<number, number>> = {
    3_000: 56, 3_001: 68, 3_005: 54, 3_006: 55, 3_007: 62, 3_011: 37, 3_016: 46, 3_032: 37,
};
const closeThrow = [26, 3_010, 3_005];
// 16212 and 16220 use guard pressure as the observable proxy for target effect U.
const guardWindows: Partial<Record<number, readonly [number, number]>> = {
    3_008: [61, 3_031], 3_023: [61, 3_031], 3_021: [97, 3_031], 3_033: [42, 3_031],
    3_038: [19, 3_021], 3_039: [39, 3_021],
};
// 16214/16215: first and last pulse starts, two frames apart, and the close response.
const daggerWindows: Partial<Record<number, readonly [number, number, number]>> = {
    3_008: [62, 98, 3_038], 3_023: [64, 90, 3_038], 3_033: [45, 61, 3_038],
    3_012: [67, 91, 3_039], 3_015: [67, 89, 3_039],
};
// Only deterministic cues may wait for Link to step back into the original attack lane.
const lateBranches = new Set([3_010, 3_011, 3_014, 3_030, 3_032]);
const byAction = new Map(spectral.map((move) => [move.action, move]));
const tail = byAction.get(3_024)!;
const guardCounter = byAction.get(3_035)!;

/**
 * Test the same interrupt cone at selection and while waiting for the donor.
 *
 * @param action - Parent attack.
 * @param next - Candidate continuation.
 * @param range - Separation in metres.
 * @param angle - Absolute facing error.
 * @param room - Remaining escape space.
 * @returns Whether Link is in the continuation lane.
 */
function inLane(action: number, next: SpectralAction, range: number, angle: number, room: number) {
    if (room < next.room || range < next.range[0]) {
        return false;
    }

    if (next.action === 3_021 || next.action === 3_031) {
        return angle <= 80 && range <= 6;
    }

    if (action === 3_017) {
        if (next.action === 3_016) {
            // The linked cane can close at most 1.5 m before its first strike.
            return range >= 4.5 && range <= 5.25 && angle <= 60;
        }

        if (next.action === 3_029 || next.action === 3_027) {
            // The opener's wider staff approach band exceeds safe travel after a volley.
            return range >= 6 && range <= (next.action === 3_029 ? 7 : next.range[1]) && angle <= next.angle;
        }
    }

    const cone = cones[action]?.[next.action];

    return range <= (cone ? cone[1] : next.range[1]) && angle <= (cone ? cone[0] : next.angle)
        && !(next.action === 3_017 && range < 7.5);
}

/** Track native strings and spectral cooldowns within one duel. */
export class StaffCombat {
    phase = 1;
    pressure = false;
    guardPressure = false;
    canRespond = false;
    actionable = false;
    current: StringState | null = null;
    beat: string | null = null;
    private command = '';
    private frame = -1;
    private lastFrame = -1;
    private previousRange = Infinity;
    private lastBeat: string | null = null;
    private previous: StringState | null = null;
    private completed: StringState | null = null;
    private lastUsed = { single: 0, triple: 0, jump: 0 };
    private sequence = 0;
    private blocks = 0;
    private retreats = 0;
    // Only uninterrupted native exchanges earn replies. Aggression keeps its longer history.
    private replyExchanges = 0;
    private replyUntil = 0;
    private neutral = 0;
    private close = 0;
    private answerUntil = 0;
    private counterReady = 0;
    private closed = false;
    private transition = false;
    /** Only offers made after the crossing can own the transition. */
    reserved?: SpectralAction;
    transforming = false;
    /** Once either take commits, an interruption retries the leap directly. */
    private prepared = false;
    private firstDraw = true;
    private seconds = 0;
    private planned?: SpectralAction;
    private approachRange = 0;
    private approachUntil = 0;
    // A side decision survives the native pivot. Null means the turn itself won the draw.
    private flank?: SpectralAction | null;
    private weights = new Uint8Array(frontal.length);
    private postJumpUntil = 0;
    private farUntil = 0;
    private farReady = 0;
    private used = new Map<number, number>();
    private deferred = 0;
    /** Retreat and close daggers set timer 2; only the retreat tests it. */
    private chainReady = 0;
    /** ER N7 combo count: +1 per continuation, +3 per 3009 retreat; above 4 forces the terminator. */
    private combo = 0;
    private readonly trace: boolean;
    private diagOfferGates = -1;
    private diagDrawSec = -1;

    /**
     * Keep diagnostics on the same clock as this attempt's decisions.
     *
     * @param trace - Record developer diagnostics.
     */
    constructor(trace = false) {
        this.trace = trace;
    }

    /**
     * Distinguish prolonged point-blank pressure from a passing roll or a single punish.
     *
     * @returns Whether Link has stayed inside the close attack band.
     */
    get crowded() {
        return this.seconds < this.answerUntil;
    }

    /**
     * Let a grounded stride answer a spent landing, never the landing itself.
     *
     * @returns Whether the donor still owes its first decision after J1.
     */
    get afterLanding() {
        return !this.closed && !this.transition && this.seconds < this.postJumpUntil;
    }

    /**
     * Every continuation costs at least one, so five links is also a hard limit.
     *
     * @returns Whether this take must recover without another attack.
     */
    get terminated() {
        return this.combo >= 5;
    }

    /**
     * Reserve the transition for the first eligible neutral exchange.
     *
     * @returns True on the first crossing only.
     */
    phaseTwo() {
        if (!this.transition && !this.prepared) {
            this.transition = true;
            this.deferred = 0;

            return true;
        }

        return false;
    }

    /** A lost foothold or interruption ends the current cue without changing attack history. */
    cancelFollow() {
        this.deferred = 0;
    }

    /**
     * Consume a cue once, allowing a brief geometry-only miss on selected takes.
     *
     * @param action - Confirmed source action.
     * @param previous - Previous source sample.
     * @param frame - Current source sample.
     * @param range - Distance to the player at the decision.
     * @param angle - Absolute facing error.
     * @param room - Remaining escape space.
     * @returns One safe continuation, or a stop.
     */
    follow(action: number, previous: number, frame: number, range: number, angle: number, room: number) {
        const waiting = this.deferred === action;

        this.deferred = 0;

        if (previous < 0) {
            return;
        }

        // The hammer transition chains the closing staff plunge (3025) into the leap slam (3026).
        if (this.transition || this.transforming) {
            if (this.transforming && action === 3_025 && previous < 68 && frame >= 68 && frame < 84) {
                const hammer = byAction.get(3_026)!;

                if (range <= hammer.range[1] && this.eligible(hammer, range, angle)) {
                    this.reserved = hammer;

                    return hammer;
                }
            }

            return;
        }

        if (this.terminated) {
            return;
        }

        const guard = this.guardPressure && guardWindows[action];

        if (guard && previous < guard[0] && frame >= guard[0] && frame < guard[0] + 3) {
            const counter = byAction.get(guard[1])!;

            if (this.phase >= counter.minimumPhase && inLane(action, counter, range, angle, room)) {
                return counter;
            }
        }

        const window = daggerWindows[action];

        if (window) {
            // A skipped sample can cross many pulses. Decide once at the latest one, never between pulses.
            const [first, last, knife] = window;
            const pulse = first + 2 * Math.floor((frame - first) / 2);

            if (pulse < first || previous >= pulse || frame > last + 1) {
                return;
            }

            const close = byAction.get(knife)!;
            const caught = knife === 3_038
                ? angle <= 72.5 && range <= 4
                : (angle <= 55 && range <= 3.8) || (angle <= 72.5 && range <= 2.7);

            if (caught && range >= close.range[0] && room >= close.room) {
                return close;
            }

            const volley = byAction.get(3_017)!;

            if (this.phase === 2 && range >= 7.5 && range <= volley.range[1] && angle <= 60
                && room >= volley.room && !this.cooling(volley.action, volleyCooldown)
                && Math.floor(Math.random() * 100) + 1 < 60) {
                return volley;
            }

            return;
        }

        // Only the charge pulses open 3020, not the initial dagger span.
        if (action === 3_004 && angle <= 60 && byAction.get(action)!.pulses.some(([start, end]) =>
            start > 0 && previous < start && frame >= start && frame <= end)) {
            return byAction.get(3_020);
        }

        let branch = branches[action];

        if (action === 3_017 && frame >= 58) {
            const leap = byAction.get(this.phase === 2 ? 3_027 : 3_029)!;

            if (previous < 58 && frame < 61 && inLane(action, leap, range, angle, room)) {
                return leap;
            }

            return;
        }

        if (action === 3_017) {
            const advance = byAction.get(3_016)!;

            if (previous < 26 && frame >= 26 && frame < 29 && inLane(action, advance, range, angle, room)
                && Math.floor(Math.random() * 100) + 1 >= (this.phase === 2 ? 60 : 40)) {
                return advance;
            }

            branch = range < 4.5 && angle <= 60 ? closeThrow : undefined;
        }

        // A fresh retreat cue beats a deferred branch.
        const retreat = retreatCue[action];

        if (retreat !== undefined && previous < retreat && frame >= retreat && frame < retreat + 3
            && range <= 3.5 && angle <= 140 && room >= byAction.get(3_009)!.room && this.seconds >= this.chainReady) {
            return byAction.get(3_009);
        }

        if (!branch || (previous >= branch[0] && !waiting) || frame < branch[0]
            || frame >= branch[0] + (lateBranches.has(action) ? 9 : 3)
            || (action === 3_021 && range <= 5.4)) {
            return;
        }

        let missed = false;

        for (let i = 1; i < branch.length; i++) {
            const next = byAction.get(branch[i])!;

            if (this.phase < next.minimumPhase
                || (action === 3_010 && next.action === 3_013 && !this.guardPressure)
                || (action === 3_010 && next.action === 3_011 && range <= 3.5)
                || (next.action === 3_018 && range <= 5.5)
                || (next.action === 3_017 && this.cooling(next.action, volleyCooldown))
                || (next.action === 3_034 && this.cooling(3_034, 25))) {
                continue;
            }

            if (!inLane(action, next, range, angle, room)) {
                missed = true;
            } else {
                // The source draws an integer from 1 through 100, testing strictly below 60 or 65.
                const threshold = action === 3_005 || action === 3_007 ? 65 : 60;

                if ((next.action !== 3_003 && next.action !== 3_004) || Math.floor(Math.random() * 100) + 1 < threshold) {
                    return next;
                }
            }
        }

        if (missed && lateBranches.has(action)) {
            this.deferred = action;
        }

        return undefined;
    }

    /**
     * A staff reservation may wait through recovery, never through another contact or throw.
     *
     * @param action - Confirmed parent.
     * @param next - Already selected staff command.
     * @param frame - Parent clock.
     * @param range - Player separation.
     * @param angle - Absolute facing error.
     * @param room - Remaining escape space.
     * @returns Whether to keep the same redirect for the next native request.
     */
    keepStaff(action: number, next: SpectralAction, frame: number, range: number, angle: number, room: number) {
        return !this.transition && this.frame === this.lastFrame + 1
            && !(action === 3_017 && next.action !== 3_029 && frame >= 53)
            && !(action === 3_021 && (frame >= 81 || range <= 5.4))
            && !(next.action === 3_021 && !this.guardPressure)
            && !(next.action === 3_011 && range <= 3.5) && !(next.action === 3_018 && range <= 5.5)
            && inLane(action, next, range, angle, room);
    }

    /**
     * Check elapsed playable time from actual clip acceptance, not rule registration.
     *
     * @param action - Source attack.
     * @param interval - Cooldown interval.
     * @returns Whether its reduced weight still applies.
     */
    private cooling(action: number, interval: number) {
        const last = this.used.get(action);

        return last !== undefined && this.seconds - last <= interval;
    }

    /**
     * Keep the native lane checks even when reusing an approach choice.
     *
     * @param move - Candidate action.
     * @param range - Current separation.
     * @param angle - Absolute facing error.
     * @returns Whether to consider this action while closing the gap.
     */
    private eligible(move: SpectralAction, range: number, angle: number) {
        return (this.phase >= move.minimumPhase || (move.action === 3_026 && this.transition))
            && range >= move.range[0] && angle <= move.angle;
    }

    /**
     * Draw one opener. A closing stride may select a flex action before it can issue it.
     *
     * @param range - Current separation.
     * @param angle - Absolute facing error.
     * @param spread - Pressure warrants a spread and leaves room to escape.
     * @param approach - Allow new flex plans, keep Act15's usual approach, or require immediate reach.
     * @returns Selected action, or leave this request to native AI.
     */
    private draw(range: number, angle: number, spread: boolean, approach: Approach) {
        // Stormveil counter 6 suppresses Acts 07 and 20 on the first decision only.
        const first = this.firstDraw;

        this.firstDraw = false;

        let band = 3;

        if (range > 5) {
            band = range > 10 ? 6 : 5;
        } else if (range > 1.5) {
            band = 4;
        }

        // AI-02: timer 0 is spent on a qualifying decision, not on the 16202 cue itself.
        let bonus: Partial<Record<number, number>> | undefined;

        if (range > 6.5 && range <= 20 && angle <= 60 && this.seconds < this.farUntil && this.seconds >= this.farReady) {
            bonus = range < 15 ? nearFarBias : farBias;
            this.farReady = this.seconds + 12;
        }

        let total = 0;
        let fresh = false;

        for (const [i, row] of frontal.entries()) {
            const [id, interval, fallback] = row;
            const move = byAction.get(id)!;
            let weight = row[band] + (bonus?.[id] ?? 0);

            const deferred = id === 3_032 ? approach !== 'reachable' : approach === 'flex' && flexOpeners.has(id);

            // Stormveil suppresses the volley through 7.5 m and the staff plunge below 7.3 m.
            if (!weight || (range > move.range[1] && !deferred) || !this.eligible(move, range, angle)
                || (id === 3_029 && (first || range < 7.3)) || (id === 3_017 && (first || range <= 7.5))) {
                weight = 0;
            } else if (this.cooling(id, interval) || ((id === 3_030 || id === 3_032) && this.cooling(3_033, 10))) {
                // ER SetCoolTime replaces the weight with the fallback; it never removes the move.
                weight = fallback;
            } else {
                fresh = true;
            }

            this.weights[i] = weight;
            total += weight;
        }

        // Only the port's cane spread answers a spent pool. Pressure never bypasses Act13's bands.
        if (spread && !fresh && range <= guardCounter.range[1] && this.eligible(guardCounter, range, angle)) {
            return guardCounter;
        }

        const selected = this.pick(frontal, total);

        if (this.trace && this.seconds - this.diagDrawSec >= 1) {
            this.diagDrawSec = this.seconds;
            log.info('DIAG draw', 'range', range.toFixed(2), 'band', band, 'angle', angle.toFixed(0),
                'total', total, 'selected', selected ? selected.action : 'none');
        }

        return selected;
    }

    /**
     * Draw one ticket in Act order, leaving movement decisions to the native controller.
     *
     * @param rows - Source rows corresponding to the current weights.
     * @param total - Sum of the filtered weights.
     * @returns The winning attack, if any.
     */
    private pick(rows: typeof frontal | typeof flanking, total: number) {
        if (total) {
            let ticket = Math.floor(Math.random() * total);

            for (const [i, row] of rows.entries()) {
                ticket -= this.weights[i];

                if (ticket < 0) {
                    return row[0] === 47 ? undefined : byAction.get(row[0]);
                }
            }
        }
    }

    /**
     * Draw the side pool before the native turn changes the bearing.
     *
     * @param range - Current separation.
     * @param bearing - Signed facing error in degrees.
     * @param room - Space for the rear sweep.
     * @returns Selected take, or null to let the donor finish turning.
     */
    private drawFlank(range: number, bearing: number, room: number) {
        const right = bearing > 0 && bearing <= 150;
        let band = 5;

        if (Math.abs(bearing) > 120) {
            band = right ? 7 : 8;

            if (range <= 3) {
                band = 6;
            }
        } else if (range <= 1.5) {
            band = right ? 3 : 4;
        }

        let total = 0;

        for (const [i, row] of flanking.entries()) {
            const [id, interval, fallback] = row;
            let weight: number = row[band];

            if (id === tail.action && (range < tail.range[0] || range > tail.range[1] || room < tail.room)) {
                weight = 0;
            } else if (weight && interval && this.cooling(id, interval)) {
                weight = fallback;
            }

            this.weights[i] = weight;
            total += weight;
        }

        return this.pick(flanking, total) ?? null;
    }

    /**
     * The donor can leave before the nominal end of the recovery clip.
     *
     * @returns Whether the observed landing strike is already over.
     */
    private get spentLanding() {
        return this.command === 'JumpAttack' && this.current?.action.id === 'jump'
            && this.current.clock !== null && this.current.clock >= this.current.action.beats[0].length;
    }

    /**
     * Choose a replacement for a future opener, never for a running string.
     *
     * @param range - Current horizontal separation.
     * @param bearing - Signed facing error in degrees.
     * @param height - Target elevation relative to the boss.
     * @param room - Minimum distance of either actor to the ring edge.
     * @returns The preferred eligible move or native staff.
     */
    offer(range: number, bearing: number, height: number, room: number): SpectralAction | null {
        if (this.closed) {
            return null;
        }

        // The queue survives a declined lane. Only an actual offer may own a later pose.
        this.reserved = undefined;

        if (this.trace && this.seconds - this.diagOfferGates >= 1) {
            this.diagOfferGates = this.seconds;
            log.info('DIAG offer-gates', 'neutral', this.neutral.toFixed(2), 'command', this.command,
                'current', this.current ? this.current.action.id : 'null', 'transition', this.transition,
                'actionable', this.actionable, 'phase', this.phase, 'aggression', this.aggression,
                'seconds', this.seconds.toFixed(1),
                'counterReady', this.counterReady, 'height', height.toFixed(2), 'bearing', bearing.toFixed(0),
                'room', room.toFixed(2), 'range', range.toFixed(2));
        }

        /* BackStep_Ed can go straight into a request. Guard recoil instead displaces both actors:
           wait for the first grounded neutral sample before drawing against their new positions. */
        const available = this.neutral > 0 || this.command === 'BackStep_Ed';

        if (Math.abs(height) > 0.75 || room < 0) {
            this.flank = undefined;
            this.planned = undefined;
            this.approachUntil = 0;

            return null;
        }

        const angle = Math.abs(bearing);

        if (this.transition) {
            const hammer = byAction.get(3_026)!;

            if (!available || this.current || range > hammer.range[1] || angle > hammer.angle) {
                return null;
            }

            // A point-blank target cannot pin the phase change below the plunge's minimum reach.
            const setup = byAction.get(3_025)!;

            this.reserved = !this.prepared && range <= setup.range[1] && this.eligible(setup, range, angle)
                ? setup
                : hammer;

            return this.reserved;
        }

        const answer = available && (this.aggression === 'pressure' || this.crowded) && this.seconds >= this.counterReady;
        const spread = answer && room >= guardCounter.room;

        if (this.planned && ((!spread && this.planned === guardCounter) || !this.eligible(this.planned, range, angle)
            || (this.planned.action === 3_017 && range <= 7.5 && room < this.planned.room))) {
            this.planned = undefined;
            this.approachUntil = 0;
        }

        const turning = this.command === 'Turn' || this.command === 'QuickTurn' || this.command === 'NoGuardWait';

        // Act13 has no frontal weight. Draw at the original bearing; enforce reach after the pivot.
        if (this.phase === 2 && !this.current && (available || turning)) {
            if (angle > 60 && (angle <= 120 ? range <= 5 : range < 4)) {
                if (this.flank === undefined) {
                    this.flank = this.drawFlank(range, bearing, room);
                    this.planned = undefined;
                    this.approachUntil = 0;
                    this.firstDraw = false;
                }

                return this.flank === tail && angle > 120 && range >= tail.range[0]
                    && range <= tail.range[1] && room >= tail.room
                    ? tail
                    : null;
            }

            // A hammer or cane may only arm once the native pivot brings Link into its lane.
            if (angle <= 60 && this.flank && this.flank !== tail
                && range >= this.flank.range[0] && range <= this.flank.range[1]) {
                return available && angle <= this.flank.angle ? this.flank : null;
            }

            this.flank = undefined;
        }

        // Only the next turn or post-landing idle may change, never the landing itself.
        if (angle >= 110 && (this.spentLanding || this.neutral > 0 || turning)) {
            return !this.cooling(3_024, 15) && range >= tail.range[0] && range <= tail.range[1] && room >= tail.room
                ? tail
                : null;
        }

        if (this.current || !available) {
            return null;
        }

        // A confirmed block sequence earns a delayed cane or a simultaneous cane and sword.
        let response: SpectralAction | undefined;
        let closeGuard = false;

        if (answer && this.guardPressure) {
            const reply = byAction.get(this.phase === 2 ? 3_031 : 3_021)!;

            const cooling = this.cooling(reply.action, this.phase === 2 ? 8 : 40);

            closeGuard = this.phase === 1 && this.canRespond && (cooling || range < reply.range[0]);

            if (cooling) {
                if (this.blocks >= 2 && this.seconds < this.replyUntil) {
                    response = byAction.get(3_002);
                }
            } else if (room >= reply.room && range <= reply.range[1] && this.eligible(reply, range, angle)) {
                return reply;
            }
        }

        // A pressured retreat can go directly from BackStep_Ed to Run and then J1.
        const retreat = this.command === 'BackStep_Ed' && this.aggression === 'pressure' && !this.firstDraw;

        if ((this.afterLanding || retreat) && range > 7.5) {
            const volley = byAction.get(3_017)!;

            if (range <= volley.range[1] && this.eligible(volley, range, angle) && !this.cooling(volley.action, volleyCooldown)) {
                return volley;
            }
        } else if (this.afterLanding && this.command === 'Walk' && range <= 3.9) {
            for (const id of landingReplies) {
                const reply = byAction.get(id)!;

                if (room >= reply.room && range <= reply.range[1] && this.eligible(reply, range, angle)
                    && !this.cooling(id, 30) && !(id === 3_030 && this.cooling(3_033, 10))) {
                    return reply;
                }
            }
        }

        // Re-evaluate these replies on each neutral sample; never carry one as an approach plan.
        if (this.neutral > 0 && !this.afterLanding && this.seconds >= this.counterReady) {
            if (!this.guardPressure) {
                if (this.close >= crowdTime && range <= crowdRange) {
                    response = byAction.get(3_023);
                } else if (this.retreats >= 2 && this.seconds < this.replyUntil && range > 2.5) {
                    response = byAction.get(3_019);
                }
            }

            if (response && room >= response.room && range <= response.range[1]
                && this.eligible(response, range, angle) && !this.cooling(response.action, 18)) {
                return response;
            }

            if (closeGuard) {
                const dagger = byAction.get(3_014)!;

                if (room >= dagger.room && range <= dagger.range[1] && this.eligible(dagger, range, angle)
                    && !this.cooling(dagger.action, 30)) {
                    return dagger;
                }
            }
        }

        const closing = range < 7.3 && (this.command === 'Walk' || this.command === 'Run');
        let approach: Approach = closing ? 'flex' : 'usual';

        if (this.approachUntil > 0) {
            // Do not restart a stalled approach if every reachable option is still cooling.
            if (range <= this.approachRange - 0.1) {
                this.approachRange = range;
                this.approachUntil = this.seconds + 2;
            }

            if (this.seconds >= this.approachUntil || range > this.approachRange + 0.1) {
                approach = 'reachable';
            }
        }

        if (this.planned && range > this.planned.range[1]) {
            // Act15 can still approach from the distant pool. Never carry a near plan back into it.
            const keep = this.planned.action === 3_032
                ? approach !== 'reachable' && (range < 7.3 || this.approachRange >= 7.3)
                : approach === 'flex' && flexOpeners.has(this.planned.action);

            if (!keep) {
                this.planned = undefined;
            }
        }

        if (!this.planned) {
            this.planned = this.draw(range, angle, spread, approach);

            if (this.planned) {
                this.approachRange = range;
                this.approachUntil = this.seconds + 2;
            }
        }

        return this.planned && range <= this.planned.range[1] ? this.planned : null;
    }

    /**
     * Spend a selection only when its sampled clip matches the command.
     *
     * @param move - Confirmed attack.
     * @param [linked] - The previous take requested this continuation.
     */
    committed(move: SpectralAction, linked = false) {
        if (linked) {
            this.combo += move.action === 3_009 ? 3 : 1;

            if (move.action === 3_009 || move.action === 3_038 || move.action === 3_039) {
                this.chainReady = this.seconds + 15;
            }
        }

        this.transforming = move === this.reserved;
        this.prepared ||= this.transforming;
        this.reserved = undefined;

        this.planned = undefined;
        this.approachUntil = 0;
        this.flank = undefined;
        this.deferred = 0;
        this.postJumpUntil = 0;
        this.replyExchanges = 0;
        this.replyUntil = 0;
        this.used.set(move.action, this.seconds);
    }

    /** Heat-up effect 16200 begins at frame 13, not on the request or first pose. */
    heated() {
        this.transition = false;
    }

    /**
     * Recover after the last observed pose, including an interrupted ending.
     *
     * @param [move] - Command that left the body slot, absent on failed confirmation.
     * @param [continuing] - Preserve the budget while a successor takes the slot.
     */
    exited(move?: SpectralAction, continuing = false) {
        this.transforming = false;
        this.deferred = 0;

        if (!continuing) {
            this.combo = 0;
        }

        if (move && ((move.action === 3_002 && this.phase === 1) || move.action === 3_014 || move.action === 3_021
            || move.action === 3_024 || move.action === 3_027)) {
            this.counterReady = this.seconds + 1.5;
        }
    }

    /**
     * Classify completed exchanges without reading current dodge input.
     *
     * @returns Active pressure policy.
     */
    get aggression() {
        if (this.pressure || this.blocks >= 2) {
            return 'pressure';
        }

        if (this.retreats >= 2) {
            return 'pursuit';
        }

        return this.phase === 2 ? 'quick' : 'normal';
    }

    // Advisory only: current native AI owns the dispatch. Unknown terrain never authorizes a redirect.
    /**
     * Compare the observed native choice against eligible staff routes.
     *
     * @param range - Horizontal separation.
     * @param bearing - Facing error in degrees.
     * @param height - Target elevation.
     * @param room - Remaining space inside the ring.
     * @returns Preferred native route.
     */
    suggest(range: number, bearing: number, height: number, room: number): Route | null {
    // Provisional neutral pacing only, never subtract from an active string or its ending.
        const pressing = this.aggression === 'pressure' || this.aggression === 'pursuit';
        const ordinary = this.phase === 2 ? 5 : 12;
        const aggressive = this.phase === 2 ? 4 : 9;
        const delay30 = pressing ? aggressive : ordinary;

        if (this.closed || this.current || this.neutral < delay30 / 30) {
            return null;
        }

        let best: Route | null = null;
        let bestRank = Infinity;

        for (const { id, geometry: g } of staffActions) {
            if (!(range > g.range[0] && range <= g.range[1] && Math.abs(bearing) <= g.angle
                && Math.abs(height) <= g.height && room >= g.exit)) {
                continue;
            }

            const preferred = (this.aggression === 'pressure' && id === 'triple')
                || (this.aggression === 'pursuit' && id === 'jump');
            // A repeat loses to any alternative, then prefer the counter family, then least recently used.
            const priority = preferred ? -1 : this.lastUsed[id];
            const rank = this.sequence > 0 && this.lastUsed[id] === this.sequence ? Infinity : priority;

            if (!best || rank < bestRank) {
                best = id;
                bestRank = rank;
            }
        }

        return best;
    }

    /**
     * Observe effect 16202 on the confirmed clip clock. Its SpEffectParam endurance is one second.
     *
     * @param action - Confirmed source action.
     * @param previous - Previous source sample.
     * @param frame - Current source sample.
     */
    observeSpectral(action: number, previous: number, frame: number) {
        if (previous >= 0 && ((action === 3_009 && previous < 103 && frame >= 103)
            || (action === 3_025 && previous < 78 && frame >= 78))) {
            this.farUntil = this.seconds + 1;
        }
    }

    /**
     * Observe one unpaused native frame and update staff history.
     *
     * @param frame - Native update number.
     * @param name - Body slot command.
     * @param rate - Measured playback rate.
     * @param phase - Latched duel phase.
     * @param dt - Elapsed seconds.
     * @param range - Player separation.
     * @param [movingAway] - Whether the player crossed out of close range.
     */
    observe(frame: number, name: string, rate: number | null, phase: number, dt: number, range: number, movingAway = false) {
        if (this.closed) {
            return;
        }

        const gap = frame > this.frame + 1;
        const reset = gap || phase !== this.phase;

        if (reset) {
            this.postJumpUntil = 0;
            this.close = 0;
            this.answerUntil = 0;
            this.neutral = 0;
        }

        this.seconds += dt;
        this.close = range <= crowdRange ? this.close + dt : 0;

        // The donor often backsteps out of clinches before asking for a new opener.
        if (this.close >= crowdTime) {
            this.answerUntil = this.seconds + 1.5;
        } else if (range > 4.5) {
            this.answerUntil = 0;
        }

        // Acquire #2 precedes contact callbacks. Finalize after the exit frame's callbacks, not at exit.
        if (this.completed) {
            const done = this.completed;

            this.lastUsed[done.action.id] = ++this.sequence;
            this.blocks = done.blocked && !done.hit ? this.blocks + 1 : 0;
            this.retreats = done.retreated && !done.hit && !done.recoil ? this.retreats + 1 : 0;
            this.replyExchanges = done.phase === phase ? this.replyExchanges + 1 : 0;
            this.replyUntil = this.replyExchanges >= 2 ? this.seconds + 2 : 0;
            this.completed = null;
        }

        this.lastFrame = this.frame;
        const neutral = name === 'Wait' || name === 'Walk' || name === 'Run' || name.startsWith('Brake_');

        if (reset) {
            this.replyExchanges = 0;
        }

        if (reset || !neutral) {
            this.replyUntil = 0;
        }

        this.previous = this.current;
        this.lastBeat = this.beat;
        this.frame = frame;
        this.beat = null;

        if (name !== this.command) {
            const action = nativeAction(name);
            const old = this.current;
            const jumpLink = old?.action.id === 'jump'
                && ((this.command === 'JumpAttack_St' && name === 'JumpAttack_Lp')
                    || (this.command === 'JumpAttack_Lp' && name === 'JumpAttack'));

            // One exchange only: a new native attack or confirmed spectral counter spends it.
            if (action) {
                this.postJumpUntil = 0;
            } else if (!reset && this.spentLanding) {
                this.postJumpUntil = this.seconds + 5;
            }

            if (old && !jumpLink && old.clock !== null && throughEnding(old.action, this.command, old.clock)
                && !gap && (action || neutral)) {
                this.completed = old;
            } else if (old && !jumpLink) {
                this.replyExchanges = 0;
            }

            if (old && jumpLink) {
                old.entered = frame;
                old.clock = rate === null ? null : 0;
            } else {
                this.current = action
                    ? {
                            action, phase, entered: frame,
                            clock: this.lastFrame < 0 || gap || rate === null ? null : 0,
                            blocked: false, hit: false, recoil: false, retreated: false,
                        }
                    : null;
            }

            this.command = name;
        } else if (this.current && this.current.clock !== null) {
            if (rate === null || gap) {
                this.current.clock = null;
            } else {
                this.current.clock += rate;
            }
        }

        const active = this.current;

        if (reset || (!neutral && name !== 'BackStep_Ed')) {
            this.planned = undefined;
            this.approachUntil = 0;

            if (reset || (name !== 'Turn' && name !== 'QuickTurn' && name !== 'NoGuardWait')) {
                this.flank = undefined;
            }
        }

        this.phase = active?.phase ?? phase;
        this.neutral = neutral ? this.neutral + dt : 0;

        if (!active) {
            return;
        }

        if (range <= 2.5) {
            active.retreated = false;
        } else if (movingAway && !gap && this.previous === active && this.previousRange <= 2.5) {
            active.retreated = true;
        }

        this.previousRange = range;

        if (active.clock === null || (active.action.id === 'jump' && name !== 'JumpAttack')) {
            return;
        }

        for (const beat of active.action.beats) {
            const age = active.clock - beat.offset;

            for (const [start, end] of beat.contact.active) {
                if (age >= start && age <= end) {
                    this.beat = beat.id;

                    return;
                }
            }
        }
    }

    // A repeated same-name request may be a restart OR a redundant ask. Do not invent a new cue clock.
    /**
     * Invalidate an ambiguous clock after a competing request.
     *
     * @param frame - Request frame.
     * @param name - Requested body command.
     * @param result - Native decision.
     */
    request(frame: number, name: string, result: AnimationResult) {
        if (!this.current || result === 'cancelled' || frame <= this.current.entered) {
            return;
        }

        if (name === this.command || result === 'changed') {
            this.current.clock = null;
            this.beat = null;
        }
    }

    /**
     * Attribute a guard or hit to a measured staff window.
     *
     * @param frame - Native contact frame.
     * @param outcome - Native result.
     * @returns Matched beat identifier.
     */
    contact(frame: number, outcome: GuardReaction | 'hit' | null) {
        const current = frame === this.frame;

        if (this.closed || (!current && frame !== this.lastFrame)) {
            return null;
        }

        const string = current ? this.current : this.previous;
        const beat = current ? this.beat : this.lastBeat;

        if (!string || !beat) {
            return null;
        }

        if (outcome === 'hit') {
            string.hit = true;
        } else {
            string.blocked = true;

            if (outcome !== 'held') {
                string.recoil = true;
            }
        }

        // No mutation of command, clock or native playback on damage or guard.
        return beat;
    }

    /** Stop accepting commands and release the current string. */
    clear() {
        this.closed = true;
        this.transforming = false;
        this.reserved = undefined;
        this.deferred = 0;
        this.current = null;
        this.previous = null;
        this.completed = null;
        this.beat = null;
        this.lastBeat = null;
    }
}
