// GET    /api/files                 → list this library's files + limits
// POST   /api/files                 → {name,size} start an upload  → {id, chunk}
// POST   /api/files?action=finish&id=…  → verify all chunks arrived (file is kept until deleted, unless FILE_TTL_HOURS is set)
// DELETE /api/files?id=…            → delete a file and its chunks
// GET    /api/files?action=cleanup  → (daily cron) remove expired / unfinished uploads
const { ObjectId } = require('mongodb');
const { CFG, db, auth, send, expiry, handle, textKey } = require('./_db');

module.exports = handle(async (req, res) => {
  const q = req.query || {}, { files, chunks, texts } = await db();

  if (q.action === 'cleanup') {          // TTL indexes already do this; the cron is a safety net
    const old = await files.find({ expireAt: { $lt: new Date() } }, { projection: { _id: 1 } }).toArray();
    const ids = old.map(f => f._id.toString());
    if (ids.length) { await chunks.deleteMany({ fid: { $in: ids } }); await files.deleteMany({ _id: { $in: old.map(f => f._id) } }); }
    await chunks.deleteMany({ expireAt: { $lt: new Date() } });
    await texts.deleteMany({ expireAt: { $lt: new Date() } });
    return send(res, 200, { removed: ids.length });
  }

  const owner = auth(req, res); if (!owner) return;

  if (req.method === 'GET') {
    if (!CFG.ttlHours) {                 // files saved by an older version had an expiry date: make them permanent now
      const old = await files.find({ owner, done: true, expireAt: { $exists: true } }, { projection: { _id: 1 } }).toArray();
      if (old.length) {
        const ids = old.map(f => f._id.toString());
        await files.updateMany({ _id: { $in: old.map(f => f._id) } }, { $unset: { expireAt: '' } });
        await chunks.updateMany({ fid: { $in: ids } }, { $unset: { expireAt: '' } });
      }
    }
    const [mine, total] = await Promise.all([
      files.find({ owner, done: true }).sort({ at: -1 }).toArray(),
      files.aggregate([{ $group: { _id: null, s: { $sum: '$size' } } }]).toArray()
    ]);
    return send(res, 200, {
      ttlHours: CFG.ttlHours, maxFileMB: CFG.maxFileMB, capMB: CFG.capMB,
      usedMB: +(((total[0] && total[0].s) || 0) / 1048576).toFixed(1),
      files: mine.map(f => ({ id: f._id.toString(), name: f.name, size: f.size, chunks: f.chunks, at: f.at, expireAt: f.expireAt }))
    });
  }

  if (req.method === 'POST' && q.action === 'finish') {
    if (!/^[a-f\d]{24}$/i.test(String(q.id))) return send(res, 400, { error: "Bad id" });
    const _id = new ObjectId(String(q.id)), f = await files.findOne({ _id, owner });
    if (!f) return send(res, 404, { error: 'Not found' });
    if (await chunks.countDocuments({ fid: q.id }) !== f.chunks) return send(res, 409, { error: 'Upload incomplete' });
    if (CFG.ttlHours) {                  // optional auto-delete
      const exp = expiry(CFG.ttlHours);
      await files.updateOne({ _id }, { $set: { done: true, expireAt: exp } });
      await chunks.updateMany({ fid: q.id }, { $set: { expireAt: exp } });
      return send(res, 200, { ok: true, expireAt: exp });
    }
    await files.updateOne({ _id }, { $set: { done: true }, $unset: { expireAt: '' } });   // no expiry: stays until deleted
    await chunks.updateMany({ fid: q.id }, { $unset: { expireAt: '' } });
    return send(res, 200, { ok: true, expireAt: null });
  }

  if (req.method === 'POST') {
    let b = req.body; if (typeof b === 'string') { try { b = JSON.parse(b); } catch { b = {}; } }
    const size = +(b && b.size), name = String((b && b.name) || 'book.pdf').slice(0, 200);
    if (!(size > 0)) return send(res, 400, { error: 'Bad file size' });
    if (size > CFG.maxFileMB * 1048576) return send(res, 413, { error: `File is larger than ${CFG.maxFileMB} MB` });
    const used = ((await files.aggregate([{ $group: { _id: null, s: { $sum: '$size' } } }]).toArray())[0] || { s: 0 }).s;
    if (used + size > CFG.capMB * 1048576) return send(res, 507, { error: 'Cloud shelf is full — delete a book from it first' });
    const r = await files.insertOne({ owner, name, size, chunks: Math.ceil(size / CFG.chunk), done: false, at: Date.now(), expireAt: expiry(1) });
    return send(res, 200, { id: r.insertedId.toString(), chunk: CFG.chunk });
  }

  if (req.method === 'DELETE') {
    if (!/^[a-f\d]{24}$/i.test(String(q.id))) return send(res, 400, { error: "Bad id" });
    const _id = new ObjectId(String(q.id));
    const f = await files.findOne({ _id, owner });
    if (f) {
      await chunks.deleteMany({ fid: q.id }); await files.deleteOne({ _id });
      await texts.deleteMany({ owner, doc: textKey(`local:${f.name}:${f.size}`) });   // the stored text goes with the book
    }
    return send(res, 200, { ok: true });
  }
  send(res, 405, { error: 'Method not allowed' });
});
