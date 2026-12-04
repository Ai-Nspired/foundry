# Fixtures

Every file here exists so CI can prove one thing the tool claims: that it reads that
format and rebuilds it from its own ranges. `scripts/check-fixtures.mjs` surveys each one
and asserts the facts below, so a change in any reader has to keep them true.

| file | what it proves | expected |
| --- | --- | --- |
| `appeal.eml` | MIME: a plain body, a quoted reply, one base64 CSV exhibit | `eml.quote` = 1, attachment `format: csv`, `pass: true` |
| `appeal.rtf` | RTF control words, `\'e9`, `\emdash`, paragraph breaks | 5 paragraphs, codepage 1252, text keeps "Café" and "—" |
| `bom.csv` | A UTF-8 byte-order mark is not part of the first cell | charset `utf-8`, `bom: true`, text starts `name,role` |
| `utf16.csv` | BOM-less UTF-16LE detected from the zero-byte pattern | charset `utf-16le`, text reads as CSV |
| `latin1.txt` | Bytes that are not UTF-8 fall back to windows-1252, not U+FFFD | charset `windows-1252`, text keeps "Café" |
| `twocol.pdf` | Two columns are measured from text geometry, not guessed | `pdf.columns.columns` = 2, page 1 multi-column |
| `onecol.pdf` | A single column is not split by a wide inter-word gap | `pdf.columns.columns` = 1 |
| `scan.pdf` | A PDF with no text layer is gated, not silently empty | status `needs-ocr`, page 1 |
| `third-party/simple.doc` | Word 97 piece table, compressed pieces | `doc.pieceTable`, 1 piece, text recovered |
| `third-party/Simple.xls` | BIFF8 sheet directory and shared strings | `xls.sheetCount` = 3, `replaceMe` recovered |

The `.doc` and `.xls` fixtures are copied unmodified from the Apache POI project's test
data (`test-data/document/simple.doc` and `test-data/spreadsheet/Simple.xls` in
<https://github.com/apache/poi>), which is licensed under the Apache License 2.0. They are
here only as inputs for the readers; nothing from POI is compiled, linked or derived.
