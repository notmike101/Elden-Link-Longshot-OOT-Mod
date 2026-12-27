import actors from 'longshot/actors';
import { world } from 'longshot/gfx';
import type { model } from 'longshot/gfx';
import log from 'longshot/log';
import { ray } from 'longshot/world';

import { bearing, distance, margitCenter, margitRadius, margitReserve } from './duel.ts';
import type { Duel, Point } from './duel.ts';

type Mesh = Awaited<ReturnType<typeof model>>;
type Flight = { origin: Point; direction: Point; offset: Point; travel: number; limit: number };
const daggerType = 'Obj_M2611da7a_MargitDagger';
const speed = 22;
// The release is measured from the raised hand, not the 24 m opener's root.
const reach = 30;

// The grip-local +X blade curves toward +Z. Brighten the cutting edge, then split the fading wake.
const tip = { length: 1.13, side: 0.25 };
const wisps = [
    { length: 0.21, side: 0.09, lift: 0, width: 16, color: '#ffae3736' },
    { length: 0.23, side: 0.12, lift: 0, width: 4, color: '#fffbeaee' },
    { length: 0.52, side: 0.17, lift: 0, width: 9, color: '#ffb73f66' },
    { length: 0.95, side: 0.17, lift: 0, width: 2, color: '#fff3bfc8' },
    { length: 1.21, side: -0.04, lift: -0.06, width: 3, color: '#ffbb445c' },
    { length: 1.57, side: 0.27, lift: 0.11, width: 1.5, color: '#ffe3788a' },
    { length: 1.95, side: 0.08, lift: 0.19, width: 1, color: '#ffcb5559' },
];

/** The standalone carrier owns collision and guard resolution. It needs no native shooter. */
class DaggerFlight {
    readonly marker: number;
    launched = false;
    private readonly run: Duel;
    private readonly owner: string;
    private readonly serial: number;
    private readonly mesh: Mesh;
    private key?: string;
    private closed = false;
    private age = 0;
    private flight?: Flight;
    private shape?: ReturnType<typeof world.model>;
    private readonly trail: Array<ReturnType<typeof world.line>> = [];

    /**
     * Request the collider above the spherical reserve query until the spawn receipt arrives.
     *
     * @param run - Owning attempt.
     * @param owner - Boss that drew the weapon.
     * @param serial - Confirmed attack instance.
     * @param marker - Release sample within that attack.
     * @param mesh - Grip-local model shared with the hand.
     */
    constructor(run: Duel, owner: string, serial: number, marker: number, mesh: Mesh) {
        this.run = run;
        this.owner = owner;
        this.serial = serial;
        this.marker = marker;
        this.mesh = mesh;
        void this.prepare();
    }

    /** Register the exact spawn receipt before allowing movement into the reserve. */
    private async prepare() {
        try {
            // Host services/frame.rs delivers game.update before actors.spawn settles.
            const position = { ...margitCenter, y: margitCenter.y + margitReserve + 12 };
            const key = await actors.spawn({ type: daggerType, position });

            if (!key) {
                this.closed = true;

                return;
            }

            if (this.closed || this.run.stage !== 'Active') {
                actors.remove(key);

                return;
            }

            this.key = key;
            this.run.shotKeys.add(key);
            const actor = actors.list({ key }).at(0)?.actor;

            if (!actor || !actors.setVisible(actor, false)) {
                this.clear();
            }
        } catch (error) {
            log.warn('Dagger staging failed', String(error));
            this.clear();
        }
    }

    /**
     * Require a live, released receipt and reject any different native owner.
     * ActorSpawn cannot set a parent, so a standalone carrier may own itself or report no parent.
     *
     * @param source - Reported collider.
     * @param owner - Reported native owner.
     * @param serial - Current controller's confirmed attack instance.
     * @returns Whether the contact belongs to this exact throw.
     */
    matches(source: string | null, owner: string | null, serial: number) {
        return !this.closed && this.run.stage === 'Active' && this.flight !== undefined && this.serial === serial
            && source === this.key && (owner === this.owner || owner === source || owner === null);
    }

    /**
     * Commit one release at the grip and freeze its aim before the asynchronous world query.
     *
     * @param origin - Evaluated hand position at the marker.
     * @param target - Live position sampled at this blade's release.
     */
    launch(origin: Point, target: Point) {
        if (this.launched) {
            return;
        }

        if (!this.key || this.closed || distance(origin, margitCenter) >= margitRadius) {
            this.clear();

            return;
        }

        this.launched = true;
        this.age = 0;
        void this.fly(this.key, origin, target);
    }

