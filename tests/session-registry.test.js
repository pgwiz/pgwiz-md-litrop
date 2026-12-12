'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { SessionRegistry, sanitizeId } = require('../lib/sessionRegistry');

function fakeRegistry(opts = {}) {
  const started = [];
  const reg = new SessionRegistry({
    startSession: async (id, authDir, manager) => {
      started.push({ id, authDir, manager });
      return { ws: { terminate() { this.dead = true; } } };
    },
    log: () => {},
    ...opts,
  });
  return { reg, started };
}

test('capacity on 512MB defaults: 4 sessions budgeted, 5th refused', async () => {
  const { reg } = fakeRegistry();
  assert.equal(reg.capacity(), 4); // (448-96)/75 = 4.69
  for (const id of ['a', 'b', 'c', 'd']) await reg.add(id);
  await assert.rejects(() => reg.add('e'), /memory budget/);
  assert.equal(reg.status().sessions.length, 4);
});

test('sessions get isolated auth dirs and stay-on-terminal managers', async () => {
  const { reg, started } = fakeRegistry();
  await reg.add('main');
  await reg.add('support');
  assert.notEqual(started[0].authDir, started[1].authDir);
  assert.equal(started[0].manager.terminalAction, 'stay');
  assert.equal(started[1].manager.terminalAction, 'stay');
});

test('duplicate id refused; remove stops only that session', async () => {
  const { reg } = fakeRegistry();
  await reg.add('main');
  await assert.rejects(() => reg.add('main'), /already registered/);
  await reg.add('support');
  assert.equal(await reg.remove('main'), true);
  assert.deepEqual(reg.status().sessions.map(s => s.id), ['support']);
  assert.equal(await reg.remove('nope'), false);
});

test('sanitizeId strips path traversal', () => {
  assert.equal(sanitizeId('../../etc'), 'etc');
  assert.throws(() => sanitizeId('///'), /session id required/);
});
