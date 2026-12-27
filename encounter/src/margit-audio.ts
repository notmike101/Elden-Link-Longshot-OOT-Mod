// The public build imports this module too. Only a Margit cue opens the private recordings.
import { has } from 'longshot';
import type { Actor, Duck, PlayOptions, Sound, Subscription, Voice } from 'longshot';
import audio from 'longshot/audio';
import game from 'longshot/game';

const tracks = {
    phase1: 'audio/phase1.ogg',
    phase2: 'audio/phase2.ogg',
    slam: 'audio/sfx/hammer-slam.wav',
    transition: 'audio/transition.wav',
    victory: 'audio/victory.wav',
    death: 'audio/death.wav',
};
const takes = {
    reaction: [224_477_165, 282_648_422, 1_018_868_649, 945_721_783],
    diagonal: [222_294_734, 534_302_974, 434_377_978],
    returnSwing: [942_308_602, 611_883_669],
    drop: [807_534_563],
    plunge: [184_450_458, 866_125_569],
    cane: [901_459_799, 262_191_351, 986_906_444],
    landing: [784_028_008, 393_390_108],
    debris: [73_208_393, 994_829_532],
    // Play_c099806500, switch 450138726, _005_Grass (1150349822).
    ground: [296_583_547, 311_076_231],
    // Play_c213005002 is separate from both hammer layers.
    character: [281_914_278, 350_555_200],
    draw: [987_499_740],
    withdraw: [289_868_371],
    swing: [733_712_147, 992_228_374, 1_028_130_196],
    accent: [346_886_104, 524_835_877, 616_574_718],
    impact: [22_711_640, 60_284_457],
    lateCane: [387_587_408],
};
const recordings = new Map<string | number, Sound>();
const warmup = [...Object.values(tracks), ...Object.values(takes).flat()];
let nextRecording = 0;
let warming: Subscription | undefined;

/**
 * Skip a refused audio allocation without turning mixer pressure into a mod fault.
 *
 * @param request - Native audio or watcher request.
 * @returns Allocated handle, if available.
 */
function withinQuota<T>(request: () => T) {
    try {
        return request();
    } catch (error) {
        if (!(error instanceof Error && error.name === 'LimitError')) {
            throw error;
        }
    }
}

/**
 * Cache each handle immediately: Longshot retains it even if a later load is interrupted.
 *
 * @param id - Track path or effect number.
 * @returns Shared recording, possibly still decoding.
 */
function recording(id: string | number) {
    let sound = recordings.get(id);

    if (!sound) {
        const path = typeof id === 'number' ? `audio/sfx/${id}.wav` : id;

        sound = audio.load(path, path.endsWith('.ogg') ? { stream: true } : undefined);
        recordings.set(id, sound);
    }

    return sound;
}

/**
 * Queue the cue at its marker even if the opening was skipped before it warmed.
 *
 * @param id - Track path or effect number.
 * @param [options] - Native mix and pitch.
 * @param [actor] - Position owner for spatial sounds.
 * @returns Playback handle when the mixer has room.
 */
function play(id: string | number, options?: PlayOptions, actor?: Actor) {
    return withinQuota(() => {
        const sound = recording(id);

        return actor ? sound.playOn(actor, options) : sound.play(options);
    });
}

/** Pause preloading until the next summon. */
function stopWarming() {
    warming?.off();
    warming = undefined;
}

/** Spread the synchronous part of loading over the opening, without drawing variants. */
function warmNext() {
    const id = warmup[nextRecording];
    const loaded = withinQuota(() => recording(id));

    // Phase one is first in the queue: keep its cold load off the dialogue frame.
    if (loaded && id === tracks.phase1) {
        startPhase1();
    }

    if (!loaded || ++nextRecording === warmup.length) {
        stopWarming();
    }
}

const scoreVolume = 0.44;
const underSpeech = 0.16;
const weaponUnderSpeech = 0.34;
const slamUnderSpeech = 0.8;
// Play_c213008000 sits 12 dB below cane swings. Cane files already include −18 dB; efforts are unscaled.
const attackEffortVolume = 10 ** (-30 / 20);
/* ER's boss voice carries a hall send (init.bnk's AkRoomVerb 846821011, 3.5 s decay). The dialogue
 * files bake it in; the combat grunts are dry extracts, so they send to the engine's own reverb on
 * the mod bus: room maps that 3.5 s tail onto its 0.5–5 s scale, and wet stays under the dialogue
 * send so short grunts keep their dry dominance. Every sending voice gives this one shared room. */
