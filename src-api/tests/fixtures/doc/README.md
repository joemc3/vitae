# Word 97-2003 (.doc) test files

Every name, place, employer and line of text in these files is invented. They were
made from `resume.html` (in this folder), an invented résumé with a bulleted list, a
numbered list, a table and lines in German, French, Spanish, Polish, Greek, Russian,
Japanese, Chinese and Turkish.

| File | Made with |
|---|---|
| `resume-lo.doc` | LibreOffice 25, headless, `MS Word 97` export filter |
| `resume-lo.docx` | the same document, `MS Word 2007 XML` filter (used as "a .docx renamed .doc") |
| `password.doc` | `MS Word 97` filter with an invented password; the reader must refuse it |
| `resume-extras-lo.doc` | `MS Word 97` filter, after adding a page header, a footnote and a text box (lines starting "Header line:", "Footnote:", "Sidebar box:") |
| `resume-textutil.doc` | macOS `textutil -convert doc resume.html`, a second, independent writer |
| `tracked.doc` | `soffice --headless --convert-to "doc:MS Word 97" tracked.fodt`: one tracked deletion ("DELETEDWORDS", by an invented editor) and one hidden word ("HIDDENTEXT"); the reader drops the first and keeps the second |

Files with structures no writer at hand makes (an emoji before table marks, overlapping
pieces, millions of cell marks) are built in the tests with `tests/fixtures/cfb.py`.
Damaged and hostile variants (truncated files, a patched header, a looping sector
table and so on) are built from `resume-lo.doc` inside the tests, not stored here.
