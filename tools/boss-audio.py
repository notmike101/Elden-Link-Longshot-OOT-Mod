"""Build a private, content-addressed Longshot audio folder from loose Wwise inputs.

Python 3.11+, FFmpeg with libvorbis and vgmstream-cli r2168 on PATH:
  python tools/boss-audio.py ../LooseExport --recipe tools/margit-audio.json

Pass the folder containing sd/ (or the install root if Game/sd/ has loose audio).
The last output line names the private .local folder. No installer, network access,
archive decryption, source writes, or copying into the public build. Do not ship
this folder. Supply a separate trusted JSON recipe per boss. Dialogue arrays list
ordered English WEM IDs; music maps names to full stereo WEMs. English banks use
named barks (-12 dB), numeric reaction IDs (unity), and numeric weapon, spectral,
ground and other_surfaces IDs (-18 dB). Numeric clips go under audio/sfx/.
For Margit, dialogue_mix restores the voice bank's take levels and explicit room
sends. Keep the decoded source takes dry: this pass renders one stereo return
across the entire line. reaction_rate oversamples the four variable-pitch efforts
without changing their speed; the adapter selects the final pitch at playback.
hammer_slam combines two installed weapon takes into a close impact.
"""
import argparse
import hashlib
import json
import math
import random
import re
import shutil
import struct
import subprocess
import tempfile
import wave
from pathlib import Path


def bank_streams(path):
    # vgmstream uses one-based DIDX order, not the Wwise media ID or sorted order.
    with path.open('rb') as source:
        if source.read(4) != b'BKHD':
            raise ValueError(f'Not a Wwise bank: {path}')
        source.seek(0)
        while header := source.read(8):
            tag, size = struct.unpack('<4sI', header)
            if tag == b'DIDX':
                data = source.read(size)
                if len(data) != size or size % 12:
                    raise ValueError(f'Bad DIDX length in {path}')
                return {row[0]: i for i, row in enumerate(struct.iter_unpack('<III', data), 1)}
            source.seek(size, 1)
    raise ValueError(f'No embedded Wwise media index: {path}')


def name(value):
    if not re.fullmatch(r'[a-zA-Z0-9_-]+', value):
        raise ValueError(f'Invalid cue or bank name: {value!r}')
    return value


def digest(folder):
    result = hashlib.sha256()
    for entry in sorted(folder.rglob('*')):
        if entry.is_file():
            result.update(entry.relative_to(folder).as_posix().encode())
            with entry.open('rb') as f:
                result.update(hashlib.file_digest(f, 'sha256').digest())
    return result.hexdigest()


def room_response(work, mix):
    """Approximate init.bnk's AkRoomVerb 846821011 with a deterministic stereo FIR."""
    frames = round(48000 * mix['decay_s'])
    impulse = bytearray(frames * 8)
    rng = random.Random(28)
    side = mix['width_deg'] / 180
    energy = 0
    # Coefficients for a diffuse return, not a noise layer added to the recording.
    left = right = 0
    for i in range(70 * 48, frames):
        t = (i - 70 * 48) / frames
        level = 10 ** (-3 * t)
        high = 10 ** (-3 * t * (mix['hf_damping'] - 1))
        a, b = rng.uniform(-1, 1), rng.uniform(-1, 1)
        left += 0.4 * (a - left)
        right += 0.4 * (b - right)
        wet_l = level * (left + high * (a - left))
        wet_r = level * (right + high * (b - right))
        mid = (wet_l + wet_r) * (1 - side) / 2
        wet_l, wet_r = mid + side * wet_l, mid + side * wet_r
        energy += (wet_l ** 2 + wet_r ** 2) / 2
        struct.pack_into('<ff', impulse, i * 8, wet_l, wet_r)
    gain = 10 ** (mix['late_db'] / 20) / math.sqrt(energy)
    for i, (wet_l, wet_r) in enumerate(struct.iter_unpack('<ff', impulse)):
        struct.pack_into('<ff', impulse, i * 8, gain * wet_l, gain * wet_r)
    # The bank specifies reflection pattern 28, not its internal tap positions.
    for i, delay in enumerate((29, 38, 47, 59, 71, 83, 98, 115)):
        gain = 0.47 * 0.89 ** i
        struct.pack_into('<f', impulse, delay * 48 * 8, gain)
        struct.pack_into('<f', impulse, (delay * 48 + 127) * 8 + 4, -gain if i % 2 else gain)
    path = work / 'room.f32'
    path.write_bytes(impulse)
    return path


