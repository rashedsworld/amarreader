// Shared helpers for the cloud-shelf API (the leading "_" keeps Vercel from exposing this as a route).
const { MongoClient } = require('mongodb');
const crypto = require('crypto');

const CFG = {
  ttlHours: Math.max(0, +process.env.FILE_TTL_HOURS || 0),           // 0 (default) = keep files until YOU delete them; >0 = delete this long after the last open
  maxFileMB: +process.env.MAX_FILE_MB || 100,                         // per-file limit
  capMB: +process.env.MAX_TOTAL_MB || 400,                            // whole-shelf limit (Atlas free tier = 512 MB)
  textTtlHours: Math.max(0, +process.env.TEXT_TTL_HOURS || 0),       // 0 (default) = keep extracted text forever (it is tiny)
  textCapMB: +process.env.MAX_TEXT_MB || 60,                          // whole text store limit
  chunk: 3 * 1024 * 1024                                              // 3 MB: stays under Vercel's 4.5 MB body limit
};

let clientP;
async function db() {
  if (!process.env.MONGODB_URI) throw Object.assign(new Error('MONGODB_URI is not set'), { status: 503 });
  if (!clientP) clientP = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 5, serverSelectionTimeoutMS: 8000 }).connect().catch(e => { clientP = null; throw e; });
  const d = (await clientP).db(process.env.MONGODB_DB || 'folio')   // default name kept so existing deployments keep their data;
  const files = d.collection('files'), chunks = d.collection('chunks'), texts = d.collection('texts'), sync = d.collection('sync');
  if (!db.ready) {            // TTL indexes: MongoDB itself deletes expired files and their chunks
    await Promise.all([
      files.createIndex({ expireAt: 1 }, { expireAfterSeconds: 0 }),
      chunks.createIndex({ expireAt: 1 }, { expireAfterSeconds: 0 }),
      chunks.createIndex({ fid: 1, n: 1 }, { unique: true }),
      files.createIndex({ owner: 1 }),
      texts.createIndex({ expireAt: 1 }, { expireAfterSeconds: 0 }),
      texts.createIndex({ owner: 1, doc: 1, p: 1 }, { unique: true }),
      sync.createIndex({ owner: 1, k: 1 }, { unique: true })
    ]);
    db.ready = true;
  }
  return { files, chunks, texts, sync };
}

/** checks the optional access key + the per-library owner code; returns the owner or sends an error */
function auth(req, res) {
  const need = process.env.ACCESS_KEY;
  if (need && req.headers['x-access-key'] !== need) { send(res, 401, { error: 'Access key required', needKey: true }); return null; }
  const owner = String(req.headers['x-owner'] || '');
  if (!/^[\w-]{16,64}$/.test(owner)) { send(res, 400, { error: 'Missing library code' }); return null; }
  return owner;
}
function send(res, status, obj) { res.status(status).setHeader('Cache-Control', 'no-store').json(obj); }
async function readBody(req) {
  if (Buffer.isBuffer(req.body)) return req.body;
  const parts = []; for await (const c of req) parts.push(c); return Buffer.concat(parts);
}
/** a book key ("local:name:size", a Drive id …) → short stable id */
const textKey = k => { k = String(k || ''); return k && k.length < 2000 ? crypto.createHash('sha1').update(k).digest('hex') : ''; };
const expiry = h => new Date(Date.now() + h * 3600e3);
const handle = fn => async (req, res) => {
  try { await fn(req, res); }
  catch (e) { console.error(e); send(res, e.status || 500, { error: e.status === 503 ? 'Cloud shelf is not configured on the server yet' : 'Server error' }); }
};

module.exports = { CFG, db, auth, send, readBody, expiry, handle, textKey };
