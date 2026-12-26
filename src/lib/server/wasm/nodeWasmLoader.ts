import { readFileSync } from 'node:fs';

const wasmBytes = readFileSync(new URL('./sinosphere_wasm.wasm', import.meta.url));
export default new WebAssembly.Module(wasmBytes);
