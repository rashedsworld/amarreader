/* =========================================================
   Bangla Reader — Device sync  ·  sync.js
   Keeps your reading position, bookmarks, notes, highlights and the "Continue reading" list
   identical on every device that uses the same library code (stored in MongoDB via /api/sync).
   Newest change wins, per book. Loaded after cloud.js — uses its globals (store, cloudApi, libCode …).
   ========================================================= */
'use strict';

const SYNC = { on: false, busy: false, pending: new Set(), applying: false, last: 0, err: '' };
/* look & voice preferences travel too; secrets (Google API key, access key) and device-only voices never leave the device */
const SYNC_SETTINGS = ['theme', 'ttsRate', 'ttsPitch', 'ttsEngine', 'natVoice', 'natVoiceAr', 'ttsLang', 'ttsGender', 'legacyMode', 'ocrLang', 'hlMode', 'hlColor', 'penColor', 'flipMs', 'brightness', 'autoSec', 'cover', 'leather', 'leatherColor', 'tone', 'sound', 'cloudSave', 'ttsAuto', 'autoHide', 'hideSec'];
const pickSettings = o => { const r = {}; SYNC_SETTINGS.forEach(k => { if (o && k in o) r[k] = o[k]; }); return r; };
const syncable = k => k === 'recent' || k === 'settings' || /^(pos|marks|notes|hls):/.test(k);
const tsMap = () => { try { return JSON.parse(localStorage.getItem('bnr:_ts') || '{}') || {}; } catch { return {}; } };
const tsSave = m => { try { localStorage.setItem('bnr:_ts', JSON.stringify(m)); } catch { } };
const syncStatus = t => { const e = document.getElementById('syncStatus'); if (e) e.textContent = t; const s = document.getElementById('shelfSync'); if (s) s.dataset.state = SYNC.err ? 'err' : SYNC.on ? 'ok' : 'off'; };

/* every write to a syncable key is time-stamped and queued for upload */
(function patchStore() {
  const set = store.set.bind(store), del = store.del.bind(store);
  store.set = (k, v) => { set(k, v); if (syncable(k) && !SYNC.applying) { const m = tsMap(); m[k] = Date.now(); tsSave(m); SYNC.pending.add(k); syncSoon(); } };
  store.del = k => { del(k); if (syncable(k) && !SYNC.applying) { const m = tsMap(); m[k] = Date.now(); tsSave(m); SYNC.pending.add(k); syncSoon(); } };
})();

let syncTimer = 0;
function syncSoon(ms = 3000) { clearTimeout(syncTimer); syncTimer = setTimeout(syncPush, ms); }

async function syncPush() {
  if (location.protocol === 'file:' || !SYNC.pending.size || SYNC.busy) return;
  if (!SYNC.on && !(typeof CLOUD !== 'undefined' && CLOUD.on)) return;
  SYNC.busy = true;
  try {
    const m = tsMap(), keys = [...SYNC.pending];
    const items = keys.map(k => {
      let raw = localStorage.getItem('bnr:' + k);
      if (k === 'settings' && raw) { try { raw = JSON.stringify(pickSettings(JSON.parse(raw))); } catch { raw = null; } }
      return { k, v: raw, t: m[k] || Date.now() };
    });
    for (let i = 0; i < items.length;) {                                 // batches that stay well below the 4.5 MB request limit
      let size = 0; const batch = [];
      while (i < items.length && batch.length < 40 && (size + (items[i].v || '').length < 2.5e6 || !batch.length)) { size += (items[i].v || '').length; batch.push(items[i++]); }
      await cloudApi('sync', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items: batch }) });
      batch.forEach(x => SYNC.pending.delete(x.k));
    }
    SYNC.on = true; SYNC.err = ''; SYNC.last = Date.now(); syncStatus('Synced just now');
  } catch (e) {
    if (![401, 404, 503].includes(e.status)) { SYNC.err = e.message; syncStatus('Sync problem — will retry'); syncSoon(20000); }
  } finally { SYNC.busy = false; }
}

