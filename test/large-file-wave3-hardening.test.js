'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { Readable } = require('stream');

const root = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const { createWebStorageUploadHandler } = require('../lib/web-storage-writable');
const { createDlpService } = require('../lib/server/dlp-service');
const { createSettingsService } = require('../lib/server/settings-service');

test('U1/W1: slow Web Storage finalize returns 202 Accepted, releases share lock during publishFile, forwards AbortSignal, and commits receipt', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dx-w3-async-'));
  try {
    const uploadsInFlight = new Set();
    const uploadTransfers = new Map();
    const stoppedUploads = new Map();
    const finalizingUploads = new Map();
    let lockHeld = false;
    let lockHeldDuringPublish = null;
    let receivedSignal = null;
    let resolvePublish;
    const publishGate = new Promise((r) => { resolvePublish = r; });
    const completedReceipts = new Map();

    const tools = {
      async reserveUnique(_s, dir, name) { return [dir, name].filter(Boolean).join('/'); },
      async publishFile(_s, _local, _remote, opts) {
        lockHeldDuringPublish = lockHeld;
        receivedSignal = opts && opts.signal;
        await publishGate;
      },
      async remove() {},
      trackPublished() {},
    };
    const deps = {
      PARTS_DIR: temp,
      finalizeSyncWaitMs: 30,
      finalizingUploads,
      safeUploadRelPath(raw) { return { dirSegs: [], filename: String(raw) }; },
      safeUploadId(raw) { return String(raw); },
      scopedUploadId(s, id) { return `${s.id}:${id}`; },
      partPath(s, id) { return path.join(temp, `${s.id}-${id}.part`); },
      completedUploadReceipt(id) { return completedReceipts.get(id) || null; },
      rememberCompletedUpload(id, size, rel, response) { completedReceipts.set(id, { size, path: rel, response }); },
      cleanSenderName() { return ''; },
      senderSubdirSegs() { return []; },
      senderTaggedName(_s, n) { return n; },
      uploadSenderKey() { return 'k'; },
      inboxRejectReason() { return null; },
      perSenderRejectReason() { return null; },
      inboxRejectStatus() { return 400; },
      beginPublicUpload() { return true; },
      effMaxUpload() { return 0; },
      startTransfer(_req, meta, total) { return { id: 't1', name: meta.name, expectedBytes: total, bytes: 0, lastActivity: Date.now(), ended: false }; },
      endTransfer(t) { if (t) t.ended = true; },
      async withShareUploadLock(_id, fn) {
        lockHeld = true;
        try { return await fn(); }
        finally { lockHeld = false; }
      },
      clamavEnabled() { return false; },
      async scanGate() { return true; },
      async inboxContentReason() { return null; },
      async rejectSuspendedUploadFinalize() { return false; },
      async hashFileSha256() { return ''; },
      applyReceptionAccountingState(share, { size }) { share.bytesReceived += size; share.downloads += 1; return { size }; },
      persistNow() { return true; },
      finalizeReceptionAccountingEffects() {},
      recordRansomwareEvent() {},
      restorePlainObject() {},
      scheduleSearchReindex() {},
      emitInboxEvent() {},
      validSha256Hex() { return ''; },
      uploadsInFlight,
      uploadTransfers,
      stoppedUploads,
    };

    const handler = createWebStorageUploadHandler({ tools, deps });
    const share = { id: 's1', type: 'inbox', downloads: 0, bytesReceived: 0, maxFileBytes: 0, webStorage: { connectorId: 'c1', remote: 'cloud', root: '', path: 'in', isDir: true, readOnly: false } };

    let resolveRes;
    const resDone = new Promise((r) => { resolveRes = r; });
    const res = {
      headersSent: false, statusCode: 200, body: null,
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; this.headersSent = true; resolveRes(); return this; },
    };
    const req = Readable.from([Buffer.from('hello-cloud')]);
    req.query = { id: 'up1', path: 'video.mp4', size: '11', offset: '0' };
    req.headers = { 'content-length': '11' };

    await handler(req, res, share);
    await resDone;

    // 1. Slow publish triggered 202 Accepted before blocking the client
    assert.equal(res.statusCode, 202);
    assert.equal(res.body.pending, true);
    assert.equal(res.body.finalizing, true);
    assert.equal(finalizingUploads.get('s1:up1').state, 'finalizing');
    // 2. publishFile ran OUTSIDE withShareUploadLock and received an AbortSignal
    assert.equal(lockHeldDuringPublish, false);
    assert.ok(receivedSignal && typeof receivedSignal.aborted === 'boolean');

    // 3. Once publishFile finishes, receipt is committed and finalizing entry clears
    resolvePublish();
    for (let i = 0; i < 40 && !completedReceipts.has('s1:up1'); i++) {
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.ok(completedReceipts.has('s1:up1'), 'completed receipt must be recorded even after 202 response');
    assert.equal(finalizingUploads.has('s1:up1'), false);
    assert.equal(uploadsInFlight.size, 0);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('E3: DXCrypto rejects chunk-boundary truncation, rejects >MAX_CHUNK frames, honors AbortSignal, and streams via decryptRange', async () => {
  const src = read('public/dxcrypto.js');
  const ctx = {
    crypto: globalThis.crypto,
    Blob: globalThis.Blob,
    Uint8Array,
    ArrayBuffer,
    TextEncoder,
    TextDecoder,
    btoa,
    atob,
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.runInNewContext(src, ctx);
  const C = ctx.DXCrypto;
  assert.ok(C && C.available);
  assert.equal(typeof C.decryptRange, 'function');

  // Create a 1.25 MiB plaintext (2 DXE1 chunks: 1 MiB + 256 KiB)
  const plainLen = 1024 * 1024 + 256 * 1024;
  const plain = new Uint8Array(plainLen);
  for (let i = 0; i < plainLen; i++) plain[i] = (i * 31) & 0xff;
  const fileBlob = new Blob([plain], { type: 'application/octet-stream' });
  fileBlob.name = 'sample.bin';

  const rawKey = C.genRawKey();
  const key = await C.importRawKey(rawKey);
  const encrypted = await C.encryptFile(fileBlob, 'key', { key });
  const encBytes = new Uint8Array(await encrypted.arrayBuffer());

  // 1. Standard decrypt round-trip
  const dec = await C.decrypt(encrypted, () => key);
  assert.equal(dec.name, 'sample.bin');
  assert.equal(dec.size, plainLen);
  const decBytes = new Uint8Array(await dec.blob.arrayBuffer());
  assert.equal(Buffer.compare(Buffer.from(decBytes), Buffer.from(plain)), 0);

  // 2. Streaming decryptRange with onChunk sink (zero composite Blob)
  const streamedChunks = [];
  const decStream = await C.decryptRange(
    async (start, end) => encBytes.slice(start, end).buffer,
    encBytes.length,
    () => key,
    null,
    { onChunk: (u8) => { streamedChunks.push(Buffer.from(u8)); } },
  );
  assert.equal(decStream.blob, null);
  assert.equal(Buffer.compare(Buffer.concat(streamedChunks), Buffer.from(plain)), 0);

  // 3. Truncating cleanly at the end of chunk 1 (right on the 1 MiB frame boundary) MUST fail
  const hdrSaltLen = encBytes[5];
  const metaLenOff = 6 + hdrSaltLen + 12;
  const metaLen = (encBytes[metaLenOff] * 16777216) + (encBytes[metaLenOff + 1] << 16) + (encBytes[metaLenOff + 2] << 8) + encBytes[metaLenOff + 3];
  const bodyOffset = metaLenOff + 4 + metaLen;
  const chunk1LenOff = bodyOffset + 12;
  const chunk1Len = (encBytes[chunk1LenOff] * 16777216) + (encBytes[chunk1LenOff + 1] << 16) + (encBytes[chunk1LenOff + 2] << 8) + encBytes[chunk1LenOff + 3];
  const afterChunk1 = bodyOffset + 16 + chunk1Len;
  assert.ok(afterChunk1 < encBytes.length);
  const truncatedAtBoundary = new Blob([encBytes.slice(0, afterChunk1)]);
  await assert.rejects(
    () => C.decrypt(truncatedAtBoundary, () => key),
    /truncated-container/,
    'clean chunk-boundary truncation must be rejected via done === meta.size check',
  );

  // 4. Corrupt frame length > MAX_CHUNK MUST fail with bad-chunk-length
  const corrupt = encBytes.slice();
  corrupt[chunk1LenOff] = 0x7f; // ~2 GiB frame length
  await assert.rejects(
    () => C.decrypt(new Blob([corrupt]), () => key),
    /bad-chunk-length/,
  );

  // 5. AbortSignal cancels encryptFile & decrypt immediately
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () => C.encryptFile(fileBlob, 'key', { key, signal: ac.signal }),
    (err) => err && err.name === 'AbortError',
  );
  await assert.rejects(
    () => C.decrypt(encrypted, () => key, null, { signal: ac.signal }),
    (err) => err && err.name === 'AbortError',
  );
});

test('S3: DLP dlpSkipOversizedMedia skips oversized binary media cleanly while keeping oversized documents fail-closed', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dx-w3-dlp-'));
  try {
    const mp4Path = path.join(tmp, 'clip.mp4');
    const pdfPath = path.join(tmp, 'report.pdf');
    // 1.2 MiB files vs dlpMaxFileMB: 1 (1 MiB)
    const bigBuf = Buffer.alloc(1.2 * 1024 * 1024, 0x41);
    fs.writeFileSync(mp4Path, bigBuf);
    fs.writeFileSync(pdfPath, bigBuf);

    let settings = { dlpEnabled: true, dlpMode: 'block', dlpMaxFileMB: 1, dlpMaxFiles: 10, dlpScanOcr: false, dlpSkipOversizedMedia: false };
    const dlp = createDlpService({
      HOST_ROOT: tmp,
      FULL_IMAGES_DIR: tmp,
      DLP_QUARANTINE_DIR: tmp,
      getState: () => ({ meta: {} }),
      getSettings: () => settings,
      hostToContainer: (p) => p,
      assertRealWithin: async (_, p) => p,
      persistNow: () => true,
      clientIp: () => '127.0.0.1',
      maskIp: (ip) => ip,
      searchService: {
        getConstants: () => ({ CONTENT_CAP: 2 * 1024 * 1024 }),
        extractUniversalSearchContent: async () => ({ kind: 'metadata', text: '' }),
        extractZipTextContent: async () => ({ text: '', truncated: false, incompleteEntries: 0 }),
      },
      ocrService: { getConfig: () => ({ imageExts: new Set() }), detectTools: async () => ({}) },
    });

    // Default (false): oversized mp4 is skipped & marked truncated/incomplete
    const strictMp4 = await dlp.dlpScanStoredFile(mp4Path, 'clip.mp4');
    assert.equal(strictMp4.filesSkipped, 1);
    assert.equal(strictMp4.truncated, true);
    assert.equal(strictMp4.incomplete, true);

    // Enabled (true): oversized mp4 is allowed without incomplete flag
    settings.dlpSkipOversizedMedia = true;
    const allowedMp4 = await dlp.dlpScanStoredFile(mp4Path, 'clip.mp4');
    assert.equal(allowedMp4.filesSkipped, 0);
    assert.equal(allowedMp4.truncated, false);
    assert.equal(allowedMp4.incomplete, false);
    assert.equal(allowedMp4.filesScanned, 1);

    // Enabled (true): oversized PDF document STILL fails closed as incomplete
    const strictPdf = await dlp.dlpScanStoredFile(pdfPath, 'report.pdf');
    assert.equal(strictPdf.filesSkipped, 1);
    assert.equal(strictPdf.truncated, true);
    assert.equal(strictPdf.incomplete, true);

    // Settings service accepts dlpSkipOversizedMedia boolean
    const state = { settings: {} };
    const noop = () => {};
    const settingsSvc = createSettingsService({
      getState: () => state,
      persist: async () => true,
      persistNow: () => true,
      onSettingsChanged: noop,
      getServerScheme: () => 'http',
      emailSendable: () => false,
      pushSubs: () => [],
      tlsManagedByEnvironment: () => false,
      configuredSelfSignedTls: () => false,
      configuredHttpsEnabled: () => false,
      localCaStatusForClient: () => ({}),
      normalizeLinkBase: (v) => String(v || ''),
      cleanBrokerUrl: (v) => String(v || ''),
      parseHotlinkHosts: () => [],
      normalizeShareColor: (v) => String(v || ''),
      normalizeTags: () => [],
      normalizeDescriptionMd: (v) => String(v || ''),
      normExtList: () => [],
      ipToInt: () => 0,
      tlsManager: {},
    });
    assert.equal(settingsSvc.DEFAULT_SETTINGS.dlpSkipOversizedMedia, false);
    const patched = settingsSvc.computeSettingsPatch({ dlpSkipOversizedMedia: true });
    assert.equal(patched.patch.dlpSkipOversizedMedia, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('E1/E2/Z4/D6/U1: Wave 3 server & client contracts are wired cleanly', () => {
  const downloadSvc = read('lib/server/download-service.js');
  const pubRoutes = read('lib/server/public-share-routes.js');
  const adminRoutes = read('lib/server/admin-share-routes.js');
  const appJs = read('public/app.js');
  const dxdecrypt = read('public/dxdecrypt.js');
  const reception = read('public/reception.js');
  const dxcollab = read('public/dxcollab.js');
  const pwaApp = read('pwa/app.js');
  const pwaSw = read('pwa/sw.js');
  const dlpLocal = read('pwa/dlp-local.js');

  // Z4: ZIP store mode for media & streaming /sha256 manifest
  assert.match(downloadSvc, /INCOMPRESSIBLE_ZIP_EXTS/);
  assert.match(downloadSvc, /store:true/);
  assert.match(pubRoutes, /MAX_CONCURRENT_SHA256/);
  assert.match(pubRoutes, /res\.flushHeaders/);
  assert.match(pubRoutes, /res\.write\(`\$\{digest\}  \$\{f\.rel\}\\n`\)/);

  // D6: Admin received-file Range + activeTransfers + close cleanup
  const rcvBlock = adminRoutes.slice(adminRoutes.indexOf("adminRouter.get('/shares/:id/received-file'"), adminRoutes.indexOf("adminRouter.post('/shares/import'"));
  assert.match(rcvBlock, /Accept-Ranges/);
  assert.match(rcvBlock, /Content-Range/);
  assert.match(rcvBlock, /activeTransfers\.set\(transferId/);
  assert.match(rcvBlock, /res\.once\('close', cleanup\)/);

  // E2: Chunked admin E2EE upload on server + client + idle-lock guard
  assert.match(adminRoutes, /adminRouter\.get\('\/enc-share\/status'/);
  assert.match(adminRoutes, /\.dxenc-/);
  assert.match(appJs, /async function uploadEncShareChunked\(/);
  assert.match(appJs, /if \(state\.encUploadActive\) \{ resetIdleTimer\(\); return; \}/);

  // E1: dxdecrypt Range streaming + File System Access support
  assert.match(dxdecrypt, /function decryptViaRanges\(/);
  assert.match(dxdecrypt, /showSaveFilePicker/);

  // U1/W1: All 4 upload clients poll on HTTP 202 finalizing
  assert.match(reception, /xhr\.status === 202 && resp && \(resp\.pending \|\| resp\.finalizing\)/);
  assert.match(dxcollab, /xhr\.status === 202/);
  assert.match(pwaApp, /xhr\.status === 202 && response && \(response\.pending \|\| response\.finalizing\)/);
  assert.match(pwaSw, /response\.status === 202 && \(body\.pending \|\| body\.finalizing\)/);

  // S3: PWA local DLP zip-bomb cap + skipOversizedMedia
  assert.match(dlpLocal, /OVERSIZED_BINARY_MEDIA_EXTS/);
  assert.match(dlpLocal, /if \(total > cap\)/);
});
