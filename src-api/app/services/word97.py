"""Text from a Word 97-2003 binary document (.doc), and the sandboxed child that reads it.

The document is an OLE compound file. Its WordDocument stream starts with the FIB
(file information block), which says where, in the table stream ("0Table" or
"1Table"), the piece table (Clx) and the paragraph property index (PlcBtePapx) are.
The piece table maps the text, in order, to runs of the WordDocument stream that are
either cp1252 ("compressed") or UTF-16LE. The main text, footnotes, headers and text
boxes all live in that one sequence. A cell mark (0x07) ends a table cell, or a table
row when its paragraph carries sprmPFTtp; a paragraph with sprmPIlfo is a list item.
Text a tracked change marks deleted (sprmCFRMarkDel in the character properties) is
dropped; hidden text is kept. Pieces that overlap are refused as damaged.
Fields (0x13 code 0x14 result 0x15) keep their result and lose their code.

Reference: [MS-DOC] Word (.doc) Binary File Format.

This module imports only the standard library and olefile: the API runs it as a script
in a child process (`python -I -B word97.py <path> <timeout s> <memory MB>`). Before
reading, the child sets its own memory, CPU, file-size and open-file limits, then
installs an audit hook that refuses network access, new processes, native libraries
and any change to the file system, and allows reading only the document and the
interpreter's own files. See document_parser._parse_doc.
"""

import bisect
import json
import re
import struct
import sys

import olefile

MAX_CHARS = 5_000_000

PASSWORD_REASON = "it is password-protected; remove the password in Word and upload it again"
TOO_OLD_REASON = (
    "it was saved by Word 95 or older, which cannot be read; "
    "open it in Word or LibreOffice and save it as .docx"
)
NOT_WORD_REASON = "it is not a Word document (it may be an Excel or other Office file)"
TOO_LARGE_REASON = "the document is too large to read"
MEMORY_REASON = "reading it needed more memory than allowed"

# Streams that mark an OLE file as another program's document.
_OTHER_OFFICE_STREAMS = {"workbook", "book", "powerpoint document", "visiodocument", "equation native"}


class DocReadError(Exception):
    """The document cannot be read; `reason` is a plain sentence for the user."""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


def _damaged(detail: str) -> DocReadError:
    return DocReadError(f"the file is damaged ({detail})")


def _u16(b, o):
    if o < 0 or o + 2 > len(b):
        raise _damaged("a pointer in it is out of range")
    return struct.unpack_from("<H", b, o)[0]


def _u32(b, o):
    if o < 0 or o + 4 > len(b):
        raise _damaged("a pointer in it is out of range")
    return struct.unpack_from("<I", b, o)[0]


def read_doc(path: str) -> str:
    """The document's text, one paragraph per line; raises DocReadError."""
    if not olefile.isOleFile(path):
        raise _damaged("it is not a Word 97-2003 file")
    try:
        ole = olefile.OleFileIO(path)
    except MemoryError:
        raise
    except Exception:
        raise _damaged("its list of contents cannot be read")
    try:
        return _read(ole)
    finally:
        ole.close()


def _stream(ole, name: str) -> bytes:
    try:
        return ole.openstream(name).read()
    except MemoryError:
        raise
    except Exception:
        raise _damaged(f"its {name} part cannot be read")


