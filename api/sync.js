// Syncs reading state (position, bookmarks, notes, highlights, "continue reading" list) between your devices.
// GET  /api/sync            → { items: [{k, v, t}] }   everything stored for this library code
// PUT  /api/sync  {items:[{k, v, t}]}  → newest write wins per key (v = null means "deleted")
const { db, auth, send, handle } = require('./_db');

const KEY = /^(?:(?:pos|marks|notes|hls):[^\u0000]{1,400}|recent|settings)$/;
const MAX_ITEM = 900 * 1024;          // one key (notes / highlights of a single book)
const MAX_BODY = 3 * 1024 * 1024;

module.exports = handle(async (req, res) => {
  const owner = auth(req, res); if (!owner) return;
  const { sync } = await db();

  // POST /api/sync?action=adopt  (x-owner = shared library, x-from = an older per-device code)
  // Moves everything saved under the old code into the shared library (never overwrites newer data).
  if (req.method === 'POST' && req.query && req.query.action === 'adopt') {
    const from = String(req.headers['x-from'] || '');
    if (!/^[\w-]{16,64}$/.test(from) || from === owner) return send(res, 400, { error: 'Bad library code' });
    const { files, chunks, texts } = await db();
    const out = { files: 0, texts: 0, sync: 0 };

    // files: move the ones the shared library does not have yet (same name + size = same book); drop duplicates
    const have = new Set((await files.find({ owner, done: true }, { projection: { name: 1, size: 1 } }).toArray()).map(f => f.name + '\n' + f.size));
    for (const f of await files.find({ owner: from }).toArray()) {
      const id = f._id.toString(), key = f.name + '\n' + f.size;
      if (f.done && !have.has(key)) { await files.updateOne({ _id: f._id }, { $set: { owner } }); have.add(key); out.files++; }
      else { await chunks.deleteMany({ fid: id }); await files.deleteOne({ _id: f._id }); }
    }

    // sync keys: the newer copy wins
    for (const r of await sync.find({ owner: from }).toArray()) {
      const cur = await sync.findOne({ owner, k: r.k }, { projection: { t: 1 } });
      if (!cur) await sync.updateOne({ owner, k: r.k }, { $set: { v: r.v, t: r.t, at: Date.now() } }, { upsert: true });
      else if (r.t > cur.t) await sync.updateOne({ owner, k: r.k }, { $set: { v: r.v, t: r.t, at: Date.now() } });
      else continue;
      out.sync++;
    }
    await sync.deleteMany({ owner: from });

    // extracted text: keep the shared library's page when both have one
    const ops = [];
    for await (const r of texts.find({ owner: from }, { projection: { _id: 1 } })) ops.push({ updateOne: { filter: { _id: r._id }, update: { $set: { owner } } } });
    if (ops.length) { try { const r = await texts.bulkWrite(ops, { ordered: false }); out.texts = r.modifiedCount; } catch (e) { out.texts = (e.result && e.result.modifiedCount) || 0; } }
    await texts.deleteMany({ owner: from });
    return send(res, 200, { ok: true, ...out });
  }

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
