const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

// WhatsApp sound stickers (Dec 2026): animated 512x512 WebP + separate
// Ogg/Opus clip, sent together as audioStickerMessage (proto field 134)
// wrapping stickerMessage with embedded audioMessage (field 26).
// Baileys >= 7.2.2 supports this natively via sendMessage({ sticker, sound }).

const MAX_SECONDS = 30; // Baileys/WhatsApp sound-sticker cap: <=30s, <=1MB
const MAX_BYTES = 950 * 1024;

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args]);
    let err = '';
    p.stderr.on('data', d => { err += d; });
    p.on('error', reject);
    p.on('close', code => code === 0 ? resolve() : reject(new Error(`ffmpeg failed: ${err.slice(-300)}`)));
  });
}

async function withTmp(files, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stsnd-'));
  try {
    const paths = {};
    for (const [name, buf] of Object.entries(files)) {
      paths[name] = path.join(dir, name);
      if (buf) fs.writeFileSync(paths[name], buf);
    }
    return await fn(dir, paths);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Animated WebP sticker from video/gif/animated webp. Static images get a
// slow zoom so WhatsApp accepts them as animated (sound stickers must animate).
async function toAnimatedWebp(buffer, ext = 'mp4', { seconds = MAX_SECONDS } = {}) {
  // Visual loops at most 10s (30s WebP blows the 950KB cap); audio keeps
  // its full length up to the 30s cap in toOggOpus.
  seconds = Math.min(seconds, 10);
  return withTmp({ [`in.${ext}`]: buffer, 'out.webp': null }, async (dir, p) => {
    const isStatic = ['jpg', 'jpeg', 'png'].includes(ext.toLowerCase());
    const vf = isStatic
      ? `scale=512:512:force_original_aspect_ratio=increase,crop=512:512,zoompan=z='min(zoom+0.0015,1.15)':d=60:s=512x512:fps=15`
      : `fps=15,scale=512:512:force_original_aspect_ratio=increase,crop=512:512`;
    for (const quality of [70, 50, 35, 20]) {
      await runFfmpeg([
        ...(isStatic ? ['-loop', '1'] : []),
        '-i', p[`in.${ext}`],
        '-t', String(isStatic ? 4 : seconds),
        '-vf', vf,
        '-c:v', 'libwebp', '-lossless', '0', '-q:v', String(quality),
        '-loop', '0', '-an',
        p['out.webp'],
      ]);
      const out = fs.readFileSync(p['out.webp']);
      if (out.length <= MAX_BYTES || quality === 20) return out;
    }
  });
}

// Mono 48kHz Ogg/Opus, cover-art/video streams stripped (-vn -map 0:a:0).
async function toOggOpus(buffer, ext = 'mp4', { seconds = MAX_SECONDS } = {}) {
  return withTmp({ [`in.${ext}`]: buffer, 'out.ogg': null }, async (dir, p) => {
    await runFfmpeg([
      '-i', p[`in.${ext}`],
      '-vn', '-map', '0:a:0',
      '-t', String(seconds),
      '-ac', '1', '-ar', '48000',
      '-c:a', 'libopus', '-b:a', '64k', '-vbr', 'on',
      p['out.ogg'],
    ]);
    const out = fs.readFileSync(p['out.ogg']);
    if (out.length > MAX_BYTES) throw new Error('Sound clip too large after conversion');
    return out;
  });
}

async function hasAudioStream(buffer, ext = 'mp4') {
  return withTmp({ [`in.${ext}`]: buffer }, async (dir, p) => {
    return new Promise(resolve => {
      const probe = spawn('ffprobe', ['-v', 'error', '-select_streams', 'a',
        '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', p[`in.${ext}`]]);
      let out = '';
      probe.stdout.on('data', d => { out += d; });
      probe.on('error', () => resolve(false));
      probe.on('close', () => resolve(out.includes('audio')));
    });
  });
}

module.exports = { toAnimatedWebp, toOggOpus, hasAudioStream, MAX_SECONDS, MAX_BYTES };
