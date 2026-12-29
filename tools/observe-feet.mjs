// Load once with Longshot mod eval. Drain in order; stop with footwork.off().
import actors from 'longshot/actors';
import game from 'longshot/game';
import { ray } from 'longshot/world';

const rad = Math.PI / 180;

/**
 * Copy a game vector into a trace.
 *
 * @param {import('longshot').Vec3} point - Position in metres.
 * @returns {number[]} XYZ triple.
 */
const xyz = (point) => [point.x, point.y, point.z];

/**
 * Apply parent-local Ry(yaw) Rx(-pitch) Rz(roll) in place.
 *
 * @param {number[]} p - XYZ triple.
 * @param {Pick<import('longshot').BoneState, 'rotation' | 'translation' | 'scale'>} joint - Local transform.
 * @param {boolean} direction - Exclude scale and translation for orientation axes.
 * @returns {number[]} Transformed vector.
 */
function transform(p, joint, direction) {
    const { rotation, scale, translation } = joint;
    const yaw = rotation.yaw * rad;
    const pitch = rotation.pitch * rad;
    const roll = rotation.roll * rad;
    const a = direction ? p[0] : p[0] * scale.x;
    const b = direction ? p[1] : p[1] * scale.y;
    const c = direction ? p[2] : p[2] * scale.z;
    const x = a * Math.cos(roll) - b * Math.sin(roll);
    const y = a * Math.sin(roll) + b * Math.cos(roll);
    const z = c * Math.cos(pitch) - y * Math.sin(pitch);

    p[0] = x * Math.cos(yaw) + z * Math.sin(yaw) + (direction ? 0 : translation.x);
    p[1] = y * Math.cos(pitch) + c * Math.sin(pitch) + (direction ? 0 : translation.y);
    p[2] = z * Math.cos(yaw) - x * Math.sin(yaw) + (direction ? 0 : translation.z);

    return p;
}

/**
 * Resolve an animated joint through the model and actor transforms.
 *
 * @param {import('longshot').ActorInfo} actor - Live boss.
 * @param {ReadonlyArray<import('longshot').BoneState>} bones - Parent-local skeleton.
 * @param {import('longshot').BoneState} joint - Joint to locate.
 * @returns {number[]} World XYZ in metres.
 */
function place(actor, bones, joint) {
    const p = xyz(joint.translation);

    for (let i = joint.parent; i >= 0; i = bones[i].parent) {
        transform(p, bones[i], false);
    }

    return transform(p, { rotation: actor.rotation, scale: actor.scale, translation: actor.position }, false);
}

/**
 * Find head orientation independent of the actor's turn.
 *
 * @param {ReadonlyArray<import('longshot').BoneState>} bones - Evaluated skeleton.
 * @param {import('longshot').BoneState} head - Head joint.
 * @returns {number[]} Flattened rotation matrix.
 */
function axes(bones, head) {
    const basis = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

    for (let i = head.index; i >= 0; i = bones[i].parent) {
        for (const axis of basis) {
            transform(axis, bones[i], true);
        }
    }

    return basis.flat();
}

/**
 * Extract the shortest rotation between two poses from their relative trace.
 *
 * @param {number[]} before - Previous basis.
 * @param {number[]} after - Current basis.
 * @returns {number} Angle in degrees.
 */
function delta(before, after) {
    let trace = 0;

    for (let i = 0; i < 9; ++i) {
        trace += before[i] * after[i];
    }

    return Math.acos(Math.min(1, Math.max(-1, (trace - 1) / 2))) / rad;
}

const terrain = { ground: true, objects: false, characters: false, water: false, player: false };
let rayFailures = 0;
let overflow = false;

/* Frozen-hold inference: the longshot API exposes actors.freeze (set-only) with no
   getter, so `frozen` latches from a static stretch (poseDelta~0, root unchanged,
   onGround) over FROZEN_K frames. Mirrored offline by tools/loss_hold.py. */
const FROZEN_K = 30;
const FROZEN_EPS = 1e-3;
const frozenHist = [];

/**
 * Write only into the requesting frame's joint record, never the latest frame.
 *
 * @param {{groundY?: number, toeGroundY?: number}} foot - Original sample.
 * @param {number[]} point - Joint position.
 * @param {'groundY' | 'toeGroundY'} key - Output height field.
 */
