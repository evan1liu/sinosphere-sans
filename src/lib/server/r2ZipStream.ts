/**
 * Zero-dependency streaming STORE (method 0) ZIP writer targeting Cloudflare R2
 * via a single-buffer 5 MiB Multipart Upload (< 6 MiB peak RAM, atomic `put` fallback).
 */
import { crc32Bytes, crc32Update } from '../domain/crc32';
import type { R2Bucket, R2MultipartUpload, R2PutOptions, R2UploadedPart } from './api/d1Types';
import { R2_MULTIPART_PART_SIZE } from './r2MultipartStream';

const UTF8 = new TextEncoder();
const FLAG_UTF8 = 0x0800;
const FLAG_DD = 0x0008;
const UNIX_FILE_ATTR = (0o100644 << 16) >>> 0;

interface ZipEntry {
  name: Uint8Array;
  offset: number;
  crc32: number;
  size: number;
  flags: number;
}

export interface R2ZipStreamOptions {
  putOpts: R2PutOptions;
  partSize?: number;
  timestampMs?: number;
}

function toDosDateTime(timestampMs: number): { dosTime: number; dosDate: number } {
  const d = new Date(timestampMs);
  const year = Math.max(1980, Math.min(2107, d.getUTCFullYear()));
  return {
    dosDate: ((year - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
    dosTime: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >>> 1),
  };
}

export class R2ZipStream {
  private readonly bucket: R2Bucket;
  private readonly key: string;
  private readonly putOpts: R2PutOptions;
  private readonly partSize: number;
  private readonly dosTime: number;
  private readonly dosDate: number;
  private readonly buf: Uint8Array;
  private bufPos = 0;
  private totalBytes = 0;
  private upload: R2MultipartUpload | null = null;
  private readonly uploadedParts: R2UploadedPart[] = [];
  private nextPartNumber = 1;
  private readonly entries: ZipEntry[] = [];
  private aborted = false;

  constructor(bucket: R2Bucket, key: string, opts: R2ZipStreamOptions) {
    this.bucket = bucket;
    this.key = key;
    this.putOpts = opts.putOpts;
    this.partSize = Math.max(512, Math.floor(opts.partSize ?? R2_MULTIPART_PART_SIZE));
    const dos = toDosDateTime(opts.timestampMs ?? Date.now());
    this.dosTime = dos.dosTime;
    this.dosDate = dos.dosDate;
    this.buf = new Uint8Array(this.partSize);
  }

  get byteLength(): number { return this.totalBytes; }

  private async write(data: Uint8Array): Promise<void> {
    let off = 0;
    while (off < data.length) {
      const take = Math.min(this.partSize - this.bufPos, data.length - off);
      this.buf.set(data.subarray(off, off + take), this.bufPos);
      this.bufPos += take;
      this.totalBytes += take;
      off += take;
      if (this.bufPos === this.partSize) {
        if (!this.upload) this.upload = await this.bucket.createMultipartUpload(this.key, this.putOpts);
        this.uploadedParts.push(await this.upload.uploadPart(this.nextPartNumber++, this.buf));
        this.bufPos = 0;
      }
    }
  }

  private localHeader(name: Uint8Array, flags: number, crc: number, size: number): Uint8Array {
    const hdr = new Uint8Array(30 + name.length);
    const dv = new DataView(hdr.buffer);
    dv.setUint32(0, 0x04034b50, true);
    dv.setUint16(4, 20, true);
    dv.setUint16(6, flags, true);
    dv.setUint16(8, 0, true); // STORE method 0
    dv.setUint16(10, this.dosTime, true);
    dv.setUint16(12, this.dosDate, true);
    dv.setUint32(14, crc >>> 0, true);
    dv.setUint32(18, size >>> 0, true);
    dv.setUint32(22, size >>> 0, true);
    dv.setUint16(26, name.length, true);
    dv.setUint16(28, 0, true);
    hdr.set(name, 30);
    return hdr;
  }

  async addBytes(filename: string, data: Uint8Array | string): Promise<void> {
    const bytes = typeof data === 'string' ? UTF8.encode(data) : data;
    const name = UTF8.encode(filename);
    const offset = this.totalBytes;
    const crc = crc32Bytes(bytes);
    await this.write(this.localHeader(name, FLAG_UTF8, crc, bytes.length));
    if (bytes.length > 0) await this.write(bytes);
    this.entries.push({ name, offset, crc32: crc, size: bytes.length, flags: FLAG_UTF8 });
  }

  async addStream(
    filename: string,
    stream: ReadableStream<Uint8Array>,
    known?: { sizeBytes: number; crc32: number }
  ): Promise<void> {
    const name = UTF8.encode(filename);
    const offset = this.totalBytes;
    const hasKnown = Boolean(known && Number.isInteger(known.sizeBytes) && known.sizeBytes >= 0);
    const flags = hasKnown ? FLAG_UTF8 : (FLAG_UTF8 | FLAG_DD);
    await this.write(this.localHeader(name, flags, hasKnown ? known!.crc32 : 0, hasKnown ? known!.sizeBytes : 0));

    const reader = stream.getReader();
    let crc = 0, size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
        crc = crc32Update(crc, chunk);
        size += chunk.byteLength;
        await this.write(chunk);
      }
    } finally {
      reader.releaseLock();
    }

    if (hasKnown) {
      if (size !== known!.sizeBytes || (crc >>> 0) !== (known!.crc32 >>> 0)) {
        throw new Error(`ZIP stream integrity mismatch for ${filename}`);
      }
    } else {
      const dd = new Uint8Array(16);
      const dv = new DataView(dd.buffer);
      dv.setUint32(0, 0x08074b50, true);
      dv.setUint32(4, crc >>> 0, true);
      dv.setUint32(8, size >>> 0, true);
      dv.setUint32(12, size >>> 0, true);
      await this.write(dd);
    }
    this.entries.push({ name, offset, crc32: crc >>> 0, size, flags });
  }

  async finalize(): Promise<{ sizeBytes: number; etag?: string; entryCount: number }> {
    const cdStart = this.totalBytes;
    for (const e of this.entries) {
      const cd = new Uint8Array(46 + e.name.length);
      const dv = new DataView(cd.buffer);
      dv.setUint32(0, 0x02014b50, true);
      dv.setUint16(4, 0x0314, true);
      dv.setUint16(6, 20, true);
      dv.setUint16(8, e.flags, true);
      dv.setUint16(10, 0, true);
      dv.setUint16(12, this.dosTime, true);
      dv.setUint16(14, this.dosDate, true);
      dv.setUint32(16, e.crc32 >>> 0, true);
      dv.setUint32(20, e.size >>> 0, true);
      dv.setUint32(24, e.size >>> 0, true);
      dv.setUint16(28, e.name.length, true);
      dv.setUint32(38, UNIX_FILE_ATTR, true);
      dv.setUint32(42, e.offset >>> 0, true);
      cd.set(e.name, 46);
      await this.write(cd);
    }
    const cdSize = this.totalBytes - cdStart;
    const eocd = new Uint8Array(22);
    const dv = new DataView(eocd.buffer);
    dv.setUint32(0, 0x06054b50, true);
    dv.setUint16(8, this.entries.length, true);
    dv.setUint16(10, this.entries.length, true);
    dv.setUint32(12, cdSize >>> 0, true);
    dv.setUint32(16, cdStart >>> 0, true);
    await this.write(eocd);

    if (!this.upload) {
      const obj = await this.bucket.put(this.key, this.buf.subarray(0, this.bufPos), this.putOpts);
      return { sizeBytes: this.totalBytes, etag: obj?.httpEtag || obj?.etag, entryCount: this.entries.length };
    }
    if (this.bufPos > 0) {
      this.uploadedParts.push(await this.upload.uploadPart(this.nextPartNumber++, this.buf.subarray(0, this.bufPos)));
      this.bufPos = 0;
    }
    this.uploadedParts.sort((a, b) => a.partNumber - b.partNumber);
    const obj = await this.upload.complete(this.uploadedParts);
    return { sizeBytes: this.totalBytes, etag: obj?.httpEtag || obj?.etag, entryCount: this.entries.length };
  }

  async abort(): Promise<void> {
    if (this.upload && !this.aborted) {
      this.aborted = true;
      await this.upload.abort().catch(() => {});
    }
  }
}
