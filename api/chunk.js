// PUT /api/chunk?id=…&n=…  (raw bytes, ≤ 3 MB)  → store one piece of a file
// GET /api/chunk?id=…&n=…                        → read one piece
const { ObjectId, Binary } = require('mongodb');
const { CFG, db, auth, send, readBody, expiry, handle } = require('./_db');

module.exports = handle(async (req, res) => {
  const owner = auth(req, res); if (!owner) return;
  const { files, chunks } = await db(), id = String(req.query.id || ''), n = parseInt(req.query.n, 10);
  if (!/^[a-f\d]{24}$/i.test(id) || !(n >= 0)) return send(res, 400, { error: 'Bad request' });
  const f = await files.findOne({ _id: new ObjectId(id), owner });
  if (!f) return send(res, 404, { error: 'Not found (it may have expired)' });
  if (n >= f.chunks) return send(res, 400, { error: 'Bad chunk number' });

  if (req.method === 'PUT') {
    if (f.done) return send(res, 409, { error: 'Already uploaded' });
    const buf = await readBody(req);
    if (!buf.length || buf.length > CFG.chunk) return send(res, 413, { error: 'Bad chunk size' });
    await chunks.updateOne({ fid: id, n }, { $set: Object.assign({ data: new Binary(buf) }, f.expireAt ? { expireAt: f.expireAt } : {}) }, { upsert: true });
    return send(res, 200, { ok: true });
  }
  if (req.method === 'GET') {
    const c = await chunks.findOne({ fid: id, n });
    if (!c) return send(res, 404, { error: 'Missing chunk' });
    if (n === 0 && f.done) {
      if (CFG.ttlHours) {         // optional auto-delete mode: opening a book keeps it a bit longer
        const exp = expiry(CFG.ttlHours);
        await files.updateOne({ _id: f._id }, { $set: { expireAt: exp } });
        await chunks.updateMany({ fid: id }, { $set: { expireAt: exp } });
      } else if (f.expireAt) {    // older upload that still carries an expiry date: make it permanent
        await files.updateOne({ _id: f._id }, { $unset: { expireAt: '' } });
        await chunks.updateMany({ fid: id }, { $unset: { expireAt: '' } });
      }
    }
    res.status(200).setHeader('Content-Type', 'application/octet-stream').setHeader('Cache-Control', 'no-store');
    return res.send(Buffer.from(c.data.buffer));
  }
  send(res, 405, { error: 'Method not allowed' });
});
