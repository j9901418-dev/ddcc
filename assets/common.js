/* Discord Cloud Web — shared helpers (browser + Node tests) */
(function (global) {
  'use strict';

  const subtle = global.crypto && global.crypto.subtle;

  function bytesToB64url(bytes) {
    let bin = '';
    const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    for (let i = 0; i < arr.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, arr.subarray(i, i + 0x8000));
    }
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function b64urlToBytes(str) {
    const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4);
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function jsonToB64url(obj) {
    return bytesToB64url(new TextEncoder().encode(JSON.stringify(obj)));
  }

  function b64urlToJson(str) {
    return JSON.parse(new TextDecoder().decode(b64urlToBytes(str)));
  }

  function randomId() {
    return bytesToB64url(global.crypto.getRandomValues(new Uint8Array(9)));
  }

  function fmtBytes(n) {
    if (!n && n !== 0) return '—';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
    return (i === 0 ? n : n.toFixed(n >= 100 ? 0 : 1)) + ' ' + units[i];
  }

  function fmtDate(ts) {
    try {
      return new Date(ts).toLocaleString('ar-SA', { dateStyle: 'medium', timeStyle: 'short' });
    } catch (e) {
      return new Date(ts).toLocaleString();
    }
  }

  /* ---- Per-file AES-256-GCM ---- */
  async function generateFileKey() {
    const key = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
    const raw = await subtle.exportKey('raw', key);
    return bytesToB64url(new Uint8Array(raw));
  }

  function chunkIv(saltB64, index) {
    const salt = b64urlToBytes(saltB64); // 8 bytes
    const iv = new Uint8Array(12);
    iv.set(salt.subarray(0, 8), 0);
    new DataView(iv.buffer).setUint32(8, index, false);
    return iv;
  }

  async function importAesKey(rawB64, usages) {
    return subtle.importKey('raw', b64urlToBytes(rawB64), { name: 'AES-GCM' }, false, usages);
  }

  async function encryptChunk(keyB64, saltB64, index, data /* ArrayBuffer */) {
    const key = await importAesKey(keyB64, ['encrypt']);
    return subtle.encrypt({ name: 'AES-GCM', iv: chunkIv(saltB64, index) }, key, data);
  }

  async function decryptChunk(keyB64, saltB64, index, data /* ArrayBuffer */) {
    const key = await importAesKey(keyB64, ['decrypt']);
    return subtle.decrypt({ name: 'AES-GCM', iv: chunkIv(saltB64, index) }, key, data);
  }

  /* ---- Optional password protection for the manifest stored in Discord ---- */
  async function passwordKey(password, saltBytes, usages) {
    const base = await subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
    return subtle.deriveKey(
      { name: 'PBKDF2', salt: saltBytes, iterations: 210000, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, false, usages);
  }

  async function encryptJsonWithPassword(obj, password) {
    const salt = global.crypto.getRandomValues(new Uint8Array(16));
    const iv = global.crypto.getRandomValues(new Uint8Array(12));
    const key = await passwordKey(password, salt, ['encrypt']);
    const data = await subtle.encrypt({ name: 'AES-GCM', iv },
      key, new TextEncoder().encode(JSON.stringify(obj)));
    return { enc: true, salt: bytesToB64url(salt), iv: bytesToB64url(iv), data: bytesToB64url(new Uint8Array(data)) };
  }

  async function decryptJsonWithPassword(payload, password) {
    const key = await passwordKey(password, b64urlToBytes(payload.salt), ['decrypt']);
    const data = await subtle.decrypt(
      { name: 'AES-GCM', iv: b64urlToBytes(payload.iv) }, key, b64urlToBytes(payload.data));
    return JSON.parse(new TextDecoder().decode(data));
  }

  /* Discord signed CDN url -> expiry timestamp (ms) or null */
  function signedUrlExpiry(url) {
    try {
      const ex = new URL(url).searchParams.get('ex');
      return ex ? parseInt(ex, 16) * 1000 : null;
    } catch (e) { return null; }
  }

  function canonicalCdnUrl(url) {
    try { const u = new URL(url); u.search = ''; return u.toString(); }
    catch (e) { return url; }
  }

  const api = {
    bytesToB64url, b64urlToBytes, jsonToB64url, b64urlToJson, randomId,
    fmtBytes, fmtDate, generateFileKey, encryptChunk, decryptChunk,
    encryptJsonWithPassword, decryptJsonWithPassword,
    signedUrlExpiry, canonicalCdnUrl
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.DCW = api;
})(typeof window !== 'undefined' ? window : globalThis);
