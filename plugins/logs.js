const { readTail } = require('../lib/persistentLog');

// .logs [n] — last n persistent log lines (file + DB ring), owner only.
// For when panel logs are gone / DB-only and you need the failure reason.
module.exports = {
  command: 'logs',
  aliases: ['botlogs', 'log', 'dllogs', 'downloadlogs'],
  category: 'owner',
  description: 'Show recent persistent bot logs (owner only)',
  usage: '.logs [count] | .dllogs (txt file dump)',
  ownerOnly: true,
  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const invoked = String(context.invokedCmd || context.commandName || '').toLowerCase();
    const asFile = invoked === 'dllogs' || invoked === 'downloadlogs' || (args[0] || '').toLowerCase() === 'file';
    const n = Math.min(Math.max(parseInt(args.find(a => /^\d+$/.test(a)), 10) || (asFile ? 200 : 40), 1), 200);
    const lines = await readTail(n);
    if (asFile) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const dump = `PGWIZ-MD persistent logs (DB ring + file)\nGenerated: ${new Date().toISOString()}\nLines: ${lines.length}\n\n` + lines.join('\n') + '\n';
      return sock.sendMessage(chatId, {
        document: Buffer.from(dump, 'utf8'),
        mimetype: 'text/plain',
        fileName: `pgwiz-logs-${stamp}.txt`,
        caption: `🧾 ${lines.length} log lines (persistent DB + file)`,
      }, { quoted: message });
    }
    const text = lines.length
      ? `🧾 *Last ${lines.length} log lines*\n\n` + lines.join('\n').slice(-3500)
      : '🧾 No persistent logs yet.';
    return sock.sendMessage(chatId, { text }, { quoted: message });
  },
};