const voiceEffects = { reverb: { room: 0.7, wet: 0.35 } };

let line: Voice | undefined;
let effort: Voice | undefined;
// A lethal hit retires the combat controller before the victory line starts.
let slam: Voice | undefined;
let reacting = false;
const weapons = new Set<Voice>();
let generation = 0;
let music: Voice | undefined;
let duck: Duck | undefined;
let restore: Subscription | undefined;
let transitioned = false;
let secondPhase = false;
let ended = false;

/**
 * Retire finished effects and optionally change the gain of active ones.
 *
 * @param [volume] - New gain for all surviving weapon voices.
 */
function mixWeapons(volume?: number) {
    for (const voice of weapons) {
        if (!voice.playing()) {
            weapons.delete(voice);
        } else if (volume !== undefined) {
            voice.setVolume(volume);
        }
    }
}

/**
 * Restore the mix on actual voice completion, including any load delay.
 */
function watchSpeech() {
    if (restore || (!music && !weapons.size) || !line?.playing()) {
        return;
    }

    let recovery = 0;

    restore = withinQuota(() => game.update.on(({ dt }) => {
        if (line?.playing()) {
            recovery = 0;

            return;
        }

        if (recovery === 0) {
            if (slam?.playing()) {
                slam.setVolume(1);
            }

            mixWeapons(1);
        }

        // Let the last syllable decay before the battle theme reaches full gain.
        recovery = Math.min(1, recovery + dt / 0.45);
        const gain = recovery * recovery * (3 - 2 * recovery);

        music?.setVolume(underSpeech * (1 - gain) + scoreVolume * gain);

        if (music && recovery < 1) {
            return;
        }

        restore?.off();
        restore = undefined;
    }));
}

/**
 * Free the single vocal channel for higher-priority dialogue.
 */
function stopEffort() {
    effort?.stop();
    effort = undefined;
    reacting = false;
}

/**
 * Retire the current controller and silence combat without ending dialogue.
 */
function stopCombat() {
    generation++;
    stopEffort();

    for (const voice of weapons) {
        voice.stop();
    }

    weapons.clear();
}

/**
 * Replace dialogue and duck the score and ongoing attacks.
 *
 * @param sound - Unplaced voice recording.
 * @returns Playback handle used by the encounter.
 */
function speak(sound: string) {
    stopEffort();
    line?.stop();
    line = play(sound);

    if (line?.playing()) {
        if (slam?.playing()) {
            slam.setVolume(slamUnderSpeech);
        }

        music?.setVolume(underSpeech);
        mixWeapons(weaponUnderSpeech);
    }

    watchSpeech();

    return line;
}

/**
 * Switch the looping score without changing the current dialogue.
 *
 * @param sound - Phase track.
 */
function startMusic(sound: string) {
    music?.stop();
    music = play(sound, { loop: true, volume: line?.playing() ? underSpeech : scoreVolume });

    if (!music) {
        duck?.release();
        duck = undefined;

        return;
    }

    if (!duck && has('audio.duck')) {
        duck = withinQuota(() => audio.duck({ gain: 0.12, attack: 0.25, release: 0.8 }));
    }

    watchSpeech();
}

/**
 * Play the full introduction on first entry and rematches.
 *
 * @returns New voice, if this is the first cue.
 */
function playIntro() {
    if (!ended && !line && !music) {
        const opening = speak('audio/intro.wav');

        if (opening && nextRecording < warmup.length) {
            warming = withinQuota(() => game.update.on(warmNext));
        }

        if (!warming || recordings.has(tracks.phase1)) {
            startPhase1();
        }

        return opening;
    }
}

/**
 * Start the opening score unless the fight has already advanced.
 */
function startPhase1() {
    if (!ended && !music && !transitioned) {
        startMusic(tracks.phase1);
    }
}

/**
 * Select one alternative for a single event.
 *
 * @param group - Available takes.
 * @returns Selected take.
 */
function variant(group: Array<number>) {
    // Even one-take groups consume a draw: combat selection shares this stream.
    return group[Math.floor(Math.random() * group.length)];
}

/**
 * Convert Play_c213008000's −700 ± 150 cents to a native playback rate.
 *
 * @returns Speed relative to the unpitched take.
 */
function effortPitch() {
    return 2 ** ((-850 + 300 * Math.random()) / 1_200);
}

/**
 * Play an attack effort only when no higher-priority voice is active.
 *
 * @param actor - Current boss.
 */
