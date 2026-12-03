// Compound File Binary: the container Word 97 and Excel 97 used before ZIP.
//
// A .doc and a .xls are both this: a little filesystem with a directory, a FAT, and
// streams named "WordDocument", "Workbook", "1Table". Once the streams can be read, the
// format-specific code in src/doc.js and src/xls.js is ordinary record parsing.

const MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const END_OF_CHAIN = 0xfffffffe;
const FREE = 0xffffffff;

export function isCfb(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  return bytes.length >= 512 && MAGIC.every((b, i) => bytes[i] === b);
}

export function readCfb(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!isCfb(bytes)) throw new Error('not a compound file: wrong signature');

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (offset) => view.getUint16(offset, true);
  const u32 = (offset) => view.getUint32(offset, true);

  const sectorSize = 1 << u16(30);
  const miniSectorSize = 1 << u16(32);
  const fatCount = u32(44);
  const dirStart = u32(48);
  const miniCutoff = u32(56);
  const miniFatStart = u32(60);
  const miniFatCount = u32(64);
  const difatStart = u32(68);
  const difatCount = u32(72);

  const sectorOffset = (id) => (id + 1) * sectorSize;
  const sector = (id) => {
    const start = sectorOffset(id);
    if (start < 0 || start + sectorSize > bytes.length) {
      throw new Error(`sector ${id} is outside the file`);
    }
    return bytes.subarray(start, start + sectorSize);
  };

  // FAT sector ids: the 109 inline entries, then the DIFAT chain.
  const fatSectors = [];
  for (let i = 0; i < 109; i += 1) {
    const id = u32(76 + i * 4);
    if (id !== FREE && id !== END_OF_CHAIN) fatSectors.push(id);
  }
  let difat = difatStart;
  for (let n = 0; n < difatCount && difat !== END_OF_CHAIN && difat !== FREE; n += 1) {
    const data = sector(difat);
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    for (let i = 0; i < sectorSize / 4 - 1; i += 1) {
      const id = dv.getUint32(i * 4, true);
      if (id !== FREE && id !== END_OF_CHAIN) fatSectors.push(id);
    }
    difat = dv.getUint32(sectorSize - 4, true);
  }

  const fat = [];
  for (const id of fatSectors.slice(0, Math.max(fatCount, fatSectors.length))) {
    const data = sector(id);
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    for (let i = 0; i < sectorSize / 4; i += 1) fat.push(dv.getUint32(i * 4, true));
  }

  const chain = (start, table) => {
    const out = [];
    let id = start;
    const seen = new Set();
    while (id !== END_OF_CHAIN && id !== FREE && id < table.length && !seen.has(id)) {
      seen.add(id);
      out.push(id);
      id = table[id];
    }
    return out;
  };

  const readChain = (start) => {
    const chunks = chain(start, fat).map(sector);
    const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let at = 0;
    for (const chunk of chunks) {
      out.set(chunk, at);
      at += chunk.length;
    }
    return out;
  };

  // Directory.
  const directory = readChain(dirStart);
  const entries = [];
  const decoder = new TextDecoder('utf-16le');
  for (let offset = 0; offset + 128 <= directory.length; offset += 128) {
    const dv = new DataView(directory.buffer, directory.byteOffset + offset, 128);
    const length = dv.getUint16(64, true);
    if (!length) continue;
    const name = decoder.decode(directory.subarray(offset, offset + Math.max(0, length - 2)));
    const type = dv.getUint8(66);
    if (type !== 1 && type !== 2 && type !== 5) continue;
    entries.push({
      name,
      type,
      start: dv.getUint32(116, true),
      size: dv.getUint32(120, true),
    });
  }

  const root = entries.find((entry) => entry.type === 5) ?? null;

  // Mini stream: small streams live inside the root entry's normal chain.
  const miniTable = miniFatCount && miniFatStart !== END_OF_CHAIN ? (() => {
    const data = readChain(miniFatStart);
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const out = [];
    for (let i = 0; i + 4 <= data.length; i += 4) out.push(dv.getUint32(i, true));
    return out;
  })() : [];

  const miniStream = root && root.size ? readChain(root.start) : new Uint8Array(0);

  const readMini = (entry) => {
    const out = new Uint8Array(entry.size);
    let at = 0;
    for (const id of chain(entry.start, miniTable)) {
      const start = id * miniSectorSize;
      const take = Math.min(miniSectorSize, entry.size - at);
      if (take <= 0 || start + take > miniStream.length) break;
      out.set(miniStream.subarray(start, start + take), at);
      at += take;
      if (at >= entry.size) break;
    }
    return at === entry.size ? out : out.subarray(0, at);
  };

  const byName = new Map(entries.filter((entry) => entry.type === 2).map((entry) => [entry.name, entry]));

  return {
    sectorSize,
    miniSectorSize,
    miniCutoff,
    entries,
    names: [...byName.keys()],
    has(name) {
      return byName.has(name);
    },
    read(name) {
      const entry = byName.get(name);
      if (!entry) return null;
      if (entry.size === 0) return new Uint8Array(0);
      const data = entry.size < miniCutoff ? readMini(entry) : readChain(entry.start);
      return data.subarray(0, Math.min(entry.size, data.length));
    },
  };
}
