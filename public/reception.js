'use strict';
// Reception page: multiple files OR whole folders (tree preserved), with
// client-side quota/filter pre-checks, progress, speed and estimated time.
// Server-side enforcement remains authoritative.
(function () {
  var lang = (document.documentElement.lang || 'en').slice(0, 2);
  var T = {
    fr: {
      waiting: 'en attente', done: 'envoyé ✓', error: 'erreur ✗', blocked: 'lien révoqué ✗',
      resuming: 'reprise…', msgSent: 'Message envoyé ✓', s: 's', min: 'min',
      tooBig: 'trop volumineux', notAllowed: 'type non autorisé', quotaFull: 'quota atteint',
      infected: 'bloqué (virus détecté) ✗',
      blockedExec: 'bloqué (exécutable) ✗', storageCap: 'stockage serveur plein', senderReq: 'nom requis',
      maxFiles: 'nombre max atteint', maxPerUpload: 'max par envoi atteint', skipped: 'ignoré', remove: 'Retirer', filemsgPh: 'Message pour ce fichier (facultatif)',
      clearAll: 'Tout supprimer', clearConfirm: 'Retirer les {n} fichiers de la liste ?', queued: '{n} fichier(s)',
      encrypting: 'chiffrement…', encPassRequired: 'Saisissez la phrase secrète de chiffrement.',
      encKeyMissing: 'Lien incomplet : clé de chiffrement manquante.', encNoCrypto: 'Chiffrement non pris en charge par ce navigateur.',
      threadTitle: '💬 Discussion', threadHint: 'Échangez avec le destinataire de ce lien.', threadEmpty: 'Aucun message pour l’instant.',
      threadYou: 'Vous', threadOwner: 'Destinataire', threadName: 'Votre nom (facultatif)', threadPlaceholder: 'Écrire un message…',
      threadSend: 'Envoyer', threadSending: 'Envoi…', threadError: 'Envoi impossible, réessayez.', threadRate: 'Trop de messages, patientez un instant.',
      overall: 'Total', remaining: 'restant', avgSpeed: 'moy.', currentFiles: 'En cours', alreadySent: 'déjà envoyé ✓', resumedFrom: 'reprise depuis', duplicateFound: 'Doublon détecté : {name}\n1 = Remplacer l’existant\n2 = Conserver les deux\n3 = Ignorer', duplicateFoundReject: 'Doublon détecté : {name}\nLa politique du lien interdit de conserver une deuxième copie.\nOK = Remplacer l’existant · Annuler = Ignorer', duplicateChecking: 'vérification du doublon…', duplicateIgnored: 'doublon ignoré', duplicateReplace: 'remplacement…', duplicateKeep: 'conserver les deux',
      proxyWarn: '⚠ L’envoi a échoué après plusieurs tentatives. Si le serveur est derrière un reverse proxy (Nginx, Traefik, Apache…), vérifiez sa configuration : mise en tampon des requêtes désactivée et limites de taille/délai suffisantes pour les gros fichiers.',
    },
    en: {
      waiting: 'waiting', done: 'sent ✓', error: 'error ✗', blocked: 'revoked ✗',
      resuming: 'resuming…', msgSent: 'Message sent ✓', s: 's', min: 'min',
      tooBig: 'too large', notAllowed: 'type not allowed', quotaFull: 'quota reached',
      infected: 'blocked (virus found) ✗',
      blockedExec: 'blocked (executable) ✗', storageCap: 'server storage full', senderReq: 'name required',
      maxFiles: 'file limit reached', maxPerUpload: 'per-upload limit reached', skipped: 'skipped', remove: 'Remove', filemsgPh: 'Message for this file (optional)',
      clearAll: 'Remove all', clearConfirm: 'Remove all {n} files from the list?', queued: '{n} file(s)',
      encrypting: 'encrypting…', encPassRequired: 'Enter the encryption passphrase.',
      encKeyMissing: 'Incomplete link: missing encryption key.', encNoCrypto: 'Encryption not supported by this browser.',
      threadTitle: '💬 Conversation', threadHint: 'Chat with the owner of this link.', threadEmpty: 'No messages yet.',
      threadYou: 'You', threadOwner: 'Recipient', threadName: 'Your name (optional)', threadPlaceholder: 'Write a message…',
      threadSend: 'Send', threadSending: 'Sending…', threadError: 'Could not send, try again.', threadRate: 'Too many messages, please wait a moment.',
      overall: 'Total', remaining: 'remaining', avgSpeed: 'avg.', currentFiles: 'Current', alreadySent: 'already sent ✓', resumedFrom: 'resume from', duplicateFound: 'Duplicate found: {name}\n1 = Replace existing\n2 = Keep both\n3 = Ignore', duplicateFoundReject: 'Duplicate found: {name}\nThis link policy does not allow a second copy.\nOK = Replace existing · Cancel = Ignore', duplicateChecking: 'checking duplicate…', duplicateIgnored: 'duplicate ignored', duplicateReplace: 'replacing…', duplicateKeep: 'keep both',
      proxyWarn: '⚠ The upload failed after several attempts. If the server is behind a reverse proxy (Nginx, Traefik, Apache…), check its configuration: disable request buffering and allow large enough body-size / timeout limits for big files.',
    },
    es: {
      waiting: 'en espera', done: 'enviado ✓', error: 'error ✗', blocked: 'revocado ✗',
      resuming: 'reanudando…', msgSent: 'Mensaje enviado ✓', s: 's', min: 'min',
      tooBig: 'demasiado grande', notAllowed: 'tipo no permitido', quotaFull: 'cuota alcanzada',
      infected: 'bloqueado (virus detectado) ✗',
      blockedExec: 'bloqueado (ejecutable) ✗', storageCap: 'almacenamiento lleno', senderReq: 'nombre requerido',
      maxFiles: 'límite de archivos', maxPerUpload: 'límite por envío', skipped: 'omitido', remove: 'Quitar', filemsgPh: 'Mensaje para este archivo (opcional)',
      clearAll: 'Quitar todo', clearConfirm: '¿Quitar los {n} archivos de la lista?', queued: '{n} archivo(s)',
      encrypting: 'cifrando…', encPassRequired: 'Introduce la frase de cifrado.',
      encKeyMissing: 'Enlace incompleto: falta la clave de cifrado.', encNoCrypto: 'Cifrado no compatible con este navegador.',
      threadTitle: '💬 Conversación', threadHint: 'Chatea con el destinatario de este enlace.', threadEmpty: 'Aún no hay mensajes.',
      threadYou: 'Tú', threadOwner: 'Destinatario', threadName: 'Tu nombre (opcional)', threadPlaceholder: 'Escribe un mensaje…',
      threadSend: 'Enviar', threadSending: 'Enviando…', threadError: 'No se pudo enviar, inténtalo de nuevo.', threadRate: 'Demasiados mensajes, espera un momento.',
      overall: 'Total', remaining: 'restante', avgSpeed: 'prom.', currentFiles: 'En curso', alreadySent: 'ya enviado ✓', resumedFrom: 'reanudar desde', duplicateFound: 'Duplicado detectado: {name}\n1 = Reemplazar existente\n2 = Conservar ambos\n3 = Ignorar', duplicateFoundReject: 'Duplicado detectado: {name}\nLa política del enlace no permite una segunda copia.\nAceptar = Reemplazar existente · Cancelar = Ignorar', duplicateChecking: 'comprobando duplicado…', duplicateIgnored: 'duplicado omitido', duplicateReplace: 'reemplazando…', duplicateKeep: 'conservar ambos',
      proxyWarn: '⚠ El envío falló tras varios intentos. Si el servidor está detrás de un proxy inverso (Nginx, Traefik, Apache…), revisa su configuración: desactiva el almacenamiento en búfer de las peticiones y permite límites de tamaño/tiempo suficientes para archivos grandes.',
    },
  };
  var t = function (k) { return (T[lang] || T.en)[k]; };
  var token = location.pathname.split('/')[2] || '';
  var cfg = window.DX_INBOX || {};
  var allow = (cfg.allowExt || []).map(function (e) { return String(e).toLowerCase(); });
  var block = (cfg.blockExt || []).map(function (e) { return String(e).toLowerCase(); });

  // Read by the language selector (pageShell): while true, a click on a
  // language link does not navigate immediately, so the ongoing upload isn't cut.
  window.__dxTransferActive = false;

  // Navigation guard while a transfer is running. We own this here (rather than
  // relying only on the page-shell's per-link handler) so it is reliable:
  //  • language links are intercepted in the CAPTURE phase and deferred until the
  //    upload finishes (reception.js then navigates to __dxPendingLangUrl);
  //  • any other navigation (refresh, back button, tab close) triggers the
  //    browser's "leave site?" confirmation so the transfer isn't cut by accident.
  document.addEventListener('click', function (e) {
    if (!window.__dxTransferActive) return;
    var a = e.target && e.target.closest && e.target.closest('.langsel a[data-lang]');
    if (!a) return;
    e.preventDefault();
    e.stopImmediatePropagation(); // don't let the page-shell handler run too
    try {
      document.cookie = 'lang=' + a.getAttribute('data-lang') + '; Path=/; Max-Age=31536000; SameSite=Lax';
    } catch (_) {}
    window.__dxPendingLangUrl = a.getAttribute('href');
    var links = document.querySelectorAll('.langsel a[data-lang]');
    Array.prototype.forEach.call(links, function (b) { b.classList.remove('pending'); b.removeAttribute('title'); });
    a.classList.add('pending');
    var selEl = document.querySelector('.langsel');
    var pmsg = selEl ? selEl.getAttribute('data-lang-pending-msg') : '';
    if (pmsg) a.setAttribute('title', pmsg);
  }, true); // capture phase → runs before the anchor's own handler

  window.addEventListener('beforeunload', function (e) {
    if (!window.__dxTransferActive) return;
    e.preventDefault();
    e.returnValue = ''; // required for the confirmation prompt in most browsers
    return '';
  });

  var input = document.getElementById('up-input');
  var inputDir = document.getElementById('up-input-dir');
  var drop = document.getElementById('up-drop');
  var list = document.getElementById('up-list');
  var sendBtn = document.getElementById('up-send');
  var pickFilesBtn = document.getElementById('up-pick-files');
  var pickDirBtn = document.getElementById('up-pick-dir');
  var newFolderBtn = document.getElementById('up-new-folder');
  var folderCurrent = document.getElementById('up-folder-current');
  var listTools = document.getElementById('up-list-tools');
  var listCount = document.getElementById('up-list-count');
  var clearBtn = document.getElementById('up-clear');
  var overall = document.getElementById('up-overall');
  if (!input || !sendBtn || !list) return;

  var items = [];
  var batchStartedAt = 0;
  var uploadFolder = '';
  var folderStrings = cfg.folderStrings || {};

  function destinationPath(rel) {
    return uploadFolder ? uploadFolder + '/' + String(rel || '').replace(/^\/+/, '') : String(rel || '');
  }

  // "Remove all": clears the whole queue at once. Reuses removeItem for each file,
  // so in-progress uploads are aborted and resume ids forgotten, exactly like the
  // per-file ✕. Shown only while the list has at least one file.
  if (clearBtn) {
    clearBtn.textContent = t('clearAll');
    clearBtn.addEventListener('click', function () {
      if (!items.length) return;
      var msg = t('clearConfirm').replace('{n}', items.length);
      if (!window.confirm(msg)) return;
      items.slice().forEach(function (it) { removeItem(it); });
    });
  }
  function updateListTools() {
    if (!listTools) return;
    if (items.length) {
      listTools.hidden = false;
      if (listCount) listCount.textContent = t('queued').replace('{n}', items.length);
    } else {
      listTools.hidden = true;
    }
  }

  function updateOverallProgress() {
    if (!overall) return;
    var active = items.filter(function (it) { return it.state !== 'skipped' && it.state !== 'cancelled'; });
    if (!active.length) { overall.hidden = true; overall.textContent = ''; return; }
    var total = active.reduce(function (n,it) { return n + Math.max(0, Number(it.upSize != null ? it.upSize : it.file.size) || 0); }, 0);
    var sent = active.reduce(function (n,it) { var size=Math.max(0,Number(it.upSize != null ? it.upSize : it.file.size)||0); return n + (it.state === 'done' ? size : Math.min(size, Math.max(0,Number(it.sentBytes)||0))); }, 0);
    var remain = Math.max(0,total-sent), now=Date.now();
    var sessionSent = active.reduce(function (n,it) {
      var size=Math.max(0,Number(it.upSize != null ? it.upSize : it.file.size)||0);
      var current=it.state === 'done' ? size : Math.min(size,Math.max(0,Number(it.sentBytes)||0));
      return n + Math.max(0, current - Math.min(size, Math.max(0, Number(it.sessionBaseBytes)||0)));
    },0);
    var avg = batchStartedAt && now>batchStartedAt && sessionSent>0 ? sessionSent/((now-batchStartedAt)/1000) : active.reduce(function(n,it){return n+(Number(it.instantBps)||0);},0);
    var pct = total ? Math.min(100,Math.round(sent/total*100)) : 100;
    var current = active.filter(function(it){return it.state==='sending';}).map(function(it){return it.file&&it.file.name||it.upName||'';}).filter(Boolean).slice(0,3);
    overall.hidden=false; overall.innerHTML='';
    var title=document.createElement('strong'); title.textContent=t('overall')+' · '+pct+'%';
    var detail=document.createElement('span'); detail.textContent=(current.length?t('currentFiles')+' : '+current.join(', ')+' · ':'')+fmtBytes(sent)+' / '+fmtBytes(total)+' · '+t('remaining')+' '+fmtBytes(remain)+(avg>0?' · '+t('avgSpeed')+' '+fmtBytes(avg)+'/s'+(remain>0?' · '+fmtEta(remain/avg):''):'');
    var bar=document.createElement('div'); bar.className='up-overall-bar'; var fill=document.createElement('i'); fill.style.width=pct+'%'; bar.appendChild(fill); overall.append(title,detail,bar);
  }

  function fmtBytes(b) {
    if (b == null || isNaN(b)) return '';
    var u = lang === 'fr' ? ['o', 'Ko', 'Mo', 'Go', 'To'] : ['B', 'KB', 'MB', 'GB', 'TB'];
    var n = b, i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return n.toFixed(i ? 1 : 0) + ' ' + u[i];
  }
  function fmtEta(sec) {
    sec = Math.max(0, Math.ceil(sec));
    var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    return '~' + pad(h) + ':' + pad(m) + ':' + pad(s);
  }
  // Same unit set the server uses for the quota line (formatBytes in
  // server.js), kept separate from fmtBytes above so a live refresh doesn't
  // suddenly switch the quota text to localized units mid-page.
  function fmtBytesPlain(b) {
    if (b == null || isNaN(b)) return '—';
    var u = ['B', 'KB', 'MB', 'GB', 'TB'];
    var n = b, i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return n.toFixed(i ? 1 : 0) + ' ' + u[i];
  }
  // Refreshes the "X files left / quota left" line right after a file is
  // accepted, using the authoritative counters the server just returned
  // (covers every visitor on this link, not just files sent from this tab).
  function updateLimits(resp) {
    if (resp.filesReceived != null) {
      cfg.filesReceived = resp.filesReceived;
      var elF = document.getElementById('up-limit-files');
      if (elF && cfg.maxFiles > 0 && cfg.limitFilesTpl) {
        var leftF = Math.max(0, cfg.maxFiles - cfg.filesReceived);
        elF.textContent = cfg.limitFilesTpl.replace('{v}', leftF).replace('{t}', cfg.maxFiles);
      }
    }
    if (resp.bytesReceived != null) {
      cfg.bytesReceived = resp.bytesReceived;
      var elQ = document.getElementById('up-limit-quota');
      if (elQ && cfg.maxTotalBytes > 0 && cfg.limitQuotaTpl) {
        var leftQ = Math.max(0, cfg.maxTotalBytes - cfg.bytesReceived);
        elQ.textContent = cfg.limitQuotaTpl.replace('{v}', fmtBytesPlain(leftQ)).replace('{t}', fmtBytesPlain(cfg.maxTotalBytes));
      }
    }
  }
  function el(tag, cls, txt) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  }
  function extOf(name) {
    var b = String(name || '').split('/').pop();
    var i = b.lastIndexOf('.');
    return i > 0 ? b.slice(i + 1).toLowerCase() : '';
  }

  // Cumulative usage already accepted in this batch (waiting or sent) — lets us
  // pre-check the quota and file count as the visitor keeps adding files.
  function acceptedSoFar() {
    var bytes = 0, count = 0;
    items.forEach(function (it) {
      if (it.state === 'waiting' || it.state === 'sending' || it.state === 'done') {
        bytes += it.file.size || 0; count += 1;
      }
    });
    return { bytes: bytes, count: count };
  }

  // Returns a rejection reason key, or null if the file is acceptable.
  function rejectReason(file) {
    var ext = extOf(file.name);
    if (block.length && block.indexOf(ext) !== -1) return 'notAllowed';
    if (allow.length && allow.indexOf(ext) === -1) return 'notAllowed';
    if (cfg.maxFileBytes > 0 && file.size > cfg.maxFileBytes) return 'tooBig';
    var acc = acceptedSoFar();
    if (cfg.maxFiles > 0 && (cfg.filesReceived || 0) + acc.count >= cfg.maxFiles) return 'maxFiles';
    // Cap the number of files a visitor may queue in one deposit. This
    // counts only files added in this page session (not the link's cumulative total),
    // guiding the visitor before they send; maxFiles / maxFilesPerSender stay the
    // server-authoritative hard caps.
    if (cfg.maxFilesPerUpload > 0 && acc.count >= cfg.maxFilesPerUpload) return 'maxPerUpload';
    if (cfg.maxTotalBytes > 0 &&
        (cfg.bytesReceived || 0) + acc.bytes + (file.size || 0) > cfg.maxTotalBytes) return 'quotaFull';
    return null;
  }

  // Optional sender name, sent with each upload so the server files
  // the deposit under a per-sender subfolder (only when the link enables it).
  var senderEl = document.getElementById('up-sender');
  function senderParam() {
    // Send the visitor's name whenever the link groups by sender OR
    // requires a name (the server rejects a required-name upload without it).
    if (!cfg.groupBySender && !cfg.requireSenderName) return '';
    var v = senderEl ? String(senderEl.value || '').trim() : '';
    return v ? '&sender=' + encodeURIComponent(v) : '';
  }
  // Block sending until a required name is provided.
  function senderNameMissing() {
    if (!cfg.requireSenderName) return false;
    return !(senderEl && String(senderEl.value || '').trim());
  }

  function folderErrorText(code) {
    if (code === 'invalid-folder') return folderStrings.invalid || folderStrings.fail || 'Invalid folder name.';
    if (code === 'folder-exists') return folderStrings.exists || folderStrings.fail || 'Folder already exists.';
    return folderStrings.fail || 'Could not create the folder.';
  }

  if (newFolderBtn) newFolderBtn.addEventListener('click', function () {
    if (window.__dxTransferActive) {
      window.alert(folderStrings.busy || folderStrings.fail || 'Wait for the upload to finish.');
      return;
    }
    var name = window.prompt(folderStrings.prompt || 'New folder name:');
    if (name == null) return;
    name = String(name).trim();
    if (!name) return;
    newFolderBtn.disabled = true;
    var sender = senderParam();
    var suffix = sender ? '?' + sender.slice(1) : '';
    fetch('/u/' + encodeURIComponent(token) + '/folder' + suffix, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parent: '', name: name }),
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (!r.ok) { var e = new Error('folder'); e.code = data.error || ''; throw e; }
        return data;
      });
    }).then(function (data) {
      uploadFolder = data.path || data.name || name;
      if (folderCurrent) {
        folderCurrent.hidden = false;
        folderCurrent.textContent = (folderStrings.destination || 'Destination: {path}').replace('{path}', uploadFolder);
      }
      // The sender/date prefix is part of the server destination. Keep it stable
      // after the folder is created so files cannot land in a different tree.
      if (senderEl) senderEl.disabled = true;
    }).catch(function (e) {
      window.alert(folderErrorText(e && e.code));
    }).then(function () {
      newFolderBtn.disabled = false;
    });
  });

  var msgEl = document.getElementById('up-message');
  var msgLabelEl = document.querySelector('.up-msg-label');
  var msgLabelText = msgLabelEl ? msgLabelEl.textContent : '';

  function refreshBtn() {
    var hasMsg = !!(msgEl && msgEl.value.trim());
    sendBtn.disabled = !(items.some(function (it) { return it.state === 'waiting'; }) || hasMsg);
    updateListTools();
    updateOverallProgress();
  }

  // Posts the visitor's optional message (once) before the files are uploaded.
  function sendMessageIfAny() {
    var text = msgEl ? msgEl.value.trim() : '';
    if (!text) return Promise.resolve();
    return fetch('/u/' + encodeURIComponent(token) + '/message', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ message: text }),
    }).then(function (r) {
      if (r.ok) {
        msgEl.value = '';
        if (msgLabelEl) msgLabelEl.textContent = t('msgSent');
      }
    }).catch(function () {});
  }

  // Posts a per-file message once its file has been received, tagged with the name.
  function sendFileMessage(it) {
    var input = it.msgInput;
    var text = input ? String(input.value || '').trim() : '';
    if (!text) return;
    fetch('/u/' + encodeURIComponent(token) + '/message', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ message: text, file: it.messagePath || destinationPath(it.relPath) }),
    }).then(function (r) {
      if (r.ok && input) { input.value = ''; input.disabled = true; input.placeholder = t('msgSent'); }
    }).catch(function () {});
  }

  if (msgEl) {
    msgEl.addEventListener('input', function () {
      if (msgLabelEl && msgLabelEl.textContent !== msgLabelText) msgLabelEl.textContent = msgLabelText;
      refreshBtn();
    });
  }

  // entries: [{ file, relPath }]
  function addEntries(entries) {
    entries.forEach(function (entry) {
      var f = entry.file;
      var relPath = entry.relPath || f.name;
      var reason = rejectReason(f);

      var row = el('div', 'uprow' + (reason ? ' skip' : ''));
      var main = el('div', 'upmain');
      var top = el('div', 'uptop');
      var status = el('span', 'upstatus', reason ? t(reason) : t('waiting'));
      if (reason) status.className = 'upstatus err';
      top.appendChild(el('span', 'upname', relPath));
      top.appendChild(status);
      var bar = el('div', 'upbar');
      var fill = el('i');
      bar.appendChild(fill);
      var meta = el('div', 'upmeta');
      var speed = el('span', 'upspeed');
      var eta = el('span', 'upeta');
      meta.appendChild(el('span', 'upsize', fmtBytes(f.size)));
      meta.appendChild(speed);
      meta.appendChild(eta);
      main.appendChild(top);
      if (!reason) main.appendChild(bar);
      main.appendChild(meta);
      row.appendChild(el('span', 'upicon', relPath.indexOf('/') !== -1 ? '🗂️' : '📄'));
      row.appendChild(main);

      var item = {
        file: f, relPath: relPath, row: row, fill: fill, status: status,
        speed: speed, eta: eta, xhr: null, xhrs: new Set(), state: reason ? 'skipped' : 'waiting', sentBytes: 0, sessionBaseBytes: 0, instantBps: 0, avgBps: 0, startedAt: 0, sha256: '', duplicateAction: '',
      };

      // Optional per-file message (sent once the file is received).
      if (!reason) {
        var fmsg = el('input', 'upmsg');
        fmsg.type = 'text';
        fmsg.maxLength = 2000;
        fmsg.placeholder = t('filemsgPh');
        main.appendChild(fmsg);
        item.msgInput = fmsg;
      }

      // Remove/cancel button — active in any state. For an in-progress upload it
      // aborts the request, which makes the server delete the incomplete file.
      var rm = el('button', 'upcancel', '✕');
      rm.type = 'button';
      rm.title = t('remove');
      rm.setAttribute('aria-label', t('remove'));
      rm.addEventListener('click', function () { removeItem(item); });
      row.appendChild(rm);

      list.appendChild(row);
      items.push(item);
    });
    refreshBtn();
  }

  // Removes a file from the list at any time. An in-progress upload is aborted
  // (the server then discards the partial file); waiting files are simply
  // dropped so the send loop skips them.
  function removeItem(it) {
    var wasSending = it.state === 'sending';
    it.state = 'cancelled';
    if (it.xhrs && it.xhrs.size) {
      it.xhrs.forEach(function (x) { try { x.abort(); } catch (_) {} });
      it.xhrs.clear();
    } else if (wasSending && it.xhr) {
      try { it.xhr.abort(); } catch (_) {}
    }
    if (wasSending && it.upId) {
      try {
        fetch('/u/' + encodeURIComponent(token) + '/upload-cancel?id=' + encodeURIComponent(it.upId), {
          method: 'POST', credentials: 'same-origin', keepalive: true,
        }).catch(function () {});
      } catch (_) {}
    }
    clearUploadId(it); // forget the resume id so it won't auto-resume later
    var idx = items.indexOf(it);
    if (idx !== -1) items.splice(idx, 1);
    if (it.row && it.row.parentNode) it.row.parentNode.removeChild(it.row);
    refreshBtn();
  }

  function filesToEntries(fileList) {
    var out = [];
    for (var i = 0; i < fileList.length; i++) {
      var f = fileList[i];
      out.push({ file: f, relPath: f.webkitRelativePath || f.name });
    }
    return out;
  }

  input.addEventListener('change', function () { addEntries(filesToEntries(input.files)); input.value = ''; });
  if (inputDir) {
    inputDir.addEventListener('change', function () { addEntries(filesToEntries(inputDir.files)); inputDir.value = ''; });
  }
  if (pickFilesBtn) pickFilesBtn.addEventListener('click', function () { input.click(); });
  if (pickDirBtn && inputDir) pickDirBtn.addEventListener('click', function () { inputDir.click(); });

  // --- Drag & drop, including whole folders (webkitGetAsEntry traversal) ---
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
              var next = all.map(function (e) { return walkEntry(e, prefix + entry.name + '/', out); });
              Promise.all(next).then(function () { resolve(); });
            } else {
              all = all.concat(Array.prototype.slice.call(batch));
              read(); // readEntries returns at most 100 entries per call
            }
          }, function () { resolve(); });
        })();
      } else { resolve(); }
    });
  }

  if (drop) {
    ['dragover', 'dragenter'].forEach(function (ev) {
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
          else if (dt.files && dt.files.length) addEntries(filesToEntries(dt.files));
        });
      } else if (dt.files && dt.files.length) {
        addEntries(filesToEntries(dt.files));
      }
    });
  }

  function clearMeta(it) { it.speed.textContent = ''; it.eta.textContent = ''; }

  function serverReasonText(code) {
    if (code === 'ext-blocked' || code === 'ext-not-allowed') return t('notAllowed');
    if (code === 'file-too-large' || code === 'too-large') return t('tooBig');
    if (code === 'quota-full') return t('quotaFull');
    if (code === 'storage-cap') return t('storageCap');
    if (code === 'max-files') return t('maxFiles');
    if (code === 'infected') return t('infected');
    if (code === 'content-blocked') return t('blockedExec');
    if (code === 'sender-required') return t('senderReq');
    if (code === 'revoked' || code === 'locked' || code === 'stopped' || code === 'access-denied' || code === 'security-link-suspended') return t('blocked');
    return t('error');
  }

  // --- Resumable uploads -------------------------------------------------
  // A stable upload id (kept in localStorage, keyed by token + path + size +
  // mtime) lets an interrupted transfer resume from the server-side offset,
  // even after a page reload. Ids match the server's /^[A-Za-z0-9_-]{6,64}$/.
  var LS_PREFIX = 'dxup:';
  var LS_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
  var LS_MAX_KEYS = 200;
  var RESUME_ATTEMPTS = 10; // consecutive retries without progress before giving up
  var CHUNK_SIZE = 8 * 1024 * 1024; // initial per-request upload chunk (bounded for proxies)
  var MAX_ADAPTIVE_CHUNK_SIZE = 16 * 1024 * 1024; // ramp up on fast sustained WAN transfers
  var MIN_CHUNK_SIZE = 256 * 1024;
  var CHUNK_TIMEOUT_MS = 180000;
  var IS_MOBILE = /Android|iPhone|iPad|iPod|Mobile/i.test((navigator && navigator.userAgent) || '');
  var MAX_UPLOAD_STREAMS = (IS_MOBILE || (navigator && navigator.deviceMemory && navigator.deviceMemory <= 2)) ? 3 : 6;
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

  function parseStoredUploadId(raw) {
    if (!raw) return null;
    var parts = String(raw).split('|');
    var id = parts[0];
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(id)) return null;
    var ts = parts.length > 1 ? Number(parts[1]) : 0;
    return { id: id, ts: isFinite(ts) && ts > 0 ? ts : 0 };
  }
  function pruneUploadIds() {
    try {
      var now = Date.now(), entries = [];
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (!k || k.indexOf(LS_PREFIX) !== 0) continue;
        var parsed = parseStoredUploadId(localStorage.getItem(k));
        if (!parsed || (parsed.ts > 0 && now - parsed.ts > LS_MAX_AGE_MS)) {
          entries.push({ key: k, remove: true, ts: 0 });
        } else {
          entries.push({ key: k, remove: false, ts: parsed.ts });
        }
      }
      var kept = [];
      for (var j = 0; j < entries.length; j++) {
        if (entries[j].remove) localStorage.removeItem(entries[j].key);
        else kept.push(entries[j]);
      }
      if (kept.length > LS_MAX_KEYS) {
        kept.sort(function (a, b) { return a.ts - b.ts; });
        for (var m = 0; m < kept.length - LS_MAX_KEYS; m++) localStorage.removeItem(kept[m].key);
      }
    } catch (_) {}
  }
  pruneUploadIds();

  function lsKeyFor(it) {
    return LS_PREFIX + token + '|' + destinationPath(it.relPath) + '|' + it.file.size + '|' + (it.file.lastModified || 0) + '|' + (it.resumeFingerprint || 'nofp');
  }
  function genUploadId() {
    var alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    var arr = null;
    if (window.crypto && crypto.getRandomValues) { arr = new Uint8Array(24); crypto.getRandomValues(arr); }
    var out = '';
    for (var i = 0; i < 24; i++) out += alpha[(arr ? arr[i] : Math.floor(Math.random() * 256)) & 63];
    return out;
  }
  function uploadIdFor(it) {
    var key = lsKeyFor(it);
    it.lsKey = key;
    var parsed = null;
    try { parsed = parseStoredUploadId(localStorage.getItem(key)); } catch (_) {}
    var id = parsed && parsed.id;
    if (!id) {
      id = genUploadId();
      try { localStorage.setItem(key, id + '|' + Date.now()); } catch (_) {}
      it.resumeCandidate = false; // brand-new id → the server holds nothing for it yet
    } else {
      try { localStorage.setItem(key, id + '|' + Date.now()); } catch (_) {}
      it.resumeCandidate = true; // a prior attempt (this session or before a reload) may have a .part
    }
    return id;
  }
  function clearUploadId(it) {
    try { if (it.lsKey) localStorage.removeItem(it.lsKey); } catch (_) {}
  }

  // Asks the server how many bytes (and which byte ranges) it holds and whether
  // that upload id was fully committed. A full-size .part is NOT the same thing
  // as a completed receipt.
  function fetchUploadStatus(id) {
    return fetch('/u/' + encodeURIComponent(token) + '/upload-status?id=' + encodeURIComponent(id), {
      credentials: 'same-origin', cache: 'no-store',
    }).then(function (r) {
      if (!r.ok) return { ok: false, offset: null, receivedBytes: 0, ranges: null, parallelUpload: false, complete: false, finalizing: false, failed: false, error: '', response: null };
      return r.json().then(function (d) {
        var off = Math.max(0, Number(d && d.offset) || 0);
        return {
          ok: true,
          offset: off,
          receivedBytes: Math.max(off, Number(d && d.receivedBytes) || 0),
          ranges: Array.isArray(d && d.ranges) ? d.ranges : (off > 0 ? [[0, off]] : []),
          parallelUpload: !!(d && d.parallelUpload),
          complete: !!(d && d.complete),
          finalizing: !!(d && d.finalizing),
          failed: !!(d && d.failed),
          error: (d && d.error) || '',
          status: (d && d.status) || 0,
          response: d && d.response ? d.response : null,
        };
      });
    }).catch(function () { return { ok: false, offset: null, receivedBytes: 0, ranges: null, parallelUpload: false, complete: false, finalizing: false, failed: false, error: '', response: null }; });
  }

  // Fatal (non-resumable) server rejections: stop retrying and show the reason.
  function isFatalCode(code, status) {
    if (code === 'ext-blocked' || code === 'ext-not-allowed' || code === 'file-too-large' ||
      code === 'too-large' || code === 'quota-full' || code === 'storage-cap' || code === 'max-files' ||
      code === 'infected' || code === 'content-blocked' || code === 'sender-required' || code === 'hash-mismatch' || code === 'hash-failed' ||
      code === 'duplicate' || code === 'access-denied' || code === 'upload-id-conflict' || code === 'security-link-suspended' ||
      code === 'l3-independent-auth-required' || code === 'revoked' || code === 'locked' || code === 'stopped') {
      return true;
    }
    return status === 401 || status === 403;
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

  // --- End-to-end encryption (optional, when the reception link is encrypted) ---
  var ENC = (cfg.enc && cfg.enc.on) ? cfg.enc : null; // { on:true, mode:'key'|'pass' }
  var encCtxPromise = null;

  function linkKey() { var m = /[#&]k=([A-Za-z0-9\-_]+)/.exec(location.hash || ''); return m ? m[1] : ''; }

  // Resolves the encryption context once (key/passphrase). Rejects with a coded
  // Error ('nopass' | 'nokey' | 'nocrypto') the caller turns into a message.
  function ensureEncKey() {
    if (encCtxPromise) return encCtxPromise;
    if (!window.DXCrypto || !window.DXCrypto.available) return Promise.reject(new Error('nocrypto'));
    var C = window.DXCrypto;
    if (ENC.mode === 'pass') {
      var el = document.getElementById('up-passphrase');
      var pass = el ? el.value : '';
      if (!pass) return Promise.reject(new Error('nopass'));
      var salt = C.randomSalt();
      encCtxPromise = C.deriveKey(pass, salt).then(function (key) { return { mode: 'pass', key: key, salt: salt }; });
    } else {
      var k = linkKey();
      if (!k) return Promise.reject(new Error('nokey'));
      encCtxPromise = C.importRawKey(C.b64urlDecode(k)).then(function (key) { return { mode: 'key', key: key, salt: null }; });
    }
    return encCtxPromise;
  }

  function hexDigest(buf) { return Array.prototype.map.call(new Uint8Array(buf), function (b) { return b.toString(16).padStart(2,'0'); }).join(''); }
  var SHA256_MAX_BYTES = 64 * 1024 * 1024; // cap unsliced arrayBuffer() and serialize workers to prevent 1 GiB RAM spikes
  var sha256Queue = Promise.resolve();
  function sha256File(file) {
    if (!window.crypto || !crypto.subtle || !file || file.size > SHA256_MAX_BYTES) return Promise.resolve('');
    var run = sha256Queue.then(function () {
      return file.arrayBuffer().then(function (buf) { return crypto.subtle.digest('SHA-256', buf); }).then(hexDigest).catch(function () { return ''; });
    });
    sha256Queue = run.catch(function () {});
    return run;
  }
  function resumeFingerprint(file, fullSha) {
    if (fullSha) return Promise.resolve('sha-' + fullSha.slice(0, 32));
    if (!window.crypto || !crypto.subtle || !file || typeof file.slice !== 'function') return Promise.resolve('meta-' + file.size + '-' + (file.lastModified || 0));
    var sample = 64 * 1024, head = file.slice(0, Math.min(sample, file.size)), tail = file.slice(Math.max(0, file.size - sample), file.size);
    return Promise.all([head.arrayBuffer(), tail.arrayBuffer()]).then(function (parts) {
      var meta = new TextEncoder().encode(String(file.size) + ':' + String(file.lastModified || 0) + ':');
      var a = new Uint8Array(parts[0]), b = new Uint8Array(parts[1]), joined = new Uint8Array(meta.length + a.length + b.length);
      joined.set(meta, 0); joined.set(a, meta.length); joined.set(b, meta.length + a.length);
      return crypto.subtle.digest('SHA-256', joined).then(function (digest) { return 'sample-' + hexDigest(digest).slice(0, 32); });
    }).catch(function () { return 'meta-' + file.size + '-' + (file.lastModified || 0); });
  }
  function duplicatePreflight(it) {
    if (ENC || !it.sha256) return Promise.resolve('');
    it.status.textContent = t('duplicateChecking');
    return fetch('/u/' + encodeURIComponent(token) + '/duplicate-check?sha256=' + encodeURIComponent(it.sha256), { credentials:'same-origin', cache:'no-store' })
      .then(function (r) { return r.ok ? r.json() : { duplicate:false }; }).then(function (d) {
        if (!d || !d.duplicate) return '';
        if (d.policy === 'reject') {
          return window.confirm(t('duplicateFoundReject').replace('{name}', d.existingName || it.file.name)) ? 'replace' : 'ignore';
        }
        var answer = window.prompt(t('duplicateFound').replace('{name}', d.existingName || it.file.name), '3');
        if (answer === '1') return 'replace';
        if (answer === '2') return 'keep';
        return 'ignore';
      }).catch(function () { return ''; });
  }

  // Sets it.upBlob / it.upName / it.upSize / it.upId — the actual bytes to upload.
  // Plaintext: the file itself with a stable (resume-after-reload) id. Encrypted:
  // a DXE container with an opaque name and a fresh per-session id (re-encryption
  // after a reload would differ, so those uploads don't resume across reloads).
  function prepareUpload(it) {
    if (!ENC) {
      it.upBlob = it.file; it.upName = destinationPath(it.relPath); it.messagePath = it.upName; it.upSize = it.file.size;
      return sha256File(it.file).then(function (sha) {
        it.sha256 = sha || '';
        return resumeFingerprint(it.file, it.sha256);
      }).then(function (fingerprint) {
        it.resumeFingerprint = fingerprint || ''; it.upId = uploadIdFor(it);
        return duplicatePreflight(it);
      }).then(function (choice) { it.duplicateAction = choice || ''; if (choice === 'ignore') it.skipDuplicate = true; });
    }
    it.status.textContent = t('encrypting');
    it.status.className = 'upstatus';
    return ensureEncKey().then(function (ctx) {
      return window.DXCrypto.encryptFile(it.file, ctx.mode, {
        key: ctx.key, salt: ctx.salt,
        onProgress: function (f) { it.status.textContent = t('encrypting') + ' ' + Math.round(f * 100) + '%'; },
      });
    }).then(function (blob) {
      it.upBlob = blob;
      it.upName = destinationPath(genUploadId() + '.dxe'); // real name is encrypted inside the container
      it.messagePath = destinationPath(it.relPath);
      it.upSize = blob.size;
      it.upId = genUploadId(); // not persisted
      it.lsKey = null;
      it.resumeCandidate = false; // fresh per-session id → nothing to resume, skip the pre-flight
    });
  }

  function uploadOne(it) {
    if (it.state !== 'waiting') return Promise.resolve(); // removed before its turn
    it.state = 'sending';
    it.status.textContent = '0%';
    it.status.className = 'upstatus';
    return prepareUpload(it).then(function () {
      if (it.skipDuplicate) { it.state='skipped'; it.status.textContent=t('duplicateIgnored'); it.status.className='upstatus'; updateOverallProgress(); return; }
      return runUpload(it);
    }, function (err) {
      it.state = 'error';
      it.status.className = 'upstatus err';
      it.status.textContent =
        (err && err.message === 'nopass') ? t('encPassRequired')
        : (err && err.message === 'nokey') ? t('encKeyMissing')
        : (err && err.message === 'nocrypto') ? t('encNoCrypto')
        : t('error');
    });
  }

  function runUpload(it) {
    var id = it.upId;
    var size = it.upSize;
    var chunkSize = CHUNK_SIZE;
    var chunkCeil = MAX_ADAPTIVE_CHUNK_SIZE;
    var baseQs = '?path=' + encodeURIComponent(it.upName) +
      '&id=' + encodeURIComponent(id) + '&size=' + size + senderParam() +
      (it.sha256 ? '&sha256=' + encodeURIComponent(it.sha256) : '') +
      (it.duplicateAction ? '&duplicate=' + encodeURIComponent(it.duplicateAction) : '');

    // One POST attempt sending a single bounded sequential chunk starting at `offset`.
    function attempt(offset) {
      return acquireUploadSlot().then(function () {
        if (it.state === 'cancelled') { releaseUploadSlot(); return { cancelled: true }; }
        return new Promise(function (resolve) {
          var end = Math.min(size, offset + chunkSize);
          it.startTime = Date.now();
          var xhr = new XMLHttpRequest();
          it.xhr = xhr;
          if (it.xhrs) it.xhrs.add(xhr);
          var doneSlot = function (res) {
            if (it.xhrs) it.xhrs.delete(xhr);
            releaseUploadSlot();
            resolve(res);
          };
          xhr.open('POST', '/u/' + encodeURIComponent(token) + '/upload' + baseQs + '&offset=' + offset);
          xhr.timeout = CHUNK_TIMEOUT_MS;
          xhr.upload.onprogress = function (e) {
            if (!e.lengthComputable || it.state === 'cancelled') return;
            var sent = offset + e.loaded; it.sentBytes = sent;
            var p = size > 0 ? Math.round((sent / size) * 100) : 100;
            it.fill.style.width = p + '%'; it.status.textContent = p + '%';
            var elapsed = (Date.now() - it.startTime) / 1000;
            if (elapsed > 0.4) {
              var speed = e.loaded / elapsed; it.instantBps = speed;
              if (!it.startedAt) it.startedAt = Date.now();
              var totalElapsed = Math.max(.001,(Date.now()-it.startedAt)/1000);
              var sessionBytes = Math.max(0, sent - Math.max(0, Number(it.sessionBaseBytes)||0));
              it.avgBps = sessionBytes / totalElapsed;
              it.speed.textContent = '↑ ' + fmtBytes(speed) + '/s · ' + t('avgSpeed') + ' ' + fmtBytes(it.avgBps) + '/s';
              if (speed > 0 && sent < size) it.eta.textContent = fmtEta((size - sent) / speed);
            }
            updateOverallProgress();
          };
          xhr.onabort = function () { it.state = 'cancelled'; doneSlot({ cancelled: true }); };
          xhr.onload = function () {
            if (it.state === 'cancelled') return doneSlot({ cancelled: true });
            if (xhr.status >= 200 && xhr.status < 300) {
              var resp = null; try { resp = JSON.parse(xhr.responseText); } catch (_) {}
              if (xhr.status === 202 && resp && (resp.pending || resp.finalizing)) {
                return doneSlot({ pending: true });
              }
              return doneSlot({ done: true, resp: resp }); // 2xx only on the final chunk
            }
            var code = '', off = null, bodyRetryAfter = null;
            try {
              var j = JSON.parse(xhr.responseText) || {};
              code = j.error || '';
              if (j.offset != null) off = Number(j.offset);
              if (j.retryAfter != null) bodyRetryAfter = j.retryAfter;
            } catch (_) {}
            var retryAfterMs = parseRetryAfterMs(xhr.getResponseHeader && xhr.getResponseHeader('Retry-After'), bodyRetryAfter);
            if (xhr.status === 409) {
              if (isFatalCode(code, 409)) return doneSlot({ fatal: true, code: code });
              if (off != null && off > offset) return doneSlot({ progress: true, offset: off, elapsedMs: Date.now() - it.startTime });
              return doneSlot({ retry: true, offset: off, retryAfterMs: retryAfterMs });
            }
            if (xhr.status === 413) {
              if (code === 'file-too-large' || code === 'too-large') return doneSlot({ fatal: true, code: code });
              if (chunkSize > MIN_CHUNK_SIZE) return doneSlot({ retry: true, offset: null, shrink: true, retryAfterMs: retryAfterMs });
              return doneSlot({ fatal: true, code: code || 'too-large' });
            }
            if (isFatalCode(code, xhr.status)) return doneSlot({ fatal: true, code: code || ('http-' + xhr.status) });
            return doneSlot({ retry: true, offset: null, shrink: xhr.status >= 500, retryAfterMs: retryAfterMs });
          };
          xhr.onerror = function () {
            if (it.state === 'cancelled') return doneSlot({ cancelled: true });
            doneSlot({ retry: true, offset: null });
          };
          xhr.ontimeout = function () {
            if (it.state === 'cancelled') return doneSlot({ cancelled: true });
            doneSlot({ retry: true, offset: null, shrink: true });
          };
          xhr.send(it.upBlob.slice(offset, end));
        });
      });
    }

    function pollFinalization(resumeFn) {
      it.fill.style.width = '100%';
      it.speed.textContent = ''; it.eta.textContent = '';
      it.status.textContent = t('finalizing') || 'Finalizing…';
      var startedAt = Date.now(), missCount = 0;
      function tick() {
        if (it.state === 'cancelled') return Promise.resolve();
        return new Promise(function (res) { setTimeout(res, 2000); }).then(function () {
          if (it.state === 'cancelled') return;
          return fetchUploadStatus(id).then(function (st) {
            if (it.state === 'cancelled') return;
            if (!st.ok) {
              missCount++;
              if (missCount > 30 || Date.now() - startedAt > 30 * 60 * 1000) {
                clearMeta(it); it.state = 'error'; it.status.textContent = t('error'); it.status.className = 'upstatus err';
                return;
              }
              return tick();
            }
            missCount = 0;
            if (st.complete) return finishOk(st.response);
            if (st.finalizing) {
              if (Date.now() - startedAt > 30 * 60 * 1000) {
                clearMeta(it); it.state = 'error'; it.status.textContent = t('error'); it.status.className = 'upstatus err';
                return;
              }
              return tick();
            }
            if (st.failed) {
              clearMeta(it);
              if (isFatalCode(st.error, st.status)) clearUploadId(it);
              it.state = 'error';
              it.status.textContent = serverReasonText(st.error);
              it.status.className = 'upstatus err';
              return;
            }
            return resumeFn(st);
          });
        });
      }
      return tick();
    }

    function finishOk(resp) {
      clearMeta(it);
      // Keep the stable id: upload-status can confirm the completed receipt after a
      // reload, so already-finished files are skipped while unfinished ones resume.
      it.state = 'done'; it.sentBytes = size; it.instantBps = 0;
      it.fill.style.width = '100%';
      it.status.textContent = t('done');
      it.status.className = 'upstatus ok';
      if (resp) updateLimits(resp);
      updateOverallProgress();
      sendFileMessage(it);
    }
    function finishAlreadySent(resp) {
      clearMeta(it);
      it.state = 'done'; it.sentBytes = size; it.instantBps = 0;
      it.fill.style.width = '100%'; it.status.textContent = t('alreadySent'); it.status.className = 'upstatus ok';
      it.speed.textContent = ''; it.eta.textContent = ''; if (resp) updateLimits(resp); updateOverallProgress();
    }

    // Sequential chunk loop (used for small files <= 8 MiB or server fallback).
    function loop(offset, failures) {
      return attempt(offset).then(function (r) {
        if (r.cancelled) return;
        if (r.pending) return pollFinalization(function (st) { return loop(Math.min(st.offset || 0, size), 0); });
        if (r.done) return finishOk(r.resp);
        if (r.progress) {
          if (it.state === 'cancelled') return;
          if (r.elapsedMs < 2500 && chunkSize < chunkCeil) {
            chunkSize = Math.min(chunkCeil, chunkSize * 2);
          }
          var o = Math.min(r.offset, size);
          return loop(o, 0);
        }
        if (r.fatal) {
          clearMeta(it);
          clearUploadId(it);
          it.state = 'error';
          it.status.textContent = serverReasonText(r.code);
          it.status.className = 'upstatus err';
          return;
        }
        if (r.shrink && chunkSize > MIN_CHUNK_SIZE) {
          chunkSize = Math.max(MIN_CHUNK_SIZE, Math.floor(chunkSize / 2));
          chunkCeil = chunkSize;
        }
        var nextFailures = failures + 1;
        if (nextFailures > RESUME_ATTEMPTS) {
          clearMeta(it);
          it.state = 'error';
          it.status.textContent = t('error');
          it.status.className = 'upstatus err';
          showProxyWarning();
          return;
        }
        it.speed.textContent = ''; it.eta.textContent = '';
        it.status.textContent = t('resuming');
        var waitMs = backoffDelayMs(failures, r.retryAfterMs);
        return waitOnline(60000)
          .then(function () { return new Promise(function (res) { setTimeout(res, waitMs); }); })
          .then(function () {
            if (it.state === 'cancelled') return null;
            if (r.offset != null && r.offset < size) {
              return { ok: true, offset: Math.max(0, r.offset), complete: false, response: null };
            }
            return fetchUploadStatus(id);
          })
          .then(function (st) {
            if (!st || it.state === 'cancelled') return;
            var o = st.ok && st.offset != null ? Math.max(0, Math.min(Number(st.offset) || 0, size)) : offset;
            if (st.ok && st.complete && o >= size) return finishAlreadySent(st.response);
            return loop(o, nextFailures);
          });
      });
    }

    // Parallel positioned chunk pool (?parallel=1): opens up to MAX_UPLOAD_STREAMS
    // concurrent TCP streams across a single large file to saturate high-RTT WAN links.
    function runParallel(initialRanges) {
      var completedRanges = mergeRanges(initialRanges, null, null, size);
      var completedBytes = rangesBytes(completedRanges, size);
      var inFlightLoaded = Object.create(null);
      var samples = [{ t: Date.now(), b: completedBytes }];
      var lastUiAt = 0;
      var consecutiveErrors = 0;
      var stopReason = null;
      var pendingRanges = missingRanges(completedRanges, size);
      var retryQueue = [];
      var rangeIdx = 0;
      var nextCursor = pendingRanges.length ? pendingRanges[0][0] : size;

      function currentSent() {
        var extra = 0;
        for (var k in inFlightLoaded) extra += inFlightLoaded[k];
        return Math.min(size, completedBytes + extra);
      }
      function updateUi(force) {
        var now = Date.now();
        if (!force && now - lastUiAt < 180) return;
        lastUiAt = now;
        var sent = currentSent();
        it.sentBytes = sent;
        var p = size > 0 ? Math.min(100, Math.round((sent / size) * 100)) : 100;
        it.fill.style.width = p + '%';
        it.status.textContent = p + '%';
        samples.push({ t: now, b: sent });
        while (samples.length > 2 && now - samples[0].t > 3500) samples.shift();
        var oldest = samples[0];
        var dt = (now - oldest.t) / 1000;
        if (dt >= 0.4 && sent > oldest.b) {
          var speed = (sent - oldest.b) / dt;
          it.instantBps = speed;
          if (!it.startedAt) it.startedAt = now;
          var totalElapsed = Math.max(0.001, (now - it.startedAt) / 1000);
          var sessionBytes = Math.max(0, sent - Math.max(0, Number(it.sessionBaseBytes) || 0));
          it.avgBps = sessionBytes / totalElapsed;
          it.speed.textContent = '↑ ' + fmtBytes(speed) + '/s · ' + t('avgSpeed') + ' ' + fmtBytes(it.avgBps) + '/s';
          if (speed > 0 && sent < size) it.eta.textContent = fmtEta((size - sent) / speed);
        }
        updateOverallProgress();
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
          if (it.state === 'cancelled') return resolve({ cancelled: true });
          var key = slice.start + ':' + slice.end;
          var startedAt = Date.now();
          var xhr = new XMLHttpRequest();
          it.xhr = xhr;
          if (it.xhrs) it.xhrs.add(xhr);
          var cleanup = function () {
            delete inFlightLoaded[key];
            if (it.xhrs) it.xhrs.delete(xhr);
          };
          xhr.open('POST', '/u/' + encodeURIComponent(token) + '/upload' + baseQs + '&offset=' + slice.start + '&parallel=1');
          xhr.timeout = CHUNK_TIMEOUT_MS;
          xhr.upload.onprogress = function (e) {
            if (!e.lengthComputable || it.state === 'cancelled' || stopReason) return;
            inFlightLoaded[key] = e.loaded;
            updateUi(false);
          };
          xhr.onabort = function () { cleanup(); resolve({ cancelled: true }); };
          xhr.onload = function () {
            cleanup();
            if (it.state === 'cancelled') return resolve({ cancelled: true });
            if (xhr.status >= 200 && xhr.status < 300) {
              var resp = null; try { resp = JSON.parse(xhr.responseText); } catch (_) {}
              if (xhr.status === 202 && resp && (resp.pending || resp.finalizing)) {
                return resolve({ pending: true });
              }
              if (resp && resp.complete === false && resp.parallel) {
                return resolve({ chunkOk: true, elapsedMs: Date.now() - startedAt, ranges: resp.ranges });
              }
              return resolve({ done: true, resp: resp });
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
              return resolve({ fatal: true, code: code || 'too-large' });
            }
            if (isFatalCode(code, xhr.status)) return resolve({ fatal: true, code: code || ('http-' + xhr.status) });
            return resolve({ retry: true, shrink: xhr.status >= 500, retryAfterMs: retryAfterMs });
          };
          xhr.onerror = function () { cleanup(); resolve(it.state === 'cancelled' ? { cancelled: true } : { retry: true }); };
          xhr.ontimeout = function () { cleanup(); resolve(it.state === 'cancelled' ? { cancelled: true } : { retry: true, shrink: true }); };
          xhr.send(it.upBlob.slice(slice.start, slice.end));
        });
      }

      var workerCount = Math.min(MAX_UPLOAD_STREAMS, Math.max(2, Math.ceil(Math.max(1, size - completedBytes) / chunkSize)));
      function abortSiblingXhrs() {
        if (!it.xhrs || !it.xhrs.size) return;
        it.xhrs.forEach(function (x) { try { x.abort(); } catch (_) {} });
        it.xhrs.clear();
      }
      function worker() {
        if (stopReason || it.state === 'cancelled') return Promise.resolve();
        var slice = nextSlice();
        if (!slice) return Promise.resolve();
        return acquireUploadSlot().then(function () {
          if (stopReason || it.state === 'cancelled') { releaseUploadSlot(); return null; }
          return sendChunk(slice).then(function (r) { releaseUploadSlot(); return r; }, function (err) { releaseUploadSlot(); throw err; });
        }).then(function (r) {
          if (!r || stopReason || it.state === 'cancelled') return;
          if (r.cancelled) { stopReason = { cancelled: true }; return; }
          if (r.done) { stopReason = { done: true, resp: r.resp }; return; }
          if (r.pending) { stopReason = { pending: true }; return; }
          if (r.fallbackSequential) { stopReason = { fallbackSequential: true }; abortSiblingXhrs(); return; }
          if (r.fatal) { stopReason = { fatal: true, code: r.code }; abortSiblingXhrs(); return; }
          if (r.chunkOk) {
            consecutiveErrors = 0;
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
          consecutiveErrors++;
          if (slice.attempts > RESUME_ATTEMPTS || consecutiveErrors > RESUME_ATTEMPTS * 2) {
            stopReason = { exhausted: true };
            abortSiblingXhrs();
            return;
          }
          if (slice.end - slice.start > chunkSize) {
            for (var p = slice.start; p < slice.end; p += chunkSize) {
              retryQueue.push({ start: p, end: Math.min(slice.end, p + chunkSize), attempts: slice.attempts });
            }
          } else {
            retryQueue.push(slice);
          }
          var waitMs = backoffDelayMs(slice.attempts - 1, r.retryAfterMs);
          return waitOnline(60000)
            .then(function () { return new Promise(function (res) { setTimeout(res, waitMs); }); })
            .then(worker);
        });
      }

      var workers = [];
      for (var w = 0; w < workerCount; w++) workers.push(worker());
      return Promise.all(workers).then(function () {
        if (it.state === 'cancelled' || (stopReason && stopReason.cancelled)) return;
        if (stopReason && stopReason.done) return finishOk(stopReason.resp);
        if (stopReason && stopReason.pending) {
          return pollFinalization(function (st) { return runParallel(st.ranges || []); });
        }
        if (stopReason && stopReason.fatal) {
          clearMeta(it);
          clearUploadId(it);
          it.state = 'error';
          it.status.textContent = serverReasonText(stopReason.code);
          it.status.className = 'upstatus err';
          return;
        }
        if (stopReason && stopReason.exhausted) {
          clearMeta(it);
          it.state = 'error';
          it.status.textContent = t('error');
          it.status.className = 'upstatus err';
          showProxyWarning();
          return;
        }
        if (stopReason && stopReason.fallbackSequential) {
          return fetchUploadStatus(id).then(function (st) {
            if (it.state === 'cancelled') return;
            if (st.ok && st.complete) return finishAlreadySent(st.response);
            return loop(st.ok && st.offset != null ? Math.min(st.offset, size) : 0, 0);
          });
        }
        return fetchUploadStatus(id).then(function (st) {
          if (it.state === 'cancelled') return;
          if (st.ok && st.complete) return finishOk(st.response);
          if (st.ok && st.finalizing) return pollFinalization(function (s2) { return runParallel(s2.ranges || []); });
          var remaining = missingRanges(st.ok && st.ranges ? st.ranges : completedRanges, size);
          if (remaining.length) return runParallel(st.ok && st.ranges ? st.ranges : completedRanges);
          return loop(size, 0);
        });
      });
    }

    // Start from whatever the server already holds (covers resume-after-reload). A
    // brand-new id has nothing on the server, so skip the round-trip and start at 0;
    // if we're ever wrong the server replies 409 offset-mismatch and the loop resyncs.
    var startAt = it.resumeCandidate ? fetchUploadStatus(id) : Promise.resolve({ ok: true, offset: 0, receivedBytes: 0, ranges: [], parallelUpload: cfg.parallelUpload !== false, complete: false, response: null });
    return startAt.then(function (st) {
      if (it.state === 'cancelled') return;
      var received = st.ok ? Math.min(size, Math.max(Number(st.receivedBytes) || 0, Number(st.offset) || 0)) : 0;
      it.sentBytes = received; it.sessionBaseBytes = received; it.startedAt = Date.now();
      if (st.ok && st.complete && received >= size) return finishAlreadySent(st.response);
      if (st.ok && st.finalizing) {
        return pollFinalization(function (s2) {
          return (cfg.parallelUpload !== false && size > CHUNK_SIZE)
            ? runParallel(s2.ranges || [])
            : loop(Math.min(s2.offset || 0, size), 0);
        });
      }
      if (received > 0) { it.status.textContent = t('resumedFrom') + ' ' + fmtBytes(received); it.resumeWasUsed = true; }
      updateOverallProgress();
      if (cfg.parallelUpload !== false && size > CHUNK_SIZE) {
        return runParallel(st.ok && Array.isArray(st.ranges) ? st.ranges : []);
      }
      var o = st.ok && st.offset != null ? Math.min(Math.max(0, Number(st.offset) || 0), size) : 0;
      return loop(o, 0);
    });
  }

  // Shown once when a transfer gives up after all retries. Behind a reverse proxy
  // this is usually request buffering, or too-small body-size / timeout limits.
  function showProxyWarning() {
    if (document.getElementById('up-proxy-warn')) return;
    var w = document.createElement('div');
    w.id = 'up-proxy-warn';
    w.className = 'up-warn';
    w.textContent = t('proxyWarn');
    if (list && list.parentNode) list.parentNode.insertBefore(w, list);
    else if (sendBtn && sendBtn.parentNode) sendBtn.parentNode.insertBefore(w, sendBtn);
  }

  function encError(err) {
    window.__dxTransferActive = false;
    sendBtn.disabled = false;
    if (newFolderBtn) newFolderBtn.disabled = false;
    var msg = (err && err.message === 'nokey') ? t('encKeyMissing')
      : (err && err.message === 'nocrypto') ? t('encNoCrypto')
      : t('encPassRequired');
    var el = document.getElementById('enc-err');
    if (!el) { el = document.createElement('p'); el.id = 'enc-err'; el.className = 'err'; sendBtn.parentNode.insertBefore(el, sendBtn); }
    el.textContent = msg;
    var p = document.getElementById('up-passphrase');
    if (p && (!err || err.message === 'nopass')) p.focus();
  }

  // Upload several files at once. Sending strictly one-at-a-time serializes a
  // round-trip (or more) per file, which is slow for many files — especially with
  // network latency. A small pool overlaps them; the server keys each upload by its
  // own id (one .part + one per-id lock each), so concurrent DISTINCT files are safe.
  var UPLOAD_CONCURRENCY = 4;

  function startSend() {
    var el = document.getElementById('enc-err'); if (el) el.textContent = '';
    sendBtn.disabled = true;
    if (newFolderBtn) newFolderBtn.disabled = true;
    window.__dxTransferActive = true;
    batchStartedAt = Date.now(); updateOverallProgress();
    var pending = items.filter(function (it) { return it.state === 'waiting'; });
    var n = Math.max(1, Math.min(UPLOAD_CONCURRENCY, pending.length));
    // Attach the visitor's note first, then upload the files through a worker pool.
    sendMessageIfAny().then(function () {
      var idx = 0;
      function next() {
        if (idx >= pending.length) return Promise.resolve();
        var it = pending[idx++];
        return uploadOne(it).then(next); // each worker pulls the next queued file
      }
      var workers = [];
      for (var w = 0; w < n; w++) workers.push(next());
      return Promise.all(workers);
    }).then(function () {
      window.__dxTransferActive = false;
      if (newFolderBtn) newFolderBtn.disabled = false;
      refreshBtn();
      // A language change was requested during the upload: apply it now.
      if (window.__dxPendingLangUrl) {
        var url = window.__dxPendingLangUrl;
        window.__dxPendingLangUrl = null;
        location.href = url;
      }
    });
  }

  sendBtn.addEventListener('click', function () {
    // A required visitor name must be filled before anything is sent.
    if (senderNameMissing()) {
      window.alert(cfg.senderRequiredMsg || 'Please enter your name before sending.');
      if (senderEl) { try { senderEl.focus(); } catch (_) {} }
      return;
    }
    // For encrypted links, validate the key/passphrase up front so we don't fail
    // file-by-file. sendMessageIfAny() is not encrypted (it's a plain note).
    if (ENC && items.some(function (it) { return it.state === 'waiting'; })) {
      sendBtn.disabled = true;
      ensureEncKey().then(startSend, function (err) { encCtxPromise = null; encError(err); });
    } else {
      startSend();
    }
  });

  // Two-way reception thread. The visitor reads the running
  // conversation with the link owner and posts replies. Rendered only when the
  // link enables it. Every message is inserted via textContent (never innerHTML),
  // so a message can never inject markup.
  (function initThread() {
    if (!cfg.threadEnabled) return;
    var box = document.getElementById('up-thread');
    if (!box) return;
    var tk = cfg.token || token;
    var head = document.createElement('div'); head.className = 'up-thread-head';
    var h = document.createElement('h2'); h.textContent = t('threadTitle'); head.appendChild(h);
    var hint = document.createElement('p'); hint.className = 'muted sm'; hint.textContent = t('threadHint'); head.appendChild(hint);
    box.appendChild(head);
    var listEl = document.createElement('div'); listEl.className = 'up-thread-list'; box.appendChild(listEl);
    var form = document.createElement('div'); form.className = 'up-thread-form';
    var nameEl = document.createElement('input');
    nameEl.type = 'text'; nameEl.className = 'up-msg'; nameEl.maxLength = 80; nameEl.placeholder = t('threadName');
    if (senderEl && senderEl.value) nameEl.value = senderEl.value; // reuse the sender name if asked
    var textEl = document.createElement('textarea');
    textEl.className = 'up-msg'; textEl.rows = 2; textEl.maxLength = 2000; textEl.placeholder = t('threadPlaceholder');
    var sendEl = document.createElement('button');
    sendEl.type = 'button'; sendEl.className = 'btn sm up-thread-send'; sendEl.textContent = t('threadSend');
    form.appendChild(nameEl); form.appendChild(textEl); form.appendChild(sendEl);
    box.appendChild(form);
    box.hidden = false;

    var lastRenderKey = '';
    function pad(n) { return n < 10 ? '0' + n : '' + n; }
    function fmt(at) { try { var d = new Date(at); return pad(d.getHours()) + ':' + pad(d.getMinutes()); } catch (_) { return ''; } }
    function render(messages) {
      var key = messages.map(function (m) { return m.id; }).join(',');
      if (key === lastRenderKey) return;
      lastRenderKey = key;
      listEl.textContent = '';
      if (!messages.length) {
        var em = document.createElement('p'); em.className = 'muted sm up-thread-empty'; em.textContent = t('threadEmpty'); listEl.appendChild(em); return;
      }
      messages.forEach(function (m) {
        var row = document.createElement('div'); row.className = 'up-thread-msg ' + (m.from === 'owner' ? 'from-owner' : 'from-visitor');
        var meta = document.createElement('div'); meta.className = 'up-thread-meta';
        meta.textContent = (m.from === 'owner' ? t('threadOwner') : (m.name || t('threadYou'))) + ' · ' + fmt(m.at);
        var bodyEl = document.createElement('div'); bodyEl.className = 'up-thread-text'; bodyEl.textContent = m.text;
        row.appendChild(meta); row.appendChild(bodyEl); listEl.appendChild(row);
      });
      listEl.scrollTop = listEl.scrollHeight;
    }
    function load() {
      fetch('/u/' + encodeURIComponent(tk) + '/thread', { credentials: 'same-origin', cache: 'no-store' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) { if (d && Array.isArray(d.messages)) render(d.messages); })
        .catch(function () {});
    }
    var sending = false;
    function done(label) { sending = false; sendEl.disabled = false; sendEl.textContent = label; }
    function post() {
      if (sending) return;
      var text = String(textEl.value || '').trim();
      if (!text) return;
      sending = true; sendEl.disabled = true;
      var label = t('threadSend'); sendEl.textContent = t('threadSending');
      fetch('/u/' + encodeURIComponent(tk) + '/thread', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: String(nameEl.value || '').trim(), text: text })
      }).then(function (r) {
        if (r.status === 429) { window.alert(t('threadRate')); done(label); return; }
        if (!r.ok) throw new Error('post');
        return r.json().then(function (d) {
          if (d && Array.isArray(d.messages)) { textEl.value = ''; lastRenderKey = ''; render(d.messages); }
          done(label);
        });
      }).catch(function () { window.alert(t('threadError')); done(label); });
    }
    sendEl.addEventListener('click', post);
    textEl.addEventListener('keydown', function (e) { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); post(); } });
    load();
    // Poll while the tab is visible so an owner reply appears without a manual refresh.
    setInterval(function () { if (document.visibilityState !== 'hidden') load(); }, 12000);
  })();
})();
