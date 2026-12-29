"""Build and check the public source distribution, never the playable overlay."""
import argparse
import hashlib
import io
import re
import sys
import tomllib
from pathlib import Path
from zipfile import BadZipFile, ZipFile

ROOT = Path(__file__).resolve().parents[1]
# Immutable video baseline for 0.3.0. Record separately approved changes below.
# The prototype's content.ts is not part of the Margit entry.
VIDEO_SOURCES = {
    'src/cast.ts': 'f192530360436950636f735133aea174cf16f40ed2db91d813ad50b5001eb1ee',
    'src/duel.ts': 'f6dc08224e3700051083d464b0d3ff244ad6188208e1d65033a5bbb069fb0445',
    'src/effects.ts': '6819c8bbe61bc43dbe7275b2efceae5ca3249eb95732bf56e6abd933e03312b1',
    'src/main.ts': 'eb1cfd92793c8fceef855f4e10f2baee396711cb6492c668eca2a9cc203737c3',
    'src/margit-audio.ts': 'e4f918735a690f4c4e52627a46510fec08e6acbe4cc5247147289da0615cdf51',
    'src/margit-combat.ts': '9d4c15e80e4bbc031842eeeb2df0333983f4e4e7ad3ceca5824bba3a7e66f328',
    'src/margit-controller.ts': '27dcfcd98917978162edb178b51a38d27b66529b69f3bf6d21d0d38b91579228',
    'src/margit-motion.ts': '7fa50eaf0b941ea673950e6621936e3f567c75b45b2b392838ee31eb5c2af2f8',
    'src/margit-moves.ts': '2eae542defdad49f7a6fad383cd1e7f8a4668d9d502839bb41effcbd4b7b1f40',
    'src/margit-shots.ts': '161b306f61776b5b113913519ed6742192ebb1488e7035d5d165798963a194b7',
    'src/margit-spectral.ts': 'cd98cb32c3fdd84492498e4e5e8ad295a01e76cdb62283fff66e2ba0eb3a900b',
    'src/margit-vfx.ts': 'c9d33ce547c6e8fdd531d4f18e582d2a7ae103fd074ae0f1fdba090f949a3289',
    'src/margit.ts': 'e15049aca9648af57ffdc506fb477f64dd524663ed8ff9af5a44f710396ffed5',
    'src/score.ts': '1149f86b8d3defcbeebb1e346df15903c250fd5638ee0a5b02dd890c5e44a7d2',
    'src/tracks.ts': 'f9fa0ab7663d1dff0c7bfc27fb16adafc22563c8736fa722c942ebc97141123b',
    'src/hud.tsx': '0627f8e03343f2f573725f6fc0f71faea7a1f0073c5551837bf0fab1867519a7',
}
QA_SOURCES = VIDEO_SOURCES | {
    'mod.toml': '6303e0381764647d4ea681bdef2bd390c5f71f698b928961a636d933a3ab7372',
    'patches/rows-ActorInfo.json': 'de79419bdfa4cc9ac5c74709680a22282cb5b4ec3a7e1c824d835a2f5f91613e',
    'patches/rows-GameActorInfo.json': 'c2e155a0e8c1e5b06483a49510b17ad6807f8cec1c219d4abd86100de259167f',
    'src/margit-strike.ts': '94ac43cf769074374e3d25ab5c1a81bc1f27539d593ae7d365baae0693f153d4',
    'src/duel.ts': '8169185b437c418ca5ec419ea066895532eedd430d8701b46cb5ed81d66bdeea',
    'src/effects.ts': 'e0acfb9c2a2dd1e31d7a6d8d8e48df8e379ae9e84d51015fc46c1b15144abcd9',
    'src/hud.tsx': 'b4353d76bcb1d58462c318c9dc6d01f0beaf65bdf0f332a50ba9a228ac9c10f2',
    'src/main.ts': '2b407b32f2aa97d6c6b2cb1bbaa4d619f0dccb449bc0f72bb1b61a2050b9cff3',
    'src/margit-audio.ts': 'f0000d6ca233a54083c9ac12406fe4d06bd8f70ac576f55a8330c5ddd9511736',
    'src/margit-combat.ts': 'a21d451d64f340a175650205b8cf949cad9917c0a0f43dbebb18a9f8396f656f',
    'src/margit-controller.ts': '4684b1a3b73957d329f721ed9398538c2347ec1be339eada43063a66e102972e',
    'src/margit-motion.ts': '291a60254ebb1ea0dbeadb12abd3206f896eea61be314b9408bd0da22fffd5b3',
    'src/margit-moves.ts': '77bded7a2bd68efc05581a465ccc9984da01986062ccec3a6fe6fcec79de9aee',
    'src/margit-shots.ts': '5754a605ab8e7983707b5ad5f32682cb14f50816a3b61a3f46b4d3d64b733b22',
    'src/margit-spectral.ts': '68a02fe1c1b5b1e929d1b2204dd50096a4e71d6263aaf47aa980ef090fb302d8',
    'src/margit-vfx.ts': '2c81bff9849eb49b6434e5a8d74e1d01d38836dd5de364b57fff713e0b28d2af',
    'src/margit.ts': 'da9343e89a2d1404d3b1faba3b217e11ebc9296ca1caaf9ba0461fba43b7fd1d',
}
RUNTIME = tuple(QA_SOURCES)
TOOLING = ('README.md', 'AGENTS.md', 'docs/windows.md', 'docs/private-inputs.md', 'docs/build-install.md',
           'docs/play-troubleshooting.md', 'tools/install.py', 'tools/release.py', 'tools/package.ps1',
           'tools/stage.ps1', 'tools/source.mjs', 'tools/visuals/build.mjs', 'tools/motion.py', 'tools/motion_inputs.py',
           'tools/observe-feet.mjs', 'tools/footwork.py', 'tests/test_footwork.py',
           'tools/inventory.mjs', 'tools/convert.ps1', 'tools/boss-audio.py',
           'tools/bfres-dump.mjs', 'tools/bfres-surgery.mjs', 'tools/margit-bfres.mjs', 'tools/margit-atlas.py',
           'tools/visuals/runtime.mjs', 'tools/forge.mjs', 'tools/margit-audio.json',
           'tools/visuals/art.py', 'tools/visuals/test_visuals.py',
           'tests/stage.ps1', 'tests/test_install.py', 'tests/test_kit.py', 'tests/test_motion.py',
           'tests/source.test.mjs', 'tests/test_boss_audio.py', 'tests/entry-host.mjs',
           'tests/duel.test.mjs', 'tests/duel-lifecycle.test.mjs', 'tests/entry.test.mjs',
           'tests/margit-audio.test.mjs', 'tests/margit-bursts.test.mjs', 'tests/margit-combat.test.mjs',
           'tests/margit-containment.test.mjs', 'tests/margit-dispatch.test.mjs', 'tests/margit-entry.test.mjs',
           'tests/margit-motion.test.mjs', 'tests/margit-shots.test.mjs', 'tests/margit-spectral-audio.test.mjs',
           'tests/margit-strike.test.mjs', 'tests/margit-trial.test.mjs', 'tests/margit-turn.test.mjs')
