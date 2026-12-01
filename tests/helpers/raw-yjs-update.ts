/**
 * A hand encoder for Yjs v1 updates (lib0), for adversarial structs the
 * Yjs API never writes: forged origins, parents, blocks and delete sets.
 * From the P4.2f-2 review harness.
 */
import * as encoding from "lib0/encoding";

export type ID = { client: number; clock: number };
export type Content =
  | { k: "any"; vals: unknown[] }
  | { k: "string"; s: string }
  | { k: "format"; key: string; value: unknown }
  | { k: "deleted"; len: number }
  | { k: "type"; ref: number; name?: string } // 0 Array 1 Map 2 Text 3 XmlElement 6 XmlText
  | { k: "json"; vals: unknown[] }
  | { k: "binary"; b: Uint8Array }
  | { k: "embed"; v: unknown };
export type Struct =
  | {
      kind: "item";
      origin?: ID;
      rightOrigin?: ID;
      parent?: string | ID;
      parentSub?: string;
      content: Content;
    }
  | { kind: "gc"; len: number }
  | { kind: "skip"; len: number };
export type Block = { client: number; clock: number; structs: Struct[] };
export type DS = { client: number; ranges: [number, number][] }[];

export const contentLength = (c: Content): number =>
  c.k === "any" || c.k === "json"
    ? c.vals.length
    : c.k === "string"
      ? c.s.length
      : c.k === "deleted"
        ? c.len
        : 1;
export const structLength = (s: Struct): number =>
  s.kind === "item" ? contentLength(s.content) : s.len;

const REF = {
  deleted: 1,
  json: 2,
  binary: 3,
  string: 4,
  embed: 5,
  format: 6,
  type: 7,
  any: 8,
} as const;

function writeId(e: encoding.Encoder, id: ID) {
  encoding.writeVarUint(e, id.client);
  encoding.writeVarUint(e, id.clock);
}

export function encodeUpdate(blocks: Block[], ds: DS = []): Uint8Array {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, blocks.length);
  for (const b of blocks) {
    encoding.writeVarUint(e, b.structs.length);
    encoding.writeVarUint(e, b.client);
    encoding.writeVarUint(e, b.clock);
    for (const s of b.structs) {
      if (s.kind === "gc") {
        encoding.writeUint8(e, 0);
        encoding.writeVarUint(e, s.len);
        continue;
      }
      if (s.kind === "skip") {
        encoding.writeUint8(e, 10);
        encoding.writeVarUint(e, s.len);
        continue;
      }
      const hasParentInfo = !s.origin && !s.rightOrigin;
      const info =
        REF[s.content.k] |
        (s.origin ? 0x80 : 0) |
        (s.rightOrigin ? 0x40 : 0) |
        (hasParentInfo && s.parentSub !== undefined ? 0x20 : 0);
      encoding.writeUint8(e, info);
      if (s.origin) writeId(e, s.origin);
      if (s.rightOrigin) writeId(e, s.rightOrigin);
      if (hasParentInfo) {
        const p = s.parent ?? "comments";
        if (typeof p === "string") {
          encoding.writeVarUint(e, 1);
          encoding.writeVarString(e, p);
        } else {
          encoding.writeVarUint(e, 0);
          writeId(e, p);
        }
        if (s.parentSub !== undefined) encoding.writeVarString(e, s.parentSub);
      }
      const c = s.content;
      switch (c.k) {
        case "any":
          encoding.writeVarUint(e, c.vals.length);
          for (const v of c.vals) encoding.writeAny(e, v as never);
          break;
        case "json":
          encoding.writeVarUint(e, c.vals.length);
          for (const v of c.vals)
            encoding.writeVarString(
              e,
              v === undefined ? "undefined" : JSON.stringify(v),
            );
          break;
        case "string":
          encoding.writeVarString(e, c.s);
          break;
        case "deleted":
          encoding.writeVarUint(e, c.len);
          break;
        case "format":
          encoding.writeVarString(e, c.key);
          encoding.writeVarString(e, JSON.stringify(c.value));
          break;
        case "binary":
          encoding.writeVarUint8Array(e, c.b);
          break;
        case "embed":
          encoding.writeVarString(e, JSON.stringify(c.v));
          break;
        case "type":
          encoding.writeVarUint(e, c.ref);
          if (c.ref === 3 || c.ref === 5)
            encoding.writeVarString(e, c.name ?? "paragraph");
          break;
      }
    }
  }
  encoding.writeVarUint(e, ds.length);
  for (const d of ds) {
    encoding.writeVarUint(e, d.client);
    encoding.writeVarUint(e, d.ranges.length);
    for (const [clock, len] of d.ranges) {
      encoding.writeVarUint(e, clock);
      encoding.writeVarUint(e, len);
    }
  }
  return encoding.toUint8Array(e);
}
