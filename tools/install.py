"""Install verified local resources or check sources in a closed, disposable Longshot profile. Never launches a game."""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

import release
from motion_inputs import CHANGED, ORIGINAL, PACK, PACK_22586AA

MOD_ID = 'notmike101/elden-ring-hyrule'
RECEIPT = '.margit-install.sha256'
TOOLS = Path(__file__).resolve().parent
VISUALS = ['node', TOOLS / 'visuals/build.mjs', '--runtime']
INPUT_HINT = 'Use --assets ROOT with converted files under ROOT/overlay. Run python tools/install.py inputs for the complete list.'


def builder_path(explicit):
    if explicit:
        return Path(explicit).resolve(strict=True)
    base = Path(os.environ['LOCALAPPDATA'])
    library = json.loads((base / 'LongshotLauncher/library.json').read_text(encoding='utf-8-sig'))
    return (base / 'Longshot/data/versions' / library['default'] / 'Longshot.exe').resolve(strict=True)


def installed(builder, profile):
    data = subprocess.check_output([builder, 'mod', '--profile', profile, '--output', 'json', 'installed'])
    result = json.loads(data)['result']
    if result['list']['state'] == 'not-a-list':
        raise ValueError('Invalid profile list. No installation can be verified.')
    return [m for m in result['mods'] if m['id'] == MOD_ID and m['state'] != 'missing']


def digest(directory):
    result = hashlib.sha256()
    for path in sorted(directory.rglob('*')):
        if path.resolve() != path or path.is_symlink():
            raise ValueError(f'Redirected install entry: {path}')
        if path == directory / RECEIPT:
            continue
        result.update(path.relative_to(directory).as_posix().encode() + b'\0')
        if path.is_file():
            with path.open('rb') as stream:
                result.update(hashlib.file_digest(stream, 'sha256').digest())
        elif not path.is_dir():
            raise ValueError(f'Unexpected file type: {path}')
    return result.hexdigest()


def target(profile):
    folder = profile / 'mods/margit-private'
    if folder.resolve() != folder or folder.is_symlink():
        raise ValueError(f'Redirected install path: {folder}')
    if folder.exists():
        receipt = folder / RECEIPT
        if not receipt.is_file() or digest(folder) != receipt.read_text(encoding='ascii'):
            raise ValueError(f'Unowned or edited files at {folder}. Move them aside manually.')
    return folder


def publish(profile, stage, builder):
    folder = target(profile)
    if (folder / 'romfs').exists() and not (stage / 'romfs').exists():
        raise ValueError('Refusing to replace a private installation with sources. Use a separate profile.')
    before = installed(builder, profile)
    if before and (not folder.exists() or len(before) != 1):
        raise ValueError(f'Another {MOD_ID} is present. Use a separate profile.')
    fingerprint = digest(stage)
    if folder.exists() and (folder / RECEIPT).read_text(encoding='ascii') == fingerprint:
        if len(before) != 1 or before[0]['manifest_problem']:
            raise ValueError('Longshot cannot resolve this installation')
        return
    (stage / RECEIPT).write_text(fingerprint, encoding='ascii')
    folder.parent.mkdir(exist_ok=True)
    # Keep the last good folder outside mods/ until the builder has seen the replacement.
    backup = None
    if folder.exists():
        backup = Path(tempfile.mkdtemp(prefix='.margit-backup-', dir=profile)) / 'previous'
        folder.rename(backup)
    try:
        stage.rename(folder)
        try:
            current = installed(builder, profile)
            if len(current) != 1 or current[0]['manifest_problem'] or current[0]['state'] == 'broken':
                raise ValueError('Longshot rejected the staged installation')
        except BaseException:
            folder.rename(stage)
            raise
    except BaseException:
        if backup:
            backup.rename(folder)
            backup.parent.rmdir()
        raise
    if backup:
        shutil.rmtree(backup)
        backup.parent.rmdir()


def remove(profile):
    folder = target(profile)
    if folder.exists():
        shutil.rmtree(folder)


def audio_inputs():
    recipe = json.loads((TOOLS / 'margit-audio.json').read_text(encoding='utf-8'))
    for cue in ('intro', 'transition', 'death', 'victory', 'sfx/hammer-slam'):
        yield f'audio/{cue}.wav', 48000
    for groups in recipe['banks'].values():
        for group, ids in groups.items():
            if group in ('reactions', 'weapons', 'spectral', 'ground'):
                for media in ids:
                    yield f'audio/sfx/{media}.wav', recipe['reaction_rate'] if group == 'reactions' else 48000
    for track in recipe['music']:
        yield f'audio/{track}.ogg', 48000


