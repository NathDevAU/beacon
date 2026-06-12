// Copy the daemon's PWA (daemon/public) into this Capacitor app's webDir (app/www).
// Run before `cap sync`/`cap add` so the native shell bundles the current UI.
import { cp, rm, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '..', '..', 'daemon', 'public');
const dest = join(here, '..', 'www');

if (!existsSync(src)) {
  console.error(`[sync-web] source not found: ${src}`);
  process.exit(1);
}

await rm(dest, { recursive: true, force: true });
await mkdir(dest, { recursive: true });
await cp(src, dest, { recursive: true });
console.log(`[sync-web] copied ${src} -> ${dest}`);
