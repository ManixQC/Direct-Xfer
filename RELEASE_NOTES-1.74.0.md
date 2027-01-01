# Direct-Xfer 1.74.0 — High-RTT Parallel Transfer Throughput Optimization

## Summary

Version 1.74.0 eliminates high-latency WAN transfer bottlenecks (such as intercontinental Canada ↔ Europe links) across both browser downloads and remote reception/collaboration uploads while keeping full backwards compatibility with legacy sequential clients and all security, quota, antivirus, and DLP gates:

- **Server Sockets & Stream Buffering:** Enabled `TCP_NODELAY` and TCP keepalive (`30s`) on all HTTP/HTTPS sockets, raised unthrottled file read/write `highWaterMark` buffers to 1 MiB (512 KiB for ZIP/SHA-256, 256 KiB for ClamAV), aggregated concurrent `Range` download streams per `X-Direct-Xfer-Resume-Id` into one live transfer row with unified `abort()`, and counted up to 6 parallel chunk streams per `uploadId` as 1 logical upload slot.
- **Parallel Positioned Chunk Upload Protocol (`?parallel=1`):** Added concurrent positioned `r+` chunk writes with crash-resilient `.part.ranges` sidecars for local reception/collaboration links (`/u/:token/upload`, `/c/:token/upload`) and Web Storage writable links, with gap-aware `/upload-status` resume, overlap rejection (`409 busy`), safe cascading abort/cancel cleanup, and atomic finalization.
- **Multi-Stream Browser Uploaders:** Upgraded `public/reception.js` and `public/dxcollab.js` with a shared 6-stream connection pool (`3` on mobile), adaptive 8 → 16 MiB chunk sizing, concurrent file queue in collaboration links (`FILE_CONCURRENCY = 4`), gap-aware resume, live aggregate speed/ETA, and automatic sequential fallback.
- **Multi-Stream Browser & E2EE Downloads:** Upgraded `public/download-resume.js` to a persistent pooled IndexedDB connection with a 6-worker parallel `Range` download pool (`3` on mobile, 16 MiB chunks for files ≥ 128 MiB on desktop) and live rolling speed/ETA; upgraded `public/dxcrypto.js` & `public/dxdecrypt.js` with fixed-grid window caching and parallel lookahead prefetch (`prefetch: 4` desktop / `2` mobile) after key/header verification.
- **Release metadata:** Synchronized to `1.74.0` (`2027.01.01-pwa526` / `?v=506`), regenerated security audits, and synced the Windows ServerHost runtime manifest.

## Verification

- `npm test` — 1,293 tests (1,292 passed, 0 failed, 1 skipped)
- `node scripts/sync-windows-runtime-manifest.js --check` — 104 entries, 0 hash updates
