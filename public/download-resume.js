'use strict';

// Persistent, same-origin download manager for public Direct-Xfer pages.
// Completed chunks live in IndexedDB, so closing/reopening the browser or an
// installed PWA never forces the already-received bytes to be downloaded again.
// Uses parallel Range workers to saturate high-latency (WAN / transatlantic) links.
(function () {
  if (!('indexedDB' in window) || !('fetch' in window) || !('Blob' in window)) return;

  const lang = (document.documentElement.lang || 'en').slice(0, 2);
  const STRINGS = {
    fr:{ title:'Téléchargements', resume:'Reprendre', pause:'Pause', cancel:'Supprimer', save:'Enregistrer', preparing:'Préparation…', elsewhere:'Actif dans un autre onglet…', paused:'En pause', failed:'Interrompu', ready:'Prêt', storage:'Espace de stockage du navigateur insuffisant.', changed:'Le fichier a changé; reprise redémarrée.', native:'Ce lien utilise le téléchargement standard.' },
    en:{ title:'Downloads', resume:'Resume', pause:'Pause', cancel:'Remove', save:'Save', preparing:'Preparing…', elsewhere:'Active in another tab…', paused:'Paused', failed:'Interrupted', ready:'Ready', storage:'Not enough browser storage.', changed:'The file changed; restarting the download.', native:'This link uses the standard download.' },
    es:{ title:'Descargas', resume:'Reanudar', pause:'Pausa', cancel:'Eliminar', save:'Guardar', preparing:'Preparando…', elsewhere:'Activa en otra pestaña…', paused:'En pausa', failed:'Interrumpida', ready:'Lista', storage:'No hay suficiente almacenamiento del navegador.', changed:'El archivo cambió; se reinicia la descarga.', native:'Este enlace usa la descarga estándar.' },
  };
  const T = STRINGS[lang] || STRINGS.en;
  const DB_NAME = 'direct-xfer-downloads-v1';
  const TASKS = 'tasks', CHUNKS = 'chunks';
  const CHUNK_BYTES = 8 * 1024 * 1024;
  const LARGE_CHUNK_BYTES = 16 * 1024 * 1024;
  const LARGE_FILE_THRESHOLD = 128 * 1024 * 1024;
  const IS_MOBILE = /Android|iPhone|iPad|iPod|Mobile/i.test((navigator && navigator.userAgent) || '');
  const DOWNLOAD_CONCURRENCY = (IS_MOBILE || (navigator && navigator.deviceMemory && navigator.deviceMemory <= 2)) ? 3 : 6;
  const DB_TIMEOUT_MS = 8000;
  const CHUNK_DB_TIMEOUT_MS = 30000;
  const CHUNK_TIMEOUT_MS = 120000;
  const MAX_CHUNK_RETRIES = 6;
  const MAX_RESTARTS = 3;
  const LEASE_MS = 45000;
  const LEASE_HEARTBEAT_MS = 12000;
  const MAX_HEARTBEAT_FAILURES = 2;
  const active = new Map();
  const leaseTimers = new Map();
  const pendingCleanupTimers = new Map();
  const liveStats = new Map(); // taskId -> { bytes, bps, etaSec, samples }
  const rowRefs = new Map();   // taskId -> { meta, bar }
  const instanceId = randomId();
  let panel = null, list = null;
  let sharedDbPromise = null;

  function openDb() {
    return new Promise((resolve, reject) => {
      let req, settled = false;
      const timer = setTimeout(() => {
        if (settled) return; settled = true; reject(new Error('indexeddb-timeout'));
      }, DB_TIMEOUT_MS);
      try { req = indexedDB.open(DB_NAME, 1); }
      catch (error) { clearTimeout(timer); reject(error); return; }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(TASKS)) db.createObjectStore(TASKS, { keyPath:'id' });
        if (!db.objectStoreNames.contains(CHUNKS)) {
          const store = db.createObjectStore(CHUNKS, { keyPath:['taskId','index'] });
          store.createIndex('taskId', 'taskId', { unique:false });
        }
      };
      req.onsuccess = () => {
        if (settled) { try { req.result.close(); } catch (_) {} return; }
        settled = true; clearTimeout(timer); resolve(req.result);
      };
      req.onerror = () => { if (!settled) { settled = true; clearTimeout(timer); reject(req.error || new Error('indexeddb')); } };
      req.onblocked = () => { if (!settled) { settled = true; clearTimeout(timer); reject(new Error('indexeddb-blocked')); } };
    });
  }
  function getDb() {
    if (!sharedDbPromise) {
      sharedDbPromise = openDb().then((db) => {
        db.onversionchange = () => {
          sharedDbPromise = null;
          try { db.close(); } catch (_) {}
        };
        db.onclose = () => { sharedDbPromise = null; };
        return db;
      }, (error) => {
        sharedDbPromise = null;
        throw error;
      });
    }
    return sharedDbPromise;
  }
  async function transaction(storeNames, mode, run, timeoutMs = DB_TIMEOUT_MS) {
    const db = await getDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(storeNames, mode);
      let value, settled = false;
      const timer = setTimeout(() => {
        if (settled) return; settled = true;
        try { tx.abort(); } catch (_) {}
        reject(new Error('indexeddb-transaction-timeout'));
      }, timeoutMs);
      try { value = run(tx); }
      catch (error) { settled = true; clearTimeout(timer); try { tx.abort(); } catch (_) {} reject(error); return; }
      tx.oncomplete = () => { if (!settled) { settled = true; clearTimeout(timer); resolve(value); } };
      tx.onerror = () => { if (!settled) { settled = true; clearTimeout(timer); reject(tx.error || new Error('indexeddb')); } };
      tx.onabort = () => { if (!settled) { settled = true; clearTimeout(timer); reject(tx.error || new Error('indexeddb-abort')); } };
    });
  }
  function requestValue(request, timeoutMs = DB_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => { if (!settled) { settled = true; reject(new Error('indexeddb-request-timeout')); } }, timeoutMs);
      request.onsuccess = () => { if (!settled) { settled = true; clearTimeout(timer); resolve(request.result); } };
      request.onerror = () => { if (!settled) { settled = true; clearTimeout(timer); reject(request.error || new Error('indexeddb')); } };
    });
  }
  function saveTask(task) { return transaction([TASKS], 'readwrite', (tx) => tx.objectStore(TASKS).put(task)); }
  async function updateTaskLease(id, claim) {
    const db = await getDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction([TASKS], 'readwrite');
      const store = tx.objectStore(TASKS);
      let result = null, settled = false;
      const timer = setTimeout(() => {
        if (settled) return; settled = true;
        try { tx.abort(); } catch (_) {}
        reject(new Error('indexeddb-lease-timeout'));
      }, DB_TIMEOUT_MS);
      const req = store.get(id);
      req.onsuccess = () => {
        const task = req.result;
        const now = Date.now();
        if (!task) return;
        if (task.leaseOwner && task.leaseOwner !== instanceId && Number(task.leaseUntil || 0) > now) return;
        if (!claim && task.leaseOwner !== instanceId) return;
        task.leaseOwner = instanceId; task.leaseUntil = now + LEASE_MS;
        store.put(task); result = task;
      };
      req.onerror = () => { if (!settled) { settled = true; clearTimeout(timer); reject(req.error || new Error('indexeddb-lease')); } };
      tx.oncomplete = () => { if (!settled) { settled = true; clearTimeout(timer); resolve(result); } };
      tx.onerror = () => { if (!settled) { settled = true; clearTimeout(timer); reject(tx.error || new Error('indexeddb-lease')); } };
      tx.onabort = () => { if (!settled) { settled = true; clearTimeout(timer); reject(tx.error || new Error('indexeddb-lease-abort')); } };
    });
  }
  function claimTask(id) { return updateTaskLease(id, true); }
  function renewTaskLease(id) { return updateTaskLease(id, false); }
  function stopLeaseHeartbeat(id) {
    const timer = leaseTimers.get(id); if (timer) clearInterval(timer); leaseTimers.delete(id);
  }
  function cancelPendingCleanup(id) {
    const timer = pendingCleanupTimers.get(id); if (timer) clearTimeout(timer); pendingCleanupTimers.delete(id);
  }
  function clearTaskLease(task) {
    if (!task) return task;
    delete task.leaseOwner; delete task.leaseUntil;
    return task;
  }
  async function allTasks() {
    const db = await getDb();
    const tx = db.transaction([TASKS], 'readonly');
    return await requestValue(tx.objectStore(TASKS).getAll());
  }
  function saveChunk(taskId, index, blob) {
    return transaction([CHUNKS], 'readwrite', (tx) => tx.objectStore(CHUNKS).put({ taskId, index, blob }), CHUNK_DB_TIMEOUT_MS);
  }
  async function taskChunks(taskId) {
    const db = await getDb();
    const tx = db.transaction([CHUNKS], 'readonly');
    const rows = await requestValue(tx.objectStore(CHUNKS).index('taskId').getAll(IDBKeyRange.only(taskId)), CHUNK_DB_TIMEOUT_MS);
    return rows.sort((a, b) => a.index - b.index);
  }
  async function listTaskChunkIndices(taskId) {
    const db = await getDb();
    return await new Promise((resolve, reject) => {
      let settled = false;
      const indices = [];
      const tx = db.transaction([CHUNKS], 'readonly');
      const timer = setTimeout(() => {
        if (settled) return; settled = true;
        try { tx.abort(); } catch (_) {}
        reject(new Error('indexeddb-transaction-timeout'));
      }, CHUNK_DB_TIMEOUT_MS);
      const cursor = tx.objectStore(CHUNKS).index('taskId').openKeyCursor(IDBKeyRange.only(taskId));
      cursor.onsuccess = () => {
        const row = cursor.result;
        if (row) {
          const pk = row.primaryKey;
          if (Array.isArray(pk) && Number.isSafeInteger(pk[1])) indices.push(pk[1]);
          row.continue();
        }
      };
      cursor.onerror = () => { if (!settled) { settled = true; clearTimeout(timer); reject(cursor.error || new Error('indexeddb')); } };
      tx.oncomplete = () => { if (!settled) { settled = true; clearTimeout(timer); resolve(indices.sort((a, b) => a - b)); } };
      tx.onerror = () => { if (!settled) { settled = true; clearTimeout(timer); reject(tx.error || new Error('indexeddb')); } };
      tx.onabort = () => { if (!settled) { settled = true; clearTimeout(timer); reject(tx.error || new Error('indexeddb-abort')); } };
    });
  }
  async function getTaskChunk(taskId, index) {
    const db = await getDb();
    const tx = db.transaction([CHUNKS], 'readonly');
    return await requestValue(tx.objectStore(CHUNKS).get([taskId, index]), CHUNK_DB_TIMEOUT_MS);
  }
  async function removeTask(id) {
    cancelPendingCleanup(id);
    const controller = active.get(id); if (controller) controller.abort(); active.delete(id);
    liveStats.delete(id);
    rowRefs.delete(id);
    stopLeaseHeartbeat(id);
    const db = await getDb();
    await new Promise((resolve, reject) => {
      let settled = false;
      const tx = db.transaction([TASKS, CHUNKS], 'readwrite');
      const timer = setTimeout(() => {
        if (settled) return; settled = true;
        try { tx.abort(); } catch (_) {}
        reject(new Error('indexeddb-transaction-timeout'));
      }, CHUNK_DB_TIMEOUT_MS);
      tx.objectStore(TASKS).delete(id);
      const index = tx.objectStore(CHUNKS).index('taskId');
      const cursor = index.openKeyCursor(IDBKeyRange.only(id));
      cursor.onsuccess = () => { const row = cursor.result; if (row) { tx.objectStore(CHUNKS).delete(row.primaryKey); row.continue(); } };
      tx.oncomplete = () => { if (!settled) { settled = true; clearTimeout(timer); resolve(); } };
      tx.onerror = () => { if (!settled) { settled = true; clearTimeout(timer); reject(tx.error || new Error('indexeddb')); } };
      tx.onabort = () => { if (!settled) { settled = true; clearTimeout(timer); reject(tx.error || new Error('indexeddb-abort')); } };
    });
    requestRender();
  }
  async function clearAllTasks() {
    pendingCleanupTimers.forEach((timer) => clearTimeout(timer)); pendingCleanupTimers.clear();
    active.forEach((controller) => { try { controller.abort(); } catch (_) {} });
    active.clear(); liveStats.clear(); rowRefs.clear();
    leaseTimers.forEach((timer) => clearInterval(timer)); leaseTimers.clear();
    await transaction([TASKS, CHUNKS], 'readwrite', (tx) => {
      tx.objectStore(TASKS).clear(); tx.objectStore(CHUNKS).clear();
    }, CHUNK_DB_TIMEOUT_MS);
    requestRender();
  }
  async function clearTaskChunks(id) {
    const db = await getDb();
    await new Promise((resolve, reject) => {
      let settled = false;
      const tx = db.transaction([CHUNKS], 'readwrite');
      const timer = setTimeout(() => {
        if (settled) return; settled = true;
        try { tx.abort(); } catch (_) {}
        reject(new Error('indexeddb-transaction-timeout'));
      }, CHUNK_DB_TIMEOUT_MS);
      const index = tx.objectStore(CHUNKS).index('taskId');
      const cursor = index.openKeyCursor(IDBKeyRange.only(id));
      cursor.onsuccess = () => {
        const row = cursor.result;
        if (row) { tx.objectStore(CHUNKS).delete(row.primaryKey); row.continue(); }
      };
      cursor.onerror = () => { if (!settled) { settled = true; clearTimeout(timer); reject(cursor.error || new Error('indexeddb')); } };
      tx.oncomplete = () => { if (!settled) { settled = true; clearTimeout(timer); resolve(); } };
      tx.onerror = () => { if (!settled) { settled = true; clearTimeout(timer); reject(tx.error || new Error('indexeddb')); } };
      tx.onabort = () => { if (!settled) { settled = true; clearTimeout(timer); reject(tx.error || new Error('indexeddb-abort')); } };
    });
  }
  function randomId() {
    const bytes = new Uint8Array(24); crypto.getRandomValues(bytes);
    return Array.from(bytes, (n) => n.toString(16).padStart(2, '0')).join('');
  }
  function filenameFrom(headers, fallback) {
    const raw = headers.get('content-disposition') || '';
    const utf = /filename\*=UTF-8''([^;]+)/i.exec(raw);
    if (utf) { try { return decodeURIComponent(utf[1]).slice(0, 240); } catch (_) {} }
    return String(fallback || 'download').replace(/[\\/]+/g, '_').slice(0, 240);
  }
  function human(bytes) {
    const n = Math.max(0, Number(bytes) || 0);
    if (n < 1024) return n + ' B';
    const units = ['KB','MB','GB','TB']; let value = n, unit = -1;
    do { value /= 1024; unit++; } while (value >= 1024 && unit < units.length - 1);
    return value.toFixed(value >= 10 ? 1 : 2) + ' ' + units[unit];
  }
  function fmtEta(sec) {
    if (!Number.isFinite(sec) || sec <= 0) return '';
    sec = Math.ceil(sec);
    if (sec < 60) return sec + 's';
    const m = Math.floor(sec / 60), s = sec % 60;
    if (m < 60) return m + 'm ' + s + 's';
    return Math.floor(m / 60) + 'h ' + (m % 60) + 'm';
  }
  function taskChunkSize(task) {
    const n = Number(task && task.chunkSize);
    return Number.isSafeInteger(n) && n >= 1024 * 1024 ? n : CHUNK_BYTES;
  }
  function preferredChunkSize(total) {
    if (!IS_MOBILE && total >= LARGE_FILE_THRESHOLD) return LARGE_CHUNK_BYTES;
    return CHUNK_BYTES;
  }
  function isRetryableStatus(status) {
    return status === 408 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
  }
  function parseRetryAfterMs(headers) {
    const raw = String(headers && headers.get && headers.get('retry-after') || '').trim();
    if (!raw) return 0;
    if (/^\d+$/.test(raw)) return Math.min(60000, Math.max(1000, Number(raw) * 1000));
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return Math.min(60000, Math.max(1000, parsed - Date.now()));
    return 0;
  }
  function waitBackoff(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
      let timer = null;
      let waitingOnline = false;
      const cleanup = () => {
        if (timer) { clearTimeout(timer); timer = null; }
        if (waitingOnline) { window.removeEventListener('online', onOnline); waitingOnline = false; }
        if (signal) signal.removeEventListener('abort', onAbort);
      };
      const onAbort = () => { cleanup(); reject(new DOMException('Aborted', 'AbortError')); };
      const finish = () => { cleanup(); resolve(); };
      const onOnline = () => {
        waitingOnline = false;
        window.removeEventListener('online', onOnline);
        timer = setTimeout(finish, Math.min(ms, 1500));
      };
      if (signal) signal.addEventListener('abort', onAbort, { once:true });
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        waitingOnline = true;
        window.addEventListener('online', onOnline, { once:true });
      } else {
        timer = setTimeout(finish, Math.max(0, ms));
      }
    });
  }
  function ensurePanel() {
    if (panel) return panel;
    panel = document.createElement('aside'); panel.className = 'dx-resume-panel';
    const head = document.createElement('div'); head.className = 'dx-resume-head'; head.textContent = T.title;
    list = document.createElement('div'); list.className = 'dx-resume-list';
    panel.append(head, list); document.body.appendChild(panel); return panel;
  }
  function formatMetaText(task) {
    const live = liveStats.get(task.id);
    const bytes = live ? Math.min(task.total || 0, Math.max(Number(task.offset) || 0, live.bytes || 0)) : (Number(task.offset) || 0);
    const pct = task.total ? Math.min(100, Math.floor(bytes * 100 / task.total)) : 0;
    if (task.status === 'ready') return `${human(task.total)} / ${human(task.total)} · ${T.ready}`;
    if (task.status === 'failed') return `${human(bytes)} / ${human(task.total)} · ${task.error || T.failed}`;
    if (task.status === 'paused') return `${human(bytes)} / ${human(task.total)} · ${T.paused}`;
    const speedBit = live && live.bps > 0 ? ` · ↓ ${human(live.bps)}/s${live.etaSec > 0 ? ' · ~' + fmtEta(live.etaSec) : ''}` : '';
    return `${human(bytes)} / ${human(task.total)} · ${pct}%${speedBit}`;
  }
  function updateLiveRowDom(task) {
    const ref = rowRefs.get(task.id);
    if (!ref) return;
    const live = liveStats.get(task.id);
    const bytes = live ? Math.min(task.total || 0, Math.max(Number(task.offset) || 0, live.bytes || 0)) : (Number(task.offset) || 0);
    ref.bar.max = Math.max(1, task.total || 1);
    ref.bar.value = Math.max(0, bytes);
    ref.meta.textContent = formatMetaText(task);
  }
  async function render() {
    const tasks = (await allTasks()).sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
    ensurePanel(); list.textContent = ''; rowRefs.clear(); panel.hidden = !tasks.length;
    tasks.forEach((task) => {
      const row = document.createElement('div'); row.className = 'dx-resume-row';
      const name = document.createElement('strong'); name.textContent = task.name || 'download';
      const meta = document.createElement('div'); meta.className = 'dx-resume-meta';
      meta.textContent = formatMetaText(task);
      const live = liveStats.get(task.id);
      const shownBytes = live ? Math.min(task.total || 0, Math.max(Number(task.offset) || 0, live.bytes || 0)) : (Number(task.offset) || 0);
      const bar = document.createElement('progress'); bar.max = Math.max(1, task.total || 1); bar.value = Math.max(0, shownBytes);
      rowRefs.set(task.id, { meta, bar });
      const actions = document.createElement('div'); actions.className = 'dx-resume-actions';
      const primary = document.createElement('button'); primary.type = 'button'; primary.className = 'btn ghost sm';
      const leasedElsewhere = task.leaseOwner && task.leaseOwner !== instanceId && Number(task.leaseUntil || 0) > Date.now();
      primary.textContent = task.status === 'ready' ? T.save : active.has(task.id) ? T.pause : leasedElsewhere ? T.elsewhere : T.resume;
      primary.disabled = !!leasedElsewhere;
      primary.onclick = () => task.status === 'ready' ? finalizeSave(task) : active.has(task.id) ? pause(task) : run(task);
      const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'btn danger sm'; remove.textContent = T.cancel;
      remove.onclick = () => removeTask(task.id);
      actions.append(primary, remove); row.append(name, meta, bar, actions); list.appendChild(row);
    });
  }
  function requestRender() { render().catch(function () {}); }
  async function pause(task) {
    const controller = active.get(task.id); if (controller) controller.abort(); active.delete(task.id);
    liveStats.delete(task.id);
    stopLeaseHeartbeat(task.id);
    task.status = 'paused'; task.updatedAt = Date.now(); clearTaskLease(task); await saveTask(task); requestRender();
  }
  async function finalizeSave(task) {
    let handle = null;
    if (typeof window.showSaveFilePicker === 'function') {
      try { handle = await window.showSaveFilePicker({ suggestedName:task.name || 'download' }); }
      catch (error) { if (error && error.name === 'AbortError') return; }
    }
    try {
      if (handle) {
        // Stream one chunk at a time into the File System Access writable so saving
        // multi-GB files never materializes every IndexedDB record at once.
        const indices = await listTaskChunkIndices(task.id);
        const writable = await handle.createWritable();
        let storedBytes = 0;
        try {
          for (const idx of indices) {
            const row = await getTaskChunk(task.id, idx);
            if (!row || !row.blob) throw new Error(T.failed);
            storedBytes += Number(row.blob.size || 0);
            await writable.write(row.blob);
          }
          if (storedBytes !== task.total) throw new Error(T.failed);
          await writable.close();
        } catch (error) {
          try { await writable.abort(); } catch (_) {}
          throw error;
        }
        await removeTask(task.id);
      } else {
        const rows = await taskChunks(task.id);
        const storedBytes = rows.reduce((sum, row) => sum + Number(row.blob && row.blob.size || 0), 0);
        if (storedBytes !== task.total) throw new Error(T.failed);
        const blob = new Blob(rows.map((row) => row.blob), { type:'application/octet-stream' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a'); a.href = url; a.download = task.name || 'download'; a.rel = 'noopener';
        document.body.appendChild(a); a.click(); a.remove();
        // Browser download managers copy Blob URLs asynchronously after a.click().
        // Deleting IndexedDB chunks immediately can corrupt or truncate multi-GB
        // saves on Firefox/Safari/mobile; defer cleanup proportional to file size.
        const graceMs = Math.min(10 * 60 * 1000, Math.max(60 * 1000, Math.ceil((Number(task.total) || 0) / (10 * 1024 * 1024)) * 1000));
        cancelPendingCleanup(task.id);
        pendingCleanupTimers.set(task.id, setTimeout(() => {
          pendingCleanupTimers.delete(task.id);
          try { URL.revokeObjectURL(url); } catch (_) {}
          removeTask(task.id).catch(function () {});
        }, graceMs));
      }
    } catch (error) {
      task.status = 'ready'; task.error = error && error.message || T.failed; task.updatedAt = Date.now();
      await saveTask(task); requestRender();
    }
  }
  async function readResponseBlobWithProgress(response, expected, onBytes) {
    if (!response.body || typeof response.body.getReader !== 'function') {
      const blob = await response.blob();
      onBytes(blob.size);
      return blob;
    }
    const reader = response.body.getReader();
    const parts = [];
    let received = 0;
    try {
      while (true) {
        const step = await reader.read();
        if (step.done) break;
        if (step.value && step.value.byteLength) {
          parts.push(step.value);
          received += step.value.byteLength;
          onBytes(received);
        }
      }
    } finally {
      try { reader.releaseLock(); } catch (_) {}
    }
    return new Blob(parts, { type:'application/octet-stream' });
  }
  async function run(task) {
    if (active.has(task.id)) return;
    try { task = await claimTask(task.id); }
    catch (error) {
      task.status = 'failed'; task.error = error.message || T.failed; task.updatedAt = Date.now();
      try { await saveTask(task); } catch (_) {} requestRender(); return;
    }
    if (!task) { requestRender(); return; }
    const controller = new AbortController(); active.set(task.id, controller);
    let leaseLost = false, leaseLostByError = false, heartbeatFailures = 0;
    const ensureLease = async () => {
      const current = await renewTaskLease(task.id);
      if (!current) return false;
      task.leaseOwner = current.leaseOwner; task.leaseUntil = current.leaseUntil;
      return true;
    };
    leaseTimers.set(task.id, setInterval(() => {
      ensureLease().then((ok) => {
        if (ok) { heartbeatFailures = 0; return; }
        leaseLost = true;
        try { controller.abort(); } catch (_) {}
      }).catch(() => {
        heartbeatFailures += 1;
        if (heartbeatFailures >= MAX_HEARTBEAT_FAILURES) {
          leaseLost = true;
          leaseLostByError = true;
          try { controller.abort(); } catch (_) {}
        }
      });
    }, LEASE_HEARTBEAT_MS));
    try {
      task.status = 'running'; task.error = ''; task.updatedAt = Date.now();
      await saveTask(task);
      await render();
      let restartCount = 0;

      for (;;) {
        const chunkBytes = taskChunkSize(task);
        const totalChunks = Math.ceil(task.total / chunkBytes);
        const savedIndices = await listTaskChunkIndices(task.id);
        const savedSet = new Set(savedIndices);
        const chunkLen = (idx) => {
          const s = idx * chunkBytes;
          return Math.max(0, Math.min(task.total - s, chunkBytes));
        };
        let completedBytes = 0;
        const missing = [];
        for (let idx = 0; idx < totalChunks; idx++) {
          if (savedSet.has(idx)) completedBytes += chunkLen(idx);
          else missing.push(idx);
        }
        task.offset = completedBytes;
        if (!missing.length) break;

        const inFlight = new Map();
        const stat = { bytes:completedBytes, bps:0, etaSec:0, samples:[{ t:Date.now(), b:completedBytes }] };
        liveStats.set(task.id, stat);
        let lastDomAt = 0;
        const refreshLive = (force = false) => {
          const now = Date.now();
          if (!force && now - lastDomAt < 180) return;
          lastDomAt = now;
          let extra = 0;
          inFlight.forEach((n) => { extra += n; });
          const cur = Math.min(task.total, completedBytes + extra);
          stat.bytes = cur;
          stat.samples.push({ t:now, b:cur });
          while (stat.samples.length > 2 && now - stat.samples[0].t > 3500) stat.samples.shift();
          const dt = (now - stat.samples[0].t) / 1000;
          if (dt >= 0.4 && cur > stat.samples[0].b) {
            stat.bps = (cur - stat.samples[0].b) / dt;
            stat.etaSec = stat.bps > 0 && cur < task.total ? (task.total - cur) / stat.bps : 0;
          }
          updateLiveRowDom(task);
        };

        const batchController = new AbortController();
        const forwardMainAbort = () => { try { batchController.abort(); } catch (_) {} };
        controller.signal.addEventListener('abort', forwardMainAbort, { once:true });

        let cursor = 0;
        let restartRequested = null;
        let restartSessionRequested = false;
        let fatalError = null;
        let saveTaskChain = Promise.resolve();
        let lastTaskSaveAt = 0;
        const persistTaskThrottled = (force) => {
          const now = Date.now();
          if (!force && now - lastTaskSaveAt < 1000) return saveTaskChain;
          lastTaskSaveAt = now;
          task.offset = completedBytes;
          task.updatedAt = now;
          saveTaskChain = saveTaskChain.then(() => saveTask(task)).catch(() => {});
          return saveTaskChain;
        };

        const worker = async () => {
          while (!fatalError && !restartRequested && !restartSessionRequested && !batchController.signal.aborted) {
            const idx = cursor < missing.length ? missing[cursor++] : -1;
            if (idx < 0) return;
            const start = idx * chunkBytes;
            const end = Math.min(task.total - 1, start + chunkBytes - 1);
            const expected = end - start + 1;
            let consecutiveRetries = 0;

            for (;;) {
              if (fatalError || restartRequested || restartSessionRequested || batchController.signal.aborted) return;
              if (leaseLost) throw new DOMException('lease-lost', 'AbortError');
              const headers = { Range:`bytes=${start}-${end}`, 'X-Direct-Xfer-Resume-Id':task.id };
              if (task.etag) headers['If-Range'] = task.etag;
              const chunkController = new AbortController();
              let chunkTimedOut = false;
              const forwardAbort = () => { try { chunkController.abort(); } catch (_) {} };
              batchController.signal.addEventListener('abort', forwardAbort, { once:true });
              const chunkTimer = setTimeout(() => {
                chunkTimedOut = true;
                try { chunkController.abort(); } catch (_) {}
              }, CHUNK_TIMEOUT_MS);
              let response, blob;
              try {
                response = await fetch(task.url, { headers, credentials:'same-origin', cache:'no-store', signal:chunkController.signal });
                // Inspect HTTP status BEFORE content-type / x-direct-xfer-resumable so
                // transient 429/5xx proxy/error HTML pages or mid-transfer errors never
                // trigger native-fallback deletion of already-downloaded IndexedDB chunks.
                if (response.status === 409) {
                  let error = {}; try { error = await response.json(); } catch (_) {}
                  if (error.error === 'resume-unavailable-one-time') {
                    if (completedBytes === 0) throw Object.assign(new Error(T.native), { native:true });
                    throw new Error(T.native);
                  }
                  if (error.error === 'resume-id-conflict' || error.error === 'resume-already-complete') {
                    restartSessionRequested = true;
                    try { batchController.abort(); } catch (_) {}
                    return;
                  }
                  throw new Error(error.error || 'resume-conflict');
                }
                if (isRetryableStatus(response.status)) {
                  try { if (response.body) await response.body.cancel(); } catch (_) {}
                  throw Object.assign(new Error('HTTP ' + response.status), {
                    retryable:true,
                    retryAfterMs:parseRetryAfterMs(response.headers),
                  });
                }
                if (!(response.status === 206 || response.status === 200)) {
                  try { if (response.body) await response.body.cancel(); } catch (_) {}
                  throw new Error('HTTP ' + response.status);
                }
                if (/text\/html/i.test(response.headers.get('content-type') || '') || response.headers.get('x-direct-xfer-resumable') !== '1') {
                  try { if (response.body) await response.body.cancel(); } catch (_) {}
                  if (completedBytes === 0) throw Object.assign(new Error(T.native), { native:true });
                  throw new Error(T.failed);
                }
                const responseResumeId = String(response.headers.get('x-direct-xfer-resume-id') || '').toLowerCase();
                if (responseResumeId && responseResumeId !== task.id) {
                  try { if (response.body) await response.body.cancel(); } catch (_) {}
                  throw new Error('resume-id-mismatch');
                }
                if (response.status === 200) {
                  // If-Range mismatch means the source changed. Do not materialize an
                  // unexpected full multi-gigabyte body in memory; cancel it and restart
                  // cleanly with the new validator/size.
                  try { if (response.body) await response.body.cancel(); } catch (_) {}
                  const replacementTotal = Number(response.headers.get('content-length'));
                  if (!Number.isSafeInteger(replacementTotal) || replacementTotal <= 0) throw new Error('invalid-file-size');
                  if (!restartRequested) {
                    restartRequested = {
                      total:replacementTotal,
                      etag:response.headers.get('etag') || '',
                      name:filenameFrom(response.headers, task.name),
                    };
                  }
                  try { batchController.abort(); } catch (_) {}
                  return;
                }
                const contentRange = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(String(response.headers.get('content-range') || ''));
                if (!contentRange || Number(contentRange[1]) !== start || Number(contentRange[2]) !== end || Number(contentRange[3]) !== task.total) {
                  try { if (response.body) await response.body.cancel(); } catch (_) {}
                  throw new Error('invalid-content-range');
                }
                blob = await readResponseBlobWithProgress(response, expected, (n) => {
                  inFlight.set(idx, n);
                  refreshLive(false);
                });
                if (blob.size !== expected) throw Object.assign(new Error('incomplete-range'), { retryable:true });
              } catch (chunkError) {
                inFlight.delete(idx);
                if (controller.signal.aborted || batchController.signal.aborted) {
                  if (restartRequested || restartSessionRequested || fatalError) return;
                  throw chunkError;
                }
                const isTransient = chunkTimedOut || !!(chunkError && chunkError.retryable) || (chunkError && chunkError.name === 'TypeError');
                if (!isTransient) {
                  if (!fatalError) fatalError = chunkError;
                  try { batchController.abort(); } catch (_) {}
                  return;
                }
                consecutiveRetries += 1;
                if (consecutiveRetries > MAX_CHUNK_RETRIES) {
                  if (!fatalError) fatalError = chunkTimedOut ? new Error('chunk-timeout') : chunkError;
                  try { batchController.abort(); } catch (_) {}
                  return;
                }
                const delayMs = (chunkError && chunkError.retryAfterMs) || Math.min(30000, 1000 * Math.pow(2, consecutiveRetries - 1));
                try { await waitBackoff(delayMs, batchController.signal); }
                catch (waitErr) {
                  if (restartRequested || restartSessionRequested || fatalError) return;
                  throw waitErr;
                }
                continue;
              } finally {
                clearTimeout(chunkTimer);
                batchController.signal.removeEventListener('abort', forwardAbort);
              }
              if (batchController.signal.aborted || leaseLost) {
                inFlight.delete(idx);
                if (leaseLost) throw new DOMException('lease-lost', 'AbortError');
                return;
              }
              await saveChunk(task.id, idx, blob);
              inFlight.delete(idx);
              completedBytes += blob.size;
              task.etag = response.headers.get('etag') || task.etag;
              persistTaskThrottled(false);
              refreshLive(true);
              break;
            }
          }
        };

        const workerCount = Math.max(1, Math.min(DOWNLOAD_CONCURRENCY, missing.length));
        const workers = [];
        for (let w = 0; w < workerCount; w++) workers.push(worker());
        try {
          await Promise.all(workers);
        } finally {
          controller.signal.removeEventListener('abort', forwardMainAbort);
          await saveTaskChain;
        }

        if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
        if (restartSessionRequested) {
          const restartAnchor = { href:task.url, getAttribute:(name) => name === 'download' ? task.name : null };
          await removeTask(task.id);
          await begin(restartAnchor);
          return;
        }
        if (fatalError) throw fatalError;
        if (restartRequested) {
          restartCount += 1;
          if (restartCount > MAX_RESTARTS) throw new Error(T.changed);
          await clearTaskChunks(task.id);
          task.total = restartRequested.total;
          task.chunkSize = preferredChunkSize(task.total);
          task.offset = 0;
          task.etag = restartRequested.etag;
          task.name = restartRequested.name;
          task.updatedAt = Date.now();
          await saveTask(task);
          requestRender();
          continue;
        }
        if (!(await ensureLease())) { leaseLost = true; throw new DOMException('lease-lost', 'AbortError'); }
        task.offset = completedBytes;
        task.updatedAt = Date.now();
        await saveTask(task);
        if (completedBytes >= task.total) break;
      }

      liveStats.delete(task.id);
      task.offset = task.total; task.status = 'ready'; task.updatedAt = Date.now(); clearTaskLease(task);
      await saveTask(task); active.delete(task.id); stopLeaseHeartbeat(task.id); requestRender();
    } catch (error) {
      liveStats.delete(task.id);
      active.delete(task.id); stopLeaseHeartbeat(task.id);
      if (error && error.name === 'AbortError') {
        if (leaseLostByError) {
          task.status = 'paused'; task.error = ''; task.updatedAt = Date.now();
          clearTaskLease(task);
          try { await saveTask(task); } catch (_) {}
          requestRender();
        } else if (leaseLost) {
          requestRender();
        }
        return;
      }
      if (error && error.native) {
        const nativeUrl = task.url; await removeTask(task.id); location.href = nativeUrl; return;
      }
      task.status = 'failed'; task.error = error && /quota|space/i.test(String(error.name) + String(error.message)) ? T.storage : (error.message || T.failed);
      task.updatedAt = Date.now(); clearTaskLease(task); await saveTask(task); requestRender();
    }
  }
  async function begin(anchor) {
    const url = new URL(anchor.href, location.href);
    let head;
    try { head = await fetch(url.href, { method:'HEAD', credentials:'same-origin', cache:'no-store' }); }
    catch (_) { location.href = url.href; return; }
    if (!head.ok || head.headers.get('x-direct-xfer-resumable') !== '1') { location.href = url.href; return; }
    const total = Number(head.headers.get('content-length'));
    if (!Number.isSafeInteger(total) || total <= 0) { location.href = url.href; return; }
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
    if (navigator.storage && navigator.storage.estimate) {
      try {
        const estimate = await navigator.storage.estimate();
        const quota = Number(estimate.quota || 0);
        const available = Math.max(0, quota - Number(estimate.usage || 0));
        if (quota > 0 && available < total * 1.05) { location.href = url.href; return; }
      } catch (_) {}
    }
    const etag = head.headers.get('etag') || '';
    const existing = (await allTasks()).find((row) => row && row.url === url.href && row.total === total && row.etag === etag);
    if (existing) { requestRender(); if (existing.status !== 'ready') run(existing); return; }
    const task = {
      id:randomId(), url:url.href, name:filenameFrom(head.headers, anchor.getAttribute('download') || url.pathname.split('/').pop()),
      total, chunkSize:preferredChunkSize(total), offset:0, etag, status:'paused', createdAt:Date.now(), updatedAt:Date.now(),
    };
    await saveTask(task); requestRender(); run(task);
  }
  document.addEventListener('click', (event) => {
    const anchor = event.target && event.target.closest && event.target.closest('a[download]');
    if (!anchor || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    let url; try { url = new URL(anchor.href, location.href); } catch (_) { return; }
    if (!/^https?:$/.test(url.protocol) || url.origin !== location.origin || /(?:\.zip$|\/zip(?:\/|$)|\/enc$)/.test(url.pathname)) return;
    event.preventDefault(); begin(anchor).catch(() => { location.href = url.href; });
  });
  window.addEventListener('pageshow', () => { requestRender(); });
  window.DirectXferDownloads = Object.freeze({ clearAll:clearAllTasks });
  setInterval(() => { if (active.size === 0) render().catch(function () {}); }, 15000);
  requestRender();
})();
