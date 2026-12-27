/* Evidence: GATE2-COMBAT-FEASIBILITY.md, MOVESET-READINESS.md, SPECTRAL-WEAPONS.md.
   Adult staff damage: observed in field duels, in quarter-hearts before overkill clamping.
   Spectral damage, recovery, KB classes and geometry remain provisional. No damage writes.
   null = unmeasured. A native frame pair is NOT a scripted hit, immunity or a selection edge. */
type Pair = readonly [number, number];
type Gate = 'passed' | 'unknown' | 'failed';
type Gates = Readonly<Record<'source' | 'motion' | 'contact' | 'interrupt' | 'adult' | 'production', Gate>>;
const pending = {
    source: 'passed', motion: 'unknown', contact: 'unknown', interrupt: 'unknown',
    adult: 'unknown', production: 'unknown',
} as const satisfies Gates;
const mounted = { ...pending, motion: 'passed', contact: 'passed' } as const;
const contact = { ...pending, contact: 'passed' } as const;
// Evidence only. 3004 passed by handing off to 3020 without a hit of its own.
const verifiedContact = new Set([
    3_003, 3_004, 3_009, 3_010, 3_013, 3_014, 3_015, 3_017, 3_026, 3_027,
    3_030, 3_031, 3_032, 3_033, 3_034, 3_035, 3_038, 3_039,
]);

type Evidence = { readonly gates: Gates };

/**
 * Distinguish measured acceptance from a move installed for live validation.
 *
 * @param action - Per-move evidence.
 * @returns Whether all validation gates passed.
 */
function qualified(action: Evidence) {
    return Object.values(action.gates).every((value) => value === 'passed');
}

const staff = {
    control: 'native', entry: 'opener', phases: [1, 2], root: 'actor', edges: [], gates: mounted,
    build: 'e0f3ccfa', bank: '8ccbd617bda8888a46a581565e960c26bf14e84c87278fa117d2d7261015926e',
    evidence: 'GATE2-COMBAT-FEASIBILITY.md', interruption: 'native replacement', trackingLock: null,
    sensors: [
        { name: 'Punch_R', joint: 'Weapon_R', boxCenter: [0.018, 0, -0.05], halfExtents: [0.7, 0.68, 2.25] },
        { name: 'Punch_Upper_R', joint: 'Arm_2_R', boxCenter: [0.31, 0, 0], halfExtents: [0.68, 0.61, 0.57] },
    ],
    acceptedSensor: null, attackParam: null, measuredSweep: null, slopeLimit: null,
} as const;

type Target = {
    readonly targetQ: number; readonly knockback: 'L' | 'M' | 'H'; readonly recovery30: number | null;
    readonly responses: string; readonly adultMarginU: number | null; readonly measuredQ: number | null;
};

/**
 * Record intended damage separately from adult field observations.
 *
 * @param q - Quarter-hearts.
 * @param knockback - Reaction class.
 * @param recovery30 - Terminal recovery in design frames.
 * @param responses - Candidate counters.
 * @param measuredQ - Observed adult damage on the earlier field build, before the balance change.
 * @returns Damage and defense targets.
 */
function tuning(q: number, knockback: 'L' | 'M' | 'H', recovery30: number | null, responses: string,
    measuredQ: number) {
    return { targetQ: q, knockback, recovery30, responses, adultMarginU: null, measuredQ } as const;
}

/**
 * Link a retained staff attack to its source and native collision window.
 *
 * @param id - Beat identifier.
 * @param tae - Event bank action ID.
 * @param hkx - Source motion path.
 * @param source30 - Start, reference and end samples.
 * @param leaf - Native animation leaf.
 * @param length - Leaf duration.
 * @param offset - Start within the string.
 * @param eventNode - Native collision event node.
 * @param active - Contact windows.
 * @param pose - Reference pose.
 * @param cue - Visual tell.
 * @param target - Defense targets.
 * @returns Native contact and source timing.
 */
function strike(id: string, tae: number, hkx: string, source30: readonly [number, number, number],
    leaf: string, length: number, offset: number, eventNode: number, active: ReadonlyArray<Pair>,
    pose: number, cue: string, target: Target) {
    return {
        id, tae, hkx, source30, leaf, length, offset, cue, target,
        contact: { kind: 'melee', eventNode, clock: 'leafFrame', active, pose },
    } as const;
}

