/* Discord Cloud Web — public share page.
   The decryption key lives in the URL fragment (#...), which browsers
   never send to any server. */
(function () {
  'use strict';
  const { fmtBytes, fmtDate, decryptChunk, b64urlToJson } = window.DCW;
  const $ = (id) => document.getElementById(id);

  let payload = null;
  let cachedBlob = null;

  function iconFor(p) {
    const t = p.type || '';
    if (t.startsWith('image/')) return '🖼️';
    if (t.startsWith('video/')) return '🎬';
    if (t.startsWith('audio/')) return '🎵';
    if (t === 'application/pdf') return '📕';
    if (/zip|rar|7z|tar|gz/.test(p.name)) return '🗜️';
    return '📄';
  }

  function setMsg(text, cls) {
    const m = $('shareMsg');
    m.textContent = text || '';
    m.className = 'msg ' + (cls || '');
  }

  async function chunkUrls() {
    if (payload.urls) return payload.urls;
    // Permanent share: ask the owner's free Cloudflare Worker for fresh URLs.
    const res = await fetch(payload.worker + '/urls', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: payload.channel, messages: payload.messages })
    });
    if (!res.ok) throw new Error('Share Worker رجّع خطأ ' + res.status);
    const j = await res.json();
    if (!j.urls || !j.urls.length) throw new Error('ما لقينا أجزاء الملف');
    return j.urls;
  }

  async function fetchChunk(url) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.arrayBuffer();
    } catch (e) {
      const alt = url.replace('cdn.discordapp.com', 'media.discordapp.net');
      if (alt !== url) {
        const res = await fetch(alt);
        if (res.ok) return await res.arrayBuffer();
      }
      throw e;
    }
  }

  async function buildBlob() {
    if (cachedBlob) return cachedBlob;
    const urls = await chunkUrls();
    $('shareProgress').hidden = false;
    const parts = [];
    for (let i = 0; i < urls.length; i++) {
      let data = await fetchChunk(urls[i]);
      if (payload.encrypted) data = await decryptChunk(payload.key, payload.salt, i, data);
      parts.push(data);
      $('shareBar').style.width = Math.round((i + 1) / urls.length * 100) + '%';
      setMsg('جارٍ جلب الملف… جزء ' + (i + 1) + ' من ' + urls.length);
    }
    cachedBlob = new Blob(parts, { type: payload.type });
    setMsg('✅ الملف جاهز', 'ok');
    return cachedBlob;
  }

  function fail(e) {
    const expired = payload && payload.exp && Date.now() > payload.exp;
    setMsg(expired
      ? '⌛ انتهت صلاحية هذا الرابط. اطلب من صاحب الملف رابط مشاركة جديد.'
      : '❌ ما قدرنا نجهّز الملف: ' + e.message, 'err');
  }

  $('btnDownload').addEventListener('click', async () => {
    try {
      const blob = await buildBlob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = payload.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    } catch (e) { fail(e); }
  });

  $('btnPreview').addEventListener('click', async () => {
    try {
      const blob = await buildBlob();
      const url = URL.createObjectURL(blob);
      const t = payload.type || '';
      let html = '<p class="muted">ما فيه معاينة لهالنوع — نزّله.</p>';
      if (t.startsWith('image/')) html = '<img alt="">';
      else if (t.startsWith('video/')) html = '<video controls autoplay style="max-width:100%"></video>';
      else if (t.startsWith('audio/')) html = '<audio controls autoplay style="width:100%"></audio>';
      else if (t === 'application/pdf') html = '<iframe title="PDF"></iframe>';
      $('sharePreview').innerHTML = html;
      const el = $('sharePreview').firstElementChild;
      if (el && el.tagName !== 'P') el.src = url;
    } catch (e) { fail(e); }
  });

  try {
    const hash = new URLSearchParams(location.hash.slice(1));
    payload = b64urlToJson(hash.get('d'));
    $('shareIcon').textContent = iconFor(payload);
    $('shareName').textContent = payload.name;
    let meta = fmtBytes(payload.size) + (payload.encrypted ? ' • 🔒 مشفّر' : '');
    if (payload.exp) {
      meta += Date.now() > payload.exp
        ? ' • ⌛ انتهى الرابط ' + fmtDate(payload.exp)
        : ' • الرابط صالح لين ' + fmtDate(payload.exp);
    } else {
      meta += ' • رابط دائم';
    }
    $('shareMeta').textContent = meta;
    $('btnDownload').disabled = false;
    $('btnPreview').disabled = false;
  } catch (e) {
    $('shareName').textContent = 'رابط غير صحيح';
    setMsg('تأكد إنك نسخت الرابط كامل، أو اطلب رابط جديد من صاحب الملف.', 'err');
  }
})();
