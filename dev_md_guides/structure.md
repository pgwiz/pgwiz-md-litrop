# Structure

```
index_raw.js / index.js        entry (edit _raw, run node build.js)
lib/
  customBaileys.js             THE custom Baileys file (all non-upstream fixes)
  baileys/*.js                 thin re-export shims -> customBaileys sections
  sqliteAuthState.js           SQLite auth + scoped Mongo mirror
  session.js                   SESSION_ID bootstrap (creds only)
  messageHandler(_raw).js      dispatch + gates
  commandHandler.js            plugin registry / hot-reload
  lightweight_store.js         message/contact/settings store
  server.js                    status page + /ping + /health + /healthz only
  isOwner.js / isAdmin.js      identity gates (LID-aware)
plugins/*.js                   227 commands, one per file
tests/*.test.js                node:test unit + stream-error simulations
dev_md_guides/                 branch/changelog/features/memory/structure
Dockerfile / koyeb.yaml / render.yaml / .dockerignore
data/                          seed JSON + runtime DB/alias table (gitignored)
session/                       WhatsApp auth (SECRET, gitignored)
```
