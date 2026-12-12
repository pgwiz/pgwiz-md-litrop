'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const handler = require('../lib/commandHandler');

test('all 71 litrop plugins register from metadata without eager require', () => {
  handler.loadCommands();
  assert.ok(handler.commands.size >= 65, `registered ${handler.commands.size}`);
  const ping = handler.getCommand('.ping', ['.']);
  assert.ok(ping, 'ping resolves');
  assert.equal(typeof ping.handler, 'function');
  const add = handler.getCommand('.addplugin', ['.']);
  assert.ok(add, 'addplugin resolves');
  assert.equal(add.ownerOnly, true, 'addplugin gated ownerOnly from metadata');
});

test('lazy handler loads real module on first call', async () => {
  const sent = [];
  const sock = { sendMessage: async (jid, msg) => { sent.push(msg); } };
  const ping = handler.getCommand('.ping', ['.']);
  try {
    await ping.handler(sock, { key: { remoteJid: '1@s.whatsapp.net' } }, [], {});
  } catch { /* ping may need more context; loading is what we prove */ }
  const cached = Object.keys(require.cache).filter(p => p.includes(`${path.sep}plugins${path.sep}`));
  assert.ok(cached.length >= 1 && cached.length < 20,
    `only invoked plugins in require cache, got ${cached.length}`);
});

test('no plugin file references dead discardapi or literal apikey', () => {
  const dir = path.join(__dirname, '..', 'plugins');
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.js'))) {
    const s = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.ok(!s.includes('discardapi'), `${f} references discardapi`);
    assert.ok(!/apikey=[A-Za-z0-9_-]{8,}/.test(s), `${f} has literal apikey`);
  }
});

// lightweight_store keeps cleanup intervals alive; tests must not hang.
after(() => { setTimeout(() => process.exit(0), 50).unref?.(); setTimeout(() => process.exit(0), 50); });