function playBark(actor: Actor) {
    if (ended || line?.playing() || effort?.playing()) {
        return;
    }

    reacting = false;
    effort = play(variant(takes.reaction), { near: 10, far: 50, pitch: effortPitch(), volume: attackEffortVolume, effects: voiceEffects }, actor);
}

type Layer = 'diagonal' | 'returnSwing' | 'drop' | 'plunge' | 'cane' | 'landing' | 'debris' | 'ground'
    | 'draw' | 'withdraw' | 'swing' | 'accent' | 'impact' | 'lateCane' | 'character' | 'slam';
type Marker = readonly [frame: number, layer: Layer | 'effort', dummy?: number];

// Gate 2 piecewise retime, in native slot-0 frames. B1 has no custom marker.
const single: Array<Marker> = [[35 * 43 / 45, 'diagonal'], [35 + 4 / 2.25, 'cane']];
const triple: Array<Marker> = [
    [46 + 31, 'returnSwing'],
    [142 + 44 * 36 / 39, 'drop'], [142 + 44 * 36 / 39, 'returnSwing'],
    [142 + 44 + 4 / 1.5, 'cane'], [142 + 50, 'debris', 12], [142 + 50, 'ground', 12],
];
const jump: Array<Marker> = [
    [0, 'plunge', 35], [3 + 5 / 3, 'landing', 12], [3 + 5 / 3, 'debris', 35], [3 + 5 / 3, 'ground', 35],
];

