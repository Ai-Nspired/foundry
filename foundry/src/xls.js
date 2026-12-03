// Excel 97–2003 (.xls): BIFF8 records inside a compound file. Cells are picked out of
// the sheet substreams and written as TSV, then handed to the same CSV lexer an .xlsx or a
// pasted table uses — one row, one range, one place to cite.
//
// Numbers are written as the stored number, which means a date shows as its serial value.
// The survey is counting rows, not deciding what a cell means; the alternative is a
// date-format table the size of a small library, and that belongs to extraction.

import { readCfb, isCfb } from './cfb.js';
import { survey } from './survey.js';

export function looksLikeXls(bytes, name = '') {
  if (!isCfb(bytes)) return false;
  if (/\.xlsx$/i.test(String(name))) return false;
  if (/\.xls$/i.test(String(name))) return true;
  try {
    const cfb = readCfb(bytes);
    return cfb.has('Workbook') || cfb.has('Book');
  } catch {
    return false;
  }
}

const u16 = (bytes, offset) => bytes[offset] | (bytes[offset + 1] << 8);
const u32 = (bytes, offset) =>
  (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
const f64 = (bytes, offset) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 8);
  return view.getFloat64(0, true);
};

function recordsOf(stream) {
  const out = [];
  let offset = 0;
  while (offset + 4 <= stream.length) {
    const type = u16(stream, offset);
    const length = u16(stream, offset + 2);
    if (offset + 4 + length > stream.length) break;
    out.push({ type, data: stream.subarray(offset + 4, offset + 4 + length), at: offset });
    offset += 4 + length;
  }
  return out;
}

function sheetName(data) {
  const cch = data[6];
  const flags = data[7];
  const wide = (flags & 0x01) !== 0;
  let name = '';
  for (let i = 0; i < cch; i += 1) {
    name += wide ? String.fromCharCode(u16(data, 8 + i * 2)) : String.fromCharCode(data[8 + i] ?? 0);
  }
  return name;
}

// Shared string table, including its CONTINUE records. A string can straddle a record
// boundary, and the continuation begins with a fresh option byte — that is the whole
// reason this is not a loop over one buffer.
function sstStrings(chunks) {
  const cursor = { chunk: 0, pos: 0 };
  const strings = [];

  const atEnd = () => cursor.chunk >= chunks.length;
  const advance = () => {
    while (!atEnd() && cursor.pos >= chunks[cursor.chunk].length) {
      cursor.chunk += 1;
      cursor.pos = 0;
    }
  };
  const u8 = () => {
    advance();
    if (atEnd()) return 0;
    return chunks[cursor.chunk][cursor.pos++];
  };
  const u16c = () => u8() | (u8() << 8);
  const u32c = () => (u8() | (u8() << 8) | (u8() << 16) | (u8() << 24)) >>> 0;

  const total = chunks.length ? u32c() : 0;
  const unique = chunks.length ? u32c() : 0;
  const limit = Math.min(unique, 100000);

  for (let i = 0; i < limit; i += 1) {
    advance();
    if (atEnd()) break;

    const cch = u16c();
    const flags = u8();
    let wide = (flags & 0x01) !== 0;

    let text = '';
    let left = cch;
    while (left > 0) {
      advance();
      if (atEnd()) break;
      const chunk = chunks[cursor.chunk];

      if (cursor.pos >= chunk.length) {
        cursor.chunk += 1;
        cursor.pos = 0;
        if (atEnd()) break;
        wide = (chunks[cursor.chunk][cursor.pos++] & 0x01) !== 0;
        continue;
      }

      if (wide) {
        if (cursor.pos + 2 > chunk.length) {
          // A UTF-16 code unit split across records: the low byte is here, the high byte
          // is at the front of the next chunk after its option byte.
          const low = chunk[cursor.pos];
          cursor.chunk += 1;
          cursor.pos = 0;
          if (atEnd()) break;
          wide = (chunks[cursor.chunk][cursor.pos++] & 0x01) !== 0;
          const high = chunks[cursor.chunk][cursor.pos++] ?? 0;
          text += String.fromCharCode(low | (high << 8));
          left -= 1;
          continue;
        }
        text += String.fromCharCode(chunk[cursor.pos] | (chunk[cursor.pos + 1] << 8));
        cursor.pos += 2;
      } else {
        text += String.fromCharCode(chunk[cursor.pos]);
        cursor.pos += 1;
      }
      left -= 1;
    }

    // Rich-text runs and phonetic data follow the characters and must be consumed.
    if (flags & 0x08) {
      const runs = u16c();
      for (let r = 0; r < runs * 4; r += 1) u8();
    }
    if (flags & 0x04) {
      const size = u32c();
      for (let r = 0; r < size; r += 1) u8();
    }

    strings.push(text);
  }

  return { strings, total, unique };
}

