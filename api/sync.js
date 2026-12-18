// Syncs reading state (position, bookmarks, notes, highlights, "continue reading" list) between your devices.
// GET  /api/sync            → { items: [{k, v, t}] }   everything stored for this library code
// PUT  /api/sync  {items:[{k, v, t}]}  → newest write wins per key (v = null means "deleted")
const { db, auth, send, handle } = require('./_db');

const KEY = /^(?:(?:pos|marks|notes|hls):[^\u0000]{1,400}|recent)$/;
const MAX_ITEM = 900 * 1024;          // one key (notes / highlights of a single book)
const MAX_BODY = 3 * 1024 * 1024;

module.exports = handle(async (req, res) => {
  const owner = auth(req, res); if (!owner) return;
  const { sync } = await db();

  if (req.method === 'GET') {
    const rows = await sync.find({ owner }, { projection: { _id: 0, k: 1, v: 1, t: 1 } }).toArray();
    return send(res, 200, { items: rows });
  }

  if (req.method === 'PUT') {
    let b = req.body; if (typeof b === 'string') { try { b = JSON.parse(b); } catch { b = {}; } }
    const list = Array.isArray(b && b.items) ? b.items.slice(0, 60) : [];
    let total = 0, saved = 0;
    for (const x of list) {
      const k = String(x && x.k || ''), t = Math.floor(+x.t);
      if (!KEY.test(k) || !(t > 0)) continue;
      const v = x.v === null ? null : String(x.v == null ? '' : x.v).replace(/\u0000/g, '');
      if (v !== null) { total += v.length; if (v.length > MAX_ITEM || total > MAX_BODY) continue; }
      const cur = await sync.findOne({ owner, k }, { projection: { t: 1 } });
      if (cur && cur.t >= t) continue;                       // the stored copy is newer
      await sync.updateOne({ owner, k }, { $set: { v, t, at: Date.now() } }, { upsert: true });
      saved++;
    }
    return send(res, 200, { ok: true, saved });
  }
  send(res, 405, { error: 'Method not allowed' });
});
