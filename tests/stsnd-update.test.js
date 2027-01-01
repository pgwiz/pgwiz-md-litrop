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