VERSION = '0.5.0'


def source(path):
    if path.resolve() != path or not path.is_file():
        raise ValueError(f'Missing or redirected distribution source: {path}')
    data = path.read_bytes()
    text = data.decode('utf-8')
    if not text.strip() or re.search(r'[\x00-\x08\x0b\x0c\x0e-\x1f]|[A-Za-z0-9+/]{512}', text):
        raise ValueError(f'Empty, binary or encoded payload in {path}')
    return data


def runtime():
    files = {name: source(ROOT / 'encounter' / name) for name in RUNTIME}
    for name, data in files.items():
        if hashlib.sha256(data).hexdigest() != QA_SOURCES[name]:
            raise ValueError(f'{name} differs from the approved QA build. Restore the tested file, including LF endings.')
    # Keep setup instructions with the source package.
    files['README.md'] = source(ROOT / 'README.md')
    manifest = tomllib.loads(files['mod.toml'].decode())
    if manifest['version'] != VERSION or manifest['entry'] != 'src/margit.ts' or 'content' in manifest:
        raise ValueError('Expected the release version and Margit entry with registration by patches only')
    if any(p.startswith(('items.grant', 'unsafe.', 'net:')) for p in manifest['permissions']):
        raise ValueError('Development permissions in release manifest')
    return files