def _read(ole) -> str:
    if ole.exists("EncryptionInfo") and ole.exists("EncryptedPackage"):
        # A password-protected .docx is an OLE file holding the encrypted package.
        raise DocReadError(PASSWORD_REASON)
    if not ole.exists("WordDocument"):
        names = {"/".join(entry).lower() for entry in ole.listdir()}
        if names & _OTHER_OFFICE_STREAMS:
            raise DocReadError(NOT_WORD_REASON)
        # A Word table stream without its WordDocument stream, or a directory olefile
        # had to repair, is a damaged Word file rather than some other program's file.
        if not names or names & {"0table", "1table"} or getattr(ole, "parsing_issues", None):
            raise _damaged("its list of contents is damaged")
        raise DocReadError(NOT_WORD_REASON)
    wd = _stream(ole, "WordDocument")
    ident = _u16(wd, 0)
    if ident in (0xA5DC, 0xA5DB, 0xA59B, 0xA59C):  # Word 6/95, Word 2
        raise DocReadError(TOO_OLD_REASON)
    if ident != 0xA5EC:
        raise _damaged("its header is not a Word header")
    nfib = _u16(wd, 2)
    flags = _u16(wd, 0x0A)
    if flags & 0x0100:  # fEncrypted (RC4 or XOR obfuscation)
        raise DocReadError(PASSWORD_REASON)
    if nfib < 0x00C1:
        raise DocReadError(TOO_OLD_REASON)
    table_name = "1Table" if flags & 0x0200 else "0Table"
    if not ole.exists(table_name):
        raise _damaged("its table part is missing")
    table = _stream(ole, table_name)

    pos = 32
    csw = _u16(wd, pos)
    pos += 2 + csw * 2
    cslw = _u16(wd, pos)
    pos += 2 + cslw * 4
    cb_rg = _u16(wd, pos)
    pos += 2
    if cb_rg < 34:
        raise _damaged("its header is too short")
    fc_clx, lcb_clx = _u32(wd, pos + 33 * 8), _u32(wd, pos + 33 * 8 + 4)
    fc_papx, lcb_papx = _u32(wd, pos + 13 * 8), _u32(wd, pos + 13 * 8 + 4)

    fc_chpx, lcb_chpx = _u32(wd, pos + 12 * 8), _u32(wd, pos + 12 * 8 + 4)

    pieces = _pieces(table, fc_clx, lcb_clx)
    _refuse_overlaps(pieces)
    row_ends, list_starts = _paragraph_marks(wd, table, fc_papx, lcb_papx)
    deleted = _deleted_runs(wd, table, fc_chpx, lcb_chpx)

    out = []
    total = 0
    for cp_len, fc, compressed in pieces:
        if cp_len == 0:
            continue
        step = 1 if compressed else 2
        if cp_len > MAX_CHARS or total + cp_len > MAX_CHARS:
            raise DocReadError(TOO_LARGE_REASON)
        chunk = wd[fc:fc + cp_len * step]
        text = _piece_text(chunk, fc, step, row_ends, list_starts, deleted)
        total += len(text)
        if total > MAX_CHARS:
            raise DocReadError(TOO_LARGE_REASON)
        out.append(text)
    return clean("".join(out))


def _refuse_overlaps(pieces):
    """Two pieces may not share bytes: that is how a small file would claim millions of characters."""
    spans = sorted((fc, fc + cp_len * (1 if compressed else 2)) for cp_len, fc, compressed in pieces if cp_len)
    for (_, end), (start, _) in zip(spans, spans[1:]):
        if start < end:
            raise _damaged("its pieces overlap")


