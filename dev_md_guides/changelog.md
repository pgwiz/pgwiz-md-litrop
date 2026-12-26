# Changelog (dev_md_guides)

## view-once auto-forward — 2026-12-26

- Incoming view-once image/video/audio (V1/V2/V2Extension, ephemeral-
  wrapped, `viewOnce` flag) auto-downloaded/decrypted and re-sent as
  normal media to the owner's own personal DM with sender/chat/time/
  original caption. Default ON; owner-only `.viewonce on|off|status`,
  persisted `data/viewonce.json` (DB settings store when configured),
  `VIEWONCE_AUTO_FORWARD=false` sets initial default only.
- Skips fromMe/self-chat (loop guard), dedupes by message id.
  Hooked in `lib/messageHandler_raw.js` beside antidelete storeMessage;
  antidelete no longer sends its own view-once copy (no duplicates).
- Manual `.viewonce`/`.vv` reply-reveal and `.vvadmin` unchanged.
  Tests: `tests/viewonce-autoforward.test.js` (6).

## muse/port-pgwiz-fixes — 2026-12-12

PGWIZ-MD fixes (through PR #22) ported to litrop, kept lite.

- `lib/customBaileys.js` consolidated single home for non-upstream fixes;
  `lib/baileys/*` thin shims. Terminal stay-up degraded (440 clears
  nothing, 401 local only), encryption recovery per-device,
  `resolveSelfJids` PN/LID, author-only `reactToStatus`.
- SQLite session/sender-key verbatim + `repairLegacyRecordBuffers`
  (SessionNotFound root cause); purge old Mongo/SQLite on
  fresh/changed/unknown pairing; `FORCE_FRESH_SESSION` masked logging.
- Autostatus fixes; `.statusmention off|notify|warn|kick` + `warnlimit`.
- Removed log endpoints, dashboard/control UI, telemetry
  (`lib/mongoLogger.js`, `/panel`, `/api/logs`, `/debug`, `.getcode`);
  status page + `/ping` + `/health(z)` kept. No multi-session API added.
- Default image `assets/default.jpg` (640px, 43KB) for menu +
  connection message (image+caption, text fallback; `DEFAULT_IMAGE`).
- Litrop kept: cache caps (1h/2000), light `sessionRegistry`, lazy plugins.

## muse/litrop-custom-baileys-light — 2026-12-12

Lite brought onto the main bot's custom Baileys library, kept light.

- Baileys exact pin 7.2.1 + `lib/baileys/` (loader, stream-error taxonomy,
  connection manager, LID identity, atomic creds), honest /health,
  graceful SIGTERM, no boot-time node_modules patching.
- Command fixes dual-applied to all 68 shared plugins (addplugin gated
  ownerOnly, dead APIs replaced, keys env-only); menu/pgwavs/save kept.
- Lazy plugin loading: metadata-only at boot, require on first use.
  Measured: lazy 122MB vs eager 140MB RSS (core plugins); full boot
  ~126MB RSS connecting, no session.
- Cache trims: retry/placeholder/poison caches 1h TTL, 2000 maxKeys.
- `lib/sessionRegistry.js`: opt-in light multi-session registry,
  isolated auth dirs, per-session manager (terminal=stay), memory
  budget guard (128MB base + 75MB/session, 448MB default limit = 4
  sessions on a 512MB box).
- `lib/freeProviders.js` included for optional plugins (litrop-plugins).

## muse/custom-baileys-library — 2026-12-12

Custom Baileys library on pinned upstream 7.2.1.

- `@whiskeysockets/baileys` `^6.7.18` (locked 6.7.24) → exact pin `7.2.1`
  (verified npm `latest` 2026-12-12). No forks, no git deps (libsignal is now
  a normal registry dep). Lockfile regenerated; stale `package-lock.json_bak`
  deleted. `engines: >=22.12.0` (ESM-only upstream loaded via `require(esm)`
  through `lib/baileys/loader.js` — see lib/baileys/README.md).
- New `lib/baileys/` package: loader, taxonomy, connection manager, WA
  version resolver (`isLatest`-checked), LID alias identity (`sameUser()`),
  atomic/scoped auth persistence helpers, real health state, socket
  enhancement layer. `lib/customBaileys.js` is now a re-export shim.
- Deleted: boot-time string-replace patch inside `node_modules`; runtime
  `npm install` fallback (opt-in `AUTO_INSTALL_DEPS=true`, uses `npm ci`);
  hardcoded pairing-number fallback (QR is the default fresh-pair path).
- Reconnect policy: terminal 401/402/403/406/411/440/500 stop + alert + exit
  0 (`WA_TERMINAL_ACTION=stay` keeps panel up); 515 quick; transient jittered
  backoff 2s→60s cap; instant-428/405 ×3 force-refreshes WA version; attempt
  counter resets only after 60s stable open. Rentbot clones use same taxonomy.
- Auth: 401/500 clear ALL stores (session/ + SQLite + scoped Mongo mirror);
  Mongo mirror docs scoped per account, never `deleteMany({})`, legacy docs
  read-only fallback; mirror timers no longer `unref()`'d, flushed on
  SIGTERM/terminal; creds.json writes atomic; `reset-session.js` clears all.
- Identity: PN↔LID alias table persisted to `data/lid-aliases.json`,
  harvested from message keys/group metadata/contacts/`lid-mapping.update`;
  `isOwnerOnly` and `sock.isOwner` are LID-aware via `sameUser()`.
- Customisations ported via public API; legacy CB:status ack hook gated OFF
  (`LEGACY_STATUS_ACK=true`), auto channel button gated
  (`AUTO_CHANNEL_BUTTON=false`); newsletter helpers only fill upstream gaps.
- Deployment: `.dockerignore` added; Dockerfile Node 22 + `npm ci
  --omit=dev`; `/health` reflects real WA state (503 terminal/down beyond
  grace), `/healthz` liveness; SIGTERM graceful shutdown; koyeb.yaml
  healthcheck; `render.yaml` added; single-instance + keep-alive guidance.
- Tests: `npm test` runs 36 unit/simulation tests (taxonomy, backoff,
  connection manager, version resolver, identity, atomic/scoped auth,
  health, enhance shield/buttons). Previously `npm test` exited 1.
