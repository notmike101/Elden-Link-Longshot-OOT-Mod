import json
import runpy
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
import wave
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / 'tools' / 'boss-audio.py'


class BossAudio(unittest.TestCase):
    @unittest.skipUnless(shutil.which('ffmpeg'), 'needs the audio converter')
    def test_room_crosses_the_take_boundary_without_shifting_speech(self):
        tools = runpy.run_path(str(SCRIPT))
        mix = json.loads(SCRIPT.with_name('margit-audio.json').read_text())['dialogue_mix']
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp)
            raw = work / 'dry.wav'
            with wave.open(str(raw), 'wb') as wav:
                wav.setparams((1, 2, 48000, 0, 'NONE', ''))
                wav.writeframes(bytes(46000) + struct.pack('<h', 28000) + bytes(49998))
            room = tools['room_response'](work, mix)
            target = work / 'voice.wav'
            tools['mix_dialogue'](raw, target, [(405824461, 24000), (875048266, 24000)],
                                  mix, room, shutil.which('ffmpeg'))
            with wave.open(str(target), 'rb') as wav:
                self.assertEqual(wav.getparams()[:4], (2, 2, 48000, 48000))
                self.assertFalse(any(wav.readframes(23000)))
                self.assertTrue(any(wav.readframes(12)))
                wav.setpos(24000)
                tail = list(struct.iter_unpack('<hh', wav.readframes(16000)))
                self.assertTrue(any(left != right for left, right in tail))

    @unittest.skipUnless(shutil.which('ffmpeg'), 'needs the audio converter')
    def test_slam_limiter_keeps_the_attack_on_the_first_sample(self):
        tools = runpy.run_path(str(SCRIPT))
        takes = json.loads(SCRIPT.with_name('margit-audio.json').read_text())['hammer_slam']
        with tempfile.TemporaryDirectory() as tmp:
            sfx = Path(tmp)
            for media in takes.values():
                with wave.open(str(sfx / f'{media}.wav'), 'wb') as wav:
                    wav.setparams((1, 2, 48000, 0, 'NONE', ''))
                    wav.writeframes(struct.pack('<h', 26000) + bytes(95998))
            tools['mix_hammer'](sfx, takes, shutil.which('ffmpeg'))
            with wave.open(str(sfx / 'hammer-slam.wav'), 'rb') as wav:
                self.assertEqual(wav.getparams()[:3], (1, 2, 48000))
                samples = [abs(x) for x, in struct.iter_unpack('<h', wav.readframes(wav.getnframes()))]
                self.assertGreater(samples[0], 8000)
                self.assertLessEqual(max(samples), 13108)

    def test_bank_order_controls_stream_number_not_media_id(self):
        bank_streams = runpy.run_path(str(SCRIPT))['bank_streams']
        with tempfile.TemporaryDirectory() as tmp:
            bank = Path(tmp) / 'test.bnk'
            rows = struct.pack('<6I', 99, 0, 16, 22, 16, 16)
            bank.write_bytes(b'BKHD\x04\0\0\0testDIDX\x18\0\0\0' + rows)
            self.assertEqual(bank_streams(bank), {99: 1, 22: 2})
            bank.write_bytes(bank.read_bytes()[:-1])
            with self.assertRaisesRegex(ValueError, 'DIDX'):
                bank_streams(bank)

    def test_packed_only_install_reports_requirement_without_editing_it(self):
        with tempfile.TemporaryDirectory() as tmp:
            sd = Path(tmp) / 'Game' / 'sd'
            sd.mkdir(parents=True)
            index = sd / 'sd.bhd'
            index.write_bytes(b'original')
            result = subprocess.run([sys.executable, SCRIPT, tmp], capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('Packed-only install', result.stderr)
            self.assertEqual(list(sd.iterdir()), [index])
            self.assertEqual(index.read_bytes(), b'original')


if __name__ == '__main__':
    unittest.main()
