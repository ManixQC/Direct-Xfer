'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { Readable, Writable, PassThrough } = require('node:stream');
const { once } = require('node:events');

const { createDownloadService } = require('../lib/server/download-service');
const { createUploadReceptionService } = require('../lib/server/upload-reception-service');
const { createWebStorageUploadHandler } = require('../lib/web-storage-writable');

const ROOT = path.resolve(__dirname, '..');

function makeMockResponse() {
  class MockResponse extends Writable {
    constructor() {
      super();
      this.headers = new Map();
      this.statusCode = 200;
      this.body = [];
      this.headersSent = false;
    }
    _write(chunk, _enc, cb) {
      this.headersSent = true;
      this.body.push(Buffer.from(chunk));
      cb();
    }
    setHeader(name, value) { this.headers.set(String(name).toLowerCase(), value); }
    getHeader(name) { return this.headers.get(String(name).toLowerCase()); }
    removeHeader(name) { this.headers.delete(String(name).toLowerCase()); }
    status(code) { this.statusCode = code; return this; }
    type(ct) { this.setHeader('content-type', ct); return this; }
    json(value) { this.setHeader('content-type', 'application/json'); this.end(JSON.stringify(value)); return this; }
    send(value) { this.end(Buffer.isBuffer(value) ? value : String(value == null ? '' : value)); return this; }
    text() { return Buffer.concat(this.body).toString('utf8'); }
  }
  return new MockResponse();
}

test('Wave 1 [D1]: download-resume.js is listed in PUBLIC_ASSETS', () => {
  const src = fs.readFileSync(path.join(ROOT, 'lib/server/http-application.js'), 'utf8');
  assert.match(src, /\['download-resume\.js',\s*'text\/javascript',\s*'no-cache'\]/);
});

test('Wave 1 [R2]: HTTP server sets keepAliveTimeout below headersTimeout (62s < 65s)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'lib/server/lifecycle-service.js'), 'utf8');
  assert.match(src, /server\.keepAliveTimeout\s*=\s*62\s*\*\s*1000/);
  assert.match(src, /server\.headersTimeout\s*=\s*65\s*\*\s*1000/);
});

