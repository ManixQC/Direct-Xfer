'use strict';
// Direct-Xfer — collaboration link client (two-way shared folder).
// Lists the folder's current contents (live-refreshed), lets the visitor download,
// upload (chunked + resumable, same protocol as reception links) and — when the
// link allows it — delete items. Self-contained, no third party.
(function () {
  var cfg = window.DX_COLLAB || {};
  var token = cfg.token || '';
  var S = cfg.strings || {};
  var MAX_CHUNK_SIZE = 16 * 1024 * 1024;
  var INITIAL_CHUNK_SIZE = 8 * 1024 * 1024;
  var MIN_CHUNK_SIZE = 256 * 1024;
  var MAX_RETRIES = 10;
  var CHUNK_TIMEOUT_MS = 180000;
  var POLL_MS = 5000;
  var FILE_CONCURRENCY = 4;
  var IS_MOBILE = /Android|iPhone|iPad|iPod|Mobile/i.test((navigator && navigator.userAgent) || '');
  var MAX_UPLOAD_STREAMS = (IS_MOBILE || (navigator && navigator.deviceMemory && navigator.deviceMemory <= 2)) ? 3 : 6;
  var LS_PREFIX = 'dxcol:';
  var LS_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
  var LS_MAX_KEYS = 200;

  var listEl = document.getElementById('cl-list');
  var crumbsEl = document.getElementById('cl-crumbs');
  var refreshBtn = document.getElementById('cl-refresh');
  var newFolderBtn = document.getElementById('cl-new-folder');
  var upList = document.getElementById('up-list');
  var drop = document.getElementById('up-drop');
  var input = document.getElementById('up-input');
  var inputDir = document.getElementById('up-input-dir');
  var pickFiles = document.getElementById('up-pick-files');
  var pickDir = document.getElementById('up-pick-dir');
  if (!listEl || !token) return;

  var curSub = '';       // current subfolder (relative to the collab root)
  var uploading = false; // pause live polling while an upload runs
  var activeFileCount = 0;
  var queue = [];        // pending upload items
  var pollTimer = null;

  // Shared connection pool across all concurrent files/chunks in this tab so we
  // saturate high-RTT links (up to 6 HTTP/1.1 connections) without oversubscribing.
  var activeUploadStreams = 0;
  var uploadSlotWaiters = [];
  function acquireUploadSlot() {
    if (activeUploadStreams < MAX_UPLOAD_STREAMS) {
      activeUploadStreams++;
      return Promise.resolve();
    }
    return new Promise(function (resolve) { uploadSlotWaiters.push(resolve); });
  }
  function releaseUploadSlot() {
    if (uploadSlotWaiters.length) {
      var next = uploadSlotWaiters.shift();
      next();
    } else {
      activeUploadStreams = Math.max(0, activeUploadStreams - 1);
    }
  }

  // --- helpers ---
  function el(tag, cls, txt) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  }
  function fmtBytes(n) {
    if (n == null) return '';
    if (n < 1024) return n + ' B';
    var u = ['KB', 'MB', 'GB', 'TB'], i = -1;
    do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
    return n.toFixed(n < 10 ? 1 : 0) + ' ' + u[i];
  }
  function fmtEta(sec) {
    if (!isFinite(sec) || sec < 0) return '';
    sec = Math.round(sec);
    if (sec < 60) return sec + 's';
    var m = Math.floor(sec / 60), s = sec % 60;
    if (m < 60) return m + 'm ' + s + 's';
    return Math.floor(m / 60) + 'h ' + (m % 60) + 'm';
  }
  function enc(p) { return String(p).split('/').map(encodeURIComponent).join('/'); }

  function mergeRanges(ranges, start, end, total) {
    var all = [];
    if (Array.isArray(ranges)) {
      for (var i = 0; i < ranges.length; i++) {
        var r = ranges[i];
        if (!Array.isArray(r) || r.length < 2) continue;
        var a = Math.max(0, Math.min(total, Number(r[0]) || 0));
        var b = Math.max(0, Math.min(total, Number(r[1]) || 0));
        if (b > a) all.push([a, b]);
      }
    }
    if (start != null && end != null) {
      var sa = Math.max(0, Math.min(total, Number(start) || 0));
      var sb = Math.max(0, Math.min(total, Number(end) || 0));
      if (sb > sa) all.push([sa, sb]);
    }
    all.sort(function (x, y) { return x[0] - y[0] || x[1] - y[1]; });
    var out = [];
    for (var j = 0; j < all.length; j++) {
      var last = out[out.length - 1];
      if (last && all[j][0] <= last[1]) last[1] = Math.max(last[1], all[j][1]);
      else out.push([all[j][0], all[j][1]]);
    }
    return out;
  }
  function rangesBytes(ranges, total) {
    var m = mergeRanges(ranges, null, null, total), sum = 0;
    for (var i = 0; i < m.length; i++) sum += (m[i][1] - m[i][0]);
    return sum;
  }
  function missingRanges(ranges, total) {
    var m = mergeRanges(ranges, null, null, total), gaps = [], cursor = 0;
    for (var i = 0; i < m.length; i++) {
      if (m[i][0] > cursor) gaps.push([cursor, m[i][0]]);
      if (m[i][1] > cursor) cursor = m[i][1];
    }
    if (cursor < total) gaps.push([cursor, total]);
    return gaps;
  }

  // --- folder listing (live) ---
  function renderCrumbs() {
    crumbsEl.textContent = '';
    var parts = curSub ? curSub.split('/') : [];
    var home = el('a', 'crumb', S.home || 'Home');
    home.href = '#'; home.addEventListener('click', function (e) { e.preventDefault(); go(''); });
    crumbsEl.appendChild(home);
    var acc = '';
    parts.forEach(function (p, i) {
      acc = acc ? acc + '/' + p : p;
      crumbsEl.appendChild(document.createTextNode(' / '));
      if (i === parts.length - 1) {
        crumbsEl.appendChild(el('span', 'crumb active', p));
      } else {
        var target = acc;
        var a = el('a', 'crumb', p);
        a.href = '#'; a.addEventListener('click', function (e) { e.preventDefault(); go(target); });
        crumbsEl.appendChild(a);
      }
    });
  }

  function render(data) {
    renderCrumbs();
    listEl.textContent = '';
    var entries = (data && data.entries) || [];
    if (curSub) {
      var up = el('div', 'cl-row cl-up');
      up.appendChild(el('span', 'cl-ico', '⬆'));
      var upName = el('a', 'cl-name', S.parent || '..');
      upName.href = '#';
      var parent = curSub.indexOf('/') !== -1 ? curSub.replace(/\/[^/]*$/, '') : '';
      upName.addEventListener('click', function (e) { e.preventDefault(); go(parent); });
      up.appendChild(upName);
      listEl.appendChild(up);
    }
    if (!entries.length) {
      listEl.appendChild(el('div', 'cl-empty muted', S.empty || 'Empty folder'));
      return;
    }
    entries.forEach(function (it) {
      var row = el('div', 'cl-row');
      row.appendChild(el('span', 'cl-ico', it.isDir ? '📁' : '📄'));
      if (it.isDir) {
        var a = el('a', 'cl-name', it.name);
        a.href = '#';
        a.addEventListener('click', function (e) { e.preventDefault(); go(it.rel); });
        row.appendChild(a);
        row.appendChild(el('span', 'cl-size', ''));
      } else {
        row.appendChild(el('span', 'cl-name', it.name));
        row.appendChild(el('span', 'cl-size muted', fmtBytes(it.size)));
        var dl = el('a', 'btn ghost xs', S.download || 'Download');
        dl.href = '/c/' + encodeURIComponent(token) + '/file/' + enc(it.rel);
        dl.setAttribute('download', '');
        dl.setAttribute('rel', 'noopener');
        row.appendChild(dl);
      }
      if (cfg.allowDelete) {
        var del = el('button', 'btn danger xs', S.del || 'Delete');
        del.addEventListener('click', function () { doDelete(it); });
        row.appendChild(del);
      }
      listEl.appendChild(row);
    });
  }

  function loadList() {
    return fetch('/c/' + encodeURIComponent(token) + '/list?sub=' + encodeURIComponent(curSub), { credentials: 'same-origin' })
      .then(function (r) {
        if (r.status === 401) { location.reload(); return null; } // password expired
        if (!r.ok) throw new Error('list');
        return r.json();
      })
      .then(function (data) { if (data) render(data); })
      .catch(function () { /* transient; the next poll retries */ });
  }
  function go(sub) { curSub = sub || ''; loadList(); }

  function startPolling() {
    if (pollTimer) return;
    pollTimer = setInterval(function () { if (!uploading) loadList(); }, POLL_MS);
  }

  // --- delete ---
  function doDelete(it) {
    var msg = (S.delConfirm || 'Delete "{n}"?').split('{n}').join(it.name);
    if (!window.confirm(msg)) return;
    fetch('/c/' + encodeURIComponent(token) + '/delete', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: it.rel }),
    }).then(function (r) {
      if (!r.ok) throw new Error('del');
      loadList();
    }).catch(function () { window.alert(S.delFail || 'Delete failed'); });
  }

  function folderErrorText(code) {
    if (code === 'invalid-folder') return S.folderInvalid || S.folderFail || 'Invalid folder name.';
    if (code === 'folder-exists') return S.folderExists || S.folderFail || 'Folder already exists.';
    return S.folderFail || 'Could not create the folder.';
  }

  function createFolder() {
    if (uploading) {
      window.alert(S.folderBusy || S.folderFail || 'Wait for the upload to finish.');
      return;
    }
    var name = window.prompt(S.folderPrompt || 'New folder name:');
    if (name == null) return;
    name = String(name).trim();
    if (!name) return;
    if (newFolderBtn) newFolderBtn.disabled = true;
    fetch('/c/' + encodeURIComponent(token) + '/folder', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parent: curSub, name: name }),
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (!r.ok) { var e = new Error('folder'); e.code = data.error || ''; throw e; }
        return data;
      });
    }).then(function (data) {
      go(data.path || (curSub ? curSub + '/' + name : name));
    }).catch(function (e) {
      window.alert(folderErrorText(e && e.code));
    }).then(function () {
      if (newFolderBtn) newFolderBtn.disabled = false;
    });
  }

  // --- uploads (parallel positioned chunks + resumable) ---
  function genId() {
    var alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    var arr = null;
    if (window.crypto && crypto.getRandomValues) { arr = new Uint8Array(24); crypto.getRandomValues(arr); }
    var out = '';
    for (var i = 0; i < 24; i++) out += alpha[(arr ? arr[i] : Math.floor(Math.random() * 256)) & 63];
    return out;
  }
  function parseStoredId(raw) {
    if (!raw) return null;
    var parts = String(raw).split('|');
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(parts[0])) return null;
    var ts = parts.length > 1 ? Number(parts[1]) : 0;
    return { id: parts[0], ts: isFinite(ts) && ts > 0 ? ts : 0 };
  }
  function pruneStoredIds() {
    try {
      var now = Date.now(), kept = [];
      for (var i = localStorage.length - 1; i >= 0; i--) {
        var k = localStorage.key(i);
        if (!k || k.indexOf(LS_PREFIX) !== 0) continue;
        var p = parseStoredId(localStorage.getItem(k));
        if (!p || (p.ts > 0 && now - p.ts > LS_MAX_AGE_MS)) localStorage.removeItem(k);
        else kept.push({ key: k, ts: p.ts });
      }
      if (kept.length > LS_MAX_KEYS) {
        kept.sort(function (a, b) { return a.ts - b.ts; });
        for (var j = 0; j < kept.length - LS_MAX_KEYS; j++) localStorage.removeItem(kept[j].key);
      }
    } catch (_) {}
  }
  pruneStoredIds();
  function uploadIdFor(relPath, file) {
    var key = LS_PREFIX + token + '|' + relPath + '|' + file.size + '|' + (file.lastModified || 0);
    var parsed = null;
    try { parsed = parseStoredId(localStorage.getItem(key)); } catch (_) {}
    var id = parsed && parsed.id;
    var resumeCandidate = !!id;
    if (!id) id = genId();
    try { localStorage.setItem(key, id + '|' + Date.now()); } catch (_) {}
    return { id: id, key: key, resumeCandidate: resumeCandidate };
  }
  function clearStoredId(key) {
    try { if (key) localStorage.removeItem(key); } catch (_) {}
  }

  function addRow(name, size) {
    var row = el('div', 'uprow');
    var main = el('div', 'upmain');
    var top = el('div', 'uptop');
    var status = el('span', 'upstatus', '0%');
    top.appendChild(el('span', 'upname', name));
    top.appendChild(status);
    var bar = el('div', 'upbar');
    var fill = document.createElement('i');
    bar.appendChild(fill);
    var meta = el('div', 'upmeta');
    var speed = el('span', 'upspeed');
    meta.appendChild(el('span', 'upsize', fmtBytes(size)));
    meta.appendChild(speed);
    main.appendChild(top); main.appendChild(bar); main.appendChild(meta);
    row.appendChild(el('span', 'upicon', name.indexOf('/') !== -1 ? '🗂️' : '📄'));
    row.appendChild(main);
    upList.appendChild(row);
    return { row: row, fill: fill, status: status, speed: speed };
  }

  function parseRetryAfterMs(headerVal, bodyRetryAfter) {
    var sec = Number(bodyRetryAfter);
    if (isFinite(sec) && sec > 0) return Math.min(60000, Math.max(500, Math.round(sec * 1000)));
    if (!headerVal) return 0;
    var trimmed = String(headerVal).trim();
    if (/^\d+$/.test(trimmed)) return Math.min(60000, Math.max(500, parseInt(trimmed, 10) * 1000));
    var dt = Date.parse(trimmed);
    if (isFinite(dt)) return Math.min(60000, Math.max(500, dt - Date.now()));
    return 0;
  }
  function backoffDelayMs(attemptNum, retryAfterMs) {
    var base = Math.min(30000, 800 * Math.pow(1.7, Math.max(0, attemptNum)));
    var jittered = Math.round(base * (0.8 + Math.random() * 0.4));
    return Math.min(60000, Math.max(jittered, retryAfterMs || 0));
  }
  function waitOnline(maxWaitMs) {
    if (typeof navigator === 'undefined' || navigator.onLine !== false) return Promise.resolve();
    return new Promise(function (resolve) {
      var done = false;
      function finish() {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (typeof window !== 'undefined' && window.removeEventListener) window.removeEventListener('online', finish);
        resolve();
      }
      var timer = setTimeout(finish, maxWaitMs || 60000);
      if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('online', finish);
    });
  }
  function isRetryableStatus(status) {
    return status === 408 || status === 425 || status === 429 || (status >= 500 && status <= 599);
  }
  function isFatalCode(code, status) {
    if (code === 'ext-blocked' || code === 'ext-not-allowed' || code === 'file-too-large' ||
      code === 'too-large' || code === 'quota-full' || code === 'storage-cap' || code === 'max-files' ||
      code === 'infected' || code === 'content-blocked' || code === 'sender-required' ||
      code === 'hash-mismatch' || code === 'hash-failed' || code === 'duplicate' ||
      code === 'access-denied' || code === 'upload-id-conflict' || code === 'security-link-suspended' ||
      code === 'l3-independent-auth-required' || code === 'revoked' || code === 'locked' || code === 'stopped') {
      return true;
    }
    return status === 401 || status === 403;
  }
  function fetchUploadStatus(id) {
    return fetch('/c/' + encodeURIComponent(token) + '/upload-status?id=' + encodeURIComponent(id), {
      credentials: 'same-origin', cache: 'no-store',
    }).then(function (r) {
      if (!r.ok) return { ok: false, offset: null, receivedBytes: 0, ranges: null, parallelUpload: false, complete: false, finalizing: false, failed: false, error: '' };
      return r.json().then(function (j) {
        var off = Math.max(0, Number(j && j.offset) || 0);
        return {
          ok: true,
          offset: off,
          receivedBytes: Math.max(off, Number(j && j.receivedBytes) || 0),
          ranges: Array.isArray(j && j.ranges) ? j.ranges : (off > 0 ? [[0, off]] : []),
          parallelUpload: !!(j && j.parallelUpload),
          complete: !!(j && j.complete),
          finalizing: !!(j && j.finalizing),
          failed: !!(j && j.failed),
          error: (j && j.error) || '',
        };
      });
    }).catch(function () { return { ok: false, offset: null, receivedBytes: 0, ranges: null, parallelUpload: false, complete: false, finalizing: false, failed: false, error: '' }; });
  }

  // Uploads one file using parallel positioned chunks (?parallel=1) when supported
  // and beneficial (size > INITIAL_CHUNK_SIZE), falling back to sequential chunks
  // automatically if needed. Resumes from server ranges/offset, adapts chunk size
  // up to 16 MiB on fast links or down on proxy 413, and retries transient errors.
  function uploadOne(item) {
    var file = item.file, relPath = item.relPath, size = file.size;
    var idInfo = uploadIdFor(relPath, file);
    var id = idInfo.id;
    var ui = addRow(relPath, size);
    var retries = 0;
    var chunkSize = INITIAL_CHUNK_SIZE;
    var chunkCeil = MAX_CHUNK_SIZE;

    function markDone() {
      ui.fill.style.width = '100%';
      ui.speed.textContent = '';
      ui.status.textContent = S.uploaded || 'Uploaded';
      ui.status.className = 'upstatus ok';
      return true;
    }
    function markFail(code) {
      if (isFatalCode(code, 0)) clearStoredId(idInfo.key);
      ui.speed.textContent = '';
      ui.status.textContent = (S.uploadFail || 'Upload failed') + (code ? ' (' + code + ')' : '');
      ui.status.className = 'upstatus err';
      return false;
    }

    function pollFinalization(resumeFn) {
      ui.fill.style.width = '100%';
      ui.speed.textContent = '';
      ui.status.textContent = S.finalizing || 'Finalizing…';
      var startedAt = Date.now(), missCount = 0;
      function tick() {
        return new Promise(function (res) { setTimeout(res, 2000); }).then(function () {
          return fetchUploadStatus(id).then(function (st) {
            if (!st.ok) {
              missCount++;
              if (missCount > 30 || Date.now() - startedAt > 30 * 60 * 1000) return markFail('');
              return tick();
            }
            missCount = 0;
            if (st.complete) return markDone();
            if (st.finalizing) {
              if (Date.now() - startedAt > 30 * 60 * 1000) return markFail('');
              return tick();
            }
            if (st.failed) return markFail(st.error || '');
            return resumeFn(st);
          });
        });
      }
      return tick();
    }

    function runSequential(startOffset) {
      function attempt(offset) {
        return acquireUploadSlot().then(function () {
          return new Promise(function (resolve) {
            var end = Math.min(size, offset + chunkSize);
            var start = Date.now();
            var xhr = new XMLHttpRequest();
            var qs = '?path=' + encodeURIComponent(relPath) + '&id=' + encodeURIComponent(id) +
              '&size=' + size + '&offset=' + offset;
            xhr.open('POST', '/c/' + encodeURIComponent(token) + '/upload' + qs);
            xhr.timeout = CHUNK_TIMEOUT_MS;
            xhr.upload.onprogress = function (e) {
              if (!e.lengthComputable) return;
              var sent = offset + e.loaded;
              var p = size > 0 ? Math.round((sent / size) * 100) : 100;
              ui.fill.style.width = p + '%';
              ui.status.textContent = p + '%';
              var elapsed = (Date.now() - start) / 1000;
              if (elapsed > 0.4) {
                var sp = e.loaded / elapsed;
                ui.speed.textContent = '↑ ' + fmtBytes(sp) + '/s' + (sp > 0 && sent < size ? ' · ' + fmtEta((size - sent) / sp) : '');
              }
            };
            xhr.onload = function () {
              if (xhr.status >= 200 && xhr.status < 300) {
                if (xhr.status === 202) {
                  var pendingBody = null; try { pendingBody = JSON.parse(xhr.responseText); } catch (_) {}
                  if (pendingBody && (pendingBody.pending || pendingBody.finalizing)) return resolve({ pending: true });
                }
                return resolve({ done: true });
              }
              var off = null, code = '', bodyRetryAfter = null;
              try {
                var j = JSON.parse(xhr.responseText) || {};
                code = j.error || '';
                if (j.offset != null) off = Number(j.offset);
                if (j.retryAfter != null) bodyRetryAfter = j.retryAfter;
              } catch (_) {}
              var retryAfterMs = parseRetryAfterMs(xhr.getResponseHeader && xhr.getResponseHeader('Retry-After'), bodyRetryAfter);
              if (xhr.status === 409) {
                if (isFatalCode(code, 409)) return resolve({ fatal: true, code: code });
                if (off != null && off > offset) return resolve({ next: off, elapsedMs: Date.now() - start });
                return resolve({ retry: true, offset: off, retryAfterMs: retryAfterMs });
              }
              if (xhr.status === 413) {
                if (code === 'file-too-large' || code === 'too-large') return resolve({ fatal: true, code: code });
                if (chunkSize > MIN_CHUNK_SIZE) return resolve({ retry: true, offset: null, shrink: true, retryAfterMs: retryAfterMs });
                return resolve({ fatal: true, code: code || 'payload-too-large' });
              }
              if (isFatalCode(code, xhr.status)) return resolve({ fatal: true, code: code || ('http-' + xhr.status) });
              if (isRetryableStatus(xhr.status)) {
                return resolve({ retry: true, offset: null, shrink: xhr.status >= 500, retryAfterMs: retryAfterMs });
              }
              return resolve({ fatal: true, code: code || ('http-' + xhr.status) });
            };
            xhr.onerror = function () { resolve({ retry: true, offset: null, shrink: false }); };
            xhr.ontimeout = function () { resolve({ retry: true, offset: null, shrink: true }); };
            xhr.send(file.slice(offset, end));
          }).then(function (r) { releaseUploadSlot(); return r; }, function (err) { releaseUploadSlot(); throw err; });
        });
      }

      function step(offset) {
        return attempt(offset).then(function (r) {
          if (r.pending) return pollFinalization(function (st) { return step(Math.min(st.offset || 0, size)); });
          if (r.done) return markDone();
          if (r.next != null) {
            retries = 0; // progress made → reset consecutive-failure counter
            if (r.elapsedMs < 2500 && chunkSize < chunkCeil) {
              chunkSize = Math.min(chunkCeil, chunkSize * 2);
            }
            return step(Math.min(r.next, size));
          }
          if (r.retry) {
            if (r.shrink && chunkSize > MIN_CHUNK_SIZE) {
              chunkSize = Math.max(MIN_CHUNK_SIZE, Math.floor(chunkSize / 2));
              chunkCeil = chunkSize;
            }
            if (++retries > MAX_RETRIES) return markFail('');
            var waitMs = backoffDelayMs(retries - 1, r.retryAfterMs);
            ui.speed.textContent = '';
            ui.status.textContent = S.resuming || 'Resuming…';
            return waitOnline(60000)
              .then(function () { return new Promise(function (res) { setTimeout(res, waitMs); }); })
              .then(function () {
                if (r.offset != null && r.offset < size) {
                  return { ok: true, offset: Math.max(0, r.offset), complete: false };
                }
                return fetchUploadStatus(id);
              })
              .then(function (st) {
                if (st.ok && st.complete) return markDone();
                var nextOff = st.ok && st.offset != null ? Math.max(0, Math.min(st.offset, size)) : offset;
                return step(nextOff);
              });
          }
          return markFail(r.code || '');
        });
      }
      return step(startOffset);
    }

    function runParallel(initialRanges) {
      var completedRanges = mergeRanges(initialRanges, null, null, size);
      var completedBytes = rangesBytes(completedRanges, size);
      var inFlightLoaded = Object.create(null);
      var activeXhrs = new Set();
      var samples = [{ t: Date.now(), b: completedBytes }];
      var lastUiAt = 0;
      var stopReason = null;
      var pendingRanges = missingRanges(completedRanges, size);
      var retryQueue = [];
      var rangeIdx = 0;
      var nextCursor = pendingRanges.length ? pendingRanges[0][0] : size;

      function abortAllActive() {
        activeXhrs.forEach(function (x) { try { x.abort(); } catch (_) {} });
        activeXhrs.clear();
      }
      function totalSent() {
        var extra = 0;
        for (var k in inFlightLoaded) extra += inFlightLoaded[k];
        return Math.min(size, completedBytes + extra);
      }
      function updateUi(force) {
        var now = Date.now();
        if (!force && now - lastUiAt < 180) return;
        lastUiAt = now;
        var sent = totalSent();
        var p = size > 0 ? Math.min(100, Math.round((sent / size) * 100)) : 100;
        ui.fill.style.width = p + '%';
        ui.status.textContent = p + '%';
        samples.push({ t: now, b: sent });
        while (samples.length > 2 && now - samples[0].t > 3500) samples.shift();
        var oldest = samples[0];
        var dt = (now - oldest.t) / 1000;
        if (dt >= 0.4 && sent > oldest.b) {
          var sp = (sent - oldest.b) / dt;
          ui.speed.textContent = '↑ ' + fmtBytes(sp) + '/s' + (sp > 0 && sent < size ? ' · ' + fmtEta((size - sent) / sp) : '');
        }
      }

      function nextSlice() {
        if (retryQueue.length) return retryQueue.shift();
        while (rangeIdx < pendingRanges.length) {
          var r = pendingRanges[rangeIdx];
          if (nextCursor < r[0]) nextCursor = r[0];
          if (nextCursor >= r[1]) {
            rangeIdx++;
            if (rangeIdx < pendingRanges.length) nextCursor = pendingRanges[rangeIdx][0];
            continue;
          }
          var start = nextCursor;
          var end = Math.min(r[1], start + chunkSize);
          nextCursor = end;
          return { start: start, end: end, attempts: 0 };
        }
        return null;
      }

      function sendChunk(slice) {
        return new Promise(function (resolve) {
          var key = slice.start + ':' + slice.end;
          var startedAt = Date.now();
          var xhr = new XMLHttpRequest();
          activeXhrs.add(xhr);
          var cleanup = function () {
            delete inFlightLoaded[key];
            activeXhrs.delete(xhr);
          };
          var qs = '?path=' + encodeURIComponent(relPath) + '&id=' + encodeURIComponent(id) +
            '&size=' + size + '&offset=' + slice.start + '&parallel=1';
          xhr.open('POST', '/c/' + encodeURIComponent(token) + '/upload' + qs);
          xhr.timeout = CHUNK_TIMEOUT_MS;
          xhr.upload.onprogress = function (e) {
            if (!e.lengthComputable || stopReason) return;
            inFlightLoaded[key] = e.loaded;
            updateUi(false);
          };
          xhr.onabort = function () { cleanup(); resolve({ aborted: true }); };
          xhr.onload = function () {
            cleanup();
            if (xhr.status >= 200 && xhr.status < 300) {
              var body = null; try { body = JSON.parse(xhr.responseText); } catch (_) {}
              if (xhr.status === 202 && body && (body.pending || body.finalizing)) {
                return resolve({ pending: true });
              }
              if (body && body.complete === false && body.parallel) {
                return resolve({ chunkOk: true, elapsedMs: Date.now() - startedAt, ranges: body.ranges });
              }
              return resolve({ done: true });
            }
            var code = '', bodyRetryAfter = null;
            try {
              var j = JSON.parse(xhr.responseText) || {};
              code = j.error || '';
              if (j.retryAfter != null) bodyRetryAfter = j.retryAfter;
            } catch (_) {}
            var retryAfterMs = parseRetryAfterMs(xhr.getResponseHeader && xhr.getResponseHeader('Retry-After'), bodyRetryAfter);
            if (xhr.status === 409 && code === 'offset-mismatch') {
              return resolve({ fallbackSequential: true });
            }
            if (xhr.status === 409) {
              if (isFatalCode(code, 409)) return resolve({ fatal: true, code: code });
              return resolve({ retry: true, retryAfterMs: Math.max(retryAfterMs, 400) });
            }
            if (xhr.status === 413) {
              if (code === 'file-too-large' || code === 'too-large') return resolve({ fatal: true, code: code });
              if (chunkSize > MIN_CHUNK_SIZE) return resolve({ retry: true, shrink: true, retryAfterMs: retryAfterMs });
              return resolve({ fatal: true, code: code || 'payload-too-large' });
            }
            if (isFatalCode(code, xhr.status)) return resolve({ fatal: true, code: code || ('http-' + xhr.status) });
            if (isRetryableStatus(xhr.status)) {
              return resolve({ retry: true, shrink: xhr.status >= 500, retryAfterMs: retryAfterMs });
            }
            return resolve({ fatal: true, code: code || ('http-' + xhr.status) });
          };
          xhr.onerror = function () { cleanup(); resolve({ retry: true, shrink: false }); };
          xhr.ontimeout = function () { cleanup(); resolve({ retry: true, shrink: true }); };
          xhr.send(file.slice(slice.start, slice.end));
        });
      }

      var workerCount = Math.min(MAX_UPLOAD_STREAMS, Math.max(2, Math.ceil(Math.max(1, size - completedBytes) / chunkSize)));
      function worker() {
        if (stopReason) return Promise.resolve();
        var slice = nextSlice();
        if (!slice) return Promise.resolve();
        return acquireUploadSlot().then(function () {
          if (stopReason) { releaseUploadSlot(); return null; }
          return sendChunk(slice).then(function (r) { releaseUploadSlot(); return r; }, function (err) { releaseUploadSlot(); throw err; });
        }).then(function (r) {
          if (!r || r.aborted || stopReason) return;
          if (r.done) { stopReason = { done: true }; return; }
          if (r.pending) { stopReason = { pending: true }; return; }
          if (r.fallbackSequential) { stopReason = { fallbackSequential: true }; abortAllActive(); return; }
          if (r.fatal) { stopReason = { fatal: true, code: r.code }; abortAllActive(); return; }
          if (r.chunkOk) {
            retries = 0;
            completedRanges = Array.isArray(r.ranges)
              ? mergeRanges(r.ranges, slice.start, slice.end, size)
              : mergeRanges(completedRanges, slice.start, slice.end, size);
            completedBytes = rangesBytes(completedRanges, size);
            if (r.elapsedMs < 2500 && chunkSize < chunkCeil) {
              chunkSize = Math.min(chunkCeil, chunkSize * 2);
            }
            updateUi(true);
            return worker();
          }
          if (r.shrink && chunkSize > MIN_CHUNK_SIZE) {
            chunkSize = Math.max(MIN_CHUNK_SIZE, Math.floor(chunkSize / 2));
            chunkCeil = chunkSize;
          }
          slice.attempts++;
          retries++;
          if (slice.attempts > MAX_RETRIES || retries > MAX_RETRIES * 2) {
            stopReason = { fatal: true, code: '' };
            abortAllActive();
            return;
          }
          if (slice.end - slice.start > chunkSize) {
            for (var p = slice.start; p < slice.end; p += chunkSize) {
              retryQueue.push({ start: p, end: Math.min(slice.end, p + chunkSize), attempts: slice.attempts });
            }
          } else {
            retryQueue.push(slice);
          }
          var delay = backoffDelayMs(slice.attempts - 1, r.retryAfterMs);
          return waitOnline(60000)
            .then(function () { return new Promise(function (res) { setTimeout(res, delay); }); })
            .then(worker);
        });
      }

      var workers = [];
      for (var w = 0; w < workerCount; w++) workers.push(worker());
      return Promise.all(workers).then(function () {
        if (stopReason && stopReason.done) return markDone();
        if (stopReason && stopReason.pending) {
          return pollFinalization(function (st) { return runParallel(st.ranges || []); });
        }
        if (stopReason && stopReason.fatal) return markFail(stopReason.code);
        if (stopReason && stopReason.fallbackSequential) {
          return fetchUploadStatus(id).then(function (st) {
            if (st.ok && st.complete) return markDone();
            return runSequential(st.ok && st.offset != null ? Math.min(st.offset, size) : 0);
          });
        }
        return fetchUploadStatus(id).then(function (st) {
          if (st.ok && st.complete) return markDone();
          if (st.ok && st.finalizing) return pollFinalization(function (s2) { return runParallel(s2.ranges || []); });
          var remaining = missingRanges(st.ok && st.ranges ? st.ranges : completedRanges, size);
          if (remaining.length) return runParallel(st.ok && st.ranges ? st.ranges : completedRanges);
          return runSequential(size);
        });
      });
    }

    var startCheck = idInfo.resumeCandidate
      ? fetchUploadStatus(id)
      : Promise.resolve({ ok: true, offset: 0, receivedBytes: 0, ranges: [], parallelUpload: cfg.parallelUpload !== false, complete: false, finalizing: false });

    return startCheck.then(function (st) {
      if (st.ok && st.complete) return markDone();
      if (st.ok && st.finalizing) {
        return pollFinalization(function (s2) {
          return (cfg.parallelUpload !== false && size > INITIAL_CHUNK_SIZE)
            ? runParallel(s2.ranges || [])
            : runSequential(Math.min(s2.offset || 0, size));
        });
      }
      if (cfg.parallelUpload !== false && size > INITIAL_CHUNK_SIZE) {
        return runParallel(st.ok && Array.isArray(st.ranges) ? st.ranges : []);
      }
      var off = st.ok && st.offset != null ? Math.min(st.offset, size) : 0;
      return runSequential(off);
    });
  }

  function runQueue() {
    if (!queue.length && activeFileCount === 0) {
      uploading = false;
      if (newFolderBtn) newFolderBtn.disabled = false;
      loadList();
      return;
    }
    if (!queue.length || activeFileCount >= FILE_CONCURRENCY) return;
    uploading = true;
    if (newFolderBtn) newFolderBtn.disabled = true;
    while (activeFileCount < FILE_CONCURRENCY && queue.length) {
      var item = queue.shift();
      activeFileCount++;
      uploadOne(item).catch(function () {}).then(function () {
        activeFileCount--;
        if (queue.length) {
          runQueue();
        } else if (activeFileCount === 0) {
          uploading = false;
          if (newFolderBtn) newFolderBtn.disabled = false;
          loadList();
        }
      });
    }
  }

  function addEntries(entries) {
    var arr = Array.prototype.slice.call(entries || []);
    // Cap the number of files accepted in one deposit (a single drop or
    // picker selection). The server's maxFiles / quota remain the hard limits.
    var perUpload = Math.max(0, Number(cfg.maxFilesPerUpload) || 0);
    if (perUpload > 0 && arr.length > perUpload) {
      arr = arr.slice(0, perUpload);
      try { window.alert((S.perUploadLimit || 'Max {v} files per upload').replace('{v}', perUpload)); } catch (_) {}
    }
    var base = curSub;
    arr.forEach(function (entry) {
      var localRel = entry.relPath || (entry.file && entry.file.name) || 'file';
      var rel = base ? base + '/' + localRel : localRel;
      queue.push({ file: entry.file, relPath: rel });
    });
    if (arr.length) runQueue();
  }

  function addFiles(fileList, withPaths) {
    var arr = Array.prototype.slice.call(fileList || []);
    addEntries(arr.map(function (f) {
      return { file: f, relPath: withPaths && f.webkitRelativePath ? f.webkitRelativePath : f.name };
    }));
  }

  function walkEntry(entry, prefix, out) {
    return new Promise(function (resolve) {
      if (!entry) return resolve();
      if (entry.isFile) {
        entry.file(function (f) { out.push({ file: f, relPath: prefix + f.name }); resolve(); }, function () { resolve(); });
      } else if (entry.isDirectory) {
        var reader = entry.createReader();
        var all = [];
        (function read() {
          reader.readEntries(function (batch) {
            if (!batch.length) {
              Promise.all(all.map(function (e) { return walkEntry(e, prefix + entry.name + '/', out); })).then(function () { resolve(); });
            } else {
              all = all.concat(Array.prototype.slice.call(batch));
              read();
            }
          }, function () { resolve(); });
        })();
      } else {
        resolve();
      }
    });
  }

  // --- wire up ---
  if (pickFiles && input) pickFiles.addEventListener('click', function () { input.click(); });
  if (pickDir && inputDir) pickDir.addEventListener('click', function () { inputDir.click(); });
  if (input) input.addEventListener('change', function () { addFiles(input.files, false); input.value = ''; });
  if (inputDir) inputDir.addEventListener('change', function () { addFiles(inputDir.files, true); inputDir.value = ''; });
  if (drop) {
    drop.addEventListener('click', function (e) { if (e.target === input) return; input.click(); });
    ['dragenter', 'dragover'].forEach(function (ev) {
      drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('drag'); });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove('drag'); });
    });
    drop.addEventListener('drop', function (e) {
      var dt = e.dataTransfer;
      if (!dt) return;
      var hasEntries = dt.items && dt.items.length && typeof dt.items[0].webkitGetAsEntry === 'function';
      if (hasEntries) {
        var roots = [];
        for (var i = 0; i < dt.items.length; i++) {
          var en = dt.items[i].webkitGetAsEntry && dt.items[i].webkitGetAsEntry();
          if (en) roots.push(en);
        }
        var out = [];
        Promise.all(roots.map(function (r) { return walkEntry(r, '', out); })).then(function () {
          if (out.length) addEntries(out);
          else if (dt.files && dt.files.length) addFiles(dt.files, false);
        });
      } else if (dt.files && dt.files.length) {
        addFiles(dt.files, false);
      }
    });
  }
  if (refreshBtn) refreshBtn.addEventListener('click', function () { loadList(); });
  if (newFolderBtn) newFolderBtn.addEventListener('click', createFolder);

  // Warn before leaving while an upload is running.
  window.addEventListener('beforeunload', function (e) {
    if (uploading) { e.preventDefault(); e.returnValue = ''; }
  });

  loadList();
  startPolling();
})();
