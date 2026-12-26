/**
 * Streaming single-part SFNT (.ttf) encoder targeting a constant-RAM R2 MultipartSfntStream.
 */
import type { Stroke } from '../types';
import {
  DEFAULT_HALF_WIDTH, FONT_ASCENDER, FONT_DESCENDER, FONT_UNITS_PER_EM, OPTICAL_METRICS_VERSION,
  addCjkCompatAliases, applyOpticalMetrics, createGlyphScratch, defaultAdvanceWidth,
  encodeSimpleGlyph, expandGlyphStrokesForCodepoint, makeNotdefContours, recordUnicodeRange,
  type FontPartId, type GlyphScratch,
} from '../domain/fontBuilder';
import {
  ByteWriter, buildCmapTable, buildMetricTables, buildNameTable, buildSfntDirectoryHeader,
  calcTableChecksum, type MappedGlyph, type SfntTableRecord,
} from '../domain/sfntTables';
import type { R2Bucket } from './api/d1Types';
import { MultipartSfntStream, SFNT_HEADER_SIZE } from './r2MultipartStream';
import { encodeStreamingGlyphFast } from './wasmCore';

export interface FontManifestFile {
  id: FontPartId;
  key: string;
  filename: string;
  familyName: string;
  glyphCount: number;
  sizeBytes: number;
  unicodeRangeCss: string;
  etag?: string;
}

export interface FinalizedFontPart extends FontManifestFile {
  crc32: number;
}

export interface StreamingPartOpts {
  id: FontPartId;
  key: string;
  filename: string;
  familyName: string;
  unicodeRangeCss: string;
  version: string;
  timestampMs: number;
  partSize: number;
}

export class StreamingFontPartBuilder {
  readonly id: FontPartId;
  readonly key: string;
  readonly filename: string;
  readonly familyName: string;
  readonly unicodeRangeCss: string;
  private readonly stream: MultipartSfntStream;
  private readonly timestampMs: number;
  private readonly version: string;
  private readonly loca = new ByteWriter(4096);
  private readonly hmtx = new ByteWriter(4096);
  private readonly glyphBuf = new ByteWriter(4096);
  private readonly scratch: GlyphScratch = createGlyphScratch();
  private readonly mapped: MappedGlyph[] = [];
  private readonly unicodeRange = [0, 0, 0, 0];
  private readonly cpState = { cp1: 1 };
  private glyfLen = 0; private glyfChecksum = 0; private numGlyphs = 0; private drawnCount = 0;
  private maxPoints = 0; private maxContours = 0; private anyNonEmpty = false;
  private xMin = 32767; private yMin = 32767; private xMax = -32768; private yMax = -32768;
  private advanceWidthMax = 0; private minLSB = 32767; private minRSB = 32767;
  private xMaxExtent = -32768; private sumAdv = 0; private cntAdv = 0;
  private hasSpace = false; private initialized = false;

  constructor(bucket: R2Bucket, opts: StreamingPartOpts) {
    this.id = opts.id;
    this.key = opts.key;
    this.filename = opts.filename;
    this.familyName = opts.familyName;
    this.unicodeRangeCss = opts.unicodeRangeCss;
    this.timestampMs = opts.timestampMs;
    this.version = opts.version;
    this.stream = new MultipartSfntStream(bucket, opts.key, {
      httpMetadata: {
        contentType: 'font/ttf',
        contentDisposition: `attachment; filename="${opts.filename}"`,
        cacheControl: 'public, max-age=300, s-maxage=3600',
      },
      customMetadata: { metricsVersion: OPTICAL_METRICS_VERSION, version: opts.version, partId: opts.id },
    }, opts.partSize);
  }

  get mappedCount(): number { return this.mapped.length; }
  get glyphCount(): number { return this.drawnCount; }

  private async ensureNotdef(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    await this.emitGlyph(makeNotdefContours(FONT_UNITS_PER_EM, FONT_ASCENDER, FONT_DESCENDER), FONT_UNITS_PER_EM);
  }

