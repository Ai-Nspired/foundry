// Word 97–2003 (.doc): the text lives in the WordDocument stream, in pieces described by
// a table in 0Table/1Table. It is not a rendering format and there is no XML to walk, so
// the job is: read the piece table, decode every piece, and hand the text to the same text
// lexer a paste gets.
//
// This understands the Word 97 binary format (nFib 101+) and falls back to the Word 6/95
// layout when no piece table is present. It does not read formatting, comments or
// footnotes: the survey counts what a reader would read, and says so.

import { readCfb, isCfb } from './cfb.js';
import { survey } from './survey.js';
import { parseText } from './lex-text.js';
import { retag } from './tree.js';
import { decodeBytes } from './encoding.js';

export function looksLikeDoc(bytes, name = '') {
  if (!isCfb(bytes)) return false;
  if (/\.docx$/i.test(String(name))) return false;
  if (/\.doc$/i.test(String(name))) return true;
  try {
    const cfb = readCfb(bytes);
    return cfb.has('WordDocument');
  } catch {
    return false;
  }
}

function u16(view, offset) {
  return view.getUint16(offset, true);
}

function u32(view, offset) {
  return view.getUint32(offset, true);
}

function fibOf(word) {
  const view = new DataView(word.buffer, word.byteOffset, word.byteLength);
  const wIdent = u16(view, 0);
  const nFib = u16(view, 2);
  const flags = u16(view, 10);
  const csw = offsetSafe(word, () => u16(view, 32), 0);
  let pos = 34 + csw * 2;
  const cslw = offsetSafe(word, () => u16(view, pos), 0);
  pos += 2;
  const ccpText = cslw >= 4 ? offsetSafe(word, () => u32(view, pos + 12), 0) : 0;
  pos += cslw * 4;
  // cbRgFcLcb sits between FibRgLw and the fc/lcb pairs; skipping it is what makes the
  // pair offsets land on fcClx rather than eight bytes short.
  const cbRgFcLcb = offsetSafe(word, () => u16(view, pos), 0);
  pos += 2;
  const fcClxPos = pos + Math.min(33, cbRgFcLcb - 1) * 8;
  const fcClx = offsetSafe(word, () => u32(view, fcClxPos), 0);
  const lcbClx = offsetSafe(word, () => u32(view, fcClxPos + 4), 0);
  return {
    wIdent,
    nFib,
    table: (flags & 0x0200) !== 0 ? '1Table' : '0Table',
    ccpText,
    fcClx,
    lcbClx,
    fcMin: offsetSafe(word, () => u32(view, 24), 0),
    fcMac: offsetSafe(word, () => u32(view, 28), 0),
  };
}

function offsetSafe(bytes, fn, fallback) {
  try {
    const value = fn();
    return Number.isFinite(value) && value >= 0 && value <= bytes.length * 2 ? value : fallback;
  } catch {
    return fallback;
  }
}

// A piece table: CPs say where each piece sits in the logical text, PCDs say where its
// bytes are and whether they are 8-bit (compressed) or UTF-16.
function piecesOf(table, fib) {
  if (!table || !fib.fcClx || !fib.lcbClx) return null;
  const view = new DataView(table.buffer, table.byteOffset, table.byteLength);
  const end = Math.min(table.length, fib.fcClx + fib.lcbClx);

  let offset = fib.fcClx;
  while (offset < end) {
    const kind = table[offset];
    if (kind === 1) {
      const cb = u16(view, offset + 1);
      offset += 3 + cb;
      continue;
    }
    if (kind !== 2) return null;

    const lcb = u32(view, offset + 1);
    const plc = table.subarray(offset + 5, Math.min(end, offset + 5 + lcb));
    const count = Math.floor((lcb - 4) / 12);
    if (count <= 0) return null;

    const pcdBase = 4 * (count + 1);
    const pieces = [];
    const start = new DataView(plc.buffer, plc.byteOffset, plc.byteLength);
    for (let i = 0; i < count; i += 1) {
      const from = start.getUint32(i * 4, true);
      const to = start.getUint32(i * 4 + 4, true);
      const fcRaw = start.getUint32(pcdBase + i * 8 + 2, true);
      const compressed = (fcRaw & 0x40000000) !== 0;
      pieces.push({
        from,
        to,
        fc: compressed ? (fcRaw & 0x3fffffff) >>> 1 : fcRaw & 0x3fffffff,
        compressed,
      });
    }
    return pieces;
  }

  return null;
}

