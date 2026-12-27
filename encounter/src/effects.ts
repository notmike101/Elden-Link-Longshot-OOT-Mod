import { has } from 'longshot';
import type { CameraOverride, Model, PointerCapture, Subscription, WorldShape } from 'longshot';
import camera from 'longshot/camera';
import game from 'longshot/game';
import { model, world } from 'longshot/gfx';
import { pad, pointer } from 'longshot/input';
import log from 'longshot/log';
import player from 'longshot/player';
import { ray } from 'longshot/world';
import { distance, margitRadius } from './duel.ts';
import type { Point } from './duel.ts';

type Shape = ReturnType<typeof world.line>;
const amber = { color: '#ffcb63', width: 3, occlude: 'fade' as const };
const ivory = { color: '#fff6bf', width: 1.5, occlude: 'fade' as const };

/** Manage the challenge marker and its floating caption. */
class Sigil {
    shapes: Array<Shape> = [];
    private label?: Shape;
    private lastText = '';
    /** Release the ring and caption and forget the last message. */
    clear() {
        for (const shape of this.shapes) {
            shape.release();
        }

        this.shapes = [];
        this.label?.release();
        this.label = undefined;
        this.lastText = '';
    }

    /**
     * Draw two rings with eight radial marks once per placement.
     *
     * @param p - Ground position of the invitation.
     */
    marker(p: Point) {
        if (this.shapes.length) {
            return;
        }

        const center = { ...p, y: p.y + 0.14 };

        this.shapes.push(world.circle(center, 1.7, amber), world.circle(center, 1.53, ivory));

        for (let i = 0; i < 8; i++) {
            const a = (i * Math.PI) / 4;
            const x = Math.sin(a);
            const z = Math.cos(a);

            this.shapes.push(world.line(
                { x: p.x + 1.28 * x, y: center.y, z: p.z + 1.28 * z },
                { x: p.x + 1.84 * x, y: center.y, z: p.z + 1.84 * z },
                amber,
            ));
        }
    }

    /**
     * Move the invitation label and update its text only when it changes.
     *
     * @param p - Billboard anchor.
     * @param text - Message shown to the player.
     */
    caption(p: Point, text: string) {
        if (!this.label) {
            this.label = world.billboard(p, { text, color: '#ffeab1', background: '#141324cb', pixels: 24, occlude: 'fade' });
        }

        this.label.moveTo(p);

        if (this.lastText !== text) {
            this.label.setText(text);
        }

        this.lastText = text;
    }
}

type Prop = 'sword' | 'maul' | 'dart' | 'beacon';
const models = new Map<Prop, Awaited<ReturnType<typeof model>>>();

/**
 * Load each prop independently so one failed model cannot block the rest.
 *
 * @returns Resolves once all four loads have been attempted.
 */
async function preload(): Promise<void> {
    for (const name of ['beacon', 'sword', 'maul', 'dart'] as const) {
        try {
            models.set(name, await model(`art/${name}.glb`));
        } catch (e) {
            log.error('prop failed', name, String(e));
        }
    }

    log.info('props loaded', models.size);
}

// Three weapon loads plus this serial queue occupy all four initial model slots.
const propsReady = preload();

/**
 * Change the opacity of an untinted model.
 *
 * @param shape - World instance.
 * @param opacity - Fraction from zero to one.
 */
function fade(shape: WorldShape, opacity: number) {
    shape.setStyle({ color: `#ffffff${Math.round(255 * opacity).toString(16).padStart(2, '0')}` });
}

/** Reuse a world model while the requested prop stays the same. */
class Apparition {
    private mesh?: Shape;
    private type?: Prop;
    /**
     * Check whether the prop has a world shape.
     *
     * @returns True once a mesh has been placed.
     */
    get visible(): boolean {
        return !!this.mesh;
    }

    /** Release the active mesh and forget its model type. */
    clear() {
        this.mesh?.release();
        this.mesh = undefined;
        this.type = undefined;
    }

