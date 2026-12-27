"""Exercise a private install from the unpacked text kit with synthetic inputs only."""
import json
import re
import struct
import subprocess
import sys
import tempfile
import wave
from pathlib import Path
from zipfile import ZipFile

from PIL import Image


def compressed(payload):
    return subprocess.check_output(['node', '-e',
        "process.stdout.write(require('node:zlib').zstdCompressSync(require('node:fs').readFileSync(0)))"], input=payload)


def synthetic_overlay(root):
    art, models, textures = root / 'art', root / 'romfs/Model', root / 'romfs/Tex'
    for folder in (art, models, textures):
        folder.mkdir(parents=True)
    doc = json.dumps({'asset': {'version': '2.0'}, 'meshes': [{'primitives': [{}]}],
                      'buffers': [{'byteLength': 4}]}).encode()
    doc += b' ' * (-len(doc) % 4)
    glb = struct.pack('<4sIII4s', b'glTF', 2, len(doc) + 32, len(doc), b'JSON') + doc + struct.pack('<I4sI', 4, b'BIN\0', 0)
    model = 'M2611da7a_Margit'
    weapons = [model + kind for kind in ('Dagger', 'Sword', 'Hammer')]
    for name in weapons:
        (art / f'{name}.glb').write_bytes(glb)
        for kind in ('AO', 'Gold', 'Normal', 'Rough'):
            Image.new('RGB', (1, 1)).save(models / f'{name}_{kind}.png')
    for magic, paths in [
        (b'FRES', [models / f'{name}.{name}.bfres.zs' for name in [model, *weapons]]),
        (b'BNTX', [textures / f'{model}_{key}.bntx.zs' for key in ('AO', 'Cloth', 'ClothN', 'Rough', 'Solid', 'SolidN')]),
    ]:
        payload = magic + bytes(range(24)) + struct.pack('<I', 32)
        packed = compressed(payload)
        for path in paths:
            path.write_bytes(packed)


