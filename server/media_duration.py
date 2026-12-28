"""Read container duration for players that only report a position on exit."""
from pathlib import Path
import struct


def _read(stream, n):
    if not 1 <= n <= 8:
        raise ValueError
    data = stream.read(n)
    if len(data) != n:
        raise ValueError
    return data


def _uint(stream, n):
    return int.from_bytes(_read(stream, n), 'big')


def _vint(stream, identifier=False):
    first = _uint(stream, 1)
    width = 9 - first.bit_length()
    if width > (4 if identifier else 8):
        raise ValueError
    value = first if identifier else first ^ (1 << (8 - width))
    if width > 1:
        value = (value << (8 * (width - 1))) | _uint(stream, width - 1)
    if not identifier and value == (1 << (7 * width)) - 1:
        return None  # Unknown length, common for a streaming Segment.
    return value


def _children(stream, end, ebml=False):
    # Seek over media and attachments. Only descend into known containers,
    # at most three levels, with a bound on tiny or malformed elements.
    for _ in range(128):
        start = stream.tell()
        if start == end:
            return
        if ebml:
            kind = _vint(stream, identifier=True)
            size = _vint(stream)
            if size is None and kind != 0x18538067:
                raise ValueError
            stop = end if size is None else stream.tell() + size
        else:
            size, kind = _uint(stream, 4), _read(stream, 4)
            if size == 1:
                size = _uint(stream, 8)
                if size < 16:
                    raise ValueError
            stop = start + size if size else end
        if not stream.tell() <= stop <= end:
            raise ValueError
        yield kind, stop
        stream.seek(stop)
    if stream.tell() != end:
        raise ValueError


def _find(stream, end, target, ebml=False):
    for kind, stop in _children(stream, end, ebml):
        if kind == target:
            return stop
    raise ValueError


def _matroska(stream, end):
    segment = _find(stream, end, 0x18538067, True)
    info = _find(stream, segment, 0x1549A966, True)
    scale, ticks = 1_000_000, 0
    for kind, stop in _children(stream, info, True):
        width = stop - stream.tell()
        if kind == 0x2AD7B1:  # TimestampScale in nanoseconds
            scale = _uint(stream, width)
        elif kind == 0x4489:  # Duration in segment ticks
            if width not in (4, 8):
                raise ValueError
            ticks, = struct.unpack('>f' if width == 4 else '>d', _read(stream, width))
    return ticks * scale / 1_000_000_000


def _mp4(stream, end):
    movie = _find(stream, end, b'moov')
    header = _find(stream, movie, b'mvhd')
    version = _uint(stream, 1)
    width = 8 if version == 1 else 4
    if version not in (0, 1) or stream.tell() + 7 + 3 * width > header:
        raise ValueError
    stream.seek(3 + 2 * width, 1)  # Flags, creation and modification times
    scale, ticks = _uint(stream, 4), _uint(stream, width)
    if not scale or ticks == (1 << (8 * width)) - 1:
        return 0
    return ticks / scale


def seconds(path: Path) -> int:
    """Return rounded seconds within Vault's history limits, or zero if unknown."""
    suffix = path.suffix.lower()
    if suffix not in ('.mkv', '.webm', '.mp4', '.mov', '.m4v'):
        return 0
    try:
        with path.open('rb') as stream:
            end = stream.seek(0, 2)
            stream.seek(0)
            parse = _matroska if suffix in ('.mkv', '.webm') else _mp4
            duration = parse(stream, end)
            return round(duration) if 1 <= duration <= 604800 else 0
    except (OSError, ValueError):
        return 0
