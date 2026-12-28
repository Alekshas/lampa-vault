"""Synthetic, disposable media headers only."""
from pathlib import Path
import struct
import sys
import tempfile
import unittest

if Path(__file__).parent.name == 'tests':
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'server'))

from media_duration import seconds


def element(tag, data, size=None):
    return bytes.fromhex(tag) + (size or bytes([0x80 + len(data)])) + data


def mkv(info, size=None, before=b''):
    return element('1A45DFA3', b'') + element('18538067', before + element('1549A966', info), size)


def atom(kind, data, extended=False):
    if extended:
        return struct.pack('>I4sQ', 1, kind, 16 + len(data)) + data
    return struct.pack('>I4s', 8 + len(data), kind) + data


def movie(scale, ticks, version=0):
    width = 8 if version == 1 else 4
    header = bytes([version]) + bytes(3 + 2 * width) + scale.to_bytes(4, 'big') + ticks.to_bytes(width, 'big')
    return atom(b'moov', atom(b'free', b'') + atom(b'mvhd', header))


class MediaDuration(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)

    def probe(self, suffix, data):
        path = self.root / ('sample.' + suffix)
        path.write_bytes(data)
        return seconds(path)

    def test_matroska_scale_float_and_unknown_segment(self):
        ticks = element('4489', struct.pack('>f', 1430000))
        self.assertEqual(self.probe('MKV', mkv(ticks)), 1430)
        ticks = element('4489', struct.pack('>d', 715400.25))
        scale = element('2AD7B1', (2_000_000).to_bytes(3, 'big'))
        self.assertEqual(self.probe('webm', mkv(ticks + scale, b'\x01' + b'\xff' * 7)), 1431)
        self.assertEqual(self.probe('mkv', mkv(scale + ticks, b'\xff')), 1431)

    def test_seek_over_sparse_attachments_and_media(self):
        size = 16 * 1024**2
        path = self.root / 'episode.mkv'
        with path.open('wb') as stream:
            stream.write(element('18538067', b'', b'\xff'))
            stream.write(element('1941A469', b'', (size | 1 << 28).to_bytes(4, 'big')))
            stream.seek(size, 1)
            stream.write(element('1549A966', element('4489', struct.pack('>d', 12_345))))
        self.assertEqual(seconds(path), 12)
        path = self.root / 'movie.mov'
        with path.open('wb') as stream:
            stream.write(atom(b'ftyp', b'qt  '))
            stream.write(struct.pack('>I4sQ', 1, b'mdat', size + 16))
            stream.seek(size, 1)
            stream.write(movie(1_000_000, 6_000_000_000, 1))
        self.assertEqual(seconds(path), 6000)

    def test_mp4_versions_and_zero_length_atom_to_eof(self):
        self.assertEqual(self.probe('mp4', movie(1000, 1440999)), 1441)
        self.assertEqual(self.probe('m4v', bytes(4) + movie(1, 604800, 1)[4:]), 604800)
        self.assertEqual(self.probe('mp4', atom(b'moov', movie(10, 123, 1)[8:], True)), 12)

    def test_damaged_and_unavailable(self):
        self.assertEqual(seconds(self.root / 'absent.mkv'), 0)
        self.assertEqual(self.probe('avi', movie(1, 55)), 0)
        for value in (float('nan'), float('inf'), -1, 0, 999, 604800001):
            self.assertEqual(self.probe('mkv', mkv(element('4489', struct.pack('>d', value)))), 0)
        valid = element('4489', struct.pack('>f', 1430000))
        for data in (b'', b'\0', mkv(valid)[:-1], mkv(valid, b'\x81'), mkv(valid + b'\x01'),
                     mkv(element('4489', b'xxx')), mkv(valid + element('2AD7B1', b'')),
                     mkv(valid, b'\xff', element('EC', b'') * 300)):
            self.assertEqual(self.probe('mkv', data), 0)
        for data in (movie(0, 123), movie(1, 604801), movie(1, 10, 2), movie(100000, 0xffffffff),
                     movie(1, 52)[:-1], struct.pack('>I4sQ', 1, b'moov', 0) + movie(1, 25)[8:],
                     atom(b'moov', atom(b'mvhd', b'\0') + bytes(64)),
                     atom(b'free', b'') * 300 + movie(1, 42)):
            self.assertEqual(self.probe('mp4', data), 0)


if __name__ == '__main__':
    unittest.main()
