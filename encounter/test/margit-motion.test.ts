import type { Tests } from 'longshot/testing';
import { bodyRules, Locomotion, motionPlan, rootAt } from '../src/margit-motion.ts';

const origin = { x: -90, y: 146, z: 74 };
const target = { x: -90, y: 146, z: 77 };

export default {
    /**
     * The donor's turn used to loop at a frozen yaw until evasion snapped him around.
     *
     * @param _ - Test world.
     * @param a - Runner assertions.
     */
    'motion: turn eases through the yaw wrap without steering an attack': (_, a) => {
        const motion = new Locomotion();
        const left = { ...origin, x: -93, z: 71 };
        const first = motion.turn(175, origin, left, 'QuickTurn', 1 / 60)!;
        let yaw = first;

        // The mark at -135° is only 50° past the starting yaw, not a full reversal.
        for (let i = 0; i < 41; i++) {
            const next = motion.turn(yaw, origin, left, 'QuickTurn', 1 / 30)!;

            a.ok(next >= yaw && next <= 225 && next - yaw < 10);
            yaw = next;
        }

        a.equal(first, 175);
        a.equal(yaw, 225);
        a.equal(motion.turn(yaw, origin, target, 'WeaponAttack', 1 / 60), undefined);
    },
    /**
     * ActorInfo can report an earlier heading while the previous turns are still in flight.
     *
     * @param _ - Test world.
     * @param a - Runner assertions.
     */
    'motion: delayed heading feedback cannot produce a stuttering pivot': (_, a) => {
        const motion = new Locomotion();
        const left = { ...origin, x: -93, z: 71 };
        const history = [0, 0, 0];
        let previous = 0;

        for (let i = 0; i <= 40; i++) {
            const next = motion.turn(history[i], origin, left, 'QuickTurn', 1 / 30)!;

            a.ok(next <= previous && previous - next < 10);
            history.push(next);
            previous = next;
        }

        a.equal(previous, -180);
    },
    /**
     * Never carry an old correction across a refused lane or a command change.
     *
     * @param _ - Test world.
     * @param a - Runner assertions.
     */
    'motion: pursuit accelerates within its probed line and stops on loss of support': (_, a) => {
        const motion = new Locomotion();
        const goal = { ...origin, z: 74.1 };
        const first = motion.ease(origin, goal, 1 / 60)!;
        const second = motion.ease(origin, goal, 1 / 60)!;

        a.ok(first.z > 74 && first.z < second.z && second.z <= goal.z);
        a.equal(motion.ease(origin, undefined, 1 / 60), undefined);
        motion.stop();
        a.equal(motion.ease(origin, goal, 1 / 60)!.z, first.z);
    },
    /**
     * A wrong weapon reach puts the root past the target at impact.
     *
     * @param _ - Test world.
     * @param a - Runner assertions.
     */
    'motion: the leaping cane lands at its own tip offset facing east': (_, a) => {
        const mark = { ...origin, x: -83 };
        const move = motionPlan(3_029, 28, origin, mark, 90);

        a.ok(rootAt(move, 40, 146).y > origin.y + 2.5);
        const landing = rootAt(move, 55, 146);

        a.ok(Math.abs(landing.x - (mark.x - 3.29)) < 0.001);
        a.ok(Math.abs(landing.z - (74 - 0.004)) < 0.001);
        a.equal(landing.y, 146);
    },
    /**
     * A late clock must not request a multi-metre teleport on its first supported step.
     *
     * @param _ - Test world.
     * @param a - Runner assertions.
     */
    'motion: the first decoded throw sample at nine still permits a grounded retreat': (_, a) => {
        const move = motionPlan(3_017, 9, origin, target, 0);
        let previous = origin.z;

        for (let frame = 9; frame <= 18; frame++) {
            const point = rootAt(move, frame, 146);

            a.ok(point.z <= previous && previous - point.z < 0.6);
            previous = point.z;
        }

        a.ok(previous < origin.z - 2.7);
        const late = motionPlan(3_017, 16, origin, target, 0);

        a.ok(origin.z - rootAt(late, 17, 146).z < 0.6);
        a.ok(origin.z - rootAt(late, 18, 146).z < 1);
    },
    /**
     * Keep the post-cut step on the probed floor and the committed line.
     *
     * @param _ - Test world.
     * @param a - Runner assertions.
     */
    'motion: the knife retreats along the takeoff heading, not the changing target': (_, a) => {
        const move = motionPlan(3_009, 28, origin, target, 90);
        const end = rootAt(move, 46, 146.5);

        a.equal(end.y, 146.5);
        a.equal(end.x, origin.x - 3);
        a.equal(end.z, origin.z);
    },
    /**
     * The hammer must stop travelling before damage, even if the last descent frame was missed.
     *
     * @param _ - Test world.
     * @param a - Runner assertions.
     */
    'motion: hammer accelerates into the arc and settles on the frozen mark': (_, a) => {
        for (const [action, takeoff, landing, impact] of [[3_026, 85, 128, 129], [3_027, 15, 55, 58]]) {
            const mark = { ...target, x: origin.x + 0.3, z: 80 };
            const body = { ...origin };
            const move = motionPlan(action, 12, body, mark, 0);

            mark.x += 4;
            mark.z += 6;
            const launch = rootAt(move, takeoff + 1, 146);
            const apex = rootAt(move, action === 3_026 ? 111 : 36, 146);

            Object.assign(body, apex);
            const drop = rootAt(move, landing - 6, 146);
            const end = rootAt(move, landing, 146);

            a.ok(launch.z > origin.z && launch.z - origin.z < 0.04);
            a.ok(apex.y > origin.y + (action === 3_026 ? 5 : 6) && apex.z > origin.z + 1);
            a.ok(drop.y > end.y + 0.75 && drop.y - end.y > launch.y - origin.y);
            a.ok(drop.z < end.z && end.z - drop.z < 0.2);
            a.equal(end.y, origin.y);
            a.equal(rootAt(move, impact + 2, 146).y, origin.y);
            a.ok(Math.abs(end.x - (origin.x + 0.3 + 0.95)) < 0.001);
            a.ok(Math.abs(end.z - (80 - 3.9)) < 0.001);
        }
    },
    /**
     * Changes to a stride, reaction or early-lock blade must not affect another actor or the attack clock.
     *
     * @param _ - Test world.
     * @param a - Runner assertions.
     */
    'motion: native crossfades preserve speed and expire the previous attack offer': (_, a) => {
        const openers = ['WeaponAttackChance', 'WeaponAttack', 'WeaponTripleAttackChance', 'WeaponTripleAttack'];
        const armed = bodyRules('1.2', openers, { command: 'Z_MargitKnife3038', lock: 5 });
        const native = bodyRules('1.2', openers);

        a.ok(armed.length <= 16 && native.length <= 16);
        a.ok(armed.every((r) => r.key === '1.2' && r.slot === 0 && (!r.replace || r.rate === undefined)));
        a.ok(native.every((r) => !r.replace && !r.cancel));
        a.ok(armed.some((r) => r.replace === 'Z_MargitKnife3038' && r.blend! > 0 && r.blend! < 5));

        /**
         * Read the transition applied to a specific incoming play.
         *
         * @param name - Native animation command.
         * @returns Cross-fade duration in game frames.
         */
        const blend = (name: string) => native.find((r) => r.name === name)!.blend!;

        a.ok(blend('Walk') >= blend('Run') && blend('Run') > 1);
        a.ok(blend('GuardShock') > 1 && blend('BigDamageBack') > 1);
    },
} satisfies Tests;
