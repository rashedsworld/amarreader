/* =========================================================
   Bangla Reader — Cloud shelf  ·  cloud.js
   Your files live in MongoDB Atlas (through the Vercel API in /api) until you delete them, and are
   available on every device that uses the same library code. (Optional server-side auto-delete: FILE_TTL_HOURS.)
   Loaded after app.js — uses its globals (S, $, store, settings, toast, loader, openPdf …).
   ========================================================= */
'use strict';

const CLOUD = { on: false, needKey: false, info: null, files: [] };

/* Every device uses ONE shared library by default, so no linking is needed: open the site anywhere and the same
   books, reading positions, bookmarks and notes appear. (Protect it with ACCESS_KEY on Vercel if the site is public.) */
const DEFAULT_LIB = 'amarreader-shared-library';
function libCode() {
  const c = store.get('lib2', '');
  return /^[\w-]{16,64}$/.test(c) ? c : DEFAULT_LIB;
}
const setLibCode = c => { if (c === DEFAULT_LIB) store.del('lib2'); else store.set('lib2', c); };
/* one-time per device: move whatever an older version saved under this browser's random code into the shared library */
async function libMigrate() {
  if (location.protocol === 'file:') return;
  const old = store.get('lib', '');
  if (!/^[\w-]{16,64}$/.test(old) || old === libCode() || store.get('libMig:' + old, false)) return;
  try {
    const r = await (await cloudApi('sync?action=adopt', { method: 'POST', headers: { 'x-from': old } })).json();
    store.set('libMig:' + old, true);
    if (r.files || r.texts || r.sync) toast('Your earlier library was merged into the shared library');
  } catch (e) { /* offline / not configured: try again next time */ }
}
async function cloudApi(path, opts = {}) {
  const headers = Object.assign({ 'x-owner': libCode() }, opts.headers || {});
  const key = store.get('cloudKey', ''); if (key) headers['x-access-key'] = key;
  const r = await fetch('/api/' + path, Object.assign({}, opts, { headers }));
  if (!r.ok) {
    let m = ''; try { m = (await r.json()).error; } catch { }
    throw Object.assign(new Error(m || 'Cloud error ' + r.status), { status: r.status });
  }
  return r;
}
const cloudChip = t => { const c = $('#cloudChip'); c.hidden = !t; c.textContent = t || ''; };
const leftText = d => { if (!d) return 'saved until you delete it'; const h = (new Date(d) - Date.now()) / 3600e3; return h < 1 ? 'expires in <1 h' : h < 48 ? `expires in ${Math.round(h)} h` : `expires in ${Math.round(h / 24)} d`; };
const cloudFind = (name, size) => CLOUD.files.find(f => f.name === name && f.size === size);

async function cloudRefresh(quiet) {
  if (location.protocol === 'file:') return renderShelf();
  try {
    const j = await (await cloudApi('files')).json();
    CLOUD.on = true; CLOUD.needKey = false; CLOUD.info = j; CLOUD.files = j.files;
  } catch (e) {
    CLOUD.files = []; CLOUD.on = false; CLOUD.needKey = e.status === 401;
    if (!quiet && ![404, 503].includes(e.status) && !CLOUD.needKey) toast('Cloud shelf: ' + e.message);
  }
  renderShelf();
}

function renderShelf() {
  const w = $('#shelfWrap'), show = CLOUD.on || CLOUD.needKey;
  w.hidden = !show; if (!show) return;
  const list = $('#shelfList');
  if (CLOUD.needKey) {
    list.innerHTML = '<div class="shelf-empty">This shelf is protected. <button class="link-btn" id="shelfKey">Enter access key</button></div>';
    $('#shelfKey').onclick = () => { const k = prompt('Access key:'); if (k !== null) { store.set('cloudKey', k.trim()); cloudRefresh(); } };
    $('#shelfInfo').textContent = ''; return;
  }
  const I = CLOUD.info;
  $('#shelfInfo').textContent = `${I.usedMB} / ${I.capMB} MB used · ${I.ttlHours ? `kept ${I.ttlHours} h after last open` : 'synced to all your devices · kept until you delete them'}`;
  $('#cloudSave').checked = settings.cloudSave !== false;
  list.innerHTML = CLOUD.files.length ? CLOUD.files.map(f => `
    <div class="shelf-row" data-id="${f.id}">
      <svg class="ic"><use href="#i-file"/></svg>
      <div class="shelf-meta"><b>${esc(f.name)}</b><small>${fmtBytes(f.size)} · ${leftText(f.expireAt)}</small></div>
      <button class="btn primary sm" data-open="${f.id}">Open</button>
      <button class="icon-btn sm" data-del="${f.id}" title="Delete from cloud" aria-label="Delete from cloud"><svg class="ic"><use href="#i-trash"/></svg></button>
    </div>`).join('') : '<div class="shelf-empty">Nothing here yet. Every book you open is saved here and appears on all your devices — open it once, read it anywhere.</div>';
}

