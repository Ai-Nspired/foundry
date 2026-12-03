// Minimal ZIP reader: just enough to get a file out of a .docx.
//
// No dependency, because DecompressionStream('deflate-raw') exists in the browser, in
// workerd and in Node 18+, so the same code runs in all three. A .docx is a ZIP, and the
// document is one entry in it.

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

function u16(view, offset) {
  return view.getUint16(offset, true);
}

function u32(view, offset) {
  return view.getUint32(offset, true);
}

function findEocd(view) {
  // The end-of-central-directory record sits at the end, but a ZIP comment can follow it,
  // so scan backwards through the last 64 KiB.
  const stop = Math.max(0, view.byteLength - 0x10000 - 22);
  for (let i = view.byteLength - 22; i >= stop; i -= 1) {
    if (u32(view, i) === EOCD) return i;
  }
  return -1;
}

async function inflateRaw(slice) {
  const stream = new Blob([slice]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function readZip(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);

  const eocd = findEocd(view);
  if (eocd < 0) throw new Error('not a zip: no end-of-central-directory record');

  const count = u16(view, eocd + 10);
  const cdOffset = u32(view, eocd + 16);
  const entries = [];
  const decoder = new TextDecoder('utf-8');

  let p = cdOffset;
  for (let i = 0; i < count; i += 1) {
    if (p + 46 > view.byteLength || u32(view, p) !== CENTRAL) break;

    const method = u16(view, p + 10);
    const compressedSize = u32(view, p + 20);
    const size = u32(view, p + 24);
    const nameLen = u16(view, p + 28);
    const extraLen = u16(view, p + 30);
    const commentLen = u16(view, p + 32);
    const localOffset = u32(view, p + 42);
    const name = decoder.decode(data.subarray(p + 46, p + 46 + nameLen));

    entries.push({ name, method, compressedSize, size, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }

  return {
    entries,
    async read(name) {
      const entry = entries.find((e) => e.name === name) ?? entries.find((e) => e.name.toLowerCase() === String(name).toLowerCase());
      if (!entry) return null;
      if (u32(view, entry.localOffset) !== LOCAL) throw new Error(`bad local header for ${entry.name}`);

      const nameLen = u16(view, entry.localOffset + 26);
      const extraLen = u16(view, entry.localOffset + 28);
      const start = entry.localOffset + 30 + nameLen + extraLen;
      const slice = data.subarray(start, start + entry.compressedSize);

      if (entry.method === 0) return slice;
      if (entry.method === 8) return inflateRaw(slice);
      throw new Error(`unsupported compression method ${entry.method} for ${entry.name}`);
    },
  };
}
