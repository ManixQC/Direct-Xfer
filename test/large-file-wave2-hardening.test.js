'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const { createPublicAbuseService } = require('../lib/server/public-abuse-service');
const { createShareService } = require('../lib/server/share-service');
const { createWebStorageShareTools } = require('../lib/web-storage-share');
const { readZipEntries } = require('../lib/file-content-utils');
const { strictFileContentReason } = require('../lib/file-type-policy');

function makeMockRes() {
  const headers = {};
  return {
    statusCode: 200,
    headers,
    body: null,
    headersSent: false,
    setHeader(k, v) { headers[String(k).toLowerCase()] = v; },
    getHeader(k) { return headers[String(k).toLowerCase()]; },
    removeHeader(k) { delete headers[String(k).toLowerCase()]; },
    status(c) { this.statusCode = c; return this; },
    type(t) { headers['content-type'] = t; return this; },
    json(obj) { this.body = obj; this.headersSent = true; return this; },
    send(payload) { this.body = payload; this.headersSent = true; return this; },
    end() { this.headersSent = true; return this; },
  };
}

test('S2: dxpow cookie slides past half TTL and ZIP PoW challenge rolls back per-IP quota', () => {
  const passTtlMs = 30 * 60 * 1000;
  const service = createPublicAbuseService({
    crypto,
    clientIp: (req) => req.ip || '198.51.100.10',
    getSettings: () => ({ challengeEnabled: true, challengeMinMB: 200, challengeBits: 8 }),
    maskIp: (ip) => ip,
    parseCookies: (req) => {
      const out = {};
      const raw = String((req.headers && req.headers.cookie) || '');
      for (const part of raw.split(';')) {
        const idx = part.indexOf('=');
        if (idx > 0) out[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
      }
      return out;
    },
    secureCookie: () => '',
    timingSafeEqualStr: (a, b) => a === b,
    challengePage: () => '<html>pow</html>',
    pickLang: () => 'en',
    powPassTtlMs: passTtlMs,
  });

  try {
    const t0 = 1_700_000_000_000;
    const req = { ip: '198.51.100.10', method: 'GET', headers: {} };
    const res1 = makeMockRes();
    service.issuePowCookie(req, res1, t0);
    const cookie1 = String(res1.getHeader('set-cookie')).split(';')[0];
    assert.match(cookie1, /^dxpow=/);

    // Before half TTL: valid, does not re-issue
    const authedReq = { ip: '198.51.100.10', method: 'GET', headers: { cookie: cookie1 } };
    const resEarly = makeMockRes();
    assert.equal(service.refreshPowCookieIfNeeded(authedReq, resEarly, t0 + 5 * 60 * 1000), false);
    assert.equal(resEarly.getHeader('set-cookie'), undefined);

    // Past half TTL (e.g. 20 min into 30 min TTL): re-issues fresh dxpow cookie
    const resLate = makeMockRes();
    assert.equal(service.refreshPowCookieIfNeeded(authedReq, resLate, t0 + 20 * 60 * 1000), true);
    const cookie2 = String(resLate.getHeader('set-cookie')).split(';')[0];
    assert.notEqual(cookie2, cookie1);
    assert.equal(service.hasValidPow({ ip: '198.51.100.10', headers: { cookie: cookie2 } }, t0 + 40 * 60 * 1000), true);

    // ZIP PoW challenge calls quota rollback callback instead of consuming the user's slot
    let rolledBack = 0;
    const unauthedReq = { ip: '198.51.100.10', method: 'GET', headers: {}, _dxRollbackIpQuota: () => { rolledBack++; } };
    const resZip = makeMockRes();
    assert.equal(service.challengeGateZip(unauthedReq, resZip), true);
    assert.equal(rolledBack, 1);
    assert.equal(resZip.body, '<html>pow</html>');
  } finally {
    service.close();
  }
});

test('S2/D6: ipDownloadQuotaBlocked rolls back on PoW and permits paid Range continuations', () => {
  let state = { shares: [], trash: [], settings: {}, undoLog: [] };
  const service = createShareService({
    HOST_ROOT: '/tmp',
    INBOX_DIR: '/tmp',
    PENDING_DIR: '/tmp',
    ENC_DIR: '/tmp',
    getState: () => state,
    getSettings: () => state.settings,
    hostToContainer: (p) => p,
    containerToHost: (p) => p,
    assertRealWithin: async (_, p) => p,
    resolveWithin: (_, p) => p,
    folderMetrics: async () => ({ bytes: 0, files: 0 }),
    resolveHostItem: async (p) => p,
    setSettingsDurable: async () => true,
    pruneHistory: () => {},
    bumpHistoryViewRevision: () => {},
    clientIp: (req) => req.ip || '203.0.113.5',
    maskIp: (ip) => ip,
    validDownloadResumeId: () => null,
    pruneDownloadResumeSessions: () => ({}),
  });

  const share = { id: 'sh-quota-1', maxDownloadsPerIp: 1, ipDownloads: {} };

  // 1. Initial GET charges 1 slot, then PoW triggers rollback -> slot is restored
  const firstReq = { method: 'GET', ip: '203.0.113.5', path: '/s/tok/download', headers: {} };
  assert.equal(service.ipDownloadQuotaBlocked(share, firstReq), false);
  assert.equal(share.ipDownloads['203.0.113.5'], 1);
  assert.equal(typeof firstReq._dxRollbackIpQuota, 'function');
  firstReq._dxRollbackIpQuota();
  assert.equal(share.ipDownloads['203.0.113.5'], undefined);

  // 2. Post-PoW GET succeeds and charges the 1 slot
  const realReq = { method: 'GET', ip: '203.0.113.5', path: '/s/tok/download', headers: {} };
  assert.equal(service.ipDownloadQuotaBlocked(share, realReq), false);
  assert.equal(share.ipDownloads['203.0.113.5'], 1);

  // 3. Range continuation for the same paid file is allowed without charging a second slot
  const rangeResume = { method: 'GET', ip: '203.0.113.5', path: '/s/tok/download', headers: { range: 'bytes=8388608-' } };
  assert.equal(service.ipDownloadQuotaBlocked(share, rangeResume), false);
  assert.equal(share.ipDownloads['203.0.113.5'], 1);

  // 4. Fresh non-Range download from same IP is still blocked
  const freshSecond = { method: 'GET', ip: '203.0.113.5', path: '/s/tok/download', headers: {} };
  assert.equal(service.ipDownloadQuotaBlocked(share, freshSecond), true);

  // 5. Bare Range request from an IP that never paid a slot is NOT allowed to bypass quota
  share.ipDownloads['198.51.100.9'] = 1;
  const spoofRange = { method: 'GET', ip: '198.51.100.9', path: '/s/tok/download', headers: { range: 'bytes=1-' } };
  assert.equal(service.ipDownloadQuotaBlocked(share, spoofRange), true);
});

test('W3: web-storage parseRange honors Last-Modified If-Range when ETag is absent (SFTP/SMB/WebDAV)', () => {
  const tools = createWebStorageShareTools({
    storageConnectorService: {
      stat: async () => null,
      list: async () => [],
      exportFile: async () => {},
      mkdir: async () => {},
      remove: async () => {},
    },
    cacheMs: 5000,
  });

  const lastMod = 'Tue, 29 Dec 2026 12:00:00 GMT';
  // Matching Last-Modified when ETag is null -> 206 Partial Content
  const ok = tools.parseRange({ headers: { range: 'bytes=100-199', 'if-range': lastMod } }, 1000, null, lastMod);
  assert.deepEqual(ok, { start: 100, end: 199, status: 206 });

  // Mismatched Last-Modified -> falls back to 200 full content
  const stale = tools.parseRange({ headers: { range: 'bytes=100-199', 'if-range': 'Mon, 28 Dec 2026 12:00:00 GMT' } }, 1000, null, lastMod);
  assert.deepEqual(stale, { start: 0, end: 999, status: 200 });

  // Missing both ETag and Last-Modified with If-Range -> 200 full content
  const noValidator = tools.parseRange({ headers: { range: 'bytes=100-199', 'if-range': lastMod } }, 1000, null, null);
  assert.deepEqual(noValidator, { start: 0, end: 999, status: 200 });
});

test('S4: readZipEntries parses ZIP64 archives with 64-bit EOCD and extra-field sizes', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dx-zip64-'));
  try {
    const zipPath = path.join(tmpDir, 'archive.zip');
    const nameBuf = Buffer.from('movie.mkv', 'utf8');
    const bigSize = 5n * 1024n * 1024n * 1024n; // 5 GiB declared uncompressed size

    // Minimal Local File Header (empty payload)
    const lfh = Buffer.alloc(30 + nameBuf.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(45, 4);
    lfh.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(lfh, 30);

    // Central Directory header with ZIP64 extra field for uncompressed size
    const extra = Buffer.alloc(12);
    extra.writeUInt16LE(0x0001, 0); // ZIP64 extra header ID
    extra.writeUInt16LE(8, 2);      // 8-byte uncompressed size
    extra.writeBigUInt64LE(bigSize, 4);

    const cd = Buffer.alloc(46 + nameBuf.length + extra.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(45, 4);
    cd.writeUInt16LE(45, 6);
    cd.writeUInt32LE(0xffffffff, 24); // uncompressed size in ZIP64 extra
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(extra.length, 30);
    nameBuf.copy(cd, 46);
    extra.copy(cd, 46 + nameBuf.length);

    const cdOffset = BigInt(lfh.length);
    const cdSize = BigInt(cd.length);

    // ZIP64 EOCD record (56 bytes)
    const z64Eocd = Buffer.alloc(56);
    z64Eocd.writeUInt32LE(0x06064b50, 0);
    z64Eocd.writeBigUInt64LE(44n, 4);
    z64Eocd.writeUInt16LE(45, 12);
    z64Eocd.writeUInt16LE(45, 14);
    z64Eocd.writeBigUInt64LE(1n, 24);
    z64Eocd.writeBigUInt64LE(1n, 32);
    z64Eocd.writeBigUInt64LE(cdSize, 40);
    z64Eocd.writeBigUInt64LE(cdOffset, 48);

    const z64EocdOffset = BigInt(lfh.length + cd.length);

    // ZIP64 EOCD locator (20 bytes)
    const z64Loc = Buffer.alloc(20);
    z64Loc.writeUInt32LE(0x07064b50, 0);
    z64Loc.writeBigUInt64LE(z64EocdOffset, 8);
    z64Loc.writeUInt32LE(1, 16);

    // Standard EOCD (22 bytes) with 0xFFFF / 0xFFFFFFFF ZIP64 sentinels
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0xffff, 8);
    eocd.writeUInt16LE(0xffff, 10);
    eocd.writeUInt32LE(0xffffffff, 12);
    eocd.writeUInt32LE(0xffffffff, 16);

    fs.writeFileSync(zipPath, Buffer.concat([lfh, cd, z64Eocd, z64Loc, eocd]));
    const parsed = await readZipEntries(zipPath);
    assert.ok(parsed, 'ZIP64 archive should be parsed instead of returning null');
    assert.equal(parsed.count, 1);
    assert.equal(parsed.entries.length, 1);
    assert.equal(parsed.entries[0].name, 'movie.mkv');
    assert.equal(parsed.entries[0].size, Number(bigSize));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('S4: strictFileContentReason accepts valid UTF-8 > 1 MiB split mid-codepoint while rejecting invalid small UTF-8', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dx-utf8-'));
  try {
    // 1 MiB - 2 bytes of 'a', then a 4-byte emoji (😀 = F0 9F 98 80) -> sliced right after 2 bytes at 1 MiB!
    const cap = 1024 * 1024;
    const prefix = Buffer.alloc(cap - 2, 0x61);
    const emoji = Buffer.from('😀\n', 'utf8');
    const bigTxt = path.join(tmpDir, 'large.txt');
    fs.writeFileSync(bigTxt, Buffer.concat([prefix, emoji]));

    const reason = await strictFileContentReason(bigTxt, 'large.txt');
    assert.equal(reason, null, 'valid UTF-8 split at the 1 MiB read cap must pass');

    // Genuine invalid UTF-8 in a small (non-truncated) file must still fail
    const badTxt = path.join(tmpDir, 'corrupt.txt');
    fs.writeFileSync(badTxt, Buffer.from([0x61, 0x62, 0xf0, 0x9f]));
    assert.equal(await strictFileContentReason(badTxt, 'corrupt.txt'), 'file-type-mismatch');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('R1/W2/S4: server hardening contracts are wired cleanly across routes, download-service, and L3 guards', () => {
  const pubRoutes = read('lib/server/public-share-routes.js');
  const pubHttp = read('lib/server/public-http-application.js');
  const recRoutes = read('lib/server/reception-collaboration-routes.js');
  const dlService = read('lib/server/download-service.js');
  const wsWritable = read('lib/web-storage-writable.js');
  const httpApp = read('lib/server/http-application.js');
  const pwaRoutes = read('lib/server/pwa-routes.js');
  const dxdecrypt = read('public/dxdecrypt.js');

  // R1: resumed chunks exempt + req.resume() body drain on early rejects
  assert.match(pubHttp, /function isRateLimitExemptTransfer\(req\)/);
  assert.match(pubRoutes, /isRateLimitExemptTransfer\(req\)/);
  assert.match(pubRoutes, /function drainRequestBody\(req\)/);
  assert.match(recRoutes, /!acceptsUpload\(s\) \|\| !isActive\(s\).*req\.resume\(\)/);

  // S2: encrypted share preflight PoW + JSON 428 + dxdecrypt distinct error handling
  assert.match(pubRoutes, /if \(s\.encrypted\) \{[\s\S]*?challengeRequired\(st\.size\) && !hasValidPow\(req\)/);
  assert.match(dlService, /wantsJsonPowChallenge\(req\)[\s\S]*?status\(428\)\.json\(\{ error: 'pow-required' \}\)/);
  assert.match(dxdecrypt, /X-Direct-Xfer-Client/);
  assert.match(dxdecrypt, /pow-required/);

  // W2: backpressure-aware idle timer, SIGKILL escalation, Throttle cleanup
  assert.match(dlService, /isDownstreamPaused\(\)/);
  assert.match(dlService, /child\.kill\('SIGKILL'\)/);
  assert.match(dlService, /throttle\.destroy\(\)/);

  // S4: filename passed to inboxContentReason, 409 incomplete audit skip, hashFileSha256 bound in pwa-routes
  assert.match(wsWritable, /d\.inboxContentReason\(s, part, ctx\.parsed\.filename\)/);
  assert.match(wsWritable, /res\._dxChunkIncomplete = true/);
  assert.match(recRoutes, /res\._dxChunkIncomplete = true/);
  assert.match(httpApp, /if \(status === 409 && res\._dxChunkIncomplete === true\) return/);
  assert.match(pwaRoutes, /const hashFileSha256 = typeof deps\.hashFileSha256 === 'function'/);
});

test('R3/R4/R5/P1/P2/P4: browser clients and PWA upload lifecycle fixes are present', () => {
  const collab = read('public/dxcollab.js');
  const reception = read('public/reception.js');
  const pwaApp = read('pwa/app.js');
  const pwaSw = read('pwa/sw.js');
  const pwaMobile = read('pwa/mobile-intelligence.js');

  // R3: dxcollab retry/backoff/413 shrink/timeout/folder drop
  assert.match(collab, /function parseRetryAfterMs\(/);
  assert.match(collab, /function waitOnline\(/);
  assert.match(collab, /xhr\.timeout = CHUNK_TIMEOUT_MS/);
  assert.match(collab, /if \(xhr\.status === 413\)/);
  assert.match(collab, /retries = 0;/);
  assert.match(collab, /webkitGetAsEntry/);

  // R4: reception backoff/Retry-After/413 shrink/timeout/RAM-bounded SHA-256/ls pruning
  assert.match(reception, /function pruneUploadIds\(/);
  assert.match(reception, /var SHA256_MAX_BYTES = 64 \* 1024 \* 1024/);
  assert.match(reception, /function parseRetryAfterMs\(/);
  assert.match(reception, /xhr\.timeout = CHUNK_TIMEOUT_MS/);
  assert.match(reception, /code === 'upload-id-conflict'/);

  // R5: pwa/app.js expanded FATAL, getUploadStatus, idle watchdog, no infinite retry loop
  assert.match(pwaApp, /'upload-id-conflict'/);
  assert.match(pwaApp, /function getUploadStatus\(/);
  assert.match(pwaApp, /CHUNK_IDLE_TIMEOUT_MS/);
  assert.match(pwaApp, /if \(failures >= MAX_RECOVERABLE_FAILURES \|\| totalFailures >= MAX_RECOVERABLE_FAILURES \+ 4\)/);

  // P1 & P4: active uploads exempt from auto-lock and deferred reloads
  assert.match(pwaApp, /function hasActiveUploads\(/);
  assert.match(pwaApp, /if \(hasActiveUploads\(\)\) \{ rememberSessionActivity\(\); return; \}/);
  assert.match(pwaApp, /function refreshToNewVersion\(\) \{\s*if \(hasActiveUploads\(\)\)/);
  assert.match(pwaMobile, /window\.__dxTransferActive/);

  // P2: pwa/sw.js 413 non-fatal shrink, 429 Retry-After, throttled checkpoints, foreground lease
  assert.doesNotMatch(pwaSw, /function bgFatalStatus\(status\) \{ return \[[^\]]*413/);
  assert.match(pwaSw, /BG_MIN_CHUNK/);
  assert.match(pwaSw, /bgParseRetryAfterMs/);
  assert.match(pwaSw, /BG_PROGRESS_THROTTLE_MS/);
  assert.match(pwaSw, /fgActiveTransferAt/);
});