function rkValue(raw) {
  let value;
  if (raw & 0x02) {
    // A 30-bit signed integer, then optionally divided by 100.
    value = (raw | 0) >> 2;
  } else {
    // A float with its low two bits replaced by flags: they are not part of the mantissa.
    const bytes = new Uint8Array(8);
    const view = new DataView(bytes.buffer);
    view.setUint32(0, 0, true);
    view.setUint32(4, raw & 0xfffffffc, true);
    value = view.getFloat64(0, true);
  }
  if (raw & 0x01) value /= 100;
  return value;
}

function formatNumber(value) {
  if (!Number.isFinite(value)) return String(value);
  if (Number.isInteger(value)) return String(value);
  return String(Number(value.toPrecision(12)));
}

function formulaValue(data) {
  const result = data.subarray(6, 14);
  if (result.length < 8) return null;
  if (result[6] === 0xff && result[7] === 0xff) {
    const kind = result[0];
    if (kind === 0x00) return { pendingString: true };
    if (kind === 0x01) return String(result[2] !== 0);
    if (kind === 0x02) return '';
    if (kind === 0x03) return '';
    return '';
  }
  return formatNumber(f64(result, 0));
}

function cellsOfSheet(stream, start, strings) {
  const cells = new Map();
  let maxRow = -1;
  let maxCol = -1;
  let pending = null;
  let depth = 0;

  const put = (row, col, value) => {
    if (row < 0 || col < 0 || row > 1048575 || col > 16383) return;
    cells.set(`${row}:${col}`, value);
    if (row > maxRow) maxRow = row;
    if (col > maxCol) maxCol = col;
  };

  let offset = start;
  while (offset + 4 <= stream.length) {
    const type = u16(stream, offset);
    const length = u16(stream, offset + 2);
    if (offset + 4 + length > stream.length) break;
    const data = stream.subarray(offset + 4, offset + 4 + length);

    if (type === 0x0809) depth += 1;
    else if (type === 0x000a) {
      depth -= 1;
      if (depth <= 0) break;
    } else if (type === 0x00fd) {
      put(u16(data, 0), u16(data, 2), strings[u32(data, 6)] ?? '');
    } else if (type === 0x0204) {
      const cch = u16(data, 6);
      const flags = data[8] ?? 0;
      const wide = (flags & 0x01) !== 0;
      let text = '';
      for (let i = 0; i < cch; i += 1) {
        text += wide ? String.fromCharCode(u16(data, 9 + i * 2)) : String.fromCharCode(data[9 + i] ?? 0);
      }
      put(u16(data, 0), u16(data, 2), text);
    } else if (type === 0x0203) {
      put(u16(data, 0), u16(data, 2), formatNumber(f64(data, 6)));
    } else if (type === 0x027e) {
      put(u16(data, 0), u16(data, 2), formatNumber(rkValue(u32(data, 6))));
    } else if (type === 0x00bd) {
      const row = u16(data, 0);
      const first = u16(data, 2);
      const count = Math.floor((length - 6) / 6);
      for (let i = 0; i < count; i += 1) {
        put(row, first + i, formatNumber(rkValue(u32(data, 4 + i * 6 + 2))));
      }
    } else if (type === 0x0205) {
      put(u16(data, 0), u16(data, 2), data[7] ? '' : String(data[6] !== 0));
    } else if (type === 0x0006) {
      const value = formulaValue(data);
      if (value && typeof value === 'object' && value.pendingString) pending = { row: u16(data, 0), col: u16(data, 2) };
      else if (value != null) put(u16(data, 0), u16(data, 2), value);
    } else if (type === 0x0207 && pending) {
      // STRING carries the cached text of the formula just read, in the same layout as
      // LABEL: a character count, an option byte, then the characters.
      const cch = u16(data, 0);
      const flags = data[2] ?? 0;
      const wide = (flags & 0x01) !== 0;
      let value = '';
      for (let i = 0; i < cch; i += 1) {
        value += wide ? String.fromCharCode(u16(data, 3 + i * 2)) : String.fromCharCode(data[3 + i] ?? 0);
      }
      put(pending.row, pending.col, value);
      pending = null;
    }

    offset += 4 + length;
  }

  return { cells, maxRow, maxCol };
}

