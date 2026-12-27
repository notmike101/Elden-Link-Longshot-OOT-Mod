import camera from 'longshot/camera';
import game from 'longshot/game';
import { model, world } from 'longshot/gfx';
import log from 'longshot/log';
import player from 'longshot/player';
import { clip } from './clip.ts';

type Mesh = Awaited<ReturnType<typeof model>>;
const loaded = new Map<string, Mesh>();
let shape: ReturnType<typeof world.model> | undefined;
let center: { x: number; y: number; z: number } | undefined;
let seconds = 0;
let current = '';
let ready = false;
let looped = false;

/**
 * Load each distinct pose once, releasing partial results on failure.
 *
 * @returns Settles when the clip is ready or the failed load has been logged.
 */
async function preload(): Promise<void> {
    let bytes = 0;

    try {
        for (const file of new Set(clip.frames)) {
            const mesh = await model(file);

            loaded.set(file, mesh);
            const info = mesh.info();

            bytes += info.bytes;
            log.info('pose loaded', file, JSON.stringify(info));
        }

        ready = true;
        log.info('clip ready', loaded.size, bytes);
    } catch (error) {
        for (const mesh of loaded.values()) {
            mesh.release();
        }

        loaded.clear();
        log.error('clip failed', String(error));
    }
}

void preload();

game.mapLoading.on(() => {
    shape?.release();
    shape = undefined;
    center = undefined;
    current = '';
    seconds = 0;
    looped = false;
});

game.update.on(({ dt }) => {
    const state = game.state();

    if (!ready || state.loading || state.mode !== 'play' || !/^HyruleField_(Child|Adult)$/.test(state.map ?? '')) {
        return;
    }

    if (!center) {
        const p = player.state()?.position;
        const c = camera.state();

        if (!p || !c) {
            return;
        }

        const dx = c.target.x - c.position.x;
        const dz = c.target.z - c.position.z;
        const d = Math.hypot(dx, dz);

        if (d < 0.1) {
            return;
        }

        center = { x: p.x + (3 * dx - 1.5 * dz) / d, y: p.y + 0.12, z: p.z + (3 * dz + 1.5 * dx) / d };
        log.info('clip anchor', JSON.stringify(center));
    }

    const file = clip.frames[Math.min(clip.frames.length - 1, Math.floor(seconds * clip.fps))];

    if (file !== current) {
        shape?.release();
        shape = world.model(loaded.get(file)!, center);
        current = file;

        if (!looped) {
            log.info('clip draw', file);
        }
    }

    seconds += dt;

    if (seconds >= clip.seconds) {
        seconds %= clip.seconds;

        if (!looped) {
            log.info('clip loop');
        }

        looped = true;
    }
});
