'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { EventEmitter, once } = require('node:events');
const { Readable, Writable, PassThrough } = require('node:stream');
const express = require('express');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n?/g, '\n');

const {
  mergeByteRanges,
  byteRangesTotal,
  byteRangesContiguousOffset,
  byteRangesComplete,
  rangesOverlap,
  missingByteRanges,
} = require('../lib/core-utils');
const { createLifecycleService } = require('../lib/server/lifecycle-service');
const { createUploadReceptionService } = require('../lib/server/upload-reception-service');
const { createDownloadService } = require('../lib/server/download-service');
const { attachReceptionCollaborationRoutes } = require('../lib/server/reception-collaboration-routes');
const { createWebStorageUploadHandler } = require('../lib/web-storage-writable');

function sha256Buf(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function makeHttpRequest(port, method, urlPath, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: urlPath,
      headers,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (_) {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (body != null) req.end(body);
    else req.end();
  });
}

function createLocalReceptionHarness(tempDir, opts = {}) {
  const INBOX_DIR = path.join(tempDir, 'inbox');
  const PARTS_DIR = path.join(tempDir, 'parts');
  const PENDING_DIR = path.join(tempDir, 'pending');
  fs.mkdirSync(INBOX_DIR, { recursive: true });
  fs.mkdirSync(PARTS_DIR, { recursive: true });
  fs.mkdirSync(PENDING_DIR, { recursive: true });

  const shares = opts.shares || {
    tok1: {
      id: 's1', token: 'tok1', type: 'inbox', name: 'Reception', relDir: 'r1',
      downloads: 0, bytesReceived: 0, maxFileBytes: 0, maxTotalBytes: 0,
    },
    ctok1: {
      id: 'c1', token: 'ctok1', type: 'collab', name: 'Collab', relDir: 'c1',
      downloads: 0, bytesReceived: 0, maxFileBytes: 0, maxTotalBytes: 0,
    },
  };
  const uploadsInFlight = opts.uploadsInFlight || new Set();
  const uploadTransfers = opts.uploadTransfers || new Map();
  const stoppedUploads = opts.stoppedUploads || new Map();
  const completedReceipts = opts.completedReceipts || new Map();
  const endedTransfers = [];
  let transferSeq = 0;

  const uploadSvc = createUploadReceptionService({
    APP_NAME: 'Direct-Xfer',
    DATA_DIR: tempDir,
    INBOX_DIR,
    FULL_IMAGES_DIR: tempDir,
    QUARANTINE_DIR: path.join(tempDir, 'quarantine'),
    MAX_CONCURRENT_UPLOADS: opts.maxConcurrentUploads || 4,
    UPLOAD_IDLE_TIMEOUT_MS: 30000,
    getSettings: () => ({ ransomwareProtection: false }),
    clientIp: () => '127.0.0.1',
    maskIp: (ip) => ip,
    pubIp: (ip) => ip,
    persistNow: () => true,
    scheduleFlush: () => {},
    scheduleSearchReindex: () => {},
    endTransfer: () => {},
    logAudit: () => {},
    live: { state: { meta: {}, shares: Object.values(shares) }, shares: new Map(Object.values(shares).map((s) => [s.id, s])) },
  });

  const router = express.Router();
  attachReceptionCollaborationRoutes({
    DEDUPE_CHALLENGE_TTL_MS: 60000,
    INBOX_DIR,
    PARTS_DIR,
    PENDING_DIR,
    ZIP_SELECTION_MAX: 100,
    acceptsUpload: (s) => !!(s && (s.type === 'inbox' || s.type === 'collab')),
    addShareCenterNotification: () => {},
    anomalyClientIp: () => '127.0.0.1',
    anomalyWindows: new Map(),
    appendReceptionThreadMessage: () => true,
    applyReceptionAccountingState: (s, { size }) => { s.bytesReceived += size; s.downloads += 1; return { size }; },
    assertRealWithin: async (_root, p) => p,
    beginPublicUpload: uploadSvc.beginPublicUpload,
    blockRansomwareClient: () => null,
    bumpSenderStat: () => {},
    bumpViews: () => {},
    clamavEnabled: () => false,
    clampExpireSec: () => 0,
    cleanConnectorPath: (p) => p,
    cleanSenderName: () => '',
    cleanupDedupeChallenges: () => {},
    clientIp: () => '127.0.0.1',
    collabPage: () => '',
    collabRoot: () => INBOX_DIR,
    completedUploadReceipt: (id) => completedReceipts.get(id) || null,
    connectorErrorCode: () => 'connector-failed',
    createWebStorageUploadHandler: () => async () => {},
    dedupeChallenges: new Map(),
    deleteFileExpiryForPath: () => {},
    downloadRouter: router,
    effMaxUpload: () => opts.maxUploadBytes || 0,
    emitInboxEvent: () => {},
    emitLiveActivity: () => {},
    endTransfer: (t, ok, reason) => {
      if (!t || t.ended) return;
      t.ended = true;
      endedTransfers.push({ id: t.id, ok, reason, bytes: t.bytes });
    },
    express,
    fileExpiryMap: () => ({}),
    finalizeReceptionAccountingEffects: () => {},
    findDedupeCandidate: async () => null,
    folderBytes: async () => 0,
    geoSync: () => ({}),
    geolocate: async () => ({}),
    getByToken: (tok) => shares[tok] || null,
    getSettings: () => ({ ransomwareProtection: false }),
    hashFileSha256: async (p) => sha256Buf(await fs.promises.readFile(p)),
    inboxContentReason: async () => null,
    inboxPage: () => '',
    inboxRejectReason: (s, _rel, size) => {
      if (s.maxFileBytes > 0 && size > s.maxFileBytes) return 'file-too-large';
      if (s.maxTotalBytes > 0 && (s.bytesReceived || 0) + size > s.maxTotalBytes) return 'quota-full';
      return null;
    },
    inboxRejectStatus: (r) => (r === 'file-too-large' || r === 'too-large' || r === 'chunk-too-large' ? 413 : r === 'quota-full' ? 507 : 400),
    incrementDownloads: (id) => { const s = Object.values(shares).find((x) => x.id === id); if (s) s.downloads += 1; },
    isAccessApproved: () => true,
    isActive: () => true,
    isLoopback: () => true,
    isUnlocked: () => true,
    listDir: async () => [],
    logAudit: () => {},
    makeDedupeRanges: () => [],
    notificationAccountIdForShare: () => null,
    notify: () => {},
    parseSelList: () => [],
    partPath: (s, id) => path.join(PARTS_DIR, `${s.id}-${id}.part`),
    passwordPage: () => '',
    perSenderRejectReason: () => null,
    persistNow: () => true,
    pickLang: () => 'en',
    pruneAnomalyEvents: () => [],
    pubIp: (ip) => ip,
    publicMessageDecision: () => null,
    publicThreadMessage: (m) => m,
    ransomwareBlocked: () => null,
    ransomwareShareBlocked: () => null,
    receptionDuplicateReason: async () => null,
    receptionDuplicateStoredPath: () => null,
    receptionHashSeen: () => false,
    receptionMetadataPath: (p) => p,
    receptionThreadArray: () => [],
    receptionThreadEnabled: () => false,
    recordFileExpiry: () => {},
    rememberCompletedUpload: (id, size, rel, response) => completedReceipts.set(id, { size, path: rel, response }),
    rememberDedupeFile: () => {},
    rememberReceptionHash: () => {},
    reserveUniqueUploadPath: async (dir, name) => path.join(dir, name),
    resolveWithin: (root, rel) => path.resolve(root, rel || '.'),
    restorePlainObject: () => {},
    restorePublicMessageDecision: () => {},
    rollbackAcceptedUploadFile: async () => {},
    rollbackReceptionAccountingState: () => {},
    safeUploadByteCount: (v) => {
      const s = String(v == null ? '' : v);
      if (!/^\d+$/.test(s)) return null;
      const n = Number(s);
      return Number.isSafeInteger(n) && n >= 0 ? n : null;
    },
    safeUploadFolderName: (v) => v,
    safeUploadId: (v) => (/^[a-z0-9_-]{1,64}$/i.test(String(v || '')) ? String(v) : null),
    safeUploadParentSegments: () => [],
    safeUploadRelPath: (raw) => {
      const clean = String(raw || '').trim();
      return clean ? { dirSegs: [], filename: path.posix.basename(clean) } : null;
    },
    scanGate: async () => true,
    scheduleFlush: () => {},
    scheduleSearchReindex: () => {},
    scopedUploadId: (s, id) => `${s.id}:${id}`,
    selParser: (_req, _res, next) => next(),
    selectionToItems: () => [],
    sendError: (_req, res, code) => res.status(code).end(),
    sendSha256Manifest: () => {},
    senderSubdirSegs: () => [],
    senderTaggedName: (_sender, n) => n,
    serveFolderFile: () => {},
    serveFolderZip: () => {},
    serveWebStorageFile: () => {},
    shareManifestFiles: async () => [],
    snapshotPublicMessageDecision: () => null,
    startTransfer: (_req, meta, total) => {
      transferSeq += 1;
      return { id: `tr-${transferSeq}`, ...meta, expectedBytes: total, bytes: 0, lastActivity: Date.now(), ended: false };
    },
    stashPending: async () => ({ ok: true }),
    stoppedUploads,
    streamZipFiles: () => {},
    suspiciousRansomwareName: () => false,
    uploadSenderKey: () => 'sender-k',
    uploadTransfers,
    uploadsInFlight,
    validSha256Hex: (v) => (/^[a-f0-9]{64}$/i.test(String(v || '')) ? String(v).toLowerCase() : ''),
    verifyAndRememberDedupe: () => {},
    verifyDedupeProof: async () => false,
    webStorageConnectorStatus: () => 502,
    webStorageList: async () => [],
    webStorageStat: async () => null,
    webStorageWritable: {},
    withShareUploadLock: async (_id, fn) => fn(),
    live: { state: { meta: {} } },
  });

  const app = express();
  app.use(router);
  return {
    app, INBOX_DIR, PARTS_DIR, shares,
    uploadsInFlight, uploadTransfers, stoppedUploads, completedReceipts, endedTransfers,
  };
}

