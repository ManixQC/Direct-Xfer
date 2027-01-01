# Direct-Xfer 1.73.0 — 2027 branding & release bump

## Summary

Version 1.73.0 updates all Direct-Xfer copyright, application year, branding, and build metadata for **2027**:

- **2027 year & copyright updates:**
  - Updated `APP_YEAR` in `lib/server/config.js` to `2027`.
  - Updated copyright notices in `LICENSE`, `installer/Direct-Xfer.iss`, `windows-launcher/DirectXfer.Launcher.csproj`, `windows-server-host/DirectXfer.ServerHost.csproj`, and `signpath/` configuration files to `2027`.
  - Updated branding labels (`Direct-Xfer 2027`) in `public/index.html`, `public/logo.svg`, `pwa/icon.svg`, and `pwa/icon-maskable.svg`.
- **Release metadata synchronized to `1.73.0`:**
  - Root `package.json` / `package-lock.json`, OAuth broker packages, Windows workflow & Inno Setup installer, security specs/SBOM/OpenVEX, and PWA shell (`2027.01.01-pwa524`, cache generation `?v=504`).
  - Regenerated security inventory, ASVS static/L3 audits, and Windows ServerHost runtime manifest.

## Verification

- `npm test` — 1,285 tests (1,284 passed, 0 failed, 1 skipped)
- `node scripts/sync-windows-runtime-manifest.js --check` — 104 entries, 0 hash updates