def mix_dialogue(raw, target, takes, mix, room, ffmpeg):
    """Render dry and auxiliary buses together, retaining every source frame."""
    graph = [f'[0:a]asplit={len(takes)}' + ''.join(f'[t{i}]' for i in range(len(takes)))]
    start = 0
    for i, (media, count) in enumerate(takes):
        params = mix['takes'][str(media)]
        # Wwise LPF 30 is a control value, not Hz. Use a two-pole 4.8 kHz approximation.
        tone = f',lowpass=f={params["lowpass_hz"]}' if 'lowpass_hz' in params else ''
        send = 10 ** (params['room_db'] / 20) if 'room_db' in params else 0
        graph.append(f'[t{i}]atrim=start_sample={start}:end_sample={start + count},'
                     f'asetpts=PTS-STARTPTS,volume={params["gain_db"]}dB{tone},'
                     f'pan=stereo|c0=c0|c1={send}*c0[p{i}]')
        start += count
    # Join before convolution so the room continues across take boundaries.
    graph.extend([
        ''.join(f'[p{i}]' for i in range(len(takes))) +
        f'concat=n={len(takes)}:v=0:a=1,channelsplit=channel_layout=stereo[d][s]',
        '[d]pan=stereo|c0=c0|c1=c0[dry]',
        '[s]pan=stereo|c0=c0|c1=c0[send]',
        '[send][1:a]afir=irnorm=-1,bass=f=300:g=-6:w=1:t=q,'
        'equalizer=f=800:g=-7.5:w=0.1:t=q,treble=f=3000:g=-6:w=1:t=q,'
        f'afade=t=out:ss={start - 4800}:ns=4800[wet]',
        '[dry][wet]amix=inputs=2:normalize=0:duration=first',
    ])
    subprocess.run([ffmpeg, '-nostdin', '-v', 'error', '-n', '-i', raw, '-f', 'f32le',
                    '-ar', '48000', '-ac', '2', '-i', room, '-filter_complex', ';'.join(graph),
                    '-c:a', 'pcm_s16le', target], check=True)


def mix_hammer(sfx, takes, ffmpeg):
    """Keep the crack on sample zero and pitch the low body down separately."""
    graph = (
        '[0:a]asetrate=43200,aresample=48000,highpass=f=550,equalizer=f=2400:t=q:w=1.3:g=3,'
        'volume=4.6,afade=t=out:st=0.012:d=0.21:curve=cub[crack];'
        '[1:a]asetrate=33600,aresample=48000,highpass=f=36,lowpass=f=340,'
        'volume=6.3,afade=t=out:st=0.015:d=0.67:curve=cub[body];'
        '[crack][body]amix=inputs=2:normalize=0,atrim=duration=0.69,'
        'alimiter=limit=0.40:attack=2:release=25:level=0:latency=1'
    )
    subprocess.run([ffmpeg, '-nostdin', '-v', 'error', '-n',
                    '-i', sfx / f'{takes["crack"]:d}.wav', '-i', sfx / f'{takes["body"]:d}.wav',
                    '-filter_complex', graph, '-c:a', 'pcm_s16le', sfx / 'hammer-slam.wav'], check=True)


