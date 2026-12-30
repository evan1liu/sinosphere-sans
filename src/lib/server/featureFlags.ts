export interface FeatureFlagEnv {
  ENABLE_MY_FONT?: string;
}

/**
 * `/my-font` (Personal Handwriting Font Generator) is strictly a staging-only
 * feature until explicitly promoted to production. It fails closed (`false`)
 * unless `ENABLE_MY_FONT === '1'` is set in the Cloudflare Worker environment
 * (`env.staging.vars` in `wrangler.jsonc` only — never top-level production `vars`).
 */
export function isMyFontEnabled(env?: FeatureFlagEnv | null): boolean {
  return String(env?.ENABLE_MY_FONT ?? '').trim() === '1';
}
