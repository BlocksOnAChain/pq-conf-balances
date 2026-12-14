/** Little-endian byte helpers. */
import { getAddressDecoder, getAddressEncoder, type Address } from "@solana/kit";

const enc = getAddressEncoder();
const dec = getAddressDecoder();

export const addrBytes = (a: Address): Uint8Array => new Uint8Array(enc.encode(a));
export const bytesAddr = (b: Uint8Array): Address => dec.decode(b);

export function concat(...parts: (Uint8Array | number[])[]): Uint8Array {
  const n = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export const u8 = (x: number) => Uint8Array.of(x & 0xff);
export function u16(x: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, x, true);
  return b;
}
export function u32(x: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, x >>> 0, true);
  return b;
}
export function u64(x: bigint): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, x, true);
  return b;
}

export class Reader {
  o = 0;
  private dv: DataView;
  constructor(public d: Uint8Array) {
    this.dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  }
  take(n: number): Uint8Array {
    if (this.o + n > this.d.length) throw new Error("pqcb: short data");
    const s = this.d.slice(this.o, this.o + n);
    this.o += n;
    return s;
  }
  u8(): number {
    return this.take(1)[0]!;
  }
  u16(): number {
    const v = this.dv.getUint16(this.o, true);
    this.o += 2;
    return v;
  }
  u32(): number {
    const v = this.dv.getUint32(this.o, true);
    this.o += 4;
    return v;
  }
  u64(): bigint {
    const v = this.dv.getBigUint64(this.o, true);
    this.o += 8;
    return v;
  }
  i64(): bigint {
    const v = this.dv.getBigInt64(this.o, true);
    this.o += 8;
    return v;
  }
  b32(): Uint8Array {
    return this.take(32);
  }
  addr(): Address {
    return bytesAddr(this.take(32));
  }
}

export const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export function fromHex(h: string): Uint8Array {
  const s = h.startsWith("0x") ? h.slice(2) : h;
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(2 * i, 2 * i + 2), 16);
  return out;
}
export function toB64(b: Uint8Array): string {
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s);
}
export function fromB64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/** u32 LE words of a byte array (public inputs). */
export function words(b: Uint8Array): number[] {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return Array.from({ length: b.length / 4 }, (_, i) => dv.getUint32(4 * i, true));
}
