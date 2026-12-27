import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
import install
import release


class Install(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve()
        self.profile = self.base / 'player'
        self.profile.mkdir()
        self.save = self.profile / 'save.bin'
        self.save.write_bytes(b'keep')
        self.mod = self.profile / 'mods' / 'margit-private'

    def _source_tree(self, folder):
        """Give Longshot real sources without requiring a QA-approved release."""
        for name in release.RUNTIME:
            path = folder / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(release.source(ROOT / 'encounter' / name))

    def test_retail_only_source_explains_conversion_before_creating_output(self):
        retail = self.base / 'Game'
        retail.mkdir()
        (retail / 'Data0.bdt').touch()
        assets = self.base / 'converted'
        result = subprocess.run([sys.executable, install.__file__, 'install', '--authorized',
                                 '--source', retail, '--assets', assets, '--profile', self.profile],
                                capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('packed retail', result.stderr)
        self.assertIn('inputs', result.stderr)
        self.assertFalse(assets.exists())
        self.assertFalse(self.mod.exists())

    def test_22586aa_pack_requires_rebuild_from_preserved_input(self):
        pack = 'Pack/Actor/Enemy_M2611da7a_MargitFight.pack.zs'
        obsolete = '67c4bdd677b4c5fd2b9a048582ec0ed040aa74f83253b47789c9121f952fdb5c'
        with self.assertRaisesRegex(ValueError, '22586aa.*pre-motion.*NEW/overlay'):
            install.check_motion_file(pack, obsolete)

    def test_install_refuses_an_existing_mod_with_the_same_id(self):
        other = self.profile / 'mods' / 'other'
        work = self.base / 'build'
        self._source_tree(other)
        self._source_tree(work)
        builder = install.builder_path(os.getenv('LONGSHOT_BUILDER'))
        with self.assertRaisesRegex(ValueError, 'Another notmike101/elden-ring-hyrule is present'):
            install.publish(self.profile, work, builder)
        self.assertFalse(self.mod.exists())
        self.assertTrue((other / 'src/margit.ts').is_file())

    def test_unowned_install_is_never_replaced_or_removed(self):
        self.mod.mkdir(parents=True)
        sentinel = self.mod / 'other.ts'
        sentinel.write_bytes(b'keep')
        with self.assertRaises(ValueError):
            install.remove(self.profile)
        self.assertEqual(sentinel.read_bytes(), b'keep')

    def test_longshot_sees_staged_code_and_failed_upgrade_restores_it(self):
        builder = install.builder_path(os.getenv('LONGSHOT_BUILDER'))
        work = self.base / 'build'
        self._source_tree(work)
        install.publish(self.profile, work, builder)
        installed = self.mod / 'src/margit.ts'
        prior = installed.read_bytes()
        manifest = self.mod / 'mod.toml'
        prior_manifest = manifest.read_bytes()
        self._source_tree(work)
        install.publish(self.profile, work, builder)
        self.assertEqual(installed.read_bytes(), prior)
        broken = self.base / 'broken'
        self._source_tree(broken)
        (broken / 'mod.toml').write_text('invalid manifest', encoding='utf8')
        with self.assertRaises((ValueError, subprocess.CalledProcessError)):
            install.publish(self.profile, broken, builder)
        self.assertEqual(installed.read_bytes(), prior)
        self.assertEqual(manifest.read_bytes(), prior_manifest)
        extra = self.mod / 'user.txt'
        extra.write_bytes(b'keep')
        with self.assertRaises(ValueError):
            install.remove(self.profile)
        self.assertEqual(extra.read_bytes(), b'keep')
        extra.unlink()
        install.remove(self.profile)
        install.remove(self.profile)
        self.assertFalse(self.mod.exists())
        self.assertEqual(self.save.read_bytes(), b'keep')


if __name__ == '__main__':
    unittest.main()