    /**
     * Place or update a loaded prop, leaving unloaded models hidden.
     *
     * @param type - Model to display.
     * @param p - World position in metres.
     * @param yaw - Heading in degrees.
     * @param pitch - Tilt in degrees.
     * @param roll - Roll in degrees.
     * @param scale - Uniform scale factor.
     */
    show(type: Prop, p: Point, yaw: number, pitch: number, roll: number, scale: number) {
        if (type !== this.type) {
            this.clear();
        }

        const m = models.get(type);

        if (!m) {
            return;
        }

        if (!this.mesh) {
            this.mesh = world.model(m, p, { yaw, pitch, roll, scale });
            this.type = type;
        } else {
            this.mesh.moveTo(p);
            this.mesh.setRotation({ yaw, pitch, roll });
            this.mesh.setScale(scale);
        }
    }
}

/** Frame a missed entrance or lift a low lock. Never follow a free camera. */
class DuelView {
    private rig?: CameraOverride;
    private mouse?: PointerCapture;
    private movement?: Subscription;
    private yielded = false;
    private heading = 0;
    private height = 0;
    private elapsed = 0;
    private recovering = false;
    private missing = 0;
    private entrance?: { heading: number; radius: number; eye: number; aim: number };

    /** Give the view back immediately on pause, lost tracking or disarm. */
    clear() {
        this.movement?.off();
        this.movement = undefined;
        this.mouse?.release();
        this.mouse = undefined;
        this.rig?.release();
        this.rig = undefined;
        this.entrance = undefined;
    }

