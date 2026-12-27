import assert from 'node:assert/strict';
import test from 'node:test';
import { loadEntry, plays } from './entry-host.mjs';

const adapter = '../encounter/src/margit-audio.ts';

await loadEntry(adapter);
const audio = await import(adapter);
const boss = {};
const draw = 'audio/sfx/987499740.wav';
const withdraw = 'audio/sfx/289868371.wav';
const swing = /\/(733712147|992228374|1028130196)\.wav$/;
const accent = /\/(346886104|524835877|616574718)\.wav$/;
const diagonal = /\/(222294734|534302974|434377978)\.wav$/;
const grass = /^audio\/sfx\/(296583547|311076231)\.wav$/;

test('throw audio requires confirmed progress and leads both projectile releases', () => {
    audio.reset();
    plays.length = 0;
    const cues = audio.staffAudio(audio.playBark);
    const name = 'Z_MargitThrow';

    cues.update(boss, name, 60);
    cues.update(boss, name, 60);
    assert.deepEqual(plays, []);
    cues.update(boss, name, null, { action: 3_017, previous: -1, frame: 20.9 });
    assert.match(plays[0], /\/(224477165|282648422|1018868649|945721783)\.wav$/);
    assert.equal(plays[1], draw);
    assert.match(plays[2], accent);
    assert.equal(plays.length, 3);
    cues.update(boss, name, null, { action: 3_017, previous: 20.9, frame: 21 });
    assert.match(plays[3], swing);
    cues.update(boss, name, null, { action: 3_017, previous: 21, frame: 23 });
    assert.equal(plays.length, 4);
    cues.update(boss, name, null, { action: 3_017, previous: 23, frame: 47 });
    assert.equal(plays[4], draw);
    assert.match(plays[5], swing);
    cues.update(boss, name, null, { action: 3_017, previous: 47, frame: 53 });
    assert.equal(plays.length, 6);
    cues.update(boss, name, null, { action: 3_017, previous: -1, frame: 4 });
    assert.match(plays[6], /\/(224477165|282648422|1018868649|945721783)\.wav$/);
    assert.equal(plays[7], draw);
    cues.update(boss, name, null);
    cues.update(boss, name, null, { action: 3_017, previous: 4, frame: 47 });
    assert.equal(plays.length, 8, 'losing pose confirmation cancels the old throw even if the slot still matches');
    cues.clear();
});

test('interruption cancels pending sword cues; a fresh continuation owns the late cane', () => {
    audio.reset();
    plays.length = 0;
    const cues = audio.staffAudio(audio.playBark);
    const sword = 'Z_MargitSword3030';
    const continuation = 'Z_MargitSword3033';

    cues.update(boss, sword, 0, { action: 3_030, previous: -1, frame: 22 });
    assert.equal(plays.length, 4, 'sword starts without a grunt');
    assert.match(plays[0], accent);
    assert.equal(plays[1], draw);
    assert.match(plays[2], swing);
    assert.match(plays[3], /\/(22711640|60284457)\.wav$/);
    cues.update(boss, 'Stun_St', 1);
    plays.length = 0;
    cues.update(boss, sword, 60, { action: 3_030, previous: 22, frame: 72 });
    assert.deepEqual(plays, []);
    cues.update(boss, continuation, 1, { action: 3_033, previous: -1, frame: 31 });
    assert.equal(plays[2], withdraw);
    assert.match(plays[4], /^audio\/sfx\/(901459799|262191351|986906444)\.wav$/);
    assert.equal(plays.length, 5, 'the continuation has no grunt either');
    cues.update(boss, continuation, 1, { action: 3_033, previous: 31, frame: 32 });
    assert.match(plays[5], grass);
    assert.match(plays[6], /^audio\/sfx\/(281914278|350555200)\.wav$/);
    cues.update(boss, continuation, 1, { action: 3_033, previous: 32, frame: 70 });
    assert.equal(plays.length, 7);
    cues.update(boss, continuation, 1, { action: 3_033, previous: 70, frame: 71 });
    assert.equal(plays[7], 'audio/sfx/387587408.wav');
    cues.clear();
    cues.update(boss, sword, null, { action: 3_030, previous: -1, frame: 8 });
    assert.equal(plays.length, 8);
});

test('hammer impacts share one frame and reset invalidates the old attempt', () => {
    for (const [action, impact] of [[3_026, 129], [3_027, 58]]) {
        audio.reset();
        plays.length = 0;
        const cues = audio.staffAudio(audio.playBark);
        const name = `Z_MargitHammer${action}`;

        cues.update(boss, name, null, { action, previous: -1, frame: impact - 1 });
        assert.ok(!plays.includes('audio/sfx/hammer-slam.wav'), 'root touchdown must not fire the slam');
        plays.length = 0;
        cues.update(boss, name, null, { action, previous: impact - 1, frame: impact });
        assert.match(plays[0], /^audio\/sfx\/(784028008|393390108)\.wav$/);
        assert.match(plays[1], /^audio\/sfx\/(73208393|994829532)\.wav$/);
        assert.match(plays[2], grass);
        const expected = action === 3_026 ? ['audio/sfx/hammer-slam.wav'] : [];

        assert.deepEqual(plays.slice(3), expected, 'only the phase change adds a close impact');
        cues.update(boss, name, 100, { action, previous: impact, frame: impact });
        assert.equal(plays.length, 3 + expected.length);
        audio.reset();
        cues.update(boss, name, null, { action, previous: impact, frame: 150 });
        assert.equal(plays.length, 3 + expected.length);
    }
});

test('knife draws once, swings twice and withdraws without a staff impact', () => {
    audio.reset();
    plays.length = 0;
    const cues = audio.staffAudio(audio.playBark);

    const knife = 'Z_MargitKnife3014';

    cues.update(boss, knife, null, { action: 3_014, previous: -1, frame: 2 });
    assert.deepEqual(plays, [], 'knife starts without a grunt');
    cues.update(boss, knife, null, { action: 3_014, previous: 2, frame: 12 });
    assert.deepEqual(plays, [draw]);
    cues.update(boss, knife, null, { action: 3_014, previous: 12, frame: 59 });
    assert.equal(plays[0], draw);
    assert.match(plays[1], diagonal);
    assert.match(plays[2], diagonal);
    assert.equal(plays[3], withdraw);
    assert.equal(plays.length, 4);
    cues.clear();
});
