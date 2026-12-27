import type { Tests } from 'longshot/testing';
import { clip } from '../src/clip.ts';

export default {
    'preview sample loop': {
        game: true,
        timeout: 2_400,
        /**
         * Wait for a preview loop and check that different poses were drawn.
         *
         * @param g - Frame and map controls.
         * @param a - Assertions supplied by the game test runner.
         * @returns Resolves after the final assertion.
         */
        run: async (g, a): Promise<void> => {
            await g.waitFor(
                () => g.logs.some((l) => l.text.startsWith('clip loop') || l.text.startsWith('clip failed')),
                2_000,
            );
            a.ok(
                g.logs.some((l) => l.text.startsWith('clip ready')),
                'loading failed',
            );
            a.ok(
                g.logs.some((l) => l.text.startsWith('clip loop')),
                'loop missing',
            );
            const draws = g.logs.filter((l) => l.text.startsWith('clip draw'));

            a.ok(draws.length >= Math.min(2, new Set(clip.frames).size), 'poses did not change');
            await g.frames(120);
        },
    },
} satisfies Tests;
