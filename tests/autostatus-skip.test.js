const assert = require('assert');
// Fast pacing + retries for tests
process.env.AUTO_STATUS_VIEW_DELAY_MIN = '0';
process.env.AUTO_STATUS_VIEW_DELAY_MAX = '0';
process.env.AUTO_STATUS_REACT_DELAY_MIN = '0';
process.env.AUTO_STATUS_REACT_DELAY_MAX = '0';
process.env.AUTO_STATUS_RETRY_MS = '50';

const { getStatusSkipReason, viewStatus, handleStatusUpdate, isOldAppendStatus } = require('../plugins/autostatus');

const sockBase = { user: { id: '254700000001:64@s.whatsapp.net', lid: '999:3@lid' } };
const msg = (over = {}) => ({
  key: { remoteJid: 'status@broadcast', id: 'S1', participant: '123:5@lid', fromMe: false },
  messageTimestamp: Math.floor(Date.now() / 1000),
  message: { imageMessage: {} },
  ...over
});

(async () => {
  // Skip reasons: only revoke/own/reaction-only are permanent skips
  assert.strictEqual(getStatusSkipReason(msg(), sockBase), null);
  assert.strictEqual(getStatusSkipReason(msg({ messageStubType: 2, message: undefined }), sockBase), 'ciphertext');
  assert.strictEqual(getStatusSkipReason(msg({ messageStubType: 3, message: undefined }), sockBase), 'ciphertext', 'FUTUREPROOF stub must fall back, not skip');
  assert.strictEqual(getStatusSkipReason(msg({ messageStubType: 19, message: undefined }), sockBase), 'ciphertext');
  assert.strictEqual(getStatusSkipReason(msg({ messageStubType: 1, message: undefined }), sockBase), 'protocol/revoke');
  assert.strictEqual(getStatusSkipReason(msg({ message: { senderKeyDistributionMessage: {} } }), sockBase), 'ciphertext');
  assert.strictEqual(getStatusSkipReason(msg({ message: { reactionMessage: {} } }), sockBase), 'no-content');
  assert.strictEqual(getStatusSkipReason(msg({ key: { remoteJid: 'status@broadcast', id: 'S2', participant: '999@lid' } }), sockBase), 'own-lid');

  // viewStatus: normalized participant, retries, receipt fallback
  let seen = null;
  assert.strictEqual(await viewStatus({ readMessages: async k => { seen = k; } }, msg().key), true);
  assert.strictEqual(seen[0].participant, '123@lid', 'device suffix stripped for view receipt');
  let tries = 0;
  assert.strictEqual(await viewStatus({ readMessages: async () => { if (++tries < 3) throw new Error('boom'); } }, msg().key), true);
  let receipt = null;
  assert.strictEqual(await viewStatus({
    readMessages: async () => { throw new Error('no session'); },
    sendReceipt: async (...a) => { receipt = a; }
  }, msg().key), true);
  assert.deepStrictEqual(receipt, ['status@broadcast', '123@lid', ['S1'], 'read']);

  // Batch: 12 statuses viewed concurrently (serial would still pass here with
  // 0 delays, so assert all viewed + reacted exactly once)
  const viewed = [], reacted = [];
  const sock = {
    ...sockBase,
    readMessages: async keys => { viewed.push(keys[0].id); },
    relayMessage: async (jid, m) => { reacted.push(m.reactionMessage.key.id); },
    getUSyncDevices: async () => [], assertSessions: async () => {}
  };
  const batch = Array.from({ length: 12 }, (_, i) =>
    msg({ key: { remoteJid: 'status@broadcast', id: 'B' + i, participant: `200${i}@lid`, fromMe: false } }));
  await handleStatusUpdate(sock, { messages: batch });
  assert.strictEqual(viewed.length, 12, 'all batch statuses viewed');
  assert.strictEqual(reacted.length, 12, 'all batch statuses reacted');
  // Duplicate re-emit (device variant) does not re-view
  await handleStatusUpdate(sock, { messages: [msg({ key: { remoteJid: 'status@broadcast', id: 'B0', participant: '2000:9@lid', fromMe: false } })] });
  assert.strictEqual(viewed.length, 12, 'dedupe across device suffix');

  // Transient view failure -> scheduled retry eventually views (not skipped)
  let failFirst = true; const viewed2 = [];
  const sock2 = {
    ...sockBase,
    readMessages: async keys => {
      if (failFirst) { failFirst = false; throw new Error('conn closed'); }
      // viewStatus retries internally 3x; make all 3 fail first round
      if (viewed2.length === 0 && sock2._round === undefined) { sock2._n = (sock2._n || 0) + 1; if (sock2._n <= 3) throw new Error('conn closed'); }
      viewed2.push(keys[0].id);
    },
    sendReceipt: async () => { if (!sock2._receiptOk) throw new Error('down'); viewed2.push('R1'); },
    relayMessage: async () => {},
    getUSyncDevices: async () => [], assertSessions: async () => {}
  };
  await handleStatusUpdate(sock2, { messages: [msg({ key: { remoteJid: 'status@broadcast', id: 'R1', participant: '300@lid', fromMe: false } })] });
  assert.strictEqual(viewed2.length, 0, 'first round failed');
  sock2._receiptOk = true;
  for (let i=0;i<40 && !viewed2.includes('R1');i++) await new Promise(r => setTimeout(r, 250));
  assert.ok(viewed2.includes('R1'), 'retry viewed the status instead of skipping it');

  // Old append (offline backlog): viewed, not reacted, not skipped
  const old = msg({ key: { remoteJid: 'status@broadcast', id: 'OLD1', participant: '400@lid', fromMe: false },
    messageTimestamp: Math.floor(Date.now() / 1000) - 3600 });
  assert.strictEqual(isOldAppendStatus(old, 'append'), true);
  assert.strictEqual(isOldAppendStatus(old, 'notify'), false);
  assert.strictEqual(getStatusSkipReason(old, sockBase, 'append'), null, 'old append must not be stale-skipped');
  const viewed3 = [], reacted3 = [];
  await handleStatusUpdate({ ...sockBase,
    readMessages: async k => viewed3.push(k[0].id),
    relayMessage: async (j, m) => reacted3.push(m.reactionMessage.key.id),
    getUSyncDevices: async () => [], assertSessions: async () => {} },
    { type: 'append', messages: [old] });
  assert.deepStrictEqual(viewed3, ['OLD1'], 'old append viewed');
  assert.deepStrictEqual(reacted3, [], 'old append not reacted');

  console.log('autostatus-skip: all pass');
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