def generate(sd, recipe, work, decoder, ffmpeg):
    output = work / 'audio'
    (output / 'sfx').mkdir(parents=True)

    def decode(src, wav, *options):
        if not src.is_file():
            raise FileNotFoundError(f'Missing loose source: {src}')
        subprocess.run([decoder, '-i', *options, '-o', wav, src],
                       check=True, stdout=subprocess.DEVNULL, cwd=work)

    def encode(src, dst, *options, rate=48000):
        subprocess.run([ffmpeg, '-nostdin', '-v', 'error', '-n', '-i', src,
                        '-ar', str(rate), *options, dst], check=True, cwd=work)

    def stream(base, media):
        if type(media) is not int or media <= 0:
            raise ValueError(f'Bad WEM ID: {media!r}')
        wav = work / f'{base.name}-{media}.wav'
        if not wav.exists():
            decode(base / 'wem' / str(media)[:2] / f'{media}.wem', wav)
        return wav

    english = sd / 'enus'
    mix = recipe.get('dialogue_mix')
    room = room_response(work, mix) if mix else None
    for cue, sequence in recipe['dialogue'].items():
        if not sequence:
            raise ValueError(f'Empty dialogue: {cue}')
        target = output / f'{name(cue)}.wav'
        process = mix and any(str(media) in mix['takes'] for media in sequence)
        raw = work / f'dry-{cue}.wav' if process else target
        takes = []
        with wave.open(str(raw), 'wb') as joined:
            joined.setparams((1, 2, 48000, 0, 'NONE', ''))
            for media in sequence:
                with wave.open(str(stream(english, media)), 'rb') as take:
                    if take.getparams()[:3] != (1, 2, 48000) or not take.getnframes():
                        raise ValueError(f'Expected 48 kHz mono PCM16 dialogue: {media}')
                    joined.writeframes(take.readframes(take.getnframes()))
                    takes.append((media, take.getnframes()))
        if process:
            mix_dialogue(raw, target, takes, mix, room, ffmpeg)
    for cue, media in recipe['music'].items():
        encode(stream(sd, media), output / f'{name(cue)}.ogg',
               '-ac', '2', '-c:a', 'libvorbis', '-q:a', '8', '-fflags', '+bitexact')

    gains = {'barks': -12, 'reactions': 0, 'weapons': -18, 'spectral': -18,
             'ground': -18, 'other_surfaces': -18}
    for bank, groups in recipe['banks'].items():
        path = english / f'{name(bank)}.bnk'
        streams = bank_streams(path)
        for group, takes in groups.items():
            gain = gains[group]
            clips = takes.items() if group == 'barks' else ((None, m) for m in takes)
            for cue, media in clips:
                if type(media) is not int or media not in streams:
                    raise ValueError(f'WEM {media!r} not found in {path}')
                dst = output / (f'{name(cue)}.wav' if cue else f'sfx/{media}.wav')
                raw = work / f'{bank}-{media}.wav'
                decode(path, raw, '-s', str(streams[media]), '-W', '4')
                volume = ['-af', f'volume={gain}dB'] if gain else []
                # More interpolation points for Longshot's variable-speed reaction playback.
                rate = recipe.get('reaction_rate', 48000) if group == 'reactions' else 48000
                encode(raw, dst, *volume, '-ac', '1', '-c:a', 'pcm_s16le', rate=rate)
    if 'hammer_slam' in recipe:
        mix_hammer(output / 'sfx', recipe['hammer_slam'], ffmpeg)
    return output


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('source', type=Path)
    parser.add_argument('--recipe', type=Path, default=Path(__file__).with_name('margit-audio.json'))
    parser.add_argument('--decoder', default='vgmstream-cli')
    args = parser.parse_args()
    source = args.source.resolve(strict=True)
    sd = source / 'sd'
    if not sd.is_dir():
        sd = source / 'Game' / 'sd'
    if not (sd / 'enus').is_dir():
        if (sd / 'sd.bhd').is_file():
            parser.error(f'Packed-only install: {sd}. Supply authorized loose sd/enus banks and WEMs.')
        parser.error(f'No sd/enus directory under {source} or its Game directory.')
    decoder, ffmpeg = shutil.which(args.decoder), shutil.which('ffmpeg')
    if not decoder or not ffmpeg:
        parser.error('Install vgmstream-cli (or use --decoder PATH) and FFmpeg with libvorbis.')
    if b'libvorbis' not in subprocess.check_output([ffmpeg, '-hide_banner', '-encoders']):
        parser.error('FFmpeg was built without the libvorbis encoder.')
    recipe = json.loads(args.recipe.read_text(encoding='utf-8'))
    base = (Path(__file__).resolve().parents[1] / '.local' / 'boss-audio').resolve()
    if base.is_relative_to(source) or base.is_relative_to(sd.resolve()):
        parser.error('Move this tool outside the source tree before generating audio.')
    base.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=base) as temp:
        output = generate(sd, recipe, Path(temp), Path(decoder).resolve(), Path(ffmpeg).resolve())
        key = digest(output)
        dest = base / key / 'audio'
        if dest.parent.is_symlink() or dest.parent.resolve().parent != base:
            raise ValueError(f'Unsafe output path: {dest.parent}')
        if dest.parent.exists():
            if not dest.is_dir() or digest(dest) != key:
                raise ValueError(f'Edited or incomplete output: {dest}. Move it aside first.')
        else:
            dest.parent.mkdir()
            output.rename(dest)
        print(dest)


if __name__ == '__main__':
    try:
        main()
    except (OSError, KeyError, ValueError, struct.error, wave.Error, subprocess.CalledProcessError) as exc:
        raise SystemExit(f'Audio conversion failed: {exc}') from exc
