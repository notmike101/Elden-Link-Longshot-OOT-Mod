import assert from 'node:assert/strict';
import test from 'node:test';
import { api, game, loadEntry } from './entry-host.mjs';

/**
 * @typedef {object} TestVoice
 * @property {string} path - Requested recording.
 * @property {object} [actor] - Position owner of a spatial cue.
 * @property {number} [volume] - Latest requested gain.
 * @property {number} [pitch] - Playback speed relative to the raw take.
 * @property {object} [effects] - Requested reverb send or low pass.
 * @property {boolean} [loop] - Whether playback repeats.
 * @property {() => boolean} playing - Read live state.
 * @property {() => boolean} stop - Remove the voice from playback.
 * @property {(volume: number) => void} setVolume - Update the recorded gain.
 */

// Exercise the encounter cues without loading the private recordings or entering a map.
test('Margit playback shares one bank across attempts and protects dialogue and music', async (t) => {
    const live = new Set();
    const listeners = new Set();
    const loads = [];
    const ducks = new Set();
    // Four shared field tones already belong to the mod.
    let soundLimit = 64 - 4;
    let voiceLimit = 32;
    const full = Object.assign(new Error('audio quota'), { name: 'LimitError' });

    /**
     * Advertise the optional native music control.
     *
     * @param {string} feature - Requested capability.
     * @returns {boolean} True only for ducking.
     */
    api.longshot.has = (feature) => feature === 'audio.duck';
    /**
     * Observe live native music fades.
     *
     * @param {object} options - Duck settings.
     * @returns {object} A releasable music fade.
     */
    api['longshot/audio'].default.duck = (options) => {
        ducks.add(options);

        return {
            /**
             * Restore the native mix.
             *
             * @returns {boolean} Whether the fade was active.
             */
            release: () => ducks.delete(options),
        };
    };

    /**
     * Capture a playback request until stopped by the test or adapter.
     *
     * @param {string} path - Requested recording.
     * @param {object} [options] - Initial playback settings.
     * @param {object} [actor] - Position owner of a spatial cue.
     * @returns {TestVoice} Mutable playback handle.
     */
    function play(path, options, actor) {
        if (live.size >= voiceLimit) {
            throw full;
        }

        const voice = {
            path, ...options, actor,
            /**
             * Query whether this voice has been stopped.
             *
             * @returns {boolean} True while live.
             */
            playing: () => live.has(voice),
            /**
             * End playback.
             *
             * @returns {boolean} Whether playback was active.
             */
            stop: () => live.delete(voice),
            /**
             * Record a gain change.
             *
             * @param {number} volume - New playback gain.
             */
            setVolume: (volume) => {
                voice.volume = volume;
            },
        };

        live.add(voice);

        return voice;
    }

    /**
     * Record loads separately from repeated plays.
     *
     * @param {string} path - Relative recording path.
     * @returns {object} Sound with spatial and unplaced playback.
     */
    api['longshot/audio'].default.load = (path) => {
        if (loads.length >= soundLimit) {
            throw full;
        }

        loads.push(path);

        return {
            /**
             * Play without a world position.
             *
             * @param {object} [options] - Playback settings.
             * @returns {TestVoice} Active playback.
             */
            play: (options) => play(path, options),
            /**
             * Play on the supplied actor.
             *
             * @param {object} actor - Position owner.
             * @param {object} options - Spatial playback settings.
             * @returns {TestVoice} Active playback.
             */
            playOn: (actor, options) => play(path, options, actor),
        };
    };

    /**
     * Track the adapter's update subscription for cleanup assertions.
     *
     * @param {(frame: { dt: number }) => void} fn - Completion watcher.
     * @returns {object} Removable subscription.
     */
    game.update.on = (fn) => {
        listeners.add(fn);

        return {
            /**
             * Stop checking for speech completion.
             *
             * @returns {boolean} Whether the listener was registered.
             */
            off: () => listeners.delete(fn),
        };
    };

    const adapter = '../encounter/src/margit-audio.ts';

    await loadEntry(adapter);
    const audio = await import(adapter);

    audio.reset();
    assert.deepEqual(loads, [], 'importing the adapter and resetting Watchman must not load private recordings');
    const boss = {};

    await t.test('a cold summon spreads the bank over the opening and resumes after an interrupted load', (ctx) => {
        const rng = ctx.mock.method(Math, 'random', () => 0);

        soundLimit = 0;
        assert.equal(audio.playIntro(), undefined);
        audio.startPhase1();
        assert.equal(ducks.size, 0);
        audio.reset();
        soundLimit = 1;
        const interrupted = audio.playIntro();

        assert.deepEqual(loads, ['audio/intro.wav']);

        for (const fn of listeners) {
            fn({ dt: 1 / 60 });
        }

        audio.reset();
        assert.equal(interrupted.playing(), false, 'withdrawing before the theme loads stops the line');
        assert.equal(listeners.size, 0);
        soundLimit = 60;
        audio.playIntro();
        assert.deepEqual(loads, ['audio/intro.wav'], 'a retry keeps the first native handle');

        for (let frame = 0; frame < 40; frame++) {
            const before = loads.length;

            for (const fn of listeners) {
                fn({ dt: 1 / 60 });
            }

            assert.ok(loads.length - before <= 1, 'never open a batch in one update');

            if (frame === 0) {
                assert.deepEqual([...live].map((v) => v.path), ['audio/intro.wav', 'audio/phase1.ogg'],
                    'cold music starts on the first opening update, not at combat activation');
            }
        }

        assert.equal(rng.mock.callCount(), 0, 'warming variants cannot advance the selector');
        audio.reset();
        assert.equal(listeners.size, 0);
    });

    const warmed = loads.length;

    await t.test('the shared selector stream draws take then pitch, even singleton takes, but not suppressed efforts or slam', (ctx) => {
        const rolls = [0.6, 0.2, 0.9, 0.1, 0.55, 0.8, 0.4, 0.3, 0.7, 0.1];
        const rng = ctx.mock.method(Math, 'random', () => rolls.shift());
        const cues = audio.staffAudio(audio.playBark);

        audio.playIntro();
        audio.startPhase1();
        audio.playBark(boss);
        assert.equal(rng.mock.callCount(), 0);
        audio.reset();
        const attack = audio.staffAudio(audio.playBark);

        cues.update(boss, 'JumpAttack', 1);
        attack.update(boss, 'Throw', null, { action: 3_017, previous: -1, frame: 21 });
        const bark = [...live][0];

        assert.equal(bark.pitch, 2 ** (-790 / 1_200));
        assert.deepEqual([...live].map((v) => v.path), [
            'audio/sfx/1018868649.wav', 'audio/sfx/987499740.wav', 'audio/sfx/346886104.wav', 'audio/sfx/992228374.wav',
        ]);
        attack.update(boss, 'BigDamageBack', 1);
        const reaction = [...live].at(-1);

        assert.equal(reaction.path, 'audio/sfx/945721783.wav');
        assert.equal(reaction.pitch, 2 ** (-730 / 1_200));
        assert.ok(Math.abs(20 * Math.log10(reaction.volume) + 30) < 0.01, 'the stagger grunt keeps the same −30 dB event level');
        assert.deepEqual(reaction.effects, { reverb: { room: 0.7, wet: 0.35 } });
        attack.update(boss, 'Hammer', null, { action: 3_026, previous: -1, frame: 0 });
        attack.update(boss, 'Hammer', null, { action: 3_026, previous: 128, frame: 129 });
        assert.deepEqual([...live].slice(-4).map((v) => v.path), [
            'audio/sfx/784028008.wav', 'audio/sfx/994829532.wav', 'audio/sfx/296583547.wav', 'audio/sfx/hammer-slam.wav',
        ]);
        assert.equal(rng.mock.callCount(), 10);
        audio.reset();
    });

    await t.test('under pressure old weapon tails give way to the score, speech, and close slam', (ctx) => {
        const rng = ctx.mock.method(Math, 'random', () => 0);
        const cues = audio.staffAudio(audio.playBark);

        audio.startPhase2();
        const [speech, score] = live;

        for (let i = 0; i < 32; i++) {
            cues.update(boss, 'Knife', null, { action: 3_024, previous: -1, frame: 28 });
        }

        cues.update(boss, 'Hammer', null, { action: 3_026, previous: -1, frame: 129 });
        assert.ok(speech.playing() && score.playing());
        assert.equal([...live].at(-1).path, 'audio/sfx/hammer-slam.wav');
        voiceLimit = 0;
        const draws = rng.mock.callCount();

        cues.update(boss, 'JumpAttack', 1);
        assert.equal(rng.mock.callCount(), draws + 1, 'a refused plunge still consumes its take draw');
        audio.playDeath();
        assert.equal(ducks.size, 0);
        audio.reset();
        audio.startPhase1();
        assert.equal(ducks.size, 0, 'a refused score must not silence native music');
        voiceLimit = 32;
        audio.reset();
    });

    const expected = new Map([
        [3_002, [0, 80]], [3_004, [0, 90]], [3_017, [0, 80]], [3_021, [0, 109]],
        [3_022, [0, 104]], [3_026, [71, 171]], [3_027, [0, 100]],
    ]);

    for (let action = 3_000; action <= 3_039; action++) {
        let frame = 0;
        const efforts = [];
        const cues = audio.staffAudio(() => efforts.push(frame));

        for (; frame <= 180; frame++) {
            cues.update(boss, `Z_Margit${action}`, null, { action, previous: frame - 1, frame });
        }

        assert.deepEqual(efforts, expected.get(action) ?? [], `213008000 markers for ${action}`);
        audio.reset();
    }

    const intro = audio.playIntro();

    assert.equal(intro.path, 'audio/intro.wav');
    assert.equal(intro.effects, undefined, 'baked-in dialogue must not double the hall send');
    const openingTheme = [...live].find((v) => v.path === 'audio/phase1.ogg');

    assert.ok(openingTheme?.loop && openingTheme.volume > 0);
    assert.equal(ducks.size, 1);
    audio.startPhase1();
    assert.ok(openingTheme.playing(), 'combat activation must not restart the opening music');
    const quiet = openingTheme.volume;

    intro.stop();

    for (const fn of listeners) {
        fn({ dt: 1 / 60 });
    }

    assert.ok(openingTheme.volume > quiet, 'the intro ending restores combat gain on the same stream');
    audio.reset();
    assert.equal(openingTheme.playing(), false, 'leaving the arena stops the theme');
    assert.equal(ducks.size, 0);
    audio.startPhase1();
    const first = [...live].find((v) => v.path === 'audio/phase1.ogg');
    const fullGain = first.volume;

    assert.ok(first.loop && first.volume > 0);
    assert.equal(ducks.size, 1);
    audio.playBark(boss);
    const bark = [...live].find((v) => v.actor === boss);

    assert.match(bark.path, /\/(224477165|282648422|1018868649|945721783)\.wav$/);
    assert.ok(bark.pitch >= 2 ** (-850 / 1_200) && bark.pitch <= 2 ** (-550 / 1_200));
    assert.ok(Math.abs(20 * Math.log10(bark.volume) + 30) < 0.01, 'effort sits 12 dB below the −18 dB cane');
    assert.deepEqual(bark.effects, { reverb: { room: 0.7, wet: 0.35 } }, 'the grunt carries the hall send');
    const staff = audio.staffAudio(audio.playBark);
    /**
     * Select the active effects, excluding speech and score.
     *
     * @returns {Array<TestVoice>} Effect voices in playback order.
     */
    const sfx = () => [...live].filter((v) => v !== bark && v.path.startsWith('audio/sfx/'));

    staff.update(boss, 'WeaponAttackChance', 1);

    for (let i = 0; i < 67; ++i) {
        staff.update(boss, 'WeaponAttackChance', 0.5);
    }

    assert.match(sfx()[0].path, /\/(222294734|534302974|434377978)\.wav$/);

    for (let i = 0; i < 7; ++i) {
        staff.update(boss, 'WeaponAttackChance', 0.5);
    }

    assert.match(sfx()[1].path, /\/(901459799|262191351|986906444)\.wav$/);
    const swings = sfx();

    staff.update(boss, 'BigDamageBack', 1);
    assert.equal(bark.playing(), false, 'a hit reaction interrupts the quieter attack effort');
    assert.match(sfx()[2].path, /\/(224477165|282648422|1018868649|945721783)\.wav$/);
    assert.ok(sfx()[2].pitch >= 2 ** (-850 / 1_200) && sfx()[2].pitch <= 2 ** (-550 / 1_200));
    audio.startPhase2();
    const line = [...live].find((v) => v.path === 'audio/transition.wav');
    const music = [...live].find((v) => v.path === 'audio/phase2.ogg');

    assert.ok(line && music.loop && music.volume > 0 && music.volume < fullGain);
    assert.equal(first.playing(), false);
    assert.equal(ducks.size, 1, 'changing tracks must not stack suppression');

    for (const swing of swings) {
        assert.ok(swing.playing() && swing.volume > 0 && swing.volume < 1, 'ongoing swings duck instead of cutting off');
        swing.stop();
    }

    audio.playTransition();
    audio.startPhase2();
    audio.playBark(boss);
    staff.update(boss, 'JumpAttack', 1);

    for (let i = 0; i < 5; ++i) {
        staff.update(boss, 'JumpAttack', 1);
    }

    const jump = sfx();

    assert.equal(jump.length, 4);
    assert.match(jump[0].path, /\/(184450458|866125569)\.wav$/);
    assert.match(jump[1].path, /^audio\/sfx\/(784028008|393390108)\.wav$/);
    assert.match(jump[2].path, /^audio\/sfx\/(73208393|994829532)\.wav$/);
    assert.match(jump[3].path, /^audio\/sfx\/(296583547|311076231)\.wav$/);
    assert.ok(jump.every((voice) => voice.volume > 0 && voice.volume < 1));
    assert.ok(live.size === 6 && live.has(line) && live.has(music));
    line.stop();
    const ducked = music.volume;

    for (const fn of listeners) {
        fn({ dt: 0.1 });
    }

    assert.ok(music.volume > ducked && music.volume < fullGain, 'speech gives way to the score gradually');

    for (const fn of listeners) {
        fn({ dt: 0.5 });
    }

    assert.equal(music.volume, fullGain, 'return to full score gain after the phase line');
    assert.ok(jump.every((voice) => voice.volume === 1));
    staff.update(boss, 'JumpAttack', 1);
    assert.deepEqual(sfx(), jump, 'landing must not replay after speech');

    for (const voice of jump) {
        voice.stop();
    }

    staff.update(boss, 'WeaponTripleAttack', 1);

    for (let i = 0; i < 192; ++i) {
        staff.update(boss, 'WeaponTripleAttack', 1);
    }

    assert.match(sfx()[3].path, /\/(901459799|262191351|986906444)\.wav$/);
    assert.match(sfx()[4].path, /^audio\/sfx\/(73208393|994829532)\.wav$/);
    assert.match(sfx()[5].path, /^audio\/sfx\/(296583547|311076231)\.wav$/);
    staff.update(boss, 'WeaponTripleAttack', 1);
    assert.equal(sfx().length, 6, 'one shared impact on the E1 crossing only');
    audio.playDeath();
    assert.equal(ducks.size, 0);
    audio.playBark(boss);
    assert.deepEqual([...live].map((v) => [v.path, v.actor]), [['audio/death.wav', undefined]]);
    audio.reset();
    audio.startPhase2();
    const speech = [...live].find((v) => v.path === 'audio/transition.wav');
    const hammer = audio.staffAudio(audio.playBark);

    hammer.update(boss, 'Z_MargitHammer3026', null, { action: 3_026, previous: -1, frame: 128.5 });
    hammer.update(boss, 'Z_MargitHammer3026', null, { action: 3_026, previous: 128.5, frame: 129.5 });
    const slam = sfx().find((v) => v.path === 'audio/sfx/hammer-slam.wav');

    assert.ok(slam && !slam.actor && speech.playing());
    assert.ok(slam.volume > sfx()[0].volume && slam.volume < 1, 'close impact stays above ducked world effects');
    speech.stop();

    for (const fn of listeners) {
        fn({ dt: 0.5 });
    }

    assert.equal(slam.volume, 1);
    audio.reset();
    audio.startPhase2();
    const lethal = audio.staffAudio(audio.playBark);

    lethal.update(boss, 'Z_MargitHammer3026', null, { action: 3_026, previous: -1, frame: 129 });
    const lethalSlam = sfx().find((v) => v.path === 'audio/sfx/hammer-slam.wav');

    lethal.clear();
    audio.playVictory();
    assert.equal(ducks.size, 0);
    assert.deepEqual([...live].map((v) => v.path), ['audio/sfx/hammer-slam.wav', 'audio/victory.wav'],
        'a lethal slam must ring out over victory while other weapon sounds stop');
    assert.ok(lethalSlam.playing() && lethalSlam.volume > 0 && lethalSlam.volume < 1);
    assert.equal(listeners.size, 0, 'no speech watcher delays the victory or rematch');
    audio.reset();
    audio.playIntro();
    audio.startPhase1();
    assert.deepEqual([...live].map((v) => v.path), ['audio/intro.wav', 'audio/phase1.ogg']);
    audio.reset();
    assert.equal(ducks.size, 0);
    assert.equal(live.size, 0);
    assert.equal(listeners.size, 0);
    assert.equal(loads.length, warmed, 'the opening warmed combat layers, both phases and both endings before their first use');
    assert.equal(loads.length, new Set(loads).size, 'each recording is cached across resets');
});
