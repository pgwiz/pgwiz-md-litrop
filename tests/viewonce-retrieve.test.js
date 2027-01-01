const test = require('node:test');
test.after(() => setTimeout(() => process.exit(0), 50));
const assert = require('node:assert');
process.env.BOT_LOG_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'plog-'));

const viewonce = require('../plugins/viewonce');
const vm = require('../lib/viewOnceMedia');
const plog = require('../lib/persistentLog');

test('viewonce retrieve: stripped quoted copy resolves via cached original', async () => {
  const original = {
    key: { id: 'VO99', remoteJid: '254711111111@s.whatsapp.net', fromMe: false },
    message: { viewOnceMessageV2: { message: { imageMessage: {
      url: 'https://example.invalid/x', directPath: '/v/x', mediaKey: Buffer.alloc(32, 1),
      mimetype: 'image/jpeg', caption: 'hi' } } } },
  };
  vm.cacheMessage(original, Buffer.from('JPEGDATA'));
  const sent = [];
  const sock = { user: { id: '254700000001:5@s.whatsapp.net' },
    sendMessage: async (jid, content) => { sent.push(content); return {}; } };
  // Quoted copy stripped of url/directPath/mediaKey (the real Koyeb failure)
  const reply = {
    key: { id: 'R1', remoteJid: '254711111111@s.whatsapp.net', fromMe: true },
    message: { extendedTextMessage: { text: '.vv', contextInfo: {
      stanzaId: 'VO99', participant: '254711111111@s.whatsapp.net',
      quotedMessage: { viewOnceMessageV2: { message: { imageMessage: { mimetype: 'image/jpeg', fileLength: 8 } } } },
    } } },
  };
  await viewonce.handler(sock, reply, [], { chatId: '254711111111@s.whatsapp.net', invokedCmd: 'vv' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].image.toString(), 'JPEGDATA');
});

test('viewonce retrieve: expired url reupload-request fallback', async () => {
  const msg = {
    key: { id: 'VO100', remoteJid: '254711111111@s.whatsapp.net', fromMe: false },
    message: { imageMessage: { viewOnce: true, url: 'https://example.invalid/old', directPath: '/v/old', mediaKey: Buffer.alloc(32, 2) } },
  };
  let calls = 0;
  const sock = { user: { id: '254700000001@s.whatsapp.net' },
    updateMediaMessage: async (m) => ({ ...m, message: { imageMessage: { viewOnce: true, url: 'https://example.invalid/new', directPath: '/v/new', mediaKey: Buffer.alloc(32, 2) } } }) };
  const deps = { downloadContentFromMessage: async (media) => {
    calls++;
    if (media.directPath === '/v/old') { const e = new Error('404'); e.output = { statusCode: 404 }; throw e; }
    return (async function* () { yield Buffer.from('FRESH'); })();
  } };
  const got = await viewonce.retrieveViewOnce(sock, msg, { stanzaId: 'VO100', quotedMessage: msg.message }, msg.key.remoteJid, deps);
  assert.equal(got.buffer.toString(), 'FRESH');
  assert.ok(calls >= 2);
});

test('persistentLog: redact + tail', async () => {
  assert.equal(plog.redact('see https://x.y/secret?a=1 end'), 'see <url> end');
  plog.install();
  console.log('[TEST] persistent hello');
  const lines = await plog.readTail(10);
  assert.ok(lines.some(l => l.includes('[TEST] persistent hello')), 'log line persisted');
});

test('viewonce document + sticker extract/retrieve keep mimetype', async () => {
  for (const [node, type] of [
    [{ documentMessage: { viewOnce: true, mimetype: 'application/pdf', fileName: 'a.pdf' } }, 'document'],
    [{ stickerMessage: { viewOnce: true, mimetype: 'image/webp' } }, 'sticker'],
  ]) {
    const found = viewonce.extractViewOnceMedia({ message: { viewOnceMessageV2: { message: node } } });
    assert.equal(found.mediaType, type);
    assert.equal(vm.extract({ message: { viewOnceMessageV2: { message: node } } }).type, type);
  }
});

test('viewonce captureIncoming persists buffer; .vv survives cache wipe (redeploy)', async () => {
  const fs2 = require('fs'); const os2 = require('os'); const path2 = require('path');
  // capture path is read at require time; use default data file but clean id
  const id = 'VOCAP' + Date.now();
  const original = {
    key: { id, remoteJid: '254711111111@s.whatsapp.net', fromMe: false },
    message: { ephemeralMessage: { message: { viewOnceMessageV2: { message: { imageMessage: {
      url: 'https://example.invalid/c', directPath: '/v/c', mediaKey: Buffer.alloc(32, 3), mimetype: 'image/jpeg' } } } } } },
  };
  const loader = { downloadContentFromMessage: async () => (async function* () { yield Buffer.from('CAPTURED'); })() };
  const got = await vm.captureIncoming({}, original, { loader });
  assert.equal(got.buffer.toString(), 'CAPTURED');
  vm._cache.clear(); // simulate redeploy: in-memory gone
  const sent = [];
  const sock = { user: { id: '254700000001@s.whatsapp.net' },
    sendMessage: async (jid, content) => { sent.push(content); return {}; } };
  const reply = {
    key: { id: 'R2', remoteJid: '254711111111@s.whatsapp.net', fromMe: true },
    message: { extendedTextMessage: { text: '.vv', contextInfo: {
      stanzaId: id, participant: '254711111111@s.whatsapp.net',
      quotedMessage: { viewOnceMessageV2: { message: { imageMessage: { mimetype: 'image/jpeg', fileLength: 8 } } } },
    } } },
  };
  await viewonce.handler(sock, reply, [], { chatId: '254711111111@s.whatsapp.net', invokedCmd: 'vv' });
  assert.equal(sent[0].image.toString(), 'CAPTURED');
});

test('viewonce capture: deep/unknown wrapper + history/update shapes extract', async () => {
  const unknown = { key: { id: 'VO200', remoteJid: '254711111111@s.whatsapp.net' },
    message: { futureProofMessage: { message: { viewOnceMessageV2: { message: { imageMessage: {
      url: 'https://example.invalid/x', directPath: '/v/x', mediaKey: Buffer.alloc(32, 3) } } } } } } };
  assert.equal(vm.extract(unknown)?.type, 'image');
  assert.match(vm.shapeOf(unknown), /futureProofMessage>viewOnceMessageV2>imageMessage/);
  const loader = { downloadContentFromMessage: async () => (async function* () { yield Buffer.from('HIST'); })() };
  const got = await vm.captureIncoming({}, unknown, { loader, source: 'history' });
  assert.equal(got.buffer.toString(), 'HIST');
  assert.equal(vm.getPersisted('VO200')?.buffer.toString(), 'HIST');
  // Normal (non-view-once) media must NOT capture
  assert.equal(vm.extract({ message: { imageMessage: { url: 'u', mediaKey: Buffer.alloc(32) } } }), null);
  // Ciphertext stub: no throw, no capture
  assert.equal(await vm.captureIncoming({}, { key: { id: 'VO201', remoteJid: 'x@s.whatsapp.net' }, messageStubType: 2 }, { source: 'upsert:notify' }), null);
});
