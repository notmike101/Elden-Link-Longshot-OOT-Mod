import type { Tests } from 'longshot/testing';
import { Duel, encounterKeys } from '../src/duel.ts';
import type { Technique } from '../src/duel.ts';

/**
 * Create a timed weapon with observable contact and cleanup state.
 *
 * @param name - Attack family.
 * @param key - Collider key accepted by this weapon.
 * @param remaining - Time until expiration in seconds.
 * @returns Weapon fixture with remaining lifetime and release count.
 */
function weapon(name: Technique, key: string, remaining: number) {
    return {
        name, remaining, recovering: false, clears: 0,
        /**
         * Put the weapon into recovery on its first matching hit.
         *
         * @param source - Reported collider key.
         * @returns Whether this hit was consumed.
         */
        contact(source: string | null) {
            if (source !== key || this.recovering) {
                return false;
            }

            this.recovering = true;

            return true;
        },
        /**
         * Advance the weapon lifetime.
         *
         * @param dt - Elapsed seconds.
         * @returns True while the weapon has time left.
         */
        step(dt: number) {
            this.remaining -= dt;

            return this.remaining > 0;
        },
        /** Count every release so duplicate cleanup is visible. */
        clear() {
            this.clears++;
        },
    };
}

export default {
    /**
     * Exercise independent expiry and contact attribution for an overlapping volley.
     *
     * @param _ - Frame and map controls.
     * @param a - Assertions supplied by the game test runner.
     */
    'attempt: overlapping daggers, sword and hammer advance independently and route contact by key': (_, a) => {
        const run = new Duel(false);

        run.begin();
        run.activate();
        const left = run.own(weapon('dart', 'left', 1));
        const right = run.own(weapon('dart', 'right', 3));
        const blade = run.own(weapon('sword', 'blade', 4));
        const hammer = run.own(weapon('maul', 'hammer', 5));

        run.stepWeapons(1);
        a.equal(left.clears, 1);
        a.equal(right.remaining, 2);
        a.equal(blade.remaining, 3);
        a.equal(hammer.remaining, 4);
        a.equal(run.contact('left'), false);
        a.equal(run.contact('other'), false);
        a.equal(run.contact('right'), true);
        a.equal(blade.recovering, false);
        a.equal(run.contact('right'), false);
        run.stepWeapons(1);
        a.equal(run.threat, 'sword');
        a.equal(run.recovery, 0);
        run.release(blade);
        run.stepWeapons(1);
        a.equal(right.clears, 1);
        a.equal(run.threat, 'maul');
        run.contact('hammer');
        run.stepWeapons(0.25);
        a.equal(run.threat, undefined);
        a.ok(run.recovery > 0);
        run.finish(true);
        a.equal(run.recovery, 0);
        a.equal(hammer.clears, 1);
        a.equal(blade.clears, 1);
        a.equal(run.contact('hammer'), false);
        const next = run.reset();
        const stale = run.own(weapon('sword', 'late', 2));

        run.stepWeapons(1);
        a.equal(stale.clears, 1);
        a.equal(stale.remaining, 2);
        a.equal(next.threat, undefined);
    },
    /**
     * Verify a throwing weapon is released without skipping its sibling.
     *
     * @param _ - Frame and map controls.
     * @param a - Assertions supplied by the game test runner.
     */
    'attempt: one failing weapon does not stop its siblings or leak on retreat': (_, a) => {
        const run = new Duel(false);

        run.begin();
        run.activate();
        const bad = run.own(weapon('dart', 'bad', 2));
        const good = run.own(weapon('maul', 'good', 3));

        /** Simulate loss of the native collider during an update. */
        bad.step = () => {
            throw new Error('lost collider');
        };

        const error = run.stepWeapons(1);

        a.equal(String(error), 'Error: lost collider');
        a.equal(bad.clears, 1);
        a.equal(good.remaining, 2);
        const next = run.reset();

        a.equal(good.clears, 1);
        a.equal(next.contact('good'), false);
        a.equal(run.threat, undefined);
    },
    /**
     * Check legacy unlocks and partial writes without leaking progress across bosses.
     *
     * @param _ - Frame and map controls.
     * @param a - Assertions supplied by the game test runner.
     */
    'attempt: per-boss saves, no inherited clear, legacy unlock and incomplete writes': (_, a) => {
        const data = new Map<string, boolean>([['watch.cleared', true], ['watch.intro', true]]);
        const store = {
            /**
             * Read the stored encounter flag.
             *
             * @param k - Save key.
             * @returns Stored flag, or null if absent.
             */
            get: (k: string) => data.get(k) ?? null,
        };
        const watch = encounterKeys('watch');
        const other = encounterKeys('other');
        const legacy = Duel.enter(store, watch);

        a.equal(legacy.stage, 'Completed');
        a.equal(legacy.begin(), true);
        a.equal(Duel.enter(store, other).stage, 'Available');
        a.equal(store.get(other.intro), null);
        data.set(other.rematch, true);
        a.equal(Duel.enter(store, other).cleared, false);
        data.set(other.cleared, true);
        data.set(other.rematch, false);
        a.equal(Duel.enter(store, other).begin(), true);
        a.equal(data.get('watch.cleared'), true);
    },
    /**
     * Verify Watchman's inclusive half-health trigger and one-shot reset.
     *
     * @param _ - Frame and map controls.
     * @param a - Assertions supplied by the game test runner.
     */
    'attempt: Watchman changes phase once at half life and resets after loss': (_, a) => {
        const run = new Duel(false);

        run.begin();
        run.activate();
        a.equal(run.advance(51, 100), false);
        a.equal(run.advance(50, 100), true);
        a.equal(run.advance(25, 100), false);
        a.equal(run.advance(5, 100), false);
        run.finish(false);
        const next = run.reset();

        a.equal(next.phase, 1);
        a.equal(next.stage, 'Available');
        a.equal(next.advance(0, 100), false);
    },
    /**
     * Check release counts across all outcomes, including late registrations.
     *
     * @param _ - Frame and map controls.
     * @param a - Assertions supplied by the game test runner.
     */
    'attempt: release all spectral objects on loss, victory or withdrawal, including late arrivals': (_, a) => {
        let cleared: number;

        /** Count each release independently of the resource being retired. */
        function clear() {
            cleared++;
        }

        for (const outcome of ['loss', 'win', 'withdraw']) {
            const run = new Duel(false);

            run.begin();
            run.activate();
            cleared = 0;

            const weapon = run.own({ clear });

            run.own({ clear });
            run.own({ clear });
            run.release(weapon);
            a.equal(cleared, 1);

            if (outcome !== 'withdraw') {
                run.finish(outcome === 'win');
                a.equal(cleared, 3);
            }

            const next = run.reset();

            a.equal(cleared, 3);
            a.equal(run.finish(true), false);
            a.equal(run.advance(10, 100), false);
            next.begin();
            next.activate();
            next.own({ clear });
            run.own({ clear });
            a.equal(cleared, 4);
            next.reset();
            a.equal(cleared, 5);
        }

        const intro = new Duel(false);

        intro.begin();
        intro.reset();
        a.equal(intro.activate(), false);
    },
    'no spawn on a story map': {
        fake: true,
        /**
         * Verify that a non-field map cannot start the encounter.
         *
         * @param g - Frame and map controls.
         * @param a - Assertions supplied by the game test runner.
         * @returns Resolves after the final assertion.
         */
        run: async (g, a) => {
            g.enterMap('Elsewhere').setPlayer({ position: { x: 123, y: 156.5, z: 234 }, life: 12, maxLife: 12 });
            await g.frames(150);
            a.equal(g.actors({ typePrefix: 'Enemy_' }).length, 0);
        },
    },
    'passing through the ring is safe': {
        fake: true,
        /**
         * Verify walking through the invitation does not count as acceptance.
         *
         * @param g - Frame and map controls.
         * @param a - Assertions supplied by the game test runner.
         * @returns Resolves after the final assertion.
         */
        run: async (g, a) => {
            const p = { x: 123, y: 156.54, z: 234 };

            g.enterMap('HyruleField_Child').setPlayer({ position: p, life: 12, maxLife: 12 });
            g.setActor('link', { type: 'Player', position: p, behaviour: 'Walk' });
            await g.frames(130);
            a.equal(g.actors({ typePrefix: 'Enemy_' }).length, 0);
            a.equal(g.faults.length, 0);
        },
    },
} satisfies Tests;
