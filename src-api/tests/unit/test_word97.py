"""The Word 97-2003 reader (app/services/word97.py), in process.

The samples are invented (see tests/fixtures/doc/README.md). Damaged and hostile files
are built here from resume-lo.doc by patching bytes, so nothing hostile is stored.
"""

import struct
import time
from pathlib import Path

import pytest

from app.services import word97
from app.services.word97 import DocReadError, clean, read_doc
from tests.fixtures import cfb

DOC_DIR = Path(__file__).parent.parent / "fixtures" / "doc"
SAMPLE = DOC_DIR / "resume-lo.doc"

NON_ENGLISH = [
    "Deutsch: Größenordnung, Übermut.",
    "Polski: Łódź, źdźbło.",
    "Ελληνικά: Καλημέρα κόσμε.",
    "Русский: Привет, инженер.",
    "日本語: 技術者の履歴書.",
    "中文: 系统工程师.",
    "Türkçe: İstanbul, ğüşıöç.",
]


def _write(tmp_path, data: bytes, name="hostile.doc") -> str:
    p = tmp_path / name
    p.write_bytes(data)
    return str(p)


def _fib_offset(data: bytes) -> int:
    """Where the WordDocument stream (and its FIB) starts in the sample file."""
    off = data.find(struct.pack("<H", 0xA5EC))
    assert off > 0 and off % 512 == 0
    return off


def _rename_stream(data: bytes, old: str, new: str) -> bytes:
    """Rename an OLE directory entry in place (name is UTF-16LE, 64 bytes, then a length)."""
    b = bytearray(data)
    old_raw = old.encode("utf-16-le") + b"\x00\x00"
    i = b.find(old_raw)
    assert i >= 0 and len(new) < 32
    new_raw = (new.encode("utf-16-le") + b"\x00\x00").ljust(64, b"\x00")
    b[i:i + 64] = new_raw
    struct.pack_into("<H", b, i + 64, len(new) * 2 + 2)
    return bytes(b)


class TestSamples:
    @pytest.mark.parametrize("name", ["resume-lo.doc", "resume-textutil.doc", "resume-extras-lo.doc"])
    def test_full_text_including_non_english_lines(self, name):
        text = read_doc(str(DOC_DIR / name))
        assert text.startswith("Marisol Quentin-Ährenfeld\n")
        assert "Engineer with “nineteen years” of building telemetry pipelines" in text
        assert "Certified Vortex Practitioner (2019) & Advanced Gridwork Diploma (2015)." in text
        for line in NON_ENGLISH:
            assert line in text

    @pytest.mark.parametrize("name", ["resume-lo.doc", "resume-textutil.doc"])
    def test_table_rows_stay_rows(self, name):
        lines = read_doc(str(DOC_DIR / name)).splitlines()
        assert "Area\tTools\tYears" in lines
        assert "Languages\tC++, Rust, Python\t15" in lines
        assert "Cloud\tKubernetes, Terraform\t6" in lines

    def test_list_items_are_marked(self):
        lines = read_doc(str(SAMPLE)).splitlines()
        assert "- Cut ingest latency from 4.2 s to 310 ms across 12,000 turbines." in lines
        assert "- Wrote the depot scheduling service." in lines
        assert "Experience" in lines  # headings are not list items

    def test_header_footnote_and_text_box_are_read(self):
        text = read_doc(str(DOC_DIR / "resume-extras-lo.doc"))
        assert "Header line: Marisol Quentin-Ährenfeld · Curriculum Vitae" in text
        assert "Footnote: diploma awarded with distinction." in text
        assert "Sidebar box: available from March, open to relocation." in text

    def test_no_control_characters_survive(self):
        text = read_doc(str(DOC_DIR / "resume-extras-lo.doc"))
        assert not [c for c in text if ord(c) < 0x20 and c not in "\t\n"]


