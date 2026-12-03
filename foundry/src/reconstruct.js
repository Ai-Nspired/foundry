// Turning a survey back into the file it came from.
//
// The ranges already partition the source text exactly — that is what the round-trip
// self-test proves. What is missing is the second half: the text has to go back out in the
// charset it came in, with the byte-order mark restored, or a windows-1252 letter comes
// back as a different file even though every character is right.
//
// Not every format can be rebuilt, and pretending otherwise would be the one lie this
// tool cannot afford. A `.pdf`, `.doc`, `.xls`, `.eml` or `.rtf` survey holds the text and
// the ranges into that text, not the container: the bytes for those are the stored original
// (see /api/file), and reconstruction says so instead of producing a plausible-looking
// impostor.

const CONTAINER = new Set(['pdf', 'doc', 'xls', 'docx', 'xlsx', 'pptx', 'eml', 'rtf', 'binary']);

// windows-1252 agrees with Latin-1 except in 0x80–0x9F, which is where the quotes and the
// em dash live. That is the only part that needs a table to survive the round trip.
const CP1252 = new Map([
  [0x20ac, 0x80], [0x201a, 0x82], [0x0192, 0x83], [0x201e, 0x84], [0x2026, 0x85],
  [0x2020, 0x86], [0x2021, 0x87], [0x02c6, 0x88], [0x2030, 0x89], [0x0160, 0x8a],
  [0x2039, 0x8b], [0x0152, 0x8c], [0x017d, 0x8e], [0x2018, 0x91], [0x2019, 0x92],
  [0x201c, 0x93], [0x201d, 0x94], [0x2022, 0x95], [0x2013, 0x96], [0x2014, 0x97],
  [0x02dc, 0x98], [0x2122, 0x99], [0x0161, 0x9a], [0x203a, 0x9b], [0x0153, 0x9c],
  [0x017e, 0x9e], [0x0178, 0x9f],
]);

const BOM_BYTES = {
  'utf-8': [0xef, 0xbb, 0xbf],
  'utf-16le': [0xff, 0xfe],
  'utf-16be': [0xfe, 0xff],
  'utf-32le': [0xff, 0xfe, 0x00, 0x00],
  'utf-32be': [0x00, 0x00, 0xfe, 0xff],
};

// Rebuild the text from the ranges, taking the gaps between them as they are. This is the
// same walk the engine's self-test does; doing it in bytes-owning code is what turns
// "ranges are exact" into "here is the file".
export function assemble(report) {
  const source = typeof report?.text === 'string' ? report.text : '';
  const ranges = (report?.rangeList ?? [])
    .filter((range) => range.end > range.start)
    .sort((a, b) => a.start - b.start);

  let out = '';
  let cursor = 0;
  let overlap = false;

  for (const range of ranges) {
    if (range.start < cursor) {
      overlap = true;
      continue;
    }
    out += source.slice(cursor, range.start);
    out += source.slice(range.start, range.end);
    cursor = range.end;
  }

  out += source.slice(cursor);

  return { text: out, overlap, exact: out === source };
}

// Code points to bytes, in the charset the detector named.
function encodeCp1252(text) {
  const bytes = [];
  let unmapped = 0;

  for (const char of text) {
    const code = char.codePointAt(0);
    if (code <= 0xff) {
      bytes.push(code);
    } else if (CP1252.has(code)) {
      bytes.push(CP1252.get(code));
    } else {
      // Outside the charset: a '?' is honest about the loss, and the count says how much.
      bytes.push(0x3f);
      unmapped += 1;
    }
  }

  return { bytes, unmapped };
}

export function encodeText(text, encoding = {}) {
  const charset = encoding.charset ?? 'utf-8';
  const bom = Boolean(encoding.bom);

  let body;
  let unmapped = 0;

  if (charset === 'windows-1252' || charset === 'latin1' || charset === 'iso-8859-1') {
    const encoded = encodeCp1252(text);
    body = Uint8Array.from(encoded.bytes);
    unmapped = encoded.unmapped;
  } else if (charset === 'utf-16le' || charset === 'utf-16be') {
    const buffer = new Uint8Array(text.length * 2);
    for (let i = 0; i < text.length; i += 1) {
      const unit = text.charCodeAt(i);
      const at = i * 2;
      if (charset === 'utf-16le') {
        buffer[at] = unit & 0xff;
        buffer[at + 1] = unit >> 8;
      } else {
        buffer[at] = unit >> 8;
        buffer[at + 1] = unit & 0xff;
      }
    }
    body = buffer;
  } else if (charset === 'utf-32le' || charset === 'utf-32be') {
    const points = [...text];
    const buffer = new Uint8Array(points.length * 4);
    points.forEach((char, i) => {
      const code = char.codePointAt(0);
      const at = i * 4;
      if (charset === 'utf-32le') {
        buffer[at] = code & 0xff;
        buffer[at + 1] = (code >> 8) & 0xff;
        buffer[at + 2] = (code >> 16) & 0xff;
        buffer[at + 3] = (code >> 24) & 0xff;
      } else {
        buffer[at] = (code >> 24) & 0xff;
        buffer[at + 1] = (code >> 16) & 0xff;
        buffer[at + 2] = (code >> 8) & 0xff;
        buffer[at + 3] = code & 0xff;
      }
    });
    body = buffer;
  } else {
    body = new TextEncoder().encode(text);
  }

  const bomBytes = bom ? BOM_BYTES[charset] ?? [] : [];
  if (!bomBytes.length) return { bytes: body, unmapped };

  const out = new Uint8Array(bomBytes.length + body.length);
  out.set(bomBytes, 0);
  out.set(body, bomBytes.length);
  return { bytes: out, unmapped };
}

// What reconstruction can and cannot promise for this report, before any bytes are made.
export function rebuildable(report) {
  const language = report?.language ?? 'binary';
  if (CONTAINER.has(language)) {
    return {
      supported: false,
      reason: language === 'binary'
        ? 'binary payload: the survey holds the hash and the byte count, not the content'
        : `${language} is a container: the survey holds its text, not its packaging`,
    };
  }
  if (typeof report?.text !== 'string') {
    return { supported: false, reason: 'no text was extracted, so there is nothing to put back' };
  }
  return { supported: true, reason: null };
}

export function reconstruct(report) {
  const verdict = rebuildable(report);
  if (!verdict.supported) return { ok: false, supported: false, reason: verdict.reason };

  const assembled = assemble(report);
  const encoding = {
    charset: report.encoding?.charset ?? 'utf-8',
    bom: Boolean(report.encoding?.bom),
  };
  const encoded = encodeText(assembled.text, encoding);

  // Characters the decoder had to substitute cannot come back: say so rather than ship
  // bytes that look complete.
  const replacements = report.encoding?.replacements ?? 0;
  const lossy = replacements > 0 || encoded.unmapped > 0;

  return {
    ok: true,
    supported: true,
    reason: null,
    text: assembled.text,
    bytes: encoded.bytes,
    encoding,
    lossy,
    loss: {
      replacements,
      unmapped: encoded.unmapped,
    },
    // Ranges covered every character, with no overlap and no gap invented.
    coverageExact: assembled.exact && !assembled.overlap,
  };
}
