// Rich Text Format: markup made of control words in braces. What a reader sees is the
// literal text between them, so that is what is kept — plus the paragraph, line, tab and
// cell breaks that decide where the paragraphs are.
//
// Destinations that hold metadata rather than content (font tables, styles, pictures,
// field instructions, headers) are skipped as whole groups, which is the same thing a
// reader does with them.

import { survey } from './survey.js';
import { parseText } from './lex-text.js';
import { retag } from './tree.js';
import { decodeBytes } from './encoding.js';

const SKIP = new Set([
  'fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'objdata', 'themedata',
  'colorschememapping', 'latentstyles', 'datastore', 'listtable', 'listoverridetable',
  'rsidtbl', 'generator', 'xmlnstbl', 'header', 'headerl', 'headerr', 'footer', 'footerl',
  'footerr', 'footnote', 'annotation', 'field', 'fldinst', 'bkmkstart', 'bkmkend',
  'filetbl', 'revtbl', 'pnseclvl', 'wgrffmtfilter', 'mmathPr', 'pgptbl', 'protusertbl',
]);

const SYMBOLS = {
  par: '\n\n',
  line: '\n',
  tab: '\t',
  cell: '\t',
  row: '\n',
  sect: '\n\n',
  page: '\n\n',
  emdash: '—',
  endash: '–',
  lquote: '‘',
  rquote: '’',
  ldblquote: '“',
  rdblquote: '”',
  bullet: '•',
  '~': ' ',
  '-': '',
  _: '',
  '|': '',
  '{': '{',
  '}': '}',
  '\\': '\\',
};

const CODEPAGE = {
  874: 'windows-874', 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5',
  1250: 'windows-1250', 1251: 'windows-1251', 1252: 'windows-1252', 1253: 'windows-1253',
  1254: 'windows-1254', 1255: 'windows-1255', 1256: 'windows-1256', 1257: 'windows-1257',
  1258: 'windows-1258', 65001: 'utf-8',
};

const HEX = /^[0-9a-f]{2}$/i;

function binaryString(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    out += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  }
  return out;
}

export function looksLikeRtf(bytes, name = '') {
  if (/\.rtf$/i.test(String(name))) return true;
  if (bytes.length < 5) return false;
  return binaryString(bytes.subarray(0, 5)) === '{\\rtf';
}

export function extractRtf(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const raw = binaryString(bytes);

  let text = '';
  let pending = [];
  let skip = false;
  let uc = 1;
  let ucPending = 0;
  let codepage = 1252;
  let controlWords = 0;
  const stack = [];

  const flush = () => {
    if (!pending.length) return;
    const charset = CODEPAGE[codepage] ?? 'windows-1252';
    text += decodeBytes(new Uint8Array(pending), charset);
    pending = [];
  };

  let i = 0;
  while (i < raw.length) {
    const c = raw[i];

    if (c === '{') {
      stack.push({ skip, uc, codepage });
      i += 1;
      continue;
    }

    if (c === '}') {
      flush();
      const previous = stack.pop();
      if (previous) {
        skip = previous.skip;
        uc = previous.uc;
        codepage = previous.codepage;
      }
      i += 1;
      continue;
    }

    if (c === '\\') {
      const next = raw[i + 1];

      if (next === '*') {
        skip = true;
        i += 2;
        continue;
      }

      if (next === "'") {
        const hex = raw.slice(i + 2, i + 4);
        if (HEX.test(hex)) {
          if (!skip) pending.push(parseInt(hex, 16));
          i += 4;
          continue;
        }
        i += 2;
        continue;
      }

      if (next === '\\' || next === '{' || next === '}') {
        flush();
        if (!skip) {
          if (ucPending > 0) ucPending -= 1;
          else text += next;
        }
        i += 2;
        continue;
      }

      // Control word: letters, an optional signed parameter, an optional space.
      let j = i + 1;
      while (j < raw.length && /[a-z]/i.test(raw[j])) j += 1;
      const word = raw.slice(i + 1, j);
      let parameter = null;
      let k = j;
      if (raw[k] === '-' || /[0-9]/.test(raw[k] ?? '')) {
        let n = k;
        while (n < raw.length && /[-0-9]/.test(raw[n])) n += 1;
        parameter = Number(raw.slice(k, n));
        k = n;
      }
      if (raw[k] === ' ') k += 1;

      if (!word) {
        // A symbol like \~ or \- after the backslash.
        const symbol = raw[i + 1];
        flush();
        if (!skip) {
          if (ucPending > 0) ucPending -= 1;
          else if (SYMBOLS[symbol] !== undefined) text += SYMBOLS[symbol];
        }
        i = Math.max(i + 2, j);
        continue;
      }

      controlWords += 1;
      i = k;

      if (word === 'bin' && parameter > 0) {
        i += parameter;
        continue;
      }

      if (SKIP.has(word)) {
        skip = true;
        continue;
      }

      if (word === 'uc') {
        uc = parameter ?? 1;
        continue;
      }

      if (word === 'ansicpg' && parameter) {
        flush();
        codepage = parameter;
        continue;
      }

      if (word === 'u' && parameter != null) {
        flush();
        if (skip) continue;
        const code = parameter < 0 ? parameter + 65536 : parameter;
        text += String.fromCharCode(code);
        ucPending = uc;
        continue;
      }

      if (word === 'plain' || word === 'pard') continue;

      const symbol = SYMBOLS[word];
      if (symbol !== undefined) {
        flush();
        if (!skip && ucPending > 0) ucPending -= 1;
        else if (!skip) text += symbol;
      }
      continue;
    }

    // Plain content.
    flush();
    if (!skip) {
      if (ucPending > 0) ucPending -= 1;
      else if (c === '\r' || c === '\n') {
        // RTF line breaks in the source are not breaks in the document.
      } else text += c;
    }
    i += 1;
  }

  flush();

  const clean = text
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]+\n/g, '\n')
    .trim();

  return { text: clean ? clean + '\n' : '', codepage, controlWords, codepageName: CODEPAGE[codepage] ?? 'windows-1252' };
}

export async function surveyRtf(data, { path = '', taxonomy, grammar } = {}) {
  const fileBytes = data?.byteLength ?? data?.length ?? 0;
  const extracted = extractRtf(data);
  const text = extracted.text;
  const blocks = parseText(text).nodes;

  const hints = blocks.map(() => ({ kind: 'rtf.paragraph', group: 'content' }));
  const report = survey(text, { language: 'text', path, taxonomy, grammar, hints });

  report.language = 'rtf';
  report.rtf = {
    fileBytes,
    extractedChars: text.length,
    paragraphs: blocks.length,
    codepage: extracted.codepage,
    codepageName: extracted.codepageName,
    controlWords: extracted.controlWords,
  };

  Object.defineProperty(report, 'text', { value: text, enumerable: false, configurable: true });

  report.note =
    `Rich Text: ${blocks.length} paragraph(s), ${text.length} chars, ${extracted.controlWords.toLocaleString('en-US')} control word(s) ` +
    `read as markup, codepage ${extracted.codepage}. Tables become tab-separated lines; pictures and font tables are skipped.`;

  return retag(report, 'rtf');
}
