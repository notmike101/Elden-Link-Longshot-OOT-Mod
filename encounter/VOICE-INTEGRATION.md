# Voice integration

The original cue sheet coupled private recordings to encounter events. This note preserves the lifecycle contract without the recordings, bank identifiers or dialogue. The current playback code lives in [margit-audio.ts](src/margit-audio.ts).

- Start the introduction only after the summon is valid. Combat can begin before the introduction finishes. Activation must not restart the music.
- Distinguish a phase reservation from the confirmed transition. A retry must not duplicate the transition cue.
- Resolve the result before selecting speech. The opponent's victory line belongs to Link's defeat. The death line belongs to a confirmed boss defeat.
- Stop combat sounds when the attempt disarms. Let accepted result speech finish unless a permitted skip or reset ends it.
- Check a fresh rematch for stale voices and restored game audio. Loading a file is not evidence that the player heard the intended cue.

See [event order and cleanup](ENCOUNTER-WIRING.md). The public repository does not include the private audio.
