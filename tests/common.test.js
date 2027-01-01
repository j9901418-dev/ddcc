/* Run: node tests/common.test.js */
const assert = require('node:assert');
const DCW = require('../assets/common.js');

(async () => {
  // base64url + JSON roundtrip (share link payload)
  const payload = { name: 'ملف تجريبي.rar', size: 1234567, urls: ['https://cdn.discordapp.com/a?ex=1'] };
  assert.deepStrictEqual(DCW.b64urlToJson(DCW.jsonToB64url(payload)), payload);

  // AES-256-GCM chunk roundtrip, incl. wrong-index must fail
  const key = await DCW.generateFileKey();
  const salt = DCW.bytesToB64url(crypto.getRandomValues(new Uint8Array(8)));
  const plain = new TextEncoder().encode('hello discord cloud '.repeat(1000));
  const cipher = await DCW.encryptChunk(key, salt, 3, plain.buffer);
  assert.notDeepStrictEqual(new Uint8Array(cipher).subarray(0, 16), plain.subarray(0, 16));
  const back = await DCW.decryptChunk(key, salt, 3, cipher);
  assert.deepStrictEqual(new Uint8Array(back), plain);
  await assert.rejects(() => DCW.decryptChunk(key, salt, 4, cipher));

  // Password-protected manifest roundtrip
  const manifest = { id: 'x1', name: 'a.zip', chunks: [{ m: '1' }] };
  const sealed = await DCW.encryptJsonWithPassword(manifest, 'كلمة-سر-قوية');
  assert.strictEqual(sealed.enc, true);
  assert.deepStrictEqual(await DCW.decryptJsonWithPassword(sealed, 'كلمة-سر-قوية'), manifest);
  await assert.rejects(() => DCW.decryptJsonWithPassword(sealed, 'غلط'));

  // Signed URL expiry parsing
  const exp = DCW.signedUrlExpiry('https://cdn.discordapp.com/attachments/1/2/p.bin?ex=677f0000&is=1&hm=abc');
  assert.strictEqual(exp, parseInt('677f0000', 16) * 1000);
  assert.strictEqual(DCW.canonicalCdnUrl('https://cdn.discordapp.com/a/b?ex=1'), 'https://cdn.discordapp.com/a/b');

  // Preview helpers: CSV parsing + file-kind detection
  const P = require('../assets/preview.js');
  assert.deepStrictEqual(P.parseCsv('a,b\n"1,2",3', ','), [['a','b'],['1,2','3']]);
  assert.strictEqual(P.kindOf({ name: 'x.docx', type: '' }), 'office');
  assert.strictEqual(P.kindOf({ name: 'x.mp4', type: '' }), 'video');
  assert.strictEqual(P.kindOf({ name: 'x.zip', type: '' }), 'zip');
  assert.strictEqual(P.kindOf({ name: 'x.rar', type: '' }), 'binary');

  console.log('✅ all tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
