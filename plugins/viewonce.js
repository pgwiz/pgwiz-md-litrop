const fs = require('fs');
const path = require('path');
const settings = require('../settings');

// View-once handling:
//  - Manual: reply to a view-once media with .viewonce / .vv (in chat),
//    .vvadmin / .vvowner (forward to owner).
//  - Auto-forward (default ON): every incoming view-once image/video/audio
//    is downloaded, decrypted and re-sent as normal media to the owner's
//    own personal DM (self chat). Toggle with .viewonce on|off|status
//    (owner-only). Persisted in data/viewonce.json, or the DB settings
//    store when a database is configured. VIEWONCE_AUTO_FORWARD=false in
//    the environment only sets the initial default before any toggle.

const CONFIG_PATH = process.env.VIEWONCE_CONFIG_PATH
  || path.join(__dirname, '../data/viewonce.json');
const HAS_DB = !!(process.env.MONGO_URL || process.env.POSTGRES_URL
  || process.env.MYSQL_URL || process.env.DB_URL);

function envDefaultEnabled() {
  const v = process.env.VIEWONCE_AUTO_FORWARD;
  if (v === undefined || String(v).trim() === '') return true; // default ON
  return !['false', '0', 'off', 'no'].includes(String(v).trim().toLowerCase());
}

async function loadViewOnceConfig(deps = {}) {
  if (deps.loadConfig) return deps.loadConfig();
  try {
    if (HAS_DB) {
      const store = require('../lib/lightweight_store');
      const config = await store.getSetting('global', 'viewonceAutoForward');
      if (config && typeof config.enabled === 'boolean') return config;
    } else if (fs.existsSync(CONFIG_PATH)) {
      const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
      if (config && typeof config.enabled === 'boolean') return config;
    }
  } catch { /* fall through to default */ }
  return { enabled: envDefaultEnabled() };
}

async function saveViewOnceConfig(config, deps = {}) {
  if (deps.saveConfig) return deps.saveConfig(config);
  if (HAS_DB) {
    const store = require('../lib/lightweight_store');
    await store.saveSetting('global', 'viewonceAutoForward', config);
  } else {
    fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
  }
}

// Unwrap ephemeral / deviceSent / documentWithCaption layers, then look for
// a view-once container (V1, V2, V2 extension) or media flagged viewOnce.
function extractViewOnceMedia(message) {
  let node = message?.message;
  for (let depth = 0; depth < 6 && node; depth++) {
    const inner = node.ephemeralMessage?.message
      || node.deviceSentMessage?.message
      || node.documentWithCaptionMessage?.message;
    if (!inner) break;
    node = inner;
  }
  if (!node) return null;

  const container = node.viewOnceMessage?.message
    || node.viewOnceMessageV2?.message
    || node.viewOnceMessageV2Extension?.message;
  const mediaNode = container || node;
  const isViewOnce = !!container
    || mediaNode.imageMessage?.viewOnce === true
    || mediaNode.videoMessage?.viewOnce === true
    || mediaNode.audioMessage?.viewOnce === true
    || mediaNode.documentMessage?.viewOnce === true
    || mediaNode.stickerMessage?.viewOnce === true
    || mediaNode.extendedTextMessage?.viewOnce === true;
  if (!isViewOnce) return null;

  // View-once text (WhatsApp beta Nov 2026): ExtendedTextMessage.viewOnce
  // (field 30) or plain/extended text inside a viewOnce wrapper.
  const text = mediaNode.extendedTextMessage?.text
    || (container ? mediaNode.conversation : null);
  if (text) {
    return { mediaType: 'text', mediaMessage: mediaNode.extendedTextMessage || {}, caption: '', text };
  }

  if (mediaNode.imageMessage) {
    return { mediaType: 'image', mediaMessage: mediaNode.imageMessage, caption: mediaNode.imageMessage.caption || '' };
  }
  if (mediaNode.videoMessage) {
    return { mediaType: 'video', mediaMessage: mediaNode.videoMessage, caption: mediaNode.videoMessage.caption || '' };
  }
  if (mediaNode.audioMessage) {
    return { mediaType: 'audio', mediaMessage: mediaNode.audioMessage, caption: '' };
  }
  if (mediaNode.documentMessage) {
    return { mediaType: 'document', mediaMessage: mediaNode.documentMessage, caption: mediaNode.documentMessage.caption || '' };
  }
  if (mediaNode.stickerMessage) {
    return { mediaType: 'sticker', mediaMessage: mediaNode.stickerMessage, caption: '' };
  }
  // Deep fallback (unknown wrapper names): shared extractor walks the tree.
  try {
    const deep = require('../lib/viewOnceMedia').extract(message);
    if (deep) return { mediaType: deep.type, mediaMessage: deep.media, caption: deep.media.caption || '' };
  } catch {}
  return null;
}

