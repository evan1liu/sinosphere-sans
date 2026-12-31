import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Reads a CSS file and inlines any relative `@import './...';` statements in exact cascade order.
 */
export function readCssWithImports(filePath: string | URL): string {
  const resolved = filePath instanceof URL ? fileURLToPath(filePath) : filePath;
  const dir = path.dirname(resolved);
  const src = fs.readFileSync(resolved, 'utf8');
  return src.replace(/@import\s+['"](\.[^'"]+)['"]\s*;/g, (_match, rel) =>
    readCssWithImports(path.resolve(dir, rel))
  );
}

export function readIndexCss(rootDir: string): string {
  return readCssWithImports(path.join(rootDir, 'src/lib/styles/index.css'));
}
