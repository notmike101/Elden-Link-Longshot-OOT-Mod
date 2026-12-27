import type { Model, Subscription, WorldShape } from 'longshot';
import camera from 'longshot/camera';
import game from 'longshot/game';
import { model, world } from 'longshot/gfx';
import log from 'longshot/log';
import player from 'longshot/player';
import { save } from 'longshot/storage';
import type { Point } from './duel.ts';
import { fade, propsReady } from './effects.ts';

type Layer = 'crown' | 'surge' | 'talus' | 'cinders' | 'fracture';
const art = new Map<Layer, Model>();
const shapes: Array<WorldShape> = [];
let animation: Subscription | undefined;
let flare: { outer?: WorldShape; inner?: WorldShape } | undefined;

/**
 * Keep the impact synchronous even on the first playthrough.
 *
 * @param layer - Original particle or surface mesh.
 */
async function load(layer: Layer) {
    try {
        art.set(layer, await model(`art/${layer}.glb`));
    } catch (error) {
        log.warn('Encounter effect unavailable', layer, String(error));
    }
}

void propsReady.then(async () => {
    await load('crown');
    await load('surge');
    await load('talus');
    await load('cinders');
    await load('fracture');
});

// A lethal impact outlives the disarmed controller, but never the loaded field.
game.mapLoading.on(clearEffects);
save.loaded.on(clearEffects);

/** Neither a lethal impact nor the final embers belong to the next field. */
function clearEffects() {
    clearImpact();
    clearFlare();
}

/** Release the moving embers independently of the stationary ground burst. */
function clearFlare() {
    flare?.outer?.release();
    flare?.inner?.release();
    flare = undefined;
}

/**
 * A refused optional effect must not interrupt an attack or a result cue.
 *
 * @param request - Native draw or subscription request.
 * @returns The new handle when quota permits.
 */
function optional<T>(request: () => T) {
    try {
        return request();
    } catch (error) {
        if (!(error instanceof Error && (error.name === 'LimitError' || error.name === 'NotAvailableError'))) {
            throw error;
        }
    }
}

/**
 * Wind two layers in opposite directions so sparks move past one another.
 *
 * @param point - Centre of the plume.
 * @param size - Spread of the outer sparks.
 * @param yaw - Rotation of the outer layer in degrees.
 * @param opacity - Brightness envelope.
 */
function spiral(point: Point, size: number, yaw: number, opacity: number) {
    const mesh = art.get('cinders');

    if (!mesh) {
        return;
    }

    flare ??= {
        outer: optional(() => world.model(mesh, point)),
        inner: optional(() => world.model(mesh, point)),
    };

    if (flare.outer) {
        flare.outer.moveTo(point);
        flare.outer.setScale(size);
        flare.outer.setRotation({ yaw, pitch: 0, roll: 0 });
        fade(flare.outer, opacity);
    }

    if (flare.inner) {
        flare.inner.moveTo(point);
        flare.inner.setScale(size * 0.57);
        flare.inner.setRotation({ yaw: 83 - yaw * 1.4, pitch: 0, roll: 0 });
        fade(flare.inner, opacity * 0.85);
    }
}

/**
 * Follow the committed hammer pose from heat to contact. A held frame holds the light.
 *
 * @param point - Current actor position, including ascent.
 * @param frame - Confirmed 3026 sample, starting at the heat marker.
 * @param end - Last frame of this clip.
 */
function rise(point: Point, frame: number, end: number) {
    const wind = Math.min(1, (frame - 13) / (129 - 13));
    const release = Math.max(0, (frame - 129) / Math.min(32, end - 129));

    if (release >= 1) {
        clearFlare();

        return;
    }

    const lift = Math.sin(Math.PI * wind);

    spiral({ ...point, y: point.y + 0.24 + lift * 1.12 + release }, 0.28 + wind * 0.54 + release * 0.34,
        190 * wind * wind + 75 * release, Math.min(1, 0.2 + wind * 3) * (1 - release) ** 2);
}

/**
 * Leave a brief trail as the body fades, without holding a native actor or a camera.
 *
 * @param point - Last confirmed position.
 * @param age - Active seconds since the win.
 */
function dissolve(point: Point, age: number) {
    if (age < 0.8) {
        return;
    }

    const t = (age - 0.8) / 2.2;

    if (t >= 1) {
        clearFlare();

        return;
    }

    spiral({ ...point, y: point.y + 0.26 + 2.4 * t * t }, 0.32 + 0.58 * t, -105 * t, 0.75 * Math.sin(Math.PI * t));
}

/** Release every layer, including airborne fragments when an attempt ends early. */
function clearImpact() {
    animation?.off();
    animation = undefined;

    for (const shape of shapes) {
        shape.release();
    }

    shapes.length = 0;
}

/**
 * Strike the committed mark on the first sample crossing hammer contact.
 * Soil fans out before the heavier stone fragments fall back to earth.
 *
 * @param point - Frozen hammer contact on the terrain, not Link's current position.
 * @param [light] - Give the repeat leap a shorter, smaller burst without the second wave.
 */
function hammerImpact(point: Point, light = false) {
    impact(point, light ? 0.62 : 1, light ? 1.5 : 1, false);
}

/**
 * Scatter local grit without suggesting a radial hammer hit.
 *
 * @param point - Staff contact on the terrain.
 */