    /**
     * Keep the game in charge of movement, facing and field of view.
     *
     * @param link - Link's feet.
     * @param boss - Opponent's feet.
     * @param key - Validated target of this attempt.
     * @param entering - Still in the appearance sequence.
     * @param dt - Seconds since the previous live update.
     */
    update(link: Point, boss: Point, key: string, entering: boolean, dt: number) {
        if (!has('camera.override')) {
            return;
        }

        const target = player.target();
        const input = pad.state();

        // The host can omit the same held target for three updates during a dodge.
        this.missing = target?.key === key ? 0 : this.missing + dt;
        const locked = target?.key === key
            || (!target && this.rig && !this.entrance && input.buttons.zl && this.missing <= 0.05);

        if (!locked && (!entering || target)) {
            this.yielded = false;
            this.recovering = false;
            this.clear();

            return;
        }

        const state = camera.state();
        const range = distance(link, boss);

        if (this.yielded || !input.connected || !state
            || (state.overridden && !this.rig) || Math.hypot(input.right.x, input.right.y) > 0.2
            || (!locked && Math.hypot(input.left.x, input.left.y) > 0.2)) {
            this.yielded = true;
            this.clear();

            return;
        }

        if (!this.rig) {
            // The game returns our last eye while overridden. Rearm only on a healthy native view.
            if (this.recovering) {
                if (!state.overridden && state.position.y > link.y + 1.7) {
                    this.recovering = false;
                }

                return;
            }

            const { position: eye, target: aim } = state;
            const dot = (aim.x - eye.x) * (boss.x - eye.x) + (aim.z - eye.z) * (boss.z - eye.z);
            const framed = dot >= 0.86 * distance(eye, aim) * distance(eye, boss);

            if (range < 1 || ((!entering || framed) && (!locked || eye.y >= link.y + 1.35))) {
                return;
            }

            try {
                this.rig = camera.override({ blendSeconds: entering ? 0.24 : 0.12 });

                if (has('input.pointer.capture')) {
                    this.mouse = pointer.capture();
                    this.movement = this.mouse.moved.on(({ dx, dy }) => {
                        if (dx || dy) {
                            this.yielded = true;
                            this.clear();
                        }
                    });
                }
            } catch (error) {
                this.clear();

                if (!(error instanceof Error && error.name === 'ClaimError')) {
                    throw error;
                }

                this.yielded = true;

                return;
            }

            this.elapsed = 0;
            this.height = link.y;
            this.heading = entering
                ? Math.atan2(boss.x - link.x, boss.z - link.z)
                : Math.atan2(link.x - eye.x, link.z - eye.z);

            if (entering && !locked) {
                this.entrance = {
                    heading: Math.atan2(link.x - eye.x, link.z - eye.z),
                    radius: distance(eye, link), eye: eye.y - link.y, aim: aim.y - link.y,
                };
            }
        }

        // Bound the lift to a single recovery and return near the normal locked boom length.
        this.elapsed += dt;

        if (!entering && this.elapsed >= 1.5) {
            this.recovering = true;
            this.clear();

            return;
        }

        // Keep the native shoulder. Turn only enough to keep the target in shot.
        const step = Math.min(dt, 1 / 30);
        let offset = 0;

        if (range >= 1) {
            const turn = Math.atan2(boss.x - link.x, boss.z - link.z) - this.heading;
            const delta = Math.atan2(Math.sin(turn), Math.cos(turn));
            const shoulder = entering ? 0 : Math.min(0.46, 1.8 / range);

            offset = Math.max(-shoulder, Math.min(shoulder, delta));
            this.heading += Math.max(-3 * step, Math.min(3 * step, (delta - offset) * 9 * step));
        }

        this.height += Math.max(-3 * step, Math.min(3 * step, (link.y - this.height) * 12 * step));
        // Release is an immediate cut. Orbit back to the original boom before approach input.
        const opening = this.entrance;
        let heading = this.heading;
        let blend = 0;

        if (opening) {
            if (this.elapsed >= 0.76) {
                this.yielded = !locked;
                this.clear();

                return;
            }

            const t = Math.max(0, (this.elapsed - 0.42) / 0.34);
            const turn = opening.heading - heading;

            blend = t * t * (3 - 2 * t);
            heading += blend * Math.atan2(Math.sin(turn), Math.cos(turn));
        }

        const x = Math.sin(heading);
        const z = Math.cos(heading);
        const boom = opening ? 3.85 + blend * (opening.radius - 3.85) : 3.6;
        const lift = entering ? 1 : Math.min(1, (1.5 - this.elapsed) * 3);
        const side = entering ? 1 - blend : 0;
        const rise = Math.min(0.7, Math.max(-0.25, (boss.y - this.height) * 0.25));
        const grade = Math.min(0.45, Math.max(0, (boss.y - this.height) * 3.6 / Math.max(1, range)));
        const eye = 1.7 - grade + (0.55 + grade) * lift;
        const focus = entering ? 1.5 * (1 - blend) : 0.74;

        this.rig.setPosition({
            x: link.x - boom * x + side * z, z: link.z - boom * z - side * x,
            y: this.height + (opening ? 2.25 + blend * (opening.eye - 2.25) : eye),
        });
        this.rig.setTarget({
            x: link.x + Math.sin(heading + offset) * focus, z: link.z + Math.cos(heading + offset) * focus,
            y: this.height + (opening ? 1.24 + rise + blend * (opening.aim - 1.24 - rise) : 1 + rise + 0.24 * lift),
        });
    }
}

/**
 * Offset the overlapping 40° sheets without opening gaps or moving the collision circle.
 *
 * @param i - Sector around the perimeter.
 * @returns The heading in degrees for both the floor probe and its sheet.
 */
function mistYaw(i: number) {
    return i * 15 + 2.4 * Math.sin(i * 2.4);
}

/** Place ground-following beacons or the adult field's continuous fog wall. */
class Boundary {
    private generation = 0;
    private lights: Array<Shape> = [];
    private mist?: Subscription;
    private departing = false;
    private veil?: Promise<Model>;
    /** Invalidate pending ground queries and release the existing beacons. */
    clear() {
        this.generation++;
        this.mist?.off();
        this.mist = undefined;
        this.departing = false;

        for (const light of this.lights) {
            light.release();
        }

        this.lights = [];
    }

