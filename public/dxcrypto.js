'use strict';
// Direct-Xfer — browser-side end-to-end encryption (WebCrypto).
// Nothing here ever runs on the server: files are encrypted/decrypted only in
// the browser, so the server stores and serves opaque ciphertext.
//
// Cipher: AES-GCM 256. Key: a random 256-bit key (carried in the link fragment)
// OR derived from a passphrase via PBKDF2-SHA256. Large files are processed in
// 1 MiB chunks, each with its own random 96-bit IV.
//
// Container "DXE1" (self-describing; the original filename is encrypted too):
//   magic     4   "DXE1"
//   mode      1   0 = key-in-link, 1 = passphrase
//   saltLen   1   0 (key) or 16 (passphrase)
//   salt      saltLen   PBKDF2 salt (passphrase mode only)
//   metaIv    12
//   metaLen   4   big-endian, length of the encrypted metadata
//   metaCt    metaLen   AES-GCM({ name, size, type })
//   then repeated chunks:
//     iv      12
//     len     4   big-endian, ciphertext length (incl. 16-byte GCM tag)
//     ct      len
(function (root) {
  var MAGIC = [0x44, 0x58, 0x45, 0x31]; // "DXE1"
  var CHUNK = 1024 * 1024; // 1 MiB plaintext chunks
  var MAX_CHUNK = 16 * 1024 * 1024; // hard cap on encrypted frame length (anti-DoS / corrupt header guard)
  var COALESCE_BATCH = 16; // coalesce 16 x 1 MiB Blobs into one 16 MiB Blob to reduce WebKit/Firefox handle pressure
  var MAX_META = 65536; // hard cap on the encrypted-metadata length (anti-DoS on a crafted container)
  var PBKDF2_ITERS = 210000;
  var subtle = (root.crypto && root.crypto.subtle) || null;

  function makeAbortError() {
    var err = new Error('aborted');
    err.name = 'AbortError';
    return err;
  }
  function checkAborted(signal) {
    if (signal && signal.aborted) throw makeAbortError();
  }
  function coalescePieces(pieces, force) {
    if (!force && pieces.length < COALESCE_BATCH) return;
    if (pieces.length <= 1) return;
    var merged = new Blob(pieces);
    pieces.length = 0;
    pieces.push(merged);
  }

  function b64urlEncode(bytes) {
    var b = new Uint8Array(bytes), bin = '';
    for (var i = 0; i < b.length; i++) bin += String.fromCharCode(b[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function b64urlDecode(str) {
    str = String(str).replace(/-/g, '+').replace(/_/g, '/');
    while (str.length % 4) str += '=';
    var bin = atob(str), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function u32be(n) {
    var a = new Uint8Array(4);
    a[0] = (n >>> 24) & 255; a[1] = (n >>> 16) & 255; a[2] = (n >>> 8) & 255; a[3] = n & 255;
    return a;
  }
  function readU32be(b, o) { return (b[o] * 16777216) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3]; }
  function randBytes(n) { return root.crypto.getRandomValues(new Uint8Array(n)); }
  function randIv() { return randBytes(12); }
  function randomSalt() { return randBytes(16); }
  function genRawKey() { return randBytes(32); }

  function importRawKey(raw) {
    return subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  }
  function deriveKey(pass, salt) {
    var enc = new TextEncoder();
    return subtle.importKey('raw', enc.encode(String(pass)), { name: 'PBKDF2' }, false, ['deriveKey'])
      .then(function (base) {
        return subtle.deriveKey(
          { name: 'PBKDF2', salt: salt, iterations: PBKDF2_ITERS, hash: 'SHA-256' },
          base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      });
  }
  function encGCM(key, iv, data) { return subtle.encrypt({ name: 'AES-GCM', iv: iv }, key, data); }
  function decGCM(key, iv, data) { return subtle.decrypt({ name: 'AES-GCM', iv: iv }, key, data); }

  // Encrypt a File/Blob -> Blob (DXE1 container).
  // mode: 'key' | 'pass'; opts: { key: CryptoKey, salt: Uint8Array (pass mode), onProgress(fraction), signal: AbortSignal }
  function encryptFile(file, mode, opts) {
    opts = opts || {};
    var key = opts.key;
    var signal = opts.signal || null;
    var onProgress = opts.onProgress || function () {};
    // Passphrase mode MUST have a random salt — falling back to an empty salt would
    // make PBKDF2 rainbow-table-attackable. Auto-generate one when the caller omits it
    // (it's written into the header below and read back on decrypt).
    var salt = mode === 'pass' ? (opts.salt || randomSalt()) : new Uint8Array(0);
    // Coalesce encrypted chunks into periodic multi-MB Blobs so multi-GB files
    // do not create thousands of individual Blob handles in WebKit/Firefox.
    var pieces = [];
    var batch = [];
    var meta = { name: file.name || 'file', size: file.size, type: file.type || '' };
    var metaIv = randIv();

    try { checkAborted(signal); } catch (e) { return Promise.reject(e); }

    return encGCM(key, metaIv, new TextEncoder().encode(JSON.stringify(meta))).then(function (metaCtBuf) {
      checkAborted(signal);
      var metaCt = new Uint8Array(metaCtBuf);
      var header = [
        new Uint8Array(MAGIC),
        new Uint8Array([mode === 'pass' ? 1 : 0]),
        new Uint8Array([salt.length]),
      ];
      if (salt.length) header.push(new Uint8Array(salt));
      header.push(metaIv, u32be(metaCt.length), metaCt);
      pieces.push(new Blob(header));

      var total = file.size, offset = 0;
      function nextChunk() {
        checkAborted(signal);
        if (offset >= total) {
          if (batch.length) { pieces.push(new Blob(batch)); batch.length = 0; }
          onProgress(1);
          return Promise.resolve();
        }
        var end = Math.min(offset + CHUNK, total);
        return file.slice(offset, end).arrayBuffer().then(function (buf) {
          checkAborted(signal);
          var iv = randIv();
          return encGCM(key, iv, buf).then(function (ctBuf) {
            checkAborted(signal);
            var ct = new Uint8Array(ctBuf);
            batch.push(new Blob([iv, u32be(ct.length), ct]));
            if (batch.length >= COALESCE_BATCH) {
              pieces.push(new Blob(batch));
              batch.length = 0;
            }
            offset = end;
            onProgress(total ? offset / total : 1);
            return nextChunk();
          });
        });
      }
      if (total === 0) { onProgress(1); return Promise.resolve(); } // empty file: header only
      return nextChunk();
    }).then(function () {
      checkAborted(signal);
      return new Blob(pieces, { type: 'application/octet-stream' });
    });
  }

  // Reads the container header from a Uint8Array.
  function parseHeader(b) {
    if (b.length < 18 || b[0] !== MAGIC[0] || b[1] !== MAGIC[1] || b[2] !== MAGIC[2] || b[3] !== MAGIC[3]) {
      throw new Error('bad-magic');
    }
    var o = 4;
    var mode = b[o++] === 1 ? 'pass' : 'key';
    var saltLen = b[o++];
    var salt = b.subarray(o, o + saltLen); o += saltLen;
    var metaIv = b.subarray(o, o + 12); o += 12;
    var metaLen = readU32be(b, o); o += 4;
    if (!(metaLen >= 0) || metaLen > MAX_META || o + metaLen > b.length) throw new Error('bad-magic'); // reject absurd/truncated metadata
    var metaCt = b.subarray(o, o + metaLen); o += metaLen;
    return { mode: mode, salt: salt, metaIv: metaIv, metaCt: metaCt, bodyOffset: o };
  }

  // Peeks the container mode/salt without decrypting (so the UI can prompt for a
  // passphrase before doing the work). Accepts a Uint8Array/ArrayBuffer.
  function inspect(buf) {
    var h = parseHeader(new Uint8Array(buf));
    return { mode: h.mode, salt: h.salt };
  }

  // Reads just the container header from a slice reader `readSlice(start, end) -> Promise<ArrayBuffer>`.
  function readHeaderFromReader(readSlice, totalSize) {
    var peekEnd = Math.min(totalSize, 64);
    return readSlice(0, peekEnd).then(function (pre) {
      var p = new Uint8Array(pre);
      if (p.length < 22 || p[0] !== MAGIC[0] || p[1] !== MAGIC[1] || p[2] !== MAGIC[2] || p[3] !== MAGIC[3]) {
        throw new Error('bad-magic');
      }
      var saltLen = p[5];
      var metaLenOff = 6 + saltLen + 12; // magic(4)+mode(1)+saltLen(1) + salt + metaIv(12)

      function finish(hdr) {
        if (metaLenOff + 4 > hdr.length) throw new Error('bad-magic');
        var metaLen = readU32be(hdr, metaLenOff);
        if (!(metaLen >= 0) || metaLen > MAX_META) throw new Error('bad-magic');
        var bodyOffset = metaLenOff + 4 + metaLen;
        if (bodyOffset > totalSize) throw new Error('truncated-container');
        return readSlice(0, bodyOffset).then(function (hbuf) {
          return parseHeader(new Uint8Array(hbuf));
        });
      }
      if (metaLenOff + 4 <= p.length) return finish(p);
      if (metaLenOff + 4 > totalSize) throw new Error('truncated-container');
      return readSlice(0, metaLenOff + 4).then(function (h2) { return finish(new Uint8Array(h2)); });
    });
  }

  function readHeaderBlob(blob) {
    return readHeaderFromReader(function (start, end) {
      return blob.slice(start, end).arrayBuffer();
    }, blob.size);
  }

  // Decrypt a container from an arbitrary Range slice reader `readSlice(start, end)`
  // (e.g. HTTP Range requests or Blob.slice). Optionally streams plaintext chunks
  // directly into `opts.onChunk(uint8Array)` to avoid holding a multi-GB Blob.
  // Always verifies `done === meta.size` so chunk-boundary truncations are rejected.
  function decryptRange(readSlice, totalSize, getKey, onProgress, opts) {
    opts = opts || {};
    var signal = opts.signal || null;
    var onChunk = typeof opts.onChunk === 'function' ? opts.onChunk : null;
    var onMeta = typeof opts.onMeta === 'function' ? opts.onMeta : null;
    var windowSize = Math.max(2 * 1024 * 1024, Number(opts.windowSize) || (8 * 1024 * 1024));
    var prefetchDepth = Math.max(0, Math.min(6, Math.floor(Number(opts.prefetch) || 0)));
    onProgress = onProgress || function () {};

    try { checkAborted(signal); } catch (e) { return Promise.reject(e); }

    // Fixed-grid block cache with optional parallel lookahead prefetching.
    // Consumed blocks are evicted immediately so peak RAM stays bounded to
    // (prefetchDepth + 1) * windowSize while overlapping WAN transfers with AES-GCM.
    var blocks = new Map(); // blockIdx -> Promise<Uint8Array>
    var maxBlockIdx = totalSize > 0 ? Math.floor((totalSize - 1) / windowSize) : -1;
    var prefetchActive = false;

    function getBlock(idx) {
      if (idx < 0 || idx > maxBlockIdx) return Promise.reject(new Error('truncated-container'));
      var existing = blocks.get(idx);
      if (existing) return existing;
      var bStart = idx * windowSize;
      var bEnd = Math.min(totalSize, bStart + windowSize);
      var expected = bEnd - bStart;
      var p = Promise.resolve().then(function () {
        checkAborted(signal);
        return readSlice(bStart, bEnd);
      }).then(function (ab) {
        checkAborted(signal);
        var u8 = ab instanceof Uint8Array ? ab : new Uint8Array(ab);
        if (u8.length < expected) throw new Error('truncated-container');
        return u8.length === expected ? u8 : u8.subarray(0, expected);
      });
      // Prevent unhandled rejections on prefetched blocks if an earlier block aborts/fails.
      p.catch(function () {});
      blocks.set(idx, p);
      return p;
    }

    function evictBefore(pos) {
      var minKeep = Math.floor(pos / windowSize);
      blocks.forEach(function (_val, k) {
        if (k < minKeep) blocks.delete(k);
      });
    }

    function schedulePrefetch(fromIdx) {
      if (!prefetchActive || prefetchDepth <= 0) return;
      var limit = Math.min(maxBlockIdx, fromIdx + prefetchDepth);
      for (var i = fromIdx + 1; i <= limit; i++) {
        if (!blocks.has(i)) getBlock(i);
      }
    }

    function readExact(start, end) {
      checkAborted(signal);
      if (end > totalSize || start < 0 || end < start) return Promise.reject(new Error('truncated-container'));
      if (end === start) return Promise.resolve(new Uint8Array(0));
      var firstIdx = Math.floor(start / windowSize);
      var lastIdx = Math.floor((end - 1) / windowSize);
      evictBefore(start);
      schedulePrefetch(firstIdx);
      if (firstIdx === lastIdx) {
        var base = firstIdx * windowSize;
        return getBlock(firstIdx).then(function (u8) {
          checkAborted(signal);
          return u8.subarray(start - base, end - base);
        });
      }
      var reqs = [];
      for (var idx = firstIdx; idx <= lastIdx; idx++) reqs.push(getBlock(idx));
      return Promise.all(reqs).then(function (arr) {
        checkAborted(signal);
        var out = new Uint8Array(end - start);
        var writeOff = 0;
        for (var j = 0; j < arr.length; j++) {
          var bIdx = firstIdx + j;
          var bStart = bIdx * windowSize;
          var sliceFrom = Math.max(0, start - bStart);
          var sliceTo = Math.min(arr[j].length, end - bStart);
          var seg = arr[j].subarray(sliceFrom, sliceTo);
          out.set(seg, writeOff);
          writeOff += seg.length;
        }
        return out;
      });
    }

    return readHeaderFromReader(function (s, e) {
      return readExact(s, e).then(function (u8) { return u8.slice().buffer; });
    }, totalSize).then(function (h) {
      checkAborted(signal);
      return Promise.resolve(getKey(h.mode, h.salt)).then(function (key) {
        checkAborted(signal);
        return decGCM(key, h.metaIv, h.metaCt).then(function (metaBuf) {
          checkAborted(signal);
          var meta = JSON.parse(new TextDecoder().decode(new Uint8Array(metaBuf)));
          if (!meta || typeof meta !== 'object' || typeof meta.size !== 'number' || !isFinite(meta.size) || meta.size < 0) {
            throw new Error('bad-magic');
          }
          return Promise.resolve(onMeta ? onMeta(meta) : null).then(function () {
            // Enable parallel block lookahead only after key/header verification succeeds.
            prefetchActive = true;
            var pieces = [], batch = [], o = h.bodyOffset, done = 0;
            function nextChunk() {
              checkAborted(signal);
              if (o >= totalSize) return Promise.resolve();
              if (o + 16 > totalSize) return Promise.reject(new Error('truncated-container'));
              return readExact(o, o + 16).then(function (f) {
                if (f.length < 16) throw new Error('truncated-container');
                var iv = f.slice(0, 12);
                var len = readU32be(f, 12);
                if (!isFinite(len) || len < 16 || len > MAX_CHUNK) throw new Error('bad-chunk-length');
                var cstart = o + 16;
                if (cstart + len > totalSize) throw new Error('truncated-container');
                return readExact(cstart, cstart + len).then(function (ct) {
                  return decGCM(key, iv, ct).then(function (ptBuf) {
                    checkAborted(signal);
                    var pt = new Uint8Array(ptBuf);
                    o = cstart + len;
                    done += pt.byteLength;
                    if (done > meta.size) throw new Error('truncated-container');
                    onProgress(meta.size ? Math.min(1, done / meta.size) : 1);
                    if (onChunk) {
                      return Promise.resolve(onChunk(pt)).then(nextChunk);
                    }
                    batch.push(new Blob([pt]));
                    if (batch.length >= COALESCE_BATCH) {
                      pieces.push(new Blob(batch));
                      batch.length = 0;
                    }
                    return nextChunk();
                  });
                });
              });
            }
            return nextChunk().then(function () {
              blocks.clear();
              checkAborted(signal);
              if (done !== meta.size) throw new Error('truncated-container');
              if (batch.length) { pieces.push(new Blob(batch)); batch.length = 0; }
              coalescePieces(pieces, false);
              onProgress(1);
              return {
                blob: onChunk ? null : new Blob(pieces, { type: meta.type || 'application/octet-stream' }),
                name: meta.name, type: meta.type, size: meta.size,
              };
            }, function (err) {
              blocks.clear();
              throw err;
            });
          });
        });
      });
    }, function (err) {
      blocks.clear();
      throw err;
    });
  }

  // Decrypt a container. `source` may be a Blob/File (read incrementally — only one
  // chunk is held in memory, so very large files don't OOM) or an ArrayBuffer/
  // Uint8Array (wrapped in a Blob). getKey(mode, salt) -> Promise<CryptoKey> lets the
  // caller derive the key (e.g. prompt for a passphrase). Returns { blob, name, type, size }.
  function decrypt(source, getKey, onProgress, opts) {
    var blob = (typeof Blob !== 'undefined' && source instanceof Blob) ? source : new Blob([source]);
    return decryptRange(function (start, end) {
      return blob.slice(start, end).arrayBuffer();
    }, blob.size, getKey, onProgress, opts);
  }

  root.DXCrypto = {
    available: !!subtle,
    CHUNK: CHUNK,
    MAX_CHUNK: MAX_CHUNK,
    b64urlEncode: b64urlEncode,
    b64urlDecode: b64urlDecode,
    genRawKey: genRawKey,
    randomSalt: randomSalt,
    importRawKey: importRawKey,
    deriveKey: deriveKey,
    encryptFile: encryptFile,
    decrypt: decrypt,
    decryptRange: decryptRange,
    inspect: inspect,
  };
})(typeof window !== 'undefined' ? window : globalThis);