// Source samples at 30 Hz. Dummies 12 and 35 are R_Wand and L_Hammer; -1 means no dummy.
const spectralMarkers: Readonly<Record<number, ReadonlyArray<Marker>>> = {
    3_000: [[1, 'accent', 12], [34, 'returnSwing', 12], [64, 'accent', 12]],
    3_001: [[25, 'accent', 12], [43, 'diagonal', 20], [46, 'cane', 12], [75, 'accent', 12]],
    3_002: [[0, 'effort'], [69, 'accent', 12], [80, 'effort'], [98, 'returnSwing', 12], [114, 'accent', 12], [133, 'accent', 12]],
    3_003: [[0, 'accent', 12], [2, 'draw', 1], [20, 'diagonal', 20], [54, 'accent', 12], [55, 'withdraw', 1]],
    3_004: [
        [0, 'effort'], [17, 'withdraw', 1], [90, 'effort'], [110, 'returnSwing', 12],
        [113, 'cane', 12], [114, 'ground', 12], [149, 'lateCane', 12],
    ],
    3_005: [[5, 'accent', 12], [34, 'returnSwing', 12], [50, 'accent', 12], [69, 'accent', 12]],
    3_006: [[5, 'accent', 12], [42, 'returnSwing', 12]],
    3_007: [[19, 'accent', 12], [40, 'returnSwing', 12]],
    3_008: [[1, 'accent', 12], [45, 'returnSwing', 12], [49, 'cane', 12], [49, 'ground', 12], [93, 'lateCane', 12]],
    3_009: [
        [1, 'accent', 12], [5, 'draw', 1], [20, 'diagonal', 20],
        [66, 'accent', 12], [70, 'diagonal', 20], [102, 'withdraw', 1],
    ],
    3_010: [[7, 'draw', 1], [47, 'returnSwing', 12], [56, 'plunge', 35], [61, 'landing', 12], [61, 'ground', 12], [90, 'withdraw', 1]],
    3_011: [[5, 'accent', 12], [15, 'accent', 12], [21, 'returnSwing', 12], [58, 'accent', 12]],
    3_012: [[54, 'returnSwing', 12], [57, 'cane', 12], [58, 'accent', 12], [58, 'ground', 12], [93, 'lateCane', 12]],
    3_013: [
        [7, 'draw', 1], [56, 'plunge', 35], [59, 'landing', 12], [59, 'debris', 35], [59, 'ground', 35], [73, 'withdraw', 1],
    ],
    3_014: [[8, 'draw', 1], [26, 'diagonal', 20], [36, 'diagonal', 20], [59, 'withdraw', 1]],
    3_015: [[13, 'withdraw', 1], [54, 'returnSwing', 12], [57, 'cane', 12], [58, 'ground', 12], [82, 'lateCane', 12]],
    3_016: [[15, 'accent', 12], [24, 'returnSwing', 12], [60, 'accent', 12]],
    // Swings lead the projectile releases at 23 and 53.
    3_017: [
        [0, 'effort'], [4, 'draw', 1], [18, 'accent', 20], [21, 'swing', 20],
        [30, 'draw', 1], [47, 'swing', 20], [80, 'effort'],
    ],
    3_018: [[17, 'accent', 12], [27, 'returnSwing', 12], [42, 'accent', 12], [49, 'returnSwing', 12], [76, 'accent', 12]],
    3_019: [[27, 'returnSwing', 12], [57, 'returnSwing', 12]],
    3_020: [[36, 'drop', 12], [36, 'returnSwing', 12], [40, 'cane', 12], [41, 'debris', 12], [41, 'ground', 12]],
    3_021: [
        [0, 'effort'], [16, 'accent', 15], [79, 'drop', 12], [79, 'returnSwing', 12], [84, 'cane', 15],
        [84, 'debris', 12], [84, 'ground', 12], [109, 'effort'], [164, 'accent', 15],
    ],
    3_022: [
        [0, 'effort'], [33, 'drop', 12], [33, 'returnSwing', 12], [38, 'cane', 12], [42, 'accent', 12],
        [77, 'drop', 12], [77, 'returnSwing', 12], [85, 'accent', 12], [104, 'effort'],
    ],
    3_023: [[45, 'returnSwing', 12], [48, 'cane', 12], [49, 'ground', 12], [91, 'lateCane', 12]],
    3_024: [[28, 'swing', 40]],
    3_025: [[26, 'returnSwing', 12]],
    3_026: [
        [12, 'draw', 1], [27, 'accent', 12], [71, 'effort'], [71, 'plunge', 35], [123, 'plunge', 35],
        [129, 'landing', 35], [129, 'debris', 35], [129, 'ground', 35], [129, 'slam'],
        [130, 'accent', 12], [149, 'withdraw', 1], [171, 'effort'],
    ],
    3_027: [
        [0, 'effort'], [2, 'draw', 1], [3, 'accent', 12], [52, 'plunge', 35], [58, 'landing', 35],
        [58, 'debris', 35], [58, 'ground', 35], [59, 'accent', 12], [82, 'withdraw', 1], [100, 'effort'],
    ],
    3_029: [[51, 'returnSwing', 16], [54, 'cane', 12], [55, 'ground', 12], [119, 'lateCane', 12], [143, 'accent', 12]],
    3_030: [
        [2, 'accent', 12], [8, 'draw', 1], [19, 'swing', 25], [22, 'impact', 12],
        [36, 'accent', 12], [54, 'accent', 12], [56, 'withdraw', 1],
    ],
    3_031: [[4, 'draw', 1], [22, 'accent', 12], [29, 'returnSwing', 12], [30, 'swing', 25], [78, 'withdraw', 1]],
    3_032: [
        [2, 'draw', 1], [13, 'accent', 12], [23, 'swing', 25],
        [45, 'accent', 25], [54, 'accent', 25], [56, 'withdraw', 1],
    ],
    3_033: [
        [2, 'accent', 12], [14, 'swing', 25], [27, 'withdraw', 1], [28, 'returnSwing', 12],
        [31, 'cane', 12], [32, 'ground', 12], [32, 'character', -1], [71, 'lateCane', 12],
    ],
    3_034: [
        [5, 'draw', 1], [5, 'accent', 12], [34, 'swing', 25], [45, 'returnSwing', 12],
        [60, 'swing', 25], [83, 'returnSwing', 12], [112, 'withdraw', 1],
    ],
    3_035: [[3, 'accent', 12], [47, 'draw', 1], [103, 'swing', 25], [106, 'landing', 12], [137, 'withdraw', 1]],
    3_038: [[0, 'draw', 1], [9, 'diagonal', 20], [12, 'impact', 12], [54, 'withdraw', 1], [55, 'accent', 12]],
    3_039: [[0, 'draw', 1], [9, 'diagonal', 16], [29, 'diagonal', 20], [50, 'withdraw', 1]],
};

type SpectralProgress = {
    action: number;
    previous: number;
    frame: number;
};

/**
 * Keep the close impact centered over the positioned weapon layers.
 *
 * @param actor - Current boss.
 * @param layer - Recording group for this marker.
 */
function playWeapon(actor: Actor, layer: Layer) {
    mixWeapons();
    const speaking = line?.playing();

    if (layer === 'slam') {
        slam?.stop();
        slam = play(tracks.slam, { volume: speaking ? slamUnderSpeech : 1 });
    } else {
        const volume = speaking ? weaponUnderSpeech : 1;

        // Reserve three of Longshot's 32 voices for score, speech/effort and close impact.
        if (weapons.size >= 29) {
            const oldest = weapons.values().next().value;

            if (oldest) {
                oldest.stop();
                weapons.delete(oldest);
            }
        }

        const voice = play(variant(takes[layer]), { near: 10, far: 50, volume }, actor);

        if (voice) {
            weapons.add(voice);
        }
    }

    watchSpeech();
}