    /**
     * Limit travel by the first native obstruction. The physical projectile still collides in flight.
     *
     * @param key - This shot's registered spawn receipt.
     * @param origin - Release point.
     * @param target - Fixed target at ground height.
     */
    private async fly(key: string, origin: Point, target: Point) {
        try {
            const x = target.x - origin.x;
            const y = target.y + 0.95 - origin.y;
            const z = target.z - origin.z;
            const length = Math.hypot(x, y, z);

            if (length < 0.5 || length > reach) {
                this.clear();

                return;
            }

            const end = { x: origin.x + reach * x / length, y: origin.y + reach * y / length, z: origin.z + reach * z / length };
            const yaw = bearing(origin, target);
            const hit = await ray(origin, end, { ground: true, objects: true, water: true, characters: false, ignore: this.owner });

            if (this.closed || this.run.stage !== 'Active') {
                this.clear();

                return;
            }

            const actor = actors.list({ key }).at(0)?.actor;

            if (!hit || hit.inside || (hit.hit && hit.distance < 0.5) || !actor || this.age > 0.15) {
                this.clear();

                return;
            }

            const limit = hit.hit ? hit.distance - 0.25 : reach;
            const direction = { x: x / length, y: y / length, z: z / length };
            const pitch = Math.asin(direction.y) * 180 / Math.PI;
            const angle = yaw * Math.PI / 180;
            const offset = {
                x: tip.length * direction.x - tip.side * Math.cos(angle),
                y: tip.length * direction.y,
                z: tip.length * direction.z + tip.side * Math.sin(angle),
            };

            if (!actors.setPosition(actor, origin)) {
                this.clear();

                return;
            }

            this.flight = { origin, direction, offset, travel: 0, limit };
            log.info('Margit dagger release', key, this.marker, 'distance', length, 'limit', limit);
            this.shape = world.model(this.mesh, origin, { yaw: yaw - 90, pitch: 0, roll: pitch });
        } catch (error) {
            log.warn('Dagger release failed', String(error));
            this.clear();
        }
    }

    /**
     * Let the grip clear the hand before centring the curved tip on the observed carrier.
     * Never draw a trail behind the original release point.
     *
     * @param point - Last observed position, not the next queued one.
     * @param flight - Frozen lane and rotated grip-to-tip offset.
     */
    private wake(point: Point, flight: Flight) {
        const { origin, direction, offset } = flight;
        const travel = (point.x - origin.x) * direction.x + (point.y - origin.y) * direction.y
            + (point.z - origin.z) * direction.z;
        const weight = Math.max(0, Math.min(1, travel / tip.length));

        this.shape?.moveTo({
            x: point.x - weight * offset.x,
            y: point.y - weight * offset.y,
            z: point.z - weight * offset.z,
        });

        for (const stroke of this.trail) {
            stroke.moveTo(point);
        }

        if (this.trail.length === wisps.length) {
            return;
        }

        // The narrow strokes stay on the lit side of the mesh even when viewed head-on.
        for (let i = this.trail.length; i < wisps.length && wisps[i].length <= travel; i++) {
            const { length, side, lift, width, color } = wisps[i];
            const tail = {
                x: point.x + side * direction.z - length * direction.x,
                y: point.y + lift - length * direction.y,
                z: point.z - side * direction.x - length * direction.z,
            };

            this.trail.push(world.line(point, tail, { width, color }));
        }
    }

    /**
     * Drive the physical carrier down the locked lane and render only its observed position.
     *
     * @param dt - Unpaused elapsed time.
     * @returns Whether the controller must retain this shot.
     */
    step(dt: number) {
        this.age += dt;

        if (!this.key) {
            return !this.closed;
        }

        const body = actors.list({ key: this.key }).at(0);

        if (!body) {
            this.run.shotKeys.delete(this.key);
            this.key = undefined;
            this.clear();

            return false;
        }

        if (!this.closed) {
            const point = body.position;

            if (!point || this.age > reach / speed + 0.25) {
                this.clear();
            } else if (this.flight) {
                // setPosition is queued on the actor; the first snapshot can predate that write.
                if (point.y > margitCenter.y + margitReserve && this.age <= 0.15) {
                    return true;
                }

                const { origin, direction, limit } = this.flight;
                // Keep the prior maximum native collider step even on a slow update.
                const travel = this.flight.travel + Math.min(dt * speed, 0.75);
                const next = {
                    x: origin.x + direction.x * travel,
                    y: origin.y + direction.y * travel,
                    z: origin.z + direction.z * travel,
                };

                if (travel >= limit || distance(next, margitCenter) + 0.225 >= margitReserve
                    || distance(point, margitCenter) >= margitReserve || point.y > margitCenter.y + margitReserve
                    || !actors.setPosition(body.actor, next)) {
                    this.clear();
                } else {
                    this.flight.travel = travel;
                    this.wake(point, this.flight);
                }
            }
        }

        return true;
    }

    /** Invalidate async work before deleting the native body and its visible blade. */
    clear() {
        if (this.closed) {
            return;
        }

        this.closed = true;
        try {
            if (this.key) {
                actors.remove(this.key);
            }
        } finally {
            this.shape?.release();
            this.shape = undefined;

            for (const stroke of this.trail) {
                stroke.release();
            }

            this.trail.length = 0;
        }
    }
}

export { daggerType, DaggerFlight };
