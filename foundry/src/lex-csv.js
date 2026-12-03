// CSV / TSV: the record is the row.
//
// A row is the unit because a row is the thing the file is made of — the same way a page
// is the unit of a PDF. Ranges are raw offsets into the source, so a quoted field with a
// comma or a newline inside it still lands in exactly one range.
//
// No values are extracted beyond what a structure needs: cell offsets, not cell contents.
// The one exception is the header row, whose names are metadata (a PDF page head is the
// same idea).

const CANDIDATES = [',', '\t', ';', '|'];

export const DELIMITER_NAMES = {
  ',': 'comma',
  '\t': 'tab',
  ';': 'semicolon',
  '|': 'pipe',
};

export function detectDelimiter(source) {
  // Count candidates on the first physical line, ignoring anything inside quotes.
  let inQuotes = false;
  const counts = new Map(CANDIDATES.map((c) => [c, 0]));

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '"') {
      if (inQuotes && source[i + 1] === '"') { i += 1; continue; }
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes && (ch === '\n' || ch === '\r')) break;
    if (!inQuotes && counts.has(ch)) counts.set(ch, counts.get(ch) + 1);
  }

  let best = ',';
  let bestCount = 0;
  for (const [c, count] of counts) {
    if (count > bestCount) { best = c; bestCount = count; }
  }
  return best;
}

export function cellValue(source, cell) {
  const raw = source.slice(cell.start, cell.end);
  if (!cell.quoted) return raw.trim();
  const body = raw.trim();
  const inner = body.startsWith('"') ? body.slice(1) : body;
  const end = inner.endsWith('"') ? inner.slice(0, -1) : inner;
  return end.replace(/""/g, '"');
}

function isNumeric(value) {
  return value !== '' && Number.isFinite(Number(value));
}

export function looksLikeHeader(row, source) {
  if (!row || row.cells.length < 2) return false;
  const values = row.cells.map((cell) => cellValue(source, cell));
  if (values.some((v) => v === '')) return false;
  // A first row of numbers is data. Anything else that is non-empty across every column
  // is treated as names.
  return !values.every(isNumeric) && values.some((v) => !isNumeric(v));
}

export function parseCsv(source, { delimiter } = {}) {
  const sep = delimiter ?? detectDelimiter(source);
  const rows = [];
  const n = source.length;
  let i = 0;
  let unterminatedQuote = false;

  while (i < n) {
    const rowStart = i;
    const cells = [];
    let cellStart = i;
    let quoted = false;
    let inQuotes = false;

    for (;;) {
      if (i >= n) {
        cells.push({ start: cellStart, end: i, quoted });
        break;
      }

      const ch = source[i];

      if (inQuotes) {
        if (ch === '"') {
          if (source[i + 1] === '"') { i += 2; continue; } // escaped quote
          inQuotes = false;
          i += 1;
          continue;
        }
        i += 1; // a newline inside quotes belongs to the field
        continue;
      }

      if (ch === '"' && source.slice(cellStart, i).trim() === '') {
        inQuotes = true;
        quoted = true;
        i += 1;
        continue;
      }

      if (ch === sep) {
        cells.push({ start: cellStart, end: i, quoted });
        i += 1;
        cellStart = i;
        quoted = false;
        continue;
      }

      if (ch === '\n' || ch === '\r') {
        cells.push({ start: cellStart, end: i, quoted });
        break;
      }

      i += 1;
    }

    if (inQuotes) unterminatedQuote = true;

    const rowEnd = i;
    if (i < n) {
      if (source[i] === '\r' && source[i + 1] === '\n') i += 2;
      else i += 1;
    }

    // A file ending in a newline must not produce an empty trailing record.
    const emptyRow = cells.length === 1 && cells[0].end === cells[0].start;
    if (emptyRow && rowEnd >= n) break;

    rows.push({
      index: rows.length + 1,
      start: rowStart,
      end: rowEnd,
      cells,
      terminated: rowEnd < n,
    });
  }

  return { delimiter: sep, rows, unterminatedQuote };
}