async function cloudUpload(name, bytes) {
  if (!CLOUD.on || !CLOUD.info) return;
  const I = CLOUD.info, size = bytes.length;
  if (CLOUD.files.some(f => f.name === name && f.size === size)) return;           // already on the shelf
  if (size > I.maxFileMB * 1048576) { toast(`Not saved to cloud: larger than ${I.maxFileMB} MB`); return; }
  let id = null;
  try {
    cloudChip('Saving to cloud… 0%');
    const st = await (await cloudApi('files', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, size }) })).json();
    id = st.id;
    const n = Math.ceil(size / st.chunk);
    for (let i = 0; i < n; i++) {
      const part = bytes.subarray(i * st.chunk, Math.min(size, (i + 1) * st.chunk));
      const put = () => cloudApi(`chunk?id=${id}&n=${i}`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: part });
      try { await put(); } catch (e) { if (e.status && e.status < 500) throw e; await put(); }   // one retry on network / 5xx errors
      cloudChip(`Saving to cloud… ${Math.round((i + 1) / n * 100)}%`);
    }
    await cloudApi(`files?action=finish&id=${id}`, { method: 'POST' });
    toast('Saved to your cloud shelf — available on all your devices');
  } catch (e) {
    toast('Cloud save failed: ' + e.message);
    if (id) cloudApi('files?id=' + id, { method: 'DELETE' }).catch(() => { });
  } finally { cloudChip(''); cloudRefresh(true); }
}

/* called by openLocal() after a local PDF opened successfully */
function cloudAfterLocal(file, bytes) {
  if (settings.cloudSave === false || !CLOUD.on) return;
  cloudUpload(file.name, bytes);
}

async function cloudOpen(id, startPage) {
  let f = CLOUD.files.find(x => x.id === id);
  if (!f) { await cloudRefresh(true); f = CLOUD.files.find(x => x.id === id); }
  if (!f) { toast('That book is no longer on your cloud shelf — choose the file again'); return false; }
  const ctrl = new AbortController();
  loader.show('Opening from your cloud shelf', ctrl);
  try {
    const out = new Uint8Array(f.size); let off = 0;
    for (let i = 0; i < f.chunks; i++) {
      loader.step(`Downloading part ${i + 1} of ${f.chunks}`);
      const buf = new Uint8Array(await (await cloudApi(`chunk?id=${id}&n=${i}`, { signal: ctrl.signal })).arrayBuffer());
      out.set(buf, off); off += buf.length; loader.progress((i + 1) / f.chunks * 0.9);
    }
    const doc = /\.txt$/i.test(f.name) ? await TXT.fromBytes(out, f.name) : null;
    await openPdf(out, { key: `local:${f.name}:${f.size}`, title: f.name, startPage, doc, source: { type: 'cloud', id, name: f.name, size: f.size } });
    return true;
  } catch (e) {
    loader.hide();
    if (e.name !== 'AbortError') { toast('Could not open from cloud: ' + e.message); cloudRefresh(true); }
    return false;
  }
}

async function cloudDelete(id) {
  if (!confirm('Delete this book from the cloud shelf?\nThe copy on your device, your notes and bookmarks are not affected.')) return;
  try { await cloudApi('files?id=' + id, { method: 'DELETE' }); toast('Deleted from cloud'); } catch (e) { toast(e.message); }
  cloudRefresh(true);
}

/* reader menu: save the open book to the cloud shelf by hand */
function cloudMenu(act) {
  if (act !== 'cloud') return;
  if (!S.bytes) return;
  if (!CLOUD.on) { toast('Cloud shelf is not available here'); return; }
  cloudUpload((S.source && S.source.name) || (S.title || 'book') + (S.isText ? '.txt' : '.pdf'), S.bytes);
}

/* ---------- wiring ---------- */
$('#shelfList').addEventListener('click', e => {
  const o = e.target.closest('[data-open]'), d = e.target.closest('[data-del]');
  if (o) cloudOpen(o.dataset.open); else if (d) cloudDelete(d.dataset.del);
});
$('#shelfRefresh').onclick = () => cloudRefresh();
$('#cloudSave').onchange = e => { settings.cloudSave = e.target.checked; saveSettings(); $('#setCloudSave').checked = e.target.checked; };
$('#setCloudSave').checked = settings.cloudSave !== false;
$('#setCloudSave').onchange = e => { settings.cloudSave = e.target.checked; saveSettings(); $('#cloudSave').checked = e.target.checked; };
$('#setLib').value = libCode();
$('#setLib').onchange = e => {
  const v = e.target.value.trim();
  if (!/^[\w-]{16,64}$/.test(v)) { toast('A library code is 16–64 letters, digits or dashes'); e.target.value = libCode(); return; }
  setLibCode(v); toast('Library code changed'); cloudRefresh(); if (typeof syncNow === 'function') syncNow();
};
$('#setCloudKey').value = store.get('cloudKey', '');
$('#setCloudKey').onchange = e => { store.set('cloudKey', e.target.value.trim()); cloudRefresh(); };
libMigrate().then(() => { cloudRefresh(true); if (typeof syncNow === 'function') syncNow(); });
