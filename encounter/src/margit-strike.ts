import actors from 'longshot/actors';
import log from 'longshot/log';
import type { Point, SpectralWeapon, Technique } from './duel.ts';

/** One native damage spike for one wave or burst. */
export class Strike implements SpectralWeapon {
    private key: string | null = null;
    private released = false;
    private placed = false;
    private pendingHit?: Point;
    private readonly park: Point;
    private receiptSteps = 0;
    name: Technique;
    recovering = false;

    /**
     * Park the spike above the target until the wave or pulse reaches him.
     *
     * @param name - Attack technique this swing is attributed as.
     * @param target - Player position at commitment; the spike parks above it until a touch.
     */
    constructor(name: Technique, target: Point) {
        this.name = name;
        this.park = { ...target, y: target.y + 4.6 };

        void this.arm().catch((e) => {
            log.warn('strike cancelled', String(e));
            this.clear();
        });
    }

    /**
     * Identify the live spike for contact routing.
     *
     * @returns The spawned key, or null before spawn or after disarming.
     */
    get actorKey(): string | null {
        return this.key;
    }

    /**
     * Consume a hit only from this strike's spike.
     *
     * @param source - The native source key reported by the contact.
     * @returns Whether the spike matched and was disarmed.
     */
    contact(source: string | null): boolean {
        if (!this.placed || source !== this.key || !source) {
            return false;
        }

        this.clear();
        log.info('spectral sweep contact', this.name, source);

        return true;
    }

    /**
     * Retire a placed burst after the bounded late-contact interval.
     *
     * @returns Whether the encounter should keep tracking this strike.
     */
    step(): boolean {
        return !this.released && (!this.receiptSteps || --this.receiptSteps > 0);
    }

    /**
     * Move an expired burst out of reach before waiting for an acquired native contact.
     *
     * @returns Whether the duel should keep the parked actor for its delayed receipt.
     */
    withdraw(): boolean {
        const spike = this.placed && this.key && actors.list({ key: this.key })[0];

        if (!spike || !actors.setPosition(spike.actor, this.park)) {
            return false;
        }

        // The duel steps immediately after the controller. Reports arrive after the next step.
        this.receiptSteps = 3;

        return true;
    }

    /**
     * Place this wave's spike at Link's torso and let native collision resolve the result.
     *
     * @param point - Link's position.
     */
    landAt(point: Point): void {
        if (this.released || this.placed || this.pendingHit || this.receiptSteps) {
            return;
        }

        if (this.key) {
            this.place(point);

            return;
        }

        this.pendingHit = { ...point };
    }

    /** Cancel the strike, including any spawn still in flight. */
    clear() {
        if (this.released) {
            return;
        }

        this.released = true;
        this.pendingHit = undefined;

        if (this.key) {
            actors.remove(this.key);
            this.key = null;
        }
    }

    /**
     * Spawn the native spike, then place any touch found while it was still in flight.
     *
     * @returns Settles after registering the spike or retiring a late spawn.
     */
    private async arm(): Promise<void> {
        const key = await actors.spawn({ type: 'Obj_MoveSpike_A_01', position: this.park });

        if (this.released) {
            if (key) {
                actors.remove(key);
            }

            return;
        }

        if (!key) {
            log.warn('strike failed');
            this.clear();

            return;
        }

        this.key = key;

        if (this.pendingHit) {
            const hit = this.pendingHit;

            this.pendingHit = undefined;
            this.place(hit);
        }
    }

    /**
     * Keep the spike at torso height so native collision resolves guard and knockback.
     *
     * @param point - Link's position when the wave reached him.
     */
    private place(point: Point): void {
        const spike = this.key && actors.list({ key: this.key })[0];

        if (!spike || !actors.setPosition(spike.actor, { ...point, y: point.y + 0.9 })) {
            this.clear();

            return;
        }

        this.placed = true;
    }
}
