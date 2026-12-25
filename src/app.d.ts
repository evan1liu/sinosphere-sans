import type { D1Database, AnalyticsEngineDataset, ExecutionCtx } from '$lib/server/api/d1Types';
import type { BootstrapPayload } from '$lib/types';

declare global {
  namespace App {
    interface Locals {
      lang: import('$lib/types').LangCode;
      upstreamOrigin: string;
      canonicalOrigin: string;
      isProductionHost: boolean;
      db: D1Database | null;
      ctx: ExecutionCtx | null;
      bootstrapPromise?: Promise<BootstrapPayload>;
    }
    interface PageState {
      modalGlyph?: import('$lib/types').GlyphMeta | null;
      modalRegion?: string | null;
      homeUrl?: string;
    }
    interface Platform {
      env?: {
        DB?: D1Database;
        AE?: AnalyticsEngineDataset;
        ADMIN_IMPORT_TOKEN?: string;
        UPSTREAM_API?: string;
        CANONICAL_ORIGIN?: string;
      };
      context?: {
        waitUntil(promise: Promise<unknown>): void;
      };
    }
  }
}

export {};