// Search bands only. These intentionally cannot certify a lane, an escape or a safe redirect.
const staffActions = [
    {
        ...staff, id: 'single', requests: ['WeaponAttack', 'WeaponAttackChance'],
        geometry: { range: [0, 4.1], angle: 65, height: 0.75, exit: 2 },
        chanceEnd: ['Attack_Ed', 56], beats: [
            strike('A4', 2_003_001, 'div00/a002_003001', [45, 47.25, 49], 'Attack', 48, 0, 1, [[35, 42]], 39,
                'low diagonal', tuning(6, 'M', 22, 'held guard/repel; backflip', 4)),
        ],
    },
    {
        ...staff, id: 'triple', requests: ['WeaponTripleAttack', 'WeaponTripleAttackChance'],
        geometry: { range: [0, 4.1], angle: 65, height: 0.75, exit: 3 },
        chanceEnd: ['Attack_3_Ed', 57], beats: [
            strike('B1', 2_003_019, 'div01/a002_003019', [28, 29.75, 32], 'Attack_1', 46, 0, 49, [[35, 42]], 39,
                'folded entry sweep', tuning(6, 'M', null, 'held guard; move away before B2', 4)),
            strike('B2', 2_003_011, 'div01/a002_003011', [21, 23.25, 25], 'Attack_2', 96, 46, 2, [[31, 42]], 36,
                'rising return', tuning(6, 'M', null, 'guard the return, then evade the drop', 4)),
            strike('E1', 2_003_020, 'div01/a002_003020', [39, 40.5, 41], 'Attack_3', 55, 142, 16, [[44, 46], [46, 50]], 48,
                'vertical drop', tuning(12, 'M', 29, 'breaks guard; sidehop after commitment', 8)),
        ],
    },
    {
        ...staff, id: 'jump', requests: ['JumpAttack_St', 'JumpAttack_Lp', 'JumpAttack'],
        geometry: { range: [4.1, 10], angle: 35, height: 0.75, exit: 3 },
        startup: ['Attack_Jump_St', 25], loop: ['Attack_Jump_Fa', 36], end: ['Attack_Jump_Ed', 55], beats: [
            strike('J1', 2_003_013, 'div00/a000_003007', [56, 56.5, 61], 'Attack_Jump', 24, 0, 0, [[0, 6]], 3,
                'traveling landing', tuning(12, 'H', 39, 'breaks guard; sidehop, retreat, interrupt', 8)),
        ],
    },
] as const;

type StaffAction = typeof staffActions[number];

type Armament = 'Dagger' | 'Sword' | 'Hammer' | 'Staff';
type SpectralAction = {
    action: number;
    command: string;
    weapon: Armament;
    minimumPhase: number;
    range: Pair;
    angle: number;
    room: number;
    lock: number;
    recover: number;
    end: number;
    visible: ReadonlyArray<Pair>;
    releases: ReadonlyArray<number>;
    pulses: ReadonlyArray<Pair>;
    gates: Gates;
};

// Type 0 / 78: movement may resume here, before the clock joint reaches the clip's last sample.
const recovery: Record<number, number> = {
    3_000: 72, 3_001: 88, 3_002: 150, 3_003: 62, 3_004: 170, 3_005: 79, 3_006: 84, 3_007: 91,
    3_008: 120, 3_009: 105, 3_010: 110, 3_011: 69, 3_012: 116, 3_013: 112, 3_014: 73, 3_015: 109,
    3_016: 67, 3_017: 71, 3_018: 106, 3_019: 113, 3_020: 93, 3_021: 154, 3_022: 136, 3_023: 120,
    3_024: 57, 3_025: 84, 3_026: 173, 3_027: 103, 3_029: 148, 3_030: 77, 3_031: 96, 3_032: 77,
    3_033: 89, 3_034: 126, 3_035: 143, 3_038: 62, 3_039: 66,
};

/**
 * Describe the private command in source frames, not native update counts.
 *
 * @param action - Source action suffix.
 * @param weapon - Held model and cooldown group.
 * @param range - Neutral opener band, in metres.
 * @param angle - Maximum heading error in degrees.
 * @param room - Minimum space for movement and escape.
 * @param lock - Source frame that commits heading or aim.
 * @param end - Terminal sample of the private clip.
 * @param visible - Grip visibility intervals.
 * @param releases - Source samples at which the dagger leaves the hand.
 * @param pulses - Source-frame follow-up cues or, for 3035, the two sword bursts.
 * @returns A dispatch record with separate live validation status.
 */
function move(action: number, weapon: Armament, range: Pair, angle: number, room: number,
    lock: number, end: number, visible: Array<Pair>, releases: Array<number> = [],
    pulses: Array<Pair> = []): SpectralAction {
    const stem = weapon === 'Dagger' ? 'Knife' : weapon;
    const blade = action === 3_034 ? 'Spin3034' : stem + action;
    const suffix = action === 3_017 ? 'Throw' : blade;

    return {
        action, weapon, range, angle, room, lock, recover: recovery[action], end, visible, releases, pulses,
        command: `Z_Margit${suffix}`, minimumPhase: weapon === 'Dagger' || weapon === 'Staff' ? 1 : 2,
        gates: verifiedContact.has(action) ? contact : pending,
    };
}

