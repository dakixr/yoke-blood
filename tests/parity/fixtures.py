"""Writes the project files that some scenarios read: fixtures.py DIRECTORY"""

import struct
import sys
import zipfile
import zlib
from pathlib import Path

root = Path(sys.argv[1])
(root / "docs").mkdir()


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

W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
with zipfile.ZipFile(root / "docs/report.docx", "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("[Content_Types].xml", "<Types/>")
    z.writestr(
        "word/document.xml",
        f"<?xml version='1.0'?><w:document {W}><w:body><w:p><w:r><w:t>Hello &amp; good  day</w:t></w:r></w:p>"
        "<w:p/><w:p><w:r><w:t>Caf\u00e9\u00a0bar &lt;b&gt;</w:t></w:r></w:p></w:body></w:document>",
    )
    z.writestr("word/header1.xml", f"<w:hdr {W}><w:p><w:t>Top</w:t></w:p></w:hdr>")
with zipfile.ZipFile(root / "docs/table.xlsx", "w") as z:
    z.writestr("xl/sharedStrings.xml", "<sst><si><t>Name</t></si><si><t xml:space='preserve'>A &amp; B </t></si></sst>")
    z.writestr(
        "xl/worksheets/sheet1.xml",
        '<worksheet><cols><col min="1"/></cols><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>12.5</v></c></row>'
        '<row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><f>1+1</f><v>2</v></c></row></sheetData></worksheet>',
    )
with zipfile.ZipFile(root / "docs/talk.pptx", "w") as z:
    z.writestr("ppt/slides/slide1.xml", "<p:sld><a:p><a:t>First</a:t></a:p><a:p><a:t>Second</a:t></a:p></p:sld>")

objects = [
    b"<< /Type /Catalog /Pages 2 0 R >>",
    b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    b"<< /Length 44 >>\nstream\nBT /F1 18 Tf 20 100 Td (Hello from PDF) Tj ET\nendstream",
    b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
]
pdf, offsets = b"%PDF-1.4\n", []
for number, body in enumerate(objects, 1):
    offsets.append(len(pdf))
    pdf += b"%d 0 obj\n%s\nendobj\n" % (number, body)
start = len(pdf)
pdf += b"xref\n0 6\n0000000000 65535 f \n" + b"".join(b"%010d 00000 n \n" % o for o in offsets)
pdf += b"trailer << /Size 6 /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % start
(root / "docs/page.pdf").write_bytes(pdf)
(root / "docs/broken.docx").write_text("no zip here")
(root / "docs/blob.bin").write_bytes(bytes(range(256)) * 4)
(root / "docs/bom.txt").write_bytes(b"\xef\xbb\xbfone\r\ntwo\rthree\n")
(root / "docs/plain").write_text("no suffix\n" * 100)
