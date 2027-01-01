# Direct-Xfer 1.73.1 — New 2027 logo & icon suite

## Summary

Version 1.73.1 replaces all Direct-Xfer logos and icons with the new 2027 rocket artwork across every platform:

- **Web UI:** Updated `public/logo.svg` (256×256 SVG) and `public/favicon.png` (192×192 circular RGBA).
- **PWA:** Updated `pwa/icon.svg`, `pwa/icon-maskable.svg`, `pwa/apple-touch-icon.png` (180×180), `pwa/icon-192.png`, `pwa/icon-512.png`, `pwa/icon-maskable-192.png`, and `pwa/icon-maskable-512.png` (80% safe-zone centered on `#050e2a`).
- **Unraid:** Updated `unraid/direct-xfer.png` (512×512 RGBA).
- **Windows:** Updated `windows-launcher/direct-xfer.ico` and `windows-server-host/direct-xfer.ico` (7-size RGBA PNG-in-ICO: 16, 24, 32, 48, 64, 128, 256 px).
- **Release metadata:** Synchronized to `1.73.1` (`2027.01.01-pwa525` / `?v=505`), regenerated security audits, and synced the Windows ServerHost runtime manifest.

## Verification

- `npm test` — 1,285 tests (1,284 passed, 0 failed, 1 skipped)
- `node scripts/sync-windows-runtime-manifest.js --check` — 104 entries, 0 hash updates