def runtime_overlay(root, kit):
    """Minimal format records with numbered joints and no mesh, motion or samples from games."""
    model = 'M2611da7a_Margit'
    models = root / 'romfs/Model'

    def put(path, data):
        if data[:4] == b'FRES':
            struct.pack_into('<I', data, 28, len(data))
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(compressed(data))

    def string(data, ptr, label):
        struct.pack_into('<Q', data, ptr, len(data))
        data.extend(struct.pack('<H', len(label)) + label.encode() + b'\0')

    rig = bytearray(480 + 88 * 301)
    rig[:4], rig[256:260], rig[384:388] = b'FRES', b'FMDL', b'FSKL'
    for offset, value in [(40, 256), (280, 384), (400, 480), (440, 301)]:
        struct.pack_into('<I', rig, offset, value)
    string(rig, 264, model)
    joints = ['Root', 'L_Spear', 'L_Dagger', 'L_Sword', 'L_Hammer', 'R_Wand', 'Weapon_R', 'Arm_2_R']
    for i in range(301):
        string(rig, 480 + 88 * i, joints[i] if i < len(joints) else f'joint{i}')
        struct.pack_into('<h', rig, 514 + 88 * i, 0 if i else -1)
    rig_path = models / f'{model}.{model}.bfres.zs'
    put(rig_path, rig)

    moves, staff, reactions, settles = json.loads(subprocess.check_output(['node', '--input-type=module', '-e',
        "import {spectral} from './encounter/src/margit-moves.ts';"
        "import {settles, staff, reactions} from './tools/visuals/runtime.mjs';"
        "console.log(JSON.stringify([spectral, [...staff], [...reactions], [...settles]]))"], cwd=kit))
    commands = sorted(move['command'] for move in moves)
    for bank, clips in [
        ('MargitFight_A0', [(name, 30) for name in staff]),
        ('Rct', [(name, 30) for name in reactions]),
        ('Sctl', [(name, 30) for name in settles]),
        ('Spc', [(move['command'][2:] + ('3017' if move['action'] == 3017 else ''), move['end']) for move in moves]),
    ]:
        data = bytearray(256 + 80 * len(clips) + 56 * len(joints))
        data[:4] = b'FRES'
        struct.pack_into('<I', data, 88, 256)
        struct.pack_into('<H', data, 226, len(clips))
        tracks = 256 + 80 * len(clips)
        for i, joint in enumerate(joints):
            string(data, tracks + 56 * i, joint)
        for i, (name, frames) in enumerate(clips):
            entry = 256 + 80 * i
            data[entry:entry+4] = b'FSKA'
            string(data, entry + 8, name)
            struct.pack_into('<I', data, entry + 40, tracks)
            struct.pack_into('<I', data, entry + 64, frames)
            struct.pack_into('<H', data, entry + 76, len(joints))
        put(models / f'M2611da7a_{bank}.anim.bfres.zs', data)
        if bank == 'Rct':
            wrong_clip = compressed(data.replace(b'Damage_B\0', b'WrongOne\0'))

    aliases = {'Z_ProbeQuickTurn': 180, 'Z_ProbeWalk': 66, 'Z_ResumeRun': 128,
               'Z_SettleCrouch': 287, 'Z_SettleHold': 288, 'Z_SettleIdle': 289, 'Z_SettleRise': 290}
    states = [f'State{i:02}' for i in range(45)] + commands + list(aliases)
    pool = 64 + 48 * len(states)
    graph = bytearray(pool)
    graph[:4] = b'ASB '
    struct.pack_into('<II', graph, 12, len(states), 64)
    struct.pack_into('<I', graph, 60, pool)
    for i, command in enumerate(states):
        struct.pack_into('<I', graph, 64 + 48 * i, len(graph) - pool)
        struct.pack_into('<I', graph, 64 + 48 * i + 44, aliases.get(command, 0))
        graph.extend(command.encode() + b'\0')
    graph.extend(b'MargitAction\0')
    put(root / 'romfs/AS/M2611da7a_Rct.root.asb.zs', graph)
    events = bytearray(360 + 24 * (len(moves) - 1))
    events[:4], events[312:324] = b'BFFH', b'AtCollision\0'
    struct.pack_into('<III', events, 288, 360, 0, len(moves) - 1)
    struct.pack_into('<I', events, 324, 312)
    struct.pack_into('<I', events, 356, 1)
    for i, action in enumerate(m['action'] for m in moves if m['action'] != 3017):
        key = 0x811c9dc5
        for byte in f'AsNode/{0x4d000000 + action:08x}-4110-4e1a-93a2-13491d08a9ed'.encode():
            key = ((key ^ byte) * 0x01000193) & 0xffffffff
        struct.pack_into('<I12xI', events, 360 + 24 * i, 324, key)
    put(root / 'romfs/AnimationEvent/AsNode/M2611da7a_Rct.root.baev.zs', events)

    for actor in ['Enemy_M2611da7a_MargitFight', 'Obj_M2611da7a_MargitDagger']:
        pack = bytearray(56)
        pack[:4], pack[20:24], pack[48:52] = b'SARC', b'SFAT', b'SFNT'
        pack.extend(f'Actor/{actor}.engine__actor__ActorParam.bgyml\0'.encode())
        start = len(pack)
        pack.extend(b'YB\x07\0M2611da7a_MargitFight_A0\0M2611da7a_Rct\0M2611da7a_Spc\0M2611da7a_Sctl\0M2611da7a_Rct.root.asb\0')
        struct.pack_into('<II', pack, 8, len(pack), start)
        struct.pack_into('<H', pack, 26, 1)
        struct.pack_into('<I', pack, 44, len(pack) - start)
        put(root / f'romfs/Pack/Actor/{actor}.pack.zs', pack)

    audio = root / 'audio'
    (audio / 'sfx').mkdir(parents=True)
    recipe = json.loads((kit / 'tools/margit-audio.json').read_text())
    rate = {f'sfx/{media}': 192000 if group == 'reactions' else 48000
            for bank in recipe['banks'].values() for group, ids in bank.items()
            if group not in ('barks', 'other_surfaces') for media in ids}
    for cue in ['intro', 'transition', 'death', 'victory', 'sfx/hammer-slam', *rate]:
        with wave.open(str(audio / f'{cue}.wav'), 'wb') as stream:
            stream.setparams((1, 2, rate.get(cue, 48000), 0, 'NONE', ''))
            stream.writeframes(bytes(4096))
    subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-i', audio / 'intro.wav', '-ac', '2',
                    '-c:a', 'libvorbis', audio / 'phase1.ogg'], check=True)
    (audio / 'phase2.ogg').write_bytes((audio / 'phase1.ogg').read_bytes())
    struct.pack_into('<H', rig, 440, 152)
    return rig_path, compressed(rig), wrong_clip, compressed(graph.replace(b'Z_MargitThrow', b'Z_InvalidName'))


