/**
 * Cloudflare Worker `scheduled()` Cron Trigger handler for Sinosphere Sans.
 * Streams D1 glyph outlines into R2 via 5 MiB Multipart Upload without OOM.
 */
import { buildFontsToR2 } from './fontCron';
import type { ExecutionCtx, ScheduledController, WorkerEnv } from './api/d1Types';

export async function handleScheduled(
  controller: ScheduledController,
  env: WorkerEnv,
  ctx: ExecutionCtx
): Promise<void> {
  const task = buildFontsToR2(env, { trigger: `cron:${controller?.cron || 'manual'}` })
    .then((res) => {
      console.log(
        '[font-cron]',
        JSON.stringify({
          skipped: res.skipped,
          reason: res.reason,
          glyphCount: res.manifest?.glyphCount ?? 0,
          sizeBytes: res.manifest?.sizeBytes ?? 0,
          buildDurationMs: res.manifest?.buildDurationMs ?? 0,
        })
      );
    })
    .catch((err) => {
      console.error('[font-cron] failed:', (err as Error)?.stack || err);
      throw err;
    });
  if (ctx?.waitUntil) ctx.waitUntil(task);
  else await task;
}