  private async emitGlyph(contours: ReadonlyArray<Stroke>, advIn: number): Promise<void> {
    const aw = Math.max(0, Math.min(65535, Math.round(advIn)));
    if (aw > this.advanceWidthMax) this.advanceWidthMax = aw;
    if (aw > 0) { this.sumAdv += aw; this.cntAdv++; }
    this.loca.u32(this.glyfLen);
    this.glyphBuf.len = 0;
    const info = encodeSimpleGlyph(this.glyphBuf, contours, this.scratch);
    const lsb = info.empty ? 0 : info.xMin;
    this.hmtx.u16(aw); this.hmtx.i16(lsb);
    if (this.glyphBuf.len > 0) {
      const slice = this.glyphBuf.buf.subarray(0, this.glyphBuf.len);
      this.glyfChecksum = (this.glyfChecksum + calcTableChecksum(slice)) >>> 0;
      await this.stream.write(slice);
      this.glyfLen += slice.length;
    }
    if (!info.empty) {
      this.anyNonEmpty = true;
      if (info.numPoints > this.maxPoints) this.maxPoints = info.numPoints;
      if (info.numContours > this.maxContours) this.maxContours = info.numContours;
      if (info.xMin < this.xMin) this.xMin = info.xMin; if (info.yMin < this.yMin) this.yMin = info.yMin;
      if (info.xMax > this.xMax) this.xMax = info.xMax; if (info.yMax > this.yMax) this.yMax = info.yMax;
      const extent = lsb + (info.xMax - info.xMin), rsb = aw - extent;
      if (lsb < this.minLSB) this.minLSB = lsb; if (rsb < this.minRSB) this.minRSB = rsb;
      if (extent > this.xMaxExtent) this.xMaxExtent = extent;
    }
    this.numGlyphs++;
  }

  private async addSpaceIfMissing(): Promise<void> {
    if (this.hasSpace) return;
    await this.ensureNotdef();
    this.hasSpace = true;
    this.mapped.push({ cp: 0x0020, gid: this.numGlyphs });
    recordUnicodeRange(0x0020, this.unicodeRange, this.cpState);
    await this.emitGlyph([], defaultAdvanceWidth(0x0020, FONT_UNITS_PER_EM));
  }

  async addGlyph(cp: number, strokes: ReadonlyArray<Stroke>): Promise<void> {
    await this.ensureNotdef();
    if (!this.hasSpace && cp > 0x0020) await this.addSpaceIfMissing();
    if (this.numGlyphs >= 65534) {
      throw new RangeError(`SFNT part ${this.id} exceeded maxp.numGlyphs ceiling (65,535)`);
    }
    if (cp === 0x0020) this.hasSpace = true;
    this.mapped.push({ cp, gid: this.numGlyphs });
    recordUnicodeRange(cp, this.unicodeRange, this.cpState);
    const wasmEncoded = encodeStreamingGlyphFast(cp, strokes);
    if (wasmEncoded) {
      await this.emitPreEncodedGlyph(wasmEncoded);
    } else {
      const raw = expandGlyphStrokesForCodepoint(cp, strokes, DEFAULT_HALF_WIDTH, { ascender: FONT_ASCENDER });
      const fitted = applyOpticalMetrics(raw, cp);
      await this.emitGlyph(fitted.contours, fitted.advanceWidth);
    }
    this.drawnCount++;
  }

  private async emitPreEncodedGlyph(info: {
    empty: boolean; xMin: number; yMin: number; xMax: number; yMax: number;
    numPoints: number; numContours: number; advanceWidth: number; lsb: number; glyfBytes: Uint8Array;
  }): Promise<void> {
    const aw = info.advanceWidth;
    if (aw > this.advanceWidthMax) this.advanceWidthMax = aw;
    if (aw > 0) { this.sumAdv += aw; this.cntAdv++; }
    this.loca.u32(this.glyfLen);
    this.hmtx.u16(aw); this.hmtx.i16(info.lsb);
    if (info.glyfBytes.byteLength > 0) {
      this.glyfChecksum = (this.glyfChecksum + calcTableChecksum(info.glyfBytes)) >>> 0;
      await this.stream.write(info.glyfBytes);
      this.glyfLen += info.glyfBytes.byteLength;
    }
    if (!info.empty) {
      this.anyNonEmpty = true;
      if (info.numPoints > this.maxPoints) this.maxPoints = info.numPoints;
      if (info.numContours > this.maxContours) this.maxContours = info.numContours;
      if (info.xMin < this.xMin) this.xMin = info.xMin; if (info.yMin < this.yMin) this.yMin = info.yMin;
      if (info.xMax > this.xMax) this.xMax = info.xMax; if (info.yMax > this.yMax) this.yMax = info.yMax;
      const extent = info.lsb + (info.xMax - info.xMin), rsb = aw - extent;
      if (info.lsb < this.minLSB) this.minLSB = info.lsb; if (rsb < this.minRSB) this.minRSB = rsb;
      if (extent > this.xMaxExtent) this.xMaxExtent = extent;
    }
    this.numGlyphs++;
  }

