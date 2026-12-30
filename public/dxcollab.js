'use strict';
// Direct-Xfer — collaboration link client (two-way shared folder).
// Lists the folder's current contents (live-refreshed), lets the visitor download,
// upload (chunked + resumable, same protocol as reception links) and — when the
// link allows it — delete items. Self-contained, no third party.
(function () {
  var cfg = window.DX_COLLAB || {};
  var token = cfg.token || '';
  var S = cfg.strings || {};
  var MAX_CHUNK_SIZE = 8 * 1024 * 1024;
  var MIN_CHUNK_SIZE = 256 * 1024;
  var MAX_RETRIES = 10;
  var CHUNK_TIMEOUT_MS = 180000;
  var POLL_MS = 5000;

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
  var queue = [];        // pending upload items
  var pollTimer = null;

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

  // --- uploads (chunked + resumable) ---
  function genId() {
    return (Date.now().toString(36) + Math.random().toString(36).slice(2, 10));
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
      if (!r.ok) return { ok: false, offset: null, complete: false, finalizing: false, failed: false, error: '' };
      return r.json().then(function (j) {
        return {
          ok: true,
          offset: Math.max(0, Number(j && j.offset) || 0),
          complete: !!(j && j.complete),
          finalizing: !!(j && j.finalizing),
          failed: !!(j && j.failed),
          error: (j && j.error) || '',
        };
      });
    }).catch(function () { return { ok: false, offset: null, complete: false, finalizing: false, failed: false, error: '' }; });
  }

  // Uploads one file as a sequence of chunks; resumes from the server's offset on
  // a 409, shrinks chunks on proxy 413, and retries transient/429/5xx errors with
  // backoff. Resolves true on success.
  function uploadOne(item) {
    var file = item.file, relPath = item.relPath, size = file.size;
    var id = genId();
    var ui = addRow(relPath, size);
    var retries = 0;
    var chunkSize = MAX_CHUNK_SIZE;

    function attempt(offset) {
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
            if (off != null && off > offset) return resolve({ next: off });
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
      });
    }

    function markDone() {
      ui.fill.style.width = '100%';
      ui.status.textContent = S.uploaded || 'Uploaded';
      ui.status.className = 'upstatus ok';
      return true;
    }

    function pollFinalization() {
      ui.fill.style.width = '100%';
      ui.speed.textContent = '';
      ui.status.textContent = S.finalizing || 'Finalizing…';
      var startedAt = Date.now(), missCount = 0;
      function tick() {
        return new Promise(function (res) { setTimeout(res, 2000); }).then(function () {
          return fetchUploadStatus(id).then(function (st) {
            if (!st.ok) {
              missCount++;
              if (missCount > 30 || Date.now() - startedAt > 30 * 60 * 1000) {
                ui.status.textContent = S.uploadFail || 'Upload failed';
                ui.status.className = 'upstatus err';
                return false;
              }
              return tick();
            }
            missCount = 0;
            if (st.complete) return markDone();
            if (st.finalizing) {
              if (Date.now() - startedAt > 30 * 60 * 1000) {
                ui.status.textContent = S.uploadFail || 'Upload failed';
                ui.status.className = 'upstatus err';
                return false;
              }
              return tick();
            }
            if (st.failed) {
              ui.status.textContent = (S.uploadFail || 'Upload failed') + (st.error ? ' (' + st.error + ')' : '');
              ui.status.className = 'upstatus err';
              return false;
            }
            return step(Math.min(st.offset || 0, size));
          });
        });
      }
      return tick();
    }

    function step(offset) {
      return attempt(offset).then(function (r) {
        if (r.pending) return pollFinalization();
        if (r.done) return markDone();
        if (r.next != null) {
          retries = 0; // progress made → reset consecutive-failure counter
          return step(Math.min(r.next, size));
        }
        if (r.retry) {
          if (r.shrink && chunkSize > MIN_CHUNK_SIZE) {
            chunkSize = Math.max(MIN_CHUNK_SIZE, Math.floor(chunkSize / 2));
          }
          if (++retries > MAX_RETRIES) {
            ui.status.textContent = S.uploadFail || 'Upload failed';
            ui.status.className = 'upstatus err';
            return false;
          }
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
        ui.status.textContent = (S.uploadFail || 'Upload failed') + (r.code ? ' (' + r.code + ')' : '');
        ui.status.className = 'upstatus err';
        return false;
      });
    }
    return step(0);
  }

  function runQueue() {
    if (!queue.length) {
      uploading = false;
      if (newFolderBtn) newFolderBtn.disabled = false;
      loadList();
      return;
    }
    uploading = true;
    if (newFolderBtn) newFolderBtn.disabled = true;
    var item = queue.shift();
    uploadOne(item).then(function () { runQueue(); });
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
    if (arr.length && !uploading) runQueue();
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
