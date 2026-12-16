// Lets Node load the browser modules, which import "/vendor/noble/...".
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..');
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('/vendor/noble/')) return next(`@noble/hashes/${spec.slice(14)}`, { ...ctx, parentURL: pathToFileURL(path.join(root, 'x.js')).href });
    return next(spec, ctx);
  },
  load(url, ctx, next) { return next(url, url.includes('/app/ui/') ? { ...ctx, format: 'module' } : ctx); },
});
globalThis.window = { native: {} };