def asset_inputs():
    for name in subprocess.check_output([*VISUALS, '--list'], text=True).splitlines():
        yield Path(name).relative_to('overlay')
    for name, _ in audio_inputs():
        yield Path(name)


def require_input(path):
    if not path.is_file() or path.resolve() != path or not 0 < path.stat().st_size <= 64 * 1024 ** 2:
        raise ValueError(f'Missing, redirected or invalid private input: {path}')


def input_hash(path):
    require_input(path)
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def check_motion_file(name, checksum):
    if name == PACK and checksum == PACK_22586AA:
        reason = 'the obsolete pack from 22586aa'
    elif checksum == ORIGINAL[name]:
        reason = 'a pre-motion file'
    else:
        return
    raise ValueError(f'{name} is {reason}. Use the preserved pre-motion transfer, not an upgraded overlay. '
                     'Run python tools/motion.py --authorized ORIGINAL/overlay NEW/overlay in a new destination. '
                     'Then install --assets NEW.')


def check_motion(romfs):
    for name in CHANGED:
        check_motion_file(name, input_hash(romfs / name))


def extract(source, assets):
    """Recover only the converted inputs from a local build, not its scripts or generated effects."""
    source = Path(os.path.abspath(source))
    assets = Path(os.path.abspath(assets))
    overlay = assets / 'overlay'
    if not all((source / directory).is_dir() for directory in ('art', 'audio', 'romfs')):
        raise ValueError(f'{source}: this kit requires pre-converted assets. A packed retail installation '
                         'alone is not supported. Point --source at the art, audio and romfs parent from '
                         'your authorized private conversion. See docs/private-inputs.md and '
                         'run python tools/install.py inputs for the required files.')
    if overlay.exists() or overlay.is_symlink():
        raise ValueError(f'{overlay} already exists. Choose a fresh destination.')
    if assets.resolve() != assets or assets.is_relative_to(source):
        raise ValueError('Choose a separate, non-redirected destination outside the private build.')
    assets.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.margit-extract-', dir=assets) as temp:
        stage = Path(temp) / 'overlay'
        for name in asset_inputs():
            path = source / name
            require_input(path)
            destination = stage / name
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(path, destination)
        stage.rename(overlay)
    return overlay


def checksums(assets):
    """Only open allowlisted paths, never destinations supplied by a checksum file."""
    for name in sorted(path.as_posix() for path in asset_inputs()):
        yield f'{input_hash(assets / "overlay" / name)}  overlay/{name}'


def transfer(source, assets):
    assets = Path(os.path.abspath(assets))
    if assets.exists() or assets.is_symlink():
        raise ValueError(f'{assets} already exists. Choose a fresh transfer directory.')
    if assets.resolve() != assets or assets.is_relative_to(source.resolve()):
        raise ValueError('Choose a non-redirected transfer directory outside the converted source.')
    assets.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=assets.parent) as work:
        stage = Path(work) / 'transfer'
        extract(source, stage)
        (stage / 'SHA256SUMS').write_text('\n'.join(checksums(stage)) + '\n', encoding='ascii', newline='\n')
        stage.rename(assets)


def verify_inputs(assets):
    assets = Path(os.path.abspath(assets))
    sums = assets / 'SHA256SUMS'
    if not sums.is_file() or sums.resolve() != sums or sums.stat().st_size > 64 * 1024:
        raise ValueError(f'Missing or invalid private transfer manifest: {sums}')
    lines = sums.read_text(encoding='ascii').splitlines()
    remaining = set(lines)
    if len(remaining) != len(lines):
        raise ValueError('Duplicate SHA256SUMS entries')
    allowed = {sums}
    for line in checksums(assets):
        name = line.split('  ', 1)[1]
        if line not in remaining:
            raise ValueError(f'Wrong or missing SHA-256 for {name}')
        remaining.remove(line)
        path = assets / name
        allowed.add(path)
        allowed.update(path.parents)
    if remaining:
        raise ValueError('Unexpected SHA256SUMS entries')
    for path in assets.rglob('*'):
        if path not in allowed:
            raise ValueError(f'Unexpected private transfer entry: {path}')