test('core-utils half-open byte-range helpers merge, measure, detect overlap, and compute missing gaps accurately', () => {
  assert.deepEqual(mergeByteRanges([[20, 30], [0, 10], [10, 20]], null, null, 100), [[0, 30]]);
  assert.deepEqual(mergeByteRanges([[10, 20], [30, 40]], 15, 35, 100), [[10, 40]]);
  assert.deepEqual(mergeByteRanges([[0, 50]], 40, 120, 100), [[0, 100]]);
  assert.equal(byteRangesTotal([[0, 10], [20, 35], [30, 40]], 100), 30);
  assert.equal(byteRangesContiguousOffset([[0, 10], [20, 30]], 100), 10);
  assert.equal(byteRangesContiguousOffset([[10, 20]], 100), 0);
  assert.equal(byteRangesComplete([[0, 50], [50, 100]], 100), true);
  assert.equal(byteRangesComplete([[0, 49], [50, 100]], 100), false);
  assert.equal(byteRangesComplete([], 0), true);
  assert.equal(rangesOverlap(0, 10, 10, 20), false);
  assert.equal(rangesOverlap(0, 11, 10, 20), true);
  assert.equal(rangesOverlap(5, 15, 0, 20), true);
  assert.deepEqual(missingByteRanges([[10, 20], [40, 60]], 100), [[0, 10], [20, 40], [60, 100]]);
  assert.deepEqual(missingByteRanges([[0, 100]], 100), []);
});