function normalizeJid(jid) {
  if (!jid) return '';
  return String(jid).replace(/:\d+@/, '@');
}

// The owner's own personal DM: the bot account's own JID (self chat).
// Prefer the phone-number JID; fall back to a configured owner number.
function resolveSelfJid(sock) {
  const own = normalizeJid(sock?.user?.id);
  if (own.endsWith('@s.whatsapp.net')) return own;
  const configured = (settings.ownerNumber || [])
    .map((n) => String(n).replace(/[^0-9]/g, ''))
    .find((digits) => digits.length >= 7 && digits.length <= 13);
  if (configured) return `${configured}@s.whatsapp.net`;
  return own || '';
}

async function resolveSelfJidAsync(sock) {
  const own = normalizeJid(sock?.user?.id);
  if (own.endsWith('@s.whatsapp.net')) return own;
  const lid = normalizeJid(sock?.user?.lid) || (own.endsWith('@lid') ? own : '');
  if (lid) {
    try {
      const pn = await sock?.signalRepository?.lidMapping?.getPNForLID?.(lid);
      const n = normalizeJid(pn);
      if (n.endsWith('@s.whatsapp.net')) return n;
    } catch {}
  }
  return resolveSelfJid(sock);
}

function isSelfChat(sock, remoteJid) {
  const remote = normalizeJid(remoteJid);
  if (!remote) return true;
  return remote === resolveSelfJid(sock)
    || remote === normalizeJid(sock?.user?.id)
    || remote === normalizeJid(sock?.user?.lid);
}