export function extractXls(data) {
  const cfb = readCfb(data);
  const stream = cfb.read('Workbook') ?? cfb.read('Book');
  if (!stream) throw new Error('compound file has no Workbook stream');

  const records = recordsOf(stream);

  // Shared strings, with their CONTINUE records.
  const strings = [];
  for (let i = 0; i < records.length; i += 1) {
    if (records[i].type !== 0x00fc) continue;
    const chunks = [records[i].data];
    let j = i + 1;
    while (j < records.length && records[j].type === 0x003c) {
      chunks.push(records[j].data);
      j += 1;
    }
    strings.push(...sstStrings(chunks).strings);
    break;
  }
  const sheets = [];
  for (const record of records) {
    if (record.type !== 0x0085) continue;
    sheets.push({ start: u32(record.data, 0), name: sheetName(record.data) });
  }

  let text = '';
  const meta = [];
  for (let index = 0; index < sheets.length; index += 1) {
    const sheet = sheets[index];
    const { cells, maxRow, maxCol } = cellsOfSheet(stream, sheet.start, strings);

    const start = text.length;
    let rows = 0;
    let widest = 0;

    for (let row = 0; row <= maxRow; row += 1) {
      const line = [];
      let filled = false;
      for (let col = 0; col <= maxCol; col += 1) {
        const value = cells.get(`${row}:${col}`);
        if (value !== undefined && value !== '') filled = true;
        line.push(value ?? '');
      }
      if (!filled) continue;
      while (line.length && line[line.length - 1] === '') line.pop();
      widest = Math.max(widest, line.length);
      text += line.join('\t') + '\n';
      rows += 1;
    }

    meta.push({ index: index + 1, name: sheet.name, start, end: text.length, rows, cells: widest });
  }

  return { text, sheets: meta };
}

function sheetOf(sheets, offset) {
  for (const sheet of sheets) if (offset >= sheet.start && offset < sheet.end) return sheet.index;
  return sheets.length ? sheets[sheets.length - 1].index : null;
}

export async function surveyXls(data, { path = '', taxonomy, grammar } = {}) {
  const fileBytes = data?.byteLength ?? data?.length ?? 0;
  const { text, sheets } = extractXls(data);

  const report = survey(text, { language: 'csv', alias: 'xls', path, taxonomy, grammar });

  report.xls = {
    fileBytes,
    extractedChars: text.length,
    sheetCount: sheets.length,
    rows: report.csv?.rows ?? 0,
    sheets,
    note: 'Numbers are stored values; a date cell appears as its serial number.',
  };

  report.rangeList = report.rangeList.map((range) => ({ ...range, sheet: sheetOf(sheets, range.start) }));
  if (report.csv) {
    report.csv.records = report.csv.records.map((record) => ({ ...record, sheet: sheetOf(sheets, record.start) }));
  }

  Object.defineProperty(report, 'text', { value: text, enumerable: false, configurable: true });

  report.note =
    `Excel 97–2003 workbook: ${sheets.length} sheet(s), ${report.csv?.rows ?? 0} row(s), ${text.length} chars. ` +
    `Every range is one row, so row N, offset M points back at the source; each sheet's row span is in xls.sheets.`;

  return report;
}
