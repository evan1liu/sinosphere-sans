import type { D1Database, AnalyticsEngineDataset, ExecutionCtx, R2Bucket } from '$lib/server/api/d1Types';
import type { BootstrapPayload } from '$lib/types';

declare global {
  namespace App {
    interface Locals {
      lang: import('$lib/types').LangCode;
      upstreamOrigin: string;
      canonicalOrigin: string;
      isProductionHost: boolean;
      myFontEnabled?: boolean;
      db: D1Database | null;
      phraseDb: D1Database | null;
      bucket?: R2Bucket | null;
      ctx: ExecutionCtx | null;
      binaryWrites?: boolean;
      bootstrapPromise?: Promise<BootstrapPayload>;
    }
    interface PageState {
      modalGlyph?: import('$lib/types').GlyphMeta | null;
      modalRegion?: string | null;
      modalPushed?: boolean;
      modalDepth?: number;
      homeUrl?: string;
      homeGroup?: import('$lib/types').GroupId;
      homeScript?: import('$lib/domain/catalogRanges').HistoricalScriptId;
      homeQuery?: string;
    }
    interface Platform {
      env?: {
        DB?: D1Database;
        PHRASE_DB?: D1Database;
        AE?: AnalyticsEngineDataset;
        FONT_BUCKET?: R2Bucket;
        ADMIN_IMPORT_TOKEN?: string;
        STRIPE_SECRET_KEY?: string;
        UPSTREAM_API?: string;
        CANONICAL_ORIGIN?: string;
        STRIPE_RESTRICTED_KEY?: string;
        D1_BINARY_WRITES?: string;
        ENABLE_MY_FONT?: string;
      };
      context?: {
        waitUntil(promise: Promise<unknown>): void;
      };
      cf?: {
        country?: string;
        [key: string]: unknown;
      };
    }
  }
}

export {};