/* 3004 only cues 3020. 3035 keeps two burst windows; its tail is handled by native melee. */
const pulses3004: Array<Pair> = [
    [0, 19], [41, 44], [47, 50], [54, 57], [59, 62], [66, 69], [72, 75], [78, 81], [84, 87],
    [90, 93], [95, 98], [101, 104], [107, 110], [113, 116], [119, 122], [125, 128], [131, 134],
    [138, 141], [144, 147], [152, 155],
];
const pulses3035: Array<Pair> = [[15, 18], [69, 72]];

// SPECTRAL-WEAPONS.md: native events own melee, never the masks or the selector.
const spectral = [
    move(3_030, 'Sword', [1.8, 3.3], 55, 3, 14, 93, [[9, 57]]),
    move(3_014, 'Dagger', [0.7, 2.6], 50, 3, 20, 97, [[12, 61]]),
    move(3_027, 'Hammer', [2.2, 7.5], 35, 5, 10, 128, [[9, 87]]),
    move(3_017, 'Dagger', [3, 24], 30, 5, 18, 95, [[11, 23], [37, 53]], [23, 53]),
    move(3_026, 'Hammer', [1.65, 7.5], 50, 4, 65, 199, [[20, 149]]),
    move(3_003, 'Dagger', [1.2, 2.8], 45, 3, 14, 93, [[6, 56]]),
    move(3_009, 'Dagger', [1.8, 3.5], 35, 6, 16, 107, [[12, 70]], [70]),
    move(3_038, 'Dagger', [1.4, 2.6], 40, 3, 5, 84, [[0, 56]]),
    move(3_039, 'Dagger', [1.4, 2.6], 40, 3, 5, 89, [[0, 52]]),
    move(3_032, 'Sword', [2, 3.4], 40, 3, 19, 102, [[6, 57]]),
    move(3_033, 'Sword', [2, 3.6], 40, 4, 10, 110, [[0, 29]]),
    move(3_034, 'Sword', [2.5, 4.1], 50, 7, 29, 145, [[11, 114]]),
    move(3_010, 'Hammer', [1.5, 3.7], 55, 4, 34, 126, [[14, 92]]),
    // 3013 raises the left knee while the right foot stays planted.
    move(3_013, 'Hammer', [2.2, 4.2], 35, 4, 41, 132, [[14, 75]]),
    move(3_031, 'Sword', [1.2, 3.8], 50, 4, 19, 109, [[5, 78]]),
    // The cane is already skinned on the actor. These commands share the private clip clock, not a prop.
    move(3_029, 'Staff', [3.29, 10], 35, 5, 12, 182, []),
    move(3_008, 'Staff', [1.7, 3.5], 35, 3, 33, 133, []),
    move(3_021, 'Staff', [2.1, 4.5], 45, 4, 66, 190, []),
    move(3_022, 'Staff', [3, 8], 35, 4, 6, 165, []),
    move(3_000, 'Staff', [2.4, 3.9], 55, 3, 23, 84, []),
    move(3_006, 'Staff', [2.6, 4.1], 55, 3, 31, 105, []),
    // Alternate entries and complete strings (the native triple uses only the first half of 3019).
    move(3_001, 'Staff', [1.4, 3.6], 50, 3, 33, 100, []),
    move(3_005, 'Staff', [1.8, 4.4], 50, 3, 23, 97, []),
    move(3_007, 'Staff', [1.8, 4.4], 50, 3, 31, 105, []),
    move(3_011, 'Staff', [1.5, 3.9], 45, 3, 11, 85, []),
    move(3_012, 'Staff', [1.8, 4.2], 45, 3, 42, 125, []),
    move(3_016, 'Staff', [1.4, 3.9], 50, 3, 13, 80, []),
    move(3_018, 'Staff', [1.8, 4.1], 55, 4, 16, 110, []),
    move(3_019, 'Staff', [1.8, 4.1], 55, 4, 16, 139, []),
    move(3_020, 'Staff', [2, 4.5], 45, 4, 25, 100, []),
    move(3_023, 'Staff', [1.7, 3.5], 35, 3, 33, 133, []),
    move(3_024, 'Staff', [0.7, 2.8], 180, 2, 13, 95, []),
    move(3_025, 'Staff', [1.1, 3.6], 50, 3, 14, 92, []),
    // 3002's follow-up cues are not hits. Native melee owns its only contact.
    move(3_002, 'Staff', [1.8, 4.4], 55, 4, 82, 161, []),
    move(3_004, 'Dagger', [1.8, 4.2], 55, 4, 93, 181, [[0, 19]], [], pulses3004),
    move(3_015, 'Dagger', [1.8, 4.2], 40, 3, 42, 118, [[0, 15]]),
    /* 3035: 850/950 fire in the installed TAE (f15-18, f69-72) but are UNRESOLVED in 1.10;
       they are the only 2 of 76 judges failing the +2M join. REF-grade timing, never treat as absent. */
    move(3_035, 'Sword', [1.3, 3.3], 55, 4, 86, 184, [[48, 140]], [], pulses3035),
] as const;

export { qualified, spectral, staffActions };
export type { Armament, SpectralAction, StaffAction };
