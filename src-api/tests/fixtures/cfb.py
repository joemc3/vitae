"""Build small Word 97 files from parts, for tests that need structures no writer makes.

`build` writes a minimal OLE compound file (version 4, 4096-byte sectors; streams are
padded to 4096 bytes so none goes in the mini stream). `fib`, `clx` and `papx_page`
make the Word parts: the FIB, the piece table, and a paragraph property page.
"""

import struct

SS = 4096
PER = SS // 4
DPS = SS // 128
FREESECT, ENDOFCHAIN, FATSECT = 0xFFFFFFFF, 0xFFFFFFFE, 0xFFFFFFFD
NOSTREAM = 0xFFFFFFFF


def build(streams):
    """OLE file bytes from [(name, data)]."""
    streams = [(n, d if len(d) >= SS else d + b"\0" * (SS - len(d))) for n, d in streams]
    sectors, fat, starts = [], [], []
    for _, data in streams:
        nsec = (len(data) + SS - 1) // SS
        start = len(sectors)
        starts.append(start)
        for i in range(nsec):
            sectors.append(data[i * SS:(i + 1) * SS].ljust(SS, b"\0"))
            fat.append(start + i + 1 if i < nsec - 1 else ENDOFCHAIN)

    def entry(name, typ, right, child, start, size):
        n = (name + "\0").encode("utf-16-le")
        return (n.ljust(64, b"\0") + struct.pack("<HBBIII", len(n), typ, 1, NOSTREAM, right, child)
                + b"\0" * 36 + struct.pack("<II", start, size) + b"\0" * 4)

    k = len(streams)
    entries = [entry("Root Entry", 5, NOSTREAM, 1 if k else NOSTREAM, ENDOFCHAIN, 0)]
    for i, (name, data) in enumerate(streams):  # a right-sibling chain under the root
        entries.append(entry(name, 2, i + 2 if i + 1 < k else NOSTREAM, NOSTREAM, starts[i], len(data)))
    while len(entries) % DPS:
        entries.append(b"\0" * 64 + struct.pack("<HBBIII", 0, 0, 0, NOSTREAM, NOSTREAM, NOSTREAM) + b"\0" * 48)
    dir_start = len(sectors)
    ndir = len(entries) // DPS
    for i in range(ndir):
        sectors.append(b"".join(entries[i * DPS:(i + 1) * DPS]))
        fat.append(dir_start + i + 1 if i < ndir - 1 else ENDOFCHAIN)
    nfat = 1
    while nfat * PER < len(sectors) + nfat:
        nfat += 1
    fat_start = len(sectors)
    fat += [FATSECT] * nfat
    fat += [FREESECT] * (nfat * PER - len(fat))
    fatbytes = struct.pack(f"<{len(fat)}I", *fat)
    for i in range(nfat):
        sectors.append(fatbytes[i * SS:(i + 1) * SS])
    difat = [fat_start + i for i in range(nfat)] + [FREESECT] * (109 - nfat)
    header = (b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\0" * 16 + struct.pack("<HHHHH", 0x3E, 4, 0xFFFE, 12, 6)
              + b"\0" * 6 + struct.pack("<IIIIIIIII", ndir, nfat, dir_start, 0, 4096, ENDOFCHAIN, 0, ENDOFCHAIN, 0)
              + struct.pack("<109I", *difat))
    return header.ljust(SS, b"\0") + b"".join(sectors)


def fib(fc_clx=0, lcb_clx=0, fc_papx=0, lcb_papx=0, size=1024) -> bytearray:
    """A Word 97 FIB (table stream "1Table") with the piece table and PAPX index pointers."""
    b = bytearray(size)
    struct.pack_into("<HHHHHH", b, 0, 0xA5EC, 0x00C1, 0, 0x0409, 0, 0x0200)
    pos = 32
    struct.pack_into("<H", b, pos, 14)
    pos += 2 + 28
    struct.pack_into("<H", b, pos, 22)
    pos += 2 + 88
    struct.pack_into("<H", b, pos, 93)
    pos += 2
    struct.pack_into("<II", b, pos + 33 * 8, fc_clx, lcb_clx)
    struct.pack_into("<II", b, pos + 13 * 8, fc_papx, lcb_papx)
    return b


def clx(pieces) -> bytes:
    """A piece table from [(character count, byte offset, cp1252?)]."""
    cps = [0]
    for count, _, _ in pieces:
        cps.append(cps[-1] + count)
    pcds = b"".join(struct.pack("<HIH", 0, (fc * 2 | 0x40000000) if c else fc, 0) for _, fc, c in pieces)
    plc = struct.pack(f"<{len(cps)}I", *cps) + pcds
    return b"\x02" + struct.pack("<I", len(plc)) + plc


def papx_page(runs) -> bytes:
    """A 512-byte paragraph property page from [(start fc, end fc, grpprl)] (contiguous runs).

    grpprl excludes the 2-byte style index, which is written as 0.
    """
    crun = len(runs)
    page = bytearray(512)
    struct.pack_into(f"<{crun + 1}I", page, 0, *[r[0] for r in runs], runs[-1][1])
    at = 510
    for r, (_, _, grpprl) in enumerate(runs):
        if not grpprl:
            continue
        body = b"\0\0" + grpprl
        if len(body) % 2 == 0:
            body += b"\0"  # cb counts words: 2 * cb - 1 bytes follow it
        cb = (len(body) + 1) // 2
        at = (at - (len(body) + 1)) & ~1
        page[at] = cb
        page[at + 1:at + 1 + len(body)] = body
        page[4 * (crun + 1) + 13 * r] = at // 2
    page[511] = crun
    return bytes(page)


def word_file(text_units: bytes, compressed: bool, papx_runs=None, pieces=None) -> bytes:
    """A whole .doc: text at offset 1024 of WordDocument, one piece unless `pieces` is given.

    papx_runs: [(start unit, end unit, grpprl)] in code units of the text; each FC is
    1024 + unit * (1 if compressed else 2).
    """
    step = 1 if compressed else 2
    base = 1024
    wd = bytearray(fib()) + text_units
    table = bytearray()
    piece_list = pieces or [(len(text_units) // step, base, compressed)]
    c = clx(piece_list)
    table += c
    fc_papx = lcb_papx = 0
    if papx_runs:
        while len(wd) % 512:
            wd += b"\0"
        pn = len(wd) // 512
        runs = [(base + a * step, base + b * step, g) for a, b, g in papx_runs]
        wd += papx_page(runs)
        plc = struct.pack("<II", runs[0][0], runs[-1][1]) + struct.pack("<I", pn)
        fc_papx, lcb_papx = len(table), len(plc)
        table += plc
    wd[:1024] = fib(fc_clx=0, lcb_clx=len(c), fc_papx=fc_papx, lcb_papx=lcb_papx)
    return build([("WordDocument", bytes(wd)), ("1Table", bytes(table))])