def check_audio(path, rate):
    if path.suffix == '.ogg':
        with path.open('rb') as stream:
            header = stream.read(44)
        if (not header.startswith(b'OggS') or header[28:40] != b'\x01vorbis\0\0\0\0\x02'
                or int.from_bytes(header[40:44], 'little') != rate or
                subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-xerror', '-f', 'ogg', '-i', path,
                                '-map', '0:a:0', '-f', 'null', '-']).returncode):
            raise ValueError(f'expected a decodable stereo Ogg Vorbis track at {rate} Hz')
        return
    channels = (1,) if path.parent.name == 'sfx' else (1, 2)
    expected = f'expected {rate} Hz {"mono" if len(channels) == 1 else "mono or stereo"} PCM16 WAV with complete audio frames'
    try:
        with wave.open(str(path), 'rb') as stream:
            if (stream.getnchannels() not in channels or stream.getsampwidth() != 2
                    or stream.getframerate() != rate or not stream.getnframes()):
                raise ValueError(expected)
            stream.setpos(stream.getnframes() - 1)
            if len(stream.readframes(1)) != 2 * stream.getnchannels():
                raise ValueError(expected)
    except (EOFError, RuntimeError, wave.Error) as error:
        raise ValueError(expected) from error


def stage_private(assets, stage):
    root = Path(os.path.abspath(assets)) / 'overlay'
    if not root.is_dir() or root.resolve() != root:
        raise ValueError(f'{root}: missing or redirected overlay directory')
    for name, rate in audio_inputs():
        path, destination = root / name, stage / name
        if not path.is_file() or path.resolve() != path or path.stat().st_size > 64 * 1024 ** 2:
            raise ValueError(f'{path}: missing, redirected or larger than 64 MiB')
        destination.parent.mkdir(exist_ok=True, parents=True)
        shutil.copyfile(path, destination)
        try:
            check_audio(destination, rate)
        except (OSError, ValueError) as error:
            raise ValueError(f'{path}: {error}') from error
    subprocess.run([*VISUALS, '--authorized', '--assets', assets, '--output', stage], check=True)
    check_motion(stage / 'romfs')
    subprocess.run(['node', TOOLS / 'forge.mjs', stage / 'art'], check=True)


def install(profile, builder, assets=None):
    with tempfile.TemporaryDirectory(prefix='.margit-stage-', dir=profile) as work:
        stage = Path(work) / 'encounter'
        release.stage(stage)
        if assets is not None:
            try:
                stage_private(assets, stage)
            except (OSError, ValueError, subprocess.CalledProcessError) as error:
                raise ValueError(f'{error}\n{INPUT_HINT}') from error
        subprocess.run([builder, 'mod', '--profile', profile, 'check', stage], check=True)
        publish(profile, stage, builder)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('inputs', 'extract', 'transfer', 'verify-inputs', 'install', 'install-source', 'remove'))
    parser.add_argument('--source', type=Path, help='Your converted local folder containing art, audio and romfs')
    parser.add_argument('--profile', type=Path, help='Existing disposable profile directory')
    parser.add_argument('--assets', type=Path, help='Parent directory of the converted overlay')
    parser.add_argument('--authorized', action='store_true', help='Confirm you have permission to use the supplied resources')
    parser.add_argument('--builder', default=os.getenv('LONGSHOT_BUILDER'))
    args = parser.parse_args()
    if args.action == 'verify-inputs':
        if not args.assets or args.authorized or args.source or args.profile:
            parser.error('Use verify-inputs --assets ROOT.')
        verify_inputs(args.assets)
        print('Private transfer inventory and SHA-256 hashes match.')
        return
    if args.action in ('extract', 'transfer', 'install'):
        if not args.assets or not args.authorized:
            parser.error(f'{args.action} requires --authorized and --assets ROOT.')
    elif args.assets or args.authorized:
        parser.error('--authorized and --assets apply only to extract, transfer and install.')
    if args.action in ('extract', 'transfer'):
        if not args.source or args.profile:
            parser.error(f'Use {args.action} --source BUILD without --profile.')
        if args.action == 'transfer':
            transfer(args.source, args.assets)
            print(f'Created private transfer at {args.assets}. Do not redistribute.')
        else:
            print(f'Extracted private inputs to {extract(args.source, args.assets)}. Do not redistribute.')
        return
    if args.source and args.action != 'install':
        parser.error('--source applies only to extract, transfer and install.')
    if args.action == 'inputs':
        for name in asset_inputs():
            print(f'overlay/{name.as_posix()}')
        return
    if not args.profile:
        parser.error('--profile is required.')
    profile = args.profile.resolve(strict=True)
    if not profile.is_dir() or profile == (Path(os.environ['LOCALAPPDATA']) / 'Longshot/data/profiles/default').resolve():
        parser.error('Use an existing disposable profile, not the default profile.')
    if args.action == 'remove':
        remove(profile)
    else:
        if args.source:
            extract(args.source, args.assets)
        install(profile, builder_path(args.builder), args.assets)
        if args.assets:
            print('Installed the checked local overlay. The mod was not enabled or tested in-game. Do not redistribute it.')
        else:
            print('Verified source-only installation. Private resources are absent. Do not enable it.')


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as error:
        sys.exit(f'Installation failed: {error}')
