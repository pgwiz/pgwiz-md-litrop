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
  assert.match(sent[0].text, /Sticker with sound/);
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