class TestRefusals:
    def test_password_protected(self):
        with pytest.raises(DocReadError) as e:
            read_doc(str(DOC_DIR / "password.doc"))
        assert e.value.reason == word97.PASSWORD_REASON
        assert "password" in e.value.reason

    def test_encrypted_flag(self, tmp_path):
        b = bytearray(SAMPLE.read_bytes())
        b[_fib_offset(b) + 0x0B] |= 0x01  # fEncrypted
        with pytest.raises(DocReadError, match="password-protected"):
            read_doc(_write(tmp_path, bytes(b)))

    def test_encrypted_docx_in_an_ole_container(self, tmp_path):
        data = _rename_stream(SAMPLE.read_bytes(), "WordDocument", "EncryptedPackage")
        data = _rename_stream(data, "1Table", "EncryptionInfo")
        with pytest.raises(DocReadError, match="password-protected"):
            read_doc(_write(tmp_path, data))

    def test_word6(self, tmp_path):
        b = bytearray(SAMPLE.read_bytes())
        struct.pack_into("<H", b, _fib_offset(b) + 2, 0x0065)
        with pytest.raises(DocReadError) as e:
            read_doc(_write(tmp_path, bytes(b)))
        assert e.value.reason == word97.TOO_OLD_REASON
        assert "Word 95 or older" in e.value.reason and ".docx" in e.value.reason

    def test_other_office_file(self, tmp_path):
        data = _rename_stream(SAMPLE.read_bytes(), "WordDocument", "Workbook")
        with pytest.raises(DocReadError) as e:
            read_doc(_write(tmp_path, data))
        assert e.value.reason == word97.NOT_WORD_REASON

    def test_too_large(self, monkeypatch):
        monkeypatch.setattr(word97, "MAX_CHARS", 200)
        with pytest.raises(DocReadError, match="too large to read"):
            read_doc(str(SAMPLE))