function staffImpact(point: Point) {
    impact(point, 0.4, 2, true);
}

/**
 * Thin rock clusters in the sight line to Link, including the first frame of impact.
 *
 * @param point - Horizontal centre of the cluster.
 * @param eye - Current camera position.
 * @param link - Link's feet, when available.
 * @returns Visibility outside the capsule between Link and the eye.
 */
function visibility(point: Point, eye?: Point, link?: Point): number {
    if (!eye || !link) {
        return 1;
    }

    const dx = eye.x - link.x;
    const dz = eye.z - link.z;
    const x = point.x - link.x;
    const z = point.z - link.z;
    const t = Math.min(1, Math.max(0, (x * dx + z * dz) / Math.max(0.01, dx * dx + dz * dz)));

    return Math.min(1, Math.max(0, (Math.hypot(x - dx * t, z - dz * t) - 0.65) / 0.8));
}

/**
 * Animate a single contact on the committed terrain mark.
 *
 * @param point - Contact origin.
 * @param size - Relative burst scale.
 * @param speed - Relative playback speed.
 * @param staff - Omit hammer-only layers.
 */
function impact(point: Point, size: number, speed: number, staff: boolean) {
    clearImpact();
    const full = size === 1;
    const ground = { ...point, y: point.y + 0.09 };

    /**
     * Draw a loaded layer immediately, before the next game update.
     *
     * @param layer - Mesh to draw.
     * @param scale - Initial size.
     * @param yaw - Rotation around the contact normal.
     * @param origin - Starting point of the layer or rock cluster.
     * @returns The live shape, if the mesh was available.
     */
    function draw(layer: Layer, scale: number, yaw = 0, origin = ground) {
        const mesh = art.get(layer);

        if (mesh) {
            const shape = optional(() => world.model(mesh, origin, { scale: scale * size, yaw }));

            if (shape) {
                shapes.push(shape);
            }

            return shape;
        }
    }

    const cracks = staff ? undefined : draw('fracture', 2.84);
    const wave = staff ? undefined : draw('surge', 1.11);
    const echo = full ? draw('surge', 0.67, 73) : undefined;
    const core = staff ? undefined : draw('crown', 0.68);
    const embers = draw('cinders', 0.24);
    const plume = { ...ground };
    // Keep the center clear for the contact flash, then send the fragments to the same rim.
    const liftOff = 0.21;
    let eye = camera.state()?.position;
    let link = player.state()?.position;
    const stones = Array.from({ length: full ? 9 : 4 }, (_, i) => {
        const yaw = i * 137.5;
        const angle = yaw * Math.PI / 180;
        const reach = size * (2.2 + i % 5 * 0.86);
        const x = reach * Math.sin(angle);
        const z = reach * Math.cos(angle);
        const position = { x: ground.x + liftOff * x, y: ground.y, z: ground.z + liftOff * z };
        const shape = draw('talus', 0.42 + i % 4 * 0.21, yaw, position);

        if (shape) {
            fade(shape, visibility(position, eye, link));
        }

        return {
            shape, yaw,
            x, z, life: 0.45 + i % 7 * 0.082, position,
        };
    });
    let age = 0;

    animation = optional(() => game.update.on(({ dt: elapsed }) => {
        const { mode, loading } = game.state();

        if (loading || mode === 'loading') {
            clearImpact();

            return;
        }

        if (mode === 'paused') {
            return;
        }

        const dt = elapsed * speed;

        age += dt;

        if (age >= 1.36) {
            clearImpact();

            return;
        }

        if (core && age - dt < 0.32) {
            core.setScale(size * (0.68 + Math.min(0.64, age * 5)));
            fade(core, Math.max(0, 1 - age / 0.32) ** 1.5);
        }

        if (wave && age - dt < 0.8) {
            const t = Math.min(1, age / 0.8);

            wave.setScale(size * (1.11 + 7.25 * (2 - t) * t));
            fade(wave, 1 - t * t);
        }

        if (echo && age - dt < 1.07) {
            const t = Math.min(1, age / 1.07);

            echo.setScale(0.67 + 4.89 * (2 - t) * t);
            fade(echo, 0.83 * (1 - t));
        }

        if (cracks) {
            fade(cracks, (1 - age / 1.36) ** 2);
        }

        if (embers) {
            const t = age / 1.36;

            plume.y = ground.y + size * 1.38 * t;
            embers.setScale(size * (0.24 + 1.2 * (1 - (1 - t) ** 4)));
            embers.moveTo(plume);
            fade(embers, 1 - t * t);
        }

        eye = camera.state()?.position;
        link = player.state()?.position;

        for (const { shape, position, life, yaw, x, z } of stones) {
            if (!shape || age - dt >= life) {
                continue;
            }

            const t = Math.min(1, age / life);
            const travel = liftOff + (1 - liftOff) * (1.74 - 0.74 * t) * t;

            position.x = ground.x + x * travel;
            position.z = ground.z + z * travel;
            position.y = ground.y + size * 11 * life * life * t * (1 - t);
            shape.moveTo(position);
            shape.setRotation({ yaw, pitch: 470 * t, roll: yaw - t * 230 });
            fade(shape, visibility(position, eye, link) * Math.min(1, (1 - t) / 0.3));
        }
    }));

    if (!animation) {
        clearImpact();
    }
}

export { clearFlare, clearImpact, dissolve, hammerImpact, rise, staffImpact };
