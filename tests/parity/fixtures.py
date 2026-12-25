"""Writes the project files that some scenarios read: fixtures.py DIRECTORY"""

import struct
import sys
import zlib
from pathlib import Path

root = Path(sys.argv[1])


def png(width: int, height: int, alpha: bool = False) -> bytes:
    size = 4 if alpha else 3
    row = bytearray()
    lines = bytearray()
    for y in range(height):
        row = bytearray([0])
        for x in range(width):
            row += bytes((x * 7 % 256, y * 5 % 256, (x ^ y) % 256, 128)[:size])
        lines += row
    head = struct.pack(">IIBBBBB", width, height, 8, 6 if alpha else 2, 0, 0, 0)
    chunks = [(b"IHDR", head), (b"IDAT", zlib.compress(bytes(lines))), (b"IEND", b"")]
    body = b"".join(
        struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
        for kind, data in chunks
    )
    return b"\x89PNG\r\n\x1a\n" + body


(root / "small.png").write_bytes(png(4, 3))
(root / "large.png").write_bytes(png(1700, 900))
(root / "clear.png").write_bytes(png(1600, 40, alpha=True))
(root / "fake.png").write_text("not an image")
