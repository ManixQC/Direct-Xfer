# Direct-Xfer 1.72.7 — Large-file transfer hardening (Waves 1–3)

## Summary

Version 1.72.7 resolves multi-gigabyte upload, download, ZIP, Web Storage, PWA, and E2EE transfer reliability issues across three hardening waves:

### Wave 1 — Server timeouts, upload staging, ZIP streaming, and download resume
- **HTTP & socket stability:** Set `keepAliveTimeout < headersTimeout` (`62s < 65s`), cleared request idle timeouts once upload bodies finish streaming so slow finalization does not reset sockets, and kept `uploadsInFlight` held through finalization.
- **Upload staging & recovery:** Resolved cross-volume staging (`EXDEV`-safe parts directory on the inbox filesystem), prevented corrupted part offset loops (`offset > total` resets cleanly), and added `fs.createWriteStream` backpressure/error cleanup.
- **ClamAV & ZIP streaming:** Enforced stream backpressure and early file-stream destruction on ClamAV `FOUND`; hardened ZIP streaming against closed responses, vanishing files, `Content-Disposition` leaks on `409`, and automatic `forceZip64` for >= 4 GiB archives.
- **Download resume client:** Published `download-resume.js` in `PUBLIC_ASSETS` and hardened chunked download resume retries and range checks.

### Wave 2 — Client upload resilience, rate-limiting, PWA lifecycle, and Web Storage/L3 alignment
- **Upload clients & PWA:** Added dynamic chunk sizing (`413` shrink), `Retry-After` / exponential backoff on `429`/`5xx`/network errors, `/upload-status` offset resync, `beforeunload` guards, and SW/PWA background-upload keepalive and error-state tracking.
- **Rate limits & PoW:** Scoped upload/download rate limiters and PoW checks so multi-hundred-chunk large transfers do not trip false `429` rejections mid-file.
- **Web Storage & L3 alignment:** Preserved `Last-Modified` `If-Range` fallback and aligned ASVS L3 / proxy body-limit handling for large chunked streams.

### Wave 3 — Async finalization, resumable E2EE, streaming checksums, and DLP media policy
- **Async / pollable upload finalization:** Released `withShareUploadLock` during remote `publishFile` (with `AbortSignal`), added `202 Accepted` sync-wait fallback (`FINALIZE_SYNC_WAIT_MS`) for local and Web Storage uploads, surfaced `finalizing` / `failed` state via `/upload-status`, and updated reception, collab, and PWA/SW clients to poll until completion.
- **E2EE chunked upload & range decryption:** Added `GET /enc-share/status` and resumable chunked `POST /enc-share` with atomic rename, chunked admin upload (`uploadEncShareChunked`) with idle-lock guard, and `DXCrypto.decryptRange()` / `dxdecrypt.js` streaming `Range` decryption with `MAX_CHUNK`, truncation checks, `AbortSignal`, and optional File System Access streaming.
- **Streaming `/sha256`, media ZIP `store: true`, & admin `received-file` Range:** Streamed `/sha256` manifests with `res.close` abort and concurrency cap, stored pre-compressed media in ZIP archives without zlib recompression, and added full `Range`/`If-Range`/`HEAD` + `activeTransfers` cleanup on `GET /shares/:id/received-file`.
- **DLP oversized binary media policy:** Added opt-in `dlpSkipOversizedMedia` (default `false`) for oversized binary video/audio/RAW/disk media while keeping oversized documents/PDFs/text/archives fail-closed, plus a hard output cap on `inflateRaw()` in `pwa/dlp-local.js`.

## Verification

- `npm test` — 1,285 tests (1,284 passed, 0 failed, 1 skipped)
- `node scripts/sync-windows-runtime-manifest.js --check` — 104 entries, 0 hash updates
- PWA release metadata synchronized to `1.72.7` / `2026.12.30-pwa522` / `v=502`.