test('lifecycle-service enables TCP_NODELAY and TCP keepalive on every incoming socket', async () => {
  const fakeServer = new EventEmitter();
  fakeServer.close = (cb) => { if (cb) cb(); };
  fakeServer.closeIdleConnections = () => {};
  fakeServer.closeAllConnections = () => {};
  const app = { listen: () => fakeServer };
  const lifecycle = createLifecycleService({
    app,
    config: { PORT: 0, BIND: '127.0.0.1', HOST_ROOT: os.tmpdir(), UPDATE_CHECK: false },
    bootstrap: { storageSetup: {}, ensureWindowsPortableFirewallAccess() {} },
    tlsManager: { ACTIVE_TLS_MODE: 'http', config: { TLS_REFRESH_INTERVAL_MS: 60000 }, tlsLeafRotationTimer: null },
    maintenanceService: { start() {}, stop() {} },
    storageConnectorJobService: { abortAll() {}, waitForIdle: async () => true },
    pwaEventService: { clearRuntimeState() {} },
    stopPwaApplication() {},
    accountService: { ownerLoginUsername: () => 'admin', isEnvironmentPasswordManaged: () => true, hasFreshInitialPassword: () => false, initialPassword: () => null },
    bus: new EventEmitter(),
    getSettings: () => ({}),
    dataWritable: () => true,
    initUniversalSearchIndex() {},
    flushNow: async () => true,
    closeActivityPresenceStreams() {},
    loadTlsOptions: () => null,
    refreshLocalTlsServerContext() {},
    refreshProvidedTlsServerContext() {},
    noteCenterLifecycleStart() {},
    noteCenterInstalledVersion() {},
    checkCenterLinkStates() {},
    checkCenterSystemHealth() {},
    noteCenterCleanShutdown() {},
    getPublicIP: async () => null,
    publicIpDiscoveryEnabled: () => false,
    checkForUpdate() {},
    process: { on() {}, exit() {} },
    console: { log() {}, warn() {}, error() {} },
    setTimeout: (fn) => ({ fn, unref() {} }),
    clearTimeout() {},
    setInterval: (fn) => ({ fn, unref() {} }),
    clearInterval() {},
  });
  lifecycle.start();

  const calls = [];
  const fakeSocket = new EventEmitter();
  fakeSocket.setNoDelay = (v) => calls.push(['noDelay', v]);
  fakeSocket.setKeepAlive = (en, ms) => calls.push(['keepAlive', en, ms]);
  fakeSocket.destroy = () => fakeSocket.emit('close');

  fakeServer.emit('connection', fakeSocket);
  assert.deepEqual(calls, [['noDelay', true], ['keepAlive', true, 30000]]);
  await lifecycle.shutdown('test', 0);
});

