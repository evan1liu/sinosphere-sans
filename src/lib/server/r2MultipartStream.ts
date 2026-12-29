/**
 * Constant-RAM 5 MiB R2 Multipart Upload stream for SFNT (.ttf) files.
 * Reserves bytes 0..171 of Part 1 for the SFNT header + 10-table directory,
 * uploads Parts 2..N as fixed 5 MiB chunks, and uploads Part 1 last once finalized.
 * Falls back cleanly to a single atomic `bucket.put()` when total size <= partSize.
 */
import { crc32Bytes, crc32Combine, crc32Update } from '../domain/crc32';
import type { R2Bucket, R2MultipartUpload, R2PutOptions, R2UploadedPart } from './api/d1Types';

export const R2_MULTIPART_PART_SIZE = 5 * 1024 * 1024;
export const SFNT_NUM_TABLES = 10;
export const SFNT_HEADER_SIZE = 12 + SFNT_NUM_TABLES * 16; // 172 bytes
const ZERO_PAD = new Uint8Array(4);
const UTF8_ENCODER = new TextEncoder();

/** Constant-RAM single-buffer R2 Multipart Upload stream (< 6 MiB RAM; atomic `put` when <= partSize). */
export class R2MultipartByteStream {
  private readonly buf: Uint8Array;
  private readonly uploadedParts: R2UploadedPart[] = [];
  private bufPos = 0;
  private totalBytes = 0;
  private upload: R2MultipartUpload | null = null;
  private nextPartNumber = 1;
  private aborted = false;

  constructor(
    private readonly bucket: R2Bucket,
    private readonly key: string,
    private readonly putOpts: R2PutOptions,
    private readonly partSize = R2_MULTIPART_PART_SIZE
  ) {
    this.partSize = Math.max(512, Math.floor(partSize));
    this.buf = new Uint8Array(this.partSize);
  }

  get byteLength(): number { return this.totalBytes; }

  async write(data: Uint8Array | string): Promise<void> {
    const bytes = typeof data === 'string' ? UTF8_ENCODER.encode(data) : data;
    for (let off = 0; off < bytes.length;) {
      const take = Math.min(this.partSize - this.bufPos, bytes.length - off);
      this.buf.set(bytes.subarray(off, off + take), this.bufPos);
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

  async complete(): Promise<{ sizeBytes: number; etag?: string }> {
    if (!this.upload) {
      const obj = await this.bucket.put(this.key, this.buf.subarray(0, this.bufPos), this.putOpts);
      return { sizeBytes: this.totalBytes, etag: obj?.httpEtag || obj?.etag };
    }
    if (this.bufPos > 0) {
      this.uploadedParts.push(await this.upload.uploadPart(this.nextPartNumber++, this.buf.subarray(0, this.bufPos)));
      this.bufPos = 0;
    }
    this.uploadedParts.sort((a, b) => a.partNumber - b.partNumber);
    const obj = await this.upload.complete(this.uploadedParts);
    return { sizeBytes: this.totalBytes, etag: obj?.httpEtag || obj?.etag };
  }

  async abort(): Promise<void> {
    if (this.upload && !this.aborted) { this.aborted = true; await this.upload.abort().catch(() => {}); }
  }
}

export class MultipartSfntStream {
  private readonly bucket: R2Bucket;
  private readonly key: string;
  private readonly partSize: number;
  private readonly putOpts: R2PutOptions;
  private readonly part1: Uint8Array;
  private part1Pos = SFNT_HEADER_SIZE;
  private cur: Uint8Array | null = null;
  private curPos = 0;
  private upload: R2MultipartUpload | null = null;
  private readonly uploadedParts: R2UploadedPart[] = [];
  private nextPartNumber = 2;
  private totalBytes = SFNT_HEADER_SIZE;
  private tailCrc = 0;
  private tailLen = 0;
  private aborted = false;

  constructor(bucket: R2Bucket, key: string, putOpts: R2PutOptions, partSize = R2_MULTIPART_PART_SIZE) {
    this.bucket = bucket;
    this.key = key;
    this.putOpts = putOpts;
    this.partSize = Math.max(SFNT_HEADER_SIZE + 64, Math.floor(partSize));
    this.part1 = new Uint8Array(this.partSize);
  }

  get byteLength(): number {
    return this.totalBytes;
  }

  async write(data: Uint8Array): Promise<void> {
    let offset = 0;
    while (offset < data.length) {
      if (this.upload === null) {
        const space = this.partSize - this.part1Pos;
        if (space > 0) {
          const take = Math.min(space, data.length - offset);
          this.part1.set(data.subarray(offset, offset + take), this.part1Pos);
          this.part1Pos += take;
          this.totalBytes += take;
          offset += take;
        }
        if (offset < data.length) {
          this.upload = await this.bucket.createMultipartUpload(this.key, this.putOpts);
          this.cur = new Uint8Array(this.partSize);
          this.curPos = 0;
        }
      } else {
        const space = this.partSize - this.curPos;
        const take = Math.min(space, data.length - offset);
        const slice = data.subarray(offset, offset + take);
        this.cur!.set(slice, this.curPos);
        this.tailCrc = crc32Update(this.tailCrc, slice);
        this.tailLen += take;
        this.curPos += take;
        this.totalBytes += take;
        offset += take;
        if (this.curPos === this.partSize) {
          const part = await this.upload.uploadPart(this.nextPartNumber++, this.cur!);
          this.uploadedParts.push(part);
          this.curPos = 0;
        }
      }
    }
  }

  async writePadded4(data: Uint8Array): Promise<void> {
    if (data.length > 0) await this.write(data);
    const pad = (4 - (data.length & 3)) & 3;
    if (pad > 0) await this.write(ZERO_PAD.subarray(0, pad));
  }

  writeHeader(headerBytes: Uint8Array): void {
    if (headerBytes.length !== SFNT_HEADER_SIZE) {
      throw new RangeError(`Expected ${SFNT_HEADER_SIZE}-byte SFNT header, got ${headerBytes.length}`);
    }
    this.part1.set(headerBytes, 0);
  }

  async complete(): Promise<{ sizeBytes: number; etag?: string; crc32: number }> {
    const part1Slice = this.part1.subarray(0, this.part1Pos);
    const part1Crc = crc32Bytes(part1Slice);
    const fullCrc = this.tailLen > 0 ? crc32Combine(part1Crc, this.tailCrc, this.tailLen) : part1Crc;
    if (this.upload === null) {
      const obj = await this.bucket.put(this.key, part1Slice, this.putOpts);
      return { sizeBytes: this.part1Pos, etag: obj?.httpEtag || obj?.etag, crc32: fullCrc };
    }
    if (this.curPos > 0) {
      const tail = await this.upload.uploadPart(this.nextPartNumber++, this.cur!.subarray(0, this.curPos));
      this.uploadedParts.push(tail);
      this.curPos = 0;
    }
    const first = await this.upload.uploadPart(1, this.part1);
    this.uploadedParts.push(first);
    this.uploadedParts.sort((a, b) => a.partNumber - b.partNumber);
    const obj = await this.upload.complete(this.uploadedParts);
    return { sizeBytes: this.totalBytes, etag: obj?.httpEtag || obj?.etag, crc32: fullCrc };
  }

  async abort(): Promise<void> {
    if (this.upload && !this.aborted) {
      this.aborted = true;
      await this.upload.abort().catch(() => {});
    }
  }
}