def stage(destination):
    files = runtime()
    destination.mkdir(parents=True, exist_ok=False)
    for name, data in files.items():
        path = destination / name
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open('xb') as f:
            f.write(data)


def exact_members(archive, names):
    archive.fp.seek(-22, 2)
    if archive.fp.read(4) != b'PK\x05\x06' or min(i.header_offset for i in archive.infolist()) != 0:
        raise ValueError('Unexpected bytes outside the release ZIP')
    if sorted(archive.namelist()) != sorted(names):
        raise ValueError(f'Unexpected, missing or duplicate release members: {archive.namelist()}')
    if archive.comment or any(i.comment or i.extra or i.orig_filename != i.filename or
                              (i.external_attr >> 28) == 10 for i in archive.infolist()):
        raise ValueError('Unexpected archive metadata or links')


def check_files(archive, files):
    exact_members(archive, files)
    for name, data in files.items():
        if archive.getinfo(name).file_size != len(data) or archive.read(name) != data:
            raise ValueError(f'Release content differs from approved source: {name}')


def kit_files():
    files = {path: source(ROOT / path) for path in TOOLING}
    files.update({f'encounter/{path}': data for path, data in runtime().items() if path != 'README.md'})
    return files


def kit(path):
    files = kit_files()
    with ZipFile(path, 'x') as archive:
        for name, data in files.items():
            archive.writestr(name, data)
    verify(path)


def verify(path):
    with ZipFile(path) as archive:
        if path.suffix == '.zip':
            check_files(archive, kit_files())
            return
        if path.suffix == '.lsmod':
            check_files(archive, runtime())
            return
        if path.suffix != '.lsmodpack':
            raise ValueError(f'Unsupported release archive: {path}')
        manifest = tomllib.loads(source(ROOT / 'encounter/mod.toml').decode())
        version = VERSION
        name = f"mods/{manifest['id'].replace('/', '.')}_{version}.lsmod"
        exact_members(archive, ['modpack.toml', name])
        if archive.getinfo(name).file_size > 2**20 or archive.getinfo('modpack.toml').file_size > 4096:
            raise ValueError('Oversized source-only modpack')
        nested = archive.read(name)
        with ZipFile(io.BytesIO(nested)) as mod:
            check_files(mod, runtime())
        pack = tomllib.loads(archive.read('modpack.toml').decode())
        # Longshot's `modpack check` verifies the manifest's content hash, not a ZIP digest.
        if nested != path.with_suffix('.lsmod').read_bytes():
            raise ValueError('The nested mod is not the standalone release')
        if not re.fullmatch(r'[0-9a-f]{64}', pack['mods'][0].pop('sha256')):
            raise ValueError('Malformed Longshot content hash')
        if pack != {
            'v': 1, 'id': 'notmike101/margit', 'name': 'Margit', 'version': version,
            'summary': 'Source only. Not a playable installation.',
            'description': 'Private assets are not included. See README.md for setup.',
            'authors': [], 'longshot': '=4.3.1', 'tags': [], 'screenshots': [],
            'mods': [{'id': manifest['id'], 'version': version, 'bundled': name, 'on': True}],
        }:
            raise ValueError('Unexpected pack metadata')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    actions = {'stage': stage, 'verify': verify, 'kit': kit}
    parser.add_argument('action', choices=actions)
    parser.add_argument('path', type=Path)
    args = parser.parse_args()
    try:
        actions[args.action](args.path)
    except (OSError, ValueError, KeyError, BadZipFile) as error:
        sys.exit(f'Release rejected: {error}')