test('upload-reception-service counts up to 6 parallel streams per uploadId as 1 logical upload slot', () => {
  const svc = createUploadReceptionService({
    DATA_DIR: os.tmpdir(),
    INBOX_DIR: os.tmpdir(),
    MAX_CONCURRENT_UPLOADS: 2,
    UPLOAD_IDLE_TIMEOUT_MS: 30000,
    live: { state: { meta: {} } },
  });

  function fakeReqRes() {
    const req = new EventEmitter();
    req.resume = () => {};
    req.setTimeout = () => {};
    const res = new EventEmitter();
    res.headers = new Map();
    res.statusCode = 200;
    res.body = null;
    res.setHeader = (k, v) => res.headers.set(k.toLowerCase(), v);
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (b) => { res.body = b; return res; };
    return { req, res };
  }

  // Open 6 concurrent chunk streams on uploadId "s1:u1" — consumes only 1 of 2 logical slots.
  const u1Conns = [];
  for (let i = 0; i < 6; i++) {
    const pair = fakeReqRes();
    assert.equal(svc.beginPublicUpload(pair.req, pair.res, { uploadId: 's1:u1' }), true, `stream ${i + 1} for u1 should succeed`);
    u1Conns.push(pair);
  }

  // 7th concurrent stream on the same uploadId is rejected with 429.
  const u1Extra = fakeReqRes();
  assert.equal(svc.beginPublicUpload(u1Extra.req, u1Extra.res, { uploadId: 's1:u1' }), false);
  assert.equal(u1Extra.res.statusCode, 429);
  assert.equal(u1Extra.res.body.error, 'too-many-uploads');

  // 2nd distinct uploadId "s1:u2" succeeds (takes logical slot 2 of 2).
  const u2 = fakeReqRes();
  assert.equal(svc.beginPublicUpload(u2.req, u2.res, { uploadId: 's1:u2' }), true);

  // 3rd distinct uploadId "s1:u3" (and anonymous upload) are rejected because 2 logical uploads are active.
  const u3 = fakeReqRes();
  assert.equal(svc.beginPublicUpload(u3.req, u3.res, { uploadId: 's1:u3' }), false);
  assert.equal(u3.res.statusCode, 429);
  const anon = fakeReqRes();
  assert.equal(svc.beginPublicUpload(anon.req, anon.res), false);
  assert.equal(anon.res.statusCode, 429);

  // Closing u2 frees logical slot 2 -> u3 now succeeds.
  u2.res.emit('finish');
  const u3Retry = fakeReqRes();
  assert.equal(svc.beginPublicUpload(u3Retry.req, u3Retry.res, { uploadId: 's1:u3' }), true);

  // Clean up all streams and verify slots release completely.
  for (const c of u1Conns) c.res.emit('close');
  u3Retry.res.emit('finish');
  const anonAfter = fakeReqRes();
  assert.equal(svc.beginPublicUpload(anonAfter.req, anonAfter.res), true);
  anonAfter.res.emit('finish');
});

