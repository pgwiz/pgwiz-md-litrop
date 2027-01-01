const { toAnimatedWebp, toOggOpus, hasAudioStream } = require('../lib/soundSticker');

// .sticker — one sticker command, sound auto-detected (merged .stsnd)
//   Reply to video WITH audio   -> sound sticker (video's own sound)
//   Reply to video, no audio    -> plain animated sticker
//   Reply to image/sticker
//     + .sticker <words>        -> sticker + spoken words (TTS)
//   Reply to image/sticker      -> plain sticker
//   .stsnd (alias) or `.sticker f` forces sound: no source -> PGWIZ TTS.
// Audio cap: first 30s, mono 48kHz Opus 64kbps (~240KB), hard cap 950KB;
// sticker animated 512x512 WebP, cap 950KB. (Baileys cap <=1MB/<=30s.)
// Requires Baileys >= 7.2.2 (native { sticker, sound } send).
// Recipients need sound stickers enabled; others see a silent sticker.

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

async function buildSoundSticker(sock, message, args, deps = {}, forceSound = false) {
  const quoted = quotedNode(message);
  const own = unwrap(message);
  const source = quoted && (quoted.videoMessage || quoted.imageMessage || quoted.stickerMessage)
    ? quoted
    : own;
  const argList = [...(args || [])];
  // `.sticker f` / `.sticker force` forces sound even with no sound source
  if (argList.length && /^(f|force)$/i.test(argList[0])) { forceSound = true; argList.shift(); }
  const words = argList.join(' ').trim();

  if (source.videoMessage) {
    const video = await download(source.videoMessage, 'video', deps);
    const [sticker, sound] = await Promise.all([
      toAnimatedWebp(video, 'mp4'),
      (async () => {
        if (words) return toOggOpus(await ttsBuffer(words, deps), 'mp3');
        if (await hasAudioStream(video, 'mp4')) return toOggOpus(video, 'mp4');
        // Auto-detect: silent video -> plain sticker (.stsnd forces TTS)
        return forceSound ? toOggOpus(await ttsBuffer('PGWIZ', deps), 'mp3') : null;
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
      (words || forceSound)
        ? toOggOpus(await ttsBuffer(words || 'PGWIZ', deps), 'mp3')
        : Promise.resolve(null),
    ]);
    return { sticker, sound };
  }

  return null;
}

module.exports = {
  command: 'sticker',
  aliases: ['s', 'stsnd', 'soundsticker', 'stickerwithsound', 'stsound'],
  category: 'stickers',
  description: 'Create a sticker; sound auto-detected from video audio or words',
  usage: 'Reply to video/image + .sticker [f] [words] | .stsnd forces sound',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    try {
      const invoked = String(context.invokedCmd || context.commandName || '').toLowerCase();
      const forceSound = ['stsnd', 'soundsticker', 'stickerwithsound', 'stsound'].includes(invoked);
      const built = await buildSoundSticker(sock, message, args, context.deps || {}, forceSound);
      if (!built) {
        return sock.sendMessage(chatId, {
          text: '🎭 *Sticker* (sound auto-detected)\n\n• Reply to a *video* with `.sticker` — if it has audio, the sticker plays it\n• Reply to an *image/sticker* with `.sticker <words>` — sticker speaks the words\n• No sound source — plain sticker (`.stsnd` forces sound)\n\nTap the speaker icon on a sound sticker to hear it.',
        }, { quoted: message });
      }
      return sock.sendMessage(chatId, built.sound
        ? { sticker: built.sticker, sound: built.sound }
        : { sticker: built.sticker }, { quoted: message });
    } catch (err) {
      console.error('stsnd error:', err);
      return sock.sendMessage(chatId, {
        text: `❌ *Sticker failed:* ${err.message || err}`,
      }, { quoted: message });
    }
  },

  buildSoundSticker,
  quotedNode,
};
