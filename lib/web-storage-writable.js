'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { cleanRelativePath, connectorErrorCode, connectorHttpStatus } = require('./storage-connectors');
const {
  mergeByteRanges,
  byteRangesTotal,
  byteRangesContiguousOffset,
  byteRangesComplete,
  rangesOverlap,
} = require('./core-utils');

function connectorStatus(error) {
  const raw = String(error && error.code || 'connector-failed');
  if (raw === 'EINVAL' || raw === 'invalid-share') return 400;
  return connectorHttpStatus(connectorErrorCode(error), { public:true });
}

function createWebStorageWritableTools(options = {}) {
  const service = options.storageConnectorService, shareMeta = options.shareMeta, joinedPath = options.joinedPath, stat = options.stat, invalidate = options.invalidate;
  if (!service || typeof service.exportFile !== 'function' || typeof service.mkdir !== 'function' || typeof service.remove !== 'function') throw new TypeError('storageConnectorService writable methods are required');
  if (typeof shareMeta !== 'function' || typeof joinedPath !== 'function' || typeof stat !== 'function') throw new TypeError('web storage share tools are required');
  let activeOperations = 0;
  async function withActiveOperation(callback) {
    activeOperations += 1;
    try { return await callback(); }
    finally { activeOperations = Math.max(0, activeOperations - 1); }
  }
  function isBusyForStateReplacement() { return activeOperations > 0; }

  function writableMeta(share) {
    const meta = shareMeta(share);
    if (!meta || !share || !share.webStorage || meta.readOnly) throw Object.assign(new Error(meta && meta.readOnly ? 'connector-read-only' : 'invalid-web-storage-share'), { code:meta && meta.readOnly ? 'read-only' : 'invalid-share' });
    if (!meta.isDir) throw Object.assign(new Error('web-storage-root-not-directory'), { code:'not-dir' });
    return meta;
  }
  async function exists(share, relative) {
    try { return await stat(share, relative, { fresh:true }); }
    catch (error) { if (['remote-not-found','connector-not-found'].includes(String(error && error.code)) || /not found/i.test(String(error && error.message || ''))) return null; throw error; }
  }
  async function reserveUnique(share, relativeDir, filename) {
    writableMeta(share);
    const dir = cleanRelativePath(relativeDir || ''), safeName = cleanRelativePath(filename, false);
    if (dir === null || safeName === null || safeName.includes('/')) throw Object.assign(new Error('invalid-remote-path'), { code:'EINVAL' });
    const ext = path.posix.extname(safeName), base = safeName.slice(0, safeName.length - ext.length);
    for (let i=0;i<=9999;i++) {
      const name=i===0?safeName:`${base} (${i})${ext}`, rel=[dir,name].filter(Boolean).join('/');
      if (!(await exists(share, rel))) return rel;
    }
    return [dir, `${base}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}${ext}`].filter(Boolean).join('/');
  }
  async function publishFile(share, localPath, relative, options = {}) {
    return withActiveOperation(async () => {
      const meta=writableMeta(share), full=joinedPath(share,relative);
      if (full===null) throw Object.assign(new Error('invalid-remote-path'),{code:'EINVAL'});
      const result = await service.exportFile(meta,localPath,full,options);
      if (typeof invalidate === 'function') invalidate(share, relative, false);
      return result;
    });
  }
  async function mkdir(share, relative, options = {}) {
    return withActiveOperation(async () => {
      const meta=writableMeta(share), full=joinedPath(share,relative);
      if (full===null || !cleanRelativePath(relative,false)) throw Object.assign(new Error('invalid-remote-path'),{code:'EINVAL'});
      const result = await service.mkdir(meta,full,options);
      if (typeof invalidate === 'function') invalidate(share, relative, false);
      return result;
    });
  }
  async function remove(share, relative, options = {}) {
    return withActiveOperation(async () => {
      const meta=writableMeta(share), full=joinedPath(share,relative);
      if (full===null || !cleanRelativePath(relative,false)) throw Object.assign(new Error('invalid-remote-path'),{code:'EINVAL'});
      const result = await service.remove(meta,full,options);
      if (typeof invalidate === 'function') invalidate(share, relative, true);
      return result;
    });
  }
  async function metrics(share, relative, options = {}) {
    return withActiveOperation(async () => {
      const meta=writableMeta(share), full=joinedPath(share,relative);
      if (full===null || !cleanRelativePath(relative,false)) throw Object.assign(new Error('invalid-remote-path'),{code:'EINVAL'});
      if (typeof service.metrics==='function') return service.metrics(meta,full,options);
      const row=await stat(share,relative,{fresh:true});
      return row&&row.isDir?{bytes:0,files:0}:{bytes:Math.max(0,Number(row&&row.size)||0),files:row?1:0};
    });
  }
  const TRACKED_MAX = 20000;
  function trackedStore(share, create = false) {
    if (!share || typeof share !== 'object') return null;
    const existing = share.webStorageUploaded;
    if (existing && typeof existing === 'object' && !Array.isArray(existing)) return existing;
    if (!create) return null;
    share.webStorageUploaded = Object.create(null);
    return share.webStorageUploaded;
  }
  function trackPublished(share, relative, size) {
    const rel = cleanRelativePath(relative, false);
    if (rel === null) return false;
    const store = trackedStore(share, true);
    if (!Object.prototype.hasOwnProperty.call(store, rel) && Object.keys(store).length >= TRACKED_MAX) return false;
    Object.defineProperty(store, rel, { value:Math.max(0, Number(size) || 0), writable:true, enumerable:true, configurable:true });
    return true;
  }
  function releaseTracked(share, relative) {
    const rel = cleanRelativePath(relative, false), store = trackedStore(share, false);
    if (rel === null || !store) return 0;
    const prefix = rel + '/';
    let bytes = 0, changed = false;
    for (const [key, value] of Object.entries(store)) {
      if (key !== rel && !key.startsWith(prefix)) continue;
      bytes += Math.max(0, Number(value) || 0);
      delete store[key]; changed = true;
    }
    if (changed && Object.keys(store).length === 0) delete share.webStorageUploaded;
    return bytes;
  }
  function sanitizeTracked(share) {
    if (!share || typeof share !== 'object') return 0;
    const source = trackedStore(share, false);
    if (!source) { delete share.webStorageUploaded; return 0; }
    const limit = Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(share.bytesReceived) || 0)));
    const clean = Object.create(null);
    let count = 0, total = 0;
    for (const [rawKey, rawValue] of Object.entries(source)) {
      if (count >= TRACKED_MAX) break;
      const rel = cleanRelativePath(rawKey, false), size = Number(rawValue);
      if (rel === null || !Number.isSafeInteger(size) || size < 0) continue;
      if (total + size > limit) continue;
      Object.defineProperty(clean, rel, { value:size, writable:true, enumerable:true, configurable:true });
      total += size; count += 1;
    }
    if (count) share.webStorageUploaded = clean; else delete share.webStorageUploaded;
    return total;
  }
  return {
    writableMeta, exists, reserveUnique, publishFile, mkdir, remove, metrics,
    trackPublished, releaseTracked, sanitizeTracked, isBusyForStateReplacement,
  };
}

