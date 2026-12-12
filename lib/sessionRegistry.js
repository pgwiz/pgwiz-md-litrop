'use strict';
/**
 * Light multi-session registry.
 *
 * One deployment, several WhatsApp numbers, sized for small servers
 * (512MB target). Each session gets:
 *   - its own auth directory (credentials never shared or mixed)
 *   - its own ConnectionManager with terminalAction 'stay', so one
 *     number logging out (401) or being replaced (440) stops only that
 *     session and alerts — it never exits the process or fights the
 *     other sessions.
 *
 * The socket factory is injected: index.js (or a future multi-session
 * entrypoint) supplies startSession(id, authDir, manager) returning a
 * socket-like object with optional close()/ws.terminate(). Single-session
 * boot in index.js is unchanged; this registry is opt-in.
 *
 * Memory guard: sessions are budgeted (default 75MB each on top of a
 * 128MB measured boot RSS). add() refuses beyond the budget instead of OOM-killing
 * every number at once. Tune with SESSION_BUDGET_MB / SESSION_BASE_MB /
 * SESSION_MEMORY_LIMIT_MB (default limit 448MB, leaving headroom on a
 * 512MB box).
 */
const path = require('path');
const { ConnectionManager } = require('./baileys/connection');

const DEFAULTS = {
  baseMb: Number(process.env.SESSION_BASE_MB) || 128,
  perSessionMb: Number(process.env.SESSION_BUDGET_MB) || 75,
  limitMb: Number(process.env.SESSION_MEMORY_LIMIT_MB) || 448,
  authRoot: process.env.SESSION_AUTH_ROOT || path.join(__dirname, '..', 'sessions'),
};

function sanitizeId(id) {
  const clean = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!clean) throw new Error('session id required (letters, digits, - and _)');
  return clean;
}

class SessionRegistry {
  constructor(deps = {}) {
    if (typeof deps.startSession !== 'function') {
      throw new Error('SessionRegistry requires deps.startSession(id, authDir, manager)');
    }
    this.startSession = deps.startSession;
    this.clearAuth = deps.clearAuth || (async () => {});
    this.log = deps.log || (() => {});
    this.baseMb = deps.baseMb ?? DEFAULTS.baseMb;
    this.perSessionMb = deps.perSessionMb ?? DEFAULTS.perSessionMb;
    this.limitMb = deps.limitMb ?? DEFAULTS.limitMb;
    this.authRoot = deps.authRoot || DEFAULTS.authRoot;
    this.sessions = new Map();
  }

  estimatedMb(extra = 0) {
    return this.baseMb + (this.sessions.size + extra) * this.perSessionMb;
  }

  capacity() {
    return Math.max(0, Math.floor((this.limitMb - this.baseMb) / this.perSessionMb));
  }

  async add(id) {
    const clean = sanitizeId(id);
    if (this.sessions.has(clean)) throw new Error(`session ${clean} already registered`);
    if (this.estimatedMb(1) > this.limitMb) {
      throw new Error(
        `memory budget: ${this.sessions.size} sessions already use ~${this.estimatedMb()}MB ` +
        `of ${this.limitMb}MB; refusing ${clean} (raise SESSION_MEMORY_LIMIT_MB to override)`);
    }
    const authDir = path.join(this.authRoot, clean);
    const manager = new ConnectionManager({
      terminalAction: 'stay', // one dead number must never exit the process
      reconnect: () => this._restart(clean),
      clearAuth: () => this.clearAuth(clean, authDir),
      log: (level, msg) => this.log(level, `[${clean}] ${msg}`),
    });
    const entry = { id: clean, authDir, manager, sock: null, state: 'starting', startedAt: Date.now() };
    this.sessions.set(clean, entry);
    try {
      entry.sock = await this.startSession(clean, authDir, manager);
      entry.state = 'connecting';
    } catch (e) {
      this.sessions.delete(clean);
      throw e;
    }
    return entry;
  }

  async _restart(id) {
    const entry = this.sessions.get(id);
    if (!entry || entry.manager.terminal) return;
    entry.state = 'restarting';
    try {
      entry.sock = await this.startSession(id, entry.authDir, entry.manager);
      entry.state = 'connecting';
    } catch (e) {
      entry.state = 'error';
      this.log('error', `[${id}] restart failed: ${e.message}`);
    }
  }

  async remove(id) {
    const clean = sanitizeId(id);
    const entry = this.sessions.get(clean);
    if (!entry) return false;
    this.sessions.delete(clean);
    try { entry.manager.stop(); } catch {}
    try {
      if (entry.sock?.ws?.terminate) entry.sock.ws.terminate();
      else if (typeof entry.sock?.close === 'function') entry.sock.close();
    } catch {}
    return true;
  }

  status() {
    return {
      sessions: [...this.sessions.values()].map(e => ({
        id: e.id,
        state: e.manager.terminal ? 'terminal' : e.state,
        attempts: e.manager.attempts,
        authDir: e.authDir,
      })),
      estimatedMb: this.estimatedMb(),
      limitMb: this.limitMb,
      capacity: this.capacity(),
      rssMb: Math.round(process.memoryUsage().rss / 1048576),
    };
  }
}

module.exports = { SessionRegistry, sanitizeId };
