const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const stsnd = require('../plugins/stsnd');
const update = require('../plugins/update');

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

test('update: edition repo + core file detection', () => {
  assert.match(update.updateRepoUrl(), /pgwiz-md-litrop|PGWIZ-MD/);
  const core = update.coreFilesChanged('M\tlib/server.js\nM\tplugins/stsnd.js\nM\tpackage.json\nA\tREADME.md');
  assert.deepEqual(core, ['lib/server.js', 'package.json']);
  assert.deepEqual(update.coreFilesChanged('M\tplugins/ping.js'), []);
});

test('stsnd: help when no media quoted', async () => {
  const sent = [];
  const sock = { sendMessage: async (jid, content) => { sent.push(content); return {}; } };
  const message = { key: { remoteJid: '254700000001@s.whatsapp.net' }, message: { conversation: '.stsnd' } };
  await stsnd.handler(sock, message, [], {});
  assert.match(sent[0].text, /sound auto-detected/);
});

test('stsnd: quoted video becomes animated webp + ogg opus sound', { skip: !hasFfmpeg }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stsnd-test-'));
  const videoPath = path.join(dir, 'in.mp4');
  const gen = spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc=size=320x320:rate=15:duration=2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-shortest', videoPath]);
  assert.equal(gen.status, 0);
  const video = fs.readFileSync(videoPath);

  const sent = [];
  const sock = { sendMessage: async (jid, content) => { sent.push(content); return {}; } };
  const message = {
    key: { remoteJid: '254700000001@s.whatsapp.net' },
    message: {
      extendedTextMessage: {
        text: '.stsnd',
        contextInfo: { quotedMessage: { videoMessage: { mimetype: 'video/mp4' } } },
      },
    },
  };
  const deps = {
    downloadContentFromMessage: async () => (async function* () { yield video; })(),
  };
  await stsnd.handler(sock, message, [], { deps });
  assert.equal(sent.length, 1);
  assert.ok(Buffer.isBuffer(sent[0].sticker), 'sticker buffer');
  assert.equal(sent[0].sticker.slice(0, 4).toString(), 'RIFF');
  assert.equal(sent[0].sticker.slice(8, 12).toString(), 'WEBP');
  assert.ok(sent[0].sticker.includes(Buffer.from('ANMF')), 'animated webp');
  assert.ok(Buffer.isBuffer(sent[0].sound), 'sound buffer');
  assert.equal(sent[0].sound.slice(0, 4).toString(), 'OggS');
  assert.ok(sent[0].sound.includes(Buffer.from('OpusHead')), 'ogg opus');
  fs.rmSync(dir, { recursive: true, force: true });
});

const viewonce = require('../plugins/viewonce');
test('viewonce: text, voice, image extraction + auto-forward', async () => {
  const txt = viewonce.extractViewOnceMedia({ message: { extendedTextMessage: { text: 'secret', viewOnce: true } } });
  assert.equal(txt.mediaType, 'text'); assert.equal(txt.text, 'secret');
  const wrapped = viewonce.extractViewOnceMedia({ message: { viewOnceMessageV2: { message: { conversation: 'hi there' } } } });
  assert.equal(wrapped.mediaType, 'text'); assert.equal(wrapped.text, 'hi there');
  assert.equal(viewonce.extractViewOnceMedia({ message: { conversation: 'normal' } }), null);
  const voice = viewonce.extractViewOnceMedia({ message: { audioMessage: { viewOnce: true, ptt: true, seconds: 3 } } });
  assert.equal(voice.mediaType, 'audio');
  const img = viewonce.extractViewOnceMedia({ message: { imageMessage: { viewOnce: true, caption: 'c' } } });
  assert.equal(img.mediaType, 'image');

  const sent = [];
  const sock = { user: { id: '254700000001:5@s.whatsapp.net' },
    sendMessage: async (jid, content) => { sent.push({ jid, content }); return {}; } };
  const ok = await viewonce.handleViewOnceAutoForward(sock, {
    key: { id: 'VO1', remoteJid: '254711111111@s.whatsapp.net', fromMe: false },
    pushName: 'Sender', messageTimestamp: 1766784000,
    message: { extendedTextMessage: { text: 'the secret text', viewOnce: true } },
  }, { loadConfig: async () => ({ enabled: true }) });
  assert.equal(ok, true);
  assert.match(sent[0].content.text, /the secret text/);
});