class TestDamagedFiles:
    """Each must end in a DocReadError saying the file is damaged, quickly."""

    def _assert_damaged(self, path):
        started = time.monotonic()
        with pytest.raises(DocReadError) as e:
            read_doc(path)
        assert e.value.reason.startswith("the file is damaged (")
        assert time.monotonic() - started < 5

    def test_empty(self, tmp_path):
        self._assert_damaged(_write(tmp_path, b""))

    def test_truncated(self, tmp_path):
        data = SAMPLE.read_bytes()
        self._assert_damaged(_write(tmp_path, data[: len(data) // 3]))

    def test_ole_magic_then_garbage(self, tmp_path):
        import random

        rng = random.Random(1212)
        data = SAMPLE.read_bytes()[:512] + bytes(rng.randrange(256) for _ in range(16384))
        self._assert_damaged(_write(tmp_path, data))

    def test_piece_table_pointer_out_of_range(self, tmp_path):
        b = bytearray(SAMPLE.read_bytes())
        fib = _fib_offset(b)
        csw = struct.unpack_from("<H", b, fib + 32)[0]
        p = fib + 34 + csw * 2
        cslw = struct.unpack_from("<H", b, p)[0]
        p += 2 + cslw * 4 + 2
        struct.pack_into("<II", b, p + 33 * 8, 0x7FFFFF00, 0x7FFFFFFF)  # fcClx, lcbClx
        self._assert_damaged(_write(tmp_path, bytes(b)))

    def test_sector_table_loop(self, tmp_path):
        b = bytearray(SAMPLE.read_bytes())
        first_fat_sector = struct.unpack_from("<I", b, 0x4C)[0]
        fat_off = 512 * (first_fat_sector + 1)
        dir_start = struct.unpack_from("<I", b, 0x30)[0]
        struct.pack_into("<I", b, fat_off + 4 * dir_start, dir_start)  # directory chain points at itself
        self._assert_damaged(_write(tmp_path, bytes(b)))

    def test_not_ole_at_all(self, tmp_path):
        self._assert_damaged(_write(tmp_path, b"Plain text pretending to be Word.\n"))


class TestClean:
    def test_field_code_dropped_and_result_kept(self):
        raw = 'Mail \x13 HYPERLINK "mailto:x@example.invalid" \x14x@example.invalid\x15 today\r'
        assert clean(raw) == "Mail x@example.invalid today"

    def test_nested_fields(self):
        raw = "a\x13 IF \x13 DATE \x14ignored\x15 \x14kept\x15b"
        assert clean(raw) == "akeptb"

    def test_breaks_and_special_characters(self):
        raw = "one\rtwo\x0bthree\x0cfour\x1enon\x1fbreak\x02\x01\x08\r\r  \t\r"
        assert clean(raw) == "one\ntwo\nthree\nfour-nonbreak"

    def test_without_fields_is_a_plain_translate(self):
        assert clean("Café\x07\r") == "Café"

    def test_deeply_nested_fields_are_linear(self):
        raw = "start\x13" * 200_000 + "hidden" + "\x15" * 200_000 + "\rend"
        started = time.monotonic()
        assert clean(raw) == "start\nend"
        assert time.monotonic() - started < 2

    def test_unbalanced_marks_do_not_break_it(self):
        assert clean("\x15\x14a\x13b") == "a"
        assert clean("x\x14y\x15z") == "xyz"


TTP = struct.pack("<HB", 0x2417, 1)  # sprmPFTtp: this paragraph ends a table row
LIST = struct.pack("<HH", 0x460B, 1)  # sprmPIlfo: this paragraph is a list item


class TestBuiltFiles:
    """Files built from parts (tests/fixtures/cfb.py), for cases no writer at hand makes."""

    def test_emoji_before_cell_marks_a_row_end_and_in_a_list_item(self, tmp_path):
        # 😀 is two UTF-16 code units but one Python character; marks after it must not shift.
        text = "😀A\x07B\x07\x07😀 item\rPlain\r"
        runs = [(0, 4, b""), (4, 6, b""), (6, 7, TTP), (7, 15, LIST), (15, 21, b"")]
        data = cfb.word_file(text.encode("utf-16-le"), compressed=False, papx_runs=runs)
        assert read_doc(_write(tmp_path, data)) == "😀A\tB\n- 😀 item\nPlain"

    def test_list_item_starting_with_an_emoji_after_a_table(self, tmp_path):
        text = "x\x07y\x07\x07😀 first\r😀 second\r"
        runs = [(0, 2, b""), (2, 4, b""), (4, 5, TTP), (5, 14, LIST), (14, 24, LIST)]
        data = cfb.word_file(text.encode("utf-16-le"), compressed=False, papx_runs=runs)
        assert read_doc(_write(tmp_path, data)).splitlines() == ["x\ty", "- 😀 first", "- 😀 second"]

    def test_overlapping_pieces_are_refused(self, tmp_path):
        # A 4 KB paragraph named 1,000 times would claim 4 million characters.
        para = (b"Invented filler sentence about an invented engineer. " * 80)[:4000] + b"\r"
        data = cfb.word_file(para, compressed=True, pieces=[(len(para), 1024, True)] * 1000)
        with pytest.raises(DocReadError, match=r"^the file is damaged \(its pieces overlap\)$"):
            read_doc(_write(tmp_path, data))

    def test_adjacent_pieces_are_fine(self, tmp_path):
        text = b"Invented Person\rInvented Engineer\r"
        data = cfb.word_file(text, compressed=True, pieces=[(16, 1024, True), (len(text) - 16, 1040, True)])
        assert read_doc(_write(tmp_path, data)) == "Invented Person\nInvented Engineer"

    def test_millions_of_cell_marks_are_cheap(self, tmp_path):
        data = cfb.word_file(b"Invented\r" + b"\x07" * 4_990_000, compressed=True)
        started = time.monotonic()
        assert read_doc(_write(tmp_path, data)) == "Invented"
        assert time.monotonic() - started < 3


class TestTrackedChanges:
    def test_deleted_text_is_dropped_and_hidden_text_kept(self):
        text = read_doc(str(DOC_DIR / "tracked.doc"))
        assert text.splitlines() == [
            "Kept before after.",
            "Hidden: HIDDENTEXT visible.",
            "Invented closing line.",
        ]
        assert "DELETED" not in text