async function downloadMedia(mediaMessage, mediaType, deps = {}) {
  const download = deps.downloadContentFromMessage
    || require('../lib/baileys/loader').downloadContentFromMessage;
  const stream = await download(mediaMessage, mediaType);
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

// Retrieve via shared lib: antivv/capture cache -> original message store
// (stanzaId, LID/PN aliases) -> direct download -> reupload-request on
// 404/410. Quoted copies are often stripped of url/directPath/mediaKey
// ("No valid media URL / directPath"), so quoted-only download fails real.
async function retrieveViewOnce(sock, message, ctx, chatId, deps = {}) {
  const vm = require('../lib/viewOnceMedia');
  const original = await vm.resolveOriginal(sock, message, ctx, chatId, deps);
  const opts = deps.loader ? { loader: deps.loader }
    : deps.downloadContentFromMessage
      ? { loader: { downloadContentFromMessage: deps.downloadContentFromMessage } }
      : {};
  return vm.downloadViewOnce(sock, original, opts);
}

function formatTime(message) {
  let ts = message?.messageTimestamp;
  if (ts && typeof ts === 'object') ts = ts.low || (ts.toNumber ? ts.toNumber() : 0);
  const date = ts ? new Date(Number(ts) * 1000) : new Date();
  try {
    return date.toLocaleString('en-GB', { timeZone: settings.timeZone || 'Africa/Nairobi' });
  } catch {
    return date.toISOString();
  }
}

async function buildCaption(sock, message, mediaType, originalCaption) {
  const sender = message.key.participant || message.key.remoteJid || '';
  const chatId = message.key.remoteJid || '';
  let chatLabel = chatId.endsWith('@g.us') ? `Group ${chatId}` : `DM ${chatId}`;
  if (chatId.endsWith('@g.us') && sock?.groupMetadata) {
    try {
      const meta = await sock.groupMetadata(chatId);
      if (meta?.subject) chatLabel = `Group: ${meta.subject}`;
    } catch { /* keep JID label */ }
  }
  const lines = [
    `*View-once ${mediaType}* (auto-forwarded)`,
    `From: ${message.pushName ? `${message.pushName} ` : ''}(${sender})`,
    `Chat: ${chatLabel}`,
    `Time: ${formatTime(message)}`,
  ];
  if (originalCaption) lines.push('', originalCaption);
  return lines.join('\n');
}

const forwardedIds = new Set();

async function handleViewOnceAutoForward(sock, message, deps = {}) {
  let dedupeKey = null;
  let selfJid = '';
  try {
    if (!message?.key?.id) return false;
    const found = extractViewOnceMedia(message);
    if (!found) return false;
    // Cache original immediately (even if auto-forward off / own message)
    // so a later .vv reply can retrieve it after the quoted copy is stripped.
    try { require('../lib/viewOnceMedia').cacheMessage(message); } catch {}
    if (message.key.fromMe) return false;
    if (isSelfChat(sock, message.key.remoteJid)) return false;

    const config = await loadViewOnceConfig(deps);
    if (!config.enabled) return false;

    dedupeKey = `${message.key.remoteJid}_${message.key.id}`;
    if (forwardedIds.has(dedupeKey)) return false;
    forwardedIds.add(dedupeKey);
    if (forwardedIds.size > 5000) forwardedIds.clear();

    selfJid = await resolveSelfJidAsync(sock);
    console.log(`[VIEWONCE] auto-forward ${found.mediaType} id=…${String(message.key.id).slice(-4)}`);
    if (!selfJid) return false;

    const caption = await buildCaption(sock, message, found.mediaType, found.caption);
    if (found.mediaType === 'text') {
      await sock.sendMessage(selfJid, { text: `${caption}\n\n${found.text}` });
      return true;
    }
    const buffer = (deps.downloadContentFromMessage && !deps.loader)
      ? await downloadMedia(found.mediaMessage, found.mediaType, deps)
      : (await retrieveViewOnce(sock, message, null, message.key.remoteJid, deps)).buffer;

    if (found.mediaType === 'image') {
      await sock.sendMessage(selfJid, { image: buffer, caption });
    } else if (found.mediaType === 'video') {
      await sock.sendMessage(selfJid, { video: buffer, caption });
    } else if (found.mediaType === 'document') {
      await sock.sendMessage(selfJid, { document: buffer, mimetype: found.mediaMessage.mimetype || 'application/octet-stream', fileName: found.mediaMessage.fileName || 'viewonce-document', caption });
    } else if (found.mediaType === 'sticker') {
      await sock.sendMessage(selfJid, { text: caption });
      await sock.sendMessage(selfJid, { sticker: buffer });
    } else {
      // Audio carries no caption on WhatsApp: send the info text, then the
      // real audio as a normal (replayable) voice note / audio file.
      await sock.sendMessage(selfJid, { text: caption });
      await sock.sendMessage(selfJid, {
        audio: buffer,
        mimetype: found.mediaMessage.mimetype || 'audio/ogg; codecs=opus',
        ptt: found.mediaMessage.ptt === true,
        seconds: found.mediaMessage.seconds,
        waveform: found.mediaMessage.waveform,
      });
    }
    return true;
  } catch (error) {
    if (dedupeKey) forwardedIds.delete(dedupeKey); // allow retry, never silent-drop
    console.error('View-once auto-forward failed:', error.message);
    try {
      const target = selfJid || await resolveSelfJidAsync(sock);
      if (target) await sock.sendMessage(target, { text: `⚠️ View-once auto-forward failed (${String(error?.message || error).replace(/https?:\/\/\S+/g, '<url>').slice(0, 160)}). Reply to it with .vv to retry.` });
    } catch {}
    return false;
  }
}

function senderIsOwner(message, context) {
  if (message?.key?.fromMe) return true;
  if (context?.isOwnerOrSudoCheck || context?.senderIsOwnerOrSudo) return true;
  const senderDigits = String(context?.senderId || message?.key?.participant || message?.key?.remoteJid || '')
    .split('@')[0].replace(/[^0-9]/g, '');
  return !!senderDigits && (settings.ownerNumber || [])
    .some((n) => String(n).replace(/[^0-9]/g, '') === senderDigits);
}

module.exports = {
  command: 'viewonce',
  aliases: ['viewmedia', 'vv', 'vvadmin', 'vvowner'],
  category: 'general',
  description: 'Re-send a view-once media, forward to owner (.vvadmin), or toggle auto-forward to owner DM (.viewonce on|off|status)',
  usage: '.viewonce (reply to view-once media) | .vvadmin | .viewonce on|off|status',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const invokedCmd = (context.invokedCmd || context.command || '').toLowerCase();
    const action = (args[0] || '').toLowerCase();

    // Toggle: .viewonce on|off|status (owner-only)
    if (['on', 'off', 'status'].includes(action)) {
      if (!senderIsOwner(message, context)) {
        await sock.sendMessage(chatId, {
          text: '❌ Only the owner can change view-once auto-forward.'
        }, { quoted: message });
        return;
      }
      if (action === 'status') {
        const config = await loadViewOnceConfig();
        await sock.sendMessage(chatId, {
          text: `👁️ View-once auto-forward to owner DM: *${config.enabled ? 'ON' : 'OFF'}*\nUse \`.viewonce on\` / \`.viewonce off\` to change.`
        }, { quoted: message });
        return;
      }
      const enabled = action === 'on';
      await saveViewOnceConfig({ enabled });
      await sock.sendMessage(chatId, {
        text: enabled
          ? '✅ View-once auto-forward *ON* — view-once media will be sent to your personal DM.'
          : '❌ View-once auto-forward *OFF*.'
      }, { quoted: message });
      return;
    }

    const isToOwner = invokedCmd === 'vvadmin' || invokedCmd === 'vvowner' || action === 'owner';

    try {
      const vm = require('../lib/viewOnceMedia');
      const ctx = vm.quotedContext(message)
        || message.message?.extendedTextMessage?.contextInfo || null;
      const quoted = ctx?.quotedMessage;
      const found = quoted ? extractViewOnceMedia({ message: quoted }) : null;
      // Legacy fallback: quoted media with fileLength (pre-flag view-once)
      let mediaType = found?.mediaType || '';
      let mediaMessage = found?.mediaMessage || null;
      let caption = found?.caption || '';
      if (!mediaMessage && quoted) {
        for (const [type, node] of [['image', quoted.imageMessage], ['video', quoted.videoMessage], ['audio', quoted.audioMessage], ['document', quoted.documentMessage], ['sticker', quoted.stickerMessage]]) {
          if (node && node.fileLength) {
            mediaType = type;
            mediaMessage = node;
            caption = node.caption || '';
            break;
          }
        }
      }

      if (!mediaType || !mediaMessage) {
        await sock.sendMessage(chatId, {
          text: '❌ Please reply to a valid view-once text, image, video, voice note, document, or sticker.\nToggle auto-forward: `.viewonce on|off|status`'
        }, { quoted: message });
        return;
      }

      let targetDestination = chatId;
      if (isToOwner) {
        targetDestination = await resolveSelfJidAsync(sock);
        if (!targetDestination) {
          await sock.sendMessage(chatId, {
            text: '❌ Main admin / owner number is not configured in settings.'
          }, { quoted: message });
          return;
        }
      }

      if (mediaType === 'text') {
        await sock.sendMessage(targetDestination, { text: found.text });
        if (isToOwner) await sock.sendMessage(chatId, { react: { text: '✅', key: message.key } });
        return;
      }
      // Cache/resolve/reupload path first; quoted-only download is last resort
      // inside retrieveViewOnce (quoted copies lose url/directPath).
      let buffer;
      try {
        buffer = (await retrieveViewOnce(sock, message, ctx, chatId, context.deps || {})).buffer;
      } catch (e1) {
        console.error(`[VIEWONCE] retrieve failed id=…${String(ctx?.stanzaId || '').slice(-4)} type=${mediaType} reason=${String(e1?.message || e1).replace(/https?:\/\/\S+/g, '<url>').slice(0, 200)}`);
        throw e1;
      }
      const prefixCaption = isToOwner ? `Forwarded ViewOnce ${mediaType.toUpperCase()}\n\n` : '';

      let messageContent = {};
      if (mediaType === 'image') {
        messageContent = { image: buffer, caption: prefixCaption + (caption || '') };
      } else if (mediaType === 'video') {
        messageContent = { video: buffer, caption: prefixCaption + (caption || '') };
      } else if (mediaType === 'audio') {
        messageContent = { audio: buffer, mimetype: mediaMessage.mimetype || 'audio/ogg; codecs=opus', ptt: mediaMessage.ptt === true, seconds: mediaMessage.seconds, waveform: mediaMessage.waveform };
      } else if (mediaType === 'document') {
        messageContent = { document: buffer, mimetype: mediaMessage.mimetype || 'application/octet-stream', fileName: mediaMessage.fileName || 'viewonce-document', caption: prefixCaption + (caption || '') };
      } else if (mediaType === 'sticker') {
        messageContent = { sticker: buffer };
      }

      await sock.sendMessage(targetDestination, messageContent);

      if (isToOwner) {
        await sock.sendMessage(chatId, { react: { text: '✅', key: message.key } });
      }
    } catch (error) {
      console.error('Error in viewonceCommand:', error);
      await sock.sendMessage(chatId, {
        text: `❌ Failed to retrieve the view-once media: ${String(error?.message || error).replace(/https?:\/\/\S+/g, '<url>').slice(0, 200)}\nCheck \`.logs 40\` for the stage that failed.`
      }, { quoted: message });
    }
  },

  handleViewOnceAutoForward,
  retrieveViewOnce,
  extractViewOnceMedia,
  loadViewOnceConfig,
  saveViewOnceConfig,
  resolveSelfJid,
  resolveSelfJidAsync,
  isSelfChat,
};
