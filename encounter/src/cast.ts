import actors from 'longshot/actors';
import { world } from 'longshot/gfx';
import log from 'longshot/log';
import { bearing, distance, spells, trajectory } from './duel.ts';
import type { Point, SpectralWeapon, Technique } from './duel.ts';
import { Apparition } from './effects.ts';

const roll = { maul: 180, sword: 75, dart: 0 };

/**
 * Own the warning marks, prop and native collider for a single cast.
 * Only the native hazard deals damage and handles hit immunity, equipment and knockback.
 */
export class Cast implements SpectralWeapon {
    private pending = true;
    private released = false;
    private time = 0;
    private key: string | null = null;
    private prop = new Apparition();
    private marks: Array<ReturnType<typeof world.line>> = [];
    private origin: Point;
    private mark: Point;
    name: Technique;
    private travel: number;
    private yaw: number;
    private landed = false;
    recovering = false;
    /**
     * Snapshot both endpoints and start arming the hazard.
     *
     * @param name - Attack to display.
     * @param origin - Caster position at commitment.
     * @param target - Fixed aim point; later dodges cannot move it.
     */
    constructor(name: Technique, origin: Point, target: Point) {
        this.name = name;
        this.origin = { ...origin };
        this.mark = { ...target };
        this.yaw = bearing(origin, target);

        if (name === 'dart') {
            this.travel = Math.max(0.38, distance(origin, target) / 9);
        } else {
            this.travel = name === 'sword' ? 0.47 : 0.31;
        }

        this.arm().catch((e) => {
            log.warn('cast cancelled', String(e));
            this.clear();
        });
    }

    /**
     * Identify the live hazard for contact routing.
     *
     * @returns Spawned key, or null before spawn or after disarming.
     */
    get actorKey(): string | null {
        return this.key;
    }

    /**
     * Draw the tell and spawn the collider above the marked target.
     *
     * @returns Settles after registering the collider or retiring a late spawn.
     */
    private async arm(): Promise<void> {
        const target = this.mark;
        const name = this.name;
        const p = { ...target, y: target.y + 0.12 };
        const style = { color: '#ffc34b', width: 3, occlude: 'fade' as const };

        this.marks.push(world.circle(p, spells[name].radius + 0.26, style));

        if (name !== 'maul') {
            const a = (this.yaw * Math.PI) / 180 + (name === 'sword' ? Math.PI / 2 : 0);
            /**
             * Place an endpoint on the warning line.
             *
             * @param k - Signed distance from the mark in metres.
             * @returns Endpoint at the warning circle height.
             */
            const at = (k: number): Point => ({ x: p.x + k * Math.sin(a), y: p.y, z: p.z + k * Math.cos(a) });

            this.marks.push(world.line(at(-1.8), at(1.8), style));
        }

        const key = await actors.spawn({ type: 'Obj_MoveSpike_A_01', position: { ...this.mark, y: this.mark.y + 4.6 } });

        if (this.released) {
            if (key) {
                actors.remove(key);
            }

            return;
        }

        this.pending = false;

        if (!key) {
            log.warn('cast failed');
            this.clear();

            return;
        }

        this.key = key;
        log.info('cast', this.name, key);
    }

    /** Remove the collider and release the prop and warning shapes. */
    private disarm() {
        if (this.key) {
            actors.remove(this.key);
        }

        this.key = null;
        this.prop.clear();

        for (const shape of this.marks) {
            shape.release();
        }

        this.marks = [];
    }

    /** Cancel the cast, including any spawn still in flight. */
    clear() {
        if (this.released) {
            return;
        }

        this.disarm();
        this.released = true;
    }

    /**
     * Consume a hit only from this cast’s collider.
     *
     * @param source - Native source key from the contact.
     * @returns Whether the collider matched and was disarmed.
     */
    contact(source: string | null): boolean {
        if (!source || source !== this.key) {
            return false;
        }

        this.landed = true;
        this.disarm();

        return true;
    }

    /**
     * Advance the tell, native hazard and recovery with a capped time step.
     *
     * @param dt - Elapsed seconds since the previous update.
     * @returns Whether the encounter should keep tracking this cast.
     */
    step(dt: number): boolean {
        if (this.released) {
            return false;
        }

        this.time += Math.min(dt, 0.05);

        if (this.pending) {
            if (this.time > 0.65) {
                this.clear();
            }

            return !this.released;
        }

        const config = spells[this.name];
        const u = (this.time - config.windup) / this.travel;

        if (u > 1 + (this.name === 'maul' ? 0.12 / this.travel : 0) || this.landed) {
            if (!this.recovering) {
                this.disarm();
                this.recovering = true;
            }

            if (this.time >= config.windup + this.travel + config.recovery) {
                this.clear();
            }

            return !this.released;
        }

        const b = this.key ? actors.list({ key: this.key })[0] : null;

        if (!b?.position) {
            this.clear();

            return false;
        }

        /* Keep the collider above reach during the tell. A moving attack is
           rendered at the observed physics position, including write latency. */
        const start = trajectory(this.name, this.origin, this.mark, 0);
        const target
            = u < 0
                ? { ...start, y: Math.max(this.mark.y, this.origin.y) + 4.6 }
                : trajectory(this.name, this.origin, this.mark, u);

        if (!actors.setPosition(b.actor, target)) {
            this.clear();

            return false;
        }

        const p = u < 0 ? start : b.position;

        if (u >= 0 && this.name !== 'maul' && p.y > Math.max(start.y, this.mark.y + 3) + 0.25) {
            return true;
        }

        const maul = this.name === 'maul';
        const scale = Math.min(1, 0.36 + this.time * 2.8);

        this.prop.show(
            this.name,
            { ...p, y: p.y + (maul ? 1.29 * scale : 0) },
            this.yaw,
            this.name === 'dart' ? -90 : 0,
            roll[this.name],
            scale,
        );

        if (this.prop.visible && b.visible !== false) {
            actors.setVisible(b.actor, false);
        }

        return true;
    }
}