function parseUploadByteCount(value) {
  const raw = String(value == null ? '' : value);
  if (!/^\d+$/.test(raw)) return null;
  const number = Number(raw);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

function createWebStorageUploadHandler(options = {}) {
  const tools = options.tools, d = options.deps || {};
  if (!tools || !d.PARTS_DIR) throw new TypeError('web storage upload dependencies are required');
  const must = ['safeUploadRelPath','safeUploadId','scopedUploadId','partPath','completedUploadReceipt','rememberCompletedUpload','cleanSenderName','senderSubdirSegs','senderTaggedName','uploadSenderKey','inboxRejectReason','perSenderRejectReason','inboxRejectStatus','beginPublicUpload','effMaxUpload','startTransfer','endTransfer','withShareUploadLock','clamavEnabled','scanGate','inboxContentReason','rejectSuspendedUploadFinalize','hashFileSha256','applyReceptionAccountingState','persistNow','finalizeReceptionAccountingEffects','recordRansomwareEvent'];
  for (const key of must) if (typeof d[key] !== 'function') throw new TypeError(`missing upload dependency: ${key}`);
  const finalizingUploads = d.finalizingUploads instanceof Map ? d.finalizingUploads : new Map();
  const parallelUploads = d.parallelUploads instanceof Map ? d.parallelUploads : new Map();
  const MAX_PARALLEL_CHUNKS_PER_UPLOAD = 6;
  const MAX_PARALLEL_CHUNK_BYTES = 64 * 1024 * 1024;
  const reservedRemotePaths = new Set();
  function rangesSidecarPath(part) { return part + '.ranges'; }
  async function readRangesSidecar(part) {
    try {
      const raw = await fs.promises.readFile(rangesSidecarPath(part), 'utf8');
      const data = JSON.parse(raw);
      if (!data || !Number.isSafeInteger(data.total) || data.total < 0 || !Array.isArray(data.ranges)) return null;
      return { total: data.total, ranges: mergeByteRanges(data.ranges, null, null, data.total) };
    } catch (_) { return null; }
  }
  function removeRangesSidecar(part) { if (part) fs.unlink(rangesSidecarPath(part), () => {}); }
  function scheduleRangesSidecarWrite(pState, part) {
    if (!pState || !part || pState.finalizing || pState.aborted) return;
    const payload = JSON.stringify({ total: pState.total, ranges: pState.ranges });
    pState.sidecarChain = (pState.sidecarChain || Promise.resolve()).then(async () => {
      if (pState.finalizing || pState.aborted) return;
      try { await fs.promises.writeFile(rangesSidecarPath(part), payload, { mode: 0o600 }); } catch (_) {}
    });
  }
  const defaultSyncWaitMs = () => {
    const raw = d.finalizeSyncWaitMs != null ? Number(d.finalizeSyncWaitMs) : Number(process.env.FINALIZE_SYNC_WAIT_MS);
    return Number.isFinite(raw) && raw >= 0 ? raw : 20000;
  };
  function pruneFinalizingErrors(now = Date.now()) {
    for (const [k, v] of finalizingUploads) {
      if (v && v.state === 'error' && now - (v.finishedAt || 0) > 10 * 60 * 1000) finalizingUploads.delete(k);
    }
    for (const [k, p] of parallelUploads) {
      if (p && p.activeChunks.size === 0 && !p.finalizing && now - (p.lastActivity || 0) > 5 * 60 * 1000) {
        parallelUploads.delete(k);
      }
    }
  }
  function reserveRemotePathUnique(shareId, baseRel) {
    const keyFor = (rel) => `${shareId}|${rel}`;
    if (!reservedRemotePaths.has(keyFor(baseRel))) {
      reservedRemotePaths.add(keyFor(baseRel));
      return baseRel;
    }
    const dir = path.posix.dirname(baseRel);
    const baseName = path.posix.basename(baseRel);
    const ext = path.posix.extname(baseName);
    const stem = baseName.slice(0, baseName.length - ext.length);
    for (let i = 1; i <= 9999; i++) {
      const candidate = dir === '.' ? `${stem} (${i})${ext}` : `${dir}/${stem} (${i})${ext}`;
      if (!reservedRemotePaths.has(keyFor(candidate))) {
        reservedRemotePaths.add(keyFor(candidate));
        return candidate;
      }
    }
    const fallback = dir === '.'
      ? `${stem}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}${ext}`
      : `${dir}/${stem}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}${ext}`;
    reservedRemotePaths.add(keyFor(fallback));
    return fallback;
  }

  async function finalize(req, res, s, ctx, part, transfer) {
    if (transfer) transfer.finalizing = true;
    removeRangesSidecar(part);
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    const totalSize = Number(ctx.total != null ? ctx.total : (transfer && transfer.expectedBytes) || 0);
    let syncWaitTimer = null;
    let reservedKey = null;
    let abortedByAdmin = false;
    const prevAbort = transfer && transfer.abort;
    if (transfer) {
      transfer.abort = () => {
        abortedByAdmin = true;
        if (ctx.uploadId && d.stoppedUploads) d.stoppedUploads.set(ctx.uploadId, Date.now() + 3600 * 1000);
        if (ac) { try { ac.abort(); } catch (_) {} }
      };
    }
    const recordAsyncError = (code, status, offsetVal) => {
      if (!ctx.uploadId) return;
      pruneFinalizingErrors();
      finalizingUploads.set(ctx.uploadId, {
        state: 'error',
        error: code,
        status: status || 500,
        offset: offsetVal != null ? offsetVal : totalSize,
        finishedAt: Date.now(),
      });
    };
    if (ctx.uploadId) {
      finalizingUploads.set(ctx.uploadId, { state: 'finalizing', offset: totalSize, startedAt: Date.now() });
      const wantsAsync = String((req.query && req.query.async) || '') === '1'
        || String((req.headers && req.headers['x-direct-xfer-async-finalize']) || '') === '1';
      const waitMs = wantsAsync ? 0 : defaultSyncWaitMs();
      if (waitMs === 0) {
        if (!res.headersSent) res.status(202).json({ ok:true, pending:true, finalizing:true, offset:totalSize });
      } else {
        syncWaitTimer = setTimeout(() => {
          if (!res.headersSent) {
            try { res.status(202).json({ ok:true, pending:true, finalizing:true, offset:totalSize }); } catch (_) {}
          }
        }, waitMs);
      }
    }
    try {
      const finishFail = async (code, status, removePart) => {
        if (syncWaitTimer) { clearTimeout(syncWaitTimer); syncWaitTimer = null; }
        if (removePart) {
          removeRangesSidecar(part);
          try { await fs.promises.unlink(part); } catch (_) {}
        }
        if (transfer && transfer.uploadId) d.uploadTransfers.delete(transfer.uploadId);
        d.endTransfer(transfer, false, code);
        const offsetOut = removePart ? undefined : (transfer && transfer.bytes);
        if (!res.headersSent) {
          if (ctx.uploadId) finalizingUploads.delete(ctx.uploadId);
          res.status(status).json({ error:code, offset:offsetOut });
        } else {
          recordAsyncError(code, status, offsetOut);
        }
      };
      if (abortedByAdmin) return await finishFail('stopped', 403, true);
      if (d.clamavEnabled() && !(await d.scanGate(part, ctx.parsed.filename, s, req))) return await finishFail('infected', 422, true);
      if (await d.inboxContentReason(s, part, ctx.parsed.filename)) return await finishFail('content-blocked', 415, true);
      if (await d.rejectSuspendedUploadFinalize(s, part, transfer, res)) {
        removeRangesSidecar(part);
        if (ctx.uploadId && res.headersSent) recordAsyncError('security-link-suspended', 403, 0);
        return;
      }
      let size;
      try { size = (await fs.promises.stat(part)).size; }
      catch (_) { return await finishFail('write-error', 500, false); }
      let sha = ctx.clientSha256;
      if (sha) {
        try { sha = await d.hashFileSha256(part); }
        catch (_) { return await finishFail('hash-failed', 500, false); }
        if (sha !== ctx.clientSha256) return await finishFail('hash-mismatch', 409, true);
      }
      // Step 1 (short lock): validate quota and reserve a unique remote path.
      const reserved = await d.withShareUploadLock(s.id, async () => {
        const finalReason = d.inboxRejectReason(s, ctx.relForCheck, size) || d.perSenderRejectReason(s, req, ctx.senderName, size);
        if (finalReason) return { error:finalReason };
        const storeName = s.tagBySender && ctx.senderName ? d.senderTaggedName(ctx.senderName, ctx.parsed.filename) : ctx.parsed.filename;
        const remoteDir = [...ctx.senderSegs, ...ctx.parsed.dirSegs].join('/');
        try {
          const baseRel = await tools.reserveUnique(s, remoteDir, storeName);
          const uniqueRel = reserveRemotePathUnique(s.id, baseRel);
          reservedKey = `${s.id}|${uniqueRel}`;
          return { remoteRel: uniqueRel };
        } catch (error) {
          return { error:String(error && error.code || 'connector-failed'), connector:true };
        }
      });
      if (reserved.error) {
        if (reserved.connector && ctx.uploadId) {
          if (syncWaitTimer) { clearTimeout(syncWaitTimer); syncWaitTimer = null; }
          if (transfer && transfer.uploadId) d.uploadTransfers.delete(transfer.uploadId);
          d.endTransfer(transfer, false, reserved.error);
          const stCode = connectorStatus({ code:reserved.error });
          if (!res.headersSent) { finalizingUploads.delete(ctx.uploadId); return res.status(stCode).json({ error:reserved.error, offset:size }); }
          recordAsyncError(reserved.error, stCode, size);
          return;
        }
        const keepForRetry = !!ctx.uploadId && reserved.error === 'write-error';
        return await finishFail(reserved.error, reserved.connector ? connectorStatus({ code:reserved.error }) : reserved.error === 'write-error' ? 503 : d.inboxRejectStatus(reserved.error), !keepForRetry);
      }
      const remoteRel = reserved.remoteRel;
      // Step 2 (outside share lock): publish bytes to remote connector so concurrent
      // uploads on the same share are not blocked by multi-GB rclone transfers.
      if (abortedByAdmin) return await finishFail('stopped', 403, true);
      try {
        await tools.publishFile(s, part, remoteRel, ac ? { signal: ac.signal } : {});
      } catch (error) {
        if (abortedByAdmin) return await finishFail('stopped', 403, true);
        const errCode = String(error && error.code || 'connector-failed');
        if (ctx.uploadId) {
          if (syncWaitTimer) { clearTimeout(syncWaitTimer); syncWaitTimer = null; }
          if (transfer && transfer.uploadId) d.uploadTransfers.delete(transfer.uploadId);
          d.endTransfer(transfer, false, errCode);
          const stCode = connectorStatus({ code:errCode });
          if (!res.headersSent) { finalizingUploads.delete(ctx.uploadId); return res.status(stCode).json({ error:errCode, offset:size }); }
          recordAsyncError(errCode, stCode, size);
          return;
        }
        return await finishFail(errCode, connectorStatus({ code:errCode }), true);
      }
      // Step 3 (short lock): commit share accounting & persist atomically.
      const result = await d.withShareUploadLock(s.id, async () => {
        const finalReason = d.inboxRejectReason(s, ctx.relForCheck, size) || d.perSenderRejectReason(s, req, ctx.senderName, size);
        if (finalReason) {
          try { await tools.remove(s, remoteRel, { isDir:false }); } catch (_) {}
          return { error:finalReason };
        }
        const before = JSON.parse(JSON.stringify(s));
        const accounting = d.applyReceptionAccountingState(s, { size, senderKey:d.uploadSenderKey(s, req, ctx.senderName), sha:'', dest:'', expireSec:0 });
        if (typeof tools.trackPublished === 'function') tools.trackPublished(s, remoteRel, size);
        if (!d.persistNow()) {
          try { await tools.remove(s, remoteRel, { isDir:false }); } catch (_) {}
          if (typeof d.restorePlainObject === 'function') d.restorePlainObject(s, before);
          return { error:'write-error' };
        }
        return { accounting, remoteRel };
      });
      if (result.error) {
        const keepForRetry = !!ctx.uploadId && result.error === 'write-error';
        return await finishFail(result.error, result.error === 'write-error' ? 503 : d.inboxRejectStatus(result.error), !keepForRetry);
      }
      if (syncWaitTimer) { clearTimeout(syncWaitTimer); syncWaitTimer = null; }
      removeRangesSidecar(part);
      try { await fs.promises.unlink(part); } catch (_) {}
      if (transfer && transfer.uploadId) d.uploadTransfers.delete(transfer.uploadId);
      d.finalizeReceptionAccountingEffects(s, result.accounting);
      d.recordRansomwareEvent(req, 'upload', result.remoteRel, 1);
      if (typeof d.scheduleSearchReindex === 'function') d.scheduleSearchReindex();
      if (transfer) transfer.sender = ctx.senderName || null;
      if (s.type === 'inbox' && typeof d.emitInboxEvent === 'function') {
        try { d.emitInboxEvent(s, { type:'received', name:path.posix.basename(result.remoteRel), dest:s.name || '', at:Date.now(), sender:ctx.senderName || undefined }); } catch (_) {}
      }
      d.endTransfer(transfer, true);
      const response = { ok:true, complete:true, name:path.posix.basename(result.remoteRel), path:result.remoteRel, filesReceived:s.downloads || 0, bytesReceived:s.bytesReceived || 0, webStorage:true };
      d.rememberCompletedUpload(ctx.uploadId, size, ctx.relForCheck, response);
      if (ctx.uploadId) finalizingUploads.delete(ctx.uploadId);
      if (!res.headersSent) res.json(response);
    } finally {
      if (syncWaitTimer) { clearTimeout(syncWaitTimer); syncWaitTimer = null; }
      if (reservedKey) reservedRemotePaths.delete(reservedKey);
      if (transfer) {
        transfer.finalizing = false;
        if (prevAbort) transfer.abort = prevAbort;
      }
      if (ctx.uploadId) {
        parallelUploads.delete(ctx.uploadId);
        d.uploadsInFlight.delete(ctx.uploadId);
      }
    }
  }

  return async function handleWebStorageUpload(req, res, s) {
    if (!s.webStorage || s.moderated || s.encrypted) { req.resume(); return res.status(409).json({ error:s.moderated ? 'web-storage-moderation-unavailable' : 'web-storage-encryption-unavailable' }); }
    const senderName = d.cleanSenderName(req);
    if (s.requireSenderName && !senderName) { req.resume(); return res.status(400).json({ error:'sender-required' }); }
    const parsed = d.safeUploadRelPath(req.query.path != null ? req.query.path : req.query.name);
    if (!parsed) { req.resume(); return res.status(400).json({ error:'invalid-name' }); }
    const relForCheck = [...parsed.dirSegs, parsed.filename].join('/'), senderSegs = d.senderSubdirSegs(s, req);
    const hasDeclaredSize = req.query.size != null;
    const declared = hasDeclaredSize ? parseUploadByteCount(req.query.size) : null;
    const contentLength = req.headers['content-length'] == null ? null : parseUploadByteCount(req.headers['content-length']);
    const id = d.safeUploadId(req.query.id);
    if ((hasDeclaredSize && declared === null) || (id && declared === null)) { req.resume(); return res.status(400).json({ error:'invalid-size' }); }
    const total = declared !== null ? declared : (contentLength !== null ? contentLength : 0);
    const uploadId = id ? d.scopedUploadId(s, id) : null, clientSha256 = d.validSha256Hex ? d.validSha256Hex(req.query.sha256) : '';
    const receipt = d.completedUploadReceipt(uploadId);
    if (receipt) {
      req.resume();
      if (receipt.size !== total || receipt.path !== relForCheck) return res.status(409).json({ error:'upload-id-conflict', offset:receipt.size, complete:true });
      return res.json({ ...receipt.response, ok:true, complete:true, duplicate:true });
    }
    const activeFinal = uploadId && finalizingUploads.get(uploadId);
    if (activeFinal && activeFinal.state === 'finalizing') {
      req.resume();
      return res.status(202).json({ ok:true, pending:true, finalizing:true, offset:activeFinal.offset });
    }
    if (uploadId && d.stoppedUploads && d.stoppedUploads.has(uploadId)) { req.resume(); return res.status(403).json({ error:'stopped' }); }
    const reason = d.inboxRejectReason(s, relForCheck, total) || d.perSenderRejectReason(s, req, senderName, total);
    if (reason) { req.resume(); return res.status(d.inboxRejectStatus(reason)).json({ error:reason }); }
    if (!d.beginPublicUpload(req, res, uploadId ? { uploadId } : undefined)) return;
    try { await fs.promises.mkdir(d.PARTS_DIR, { recursive:true, mode:0o700 }); }
    catch (_) { req.resume(); return res.status(503).json({ error:'write-error' }); }
    const part = id ? d.partPath(s, id) : path.join(d.PARTS_DIR, `web-${s.id}-${crypto.randomBytes(10).toString('hex')}.part`);
    const wantsParallel = !!(id && total > 0 && (
      String((req.query && req.query.parallel) || '') === '1'
      || String((req.headers && req.headers['x-direct-xfer-upload-mode']) || '').toLowerCase() === 'parallel'
    ));

    if (wantsParallel) {
      const reqOffset = parseUploadByteCount(req.query.offset == null ? '0' : req.query.offset);
      if (reqOffset === null || reqOffset > total) { req.resume(); return res.status(400).json({ error:'invalid-offset' }); }
      const maxUp = d.effMaxUpload();
      if (maxUp > 0 && total > maxUp) { req.resume(); return res.status(413).json({ error:'too-large' }); }
      if (contentLength !== null && contentLength > MAX_PARALLEL_CHUNK_BYTES) { req.resume(); return res.status(413).json({ error:'chunk-too-large' }); }
      if (contentLength !== null && reqOffset + contentLength > total) { req.resume(); return res.status(400).json({ error:'invalid-range' }); }
      let pState = parallelUploads.get(uploadId);
      if (!pState) {
        pState = {
          total, name: relForCheck, ranges: [], activeChunks: new Set(),
          finalizing: false, aborted: false, pendingFinalize: null,
          sidecarChain: Promise.resolve(), lastActivity: Date.now(), readyPromise: null,
        };
        parallelUploads.set(uploadId, pState);
        pState.readyPromise = (async () => {
          const sidecar = await readRangesSidecar(part);
          let st = null;
          try { st = await fs.promises.stat(part); } catch (_) {}
          if (sidecar && sidecar.total === total && st && st.size <= total) {
            pState.ranges = sidecar.ranges;
          } else if (st && st.size > total) {
            removeRangesSidecar(part);
            try { await fs.promises.unlink(part); } catch (_) {}
            pState.ranges = [];
          } else if (st && st.size > 0 && st.size <= total && !sidecar) {
            pState.ranges = [[0, st.size]];
          } else if (sidecar && sidecar.total !== total) {
            removeRangesSidecar(part);
            try { await fs.promises.unlink(part); } catch (_) {}
            pState.ranges = [];
          }
          const fd = await fs.promises.open(part, 'a', 0o600);
          await fd.close();
        })();
      }
      if (pState.total !== total || pState.name !== relForCheck) {
        req.resume();
        return res.status(409).json({ error:'upload-id-conflict', offset:byteRangesContiguousOffset(pState.ranges, pState.total) });
      }
      try { await pState.readyPromise; } catch (_) {
        if (parallelUploads.get(uploadId) === pState && pState.activeChunks.size === 0) parallelUploads.delete(uploadId);
        req.resume();
        return res.status(503).json({ error:'write-error' });
      }
      if (pState.aborted || (d.stoppedUploads && d.stoppedUploads.has(uploadId))) { req.resume(); return res.status(403).json({ error:'stopped' }); }
      if (pState.finalizing) { req.resume(); return res.status(202).json({ ok:true, pending:true, finalizing:true, offset:total }); }
      let transfer = d.uploadTransfers.get(uploadId);
      if (transfer && (String(transfer.name || '') !== relForCheck || Number(transfer.expectedBytes || 0) !== total)) {
        req.resume();
        return res.status(409).json({ error:'upload-id-conflict', offset:byteRangesContiguousOffset(pState.ranges, total) });
      }
      if (!transfer) {
        transfer = d.startTransfer(req, { shareId:s.id, name:relForCheck, type:s.type, direction:'up' }, total);
        transfer.notify = true; transfer.uploadId = uploadId;
        d.uploadTransfers.set(uploadId, transfer);
      }
      const inFlightBytes = () => {
        let sum = 0;
        for (const c of pState.activeChunks) sum += c.written;
        return sum;
      };
      const syncTransferBytes = () => {
        transfer.bytes = Math.min(total, byteRangesTotal(pState.ranges, total) + inFlightBytes());
        transfer.lastActivity = Date.now();
        pState.lastActivity = Date.now();
      };
      const onParallelFinalizeErr = async () => {
        parallelUploads.delete(uploadId);
        d.uploadsInFlight.delete(uploadId);
        d.uploadTransfers.delete(uploadId);
        if (res.headersSent) finalizingUploads.set(uploadId, { state:'error', error:'write-error', status:503, offset:total, finishedAt:Date.now() });
        else finalizingUploads.delete(uploadId);
        d.endTransfer(transfer, false, 'write-error');
        if (!res.headersSent) res.status(503).json({ error:'write-error', offset:total });
      };
      const runParallelFinalize = () => {
        pState.finalizing = true;
        transfer.bytes = total;
        d.uploadsInFlight.add(uploadId);
        void (pState.sidecarChain || Promise.resolve())
          .catch(() => {})
          .then(() => {
            removeRangesSidecar(part);
            return finalize(req, res, s, { uploadId, parsed, relForCheck, senderName, senderSegs, clientSha256, total }, part, transfer);
          })
          .catch(onParallelFinalizeErr);
      };
      if (byteRangesComplete(pState.ranges, total)) {
        if (typeof req.setTimeout === 'function') req.setTimeout(0);
        req.resume();
        if (pState.activeChunks.size === 0) { runParallelFinalize(); return; }
        return res.status(202).json({ ok:true, pending:true, finalizing:true, offset:total });
      }
      if (reqOffset >= total) { req.resume(); return res.status(400).json({ error:'invalid-offset' }); }
      const expectedEnd = contentLength !== null ? reqOffset + contentLength : total;
      if (pState.activeChunks.size >= MAX_PARALLEL_CHUNKS_PER_UPLOAD) {
        req.resume();
        return res.status(409).json({ error:'upload-busy', offset:byteRangesContiguousOffset(pState.ranges, total), ranges:pState.ranges });
      }
      for (const activeChunk of pState.activeChunks) {
        if (rangesOverlap(reqOffset, expectedEnd, activeChunk.start, activeChunk.end)) {
          req.resume();
          return res.status(409).json({ error:'upload-busy', offset:byteRangesContiguousOffset(pState.ranges, total), ranges:pState.ranges });
        }
      }
      const chunkEntry = { start:reqOffset, end:expectedEnd, written:0, fail:null };
      pState.activeChunks.add(chunkEntry);
      d.uploadsInFlight.add(uploadId);
      syncTransferBytes();
      if (byteRangesTotal(pState.ranges, total) > 0 || reqOffset > 0) {
        transfer.resumed = true;
        transfer.resumeOffset = Math.max(Number(transfer.resumeOffset) || 0, byteRangesContiguousOffset(pState.ranges, total));
      }

      const ws = fs.createWriteStream(part, { flags:'r+', start:reqOffset, mode:0o600, highWaterMark:1024 * 1024 });
      let chunkFailed = false, reqEnded = false, writeFinished = false;
      const cleanupParallelStaging = (sync) => {
        parallelUploads.delete(uploadId);
        d.uploadsInFlight.delete(uploadId);
        d.uploadTransfers.delete(uploadId);
        if (sync) {
          try { fs.rmSync(rangesSidecarPath(part), { force:true }); } catch (_) { removeRangesSidecar(part); }
          try { fs.rmSync(part, { force:true }); } catch (_) { try { fs.unlink(part, () => {}); } catch (__) {} }
        }
        void (pState.sidecarChain || Promise.resolve()).catch(() => {}).then(() => {
          if (!parallelUploads.has(uploadId) && !d.uploadsInFlight.has(uploadId)) removeRangesSidecar(part);
        });
      };
      const discardAllWhenClosed = (reasonCode) => {
        pState.aborted = true;
        pState.pendingFinalize = null;
        for (const c of Array.from(pState.activeChunks)) {
          if (c !== chunkEntry && typeof c.fail === 'function') c.fail(reasonCode, false, true);
        }
        const finalizeDiscard = () => {
          cleanupParallelStaging(true);
          d.endTransfer(transfer, false, reasonCode || 'aborted');
        };
        if (pState.activeChunks.size === 0) finalizeDiscard();
        else pState.onAllClosed = finalizeDiscard;
      };
      const onChunkClosed = () => {
        pState.activeChunks.delete(chunkEntry);
        if (pState.activeChunks.size === 0) {
          if (typeof pState.onAllClosed === 'function') {
            const cb = pState.onAllClosed; pState.onAllClosed = null; cb(); return;
          }
          if (typeof pState.pendingFinalize === 'function' && !pState.aborted) {
            const fin = pState.pendingFinalize; pState.pendingFinalize = null; fin(); return;
          }
          if (!pState.finalizing) d.uploadsInFlight.delete(uploadId);
        }
      };
      const failChunk = (code, keep = true, fromCascade = false) => {
        if (chunkFailed) return;
        chunkFailed = true;
        try { req.unpipe(ws); ws.destroy(); if (!req.destroyed) req.resume(); } catch (_) {}
        const afterClose = () => {
          onChunkClosed();
          if (!keep && !fromCascade) discardAllWhenClosed(code);
        };
        if (ws.closed) afterClose();
        else ws.once('close', afterClose);
        if (!res.headersSent) {
          try { res.status(code === 'aborted' ? 499 : d.inboxRejectStatus(code)).json({ error:code, offset:byteRangesContiguousOffset(pState.ranges, total) }); } catch (_) {}
        }
      };
      chunkEntry.fail = failChunk;
      transfer.abort = () => {
        if (d.stoppedUploads) d.stoppedUploads.set(uploadId, Date.now() + 3600 * 1000);
        pState.aborted = true;
        pState.pendingFinalize = null;
        if (pState.activeChunks.size > 0) {
          pState.onAllClosed = () => {
            cleanupParallelStaging(true);
            d.endTransfer(transfer, false, 'stopped');
          };
          for (const c of Array.from(pState.activeChunks)) {
            if (typeof c.fail === 'function') c.fail('stopped', false, true);
          }
        } else {
          cleanupParallelStaging(true);
          d.endTransfer(transfer, false, 'stopped');
        }
      };

      req.on('end', () => {
        reqEnded = true;
        if (typeof req.setTimeout === 'function') req.setTimeout(0);
      });
      req.on('close', () => { if (!reqEnded && !chunkFailed) failChunk('aborted', true); });
      req.on('aborted', () => { if (!reqEnded) failChunk('aborted', true); });
      req.on('error', () => { if (!reqEnded) failChunk('aborted', true); });
      ws.on('error', () => failChunk('write-error', true));
      req.on('data', (chunk) => {
        if (chunkFailed) return;
        chunkEntry.written += chunk.length;
        syncTransferBytes();
        if (reqOffset + chunkEntry.written > total) failChunk('file-too-large', false);
        else if (chunkEntry.written > MAX_PARALLEL_CHUNK_BYTES) failChunk('chunk-too-large', true);
        else if (maxUp > 0 && reqOffset + chunkEntry.written > maxUp) failChunk('too-large', false);
        else if (s.maxFileBytes > 0 && reqOffset + chunkEntry.written > s.maxFileBytes) failChunk('file-too-large', false);
      });
      ws.on('finish', () => { writeFinished = true; });
      ws.on('close', () => {
        if (chunkFailed || !writeFinished) return;
        pState.activeChunks.delete(chunkEntry);
        if (pState.aborted) {
          if (pState.activeChunks.size === 0 && typeof pState.onAllClosed === 'function') {
            const cb = pState.onAllClosed; pState.onAllClosed = null; cb();
          }
          if (!res.headersSent) res.status(403).json({ error:'stopped' });
          return;
        }
        if (chunkEntry.written > 0) {
          pState.ranges = mergeByteRanges(pState.ranges, reqOffset, reqOffset + chunkEntry.written, total);
        }
        syncTransferBytes();
        if (pState.finalizing) {
          if (pState.activeChunks.size === 0 && typeof pState.pendingFinalize === 'function') {
            const fin = pState.pendingFinalize; pState.pendingFinalize = null; fin();
          }
          if (!res.headersSent) res.status(202).json({ ok:true, pending:true, finalizing:true, offset:total });
          return;
        }
        if (byteRangesComplete(pState.ranges, total)) {
          pState.finalizing = true;
          if (pState.activeChunks.size === 0) {
            runParallelFinalize();
          } else {
            pState.pendingFinalize = () => runParallelFinalize();
          }
          return;
        }
        scheduleRangesSidecarWrite(pState, part);
        if (pState.activeChunks.size === 0) d.uploadsInFlight.delete(uploadId);
        if (!res.headersSent) {
          res.json({
            ok:true, complete:false, parallel:true,
            offset:byteRangesContiguousOffset(pState.ranges, total),
            receivedBytes:byteRangesTotal(pState.ranges, total),
            ranges:pState.ranges,
          });
        }
      });
      req.pipe(ws);
      return;
    }

    let offset = 0;
    try { offset = id ? (await fs.promises.stat(part)).size : 0; } catch (_) {}
    const requestedOffset = Math.max(0, Number(req.query.offset) || 0);
    if (id) {
      const existingParallel = parallelUploads.get(uploadId) || (await readRangesSidecar(part));
      if (existingParallel && Array.isArray(existingParallel.ranges)) {
        const contiguous = byteRangesContiguousOffset(existingParallel.ranges, total);
        if (existingParallel.ranges.length > 1 || (existingParallel.ranges.length === 1 && existingParallel.ranges[0][0] !== 0)) {
          req.resume();
          return res.status(409).json({ error:'parallel-resume-required', offset:contiguous, ranges:existingParallel.ranges });
        }
      }
    }
    if (offset > total) { removeRangesSidecar(part); try { await fs.promises.unlink(part); } catch (_) {} req.resume(); return res.status(409).json({ error:'upload-size-mismatch', offset:0 }); }
    if (id && requestedOffset !== offset) { req.resume(); return res.status(409).json({ error:'offset-mismatch', offset }); }
    if (uploadId && d.uploadsInFlight.has(uploadId)) { req.resume(); return res.status(409).json({ error:'upload-busy', offset }); }

    let transfer = uploadId ? d.uploadTransfers.get(uploadId) : null;
    if (transfer && (String(transfer.name || '') !== relForCheck || Number(transfer.expectedBytes || 0) !== total)) {
      req.resume(); return res.status(409).json({ error:'upload-id-conflict', offset });
    }
    if (uploadId) d.uploadsInFlight.add(uploadId);
    if (!transfer) {
      transfer = d.startTransfer(req, { shareId:s.id, name:relForCheck, type:s.type, direction:'up' }, total);
      transfer.notify = true; transfer.uploadId = uploadId;
      if (uploadId) d.uploadTransfers.set(uploadId, transfer);
    }
    transfer.lastActivity = Date.now(); transfer.bytes = offset;
    if (offset > 0) { transfer.resumed = true; transfer.resumeOffset = Math.max(Number(transfer.resumeOffset) || 0, offset); }

    let failed = false, written = offset, reqEnded = false, writeFinished = false;
    const ws = fs.createWriteStream(part, { flags:offset ? 'a' : 'w', mode:0o600, highWaterMark:1024 * 1024 });
    const releaseInFlight = () => { if (uploadId) d.uploadsInFlight.delete(uploadId); };
    const discardPart = () => {
      const removeNow = () => {
        removeRangesSidecar(part);
        try { fs.rmSync(part, { force:true }); }
        catch (_) { try { fs.unlink(part, () => {}); } catch (_) {} }
      };
      // On Windows an open WriteStream keeps the staging file locked.  If the
      // descriptor is already closed, remove synchronously so an upload-cancel
      // response (and tests/cleanup immediately following it) cannot race the
      // asynchronous unlink.  Otherwise defer removal until close.
      if (ws.closed) removeNow();
      else ws.once('close', removeNow);
    };
    const fail = (code, keep = !!id) => {
      if (failed) return; failed = true;
      if (ws.closed) releaseInFlight();
      else ws.once('close', releaseInFlight);
      if (!keep) discardPart();
      try { req.unpipe(ws); ws.destroy(); if (!req.destroyed) req.resume(); } catch (_) {}
      if (!keep) {
        if (uploadId) d.uploadTransfers.delete(uploadId);
        d.endTransfer(transfer, false, code);
      }
      if (!res.headersSent) res.status(code === 'aborted' ? 499 : d.inboxRejectStatus(code)).json({ error:code, offset:written });
    };
    transfer.abort = () => {
      if (uploadId && d.stoppedUploads) d.stoppedUploads.set(uploadId, Date.now() + 3600 * 1000);
      if (!failed) return fail('stopped', false);
      if (uploadId) { d.uploadsInFlight.delete(uploadId); d.uploadTransfers.delete(uploadId); }
      discardPart();
      d.endTransfer(transfer, false, 'stopped');
    };
    req.on('end', () => {
      reqEnded = true;
      if (typeof req.setTimeout === 'function') req.setTimeout(0);
    });
    req.on('close', () => { if (!reqEnded && !failed) fail('aborted', true); });
    req.on('aborted', () => { if (!reqEnded) fail('aborted', true); });
    req.on('error', () => { if (!reqEnded) fail('aborted', true); });
    ws.on('error', () => fail('write-error', true));
    const maxUp = d.effMaxUpload();
    req.on('data', (chunk) => {
      if (failed) return;
      written += chunk.length; transfer.bytes += chunk.length; transfer.lastActivity = Date.now();
      if (written > total) fail('file-too-large', false);
      else if (maxUp > 0 && written > maxUp) fail('too-large', false);
      else if (s.maxFileBytes > 0 && written > s.maxFileBytes) fail('file-too-large', false);
    });
    ws.on('finish', () => { writeFinished = true; });
    ws.on('close', () => {
      if (failed || !writeFinished) return;
      // Finalize only after the local writer has released its descriptor. This
      // avoids Windows EPERM races when an incomplete resumable upload is then
      // cancelled, retargeted, or cleaned up immediately by the caller.
      if (written < total) {
        if (uploadId) d.uploadsInFlight.delete(uploadId);
        if (!res.headersSent) { res._dxChunkIncomplete = true; res.status(409).json({ error:'incomplete', offset:written }); }
        return;
      }
      void finalize(req, res, s, { uploadId, parsed, relForCheck, senderName, senderSegs, clientSha256, total }, part, transfer).catch(async (error) => {
        if (uploadId) {
          d.uploadsInFlight.delete(uploadId);
          d.uploadTransfers.delete(uploadId);
          if (res.headersSent) finalizingUploads.set(uploadId, { state:'error', error:'write-error', status:503, offset:written, finishedAt:Date.now() });
          else finalizingUploads.delete(uploadId);
        }
        d.endTransfer(transfer, false, 'write-error');
        if (!uploadId) { try { await fs.promises.unlink(part); } catch (_) {} }
        if (!res.headersSent) res.status(503).json({ error:'write-error', offset:written });
      });
    });
    req.pipe(ws);
  };
}

module.exports={createWebStorageWritableTools,createWebStorageUploadHandler,connectorStatus};