export function extractDocText(word, cfb) {
  const fib = fibOf(word);
  if (fib.wIdent !== 0xa5ec && fib.wIdent !== 0xa5dc) {
    throw new Error(`not a Word document: signature 0x${fib.wIdent.toString(16)}`);
  }

  const table = cfb.read(fib.table) ?? cfb.read(fib.table === '1Table' ? '0Table' : '1Table');
  const pieces = piecesOf(table, fib);

  let raw = '';
  let compressedPieces = 0;
  let used = 0;

  if (pieces?.length) {
    const limit = fib.ccpText || Number.MAX_SAFE_INTEGER;
    for (const piece of pieces) {
      if (piece.from >= limit) break;
      const chars = Math.min(piece.to - piece.from, limit - piece.from);
      if (chars <= 0) continue;

      const byteLength = piece.compressed ? chars : chars * 2;
      const slice = word.subarray(piece.fc, Math.min(word.length, piece.fc + byteLength));
      raw += piece.compressed ? decodeBytes(slice, 'windows-1252') : new TextDecoder('utf-16le').decode(slice);
      if (piece.compressed) compressedPieces += 1;
      used += 1;
    }
  }

  // Word 6/95 has no piece table: the text is one run between fcMin and fcMac.
  if (!raw && fib.fcMin && fib.fcMac > fib.fcMin) {
    raw = decodeBytes(word.subarray(fib.fcMin, Math.min(word.length, fib.fcMac)), 'windows-1252');
    used = 1;
  }

  return {
    text: normalize(raw),
    nFib: fib.nFib,
    pieces: used,
    compressedPieces,
    ccpText: fib.ccpText,
    table: fib.table,
    pieceTable: Boolean(pieces),
  };
}

function normalize(raw) {
  return raw
    // A Word paragraph mark is \r; two newlines is what makes the text lexer give one
    // range per paragraph, which is the unit a reader sees.
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n\n')
    .replace(/\x07/g, '\t')
    .replace(/[\x0b\x0c]/g, '\n\n')
    .replace(/[\x13\x14\x15]/g, '')
    .replace(/\x01/g, '')
    .replace(/[\x00-\x08\x0e-\x1f]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim() + '\n';
}

export async function surveyDoc(data, { path = '', taxonomy, grammar } = {}) {
  const fileBytes = data?.byteLength ?? data?.length ?? 0;
  const cfb = readCfb(data);
  const word = cfb.read('WordDocument');
  if (!word) throw new Error('compound file has no WordDocument stream');

  const extracted = extractDocText(word, cfb);
  const text = extracted.text;
  const blocks = parseText(text).nodes;
  const paragraphs = blocks.length;

  const hints = blocks.map(() => ({ kind: 'doc.paragraph', group: 'content' }));
  const report = survey(text, { language: 'text', path, taxonomy, grammar, hints });

  report.language = 'doc';
  report.doc = {
    fileBytes,
    extractedChars: text.length,
    paragraphs,
    nFib: extracted.nFib,
    pieces: extracted.pieces,
    compressedPieces: extracted.compressedPieces,
    pieceTable: extracted.pieceTable,
    streams: cfb.names.filter((name) => !name.startsWith('\u0005')),
  };

  Object.defineProperty(report, 'text', { value: text, enumerable: false, configurable: true });

  report.note =
    `Word 97–2003 document: ${paragraphs} paragraph(s), ${text.length} chars from ` +
    `${extracted.pieces} piece(s)${extracted.pieceTable ? ' via the piece table' : ' (Word 6/95 layout)'}. ` +
    `Formatting, comments and footnotes are not read; every range is one paragraph.`;

  return retag(report, 'doc');
}