def _piece_text(chunk, fc, step, row_ends, list_starts, deleted):
    """A piece's text: deleted runs dropped, cell marks as tabs (row ends as line ends),
    list items prefixed "- ".

    The piece is cut at every range boundary and list start that falls inside it, and
    each cut is decoded as a whole, so the work grows with the number of property runs,
    not with the number of cell marks. Positions are in code units of the raw bytes
    (1 byte for cp1252, 2 for UTF-16), never in decoded characters: a character outside
    the Basic Multilingual Plane is two UTF-16 code units but one Python character, and
    would shift every later mark.
    """
    encoding = "cp1252" if step == 1 else "utf-16-le"
    units = len(chunk) // step
    if units == 0:
        return ""
    end = fc + units * step

    def unit(f):  # first whole code unit at or after byte offset f, within the piece
        return min(units, max(0, -(-(f - fc) // step)))

    cuts = {0, units}
    for starts, ends in (row_ends, deleted):
        for k in range(bisect.bisect_right(ends, fc), bisect.bisect_left(starts, end)):
            cuts.add(unit(starts[k]))
            cuts.add(unit(ends[k]))
    lo = bisect.bisect_left(list_starts, fc)
    hi = bisect.bisect_left(list_starts, end)
    prefixes = {(f - fc) // step for f in list_starts[lo:hi] if (f - fc) % step == 0}
    cuts |= prefixes
    bounds = sorted(cuts)
    parts = []
    for a, b in zip(bounds, bounds[1:]):
        at = fc + a * step
        if _in_ranges(deleted, at):
            continue
        if a in prefixes:
            parts.append("- ")
        segment = chunk[a * step:b * step].decode(encoding, errors="replace")
        parts.append(segment.replace("\x07", "\n" if _in_ranges(row_ends, at) else "\t"))
    return "".join(parts)


def _pieces(table, fc_clx, lcb_clx):
    """[(character count, byte offset in WordDocument, cp1252?)] from the Clx."""
    clx = table[fc_clx:fc_clx + lcb_clx]
    if lcb_clx == 0 or len(clx) != lcb_clx:
        raise _damaged("its text index points outside the file")
    i = 0
    while i < len(clx) and clx[i] == 0x01:  # Prc: property modifiers, skipped
        i += 3 + _u16(clx, i + 1)
    if i >= len(clx) or clx[i] != 0x02:
        raise _damaged("its text index is missing")
    lcb = _u32(clx, i + 1)
    plc = clx[i + 5:i + 5 + lcb]
    if len(plc) != lcb or lcb < 16 or (lcb - 4) % 12:
        raise _damaged("its text index has the wrong size")
    n = (lcb - 4) // 12
    cps = struct.unpack_from(f"<{n + 1}I", plc, 0)
    res = []
    for k in range(n):
        fc_raw = _u32(plc, (n + 1) * 4 + k * 8 + 2)
        cp_len = cps[k + 1] - cps[k]
        if cp_len < 0:
            raise _damaged("its text index is out of order")
        if fc_raw & 0x40000000:
            res.append((cp_len, (fc_raw & 0x3FFFFFFF) // 2, True))
        else:
            res.append((cp_len, fc_raw & 0x3FFFFFFF, False))
    return res


def _fkp_pages(wd, table, fc_plc, lcb):
    """Each distinct 512-byte property page a PlcBte (PAPX or CHPX index) names, once.

    Best effort: a damaged index loses formatting (rows, lists, deletions), not text.
    """
    plc = table[fc_plc:fc_plc + lcb]
    if lcb < 12 or (lcb - 4) % 8 or len(plc) != lcb:
        return []
    n = (lcb - 4) // 8
    numbers = {_u32(plc, (n + 1) * 4 + k * 4) & 0x3FFFFF for k in range(n)}
    pages = (wd[pn * 512:pn * 512 + 512] for pn in sorted(numbers))
    return [page for page in pages if len(page) == 512]


def _paragraph_marks(wd, table, fc_plc, lcb):
    """(row-end FC ranges, sorted list-paragraph start FCs) from the PAPX pages."""
    ranges, list_starts = [], set()
    seen = {}  # property list -> (row end?, list item?): runs mostly share a few lists
    for page in _fkp_pages(wd, table, fc_plc, lcb):
        crun = page[511]
        if 4 * (crun + 1) + 13 * crun > 511:
            continue
        rgfc = struct.unpack_from(f"<{crun + 1}I", page, 0)
        for r in range(crun):
            b_off = page[4 * (crun + 1) + 13 * r] * 2
            if b_off == 0 or b_off >= 511:
                continue
            cb = page[b_off]
            if cb == 0:
                if b_off + 1 >= 511:
                    continue
                start, length = b_off + 2, 2 * page[b_off + 1]
            else:
                start, length = b_off + 1, 2 * cb - 1
            grpprl = page[start:start + length][2:]  # after the 2-byte style index
            if grpprl not in seen:
                seen[grpprl] = _row_end_and_list(grpprl)
            ttp, listed = seen[grpprl]
            if ttp:
                ranges.append((rgfc[r], rgfc[r + 1]))
            if listed:
                list_starts.add(rgfc[r])
    return _merge(ranges), sorted(list_starts)


def _row_end_and_list(grpprl):
    ttp = listed = False
    for sprm, i in _sprms(grpprl):
        if sprm in (0x2417, 0x244C) and i < len(grpprl):  # sprmPFTtp, sprmPFInnerTtp
            ttp = ttp or grpprl[i] == 1
        elif sprm == 0x460B and i + 2 <= len(grpprl):  # sprmPIlfo
            listed = struct.unpack_from("<H", grpprl, i)[0] != 0
    return ttp, listed


def _deleted_runs(wd, table, fc_plc, lcb):
    """FC ranges of text marked deleted by tracked changes (sprmCFRMarkDel, 0x0800), from the CHPX pages.

    Hidden (vanished) text is kept, as the .docx reader keeps it.
    """
    ranges = []
    seen = {}  # property list -> deleted?
    for page in _fkp_pages(wd, table, fc_plc, lcb):
        crun = page[511]
        if 4 * (crun + 1) + crun > 511:
            continue
        rgfc = struct.unpack_from(f"<{crun + 1}I", page, 0)
        for r in range(crun):
            b_off = page[4 * (crun + 1) + r] * 2
            if b_off == 0 or b_off >= 511:
                continue
            grpprl = page[b_off + 1:b_off + 1 + page[b_off]]
            if grpprl not in seen:
                seen[grpprl] = any(
                    sprm == 0x0800 and i < len(grpprl) and grpprl[i] == 1  # sprmCFRMarkDel
                    for sprm, i in _sprms(grpprl)
                )
            if seen[grpprl]:
                ranges.append((rgfc[r], rgfc[r + 1]))
    return _merge(ranges)


def _merge(ranges):
    """Sorted, non-overlapping (starts, ends) from (start, end) pairs."""
    starts, ends = [], []
    for start, end in sorted(r for r in ranges if r[0] < r[1]):
        if ends and start <= ends[-1]:
            ends[-1] = max(ends[-1], end)
        else:
            starts.append(start)
            ends.append(end)
    return starts, ends


_FIXED_OPERAND = {0: 1, 1: 1, 2: 2, 3: 4, 4: 2, 5: 2, 7: 3}


def _sprms(grpprl: bytes):
    """(sprm, operand offset) for each property in a property list."""
    i = 0
    while i + 2 <= len(grpprl):
        sprm = struct.unpack_from("<H", grpprl, i)[0]
        i += 2
        yield sprm, i
        spra = sprm >> 13
        if spra == 6:
            if i >= len(grpprl):
                return
            if sprm == 0xC615 and grpprl[i] == 255:  # sprmPChgTabs long form: stop here
                return
            i += grpprl[i] + 1
        else:
            i += _FIXED_OPERAND[spra]


def _in_ranges(ranges, fc):
    starts, ends = ranges
    k = bisect.bisect_right(starts, fc) - 1
    return k >= 0 and fc < ends[k]


# Paragraph, line, page, section and column breaks become line ends; a non-breaking
# hyphen becomes "-"; every other control character (footnote references, pictures,
# optional hyphens, stray field marks) is dropped. Tabs and line ends stay.
_CONTROL = {c: None for c in range(0x20) if c not in (0x09, 0x0A)}
_CONTROL.update({0x0D: "\n", 0x0B: "\n", 0x0C: "\n", 0x0E: "\n", 0x1E: "-"})
_FIELD_MARK = re.compile("([\x13\x14\x15])")


def clean(raw: str) -> str:
    """Plain text from a document's character stream, in linear time."""
    if "\x13" in raw:
        raw = _drop_field_codes(raw)
    lines = (ln.strip(" \t") for ln in raw.translate(_CONTROL).split("\n"))
    return "\n".join(ln for ln in lines if ln)


def _drop_field_codes(raw: str) -> str:
    """Keep each field's result, drop its code; nesting of any depth, one pass."""
    out = []
    hiding = 0  # open fields whose code part we are in
    stack = []  # per open field: True while in its code part
    for tok in _FIELD_MARK.split(raw):
        if tok == "\x13":
            stack.append(True)
            hiding += 1
        elif tok == "\x14":
            if stack and stack[-1]:
                stack[-1] = False
                hiding -= 1
        elif tok == "\x15":
            if stack and stack.pop():
                hiding -= 1
        elif tok and not hiding:
            out.append(tok)
    return "".join(out)


# --- Child process ----------------------------------------------------------------

_BLOCKED_EVENTS = {
    "subprocess.Popen",
    "os.system",
    "os.exec",
    "os.posix_spawn",
    "os.spawn",
    "os.fork",
    "os.forkpty",
    "pty.spawn",
    "os.remove",
    "os.rename",
    "os.truncate",
    "os.mkdir",
    "os.rmdir",
    "os.symlink",
    "os.link",
    "os.chmod",
    "os.chown",
    "os.utime",
}
_BLOCKED_PREFIXES = ("socket.", "ctypes.", "shutil.")


def _set_limits(timeout_s: int, memory_mb: int) -> None:
    """Memory, CPU, file-size and open-file limits for this process (best effort per limit)."""
    import resource

    limits = [
        (resource.RLIMIT_AS, memory_mb * 1024 * 1024, memory_mb * 1024 * 1024),
        (resource.RLIMIT_CPU, timeout_s + 1, timeout_s + 2),
        (resource.RLIMIT_FSIZE, 0, 0),
        (resource.RLIMIT_NOFILE, 16, 16),
    ]
    for which, soft, hard in limits:
        try:
            resource.setrlimit(which, (soft, hard))
        except (ValueError, OSError):
            pass  # macOS refuses RLIMIT_AS; the other limits still hold


def _install_audit_hook(document_path: str) -> None:
    """From here on: no network, no new processes, no native libraries, no changes to
    the file system, and reading only the document and the interpreter's own files
    (under sys.prefix, sys.base_prefix and the sys.path entries).

    What the read needs and would load lazily (the two text codecs, json) is imported
    first, so the hook does not have to allow it later.
    """
    import encodings.cp1252  # noqa: F401
    import encodings.utf_16_le  # noqa: F401
    import json  # noqa: F401
    import os

    write_flags = os.O_WRONLY | os.O_RDWR | os.O_APPEND | os.O_CREAT | os.O_TRUNC
    allowed_files = {os.path.abspath(document_path), os.path.realpath(document_path)}
    roots = set()
    for entry in (sys.prefix, sys.base_prefix, sys.exec_prefix, sys.base_exec_prefix, *sys.path):
        if entry:
            for form in (os.path.abspath(entry), os.path.realpath(entry)):
                allowed_files.add(form)  # a sys.path entry may be a zip file
                roots.add(os.path.join(form, ""))
    roots = tuple(roots)

    def readable(path) -> bool:
        if isinstance(path, int):
            return True  # an already open descriptor
        full = os.path.abspath(os.fsdecode(path))
        return full in allowed_files or full.startswith(roots)

    def hook(event, args):
        if event in _BLOCKED_EVENTS or event.startswith(_BLOCKED_PREFIXES):
            raise PermissionError(f"{event} is not allowed while reading a document")
        if event == "open":
            mode = args[1] if len(args) > 1 else None
            flags = args[2] if len(args) > 2 else 0
            if (isinstance(mode, str) and any(c in mode for c in "wax+")) or (
                isinstance(flags, int) and flags & write_flags
            ):
                raise PermissionError("writing files is not allowed while reading a document")
            if not readable(args[0]):
                raise PermissionError("only the document may be read")

    sys.addaudithook(hook)


def _child(argv) -> int:
    path, timeout_s, memory_mb = argv[1], int(argv[2]), int(argv[3])
    _set_limits(timeout_s, memory_mb)
    _install_audit_hook(path)
    try:
        result, code = {"text": read_doc(path)}, 0
    except DocReadError as e:
        result, code = {"error": e.reason}, 2
    except MemoryError:
        result, code = {"error": MEMORY_REASON}, 2
    except Exception as e:  # noqa: BLE001 - any other failure is a damaged file
        result, code = {"error": f"the file is damaged ({type(e).__name__})"}, 2
    # Bytes, so the output does not depend on the child's locale (-I ignores PYTHON* vars).
    sys.stdout.buffer.write(json.dumps(result).encode("ascii"))
    sys.stdout.flush()
    return code


if __name__ == "__main__":
    sys.exit(_child(sys.argv))
