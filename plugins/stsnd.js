const { toAnimatedWebp, toOggOpus, hasAudioStream } = require('../lib/soundSticker');

// .stsnd — sticker with sound (WhatsApp sound stickers, Dec 2026)
//   Reply to a video          -> animated sticker + the video's own sound
//   Reply to image/sticker
//     + .stsnd <words>        -> sticker + spoken words (TTS)
//   Reply to image/sticker    -> sticker + default PGWIZ sound
// Requires Baileys >= 7.2.2 (native { sticker, sound } send).
// Recipients need a WhatsApp version/account with sound stickers enabled;
// others see a silent sticker. Tap the speaker icon to play.

function unwrap(message) {
  let node = message?.message;
  for (let i = 0; i < 6 && node; i++) {
    const inner = node.ephemeralMessage?.message
      || node.deviceSentMessage?.message
      || node.documentWithCaptionMessage?.message
      || node.viewOnceMessage?.message
      || node.viewOnceMessageV2?.message
      || node.viewOnceMessageV2Extension?.message;
    if (!inner) break;
    node = inner;
  }
  return node || {};
}

function quotedNode(message) {
  const node = unwrap(message);
  const ctx = node.extendedTextMessage?.contextInfo
    || node.imageMessage?.contextInfo
    || node.videoMessage?.contextInfo;
  return ctx?.quotedMessage ? unwrap({ message: ctx.quotedMessage }) : null;
}

async function download(media, kind, deps = {}) {
  const downloadContentFromMessage = deps.downloadContentFromMessage
    || require('@whiskeysockets/baileys').downloadContentFromMessage;
  const stream = await downloadContentFromMessage(media, kind);
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function ttsBuffer(text, deps = {}) {
  if (deps.ttsBuffer) return deps.ttsBuffer(text);
  const axios = require('axios');
  const url = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=en&q=${encodeURIComponent(text.slice(0, 200))}`;
  const res = await axios.get(url, { responseType: 'arraybuffer', timeout: 15000 });
  if (!res.data || res.data.length < 100) throw new Error('TTS returned no audio');
  return Buffer.from(res.data);
}

async function buildSoundSticker(sock, message, args, deps = {}) {
  const quoted = quotedNode(message);
  const own = unwrap(message);
  const source = quoted && (quoted.videoMessage || quoted.imageMessage || quoted.stickerMessage)
    ? quoted
    : own;
  const words = (args || []).join(' ').trim();

  if (source.videoMessage) {
    const video = await download(source.videoMessage, 'video', deps);
    const [sticker, sound] = await Promise.all([
      toAnimatedWebp(video, 'mp4'),
      (async () => {
        if (words) return toOggOpus(await ttsBuffer(words, deps), 'mp3');
        if (!(await hasAudioStream(video, 'mp4'))) {
          return toOggOpus(await ttsBuffer('PGWIZ', deps), 'mp3');
        }
        return toOggOpus(video, 'mp4');
      })(),
    ]);
    return { sticker, sound };
  }

  const imageMedia = source.imageMessage || source.stickerMessage;
  if (imageMedia) {
    const kind = source.imageMessage ? 'image' : 'sticker';
    const ext = source.imageMessage
      ? ((imageMedia.mimetype || '').includes('png') ? 'png' : 'jpg')
      : 'webp';
    const img = await download(imageMedia, kind, deps);
    const [sticker, sound] = await Promise.all([
      toAnimatedWebp(img, ext),
      toOggOpus(await ttsBuffer(words || 'PGWIZ', deps), 'mp3'),
    ]);
    return { sticker, sound };
  }

  return null;
}

module.exports = {
  command: 'stsnd',
  aliases: ['soundsticker', 'stickerwithsound', 'stsound'],
  category: 'stickers',
  description: 'Create a sticker with sound (reply to a video, or image + words)',
  usage: 'Reply to video + .stsnd | Reply to image + .stsnd <words>',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    try {
      const built = await buildSoundSticker(sock, message, args, context.deps || {});
      if (!built) {
        return sock.sendMessage(chatId, {
          text: '🔊 *Sticker with sound*\n\n• Reply to a *video* with `.stsnd` — sticker plays the video sound\n• Reply to an *image/sticker* with `.stsnd <words>` — sticker speaks the words\n\nTap the speaker icon on the sticker to hear it.',
        }, { quoted: message });
      }
      return sock.sendMessage(chatId, {
        sticker: built.sticker,
        sound: built.sound,
      }, { quoted: message });
    } catch (err) {
      console.error('stsnd error:', err);
      return sock.sendMessage(chatId, {
        text: `❌ *Sound sticker failed:* ${err.message || err}`,
      }, { quoted: message });
    }
  },

  buildSoundSticker,
  quotedNode,
};