test('download-service aggregates concurrent Range streams for the same resume session into one transient transfer and aborts all together', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dx-dl-parallel-'));
  try {
    const file = path.join(tmp, 'big.bin');
    const payload = crypto.randomBytes(64 * 1024);
    fs.writeFileSync(file, payload);

    const state = { meta: {} };
    const started = [];
    const ended = [];
    let servedCount = 0;

    class SlowResponse extends Writable {
      constructor(delayMs = 0) {
        super();
        this.delayMs = delayMs;
        this.headers = new Map();
        this.statusCode = 200;
        this.body = [];
      }
      _write(chunk, _enc, cb) {
        this.body.push(Buffer.from(chunk));
        if (this.delayMs > 0) setTimeout(cb, this.delayMs);
        else cb();
      }
      setHeader(name, value) { this.headers.set(String(name).toLowerCase(), value); }
      getHeader(name) { return this.headers.get(String(name).toLowerCase()); }
      removeHeader(name) { this.headers.delete(String(name).toLowerCase()); }
      status(code) { this.statusCode = code; return this; }
      type(v) { this.setHeader('Content-Type', v); return this; }
      send(v) { this.end(v); return this; }
      json(v) { this.setHeader('Content-Type', 'application/json'); this.end(JSON.stringify(v)); return this; }
    }

    const svc = createDownloadService({
      getState: () => state,
      getSettings: () => ({ globalRateKBps: 0, scheduleRateEnabled: false }),
      getById: () => ({ id: 's1', burnAfterDownload: false }),
      maskIp: (ip) => ip,
      clientIp: () => '127.0.0.1',
      scheduleFlush: () => {},
      persistNow: () => true,
      sendError: (_req, res, code) => res.status(code).end(),
      challengeRequired: () => false,
      hasValidPow: () => true,
      challengePage: () => '',
      pickLang: () => 'en',
      noteCenterSharedFileSignature: () => {},
      commitManagedIpDownload: () => {},
      onDownloadComplete: () => {},
      noteBytesServed: () => {},
      startTransfer: (_req, meta, expectedBytes) => {
        const t = { ...meta, id: `t${started.length + 1}`, bytes: 0, expectedBytes, startedAt: Date.now(), lastActivity: Date.now(), ended: false };
        started.push(t);
        return t;
      },
      endTransfer: (transfer, completed, reason) => {
        if (transfer) transfer.ended = true;
        ended.push({ id: transfer && transfer.id, transient: !!(transfer && transfer.transient), completed, reason, bytes: transfer && transfer.bytes });
      },
      noteCenterConcurrentDownloadStart: () => {},
      claimOneTimeDownload: () => null,
      releaseOneTimeDownload: () => {},
    });

    // Fire 4 out-of-order concurrent Range requests sharing one X-Direct-Xfer-Resume-Id.
    const resumeId = 'a'.repeat(32);
    const quarter = payload.length / 4;
    const ranges = [
      [quarter * 3, payload.length - 1],
      [quarter, quarter * 2 - 1],
      [0, quarter - 1],
      [quarter * 2, quarter * 3 - 1],
    ];
    const responses = ranges.map(([s, e]) => {
      const req = { method: 'GET', headers: { range: `bytes=${s}-${e}`, 'x-direct-xfer-resume-id': resumeId }, params: {} };
      const res = new SlowResponse(10);
      svc.streamFile(req, res, file, 'big.bin', () => { servedCount += 1; }, { shareId: 's1', name: 'big.bin', type: 'file' });
      return { res, s, e };
    });

    await Promise.all(responses.map(({ res }) => once(res, 'close')));
    await new Promise((r) => setImmediate(r));

    // Reassembled bytes match payload exactly.
    const reassembled = Buffer.alloc(payload.length);
    for (const { res, s } of responses) {
      assert.equal(res.statusCode, 206);
      Buffer.concat(res.body).copy(reassembled, s);
    }
    assert.equal(Buffer.compare(reassembled, payload), 0);

    // Only ONE transient live transfer was created for all 4 concurrent streams (+ 1 logical completion transfer).
    const transientStarts = started.filter((t) => t.transient);
    assert.equal(transientStarts.length, 1);
    assert.equal(transientStarts[0].bytes, payload.length);
    assert.equal(servedCount, 1);

    // Verify grouped transfer.abort() aborts all concurrent streams in a second session.
    const resumeId2 = 'b'.repeat(32);
    const rA = new SlowResponse(50);
    const rB = new SlowResponse(50);
    svc.streamFile({ method: 'GET', headers: { range: `bytes=0-${quarter - 1}`, 'x-direct-xfer-resume-id': resumeId2 }, params: {} }, rA, file, 'big.bin', null, { shareId: 's1', name: 'big.bin', type: 'file' });
    svc.streamFile({ method: 'GET', headers: { range: `bytes=${quarter}-${quarter * 2 - 1}`, 'x-direct-xfer-resume-id': resumeId2 }, params: {} }, rB, file, 'big.bin', null, { shareId: 's1', name: 'big.bin', type: 'file' });
    await new Promise((r) => setTimeout(r, 15));
    const grouped2 = started.filter((t) => t.transient)[1];
    assert.ok(grouped2 && typeof grouped2.abort === 'function');
    grouped2.abort();
    await Promise.all([
      rA.closed ? Promise.resolve() : once(rA, 'close'),
      rB.closed ? Promise.resolve() : once(rB, 'close'),
    ]);
    assert.equal(rA.destroyed, true);
    assert.equal(rB.destroyed, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('local reception and collaboration parallel uploads assemble out-of-order concurrent chunks, resume across restart, reject overlaps, cancel cleanly, and keep legacy sequential mode', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dx-par-local-'));
  let server = null;
  try {
    const h = createLocalReceptionHarness(tmp);
    server = http.createServer(h.app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();

    // 1. Out-of-order concurrent parallel upload on reception (/u/tok1/upload?parallel=1)
    const payload = crypto.randomBytes(256 * 1024 + 137);
    const expectedSha = sha256Buf(payload);
    const chunkLen = 64 * 1024;
    const chunks = [];
    for (let off = 0; off < payload.length; off += chunkLen) {
      chunks.push({ offset: off, buf: payload.subarray(off, Math.min(payload.length, off + chunkLen)) });
    }
    // Send chunks out of order simultaneously: 3, 1, 4, 0, 2
    const order = [3, 1, 4, 0, 2];
    const results = await Promise.all(order.map((idx) => {
      const c = chunks[idx];
      const q = `/u/tok1/upload?id=par1&path=video.bin&size=${payload.length}&offset=${c.offset}&parallel=1&sha256=${expectedSha}`;
      return makeHttpRequest(port, 'POST', q, {
        headers: { 'content-type': 'application/octet-stream', 'content-length': String(c.buf.length) },
        body: c.buf,
      });
    }));

    const completedRes = results.filter((r) => r.status === 200 && r.json && r.json.complete === true);
    const partialRes = results.filter((r) => r.status === 200 && r.json && r.json.complete === false && r.json.parallel === true);
    const pendingRes = results.filter((r) => r.status === 202 && r.json && r.json.finalizing === true);
    assert.equal(completedRes.length, 1, 'exactly one chunk response should carry final complete=true');
    assert.equal(partialRes.length + pendingRes.length, chunks.length - 1);

    const savedPath = path.join(h.INBOX_DIR, 'r1', 'video.bin');
    assert.equal(fs.existsSync(savedPath), true);
    assert.equal(sha256Buf(fs.readFileSync(savedPath)), expectedSha);
    assert.equal(fs.existsSync(path.join(h.PARTS_DIR, 's1-par1.part')), false);
    assert.equal(fs.existsSync(path.join(h.PARTS_DIR, 's1-par1.part.ranges')), false);
    assert.equal(h.uploadsInFlight.size, 0);

    // 2. Partial upload -> upload-status reports ranges & receivedBytes -> simulated server restart -> resume remaining gaps!
    const payload2 = crypto.randomBytes(120 * 1024);
    const expectedSha2 = sha256Buf(payload2);
    const rChunk2 = await makeHttpRequest(port, 'POST', `/c/ctok1/upload?id=res1&path=doc.bin&size=${payload2.length}&offset=40960&parallel=1`, {
      headers: { 'content-length': '40960' },
      body: payload2.subarray(40960, 81920),
    });
    assert.equal(rChunk2.status, 200);
    assert.equal(rChunk2.json.complete, false);
    assert.equal(rChunk2.json.offset, 0);
    assert.equal(rChunk2.json.receivedBytes, 40960);
    assert.deepEqual(rChunk2.json.ranges, [[40960, 81920]]);

    // Wait briefly for sidecar write chain to flush
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(fs.existsSync(path.join(h.PARTS_DIR, 'c1-res1.part.ranges')), true);

    // Verify sequential client is rejected with parallel-resume-required on gapped upload
    const seqReject = await makeHttpRequest(port, 'POST', `/c/ctok1/upload?id=res1&path=doc.bin&size=${payload2.length}&offset=0`, {
      headers: { 'content-length': '40960' },
      body: payload2.subarray(0, 40960),
    });
    assert.equal(seqReject.status, 409);
    assert.equal(seqReject.json.error, 'parallel-resume-required');

    // Simulate server restart: close old server, mount fresh harness pointing at same tempDir (empty in-memory parallelUploads)
    await new Promise((r) => server.close(r));
    const h2 = createLocalReceptionHarness(tmp);
    server = http.createServer(h2.app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port2 = server.address().port;

    const statusAfterRestart = await makeHttpRequest(port2, 'GET', '/c/ctok1/upload-status?id=res1&config=1');
    assert.equal(statusAfterRestart.status, 200);
    assert.equal(statusAfterRestart.json.parallelUpload, true);
    assert.equal(statusAfterRestart.json.config.parallelUpload, true);
    assert.equal(statusAfterRestart.json.offset, 0);
    assert.equal(statusAfterRestart.json.receivedBytes, 40960);
    assert.deepEqual(statusAfterRestart.json.ranges, [[40960, 81920]]);

    // Upload the two remaining gaps concurrently
    const [g1, g2] = await Promise.all([
      makeHttpRequest(port2, 'POST', `/c/ctok1/upload?id=res1&path=doc.bin&size=${payload2.length}&offset=0&parallel=1&sha256=${expectedSha2}`, {
        headers: { 'content-length': '40960' },
        body: payload2.subarray(0, 40960),
      }),
      makeHttpRequest(port2, 'POST', `/c/ctok1/upload?id=res1&path=doc.bin&size=${payload2.length}&offset=81920&parallel=1&sha256=${expectedSha2}`, {
        headers: { 'content-length': String(payload2.length - 81920) },
        body: payload2.subarray(81920),
      }),
    ]);
    assert.equal([g1, g2].filter((r) => r.status === 200 && r.json && r.json.complete).length, 1);
    const savedCollab = path.join(h2.INBOX_DIR, 'c1', 'doc.bin');
    assert.equal(sha256Buf(fs.readFileSync(savedCollab)), expectedSha2);
    assert.equal(fs.existsSync(path.join(h2.PARTS_DIR, 'c1-res1.part.ranges')), false);

    // 3. Overlapping in-flight chunk rejected with 409 busy
    const slowChunkReq = http.request({
      host: '127.0.0.1', port: port2, method: 'POST',
      path: '/u/tok1/upload?id=ov1&path=ov.bin&size=100&offset=0&parallel=1',
      headers: { 'content-length': '50' },
    });
    const slowDone = new Promise((resolve, reject) => {
      slowChunkReq.on('response', (res) => {
        const chunks2 = [];
        res.on('data', (d) => chunks2.push(d));
        res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks2).toString()) }));
      });
      slowChunkReq.on('error', reject);
    });
    slowChunkReq.write(Buffer.alloc(20, 0x61)); // keep stream open with 30 bytes remaining
    await new Promise((r) => setTimeout(r, 30));

    const overlapRes = await makeHttpRequest(port2, 'POST', '/u/tok1/upload?id=ov1&path=ov.bin&size=100&offset=25&parallel=1', {
      headers: { 'content-length': '30' },
      body: Buffer.alloc(30, 0x62),
    });
    assert.equal(overlapRes.status, 409);
    assert.equal(overlapRes.json.error, 'busy');

    // Finish first chunk, then cancel upload and confirm both .part and .part.ranges are removed
    slowChunkReq.end(Buffer.alloc(30, 0x61));
    const slowFinished = await slowDone;
    assert.equal(slowFinished.status, 200);
    await new Promise((r) => setTimeout(r, 25));

    const cancelRes = await makeHttpRequest(port2, 'POST', '/u/tok1/upload-cancel?id=ov1');
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.json.ok, true);
    assert.equal(fs.existsSync(path.join(h2.PARTS_DIR, 's1-ov1.part')), false);
    assert.equal(fs.existsSync(path.join(h2.PARTS_DIR, 's1-ov1.part.ranges')), false);

    // 4. Invalid range rejected cleanly without creating staging files
    const badRange = await makeHttpRequest(port2, 'POST', '/u/tok1/upload?id=bad1&path=bad.bin&size=100&offset=80&parallel=1', {
      headers: { 'content-length': '40' },
      body: Buffer.alloc(40, 0x63),
    });
    assert.equal(badRange.status, 400);
    assert.equal(badRange.json.error, 'invalid-range');
    assert.equal(fs.existsSync(path.join(h2.PARTS_DIR, 's1-bad1.part')), false);

    // 5. Legacy sequential upload still works unchanged
    const seqData = Buffer.from('sequential-hello-world');
    const seq1 = await makeHttpRequest(port2, 'POST', `/u/tok1/upload?id=seq1&path=seq.txt&size=${seqData.length}&offset=0`, {
      headers: { 'content-length': '10' },
      body: seqData.subarray(0, 10),
    });
    assert.equal(seq1.status, 409);
    assert.equal(seq1.json.offset, 10);
    const seq2 = await makeHttpRequest(port2, 'POST', `/u/tok1/upload?id=seq1&path=seq.txt&size=${seqData.length}&offset=10`, {
      headers: { 'content-length': String(seqData.length - 10) },
      body: seqData.subarray(10),
    });
    assert.equal(seq2.status, 200);
    assert.equal(seq2.json.complete, true);
    assert.equal(Buffer.compare(fs.readFileSync(path.join(h2.INBOX_DIR, 'r1', 'seq.txt')), seqData), 0);
  } finally {
    if (server) await new Promise((r) => server.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('web storage upload handler supports parallel positioned out-of-order chunks, publishes byte-exact data, and cleans sidecars', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dx-par-cloud-'));
  try {
    const uploadsInFlight = new Set();
    const uploadTransfers = new Map();
    const stoppedUploads = new Map();
    const finalizingUploads = new Map();
    const parallelUploads = new Map();
    const published = [];

    const handler = createWebStorageUploadHandler({
      tools: {
        async reserveUnique(_s, dir, name) { return [dir, name].filter(Boolean).join('/'); },
        async publishFile(_s, local, remote) { published.push({ remote, data: fs.readFileSync(local) }); },
        async remove() {},
        trackPublished() {},
      },
      deps: {
        PARTS_DIR: temp,
        safeUploadRelPath(raw) { return { dirSegs: [], filename: String(raw) }; },
        safeUploadId(raw) { return String(raw); },
        scopedUploadId(s, id) { return `${s.id}:${id}`; },
        partPath(s, id) { return path.join(temp, `${s.id}-${id}.part`); },
        completedUploadReceipt() { return null; },
        rememberCompletedUpload() {},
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
        async withShareUploadLock(_id, fn) { return fn(); },
        clamavEnabled() { return false; },
        async scanGate() { return true; },
        async inboxContentReason() { return null; },
        async rejectSuspendedUploadFinalize() { return false; },
        async hashFileSha256(p) { return sha256Buf(await fs.promises.readFile(p)); },
        applyReceptionAccountingState(share, { size }) { share.bytesReceived += size; share.downloads += 1; return { size }; },
        persistNow() { return true; },
        finalizeReceptionAccountingEffects() {},
        recordRansomwareEvent() {},
        restorePlainObject() {},
        scheduleSearchReindex() {},
        emitInboxEvent() {},
        validSha256Hex(v) { return /^[a-f0-9]{64}$/i.test(String(v || '')) ? String(v).toLowerCase() : ''; },
        uploadsInFlight,
        uploadTransfers,
        stoppedUploads,
        finalizingUploads,
        parallelUploads,
      },
    });

    const share = { id: 'ws1', type: 'inbox', downloads: 0, bytesReceived: 0, maxFileBytes: 0, webStorage: { connectorId: 'c1', remote: 'cloud', root: '', path: 'in', isDir: true, readOnly: false } };
    const payload = crypto.randomBytes(150 * 1024);
    const sha = sha256Buf(payload);

    const sendPart = (id, name, total, offset, buf, extra = {}) => {
      let resolveRes;
      const done = new Promise((r) => { resolveRes = r; });
      const res = {
        headersSent: false, statusCode: 200, body: null,
        status(c) { this.statusCode = c; return this; },
        json(b) { this.body = b; this.headersSent = true; resolveRes(); return this; },
      };
      const req = Readable.from([buf]);
      req.query = { id, path: name, size: String(total), offset: String(offset), parallel: '1', ...extra };
      req.headers = { 'content-length': String(buf.length) };
      return handler(req, res, share).then(() => done).then(() => res);
    };

    // Send 3 chunks out of order simultaneously (2, 0, 1)
    const parts = [
      { off: 100 * 1024, buf: payload.subarray(100 * 1024) },
      { off: 0, buf: payload.subarray(0, 50 * 1024) },
      { off: 50 * 1024, buf: payload.subarray(50 * 1024, 100 * 1024) },
    ];
    const responses = await Promise.all(parts.map((p) => sendPart('cp1', 'archive.bin', payload.length, p.off, p.buf, { sha256: sha })));
    assert.equal(responses.filter((r) => r.statusCode === 200 && r.body && r.body.complete).length, 1);
    assert.equal(published.length, 1);
    assert.equal(published[0].remote, 'archive.bin');
    assert.equal(Buffer.compare(published[0].data, payload), 0);
    assert.equal(uploadsInFlight.size, 0);
    assert.equal(fs.existsSync(path.join(temp, 'ws1-cp1.part')), false);
    assert.equal(fs.existsSync(path.join(temp, 'ws1-cp1.part.ranges')), false);

    // Partial upload abort cleans both .part and .part.ranges synchronously
    const partialRes = await sendPart('cp2', 'abort.bin', 1000, 500, Buffer.alloc(250, 0x55));
    assert.equal(partialRes.statusCode, 200);
    assert.equal(partialRes.body.complete, false);
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(fs.existsSync(path.join(temp, 'ws1-cp2.part')), true);
    assert.equal(fs.existsSync(path.join(temp, 'ws1-cp2.part.ranges')), true);
    uploadTransfers.get('ws1:cp2').abort();
    assert.equal(fs.existsSync(path.join(temp, 'ws1-cp2.part')), false);
    assert.equal(fs.existsSync(path.join(temp, 'ws1-cp2.part.ranges')), false);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('DXCrypto.decryptRange prefetches lookahead windows in parallel after header verification and avoids prefetching on wrong key', async () => {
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
    Promise,
    Map,
    Math,
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.runInNewContext(src, ctx);
  const C = ctx.DXCrypto;

  // 6.5 MiB plaintext (7 DXE1 chunks) read through 2 MiB windows (4 windows: 0..3)
  // so AES-GCM frames straddle window boundaries and blocks 1..3 prefetch in parallel.
  const plainLen = 6 * 1024 * 1024 + 512 * 1024 + 333;
  const plain = new Uint8Array(plainLen);
  for (let i = 0; i < plainLen; i++) plain[i] = (i * 17 + 9) & 0xff;
  const fileBlob = new Blob([plain], { type: 'application/octet-stream' });
  fileBlob.name = 'multi-window.bin';

  const key = await C.importRawKey(C.genRawKey());
  const wrongKey = await C.importRawKey(C.genRawKey());
  const encrypted = await C.encryptFile(fileBlob, 'key', { key });
  const encBytes = new Uint8Array(await encrypted.arrayBuffer());

  let inFlight = 0;
  let maxInFlight = 0;
  const readSlice = async (start, end) => {
    inFlight += 1;
    if (inFlight > maxInFlight) maxInFlight = inFlight;
    await new Promise((r) => setTimeout(r, 15));
    inFlight -= 1;
    return encBytes.slice(start, end).buffer;
  };

  const outChunks = [];
  const res = await C.decryptRange(readSlice, encBytes.length, () => key, null, {
    windowSize: 2 * 1024 * 1024,
    prefetch: 3,
    onChunk: (u8) => outChunks.push(Buffer.from(u8)),
  });
  assert.equal(res.name, 'multi-window.bin');
  assert.equal(res.size, plainLen);
  assert.equal(Buffer.compare(Buffer.concat(outChunks), Buffer.from(plain)), 0);
  assert.ok(maxInFlight >= 2, `expected parallel window prefetching (maxInFlight=${maxInFlight})`);

  // Wrong key must fail at header verification without prefetching later blocks
  const requestedOffsets = [];
  await assert.rejects(
    () => C.decryptRange(
      async (start, end) => {
        requestedOffsets.push(start);
        return encBytes.slice(start, end).buffer;
      },
      encBytes.length,
      () => wrongKey,
      null,
      { windowSize: 2 * 1024 * 1024, prefetch: 4 },
    ),
    /OperationError|wrong-key/,
  );
  assert.deepEqual(requestedOffsets, [0], 'wrong key must not prefetch blocks beyond header window');
});

test('browser clients and server routes expose parallel transfer, persistent IDB pooling, and rate-limit exemption contracts', () => {
  const reception = read('public/reception.js');
  const collab = read('public/dxcollab.js');
  const dlResume = read('public/download-resume.js');
  const decrypt = read('public/dxdecrypt.js');
  const publicPages = read('lib/server/public-pages.js');
  const publicHttp = read('lib/server/public-http-application.js');

  // Verify browser JS syntax parses cleanly
  for (const [name, code] of [
    ['public/reception.js', reception],
    ['public/dxcollab.js', collab],
    ['public/download-resume.js', dlResume],
    ['public/dxdecrypt.js', decrypt],
  ]) {
    assert.doesNotThrow(() => new Function(code), `${name} must parse without syntax errors`);
  }

  assert.match(reception, /MAX_UPLOAD_STREAMS/);
  assert.match(reception, /parallel=1/);
  assert.match(collab, /FILE_CONCURRENCY/);
  assert.match(collab, /parallel=1/);
  assert.match(dlResume, /DOWNLOAD_CONCURRENCY/);
  assert.match(dlResume, /function getDb\(/);
  assert.match(dlResume, /listTaskChunkIndices/);
  assert.match(decrypt, /prefetch\s*:/);
  assert.match(publicPages, /parallelUpload:\s*true/);
  assert.match(publicHttp, /m\[1\] === 'c' && \/\\\/file/);
  assert.match(publicHttp, /\.ranges/);
});