async function ground(foot, point, key) {
    const [x, y, z] = point;
    let hit;

    try {
        hit = await ray({ x, y: y + 2, z }, { x, y: y - 16, z }, terrain);
    } catch {
        ++rayFailures;

        return;
    }

    if (hit?.hit && hit.kind === 'ground' && !hit.inside && hit.normal?.y > 0) {
        foot[key] = hit.position.y;
    }
}

/**
 * Sample the visible rig, not the carrier's collision skeleton.
 *
 * @param {import('longshot').ActorInfo} actor - Live boss.
 * @param {ReadonlyArray<import('longshot').BoneState>} bones - Evaluated skeleton.
 * @param {string} prefix - Left or right rig prefix.
 * @returns {{ankle: number[], toe: number[], groundY?: number, toeGroundY?: number} | null} Joint sample.
 */
function side(actor, bones, prefix) {
    const footJoint = bones.find((j) => j.name === `${prefix}_Foot`);
    const toeJoint = bones.find((j) => j.name === `${prefix}_Toe0`);

    if (!footJoint || !toeJoint) {
        return null;
    }

    const ankle = place(actor, bones, footJoint);
    const toe = place(actor, bones, toeJoint);
    const foot = { ankle, toe };

    void ground(foot, ankle, 'groundY');
    void ground(foot, toe, 'toeGroundY');

    return foot;
}

if (globalThis.footwork) {
    throw new Error('Stop the running observer with footwork.off() first');
}

const samples = [];
let previous;
let sec = 0;
const hook = game.update.on(({ dt }) => {
    sec += dt;
    const actor = actors.list({ file: 'Enemy_M2611da7a_MargitFight', limit: 1 })[0];
    const { frame } = game.state();

    if (!actor) {
        return;
    }

    if (samples.length === 600) {
        overflow = true;
        hook.off();

        return;
    }

    const bones = actors.pose(actor.actor);

    if (!bones?.length || !actor.position || !actor.rotation || !actor.scale || actor.onGround === null) {
        samples.push({ actor: null, frame, sec });

        return;
    }

    const head = bones.find((j) => j.name === 'Head');
    const basis = head && axes(bones, head);
    const continuous = basis && previous?.basis && previous.frame === frame - 1 && previous.key === actor.key;
    const slot = actors.animation(actor.actor)?.[0]?.name ?? null;
    const marker = bones.find((j) => j.name === 'L_Spear')?.translation;
    const id = marker?.y * 10_000;
    const timed = id >= 2_999.99 && id < 3_040 && Math.abs(id - Math.round(id)) < 0.01;
    const poseDelta = continuous ? delta(previous.basis, basis) : null;

    frozenHist.push([poseDelta, actor.position.x, actor.position.z, actor.onGround === true]);

    if (frozenHist.length > FROZEN_K) {
        frozenHist.shift();
    }

    const first = frozenHist[0];
    const frozen = frozenHist.length === FROZEN_K
        && frozenHist.every((h) => h[0] !== null && h[0] < FROZEN_EPS
            && Math.abs(h[1] - first[1]) < FROZEN_EPS && Math.abs(h[2] - first[2]) < FROZEN_EPS && h[3]);

    samples.push({
        actor: actor.key, frame, sec, action: slot, move: timed ? Math.round(id) : null,
        clock: timed ? marker.x * 1_000 : null, onGround: actor.onGround, life: actor.life,
        root: xyz(actor.position), yaw: actor.rotation.yaw * rad, head: head ? place(actor, bones, head) : null,
        poseDelta, frozen,
        left: side(actor, bones, 'L'), right: side(actor, bones, 'R'),
    });
    previous = { frame, key: actor.key, basis };
});

globalThis.footwork = {
    /**
     * Drain a bounded batch in frame order.
     *
     * @returns {object[]} Completed samples.
     */
    drain() {
        // Ray promises settle up to four frames after the sampled pose.
        const ready = game.state().frame - 5;
        let n = 0;

        while (n < 24 && samples[n]?.frame <= ready) {
            ++n;
        }

        return samples.splice(0, n);
    },
    /**
     * Undrained sample count, so a drain policy can keep the buffer below the cap.
     *
     * @returns {number} Samples collected but not yet drained.
     */
    pending() {
        return samples.length;
    },
    /**
     * Remove the update listener and report any undrained tail.
     *
     * @returns {{pending: number, rayFailures: number, overflow: boolean}} Collection status.
     */
    off() {
        if (!overflow) {
            hook.off();
        }

        delete globalThis.footwork;

        return { pending: samples.length, rayFailures, overflow };
    },
};
export default game.state().frame;
