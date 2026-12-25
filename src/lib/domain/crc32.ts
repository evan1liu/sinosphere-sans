/**
 * Zero-dependency IEEE 802.3 CRC-32 with O(log n) GF(2) `crc32Combine`.
 */

const CRC32_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC32_TABLE[n] = c >>> 0;
}

export function crc32Update(crc: number, bytes: Uint8Array): number {
  let c = (crc ^ 0xffffffff) >>> 0;
  for (let i = 0; i < bytes.length; i++) c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function crc32Bytes(bytes: Uint8Array): number {
  return crc32Update(0, bytes);
}

function gf2Mul(mat: Uint32Array, vec: number): number {
  let sum = 0, i = 0, v = vec >>> 0;
  while (v !== 0) {
    if (v & 1) sum ^= mat[i];
    v >>>= 1;
    i++;
  }
  return sum >>> 0;
}

function gf2Square(sq: Uint32Array, mat: Uint32Array): void {
  for (let n = 0; n < 32; n++) sq[n] = gf2Mul(mat, mat[n]);
}

/** Combines `crc32(A)` and `crc32(B)` in O(log len(B)) time to yield `crc32(A || B)`. */
export function crc32Combine(crc1: number, crc2: number, len2: number): number {
  if (len2 <= 0) return crc1 >>> 0;
  const odd = new Uint32Array(32), even = new Uint32Array(32);
  odd[0] = 0xedb88320;
  for (let n = 1, row = 1; n < 32; n++, row = (row << 1) >>> 0) odd[n] = row;
  gf2Square(even, odd);
  gf2Square(odd, even);
  let c1 = crc1 >>> 0, rem = len2;
  do {
    gf2Square(even, odd);
    if (rem & 1) c1 = gf2Mul(even, c1);
    rem = Math.floor(rem / 2);
    if (rem === 0) break;
    gf2Square(odd, even);
    if (rem & 1) c1 = gf2Mul(odd, c1);
    rem = Math.floor(rem / 2);
  } while (rem !== 0);
  return (c1 ^ (crc2 >>> 0)) >>> 0;
}
