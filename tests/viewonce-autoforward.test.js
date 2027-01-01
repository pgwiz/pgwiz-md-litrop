const test = require('node:test');
const assert = require('node:assert');
const viewonce = require('../plugins/viewonce');

const SELF = '254700000001@s.whatsapp.net';
const SENDER = '254711111111@s.whatsapp.net';

function fakeSock() {
  const sent = [];
  return {
    sent,
    user: { id: '254700000001:5@s.whatsapp.net', lid: '999888777666555@lid' },
    async sendMessage(jid, content) { sent.push({ jid, content }); return {}; },
    async groupMetadata() { return { subject: 'Test Group' }; },
  };
}

const fakeDownload = async () => (async function* () { yield Buffer.from('real-media'); })();
const on = { loadConfig: async () => ({ enabled: true }), downloadContentFromMessage: fakeDownload };
const off = { loadConfig: async () => ({ enabled: false }), downloadContentFromMessage: fakeDownload };

let seq = 0;
function msg(message, key = {}) {
  return {
    key: { id: `M${++seq}`, remoteJid: SENDER, fromMe: false, ...key },
    pushName: 'Sender Name',
    messageTimestamp: 1766784000,
    message,
  };
}

test('extracts V1, V2, V2Extension and ephemeral-wrapped view-once', () => {
  for (const wrap of ['viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension']) {
    const found = viewonce.extractViewOnceMedia(msg({ [wrap]: { message: { imageMessage: { caption: 'hi' } } } }));
    assert.equal(found.mediaType, 'image');
    assert.equal(found.caption, 'hi');
  }
  const eph = viewonce.extractViewOnceMedia(msg({
    ephemeralMessage: { message: { viewOnceMessageV2: { message: { videoMessage: { caption: 'v' } } } } },
  }));
  assert.equal(eph.mediaType, 'video');
  const flagged = viewonce.extractViewOnceMedia(msg({ audioMessage: { viewOnce: true, ptt: true } }));
  assert.equal(flagged.mediaType, 'audio');
  assert.equal(viewonce.extractViewOnceMedia(msg({ imageMessage: { caption: 'normal' } })), null);
  assert.equal(viewonce.extractViewOnceMedia(msg({ conversation: 'hello' })), null);
});

test('auto-forwards real media to own personal DM with caption', async () => {
  const sock = fakeSock();
  const ok = await viewonce.handleViewOnceAutoForward(sock,
    msg({ viewOnceMessageV2: { message: { imageMessage: { caption: 'secret pic' } } } }), on);
  assert.equal(ok, true);
  assert.equal(sock.sent.length, 1);
  assert.equal(sock.sent[0].jid, SELF);
  assert.equal(sock.sent[0].content.image.toString(), 'real-media');
  assert.match(sock.sent[0].content.caption, /View-once image/);
  assert.match(sock.sent[0].content.caption, /Sender Name/);
  assert.match(sock.sent[0].content.caption, /secret pic/);
});

test('audio forwards info text plus replayable audio', async () => {
  const sock = fakeSock();
  const ok = await viewonce.handleViewOnceAutoForward(sock,
    msg({ viewOnceMessage: { message: { audioMessage: { ptt: true, mimetype: 'audio/ogg; codecs=opus' } } } },
      { remoteJid: '120363000000000000@g.us', participant: SENDER }), on);
  assert.equal(ok, true);
  assert.equal(sock.sent.length, 2);
  assert.match(sock.sent[0].content.text, /Group: Test Group/);
  assert.equal(sock.sent[1].content.audio.toString(), 'real-media');
  assert.equal(sock.sent[1].content.ptt, true);
});

