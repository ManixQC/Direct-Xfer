'use strict';
// Decrypt page for an end-to-end-encrypted download share. Fetches the ciphertext
// blob and decrypts it entirely in the browser (window.DX_ENC carries the config).
(function () {
  var cfg = window.DX_ENC;
  var C = window.DXCrypto;
  if (!cfg || !C || !C.available) return;
  var S = cfg.strings || {};
  var btn = document.getElementById('enc-go');
  var statusEl = document.getElementById('enc-status');
  var barWrap = document.getElementById('enc-barwrap');
  var bar = document.getElementById('enc-bar');
  var passEl = document.getElementById('enc-pass');
  if (!btn) return;

  function say(msg) { if (statusEl) statusEl.textContent = msg || ''; }
  function setBar(f) { if (barWrap) { barWrap.style.display = 'block'; bar.style.width = Math.round(f * 100) + '%'; } }
  function linkKey() { var m = /[#&]k=([A-Za-z0-9\-_]+)/.exec(location.hash || ''); return m ? m[1] : ''; }

  // getKey(mode, salt) -> Promise<CryptoKey>. Passphrase never touches the network;
  // the key-in-link lives only in the URL fragment (also never sent to the server).
  function getKey(mode, salt) {
    if (mode === 'pass') {
      var p = passEl ? passEl.value : '';
      if (!p) return Promise.reject(new Error('nopass'));
      return C.deriveKey(p, salt);
    }
    var k = linkKey();
    if (!k) return Promise.reject(new Error('nokey'));
    return C.importRawKey(C.b64urlDecode(k));
  }

  function saveBlob(blob, name) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = name || 'download';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 5 * 60 * 1000);
  }

  function reloadForChallenge() {
    try {
      var key = 'dxpow-enc-reload:' + cfg.token;
      var last = Number(sessionStorage.getItem(key) || 0);
      if (Date.now() - last > 15000) {
        sessionStorage.setItem(key, String(Date.now()));
        location.reload();
        return true;
      }
    } catch (_) {}
    return false;
  }

  function parseRetryAfterMs(headerVal) {
    if (!headerVal) return 0;
    var trimmed = String(headerVal).trim();
    if (/^\d+$/.test(trimmed)) return Math.min(60000, Math.max(500, parseInt(trimmed, 10) * 1000));
    var dt = Date.parse(trimmed);
    if (isFinite(dt)) return Math.min(60000, Math.max(500, dt - Date.now()));
    return 0;
  }
  function isRetryableStatus(status) {
    return status === 408 || status === 425 || status === 429 || (status >= 500 && status <= 599);
  }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function fmtSpeed(bps) {
    if (!isFinite(bps) || bps <= 0) return '';
    var u = ['B/s', 'KB/s', 'MB/s', 'GB/s'], i = 0;
    while (bps >= 1024 && i < u.length - 1) { bps /= 1024; i++; }
    return bps.toFixed(i ? 1 : 0) + ' ' + u[i];
  }
  function decryptViaRanges(encUrl, totalSize, validator, writableStream) {
    var resumeId = 'enc-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
    var isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test((navigator && navigator.userAgent) || '');
    var prefetch = (isMobile || (navigator && navigator.deviceMemory && navigator.deviceMemory <= 2)) ? 2 : 4;
    var startedAt = Date.now();
    function readSlice(start, end) {
      var attempt = 0;
      function tryFetch() {
        var headers = {
          'X-Direct-Xfer-Client': 'dxdecrypt',
          'X-Direct-Xfer-Resume-Id': resumeId,
          'Range': 'bytes=' + start + '-' + (end - 1),
        };
        if (validator) headers['If-Range'] = validator;
        return fetch(encUrl, { credentials: 'same-origin', headers: headers })
          .then(function (r) {
            var ct = String((r.headers && r.headers.get('content-type')) || '').toLowerCase();
            if (r.status === 428 || (r.ok && ct.indexOf('text/html') >= 0)) {
              var powErr = new Error('pow-required'); powErr.code = 'pow-required'; throw powErr;
            }
            if (r.status === 206 || (r.status === 200 && start === 0 && end >= totalSize)) {
              return r.arrayBuffer();
            }
            if (isRetryableStatus(r.status) && attempt < 6) {
              var wait = Math.max(Math.min(30000, 800 * Math.pow(1.7, attempt)), parseRetryAfterMs(r.headers && r.headers.get('Retry-After')));
              attempt++;
              return sleep(wait).then(tryFetch);
            }
            var httpErr = new Error('http-' + r.status);
            httpErr.code = 'http-error'; httpErr.status = r.status;
            throw httpErr;
          }, function (err) {
            if (err && (err.code === 'pow-required' || err.code === 'http-error')) throw err;
            if (attempt < 6) {
              var wait = Math.min(30000, 800 * Math.pow(1.7, attempt));
              attempt++;
              return sleep(wait).then(tryFetch);
            }
            var netErr = new Error('network-error'); netErr.code = 'network-error';
            throw netErr;
          });
      }
      return tryFetch();
    }
    var opts = {
      windowSize: 8 * 1024 * 1024,
      prefetch: prefetch,
    };
    if (writableStream) {
      opts.onChunk = function (u8) { return writableStream.write(u8); };
    }
    return C.decryptRange(readSlice, totalSize, getKey, function (f) {
      var elapsed = (Date.now() - startedAt) / 1000;
      var sp = elapsed >= 0.4 ? fmtSpeed((f * totalSize) / elapsed) : '';
      say((S.working || 'Decrypting…') + (sp ? ' · ' + Math.round(f * 100) + '% · ↓ ' + sp : ''));
      setBar(f);
    }, opts);
  }

  btn.addEventListener('click', function () {
    if (cfg.mode !== 'pass' && !linkKey()) { say(S.keyMissing); return; }
    btn.disabled = true;
    say(S.downloading);
    var encUrl = '/s/' + encodeURIComponent(cfg.token) + '/enc';
    var fsaWritable = null;

    // Probe HEAD first so large encrypted files stream via resumable 8 MiB Ranges
    // instead of a single-shot non-resumable fetch that buffers 2x file size.
    var probe = typeof C.decryptRange === 'function'
      ? fetch(encUrl, { method: 'HEAD', credentials: 'same-origin', headers: { 'X-Direct-Xfer-Client': 'dxdecrypt' } })
          .then(function (r) {
            if (!r.ok) return null;
            var len = Number(r.headers && r.headers.get('content-length'));
            var ar = String((r.headers && r.headers.get('accept-ranges')) || '').toLowerCase();
            var val = (r.headers && (r.headers.get('etag') || r.headers.get('last-modified'))) || '';
            if (ar === 'bytes' && isFinite(len) && len > 0) return { size: len, validator: val };
            return null;
          }).catch(function () { return null; })
      : Promise.resolve(null);

    probe.then(function (info) {
      if (info && info.size > 0) {
        // On desktop Chromium with large E2EE files (> 64 MiB), offer direct
        // File System Access streaming so plaintext never needs a multi-GB Blob.
        var pickerPromise = (info.size > 64 * 1024 * 1024 && typeof window.showSaveFilePicker === 'function')
          ? window.showSaveFilePicker({ suggestedName: cfg.name || 'download' })
              .then(function (handle) { return handle.createWritable(); })
              .catch(function () { return null; })
          : Promise.resolve(null);
        return pickerPromise.then(function (writable) {
          fsaWritable = writable;
          return decryptViaRanges(encUrl, info.size, info.validator, writable).then(function (res) {
            if (fsaWritable) return fsaWritable.close().then(function () { fsaWritable = null; return res; });
            return res;
          });
        });
      }
      return fetch(encUrl, {
        credentials: 'same-origin',
        headers: { 'X-Direct-Xfer-Client': 'dxdecrypt' },
      })
        .then(function (r) {
          var ct = String((r.headers && r.headers.get('content-type')) || '').toLowerCase();
          if (r.status === 428 || (r.ok && ct.indexOf('text/html') >= 0)) {
            var powErr = new Error('pow-required');
            powErr.code = 'pow-required';
            throw powErr;
          }
          if (!r.ok) {
            var httpErr = new Error('http-' + r.status);
            httpErr.code = 'http-error';
            httpErr.status = r.status;
            throw httpErr;
          }
          return r.blob();
        }, function () {
          var netErr = new Error('network-error');
          netErr.code = 'network-error';
          throw netErr;
        })
        .then(function (blob) { say(S.working); return C.decrypt(blob, getKey, setBar); });
    })
      .then(function (res) {
        if (res && res.blob) saveBlob(res.blob, res.name);
        say(S.ready);
        btn.disabled = false;
      })
      .catch(function (e) {
        if (fsaWritable) { try { fsaWritable.abort(); } catch (_) {} fsaWritable = null; }
        btn.disabled = false;
        if (e && e.message === 'nopass') { say(''); if (passEl) passEl.focus(); return; }
        if (e && e.message === 'nokey') { say(S.keyMissing); return; }
        if (e && e.code === 'pow-required') {
          if (reloadForChallenge()) return;
          say(S.challengeRequired || 'Verification required — please reload the page and try again.');
          return;
        }
        if (e && (e.code === 'http-error' || e.code === 'network-error')) {
          say(S.downloadFailed || ('Download failed' + (e.status ? ' (HTTP ' + e.status + ')' : ' — network error') + '.'));
          return;
        }
        if (e && (e.message === 'truncated-container' || e.message === 'bad-chunk-length')) {
          say(S.downloadFailed || 'Download was incomplete or corrupted — please try again.');
          return;
        }
        say(S.badKey);
      });
  });
})();
