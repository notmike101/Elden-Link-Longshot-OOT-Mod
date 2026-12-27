import { has } from 'longshot';
import type { Sound, Voice, Duck } from 'longshot';
import audio from 'longshot/audio';
import log from 'longshot/log';
import { tracks } from './tracks.ts';

type EventName = 'intro' | 'battle' | 'phase' | 'defeat';
const tones = {
    intro: audio.load('art/summon.wav'),
    phase: audio.load('art/break.wav'),
    defeat: audio.load('art/clear.wav'),
    signal: audio.load('art/signal.wav'),
};
const clips = new Map<string, Sound>();

for (const [name, path] of Object.entries(tracks)) {
    clips.set(name, audio.load(path, { stream: true }));
}

/** Coordinate encounter music, dialogue and telegraph tones for one attempt. */
export class Score {
    private line?: Voice;
    private bell?: Voice;
    private signal?: Voice;
    private music?: Voice;
    private duck?: Duck;
    private played = new Set<string>();

    /**
     * Play a milestone once, replacing any unfinished line.
     *
     * @param event - Milestone that selects the theme, tone and dialogue.
     * @returns Active dialogue duration in seconds, or zero if skipped or unavailable.
     */
    cue(event: EventName): number {
        if (this.played.has(event)) {
            return 0;
        }

        this.played.add(event);

        if (event === 'defeat') {
            this.stopMusic();
        }

        if (event === 'battle' || event === 'phase') {
            const theme = clips.get(event === 'phase' ? 'second' : 'theme');

            if (theme?.state() === 'ready') {
                this.music?.stop();
                this.music = theme.play({ loop: true, volume: 0.42 });
            }
        }

        if (event !== 'battle') {
            this.bell?.stop();
            this.bell = tones[event].play({ volume: 0.6 });
        }

        // A new milestone takes priority over an unfinished line.
        this.line?.stop();
        const clip = clips.get(event);

        if (clip?.state() === 'ready') {
            this.line = clip.play({ volume: 1 });
        } else if (clip) {
            log.warn('Unavailable cue', event, clip.failure());
        }

        this.mix();
        log.info('cue', event);

        return this.line?.playing() ? (clip?.duration() ?? 0) : 0;
    }

    /**
     * Replace the previous attack signal.
     *
     * @param pitch - Pitch multiplier for the warning tone.
     */
    tell(pitch: number) {
        this.signal?.stop();
        this.signal = tones.signal.play({ pitch, volume: 0.68 });
    }

    /** Lower the theme under dialogue and release game-audio ducking when idle. */
    mix() {
        const speech = this.line?.playing();

        if (this.music?.playing()) {
            this.music.setVolume(speech ? 0.16 : 0.42);
        }

        if (speech || this.music?.playing()) {
            if (!this.duck && has('audio.duck')) {
                this.duck = audio.duck({ gain: 0.12, attack: 0.25, release: 0.8 });
            }
        } else if (this.duck) {
            this.duck.release();
            this.duck = undefined;
        }
    }

    /** Stop the theme and any active attack signal. */
    private stopMusic() {
        this.music?.stop();
        this.music = undefined;
        this.signal?.stop();
    }

    /** Stop all voices, release ducking and allow milestones to play again. */
    reset() {
        this.stopMusic();
        this.line?.stop();
        this.line = undefined;
        this.bell?.stop();
        this.duck?.release();
        this.duck = undefined;
        this.played.clear();
    }
}