test('skips fromMe, self chat, disabled, duplicates and normal media', async () => {
  const sock = fakeSock();
  const vo = { viewOnceMessageV2: { message: { imageMessage: {} } } };
  assert.equal(await viewonce.handleViewOnceAutoForward(sock, msg(vo, { fromMe: true }), on), false);
  assert.equal(await viewonce.handleViewOnceAutoForward(sock, msg(vo, { remoteJid: SELF }), on), false);
  assert.equal(await viewonce.handleViewOnceAutoForward(sock, msg(vo), off), false);
  assert.equal(await viewonce.handleViewOnceAutoForward(sock, msg({ imageMessage: {} }), on), false);
  const once = msg(vo);
  assert.equal(await viewonce.handleViewOnceAutoForward(sock, once, on), true);
  assert.equal(await viewonce.handleViewOnceAutoForward(sock, once, on), false);
  assert.equal(sock.sent.length, 1);
});

test('default config is ON when nothing persisted', async () => {
  delete process.env.VIEWONCE_AUTO_FORWARD;
  // No data/viewonce.json in repo and no DB env in test: default ON.
  if (!process.env.MONGO_URL && !process.env.POSTGRES_URL && !process.env.MYSQL_URL && !process.env.DB_URL) {
    const config = await viewonce.loadViewOnceConfig();
    assert.equal(config.enabled, true);
  }
});

test('toggle is owner-only and persists on/off/status', async () => {
  const sock = fakeSock();
  const command = (args, context) => viewonce.handler(sock,
    msg({ conversation: '.viewonce' }), args, { chatId: SENDER, ...context });

  await command(['off'], { senderId: SENDER }); // not owner
  assert.match(sock.sent.at(-1).content.text, /Only the owner/);

  await command(['status'], { senderId: SELF, isOwnerOrSudoCheck: true });
  assert.match(sock.sent.at(-1).content.text, /auto-forward to owner DM: \*(ON|OFF)\*/);

  await command(['off'], { senderId: SELF, isOwnerOrSudoCheck: true });
  assert.match(sock.sent.at(-1).content.text, /OFF/);
  assert.equal((await viewonce.loadViewOnceConfig()).enabled, false);

  await command(['on'], { senderId: SELF, isOwnerOrSudoCheck: true });
  assert.match(sock.sent.at(-1).content.text, /ON/);
  assert.equal((await viewonce.loadViewOnceConfig()).enabled, true);
});

test('regression: auto-forward downloads original (no quoted ctx, url/mediaKey present)', async () => {
  const sock = fakeSock();
  let seen = null;
  const loader = { downloadContentFromMessage: async (media, type) => {
    seen = { media, type };
    return (async function* () { yield Buffer.from('orig-img'); })();
  } };
  const m = msg({ viewOnceMessageV2: { message: { imageMessage: {
    url: 'https://example.invalid/x', directPath: '/x', mediaKey: Buffer.alloc(32, 1), viewOnce: true } } } });
  const ok = await viewonce.handleViewOnceAutoForward(sock, m,
    { loadConfig: async () => ({ enabled: true }), loader });
  assert.equal(ok, true);
  assert.equal(seen.type, 'image');
  assert.ok(seen.media.url || seen.media.directPath);
  assert.equal(sock.sent[0].content.image.toString(), 'orig-img');
});

test('failure notifies self DM and allows retry (no silent drop)', async () => {
  const sock = fakeSock();
  const bad = { loadConfig: async () => ({ enabled: true }),
    loader: { downloadContentFromMessage: async () => { throw new Error('boom'); } } };
  const m = msg({ viewOnceMessageV2: { message: { imageMessage: {
    url: 'https://example.invalid/x', mediaKey: Buffer.alloc(32, 1) } } } });
  assert.equal(await viewonce.handleViewOnceAutoForward(sock, m, bad), false);
  assert.match(sock.sent.at(-1).content.text, /auto-forward failed/);
  const good = { loadConfig: async () => ({ enabled: true }),
    loader: { downloadContentFromMessage: async () => (async function* () { yield Buffer.from('ok'); })() } };
  assert.equal(await viewonce.handleViewOnceAutoForward(sock, m, good), true);
});