async function syncPull(quiet) {
  if (location.protocol === 'file:') return;
  try {
    const j = await (await cloudApi('sync')).json();
    SYNC.on = true; SYNC.err = '';
    const m = tsMap(), remote = new Map(j.items.map(x => [x.k, x]));
    const openKey = (typeof S !== 'undefined' && S.pdf && S.key) ? S.key : null;
    let changed = false;
    SYNC.applying = true;
    try {
      remote.forEach((x, k) => {
        if (!syncable(k) || !(x.t > (m[k] || 0))) return;
        if (openKey && k.slice(k.indexOf(':') + 1) === openKey && k !== 'recent') return;   // never swap data under the book that is open now
        if (k === 'settings') {
          try { Object.assign(settings, pickSettings(JSON.parse(x.v))); localStorage.setItem('bnr:settings', JSON.stringify(settings)); if (typeof applyTheme === 'function') applyTheme(); if (typeof syncThemeSeg === 'function') syncThemeSeg(); } catch { }
        } else if (x.v === null) localStorage.removeItem('bnr:' + k); else localStorage.setItem('bnr:' + k, x.v);
        m[k] = x.t; changed = true;
      });
    } finally { SYNC.applying = false; }
    // local data the cloud does not have yet (or has an older copy of) goes up
    Object.keys(localStorage).filter(k => k.startsWith('bnr:') && syncable(k.slice(4))).forEach(full => {
      const k = full.slice(4), r = remote.get(k);
      if (!r) { if (!m[k]) m[k] = Date.now(); SYNC.pending.add(k); }
      else if ((m[k] || 0) > r.t) SYNC.pending.add(k);
    });
    tsSave(m);
    if (changed && typeof renderRecent === 'function') renderRecent();
    SYNC.last = Date.now(); syncStatus(quiet ? 'Synced' : 'Synced just now');
    if (SYNC.pending.size) syncSoon(500);
  } catch (e) {
    SYNC.on = false;
    if (![401, 404, 503].includes(e.status)) { SYNC.err = e.message; syncStatus('Sync problem — ' + e.message); }
    else syncStatus('Sync is off (cloud not available)');
  }
}

/* ---------- link another device: the library code travels in a link ---------- */
const syncLink = () => `${baseUrl()}#sync=${libCode()}`;
function adoptSyncHash() {
  const m = /^#sync=([\w-]{16,64})$/.exec(location.hash || ''); if (!m) return false;
  setUrl(baseUrl());
  if (m[1] === libCode()) return false;
  
  setLibCode(m[1]); const li = document.getElementById('setLib'); if (li) li.value = m[1]; toast('Device linked — loading your library'); return true;
}

function syncNow() {
  syncStatus('Syncing…');
  return Promise.all([typeof cloudRefresh === 'function' ? cloudRefresh(true) : 0, syncPull()]).then(syncPush);
}

/* ---------- wiring ---------- */
(function init() {
  const linked = adoptSyncHash();
  if (typeof $ === 'function') {
    const lib = $('#setLib'); if (lib) lib.value = libCode();
    const cp = async () => { try { await navigator.clipboard.writeText(syncLink()); toast('Sync link copied — open it on your other device'); } catch { prompt('Copy this link and open it on your other device:', syncLink()); } };
    const sc = $('#setSyncCopy'); if (sc) sc.onclick = cp;
    const sh = $('#shelfSync'); if (sh) sh.onclick = () => syncNow().then(() => toast('Synced'));
    const sn = $('#setSyncNow'); if (sn) sn.onclick = () => syncNow().then(() => toast('Synced'));
  }
  if (linked && typeof cloudRefresh === 'function') cloudRefresh(true);
  syncPull(true);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { if (Date.now() - SYNC.last > 5000) { syncPull(true); if (typeof cloudRefresh === 'function') cloudRefresh(true); } }
    else syncPush();
  });
  window.addEventListener('online', () => syncNow());
  window.addEventListener('hashchange', () => { if (adoptSyncHash()) syncNow(); });
  setInterval(() => { if (document.visibilityState === 'visible' && !SYNC.busy) { syncPull(true); if (typeof cloudRefresh === 'function') cloudRefresh(true); } }, 30000);
  window.addEventListener('focus', () => { if (Date.now() - SYNC.last > 5000) { syncPull(true); if (typeof cloudRefresh === 'function') cloudRefresh(true); } });
})();
