import type {
  PersonalFontBuildResult,
  PersonalFontManifest,
  PersonalFontPreviewGlyph,
  PersonalFontProgress,
  PersonalFontReference,
  PersonalFontRegion,
  PersonalFontTier,
} from '$lib/domain/personalFontTypes';

export async function fetchMyFontManifest(): Promise<PersonalFontManifest> {
  const res = await fetch('/api/personal-font/asset/manifest_v5_1.json', { cache: 'no-cache' });
  if (!res.ok) throw new Error(`Failed to load font manifest (HTTP ${res.status})`);
  return (await res.json()) as PersonalFontManifest;
}

interface PendingReq {
  resolve: (data: any) => void;
  reject: (err: Error) => void;
  onProgress?: (p: PersonalFontProgress) => void;
}

export class PersonalFontEngine {
  private worker: Worker | null = null;
  private reqId = 0;
  private pending = new Map<number, PendingReq>();

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    if (typeof Worker === 'undefined') {
      throw new Error('Personal font generation requires a browser Web Worker.');
    }
    const w = new Worker(new URL('../workers/personalFontWorker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (event: MessageEvent) => {
      const msg = event.data as { id?: number; type?: string; data?: any; progress?: PersonalFontProgress; error?: string };
      if (!msg || typeof msg.id !== 'number') return;
      const req = this.pending.get(msg.id);
      if (!req) return;
      if (msg.type === 'progress' && msg.progress) {
        req.onProgress?.(msg.progress);
      } else if (msg.type === 'result') {
        this.pending.delete(msg.id);
        req.resolve(msg.data);
      } else if (msg.type === 'error') {
        this.pending.delete(msg.id);
        req.reject(new Error(msg.error || 'Personal font worker error'));
      }
    };
    w.onerror = (ev) => {
      const err = new Error(ev.message || 'Personal font worker crashed');
      for (const req of this.pending.values()) req.reject(err);
      this.pending.clear();
    };
    this.worker = w;
    return w;
  }

  private call<T>(type: string, payload?: unknown, onProgress?: (p: PersonalFontProgress) => void): Promise<T> {
    const w = this.ensureWorker();
    const id = ++this.reqId;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onProgress });
      w.postMessage({ id, type, payload });
    });
  }

  async init(onProgress?: (p: PersonalFontProgress) => void): Promise<void> {
    await this.call('init', undefined, onProgress);
  }

  async reset(): Promise<void> {
    if (!this.worker) return;
    await this.call('reset');
  }

  async encode(
    refs: PersonalFontReference[],
    region: PersonalFontRegion,
    onProgress?: (p: PersonalFontProgress) => void
  ): Promise<{ refCount: number; durationMs: number }> {
    return await this.call('encode', { refs, region }, onProgress);
  }

  /** Decode the given characters in the writer's style (returns regional canonical priors when `refs` is empty). */
  async preview(
    chars: string[],
    region: PersonalFontRegion,
    refs?: PersonalFontReference[]
  ): Promise<PersonalFontPreviewGlyph[]> {
    return await this.call('preview', { text: chars.join(''), region, refs });
  }

  async buildFont(opts: {
    tier: PersonalFontTier;
    region: PersonalFontRegion;
    familyName?: string;
    refs?: PersonalFontReference[];
    onProgress?: (p: PersonalFontProgress) => void;
  }): Promise<PersonalFontBuildResult> {
    const res = await this.call<{
      buffer: ArrayBuffer;
      filename: string;
      familyName: string;
      glyphCount: number;
      durationMs: number;
    }>(
      'buildFont',
      { tier: opts.tier, region: opts.region, familyName: opts.familyName ?? '', refs: opts.refs },
      opts.onProgress
    );
    return {
      blob: new Blob([res.buffer], { type: 'font/ttf' }),
      filename: res.filename,
      familyName: res.familyName,
      glyphCount: res.glyphCount,
      durationMs: res.durationMs,
    };
  }

  cancel(): void {
    this.worker?.postMessage({ id: 0, type: 'cancel' });
  }

  dispose(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    for (const req of this.pending.values()) req.reject(new Error('Engine disposed'));
    this.pending.clear();
  }
}