def smoke(archive, builder=None):
    with tempfile.TemporaryDirectory() as tmp:
        base = Path(tmp).resolve()
        kit, profile, assets = base / 'unpacked', base / 'profile', base / 'assets'
        profile.mkdir()
        with ZipFile(archive) as files:
            files.extractall(kit)
        # A fresh checkout must be able to reproduce the same inventory without any developer files.
        rebuilt = base / 'rebuilt.zip'
        subprocess.run([sys.executable, 'tools/release.py', 'kit', rebuilt], cwd=kit, check=True)
        subprocess.run([sys.executable, 'tools/release.py', 'verify', Path(archive).resolve()], cwd=kit, check=True)
        cli = [sys.executable, 'tools/install.py']
        common = ['--profile', profile] + (['--builder', builder] if builder else [])
        private = [*cli, 'install', *common, '--assets', assets]

        def reject(command, *fragments):
            result = subprocess.run(command, cwd=kit, capture_output=True, text=True)
            if not result.returncode or not all(text in result.stderr for text in fragments):
                raise ValueError(f'Expected rejection naming {fragments}: {result.stderr}')

        # A changed runtime inside an otherwise valid kit must fail before staging.
        for name in ('src/main.ts', 'src/margit-strike.ts', 'mod.toml', 'patches/rows-ActorInfo.json'):
            path = kit / 'encounter' / name
            original = path.read_bytes()
            path.write_bytes(original + b'\n ')
            reject([sys.executable, 'tools/release.py', 'stage', base / 'drift'], name)
            if (base / 'drift').exists():
                raise ValueError('Unverified runtime reached the release stage')
            path.write_bytes(original)

        reject(private, '--authorized')
        private.append('--authorized')
        reject(private, 'overlay', 'inputs')
        overlay = assets / 'overlay'
        synthetic_overlay(overlay)
        rig, bare, wrong_clip, wrong_graph = runtime_overlay(overlay, kit)
        inventory = subprocess.check_output([*cli, 'inputs'], cwd=kit, text=True).splitlines()
        expected = {p.relative_to(assets).as_posix() for p in overlay.rglob('*') if p.is_file()}
        if set(inventory) != expected:
            raise ValueError(f'Incomplete input inventory: {expected.symmetric_difference(inventory)}')
        (overlay / 'src').mkdir()
        injected = overlay / 'src/extra.ts'
        injected.write_text('throw 1')
        subprocess.run(private, cwd=kit, check=True)
        stage = profile / 'mods/margit-private'
        if (stage / 'src/extra.ts').exists():
            raise ValueError('An unapproved overlay file was installed')
        injected.unlink()
        transfer = base / 'transfer'
        copy = [*cli, 'transfer', '--source', stage, '--assets', transfer, '--authorized']
        verify = [*cli, 'verify-inputs', '--assets', transfer]
        subprocess.run(copy, cwd=kit, check=True)
        reject(copy, 'already exists')
        subprocess.run(verify, cwd=kit, check=True)
        if {p.relative_to(transfer).as_posix() for p in transfer.rglob('*') if p.is_file()} != expected | {'SHA256SUMS'}:
            raise ValueError('Private transfer contains unrelated files or missing inputs')
        sums = transfer / 'SHA256SUMS'
        original = sums.read_bytes()
        sums.write_bytes(original + original.splitlines(keepends=True)[0])
        reject(verify, 'Duplicate')
        sums.write_bytes(original)
        copied = transfer / 'overlay/audio/death.wav'
        copied.write_bytes(b'wrong copy')
        reject(verify, 'death.wav')
        copied.unlink()
        reject(verify, 'death.wav')
        copied.write_bytes((overlay / 'audio/death.wav').read_bytes())
        (transfer / 'save.bin').write_bytes(b'private')
        reject(verify, 'save.bin')
        # Extract only the local resources needed by a clean rebuild, never a whole private mod.
        extracted = base / 'recovered'
        extract = [*cli, 'extract', '--source', stage, '--assets', extracted]
        reject(extract, '--authorized')
        extract.append('--authorized')
        subprocess.run([*cli, 'install', *common, '--authorized', '--source', stage, '--assets', extracted], cwd=kit, check=True)
        recovered = {p.relative_to(extracted).as_posix() for p in extracted.rglob('*') if p.is_file()}
        if recovered != expected:
            raise ValueError(f'Unexpected private extraction inventory: {recovered.symmetric_difference(expected)}')
        reject(extract, 'already exists')
        for path in overlay.rglob('*'):
            if path.is_file() and path.read_bytes() != (stage / path.relative_to(overlay)).read_bytes():
                raise ValueError(f'Synthetic input changed: {path}')
            if path.is_file() and path.read_bytes() != (extracted / path.relative_to(assets)).read_bytes():
                raise ValueError(f'Extraction changed a private input: {path}')
        for name in ('omen-bar.png', 'omen-seal.png', 'cinders.glb', 'crown.glb', 'fracture.glb',
                     'surge.glb', 'talus.glb', 'veil.glb', 'sword.glb', 'dart.glb', 'maul.glb',
                     'beacon.glb', 'signal.wav', 'summon.wav', 'break.wav', 'clear.wav'):
            if not (stage / 'art' / name).stat().st_size:
                raise ValueError(f'Empty procedural output: {name}')
        for path, invalid, reason in [
            (rig, bare, '301'),
            (overlay / 'romfs/Model/M2611da7a_Rct.anim.bfres.zs',
             (overlay / 'romfs/Model/M2611da7a_Spc.anim.bfres.zs').read_bytes(), '65'),
            (overlay / 'romfs/Model/M2611da7a_Rct.anim.bfres.zs', wrong_clip, 'WrongOne'),
            (overlay / 'romfs/AS/M2611da7a_Rct.root.asb.zs', wrong_graph, 'Z_MargitThrow'),
            (overlay / 'romfs/AnimationEvent/AsNode/M2611da7a_Rct.root.baev.zs',
             (overlay / 'romfs/AS/M2611da7a_Rct.root.asb.zs').read_bytes(), 'BAEV'),
            (overlay / 'romfs/Pack/Actor/Enemy_M2611da7a_MargitFight.pack.zs',
             (overlay / 'romfs/Pack/Actor/Obj_M2611da7a_MargitDagger.pack.zs').read_bytes(), 'SARC'),
            (overlay / 'audio/sfx/224477165.wav', (overlay / 'audio/intro.wav').read_bytes(), '192000'),
            (overlay / 'audio/phase1.ogg', b'OggS' + bytes(256), 'Vorbis'),
            (overlay / 'audio/death.wav', None, 'missing'),
        ]:
            original = path.read_bytes()
            if invalid is None:
                path.unlink()
            else:
                path.write_bytes(invalid)
            reject(private, path.name, reason, 'inputs')
            if (stage / path.relative_to(overlay)).read_bytes() != original:
                raise ValueError(f'Rejected input replaced installed file: {path}')
            path.write_bytes(original)
        reject([*cli, 'install-source', *common], 'private')
        subprocess.run([*cli, 'remove', *common], cwd=kit, check=True)
        if stage.exists() or not rig.exists():
            raise ValueError('Private removal failed or affected the input overlay')
        for page in (kit / 'README.md', kit / 'AGENTS.md', *(kit / 'docs').glob('*.md')):
            manual = page.read_text(encoding='utf-8')
            for link in re.findall(r'\]\(([\w./-]+\.md)(?:#[\w-]+)?\)', manual):
                if not (page.parent / link).is_file():
                    raise ValueError(f'{page.name}: unavailable guide: {link}')
            for command in set(re.findall(r'\b(?:tests|tools)/[\w./-]+\.(?:ps1|py|mjs)\b', manual)):
                if not (kit / command).is_file():
                    raise ValueError(f'{page.name}: command unavailable in unpacked kit: {command}')
        print('Unpacked kit: private extraction, synthetic install, 16 original outputs, failed updates and removal passed.')


if __name__ == '__main__':
    smoke(*sys.argv[1:])