  async finalize(): Promise<FinalizedFontPart> {
    await this.ensureNotdef();
    if (!this.hasSpace) await this.addSpaceIfMissing();
    this.loca.u32(this.glyfLen);
    addCjkCompatAliases(this.mapped, this.unicodeRange, this.cpState, this.id);

    const verMatch = String(this.version || '1.000').match(/(\d+(?:\.\d+)?)/);
    const fontRevision = verMatch && Number(verMatch[1]) > 0 ? Math.round(Number(verMatch[1]) * 65536) : 0x00010000;
    const lastMappedCp = this.mapped.length > 0 ? this.mapped[this.mapped.length - 1].cp : 0;
    const fixed = buildMetricTables({
      unitsPerEm: FONT_UNITS_PER_EM, ascender: FONT_ASCENDER, descender: FONT_DESCENDER,
      timestampMs: this.timestampMs, fontRevision, vendorId: 'SINO', numGlyphs: this.numGlyphs,
      maxPoints: this.maxPoints, maxContours: this.maxContours,
      xMin: this.anyNonEmpty ? this.xMin : 0, yMin: this.anyNonEmpty ? this.yMin : 0,
      xMax: this.anyNonEmpty ? this.xMax : 0, yMax: this.anyNonEmpty ? this.yMax : 0,
      advanceWidthMax: this.advanceWidthMax, minLSB: this.anyNonEmpty ? this.minLSB : 0,
      minRSB: this.anyNonEmpty ? this.minRSB : 0, xMaxExtent: this.anyNonEmpty ? this.xMaxExtent : 0,
      avgCharWidth: this.cntAdv > 0 ? Math.round(this.sumAdv / this.cntAdv) : FONT_UNITS_PER_EM,
      firstCharIndex: this.mapped.length > 0 ? Math.min(this.mapped[0].cp, 0xffff) : 0,
      lastCharIndex: Math.min(lastMappedCp, 0xffff), unicodeRange: this.unicodeRange, codePage1: this.cpState.cp1,
    });

    const tailTables: Array<[string, Uint8Array]> = [
      ['OS/2', fixed['OS/2']], ['cmap', buildCmapTable(this.mapped)], ['head', fixed.head],
      ['hhea', fixed.hhea], ['hmtx', this.hmtx.toUint8Array()], ['loca', this.loca.toUint8Array()],
      ['maxp', fixed.maxp], ['name', buildNameTable({ familyName: this.familyName, version: this.version, vendorId: 'SINO' })],
      ['post', fixed.post],
    ];
    const records: SfntTableRecord[] = [{ tag: 'glyf', checksum: this.glyfChecksum, offset: SFNT_HEADER_SIZE, length: this.glyfLen }];
    let cursor = SFNT_HEADER_SIZE + ((this.glyfLen + 3) & ~3);
    for (const [tag, data] of tailTables) {
      records.push({ tag, checksum: calcTableChecksum(data), offset: cursor, length: data.length });
      cursor += (data.length + 3) & ~3;
    }
    const { header, totalChecksum } = buildSfntDirectoryHeader(records);
    new DataView(fixed.head.buffer, fixed.head.byteOffset, fixed.head.byteLength).setUint32(8, (0xb1b0afba - totalChecksum) >>> 0, false);

    this.stream.writeHeader(header);
    for (const [, data] of tailTables) await this.stream.writePadded4(data);
    const completed = await this.stream.complete();
    return {
      id: this.id,
      key: this.key,
      filename: this.filename,
      familyName: this.familyName,
      glyphCount: this.drawnCount,
      sizeBytes: completed.sizeBytes,
      unicodeRangeCss: this.unicodeRangeCss,
      ...(completed.etag ? { etag: completed.etag } : {}),
      crc32: completed.crc32,
    };
  }

  async abort(): Promise<void> { await this.stream.abort(); }
}
