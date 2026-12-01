/**
 * Hand-built zip archives for the hostile-zip tests (`lib/archive/zip.ts`):
 * local headers, a central directory and the end record, with every field
 * overridable, so a test can make the header lie, the sizes overflow or
 * the entries overlap.
 */
import { deflateSync } from "fflate";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export type RawEntry = {
  name: string;
  /** The file's content; deflated when `method` is 8. */
  content: Uint8Array;
  method?: 0 | 8 | number;
  flags?: number;
  /** Overrides for the directory entry. */
  central?: Partial<{
    method: number;
    crc: number;
    compressed: number;
    size: number;
    offset: number;
    flags: number;
  }>;
  /** Overrides for the local header. */
  local?: Partial<{
    name: string;
    method: number;
    compressed: number;
    size: number;
  }>;
  /** Writes a data descriptor after the data (flag bit 3, zero sizes in the local header). */
  descriptor?: boolean;
};

const enc = new TextEncoder();

function cat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export function rawZip(
  entries: readonly RawEntry[],
  options: {
    end?: Partial<{ count: number; dirOffset: number }>;
    between?: Uint8Array;
  } = {},
): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const method = entry.method ?? 8;
    const data = method === 8 ? deflateSync(entry.content) : entry.content;
    const crc = crc32(entry.content);
    const flags = (entry.flags ?? 0x800) | (entry.descriptor ? 8 : 0);
    const name = enc.encode(entry.local?.name ?? entry.name);
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, flags, true);
    lv.setUint16(8, entry.local?.method ?? method, true);
    lv.setUint32(14, entry.descriptor ? 0 : crc, true);
    lv.setUint32(
      18,
      entry.descriptor ? 0 : (entry.local?.compressed ?? data.length),
      true,
    );
    lv.setUint32(
      22,
      entry.descriptor ? 0 : (entry.local?.size ?? entry.content.length),
      true,
    );
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    const parts = [local, data];
    if (entry.descriptor) {
      const d = new Uint8Array(16);
      const dv = new DataView(d.buffer);
      dv.setUint32(0, 0x08074b50, true);
      dv.setUint32(4, crc, true);
      dv.setUint32(8, data.length, true);
      dv.setUint32(12, entry.content.length, true);
      parts.push(d);
    }
    const block = cat(parts);
    const cname = enc.encode(entry.name);
    const central = new Uint8Array(46 + cname.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, entry.central?.flags ?? flags, true);
    cv.setUint16(10, entry.central?.method ?? method, true);
    cv.setUint32(16, entry.central?.crc ?? crc, true);
    cv.setUint32(20, entry.central?.compressed ?? data.length, true);
    cv.setUint32(24, entry.central?.size ?? entry.content.length, true);
    cv.setUint16(28, cname.length, true);
    cv.setUint32(42, entry.central?.offset ?? offset, true);
    central.set(cname, 46);
    locals.push(block);
    if (options.between) {
      locals.push(options.between);
      offset += options.between.length;
    }
    centrals.push(central);
    offset += block.length;
  }
  const dir = cat(centrals);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  const count = options.end?.count ?? entries.length;
  ev.setUint16(8, count, true);
  ev.setUint16(10, count, true);
  ev.setUint32(12, dir.length, true);
  ev.setUint32(16, options.end?.dirOffset ?? offset, true);
  return cat([...locals, dir, end]);
}

/** The reviewer's hang: a local header claiming ZIP64 sizes, no extra field, no directory. */
export function z64LocalHeaderOnly(): Uint8Array {
  const name = enc.encode("a.txt");
  const local = new Uint8Array(30 + name.length + 64);
  const v = new DataView(local.buffer);
  v.setUint32(0, 0x04034b50, true);
  v.setUint16(4, 20, true);
  v.setUint16(6, 0x800, true);
  v.setUint32(18, 0xffffffff, true);
  v.setUint32(22, 0xffffffff, true);
  v.setUint16(26, name.length, true);
  local.set(name, 30);
  const end = new Uint8Array(22);
  new DataView(end.buffer).setUint32(0, 0x06054b50, true);
  return cat([local, end]);
}
