# Direct-Xfer 1.74.1 — PWA CSP Fix & Full-Bleed Android Maskable Icon

## Summary

Version 1.74.1 fixes two PWA issues:

- **PWA `style-src-elem` CSP violation fix:** Moved the admin System Health (`pwa/admin-advanced.js`) and Audit/Connectors (`pwa/admin-audit-connectors.js`) CSS rules into `pwa/app.css` so no PWA script injects inline `<style>` elements under the strict `style-src 'self'` CSP, and updated `pwa/theme-init.js` to skip injecting those admin scripts on `/app/login`. Added regression test `test/pwa-csp-inline-style-regression.test.js`.
- **Android maskable PWA icon sizing:** Regenerated `pwa/icon-maskable.svg`, `pwa/icon-maskable-192.png`, and `pwa/icon-maskable-512.png` at `82%` scale (`420×420` centered in `512×512`) so the Direct-Xfer circular badge fills the full Android adaptive round-bubble mask edge-to-edge without a dark outer ring or clipped text.
- **Release metadata:** Synchronized to `1.74.1` (`2027.01.01-pwa527` / `?v=507`), regenerated security audits, and synced the Windows ServerHost runtime manifest.

## Verification

- `npm test` — 1,294 tests (1,293 passed, 0 failed, 1 skipped)
- `node scripts/sync-windows-runtime-manifest.js --check` — 104 entries, 0 hash updates