test('sticker: auto-detect — silent video plain, .stsnd forces sound, image+words TTS', { skip: !hasFfmpeg }, async () => {
  assert.equal(stsnd.command, 'sticker');
  assert.ok(stsnd.aliases.includes('stsnd'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sticker-test-'));
  const silentPath = path.join(dir, 'silent.mp4');
  assert.equal(spawnSync('ffmpeg', ['-y','-hide_banner','-loglevel','error',
    '-f','lavfi','-i','testsrc=size=320x320:rate=15:duration=1','-an',silentPath]).status, 0);
  const silent = fs.readFileSync(silentPath);
  const deps = {
    downloadContentFromMessage: async () => (async function* () { yield silent; })(),
    ttsBuffer: async () => {
      const mp3 = path.join(dir, 'tts.mp3');
      spawnSync('ffmpeg', ['-y','-hide_banner','-loglevel','error','-f','lavfi','-i','sine=frequency=660:duration=1', mp3]);
      return fs.readFileSync(mp3);
    },
  };
  const mkMsg = (quoted) => ({ key: { remoteJid: '254700000001@s.whatsapp.net' },
    message: { extendedTextMessage: { text: '.sticker', contextInfo: { quotedMessage: quoted } } } });

  // .sticker on silent video -> plain, no sound key
  let sent = [];
  await stsnd.handler({ sendMessage: async (j,c) => sent.push(c) },
    mkMsg({ videoMessage: { mimetype: 'video/mp4' } }), [], { deps, invokedCmd: 'sticker' });
  assert.ok(Buffer.isBuffer(sent[0].sticker));
  assert.equal(sent[0].sound, undefined, 'silent video = plain sticker');

  // .stsnd on silent video -> forced sound
  sent = [];
  await stsnd.handler({ sendMessage: async (j,c) => sent.push(c) },
    mkMsg({ videoMessage: { mimetype: 'video/mp4' } }), [], { deps, invokedCmd: 'stsnd' });
  assert.ok(Buffer.isBuffer(sent[0].sound), '.stsnd forces sound');

  // .sticker image + words -> TTS sound; image alone -> plain
  const imgPath = path.join(dir, 'in.png');
  spawnSync('ffmpeg', ['-y','-hide_banner','-loglevel','error','-f','lavfi','-i','color=red:size=320x320','-frames:v','1',imgPath]);
  const img = fs.readFileSync(imgPath);
  const imgDeps = { ...deps, downloadContentFromMessage: async () => (async function* () { yield img; })() };
  sent = [];
  await stsnd.handler({ sendMessage: async (j,c) => sent.push(c) },
    mkMsg({ imageMessage: { mimetype: 'image/png' } }), ['hello'], { deps: imgDeps, invokedCmd: 'sticker' });
  assert.ok(Buffer.isBuffer(sent[0].sound), 'image+words speaks');
  sent = [];
  await stsnd.handler({ sendMessage: async (j,c) => sent.push(c) },
    mkMsg({ imageMessage: { mimetype: 'image/png' } }), [], { deps: imgDeps, invokedCmd: 'sticker' });
  assert.equal(sent[0].sound, undefined, 'image alone plain');
  sent = [];
  await stsnd.handler({ sendMessage: async (j,c) => sent.push(c) },
    mkMsg({ videoMessage: { mimetype: 'video/mp4' } }), ['f'], { deps, invokedCmd: 'sticker' });
  assert.ok(Buffer.isBuffer(sent[0].sound), '.sticker f forces sound');
  assert.equal(require('../lib/soundSticker').MAX_SECONDS, 30, 'audio cap 30s');
  fs.rmSync(dir, { recursive: true, force: true });
});
