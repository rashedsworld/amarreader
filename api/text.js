// Extracted page text, stored in MongoDB so the Bangla reader can read from it on any device.
// GET    /api/text?doc=<key>              → { pages: { "<n>": { t: text, s: source } } }   (also extends the text's life)
// PUT    /api/text?doc=<key>  {pages:[{p,t,s}]}  → store / replace pages (max 25 per request)
// DELETE /api/text?doc=<key>              → remove everything stored for that book
const { CFG, db, auth, send, handle, textKey } = require('./_db');

const SOURCES = new Set(['pdf', 'bn', 'bijoy', 'ocr', 'edit', 'text']);

module.exports = handle(async (req, res) => {
  const owner = auth(req, res); if (!owner) return;
  const doc = textKey(req.query && req.query.doc);
  if (!doc) return send(res, 400, { error: 'Missing book key' });
  const { texts } = await db();

  if (req.method === 'GET') {
    const rows = await texts.find({ owner, doc }, { projection: { p: 1, t: 1, s: 1 } }).toArray();
    if (rows.length) texts.updateMany({ owner, doc }, CFG.textTtlHours ? { $set: { expireAt: new Date(Date.now() + CFG.textTtlHours * 3600e3) } } : { $unset: { expireAt: '' } }).catch(() => { });
    const pages = {}; rows.forEach(r => { pages[r.p] = { t: r.t, s: r.s }; });
    return send(res, 200, { pages });
  }

  if (req.method === 'PUT') {
    let b = req.body; if (typeof b === 'string') { try { b = JSON.parse(b); } catch { b = {}; } }
    const list = Array.isArray(b && b.pages) ? b.pages.slice(0, 25) : [];
    const ops = [], exp = CFG.textTtlHours ? new Date(Date.now() + CFG.textTtlHours * 3600e3) : null; let add = 0;
    for (const x of list) {
      const p = Math.floor(+x.p), t = String(x.t || '').replace(/\u0000/g, '').slice(0, 20000), s = SOURCES.has(x.s) ? x.s : 'text';
      if (!(p >= 1 && p <= 20000) || !t.trim()) continue;
      const bytes = Buffer.byteLength(t); add += bytes;
      ops.push({ updateOne: { filter: { owner, doc, p }, update: exp ? { $set: { t, s, bytes, at: Date.now(), expireAt: exp } } : { $set: { t, s, bytes, at: Date.now() }, $unset: { expireAt: '' } }, upsert: true } });
    }
    if (!ops.length) return send(res, 200, { ok: true, saved: 0 });
    const used = ((await texts.aggregate([{ $group: { _id: null, s: { $sum: '$bytes' } } }]).toArray())[0] || { s: 0 }).s;
    if (used + add > CFG.textCapMB * 1048576) return send(res, 507, { error: 'Text storage is full' });
    await texts.bulkWrite(ops, { ordered: false });
    return send(res, 200, { ok: true, saved: ops.length });
  }

  if (req.method === 'DELETE') {
    await texts.deleteMany({ owner, doc });
    return send(res, 200, { ok: true });
  }
  send(res, 405, { error: 'Method not allowed' });
});
