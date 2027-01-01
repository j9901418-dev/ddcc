/* Discord Cloud Web — main app. Everything runs in the browser.
   The bot token never leaves this device except to discord.com. */
(function () {
  'use strict';
  const { fmtBytes, fmtDate, randomId, bytesToB64url, generateFileKey,
    encryptChunk, decryptChunk, encryptJsonWithPassword, decryptJsonWithPassword,
    signedUrlExpiry, canonicalCdnUrl, jsonToB64url } = window.DCW;

  const API = 'https://discord.com/api/v10';
  const LS = { cfg: 'dcw.config', files: 'dcw.files', settings: 'dcw.settings' };
  const $ = (id) => document.getElementById(id);

  let config = load(LS.cfg, null);            // {token, channelId, botName}
  let settings = load(LS.settings, { encrypt: true, chunkMB: 7.5, parallel: 3, worker: '' });
  let files = load(LS.files, []);             // manifests
  let sessionPassword = '';

  function load(k, dflt) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : dflt; } catch (e) { return dflt; } }
  function save(k, v) { localStorage.setItem(k, JSON.stringify(v)); }

  function toast(text) {
    const t = $('toast'); t.textContent = text; t.classList.add('show');
    clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 3200);
  }
  function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  /* ---------- Discord API ---------- */
  async function request(url, opts) {
    opts = opts || {};
    for (let attempt = 0; attempt < 6; attempt++) {
      const res = await fetch(url, {
        method: opts.method || 'GET',
        headers: opts.headers || {},
        body: opts.body
      });
      if (res.status === 429) {
        const j = await res.json().catch(() => ({}));
        await sleep(((j.retry_after || 2) + 0.3) * 1000);
        continue;
      }
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error('Discord ' + res.status + (j.message ? ': ' + j.message : ''));
      }
      return res.status === 204 ? null : res.json();
    }
    throw new Error('Discord rate limit — جرّب بعد شوي');
  }

  function api(path, opts) {
    opts = opts || {};
    opts.headers = Object.assign({ Authorization: 'Bot ' + config.token }, opts.headers || {});
    return request(API + path, opts);
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function uploadAttachment(filename, blob, content) {
    const form = new FormData();
    form.append('payload_json', JSON.stringify({
      content: content, attachments: [{ id: 0, filename: filename }]
    }));
    form.append('files[0]', blob, filename);
    const msg = await api('/channels/' + config.channelId + '/messages', { method: 'POST', body: form });
    const att = msg.attachments && msg.attachments[0];
    if (!att) throw new Error('Discord ما رجّع المرفق');
    return { messageId: msg.id, attachmentId: att.id, url: canonicalCdnUrl(att.url), size: att.size };
  }

  /* Fresh signed URLs for stored chunks (they expire after ~24h). */
  async function refreshUrls(chunks) {
    const urls = chunks.map((c) => c.u);
    const out = [];
    for (let i = 0; i < urls.length; i += 50) {
      const batch = urls.slice(i, i + 50);
      const j = await api('/attachments/refresh-urls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ attachment_urls: batch })
      });
      const map = {};
      (j.refreshed_urls || []).forEach((r) => { map[canonicalCdnUrl(r.original)] = r.refreshed; });
      batch.forEach((u) => out.push(map[canonicalCdnUrl(u)] || u));
    }
    return out;
  }

  /* Fetch a chunk. Discord's CDN allows CORS for the origin that uploaded it,
     so this works when you always use the same site address. */
  async function fetchChunk(url) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.arrayBuffer();
    } catch (e) {
      // Fallback: media proxy sometimes allows cross-origin reads.
      const alt = url.replace('cdn.discordapp.com', 'media.discordapp.net');
      if (alt !== url) {
        const res = await fetch(alt);
        if (res.ok) return await res.arrayBuffer();
      }
      throw new Error('تعذّر جلب جزء من Discord (' + e.message + '). ' +
        'إذا رفعت الملف من عنوان موقع مختلف، افتح نفس العنوان اللي رفعت منه.');
    }
  }

  /* ---------- Upload ---------- */
  async function uploadFile(file) {
    const chunkSize = Math.floor(settings.chunkMB * 1024 * 1024);
    const total = Math.max(1, Math.ceil(file.size / chunkSize));
    const id = randomId();
    const encrypted = !!settings.encrypt;
    const key = encrypted ? await generateFileKey() : '';
    const salt = encrypted ? bytesToB64url(crypto.getRandomValues(new Uint8Array(8))) : '';

    const box = document.createElement('div');
    box.className = 'upload';
    box.innerHTML = '<strong></strong> <span class="muted"></span>' +
      '<div class="progress"><div></div></div><small class="muted"></small>';
    box.querySelector('strong').textContent = '📤 ' + file.name;
    $('uploads').prepend(box);
    const bar = box.querySelector('.progress>div');
    const note = box.querySelector('small');
    const pct = box.querySelector('span');

    const chunks = new Array(total);
    let done = 0, next = 0, failed = null;
    async function worker() {
      while (next < total && !failed) {
        const i = next++;
        try {
          let data = await file.slice(i * chunkSize, (i + 1) * chunkSize).arrayBuffer();
          if (encrypted) data = await encryptChunk(key, salt, i, data);
          const name = 'part-' + String(i + 1).padStart(4, '0') + '.bin';
          chunks[i] = await uploadAttachment(name, new Blob([data]),
            '🧩 ' + file.name + ' — جزء ' + (i + 1) + '/' + total);
          done++;
          const p = Math.round(done / total * 100);
          bar.style.width = p + '%'; pct.textContent = p + '%';
          note.textContent = 'جزء ' + done + ' من ' + total + ' • ' + fmtBytes(file.size);
        } catch (e) { failed = e; }
      }
    }
    await Promise.all(Array.from({ length: Math.min(settings.parallel, total) }, worker));
    if (failed) {
      note.textContent = '❌ فشل الرفع: ' + failed.message;
      note.style.color = '#ff8a8d';
      throw failed;
    }

    const manifest = {
      v: 1, id, name: file.name, size: file.size,
      type: file.type || 'application/octet-stream',
      created: Date.now(), chunkSize, encrypted, key, salt,
      channelId: config.channelId,
      chunks: chunks.map((c) => ({ m: c.messageId, a: c.attachmentId, u: c.url, s: c.size }))
    };

    // Store the manifest in the channel too, so any browser can sync the list.
    note.textContent = 'حفظ فهرس الملف في القناة…';
    try {
      const payload = manifest;
      const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
      const saved = await uploadAttachment(id + '.dfc.json', blob, '📦 فهرس: ' + file.name);
      manifest.manifestMessageId = saved.messageId;
    } catch (e) {
      note.textContent = '⚠️ انرفع الملف، بس ما انحفظ فهرسه في القناة: ' + e.message;
    }

    files.unshift(manifest);
    save(LS.files, files);
    render();
    bar.style.width = '100%'; pct.textContent = '100%';
    note.textContent = '✅ تم — ' + total + ' جزء • ' + fmtBytes(file.size);
    setTimeout(() => box.remove(), 6000);
    toast('✅ انرفع ' + file.name);
  }

  /* ---------- Download / preview ---------- */
  async function downloadBlob(manifest, onProgress) {
    const urls = await refreshUrls(manifest.chunks);
    const parts = [];
    for (let i = 0; i < urls.length; i++) {
      let data = await fetchChunk(urls[i]);
      if (manifest.encrypted) data = await decryptChunk(manifest.key, manifest.salt, i, data);
      parts.push(data);
      if (onProgress) onProgress(i + 1, urls.length);
    }
    return new Blob(parts, { type: manifest.type });
  }

  async function doDownload(m) {
    toast('⬇️ جارٍ تجهيز ' + m.name + '…');
    try {
      const blob = await downloadBlob(m);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = m.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    } catch (e) { toast('❌ ' + e.message); }
  }

  let previewManifest = null;
  async function doPreview(m) {
    previewManifest = m;
    $('previewTitle').textContent = iconFor(m) + ' ' + m.name;
    $('previewBody').innerHTML = '<p class="muted">جارٍ التحميل وفك التشفير…</p>' +
      '<div class="progress"><div id="previewBar"></div></div>';
    $('previewDlg').showModal();
    try {
      const blob = await downloadBlob(m, (done, total) => {
        const bar = $('previewBar');
        if (bar) bar.style.width = Math.round(done / total * 100) + '%';
      });
      await window.DCWPreview.render($('previewBody'), m, blob);
    } catch (e) {
      $('previewBody').innerHTML = '<p class="msg err"></p>';
      $('previewBody').firstElementChild.textContent = e.message;
    }
  }

  /* ---------- Share ---------- */
  async function doShare(m) {
    toast('🔗 جارٍ تجهيز رابط المشاركة…');
    try {
      let payload, info;
      if (settings.worker) {
        payload = {
          v: 1, name: m.name, size: m.size, type: m.type,
          encrypted: m.encrypted, key: m.key, salt: m.salt,
          worker: settings.worker.replace(/\/$/, ''),
          channel: m.channelId || config.channelId,
          messages: m.chunks.map((c) => c.m)
        };
        info = 'رابط دائم عبر Share Worker — يشتغل طول ما الملف موجود في قناتك.';
      } else {
        const urls = await refreshUrls(m.chunks);
        const exp = signedUrlExpiry(urls[0]);
        payload = {
          v: 1, name: m.name, size: m.size, type: m.type,
          encrypted: m.encrypted, key: m.key, salt: m.salt,
          exp: exp, urls: urls
        };
        info = 'رابط مؤقت ينتهي ' + (exp ? fmtDate(exp) : 'بعد تقريبًا ٢٤ ساعة') +
          '. تقدر تولّد رابط جديد أي وقت، أو فعّل Share Worker من الإعدادات لمشاركة دائمة.';
        if (urls.length > 60) info += ' ملاحظة: الملف كبير، فالرابط طويل وقد ما يشتغل في بعض التطبيقات — الـ Worker أفضل هنا.';
      }
      const link = new URL('share.html', location.href).href + '#d=' + jsonToB64url(payload);
      $('shareInfo').textContent = m.name + ' • ' + fmtBytes(m.size) + ' — ' + info;
      $('shareLink').value = link;
      $('btnOpenShare').href = link;
      $('shareDlg').showModal();
    } catch (e) { toast('❌ ' + e.message); }
  }

  /* ---------- Delete ---------- */
  async function doDelete(m) {
    if (!confirm('حذف «' + m.name + '» نهائيًا من قناة Discord؟')) return;
    toast('🗑️ جارٍ الحذف…');
    const ids = m.chunks.map((c) => c.m);
    if (m.manifestMessageId) ids.push(m.manifestMessageId);
    for (const id of ids) {
      try { await api('/channels/' + config.channelId + '/messages/' + id, { method: 'DELETE' }); }
      catch (e) { /* already gone */ }
      await sleep(250);
    }
    files = files.filter((f) => f.id !== m.id);
    save(LS.files, files);
    render();
    toast('🗑️ انحذف ' + m.name);
  }

  /* ---------- Sync manifests from the channel ---------- */
  async function syncFromChannel(silent) {
    if (!config) return;
    if (!silent) toast('🔄 جارٍ المزامنة من القناة…');
    try {
      const manifests = [];
      let before = '';
      for (let page = 0; page < 10; page++) {
        const msgs = await api('/channels/' + config.channelId + '/messages?limit=100' +
          (before ? '&before=' + before : ''));
        if (!msgs.length) break;
        before = msgs[msgs.length - 1].id;
        msgs.forEach((msg) => (msg.attachments || []).forEach((att) => {
          if (att.filename.endsWith('.dfc.json')) {
            manifests.push({ url: canonicalCdnUrl(att.url), messageId: msg.id });
          }
        }));
        if (msgs.length < 100) break;
      }
      if (!manifests.length) { if (!silent) toast('ما لقيت فهارس ملفات في القناة'); return; }
      const urls = await refreshUrls(manifests.map((x) => ({ u: x.url })));
      let added = 0, locked = 0;
      for (let i = 0; i < urls.length; i++) {
        try {
          const res = await fetch(urls[i]);
          if (!res.ok) continue;
          let payload = await res.json();
          if (payload.enc) {
            if (!sessionPassword) {
              const pw = prompt('فهرس الملفات محمي بكلمة مرور. اكتبها لفكّه:');
              if (!pw) { locked++; continue; }
              sessionPassword = pw;
            }
            payload = await decryptJsonWithPassword(payload, sessionPassword);
          }
          payload.manifestMessageId = manifests[i].messageId;
          const existing = files.findIndex((f) => f.id === payload.id);
          if (existing >= 0) files[existing] = payload;
          else { files.push(payload); added++; }
        } catch (e) { locked++; }
      }
      files.sort((a, b) => b.created - a.created);
      save(LS.files, files);
      render();
      if (!silent) toast('✅ مزامنة تمام — ' + files.length + ' ملف' +
        (locked ? ' (' + locked + ' فهرس ما انفك، تأكد من كلمة المرور)' : ''));
    } catch (e) {
      if (!silent) toast('❌ المزامنة فشلت: ' + e.message);
    }
  }

  /* ---------- Render ---------- */
  function iconFor(m) {
    const t = m.type || '';
    if (t.startsWith('image/')) return '🖼️';
    if (t.startsWith('video/')) return '🎬';
    if (t.startsWith('audio/')) return '🎵';
    if (t === 'application/pdf') return '📕';
    if (/zip|rar|7z|tar|gz/.test(m.name)) return '🗜️';
    if (t.startsWith('text/')) return '📄';
    return '📦';
  }

  function render() {
    const q = ($('search').value || '').trim().toLowerCase();
    const sort = $('sort').value;
    let list = files.filter((f) => f.name.toLowerCase().includes(q));
    list.sort((a, b) =>
      sort === 'old' ? a.created - b.created :
      sort === 'name' ? a.name.localeCompare(b.name) :
      sort === 'size' ? b.size - a.size : b.created - a.created);

    $('fileCount').textContent = files.length;
    const totalSize = files.reduce((s, f) => s + f.size, 0);
    $('stats').innerHTML = files.length
      ? '<span class="pill">📁 ' + files.length + ' ملف</span>' +
        '<span class="pill">💾 ' + fmtBytes(totalSize) + '</span>' +
        '<span class="pill">🔒 مشفّرة AES-256</span>' +
        '<span class="pill">☁️ في قناة Discord الخاصة فيك</span>'
      : '';
    $('empty').hidden = list.length > 0;

    $('files').innerHTML = list.map((m) =>
      '<article class="file" data-id="' + esc(m.id) + '">' +
      '<div class="icon">' + iconFor(m) + '</div>' +
      '<div class="name">' + esc(m.name) + '</div>' +
      '<div class="meta">' + fmtBytes(m.size) + ' • ' + m.chunks.length + ' جزء • ' +
      (m.encrypted ? '🔒 مشفّر' : 'غير مشفّر') + '<br>' + fmtDate(m.created) + '</div>' +
      '<div class="actions">' +
      '<button class="btn primary" data-act="share">🔗 مشاركة</button>' +
      '<button class="btn" data-act="download">⬇️ تنزيل</button>' +
      '<button class="btn ghost" data-act="preview">👁️ معاينة</button>' +
      '<button class="btn danger" data-act="delete">🗑️</button>' +
      '</div></article>').join('');
  }

  $('files').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const m = files.find((f) => f.id === btn.closest('.file').dataset.id);
    if (!m) return;
    ({ share: doShare, download: doDownload, preview: doPreview, delete: doDelete })[btn.dataset.act](m);
  });
  $('search').addEventListener('input', render);
  $('sort').addEventListener('change', render);
  $('btnSync').addEventListener('click', () => syncFromChannel(false));

  /* ---------- Upload inputs ---------- */
  async function handleFiles(list) {
    for (const f of list) {
      try { await uploadFile(f); }
      catch (e) { toast('❌ ' + f.name + ': ' + e.message); }
    }
  }
  $('fileInput').addEventListener('change', (e) => { handleFiles([...e.target.files]); e.target.value = ''; });
  const drop = $('drop');
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => handleFiles([...e.dataTransfer.files]));

  /* ---------- Setup / settings ---------- */
  function showApp(botName) {
    $('setupCard').hidden = true;
    $('app').hidden = false;
    const pill = $('connState');
    pill.textContent = '🟢 متصل' + (botName ? ' — ' + botName : '');
    pill.classList.add('ok');
    render();
  }

  $('btnHow').addEventListener('click', () => { $('howBox').hidden = !$('howBox').hidden; });

  const STORAGE_CHANNEL = 'discord-cloud-web';

  async function listTextChannels() {
    const guilds = await api('/users/@me/guilds');
    const out = [];
    for (const g of guilds) {
      try {
        const channels = await api('/guilds/' + g.id + '/channels');
        channels.filter((c) => c.type === 0).forEach((c) =>
          out.push({ guildId: g.id, guildName: g.name, channelId: c.id, name: c.name }));
      } catch (e) { /* bot cannot see this guild's channels */ }
    }
    return { guilds, channels: out };
  }

  /* Find the storage channel, or create a private one automatically. */
  async function resolveChannel() {
    const { guilds, channels } = await listTextChannels();
    const existing = channels.find((c) => c.name === STORAGE_CHANNEL);
    if (existing) return existing;
    for (const g of guilds) {
      try {
        const created = await api('/guilds/' + g.id + '/channels', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: STORAGE_CHANNEL, type: 0,
            topic: 'Discord Cloud Web storage — لا تحذف هذه القناة',
            permission_overwrites: [{ id: g.id, type: 0, deny: '1024' }] // @everyone: no View
          })
        });
        return { guildId: g.id, guildName: g.name, channelId: created.id, name: created.name };
      } catch (e) { /* try next guild / fall back to picker */ }
    }
    return null;
  }

  function pickChannel(channels) {
    return new Promise((resolve) => {
      const list = $('channelList');
      list.innerHTML = channels.length
        ? channels.map((c, i) => '<button class="btn ghost" data-i="' + i + '" type="button">#' +
            esc(c.name) + ' <span class="muted">— ' + esc(c.guildName) + '</span></button>').join('')
        : '<p class="msg err">البوت مو مضاف لأي سيرفر بعد. أضفه من رابط OAuth2 ثم جرّب مرة ثانية.</p>';
      const dlg = $('channelDlg');
      const done = (value) => { dlg.close(); resolve(value); };
      list.querySelectorAll('[data-i]').forEach((btn) =>
        btn.addEventListener('click', () => done(channels[+btn.dataset.i])));
      $('btnCloseChannel').onclick = () => done(null);
      dlg.showModal();
    });
  }

  async function connectWithToken(botName, token, msgEl) {
    config = { token: token, channelId: '', botName: botName || '' };
    const me = await api('/users/@me');
    if (msgEl) msgEl.textContent = '✅ البوت ' + me.username + ' اشتغل — جارٍ تجهيز قناة التخزين…';
    let target = await resolveChannel();
    if (!target) {
      const { channels } = await listTextChannels();
      target = await pickChannel(channels);
      if (!target) throw new Error('ما اخترت قناة تخزين');
    }
    config.channelId = target.channelId;
    config.guildId = target.guildId;
    config.channelName = target.name;
    config.botUsername = me.username;
    if (!config.botName) config.botName = me.username;
    save(LS.cfg, config);
    return { me, target };
  }

  $('setupForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('setupMsg');
    msg.className = 'msg center'; msg.textContent = 'جارٍ الاتصال بـ Discord…';
    try {
      const { me, target } = await connectWithToken(
        $('inBotName').value.trim(), $('inToken').value.trim(), msg);
      msg.className = 'msg ok center';
      msg.textContent = '✅ تمام! قناة التخزين #' + target.name + ' جاهزة في ' + target.guildName;
      showApp(config.botName || me.username);
      syncFromChannel(true);
    } catch (err) {
      msg.className = 'msg err center';
      msg.textContent = '❌ ما ضبط الاتصال: ' + err.message +
        ' — تأكد من التوكن، وإن البوت مضاف لسيرفرك الخاص.';
    }
  });

  $('btnSettings').addEventListener('click', () => {
    $('setEncrypt').checked = !!settings.encrypt;
    $('setChunk').value = settings.chunkMB;
    $('setParallel').value = settings.parallel;
    $('setWorker').value = settings.worker || '';
    $('connInfo').textContent = config
      ? '🤖 ' + (config.botName || config.botUsername || 'البوت') +
        (config.channelName ? ' • قناة التخزين #' + config.channelName : '')
      : 'غير متصل';
    $('settingsDlg').showModal();
  });
  $('settingsForm').addEventListener('submit', () => {
    settings = {
      encrypt: $('setEncrypt').checked,
      chunkMB: Math.min(9, Math.max(1, parseFloat($('setChunk').value) || 7.5)),
      parallel: Math.min(6, Math.max(1, parseInt($('setParallel').value, 10) || 3)),
      worker: $('setWorker').value.trim()
    };
    save(LS.settings, settings);
    toast('✅ انحفظت الإعدادات');
  });

  $('btnDisconnect').addEventListener('click', () => {
    if (!confirm('قطع الاتصال ومسح التوكن والفهرس من هذا المتصفح؟ ملفاتك في Discord ما تنحذف.')) return;
    localStorage.removeItem(LS.cfg);
    localStorage.removeItem(LS.files);
    location.reload();
  });

  $('btnExport').addEventListener('click', () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(files, null, 2)], { type: 'application/json' }));
    a.download = 'discord-cloud-index.json';
    a.click();
  });
  $('importInput').addEventListener('change', async (e) => {
    try {
      const imported = JSON.parse(await e.target.files[0].text());
      if (!Array.isArray(imported)) throw new Error('صيغة غير صحيحة');
      imported.forEach((m) => { if (!files.some((f) => f.id === m.id)) files.push(m); });
      save(LS.files, files); render();
      toast('✅ استوردنا الفهرس — ' + files.length + ' ملف');
    } catch (err) { toast('❌ الاستيراد فشل: ' + err.message); }
    e.target.value = '';
  });

  $('btnCopyShare').addEventListener('click', async () => {
    await navigator.clipboard.writeText($('shareLink').value);
    toast('📋 انسخ الرابط — ارسله لصديقك');
  });
  $('btnCloseShare').addEventListener('click', () => $('shareDlg').close());
  $('btnClosePreview').addEventListener('click', () => $('previewDlg').close());

  $('btnChangeChannel').addEventListener('click', async () => {
    if (!config) return;
    $('settingsDlg').close();
    toast('جارٍ جلب قنواتك…');
    try {
      const { channels } = await listTextChannels();
      const target = await pickChannel(channels);
      if (!target) return;
      config.channelId = target.channelId;
      config.guildId = target.guildId;
      config.channelName = target.name;
      save(LS.cfg, config);
      toast('✅ قناة التخزين صارت #' + target.name);
      syncFromChannel(false);
    } catch (e) { toast('❌ ' + e.message); }
  });

  $('btnPreviewShare').addEventListener('click', () => { if (previewManifest) doShare(previewManifest); });
  $('btnPreviewDownload').addEventListener('click', () => { if (previewManifest) doDownload(previewManifest); });

  /* ---------- Boot ---------- */
  if (config && config.token && config.channelId) {
    $('inToken').value = config.token;
    $('inBotName').value = config.botName || '';
    showApp(config.botName || '');
    api('/users/@me').then((me) => showApp(config.botName || me.username)).catch(() => {
      $('connState').textContent = '🟠 التوكن المحفوظ ما اشتغل — راجع الإعدادات';
    });
    syncFromChannel(true);
  }
  render();
})();
