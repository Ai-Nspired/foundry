// Bytes to text, with the guess stated instead of hidden.
//
// A file exported from Excel starts with a UTF-8 BOM; an old appeal letter is often
// windows-1252 with no marker at all; a Windows clipboard dump can be UTF-16. Decoding all
// three as UTF-8 is how a header cell ends up with a replacement character in it and
// nobody notices until extraction. So the charset is detected, returned, and carried in
// the report.

const BOMS = [
  { bytes: [0xef, 0xbb, 0xbf], charset: 'utf-8', offset: 3 },
  { bytes: [0xff, 0xfe, 0x00, 0x00], charset: 'utf-32le', offset: 4 },
  { bytes: [0x00, 0x00, 0xfe, 0xff], charset: 'utf-32be', offset: 4 },
  { bytes: [0xff, 0xfe], charset: 'utf-16le', offset: 2 },
  { bytes: [0xfe, 0xff], charset: 'utf-16be', offset: 2 },
];

function view(input) {
  return input instanceof Uint8Array ? input : new Uint8Array(input);
}

export function decodeBytes(bytes, charset = 'utf-8') {
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

function strictUtf8(bytes) {
  try {
    return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    return { ok: false, text: null };
  }
}

// BOM first, then the zero-byte pattern of BOM-less UTF-16, then a strict UTF-8 read, and
// only then the legacy fallback.
export function detectEncoding(input) {
  const bytes = view(input);

  for (const bom of BOMS) {
    if (bytes.length >= bom.bytes.length && bom.bytes.every((b, i) => bytes[i] === b)) {
      return { charset: bom.charset, bom: true, offset: bom.offset, confidence: 1 };
    }
  }

  const sample = bytes.subarray(0, Math.min(4096, bytes.length));
  if (sample.length >= 4) {
    let evenZero = 0;
    let oddZero = 0;
    for (let i = 0; i < sample.length; i += 1) {
      if (sample[i] === 0) {
        if (i % 2 === 0) evenZero += 1;
        else oddZero += 1;
      }
    }
    const pairs = Math.floor(sample.length / 2);
    if (oddZero / pairs > 0.4 && evenZero / pairs < 0.05) {
      return { charset: 'utf-16le', bom: false, offset: 0, confidence: 0.8 };
    }
    if (evenZero / pairs > 0.4 && oddZero / pairs < 0.05) {
      return { charset: 'utf-16be', bom: false, offset: 0, confidence: 0.8 };
    }
  }

  const utf8 = strictUtf8(bytes);
  if (utf8.ok) return { charset: 'utf-8', bom: false, offset: 0, confidence: 1 };

  // Every byte is valid windows-1252, which is why this is the fallback rather than an
  // error: a Latin-1 document is still a readable document.
  return { charset: 'windows-1252', bom: false, offset: 0, confidence: 0.5 };
}

export function decodeText(input) {
  const bytes = view(input);
  const encoding = detectEncoding(bytes);
  const body = bytes.subarray(encoding.offset);
  const text = decodeBytes(body, encoding.charset);

  let replacements = 0;
  for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) === 0xfffd) replacements += 1;

  return {
    text,
    charset: encoding.charset,
    bom: encoding.bom,
    confidence: encoding.confidence,
    replacements,
    bytes: bytes.length - encoding.offset,
  };
}

// Content-Type parameters carry their own charset, and a declared one beats a guess.
export function charsetOf(contentType, bytes) {
  const match = /charset\s*=\s*"?([^";\s]+)"?/i.exec(String(contentType ?? ''));
  if (match) return { charset: match[1].toLowerCase(), declared: true };
  const detected = detectEncoding(bytes);
  return { charset: detected.charset, declared: false };
}