    /** Fade existing fog through Game Over without accepting a late ground query. */
    dismiss() {
        this.generation++;
        this.departing = true;
    }

    /**
     * Seat overlapping, unit-radius curved sheets on the same circle as collision.
     * Only the near sheets thin when the camera boom passes through the wall.
     *
     * @param center - Arena origin.
     * @param radius - Collision radius in metres.
     * @param heights - Sampled floor at the middle of each sector.
     * @param veil - Feathered 40-degree arc, including its overlap.
     */
    private fog(center: Point, radius: number, heights: Array<number>, veil: Model) {
        const panels = heights.map((y, i) => {
            const yaw = mistYaw(i);
            const angle = yaw * Math.PI / 180;
            const point = { ...center, y: y + 0.24 * Math.sin(i * 1.71) };
            const shape = world.model(veil, point, { yaw, scale: radius, color: '#ffffff00' });

            this.lights.push(shape);

            const density = (i % 2 ? 0.58 : 0.85) + 0.09 * Math.sin(i * 1.32);

            return { shape, point, y: point.y, density, x: Math.sin(angle), z: Math.cos(angle), opacity: 0 };
        });
        let age = 0;
        let reveal = 0;

        this.mist = game.update.on(({ dt }) => {
            const { mode } = game.state();

            if (mode !== 'play' && !(mode === 'movie' && this.departing)) {
                return;
            }

            age += dt;
            reveal = this.departing ? reveal - dt * 2 : Math.min(1, age * 2.5);

            if (this.departing && reveal <= 0) {
                this.clear();

                return;
            }

            const eye = camera.state()?.position;

            for (const [i, panel] of panels.entries()) {
                const projection = eye ? (eye.x - center.x) * panel.x + (eye.z - center.z) * panel.z : 0;
                // Include the ±20° sheet tips, not just their centres, in the camera clearance.
                const t = Math.min(1, Math.max(0, (radius - projection - 3) / 4));
                const opacity = reveal * t * t * (3 - 2 * t);

                if (Math.abs(panel.opacity - opacity) > 0.003) {
                    fade(panel.shape, opacity * panel.density);
                    panel.opacity = opacity;
                }

                if (i % 2) {
                    panel.point.y = panel.y + Math.sin(age * 0.72 + i * 1.2) * 0.38 - 0.24;
                    panel.shape.moveTo(panel.point);
                }
            }
        });
    }

    /**
     * Probe the perimeter and place lights only for the latest request.
     *
     * @param center - Centre of the arena.
     * @param radius - Horizontal radius in metres.
     * @returns Resolves after placing the lights or discarding a superseded result.
     */
    async light(center: Point, radius: number): Promise<void> {
        this.clear();
        const generation = this.generation;
        const fog = radius === margitRadius;

        if (fog) {
            this.veil ??= propsReady.then(() => model('art/veil.glb'));
        }

        const hits = await Promise.all(
            Array.from({ length: 24 }, (_, i) => {
                const a = (fog ? mistYaw(i) : i * 15) * Math.PI / 180;
                const x = center.x + radius * Math.sin(a);
                const z = center.z + radius * Math.cos(a);

                return ray(
                    { x, y: center.y + 10, z },
                    { x, y: center.y - 10, z },
                    { ground: true, characters: false, objects: false },
                );
            }),
        );
        const veil = fog ? await this.veil : undefined;

        if (generation !== this.generation) {
            return;
        }

        if (veil) {
            this.fog(center, radius, hits.map((hit) => hit?.hit ? hit.position.y : center.y), veil);

            return;
        }

        const beacon = models.get('beacon');

        for (const h of hits) {
            if (h?.hit) {
                const p = h.position;

                this.lights.push(
                    beacon ? world.model(beacon, p, { scale: 0.87 }) : world.line(p, { ...p, y: p.y + 0.76 }, amber),
                );
            }
        }

        log.info('perimeter', this.lights.length);
    }
}

export { Apparition, Boundary, DuelView, Sigil, fade, propsReady };