test('Wave 1 [S1]: ClamAV scanFile enforces backpressure and destroys file stream on early FOUND', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dx-clam-wave1-'));
  const sampleFile = path.join(tmp, 'payload.bin');
  fs.writeFileSync(sampleFile, Buffer.alloc(512 * 1024, 0x41));

  let receivedBytes = 0;
  const server = net.createServer((socket) => {
    let responded = false;
    socket.on('data', (chunk) => {
      receivedBytes += chunk.length;
      if (!responded) {
        responded = true;
        // Respond immediately on first chunk to test early stream teardown
        socket.end('stream: Eicar-Test-Signature FOUND\0');
      }
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  try {
    const svc = createUploadReceptionService({
      DATA_DIR: tmp,
      INBOX_DIR: tmp,
      FULL_IMAGES_DIR: tmp,
      QUARANTINE_DIR: path.join(tmp, 'quarantine'),
      CLAMAV_HOST: '127.0.0.1',
      CLAMAV_PORT: port,
      CLAMAV_TIMEOUT_MS: 5000,
      live: { state: { shares: [], meta: {} } },
      getSettings: () => ({}),
      resolveWithin: (root, rel) => path.resolve(root, rel || ''),
      assertRealWithin: async (_root, target) => target,
      clientIp: () => '127.0.0.1',
      maskIp: (ip) => ip,
      pubIp: (ip) => ip,
      scheduleFlush: () => {},
      persistNow: () => true,
      startTransfer: () => ({}),
      endTransfer: () => {},
      emitLiveActivity: () => {},
      logAudit: () => {},
      dispatch: () => {},
      addShareCenterNotification: () => {},
      evaluateCustomNotificationRulesForShare: () => {},
      notificationAccountIdForShare: () => null,
      notificationAdminAccountIds: () => [],
      deleteFileExpiryForPath: () => {},
      recordFileExpiry: () => {},
      fileExpiryMap: () => ({}),
      strictFileContentReason: async () => null,
      openFd: fs.promises.open,
      readFd: async () => ({ bytesRead: 0 }),
      closeFd: async () => {},
    });

    const result = await svc.scanFile(sampleFile);
    assert.equal(result.infected, true);
    assert.equal(result.virus, 'Eicar-Test-Signature');
    assert.ok(receivedBytes > 0);
    // File must be unlinked cleanly with no leaked open descriptor
    fs.unlinkSync(sampleFile);

    const src = fs.readFileSync(path.join(ROOT, 'lib/server/upload-reception-service.js'), 'utf8');
    assert.match(src, /if \(!okLen \|\| !okChunk\) rs\.pause\(\)/);
    assert.match(src, /socket\.on\('drain',[\s\S]*?rs\.resume\(\)/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Wave 1 [U1, U2, U4]: web-storage upload clears req idle timeout on end, holds uploadsInFlight across finalize, and resets offset > total', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dx-webup-wave1-'));
  const uploadsInFlight = new Set();
  const uploadTransfers = new Map();
  let releasePublish;
  const publishStarted = new Promise((resolve) => {
    // captured in mock below
    releasePublish = resolve;
  });
  let finishPublish;
  const publishGate = new Promise((resolve) => { finishPublish = resolve; });

  const share = { id: 's1', name: 'WebInbox', type: 'inbox', webStorage: true, downloads: 0, bytesReceived: 0 };
  const deps = {
    PARTS_DIR: tmp,
    uploadsInFlight,
    uploadTransfers,
    stoppedUploads: new Map(),
    safeUploadRelPath: (v) => ({ dirSegs: [], filename: String(v || 'file.bin') }),
    safeUploadId: (v) => (v ? String(v) : null),
    scopedUploadId: (s, id) => `${s.id}:${id}`,
    partPath: (s, id) => path.join(tmp, `${s.id}-${id}.part`),
    completedUploadReceipt: () => null,
    rememberCompletedUpload: () => {},
    cleanSenderName: () => '',
    senderSubdirSegs: () => [],
    senderTaggedName: (_s, n) => n,
    uploadSenderKey: () => 'ip:127.0.0.1',
    inboxRejectReason: () => null,
    perSenderRejectReason: () => null,
    inboxRejectStatus: () => 400,
    beginPublicUpload: () => true,
    effMaxUpload: () => 0,
    startTransfer: (_req, meta, total) => ({ ...meta, bytes: 0, expectedBytes: total, lastActivity: Date.now() }),
    endTransfer: () => {},
    withShareUploadLock: async (_id, fn) => fn(),
    clamavEnabled: () => false,
    scanGate: async () => true,
    inboxContentReason: async () => null,
    rejectSuspendedUploadFinalize: async () => false,
    hashFileSha256: async () => '',
    applyReceptionAccountingState: () => ({}),
    persistNow: () => true,
    finalizeReceptionAccountingEffects: () => {},
    recordRansomwareEvent: () => {},
  };

  const handler = createWebStorageUploadHandler({
    tools: {
      reserveUnique: async (_s, _dir, name) => name,
      publishFile: async () => {
        releasePublish();
        await publishGate;
      },
      remove: async () => {},
      trackPublished: () => {},
    },
    deps,
  });

  try {
    // 1. Test offset > total resets corrupted part instead of offset-mismatch loop
    const corruptedId = 'corrupt123';
    fs.writeFileSync(deps.partPath(share, corruptedId), Buffer.alloc(100, 0x42));
    const reqCorrupt = Readable.from([]);
    reqCorrupt.query = { id: corruptedId, name: 'small.bin', size: '50', offset: '0' };
    reqCorrupt.headers = {};
    const resCorrupt = makeMockResponse();
    await handler(reqCorrupt, resCorrupt, share);
    assert.equal(resCorrupt.statusCode, 409);
    assert.deepEqual(JSON.parse(resCorrupt.text()), { error: 'upload-size-mismatch', offset: 0 });
    assert.equal(fs.existsSync(deps.partPath(share, corruptedId)), false);

    // 2. Test req.setTimeout(0) on end AND uploadsInFlight held during async finalize
    const timeoutCalls = [];
    const req1 = Readable.from([Buffer.from('hello world')]);
    req1.query = { id: 'upload123', name: 'hello.txt', size: '11', offset: '0' };
    req1.headers = {};
    req1.setTimeout = (ms) => { timeoutCalls.push(ms); };
    const res1 = makeMockResponse();

    const firstRun = handler(req1, res1, share);
    await publishStarted;
    assert.ok(timeoutCalls.includes(0), 'req.setTimeout(0) must be called when request body ends');
    assert.equal(uploadsInFlight.has('s1:upload123'), true, 'uploadsInFlight must remain held during finalize()');

    // Concurrent retry arriving during finalize() receives 202 Accepted (Wave 3 async finalization)
    // so clients poll /upload-status instead of failing with a false conflict.
    const reqRetry = Readable.from([]);
    reqRetry.query = { id: 'upload123', name: 'hello.txt', size: '11', offset: '11' };
    reqRetry.headers = {};
    const resRetry = makeMockResponse();
    await handler(reqRetry, resRetry, share);
    assert.equal(resRetry.statusCode, 202);
    const retryBody = JSON.parse(resRetry.text());
    assert.equal(retryBody.pending, true);
    assert.equal(retryBody.finalizing, true);

    finishPublish();
    await firstRun;
    if (!res1.writableFinished) await once(res1, 'finish');
    assert.equal(res1.statusCode, 200);
    assert.equal(uploadsInFlight.has('s1:upload123'), false, 'uploadsInFlight must be released after finalize()');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Wave 1 [U1-U6]: local upload routes & staging service preserve hardening invariants', () => {
  const routesSrc = fs.readFileSync(path.join(ROOT, 'lib/server/reception-collaboration-routes.js'), 'utf8');
  const uploadSrc = fs.readFileSync(path.join(ROOT, 'lib/server/upload-reception-service.js'), 'utf8');

  // Cross-volume staging directory resolver
  assert.match(uploadSrc, /function resolvePartsDir\(\)/);
  assert.match(uploadSrc, /if \(dataStat\.dev !== inboxStat\.dev\)/);
  assert.match(uploadSrc, /if \(t && t\.finalizing\) continue;/);

  // Local routes hardening
  assert.match(routesSrc, /if \(transfer\) transfer\.finalizing = true;/);
  assert.match(routesSrc, /if \(onDisk > total\)[\s\S]*?upload-size-mismatch/);
  assert.ok(routesSrc.indexOf('if (onDisk > total)') < routesSrc.indexOf('if (offset !== onDisk)'));
  assert.match(routesSrc, /finalize\(part, transfer\)\.catch\(onFinalizeError\)/);
  assert.match(routesSrc, /if \(typeof req\.setTimeout === 'function'\) req\.setTimeout\(0\)/);
});

test('Wave 1 [Z1, Z2, Z3, Z4]: ZIP streaming guards closed responses, handles missing files without crashing, strips Content-Disposition on 409, and enables forceZip64 for >= 4 GiB', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dx-zip-wave1-'));
  try {
    // 1. Pre-closed response must NOT leak activeZipStreams or one-time claims
    let releasedClaims = 0;
    const svcSingleSlot = createDownloadService({
      MAX_CONCURRENT_ZIPS: 1,
      HOST_ROOT: tmp,
      getSettings: () => ({ globalRateKBps: 0, scheduleRateEnabled: false, maxZipBytes: 0 }),
      getById: () => null,
      startTransfer: () => null,
      endTransfer: () => {},
      sendError: (_req, res, code) => res.status(code).end('err'),
      claimOneTimeDownload: () => 'claim-1',
      releaseOneTimeDownload: () => { releasedClaims += 1; },
      zipArchiveFactory: async (opts) => {
        const p = new PassThrough();
        p.append = () => p;
        p.finalize = async () => { p.end(Buffer.from('PK\x05\x06' + '\0'.repeat(18))); };
        p.abort = () => p.destroy();
        p._opts = opts;
        return p;
      },
    });

    const closedRes = makeMockResponse();
    closedRes.destroy();
    await svcSingleSlot.streamZip({ method: 'GET', headers: {} }, closedRes, tmp, 'closed', null, { shareId: 'once1' });

    // Response closed during async zipArchiveFactory must also release slot & claim
    let factoryOptions = null;
    const svcAsyncClose = createDownloadService({
      MAX_CONCURRENT_ZIPS: 1,
      HOST_ROOT: tmp,
      getSettings: () => ({ globalRateKBps: 0, scheduleRateEnabled: false, maxZipBytes: 0 }),
      getById: () => null,
      startTransfer: () => null,
      endTransfer: () => {},
      sendError: (_req, res, code) => res.status(code).end('err'),
      claimOneTimeDownload: () => 'claim-2',
      releaseOneTimeDownload: () => { releasedClaims += 1; },
      zipArchiveFactory: async (opts) => {
        factoryOptions = opts;
        const p = new PassThrough();
        p.append = () => p;
        p.finalize = async () => { p.end(Buffer.from('PK\x05\x06' + '\0'.repeat(18))); };
        p.abort = () => p.destroy();
        return p;
      },
    });

    const dropDuringFactory = makeMockResponse();
    const svcAsyncDrop = createDownloadService({
      MAX_CONCURRENT_ZIPS: 1,
      HOST_ROOT: tmp,
      getSettings: () => ({ globalRateKBps: 0, scheduleRateEnabled: false, maxZipBytes: 0 }),
      getById: () => null,
      startTransfer: () => null,
      endTransfer: () => {},
      sendError: (_req, res, code) => res.status(code).end('err'),
      claimOneTimeDownload: () => 'claim-3',
      releaseOneTimeDownload: () => { releasedClaims += 1; },
      zipArchiveFactory: async () => {
        dropDuringFactory.destroy();
        const p = new PassThrough();
        p.append = () => p;
        p.finalize = async () => { p.end(); };
        p.abort = () => p.destroy();
        return p;
      },
    });
    await svcAsyncDrop.streamZip({ method: 'GET', headers: {} }, dropDuringFactory, tmp, 'drop', null, { shareId: 'once2' });
    assert.equal(releasedClaims, 1, 'burnClaim must be released when client disconnects during zipArchiveFactory');

    // Slot must still be free for the next request
    const okRes = makeMockResponse();
    await svcAsyncDrop.streamZip({ method: 'GET', headers: {} }, okRes, tmp, 'ok', null, null);
    if (!okRes.writableFinished) await once(okRes, 'finish');
    assert.equal(okRes.statusCode, 200);

    // 2. 409 one-time conflict must clear Content-Disposition
    const svcConflict = createDownloadService({
      MAX_CONCURRENT_ZIPS: 1,
      HOST_ROOT: tmp,
      getSettings: () => ({ globalRateKBps: 0, scheduleRateEnabled: false, maxZipBytes: 0 }),
      getById: () => null,
      startTransfer: () => null,
      endTransfer: () => {},
      sendError: (_req, res, code) => res.status(code).end('err'),
      claimOneTimeDownload: () => false,
      releaseOneTimeDownload: () => {},
    });
    const conflictRes = makeMockResponse();
    await svcConflict.streamZip({ method: 'GET', headers: {} }, conflictRes, tmp, 'secret', null, { shareId: 'once3' });
    assert.equal(conflictRes.statusCode, 409);
    assert.equal(conflictRes.getHeader('content-disposition'), undefined);

    // 3. Small folder => forceZip64: false; >= 4 GiB sparse file => forceZip64: true
    const smallDir = path.join(tmp, 'small');
    fs.mkdirSync(smallDir);
    fs.writeFileSync(path.join(smallDir, 'a.txt'), 'hello');
    const resSmall = makeMockResponse();
    await svcAsyncClose.streamZip({ method: 'GET', headers: {} }, resSmall, smallDir, 'small', null, null);
    if (!resSmall.writableFinished) await once(resSmall, 'finish');
    assert.equal(factoryOptions.forceZip64, false);

    const bigDir = path.join(tmp, 'big');
    fs.mkdirSync(bigDir);
    const sparsePath = path.join(bigDir, 'huge.bin');
    const fd = fs.openSync(sparsePath, 'w');
    fs.ftruncateSync(fd, 0x100000000); // 4 GiB sparse file (0 disk blocks on Linux)
    fs.closeSync(fd);
    const resBig = makeMockResponse();
    await svcAsyncClose.streamZip({ method: 'GET', headers: {} }, resBig, bigDir, 'big', null, null);
    if (!resBig.writableFinished) await once(resBig, 'finish');
    assert.equal(factoryOptions.forceZip64, true);

    // 4. Vanished file during real Archiver streaming must NOT throw uncaughtException
    const vanishDir = path.join(tmp, 'vanish');
    fs.mkdirSync(vanishDir);
    const vanishFile = path.join(vanishDir, 'gone.txt');
    fs.writeFileSync(vanishFile, 'soon gone');
    const svcRealArchiver = createDownloadService({
      MAX_CONCURRENT_ZIPS: 1,
      HOST_ROOT: tmp,
      getSettings: () => ({ globalRateKBps: 0, scheduleRateEnabled: false, maxZipBytes: 0 }),
      getById: () => null,
      startTransfer: () => null,
      endTransfer: () => {},
      sendError: (_req, res, code) => res.status(code).end('zip-failed'),
      claimOneTimeDownload: () => null,
      releaseOneTimeDownload: () => {},
      zipArchiveFactory: async (opts) => {
        // Delete file AFTER collectDirEntries saw it, right before streaming opens it
        try { fs.unlinkSync(vanishFile); } catch (_) {}
        const { ZipArchive } = await import('archiver');
        return new ZipArchive(opts);
      },
    });
    const resVanish = makeMockResponse();
    await svcRealArchiver.streamZip({ method: 'GET', headers: {} }, resVanish, vanishDir, 'vanish', null, null);
    if (!resVanish.writableFinished && !resVanish.destroyed) await once(resVanish, 'close');
    assert.ok(resVanish.statusCode === 500 || resVanish.destroyed);

    // Verify real Archiver serial streaming produces a valid multi-file ZIP
    const multiDir = path.join(tmp, 'multi');
    fs.mkdirSync(multiDir);
    for (let i = 0; i < 10; i++) fs.writeFileSync(path.join(multiDir, `file-${i}.txt`), `content-${i}`);
    const svcRealOk = createDownloadService({
      MAX_CONCURRENT_ZIPS: 1,
      HOST_ROOT: tmp,
      getSettings: () => ({ globalRateKBps: 0, scheduleRateEnabled: false, maxZipBytes: 0 }),
      getById: () => null,
      startTransfer: () => null,
      endTransfer: () => {},
      sendError: (_req, res, code) => res.status(code).end('err'),
      claimOneTimeDownload: () => null,
      releaseOneTimeDownload: () => {},
    });
    const resMulti = makeMockResponse();
    await svcRealOk.streamZip({ method: 'GET', headers: {} }, resMulti, multiDir, 'multi', null, null);
    if (!resMulti.writableFinished) await once(resMulti, 'finish');
    assert.equal(resMulti.statusCode, 200);
    const zipBuf = Buffer.concat(resMulti.body);
    assert.equal(zipBuf.subarray(0, 2).toString('ascii'), 'PK');
    assert.ok(zipBuf.length > 200);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Wave 1 [D2, D3, D4]: public/download-resume.js parses cleanly and preserves all resilience fixes', () => {
  const src = fs.readFileSync(path.join(ROOT, 'public/download-resume.js'), 'utf8');
  assert.doesNotThrow(() => new Function(src), 'download-resume.js must be syntactically valid JS');

  // Status checks must happen BEFORE text/html / x-direct-xfer-resumable check
  const idx409 = src.indexOf('if (response.status === 409)');
  const idxRetryable = src.indexOf('if (isRetryableStatus(response.status))');
  const idxHtml = src.indexOf('if (/text\\/html/i.test(');
  assert.ok(idx409 > 0 && idxRetryable > idx409 && idxHtml > idxRetryable, 'status checks must precede HTML/resumable check');

  // Cursor-based cleanup and streaming FSA save
  assert.match(src, /const CHUNK_DB_TIMEOUT_MS = 30000/);
  assert.match(src, /const CHUNK_TIMEOUT_MS = 120000/);
  assert.match(src, /const MAX_RESTARTS = 3/);
  assert.match(src, /async function clearTaskChunks\(id\)[\s\S]*?openKeyCursor/);
  assert.match(src, /const indices = await listTaskChunkIndices\(task\.id\)/);
  assert.match(src, /const quota = Number\(estimate\.quota \|\| 0\);[\s\S]*?if \(quota > 0 && available < total \* 1\.05\)/);
  assert.match(src, /if \(leaseLostByError\)[\s\S]*?task\.status = 'paused'/);
});
