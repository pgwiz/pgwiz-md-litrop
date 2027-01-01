'use strict';
/**
 * Persistent logs: console tee to (1) rotating file data/logs/bot.log and
 * (2) DB settings ring buffer (last 300 lines) when a DB is configured, so
 * logs survive restarts/redeploys and are readable via `.logs` in WhatsApp
 * even when panel logs (Koyeb/Render) are gone or DB-only.
 * Redacts URLs and long token-looking strings before persisting.
 */
const fs = require('fs');
const path = require('path');
const util = require('util');

const LOG_DIR = process.env.BOT_LOG_DIR || path.join(__dirname, '../data/logs');
const LOG_FILE = path.join(LOG_DIR, 'bot.log');
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const RING_MAX = 300;
const HAS_DB = !!(process.env.MONGO_URL || process.env.MONGODB_URI || process.env.POSTGRES_URL
  || process.env.DATABASE_URL || process.env.MYSQL_URL || process.env.DB_URL);

let installed = false;
let ring = [];
let ringLoaded = false;
let flushTimer = null;
let writing = false;

function redact(text) {
  return String(text)
    .replace(/https?:\/\/\S+/g, '<url>')
    .replace(/\b[A-Za-z0-9+/=_-]{40,}\b/g, '<redacted>')
    .slice(0, 500);
}

function formatLine(level, args) {
  const msg = args.map(a => (typeof a === 'string' ? a : util.inspect(a, { depth: 2 }))).join(' ');
  // Strip ANSI colours
  const clean = redact(msg.replace(/\x1b\[[0-9;]*m/g, ''));
  return `${new Date().toISOString()} [${level}] ${clean}`;
}

async function loadRing() {
  if (ringLoaded || !HAS_DB) return;
  ringLoaded = true;
  try {
    const store = require('./lightweight_store');
    const saved = await store.getSetting('global', 'botLogRing');
    if (Array.isArray(saved)) ring = [...saved, ...ring].slice(-RING_MAX);
  } catch { /* DB unavailable: file log still works */ }
}

function scheduleFlush() {
  if (!HAS_DB || flushTimer) return;
  flushTimer = setTimeout(async () => {
    flushTimer = null;
    if (writing) return scheduleFlush();
    writing = true;
    try {
      await loadRing();
      const store = require('./lightweight_store');
      await store.saveSetting('global', 'botLogRing', ring.slice(-RING_MAX));
    } catch { /* never crash on log persistence */ }
    writing = false;
  }, 5000);
  if (flushTimer.unref) flushTimer.unref();
}

function appendFile(line) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    try {
      const st = fs.statSync(LOG_FILE);
      if (st.size > MAX_FILE_BYTES) fs.renameSync(LOG_FILE, LOG_FILE + '.1');
    } catch { /* no file yet */ }
    fs.appendFileSync(LOG_FILE, line + '\n');
  } catch { /* read-only fs: DB ring still attempted */ }
}

function record(level, args) {
  try {
    const line = formatLine(level, args);
    ring.push(line);
    if (ring.length > RING_MAX) ring = ring.slice(-RING_MAX);
    appendFile(line);
    scheduleFlush();
  } catch { /* logging must never throw */ }
}

function install() {
  if (installed) return;
  installed = true;
  loadRing().catch(() => {});
  for (const level of ['log', 'info', 'warn', 'error']) {
    const orig = console[level].bind(console);
    console[level] = (...args) => { record(level, args); orig(...args); };
  }
  record('info', ['[PLOG] persistent logging on (file + ' + (HAS_DB ? 'DB ring' : 'no DB configured') + ')']);
}

async function readTail(n = 50) {
  await loadRing().catch(() => {});
  let fileLines = [];
  try {
    fileLines = fs.readFileSync(LOG_FILE, 'utf8').trim().split('\n').filter(Boolean);
  } catch { /* no file */ }
  const merged = [...new Set([...ring, ...fileLines])].sort();
  return merged.slice(-Math.min(Math.max(n, 1), 200));
}

module.exports = { install, readTail, redact, LOG_FILE, _ring: () => ring };