/**
 * Bind native staff and confirmed spectral progress to one combat attempt.
 *
 * @param bark - Encounter-owned attack effort request.
 * @returns Progress observer and teardown hook.
 */
function staffAudio(bark: (actor: Actor) => void) {
    const attempt = generation;
    let command = '';
    let frame = 0;
    let next = 0;
    let action: number | undefined;
    let markers: ReadonlyArray<Marker> = [];

    return {
        /**
         * Advance weapon cues only on observed body progress.
         *
         * @param actor - Current boss.
         * @param name - Active body command.
         * @param rate - Native staff clock increment.
         * @param [spectral] - Confirmed private clip and source sample.
         */
        update(actor: Actor, name: string, rate: number | null, spectral?: SpectralProgress) {
            if (ended || attempt !== generation) {
                return;
            }

            if (spectral) {
                if (spectral.previous < 0) {
                    command = name;
                    action = spectral.action;
                    markers = spectralMarkers[action] ?? [];
                    next = 0;
                } else if (command !== name || action !== spectral.action) {
                    return;
                }

                frame = spectral.frame;
            } else if (command !== name || action !== undefined) {
                // Loss of pose confirmation ends a spectral move even if its slot persists.
                command = name;
                action = undefined;
                frame = 0;
                next = 0;
                switch (name) {
                    case 'WeaponAttack':
                    case 'WeaponAttackChance':
                        markers = single;
                        break;
                    case 'WeaponTripleAttack':
                    case 'WeaponTripleAttackChance':
                        markers = triple;
                        break;
                    case 'JumpAttack':
                        markers = jump;
                        break;
                    default:
                        markers = [];
                }

                if ((name === 'BigDamageBack' || name === 'Stun_St')
                    && !line?.playing() && !(reacting && effort?.playing())) {
                    effort?.stop();
                    reacting = true;
                    effort = play(variant(takes.reaction), { near: 10, far: 50, pitch: effortPitch(), volume: attackEffortVolume, effects: voiceEffects }, actor);
                }
            } else {
                frame += rate ?? 0;
            }

            while (next < markers.length && frame >= markers[next][0]) {
                const [at, layer] = markers[next++];

                if (spectral && at <= spectral.previous) {
                    continue;
                }

                if (layer === 'effort') {
                    bark(actor);
                } else {
                    playWeapon(actor, layer);
                }
            }
        },
        /**
         * Stop only the owning attempt, never a newer rematch.
         */
        clear() {
            if (attempt === generation) {
                stopCombat();
            }
        },
    };
}

/**
 * Speak once whether the first hammer or the music switch arrives first.
 *
 * @returns New transition voice, if eligible.
 */
function playTransition() {
    if (ended || transitioned) {
        return;
    }

    transitioned = true;

    return speak(tracks.transition);
}

/**
 * Enter the second music phase once.
 */
function startPhase2() {
    if (ended || secondPhase) {
        return;
    }

    playTransition();
    secondPhase = true;
    startMusic(tracks.phase2);
}

/**
 * Stop the score and unregister its speech watcher.
 */
function stopMusic() {
    restore?.off();
    restore = undefined;
    music?.stop();
    music = undefined;
    duck?.release();
    duck = undefined;
}

/**
 * Let the impact ring out beneath the first result line.
 *
 * @param sound - Chosen terminal recording.
 * @returns New result voice, if not already resolved.
 */
function finish(sound: string) {
    if (ended) {
        return;
    }

    ended = true;
    stopWarming();
    stopCombat();
    stopMusic();

    return speak(sound);
}

/**
 * Play Margit's victory line after Link falls.
 *
 * @returns New result voice, if eligible.
 */
function playVictory() {
    return finish(tracks.victory);
}

/**
 * Play Margit's defeat line independently of the despawning actor.
 *
 * @returns New result voice, if eligible.
 */
function playDeath() {
    return finish(tracks.death);
}

/**
 * Stop playback for a map change or rematch while retaining cached sounds.
 */
function reset() {
    stopWarming();
    stopMusic();
    line?.stop();
    line = undefined;
    slam?.stop();
    slam = undefined;
    stopCombat();
    transitioned = false;
    secondPhase = false;
    ended = false;
}

export type { SpectralProgress };
export { playBark, playDeath, playIntro, playTransition, playVictory, reset, staffAudio, startPhase1, startPhase2 };
