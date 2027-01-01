/* Discord Cloud Web — universal file preview.
   Images, video, audio, PDF, text/code, CSV, JSON, Markdown,
   ZIP contents, and text extraction from DOCX / XLSX / PPTX.
   Everything is parsed locally in the browser; no external libraries. */
(function (global) {
  'use strict';

  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function fmtBytes(n) {
    if (global.DCW) return global.DCW.fmtBytes(n);
    return n + ' B';
  }
  function extOf(name) {
    const m = String(name).toLowerCase().match(/\.([a-z0-9]+)$/);
    return m ? m[1] : '';
  }

  const TEXT_EXT = ['txt','log','md','markdown','json','csv','tsv','xml','html','htm','css','js','ts','jsx','tsx','py','java','c','cpp','h','cs','php','rb','go','rs','sh','bat','ps1','yml','yaml','toml','ini','cfg','env','sql','srt','vtt','gitignore'];
  const ZIP_EXT = ['zip','jar','apk','epub'];
  const OFFICE_EXT = ['docx','xlsx','pptx','odt','ods','odp'];

  function kindOf(file) {
    const t = file.type || '';
    const ext = extOf(file.name);
    if (t.startsWith('image/') || ['png','jpg','jpeg','gif','webp','bmp','svg','avif','ico'].includes(ext)) return 'image';
    if (t.startsWith('video/') || ['mp4','webm','mov','m4v','ogv'].includes(ext)) return 'video';
    if (t.startsWith('audio/') || ['mp3','wav','ogg','m4a','flac','aac'].includes(ext)) return 'audio';
    if (t === 'application/pdf' || ext === 'pdf') return 'pdf';
    if (OFFICE_EXT.includes(ext)) return 'office';
    if (ZIP_EXT.includes(ext)) return 'zip';
    if (ext === 'csv' || ext === 'tsv') return 'csv';
    if (ext === 'json') return 'json';
    if (ext === 'md' || ext === 'markdown') return 'markdown';
    if (t.startsWith('text/') || TEXT_EXT.includes(ext)) return 'text';
    return 'binary';
  }

  /* ---------- ZIP parsing (central directory) ---------- */
  function parseZip(buffer) {
    const view = new DataView(buffer);
    const len = buffer.byteLength;
    let eocd = -1;
    for (let i = len - 22; i >= Math.max(0, len - 22 - 65536); i--) {
      if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('مو ملف ZIP صالح');
    const count = view.getUint16(eocd + 10, true);
    let off = view.getUint32(eocd + 16, true);
    const entries = [];
    const dec = new TextDecoder();
    for (let n = 0; n < count; n++) {
      if (view.getUint32(off, true) !== 0x02014b50) break;
      const method = view.getUint16(off + 10, true);
      const compSize = view.getUint32(off + 20, true);
      const size = view.getUint32(off + 24, true);
      const nameLen = view.getUint16(off + 28, true);
      const extraLen = view.getUint16(off + 30, true);
      const commentLen = view.getUint16(off + 32, true);
      const localOff = view.getUint32(off + 42, true);
      const name = dec.decode(new Uint8Array(buffer, off + 46, nameLen));
      entries.push({ name, method, compSize, size, localOff });
      off += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  }

  async function extractEntry(buffer, entry) {
    const view = new DataView(buffer);
    if (view.getUint32(entry.localOff, true) !== 0x04034b50) throw new Error('ترويسة ZIP تالفة');
    const nameLen = view.getUint16(entry.localOff + 26, true);
    const extraLen = view.getUint16(entry.localOff + 28, true);
    const start = entry.localOff + 30 + nameLen + extraLen;
    const data = buffer.slice(start, start + entry.compSize);
    if (entry.method === 0) return data;
    if (entry.method === 8) {
      if (typeof DecompressionStream === 'undefined') throw new Error('المتصفح ما يدعم فك الضغط');
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return await new Response(stream).arrayBuffer();
    }
    throw new Error('طريقة ضغط غير مدعومة: ' + entry.method);
  }

  function xmlText(xml, paragraphTags) {
    let s = xml;
    (paragraphTags || []).forEach((tag) => {
      s = s.replace(new RegExp('</' + tag + '>', 'g'), '\n');
    });
    s = s.replace(/<[^>]+>/g, '');
    return decodeEntities(s).replace(/\n{3,}/g, '\n\n').trim();
  }
  function decodeEntities(s) {
    return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
      .replace(/&amp;/g, '&');
  }

  async function officeText(buffer, ext) {
    const entries = parseZip(buffer);
    const dec = new TextDecoder();
    async function read(name) {
      const e = entries.find((x) => x.name === name);
      return e ? dec.decode(await extractEntry(buffer, e)) : '';
    }
    if (ext === 'docx') return xmlText(await read('word/document.xml'), ['w:p']);
    if (ext === 'odt' || ext === 'ods' || ext === 'odp') {
      return xmlText(await read('content.xml'), ['text:p', 'text:h', 'table:table-row']);
    }
    if (ext === 'pptx') {
      const slides = entries.filter((e) => /^ppt\/slides\/slide\d+\.xml$/.test(e.name))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      const out = [];
      for (let i = 0; i < slides.length; i++) {
        const xml = dec.decode(await extractEntry(buffer, slides[i]));
        const texts = [...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => decodeEntities(m[1]));
        out.push('— شريحة ' + (i + 1) + ' —\n' + texts.join('\n'));
      }
      return out.join('\n\n');
    }
    if (ext === 'xlsx') {
      const sharedXml = await read('xl/sharedStrings.xml');
      const shared = [...sharedXml.matchAll(/<si>([\s\S]*?)<\/si>/g)]
        .map((m) => xmlText(m[1]));
      const sheetName = (entries.find((e) => /^xl\/worksheets\/sheet\d+\.xml$/.test(e.name)) || {}).name;
      const sheet = sheetName ? await read(sheetName) : '';
      const rows = [];
      for (const rowMatch of sheet.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
        const cells = [];
        for (const c of rowMatch[1].matchAll(/<c([^>]*)>([\s\S]*?)<\/c>/g)) {
          const type = (c[1].match(/\st="(\w+)"/) || [])[1];
          const v = (c[2].match(/<v>([^<]*)<\/v>/) || [])[1] || xmlText(c[2]);
          cells.push(type === 's' ? (shared[+v] || '') : decodeEntities(v));
        }
        rows.push(cells);
        if (rows.length >= 60) break;
      }
      return { table: rows };
    }
    return '';
  }

  function tableHtml(rows) {
    if (!rows.length) return '<p class="muted">ما فيه بيانات للعرض.</p>';
    const head = rows[0];
    return '<div class="table-wrap"><table class="preview-table"><thead><tr>' +
      head.map((c) => '<th>' + esc(c) + '</th>').join('') + '</tr></thead><tbody>' +
      rows.slice(1).map((r) => '<tr>' + head.map((_, i) => '<td>' + esc(r[i] ?? '') + '</td>').join('') + '</tr>').join('') +
      '</tbody></table></div>';
  }

  function parseCsv(text, delim) {
    const rows = [];
    let row = [], cell = '', quoted = false;
    for (let i = 0; i < text.length && rows.length < 101; i++) {
      const ch = text[i];
      if (quoted) {
        if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (ch === '"') quoted = false;
        else cell += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === delim) { row.push(cell); cell = ''; }
      else if (ch === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
      else cell += ch;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  function markdownHtml(md) {
    return md.split('\n').map((line) => {
      let h = esc(line);
      h = h.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
           .replace(/`([^`]+)`/g, '<code>$1</code>');
      const m = line.match(/^(#{1,4})\s+(.*)/);
      if (m) return '<h' + (m[1].length + 2) + '>' + esc(m[2]) + '</h' + (m[1].length + 2) + '>';
      if (/^\s*[-*]\s+/.test(line)) return '<div class="md-li">• ' + h.replace(/^\s*[-*]\s+/, '') + '</div>';
      return line.trim() ? '<p>' + h + '</p>' : '';
    }).join('');
  }

  function hexDump(buffer, max) {
    const bytes = new Uint8Array(buffer.slice(0, max || 512));
    const lines = [];
    for (let i = 0; i < bytes.length; i += 16) {
      const slice = bytes.subarray(i, i + 16);
      const hex = [...slice].map((b) => b.toString(16).padStart(2, '0')).join(' ');
      const ascii = [...slice].map((b) => (b >= 32 && b < 127) ? String.fromCharCode(b) : '.').join('');
      lines.push(i.toString(16).padStart(8, '0') + '  ' + hex.padEnd(47) + '  ' + ascii);
    }
    return lines.join('\n');
  }

  function printableStrings(buffer, max) {
    const bytes = new Uint8Array(buffer.slice(0, 262144));
    const out = [];
    let cur = '';
    for (const b of bytes) {
      if (b >= 32 && b < 127) cur += String.fromCharCode(b);
      else { if (cur.length >= 5) out.push(cur); cur = ''; }
      if (out.length >= (max || 60)) break;
    }
    if (cur.length >= 5) out.push(cur);
    return out;
  }

  /* ---------- Render into a container ---------- */
  async function render(container, file, blob) {
    const kind = kindOf(file);
    const url = URL.createObjectURL(blob);
    container.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = 'preview-wrap';
    container.appendChild(wrap);

    try {
      if (kind === 'image') {
        wrap.innerHTML = '<img class="preview-img" alt="" title="اضغط للتكبير">';
        const img = wrap.querySelector('img');
        img.src = url;
        img.addEventListener('click', () => img.classList.toggle('zoomed'));
        img.addEventListener('load', () => {
          const note = document.createElement('p');
          note.className = 'muted small center';
          note.textContent = img.naturalWidth + ' × ' + img.naturalHeight + ' بكسل • ' + fmtBytes(file.size);
          wrap.appendChild(note);
        });
      } else if (kind === 'video') {
        wrap.innerHTML = '<video class="preview-media" controls autoplay playsinline></video>';
        wrap.querySelector('video').src = url;
      } else if (kind === 'audio') {
        wrap.innerHTML = '<div class="audio-art">🎵</div><audio class="preview-audio" controls autoplay></audio>';
        wrap.querySelector('audio').src = url;
      } else if (kind === 'pdf') {
        wrap.innerHTML = '<iframe class="preview-pdf" title="PDF"></iframe>';
        wrap.querySelector('iframe').src = url;
      } else if (kind === 'zip') {
        const buffer = await blob.arrayBuffer();
        const entries = parseZip(buffer).filter((e) => !e.name.endsWith('/'));
        const total = entries.reduce((s, e) => s + e.size, 0);
        wrap.innerHTML = '<p class="muted">🗜️ ' + entries.length + ' ملف داخل الأرشيف • الحجم بعد فك الضغط ' +
          fmtBytes(total) + '</p>' +
          '<div class="table-wrap"><table class="preview-table"><thead><tr><th>الملف</th><th>الحجم</th></tr></thead><tbody>' +
          entries.slice(0, 300).map((e) => '<tr><td dir="ltr" style="text-align:left">' + esc(e.name) +
            '</td><td>' + fmtBytes(e.size) + '</td></tr>').join('') +
          '</tbody></table></div>' +
          (entries.length > 300 ? '<p class="muted small">…و' + (entries.length - 300) + ' ملف زيادة</p>' : '');
      } else if (kind === 'office') {
        const buffer = await blob.arrayBuffer();
        const result = await officeText(buffer, extOf(file.name));
        if (result && result.table) wrap.innerHTML = tableHtml(result.table);
        else if (result) wrap.innerHTML = '<div class="preview-text doc">' + esc(result) + '</div>';
        else wrap.innerHTML = '<p class="muted">ما قدرنا نستخرج نص من هذا الملف — نزّله لفتحه.</p>';
      } else if (kind === 'csv') {
        const text = await blob.text();
        wrap.innerHTML = tableHtml(parseCsv(text.slice(0, 512000), extOf(file.name) === 'tsv' ? '\t' : ','));
      } else if (kind === 'json') {
        const text = await blob.text();
        let pretty = text;
        try { pretty = JSON.stringify(JSON.parse(text), null, 2); } catch (e) { /* keep raw */ }
        wrap.innerHTML = '<pre class="preview-code" dir="ltr"></pre>';
        wrap.querySelector('pre').textContent = pretty.slice(0, 200000);
      } else if (kind === 'markdown') {
        wrap.innerHTML = '<div class="preview-md"></div>';
        wrap.querySelector('.preview-md').innerHTML = markdownHtml((await blob.text()).slice(0, 200000));
      } else if (kind === 'text') {
        const text = await blob.text();
        const lines = text.split('\n').length;
        wrap.innerHTML = '<p class="muted small">' + lines + ' سطر • ' + fmtBytes(file.size) + '</p>' +
          '<pre class="preview-code"></pre>';
        wrap.querySelector('pre').textContent = text.slice(0, 300000) +
          (text.length > 300000 ? '\n\n… (المعاينة مقصوصة، نزّل الملف للباقي)' : '');
      } else {
        const buffer = await blob.arrayBuffer();
        const strings = printableStrings(buffer);
        wrap.innerHTML = '<div class="binary-card"><div class="binary-icon">📦</div>' +
          '<p><strong>' + esc(file.name) + '</strong><br><span class="muted">' +
          esc(file.type || 'نوع غير معروف') + ' • ' + fmtBytes(file.size) + '</span></p></div>' +
          (strings.length ? '<h3>نصوص داخل الملف</h3><pre class="preview-code" dir="ltr">' +
            esc(strings.join('\n')) + '</pre>' : '') +
          '<h3>أول بايتات (Hex)</h3><pre class="preview-code" dir="ltr">' + esc(hexDump(buffer)) + '</pre>';
      }
    } catch (e) {
      wrap.innerHTML = '<p class="msg err">تعذّرت المعاينة: ' + esc(e.message) + ' — تقدر تنزّل الملف.</p>';
    }
    return url;
  }

  const api = { kindOf, parseZip, extractEntry, officeText, parseCsv, hexDump, render };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.DCWPreview = api;
})(typeof window !== 'undefined' ? window : globalThis);
