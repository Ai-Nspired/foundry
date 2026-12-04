// Excel (.xlsx): a ZIP of XML. A sheet is rows of cells, so a row is the unit — the same
// unit a CSV already uses.
//
// The cells are flattened to tab-separated text and handed to the CSV lexer, so an .xlsx
// gets the same offsets, the same citations and the same round-trip proof a .csv gets.
// Only the kinds differ (xlsx.row / xlsx.header), which is what `alias` is for.

import { survey } from './survey.js';
import { readZip } from './unzip.js';

function sample(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return new TextDecoder('latin1').decode(data.subarray(0, Math.min(data.length, 8192)));
}

export function looksLikeXlsx(bytes, name = '') {
  if (/\.(xlsx|xlsm)$/i.test(String(name))) return true;
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (data.length < 4 || data[0] !== 0x50 || data[1] !== 0x4b) return false;
  const head = sample(data);
  return head.includes('xl/workbook') || head.includes('xl/worksheets/');
}

function decodeXml(text) {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function sharedStrings(xml) {
  if (!xml) return [];
  const out = [];
  const si = /<si>([\s\S]*?)<\/si>/g;
  let m;
  while ((m = si.exec(xml))) {
    const parts = [...m[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((x) => decodeXml(x[1]));
    out.push(parts.join(''));
  }
  return out;
}

function cellText(attrs, body, strings) {
  const type = /t="([^"]+)"/.exec(attrs)?.[1] ?? null;

  if (type === 'inlineStr') {
    const inline = /<is>([\s\S]*?)<\/is>/.exec(body)?.[1] ?? '';
    return [...inline.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((x) => decodeXml(x[1])).join('');
  }

  const raw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? '';
  if (type === 's') {
    const index = Number(raw);
    return Number.isFinite(index) ? (strings[index] ?? '') : '';
  }
  if (type === 'str') return decodeXml(raw);
  return raw === '' ? '' : decodeXml(raw);
}

export async function extractXlsx(bytes) {
  const zip = await readZip(bytes);
  const decoder = new TextDecoder('utf-8');

  const stringsEntry = zip.entries.find((e) => e.name === 'xl/sharedStrings.xml');
  const strings = stringsEntry ? sharedStrings(decoder.decode(await zip.read(stringsEntry.name))) : [];

  const workbookEntry = zip.entries.find((e) => e.name === 'xl/workbook.xml');
  const workbook = workbookEntry ? decoder.decode(await zip.read(workbookEntry.name)) : '';
  const names = [...workbook.matchAll(/<sheet\s[^>]*name="([^"]*)"/g)].map((m) => decodeXml(m[1]));

  const sheets = zip.entries
    .filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/.test(e.name))
    .sort((a, b) => Number(/(\d+)\.xml$/.exec(a.name)[1]) - Number(/(\d+)\.xml$/.exec(b.name)[1]));

  if (!sheets.length) throw new Error('not a workbook: no xl/worksheets/sheetN.xml inside the archive');

  let text = '';
  const meta = [];

  for (let s = 0; s < sheets.length; s += 1) {
    const xml = decoder.decode(await zip.read(sheets[s].name));
    const start = text.length;
    let rowCount = 0;
    let widest = 0;

    const rows = xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g);
    for (const row of rows) {
      const cells = [...row[1].matchAll(/<c([^>]*)>([\s\S]*?)<\/c>/g)].map((c) => cellText(c[1], c[2], strings));
      if (!cells.length || cells.every((c) => c === '')) continue;
      widest = Math.max(widest, cells.length);
      text += cells.join('\t') + '\n';
      rowCount += 1;
    }

    meta.push({
      index: s + 1,
      name: names[s] ?? `sheet${s + 1}`,
      start,
      end: text.length,
      rows: rowCount,
      cells: widest,
    });
  }

  return { text, sheets: meta };
}

function sheetOf(sheets, offset) {
  for (const sheet of sheets) if (offset >= sheet.start && offset < sheet.end) return sheet.index;
  return sheets.length ? sheets[sheets.length - 1].index : null;
}

export async function surveyXlsx(data, { path = '', taxonomy, grammar } = {}) {
  const fileBytes = data?.byteLength ?? data?.length ?? 0;
  const { text, sheets } = await extractXlsx(data);

  const report = survey(text, { language: 'csv', alias: 'xlsx', path, taxonomy, grammar });

  report.language = 'xlsx';
  report.xlsx = {
    fileBytes,
    extractedChars: text.length,
    sheetCount: sheets.length,
    rows: report.csv?.rows ?? 0,
    sheets,
  };

  report.rangeList = report.rangeList.map((range) => ({ ...range, sheet: sheetOf(sheets, range.start) }));

  if (report.csv) {
    report.csv.records = report.csv.records.map((record) => ({ ...record, sheet: sheetOf(sheets, record.start) }));
  }

  report.note =
    `Excel workbook: ${sheets.length} sheet(s), ${report.csv?.rows ?? 0} row(s), ${text.length} chars. ` +
    `Every range is one row, so row N, offset M points back at the source; each sheet's row span is in xlsx.sheets.`;


  Object.defineProperty(report, 'text', { value: text, enumerable: false, configurable: true });

  return report;
}
