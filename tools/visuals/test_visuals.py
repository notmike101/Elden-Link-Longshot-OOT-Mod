"""Offline staging regressions. No game installation or game files required."""
import json
import struct
import subprocess
import tempfile
import unittest
from pathlib import Path


class VisualStage(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.stage = Path(tmp.name) / 'private'
        self.stage.mkdir()
        (self.stage / 'mod.toml').write_text('entry = "src/margit.ts"\n')
        self.assets = Path(tmp.name) / 'assets'
        self.assets.mkdir()

    def reject(self, reason, *args):
        proc = subprocess.run(['node', Path(__file__).with_name('build.mjs'), '--assets',
                               self.assets, '--output', self.stage, *args],
                              check=False, capture_output=True, text=True, timeout=10)
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn(reason, proc.stderr)
        self.assertEqual([p.name for p in self.stage.iterdir()], ['mod.toml'])

    def test_requires_explicit_permission(self):
        self.reject('--authorized')

    def test_rejects_a_game_directory_instead_of_a_loose_overlay(self):
        (self.assets / 'Data0.bdt').touch()
        self.reject('overlay', '--authorized')

    def test_rejects_external_buffers_without_publishing_partial_output(self):
        art = self.assets / 'overlay' / 'art'
        art.mkdir(parents=True)
        for name, extra in [('Dagger', {}), ('Sword', {'uri': '../external.bin'})]:
            doc = json.dumps({'asset': {'version': '2.0'}, 'meshes': [{'primitives': [{}]}],
                              'buffers': [{'byteLength': 4, **extra}]}).encode()
            doc += b' ' * (-len(doc) % 4)
            head = struct.pack('<4sIII4s', b'glTF', 2, len(doc) + 32, len(doc), b'JSON')
            (art / f'M2611da7a_Margit{name}.glb').write_bytes(head + doc + struct.pack('<I4sI', 4, b'BIN\0', 0))
        self.reject('self-contained GLB', '--authorized')


if __name__ == '__main__':
    unittest.main()
