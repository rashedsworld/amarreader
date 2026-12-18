/* =========================================================
   Bangla Reader — PDF Book Reader  ·  app.js
   Google Drive link → realistic book view (PDF.js + custom 3D page flip)
   ========================================================= */
'use strict';
// one-time migration from the old "folio:" keys
try {
  if (!localStorage.getItem('bnr:migrated')) {
    Object.keys(localStorage).filter(k => k.startsWith('folio:')).forEach(k => { if (localStorage.getItem('bnr:' + k.slice(6)) === null) localStorage.setItem('bnr:' + k.slice(6), localStorage.getItem(k)); });
    localStorage.setItem('bnr:migrated', '1');
  }
} catch { }


/* Built-in Google API key (used when no key is saved in Settings).
   NOTE: anything in client-side code is visible to visitors — restrict this key in Google Cloud Console
   (HTTP referrers = your site only, API restrictions = Google Drive API only). */
const DEFAULT_API_KEY = 'AIzaSyDbSKy3WdRbaMaNBkFXqjpFZd9CAgMWNzM';

const PDFJS_CDN = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174';
pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_CDN + '/build/pdf.worker.min.js';

/* ---------- helpers ---------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fmtBytes = b => b < 1024 ? b + ' B' : b < 1048576 ? (b / 1024).toFixed(0) + ' KB' : (b / 1048576).toFixed(1) + ' MB';
const fmtMins = m => m < 1 ? '<1 min' : m < 60 ? Math.round(m) + ' min' : Math.floor(m / 60) + 'h ' + Math.round(m % 60) + 'm';
const relTime = t => { const s = (Date.now() - t) / 1000; if (s < 60) return 'just now'; if (s < 3600) return Math.floor(s / 60) + ' min ago'; if (s < 86400) return Math.floor(s / 3600) + ' h ago'; if (s < 604800) return Math.floor(s / 86400) + ' d ago'; return new Date(t).toLocaleDateString(); };

/* history.replaceState throws on file:// pages in some browsers – never let it break loading */
const setUrl = u => { try { history.replaceState(null, '', u); } catch { /* ignore */ } };
const baseUrl = () => location.href.split(/[?#]/)[0];

const store = {
  get(k, d) { try { const v = localStorage.getItem('bnr:' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('bnr:' + k, JSON.stringify(v)); } catch { /* quota */ } },
  del(k) { try { localStorage.removeItem('bnr:' + k); } catch { } }
};

/* ---------- settings ---------- */
const settings = Object.assign({
  apiKey: '', sound: true, flipMs: 700, brightness: 100, tone: 'soft', autoHide: true, hideSec: 5, keepAwake: true,
  autoSec: 15, cover: true, theme: 'neon', ttsRate: 1, ttsPitch: 1, voiceURI: '', ttsGender: 'all', ttsLang: 'all',
  hlMode: 'both', hlColor: 'yellow', leather: true, leatherColor: 'brown',
  ocrLang: 'eng+ben+ara', ocrAuto: true, ocrOk: false, penColor: 'yellow', relays: true, cloudSave: true, ttsAuto: true, ttsEngine: 'natural', natVoice: 'bn-BD-NabanitaNeural', natVoiceAr: 'ar-SA-ZariyahNeural', legacyMode: 'convert'
}, store.get('settings', {}));
if (!settings.apiKey) settings.apiKey = DEFAULT_API_KEY;
const saveSettings = () => store.set('settings', settings);
/* respect "reduce motion": page turns become near-instant */
const flipMs = () => (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) ? 120 : settings.flipMs;
/* optional feature modules (ocr.js, tools.js) register global hooks; a failing hook never breaks the reader */
const hook = (names, ...a) => names.split(' ').forEach(n => { try { if (typeof window[n] === 'function') window[n](...a); } catch (e) { console.warn('[Bangla Reader] hook', n, e); } });

/* ---------- state ---------- */
const S = {
  pdf: null, n: 0, page: 1, mode: store.get('mode', 'spread'), zoom: 1,
  aspect: 0.707, pw: 0, ph: 0, ratios: {},
  key: null, title: '', source: null, bytes: null,
  bookmarks: [], notes: {}, notePage: 1,
  flipping: false, queued: 0, renderGen: 0, autoSingle: false, tocFlat: null,
  textCache: new Map(), searchToken: 0, searchTerm: '',
  autoTimer: null, tts: false, ttsGen: 0, ttsT: null,
  lastTurn: Date.now(), lastFirst: 0, lastCount: 1, dwell: [], lastWheel: 0,
  suppressScroll: false, endToast: false, ocr: {}, nat: {}, hls: {}, pen: false, ocrHinted: false,
  isText: false, bn: {}, saved: {}, pgs: {}, ttsUnits: [], ttsPages: [], ttsIdx: 0, ttsKey: '', ttsPaused: false, ttsSent: null, ttsWord: null, ttsEst: 0, ttsScrollAt: 0, ttsUt: null
};

/* ---------- DOM ---------- */
const el = {
  landing: $('#landing'), reader: $('#reader'), stage: $('#stage'),
  bookWrap: $('#bookWrap'), book: $('#book'), slotL: $('#slotL'), slotR: $('#slotR'),
  scrollView: $('#scrollView'), thumbs: $('#thumbs'), panel: $('#panel'),
  scrubber: $('#scrubber'), pageInput: $('#pageInput')
};

/* =========================================================
   UI basics: toast, modals, loader, screens
   ========================================================= */
let toastT;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2300);
}
const openModal = id => { $('#' + id).hidden = false; };
const closeModal = id => { $('#' + id).hidden = true; };
const anyModalOpen = () => $$('.modal-ov:not([hidden])').length > 0 || !$('#loader').hidden;
function closeTopModal() {
  const open = $$('.modal-ov:not([hidden])');
  if (!open.length) return false;
  open[open.length - 1].hidden = true; return true;
}
document.addEventListener('click', e => {
  const c = e.target.closest('[data-close]');
  if (c) c.closest('.overlay').hidden = true;
  if (e.target.classList && e.target.classList.contains('modal-ov')) e.target.hidden = true;
  if (!e.target.closest('.menu-wrap')) $('#moreMenu').hidden = true;
});

function openDialog(title, html, actions = []) {
  $('#dlgTitle').textContent = title;
  $('#dlgBody').innerHTML = html;
  const foot = $('#dlgFoot'); foot.replaceChildren();
  actions.forEach(a => {
    const b = document.createElement('button');
    b.className = 'btn ' + (a.primary ? 'primary' : 'ghost');
    b.textContent = a.label;
    b.onclick = () => { closeModal('dialog'); a.action && a.action(); };
    foot.append(b);
  });
  openModal('dialog');
}

const loader = {
  ctrl: null,
  show(title, ctrl) {
    loader.ctrl = ctrl || null;
    $('#loaderTitle').textContent = title;
    $('#loaderStep').textContent = '';
    loader.progress(0);
    $('#loaderCancel').hidden = !ctrl;
    $('#loader').hidden = false;
  },
  step(t) { $('#loaderStep').textContent = t; },
  progress(p) {
    const wrap = $('#loaderProgress'), bar = $('#loaderBar'), pct = $('#loaderPct');
    if (p < 0) { wrap.classList.add('indet'); pct.textContent = fmtBytes(-p) + ' downloaded'; }
    else { wrap.classList.remove('indet'); bar.style.width = (p * 100) + '%'; pct.textContent = p > 0 ? Math.round(p * 100) + '%' : ''; }
  },
  hide() { $('#loader').hidden = true; loader.ctrl = null; }
};
$('#loaderCancel').onclick = () => { loader.ctrl && loader.ctrl.abort(); loader.hide(); toast('Loading cancelled'); };

function showScreen(name) {
  el.landing.classList.toggle('active', name === 'landing');
  el.reader.classList.toggle('active', name === 'reader');
}

/* =========================================================
   Theme & page look
   ========================================================= */
const THEMES = ['neon', 'dark', 'light', 'sepia'];
const THEME_NAMES = { neon: 'Neon', dark: 'Dark', light: 'Light', sepia: 'Sepia' };
if (!THEMES.includes(settings.theme)) settings.theme = 'neon';
if (!store.get('neonSeen', false)) { store.set('neonSeen', true); settings.theme = 'neon'; store.set('settings', settings); }   // one-time: show the new Neon theme; Dark stays one tap away
function applyTheme() { document.documentElement.dataset.theme = settings.theme; }
function syncThemeSeg() { $$('#themeSeg button').forEach(b => b.classList.toggle('active', b.dataset.theme === settings.theme)); }
function cycleTheme() {
  settings.theme = THEMES[(THEMES.indexOf(settings.theme) + 1) % THEMES.length];
  saveSettings(); applyTheme();
  toast('Theme: ' + THEME_NAMES[settings.theme]); syncThemeSeg();
}
function applyPageLook() {
  const root = document.documentElement.style;
  let f = '', paper = '#ffffff';
  if (settings.tone === 'soft') { f = 'url(#folio-soft) '; paper = '#faf5e3'; } // ivory paper + charcoal ink
  else if (settings.tone === 'sepia') { f = 'sepia(.4) saturate(1.15) contrast(.96) '; paper = '#f4ecd8'; }
  else if (settings.tone === 'night') { f = 'invert(.92) hue-rotate(180deg) contrast(.92) '; paper = '#161616'; }
  f += `brightness(${settings.brightness / 100})`;
  root.setProperty('--page-filter', f);
  root.setProperty('--paper', paper);
  root.setProperty('--flip-ms', flipMs() + 'ms');
  const d = document.documentElement.dataset;
  d.tone = settings.tone; d.hlc = settings.hlColor; d.leather = settings.leatherColor;
  el.book.classList.toggle('leather', !!settings.leather);
}

/* =========================================================
   Loading: Google Drive / URL / local
   ========================================================= */
function parseGoogleDoc(s) {
  const m = s.match(/docs\.google\.com\/(document|presentation|spreadsheets)\/d\/([-\w]{10,})/);
  return m ? { kind: m[1], id: m[2] } : null;
}
function parseDriveId(s) {
  s = s.trim();
  const pats = [/\/file\/d\/([-\w]{10,})/, /\/d\/([-\w]{10,})/, /[?&]id=([-\w]{10,})/];
  for (const p of pats) { const m = s.match(p); if (m) return m[1]; }
  if (/^[-\w]{20,}$/.test(s)) return s;
  return null;
}
/** value for ?drive= : the full link for Google Docs/Slides/Sheets (so the kind survives), else the file id */
function driveParam(src) {
  return encodeURIComponent(src.link && parseGoogleDoc(src.link) ? src.link : src.id);
}
function isPdf(b) {
  const n = Math.min(b.length - 4, 1024);
  for (let i = 0; i < n; i++) if (b[i] === 0x25 && b[i + 1] === 0x50 && b[i + 2] === 0x44 && b[i + 3] === 0x46) return true;
  return false;
}
function looksLikeHtml(b) {
  const head = new TextDecoder().decode(b.slice(0, 600)).toLowerCase();
  return head.includes('<html') || head.includes('<!doctype');
}
function filenameFromHeaders(res) {
  const cd = res.headers.get('content-disposition'); if (!cd) return '';
  let m = cd.match(/filename\*=UTF-8''([^;]+)/i);
  if (m) { try { return decodeURIComponent(m[1]); } catch { } }
  m = cd.match(/filename="?([^";]+)"?/i);
  return m ? m[1] : '';
}

/** fetch with streaming progress, idle timeout and external abort */
async function fetchBytes(url, mainSignal, onProg, idleMs = 25000) {
  const ac = new AbortController(); let timedOut = false, t;
  const onAbort = () => ac.abort();
  mainSignal && mainSignal.addEventListener('abort', onAbort);
  const arm = () => { clearTimeout(t); t = setTimeout(() => { timedOut = true; ac.abort(); }, idleMs); };
  arm();
  try {
    const res = await fetch(url, { signal: ac.signal });
    if (!res.ok) throw new Error(`Server responded ${res.status}${res.status === 403 ? ' (access denied)' : res.status === 404 ? ' (not found)' : ''}`);
    const total = +res.headers.get('content-length') || 0;
    if (!res.body || !res.body.getReader) { const b = new Uint8Array(await res.arrayBuffer()); onProg(1); return { bytes: b, res }; }
    const reader = res.body.getReader(); const chunks = []; let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value); got += value.length; arm();
      onProg(total ? Math.min(got / total, 1) : -got);
    }
    const out = new Uint8Array(got); let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.length; }
    return { bytes: out, res };
  } catch (e) {
    if (timedOut) throw new Error('Timed out');
    if (e instanceof TypeError) throw new Error('Blocked by the browser (CORS / network)');
    throw e;
  } finally {
    clearTimeout(t);
    mainSignal && mainSignal.removeEventListener('abort', onAbort);
  }
}

const PROXIES = [
  u => `https://corsproxy.io/?url=${encodeURIComponent(u)}`,
  u => `https://api.allorigins.win/raw?url=${encodeURIComponent(u)}`,
  u => `https://api.codetabs.com/v1/proxy/?quest=${encodeURIComponent(u)}`
];

/* public relays are third-party servers that would see the file: can be switched off in Settings */
const relays = () => settings.relays === false ? [] : PROXIES;

async function tryAttempts(attempts, meta, title) {
  const ctrl = new AbortController();
  loader.show(title, ctrl);
  const log = [];
  for (const a of attempts) {
    if (ctrl.signal.aborted) return;
    loader.step(`Trying ${a.name}…`); loader.progress(0);
    try {
      const { bytes, res } = await fetchBytes(a.url, ctrl.signal, loader.progress);
      if (!isPdf(bytes)) throw new Error(looksLikeHtml(bytes) ? 'Received a web page instead of the PDF (file not public?)' : 'The file is not a PDF');
      if (!meta.title) meta.title = filenameFromHeaders(res);
      if (!meta.title && a.nameUrl) meta.title = await fetchDriveName(a.nameUrl);
      await openPdf(bytes, meta);
      return;
    } catch (e) {
      if (ctrl.signal.aborted) return;
      log.push(`${a.name}: ${e.message}`);
      console.warn('[Bangla Reader]', a.name, e);
    }
  }
  loader.hide();
  showLoadError(new Error('Could not download the file from any source.'), log);
}

async function fetchDriveName(url) {
  try { const r = await fetch(url); if (r.ok) return (await r.json()).name || ''; } catch { }
  return '';
}

function loadFromInput(raw, startPage) {
  const input = (raw || '').trim();
  if (!input) { toast('Paste a Google Drive link first'); $('#linkInput').focus(); return; }
  const key = settings.apiKey ? encodeURIComponent(settings.apiKey) : '';

  // Google Docs / Slides / Sheets → export as PDF
  const doc = parseGoogleDoc(input);
  if (doc) {
    const exp = `https://docs.google.com/${doc.kind}/d/${doc.id}/export?format=pdf`;
    const attempts = [];
    if (key) attempts.push({ name: 'Google Drive API', url: `https://www.googleapis.com/drive/v3/files/${doc.id}/export?mimeType=application/pdf&key=${key}`, nameUrl: `https://www.googleapis.com/drive/v3/files/${doc.id}?fields=name&key=${key}` });
    relays().forEach((p, i) => attempts.push({ name: `relay ${i + 1}`, url: p(exp) }));
    return tryAttempts(attempts, { key: 'drive:' + doc.id, startPage, source: { type: 'drive', id: doc.id, link: input } }, 'Fetching from Google Docs');
  }

  const id = parseDriveId(input);
  if (id) {
    const direct = `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`;
    const attempts = [];
    if (key) attempts.push({
      name: 'Google Drive API',
      url: `https://www.googleapis.com/drive/v3/files/${id}?alt=media&supportsAllDrives=true&key=${key}`,
      nameUrl: `https://www.googleapis.com/drive/v3/files/${id}?fields=name&supportsAllDrives=true&key=${key}`
    });
    attempts.push({ name: 'direct download', url: direct });
    relays().forEach((p, i) => attempts.push({ name: `relay ${i + 1}`, url: p(direct) }));
    return tryAttempts(attempts, { key: 'drive:' + id, startPage, source: { type: 'drive', id, link: input } }, 'Fetching from Google Drive');
  }

  if (/^https?:\/\//i.test(input)) {
    const attempts = [{ name: 'direct link', url: input }, ...relays().map((p, i) => ({ name: `relay ${i + 1}`, url: p(input) }))];
    const name = decodeURIComponent(input.split('?')[0].split('/').pop() || '');
    return tryAttempts(attempts, { key: 'url:' + input, title: /\.pdf$/i.test(name) ? name : '', startPage, source: { type: 'url', link: input } }, 'Fetching PDF');
  }
  toast('That doesn’t look like a Google Drive link');
}

async function openLocal(file) {
  if (!file) return;
  const isTxt = /\.txt$/i.test(file.name) || (file.type === 'text/plain' && !/\.pdf$/i.test(file.name));
  if (!isTxt && file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) { toast('Please choose a PDF or a text (.txt) file'); return; }
  loader.show('Opening your book');
  loader.step('Reading file…');
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    await openPdf(bytes, { key: `local:${file.name}:${file.size}`, title: file.name, source: { type: 'local', name: file.name, size: file.size }, doc: isTxt ? await TXT.fromBytes(bytes, file.name) : null });
    if (S.pdf) hook('cloudAfterLocal', file, bytes);
  } catch (e) { loader.hide(); showLoadError(e); }
}

function showLoadError(err, log = []) {
  const logHtml = log.length ? `<details class="err-log"><summary>Technical details</summary><ul>${log.map(l => `<li>${esc(l)}</li>`).join('')}</ul></details>` : '';
  openDialog('Couldn’t open this book', `
    <p class="err-msg">${esc(err && err.message || 'Unknown error')}</p>
    <ol class="tips">
      <li>In Google Drive, open <b>Share → General access</b> and choose <b>“Anyone with the link”</b>.</li>
      <li>Add a free <b>Google API key</b> in Settings — Bangla Reader then downloads straight from Google without relays.</li>
      <li>Or download the PDF and open it here with <b>Choose a PDF</b>.</li>
    </ol>${logHtml}`,
    [{ label: 'Open settings', action: () => openModal('settingsModal') },
     { label: 'Choose local PDF', primary: true, action: () => $('#fileInput').click() }]);
}

/* =========================================================
   Open / close document
   ========================================================= */
async function openPdf(bytes, meta) {
  loader.step('Preparing your book…'); loader.progress(1);
  try {
    closeDoc();
    let pdf = meta.doc;                                    // a text file arrives as a ready-made document (textdoc.js)
    if (!pdf) {
      const task = pdfjsLib.getDocument({
        data: bytes.slice(),
        cMapUrl: PDFJS_CDN + '/cmaps/', cMapPacked: true,
        standardFontDataUrl: PDFJS_CDN + '/standard_fonts/'
      });
      task.onPassword = (update, reason) => {
        const pw = prompt(reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD ? 'Wrong password, try again:' : 'This PDF is password‑protected. Enter password:');
        if (pw === null) task.destroy(); else update(pw);
      };
      pdf = await task.promise;
    }

    S.pdf = pdf; S.isText = !!pdf.isText; S.n = pdf.numPages; S.bytes = bytes; S.key = meta.key; S.source = meta.source;
    let title = meta.title;
    if (!title) { try { const md = await pdf.getMetadata(); title = md && md.info && md.info.Title; } catch { } }
    S.title = (title || 'Untitled document').replace(/\.(pdf|txt)$/i, '');

    const p1 = await pdf.getPage(1);
    const vp = p1.getViewport({ scale: 1 });
    S.aspect = vp.width / vp.height;

    S.bookmarks = store.get('marks:' + S.key, []);
    S.notes = store.get('notes:' + S.key, {});
    S.hls = store.get('hls:' + S.key, {}); S.nat = {}; S.bn = {}; S.saved = {};
    S.ocr = (typeof idbLoad === 'function') ? await idbLoad(S.key) : {}; S.ocrHinted = false;
    S.page = clamp(meta.startPage || store.get('pos:' + S.key, 1), 1, S.n);
    S.zoom = 1; S.dwell = []; S.lastTurn = Date.now(); S.endToast = false;

    $('#docTitle').textContent = S.title;
    $('#docTitle').title = S.title;
    $('#docMeta').textContent = `${S.n} pages${meta.source.type === 'drive' ? ' · Google Drive' : meta.source.type === 'local' ? (S.isText ? ' · Text file' : ' · Local file') : meta.source.type === 'cloud' ? ' · Cloud shelf' : ''}`;
    $('#pageTotal').textContent = S.n;
    el.scrubber.max = S.n;
    document.title = S.title + ' — Bangla Reader';
    if (meta.source.type === 'drive') setUrl('?drive=' + driveParam(meta.source));

    showScreen('reader'); updateWake();
    uiState.hover = 0; uiState.drag = false;
    showChrome();
    $('#zoomLabel').textContent = '100%';
    const auto = autoWants();
    applyMode(auto || S.mode, !!auto);
    buildThumbs(); buildToc(); renderMarks(); renderNotesList();
    loader.hide();
    if (S.page > 1) toast(`Welcome back — resumed at page ${S.page}`);
    saveRecent();
    hook('ocrDocOpened annDocOpened bnDocOpened');
  } catch (e) {
    loader.hide();
    if (e && e.name === 'PasswordException') showLoadError(new Error('Password required to open this PDF.'));
    else showLoadError(e);
  }
}

function closeDoc() {
  stopTTS(); stopAuto();
  S.searchToken++; S.renderGen++; S.ttsGen++;
  if (S.pdf) { try { S.pdf.destroy(); } catch { } }
  S.pdf = null; S.n = 0; S.flipping = false; S.queued = 0;
  cache.clear(); pending.clear(); S.textCache.clear(); S.ratios = {}; S.pgs = {};
  hook('ocrDocClosed annDocClosed bnDocClosed'); S.ocr = {}; S.nat = {}; S.hls = {};
  thumbObs && thumbObs.disconnect(); scrollObs && scrollObs.disconnect();
  el.slotL.replaceChildren(); el.slotR.replaceChildren(); el.scrollView.replaceChildren();
  el.book.querySelectorAll('.leaf').forEach(l => l.remove());
  el.thumbs.replaceChildren(); $('#toc').replaceChildren(); S.tocFlat = null;
  S.searchTerm = ''; $('#searchInput').value = ''; $('#searchResults').replaceChildren(); $('#searchStatus').textContent = '';
  el.reader.classList.remove('panel-open');
}

function goHome() {
  closeDoc();
  if (document.fullscreenElement) document.exitFullscreen().catch(() => { });
  el.reader.classList.remove('focus', 'chrome-off');
  uiState.hover = 0; uiState.drag = false;
  $('#btnFocus').classList.remove('active');
  showScreen('landing'); updateWake();
  setUrl(baseUrl());
  document.title = 'Bangla Reader — PDF Book Reader';
  renderRecent();
}

/* =========================================================
   Rendering
   ========================================================= */
const cache = new Map();     // key -> canvas (LRU)
const pending = new Map();
const MAX_CACHE = 10;

async function renderPage(num, w, h, { useCache = true } = {}) {
  const k = `${num}@${Math.round(w)}x${Math.round(h)}`;
  if (useCache && cache.has(k)) { const c = cache.get(k); cache.delete(k); cache.set(k, c); return c; }
  if (useCache && pending.has(k)) return pending.get(k);
  const pdf = S.pdf;
  const job = (async () => {
    const page = await pdf.getPage(num);
    const vp1 = page.getViewport({ scale: 1 });
    S.ratios[num] = vp1.width / vp1.height;
    const scale = Math.min(w / vp1.width, h / vp1.height);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const vp = page.getViewport({ scale: scale * dpr });
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.floor(vp.width)); c.height = Math.max(1, Math.floor(vp.height));
    const ctx = c.getContext('2d', { alpha: false });
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    if (useCache) {
      cache.set(k, c);
      while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
    }
    return c;
  })();
  if (useCache) pending.set(k, job);
  try { return await job; } finally { if (useCache) pending.delete(k); }
}

function cloneCanvas(src) {
  const c = document.createElement('canvas');
  c.width = src.width; c.height = src.height;
  c.getContext('2d').drawImage(src, 0, 0);
  return c;
}

/** a page "face" element (paper + canvas + optional search highlights) */
function pageEl(canvas, num) {
  const d = document.createElement('div');
  d.className = 'page-face';
  if (canvas && num) {
    d.appendChild(cloneCanvas(canvas));
    d.dataset.page = num;
    if (S.searchTerm) addHighlights(d, num, S.pw, S.ph);
    if (S.hls[num] && S.hls[num].length) hook('drawAnnots', d, num);
  } else d.classList.add('blank');
  return d;
}

function setSlot(slot, canvas, num) {
  slot.replaceChildren();
  slot.dataset.page = num || '';
  if (num) slot.appendChild(pageEl(canvas, num));
  decorateSlot(slot);
}

function decorateSlot(slot) {
  const p = +slot.dataset.page;
  slot.classList.toggle('marked', !!p && isMarked(p));
  const face = slot.querySelector('.page-face');
  if (!face) return;
  const old = face.querySelector('.note-badge');
  const has = !!p && !!S.notes[p];
  if (has && !old) {
    const b = document.createElement('div');
    b.className = 'note-badge'; b.title = 'Open note';
    b.innerHTML = '<svg class="ic"><use href="#i-note"/></svg>';
    b.onclick = e => { e.stopPropagation(); S.notePage = p; openPanel('notes', true); };
    face.appendChild(b);
  } else if (!has && old) old.remove();
}

/* ---------- spread logic ---------- */
function spreadOf(p) {
  const n = S.n;
  let l;
  if (settings.cover) { if (p <= 1) return [null, 1]; l = p % 2 === 0 ? p : p - 1; }
  else { l = p % 2 === 1 ? p : p - 1; }
  return [l, l + 1 <= n ? l + 1 : null];
}
const pagesAt = p => S.mode === 'spread' ? spreadOf(p) : [p];
const visiblePages = () => pagesAt(S.page);
function nextStart(cur) { const last = cur[cur.length - 1] || cur[0]; return last + 1 <= S.n ? last + 1 : null; }
function prevStart(cur) { const first = cur[0] || cur[1]; return first - 1 >= 1 ? first - 1 : null; }

/* ---------- layout ---------- */
/* Space reserved for the floating toolbars + page numbers (keep in sync with .book-wrap padding in style.css) */
function stageBox() {
  const m = window.innerWidth < 720;
  const padX = m ? 32 : 128, padY = m ? 136 : 146;
  return { aw: Math.max(100, el.stage.clientWidth - padX), ah: Math.max(100, el.stage.clientHeight - padY) };
}
function layout() {
  const st = el.stage;
  const { aw, ah } = stageBox();
  const cols = S.mode === 'spread' ? 2 : 1;
  let h = Math.min(ah, aw / cols / S.aspect);
  let w = h * S.aspect;
  S.pw = Math.round(w * S.zoom); S.ph = Math.round(h * S.zoom);
  el.book.style.width = (S.pw * cols) + 'px';
  el.book.style.height = S.ph + 'px';
  el.book.classList.toggle('single', S.mode === 'single');
  el.bookWrap.classList.toggle('fit', S.zoom <= 1.001);
}

async function showCurrent() {
  if (!S.pdf) return;
  if (S.flipping) { setTimeout(showCurrent, 150); return; } // never clobber an animation in progress
  const gen = ++S.renderGen;
  const pages = visiblePages();
  try {
    const canv = await Promise.all(pages.map(p => p ? renderPage(p, S.pw, S.ph) : null));
    if (gen !== S.renderGen) return;
    if (S.mode === 'spread') { setSlot(el.slotL, canv[0], pages[0]); setSlot(el.slotR, canv[1], pages[1]); }
    else { setSlot(el.slotL, null, null); setSlot(el.slotR, canv[0], pages[0]); }
    afterPageChange();
    prefetch();
  } catch (e) { if (S.pdf) console.warn('[Bangla Reader] render', e); }
}

const prefetch = debounce(() => {
  if (!S.pdf || S.mode === 'scroll') return;
  const cur = visiblePages();
  const ns = nextStart(cur), ps = prevStart(cur);
  const list = [];
  if (ns) list.push(...pagesAt(ns));
  if (ps) list.push(...pagesAt(ps));
  list.filter(Boolean).forEach(p => renderPage(p, S.pw, S.ph).catch(() => { }));
}, 180);

function relayout() {
  if (!S.pdf) return;
  if (S.flipping) { setTimeout(relayout, 120); return; }
  if (S.mode === 'scroll') { const p = S.page; buildScroll(); scrollToPage(p, false); }
  else { layout(); showCurrent(); }
}

/* =========================================================
   Page flipping (custom 3D engine)
   ========================================================= */
function takeFace(slot) {
  const f = slot.querySelector('.page-face');
  if (f) { f.querySelector('.note-badge')?.remove(); f.remove(); return f; }
  const b = document.createElement('div'); b.className = 'page-face blank'; return b;
}

function runLeaf(leaf, from, to, opacityFrom, opacityTo) {
  return new Promise(res => {
    const ms = flipMs();
    leaf.style.transform = `rotateY(${from}deg)`;
    if (opacityFrom != null) leaf.style.opacity = opacityFrom;
    el.book.appendChild(leaf);
    leaf.getBoundingClientRect();
    leaf.style.transition = `transform ${ms}ms cubic-bezier(.645,.045,.355,1), opacity ${ms}ms ease-in`;
    let done = false;
    const finish = () => { if (done) return; done = true; res(); };
    requestAnimationFrame(() => {
      leaf.classList.add('turning');
      leaf.style.transform = `rotateY(${to}deg)`;
      if (opacityTo != null) leaf.style.opacity = opacityTo;
    });
    leaf.addEventListener('transitionend', e => { if (e.propertyName === 'transform') finish(); });
    setTimeout(finish, ms + 120);
  });
}

function makeLeaf(cls) {
  const leaf = document.createElement('div'); leaf.className = 'leaf ' + cls;
  const front = document.createElement('div'); front.className = 'leaf-face front';
  const back = document.createElement('div'); back.className = 'leaf-face back';
  leaf.append(front, back);
  return { leaf, front, back };
}

async function flip(dir) {
  if (!S.pdf) return;
  if (S.mode === 'scroll') { goto(S.page + dir); return; }
  if (S.flipping) { S.queued = dir; return; }
  const cur = visiblePages();
  const target = dir > 0 ? nextStart(cur) : prevStart(cur);
  if (target == null) { bump(dir); return; }
  S.flipping = true;
  S.renderGen++; // cancel any pending static render
  try {
    const nxt = pagesAt(target);
    const canv = await Promise.all(nxt.map(p => p ? renderPage(p, S.pw, S.ph) : null));
    playFlipSound();
    if (S.mode === 'spread') {
      const [nl, nr] = nxt;
      if (dir > 0) {
        const { leaf, front, back } = makeLeaf('fwd');
        front.appendChild(takeFace(el.slotR));
        back.appendChild(pageEl(canv[0], nl));
        setSlot(el.slotR, canv[1], nr);
        await runLeaf(leaf, 0, -180);
        setSlot(el.slotL, canv[0], nl);
        leaf.remove();
      } else {
        const { leaf, front, back } = makeLeaf('back');
        front.appendChild(takeFace(el.slotL));
        back.appendChild(pageEl(canv[1], nr));
        setSlot(el.slotL, canv[0], nl);
        await runLeaf(leaf, 0, 180);
        setSlot(el.slotR, canv[1], nr);
        leaf.remove();
      }
    } else {
      const np = nxt[0];
      if (dir > 0) {
        const { leaf, front, back } = makeLeaf('fwd');
        front.appendChild(takeFace(el.slotR));
        back.appendChild(pageEl(null, null));
        setSlot(el.slotR, canv[0], np);
        await runLeaf(leaf, 0, -180, 1, 0.2);
        leaf.remove();
      } else {
        const { leaf, front, back } = makeLeaf('fwd');
        front.appendChild(pageEl(canv[0], np));
        back.appendChild(pageEl(null, null));
        await runLeaf(leaf, -180, 0, 0.2, 1);
        setSlot(el.slotR, canv[0], np);
        leaf.remove();
      }
    }
    S.page = target;
  } catch (e) {
    if (S.pdf) console.warn('[Bangla Reader] flip', e);
  } finally {
    S.flipping = false;
  }
  if (!S.pdf) return;
  afterPageChange();
  prefetch();
  if (S.queued) { const q = S.queued; S.queued = 0; flip(q); }
}

function bump(dir) {
  el.book.animate([{ transform: 'translateX(0)' }, { transform: `translateX(${-dir * 12}px)` }, { transform: 'translateX(0)' }], { duration: 300, easing: 'ease-out' });
  if (dir > 0 && !S.endToast) { S.endToast = true; toast('You’ve reached the end of the book 🎉'); }
  if (dir < 0) toast('This is the first page');
}

function goto(p) {
  if (!S.pdf) return;
  p = clamp(Math.round(p) || 1, 1, S.n);
  if (S.mode === 'scroll') { scrollToPage(p, true); return; }
  if (S.flipping) return;
  const cur = visiblePages();
  if (cur.includes(p)) return;
  const ns = nextStart(cur), ps = prevStart(cur);
  if (ns != null && pagesAt(ns).includes(p)) return flip(1);
  if (ps != null && pagesAt(ps).includes(p)) return flip(-1);
  S.page = p;
  el.book.classList.remove('jump'); void el.book.offsetWidth; el.book.classList.add('jump');
  setTimeout(() => el.book.classList.remove('jump'), 400);
  playFlipSound(true);
  showCurrent();
}

/* ---------- page-turn sound (synthesised paper rustle) ---------- */
let actx = null;
function playFlipSound(soft) {
  if (!settings.sound) return;
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    if (actx.state === 'suspended') actx.resume();
    const dur = soft ? 0.22 : Math.min(0.5, settings.flipMs / 1600 + 0.12);
    const len = Math.floor(actx.sampleRate * dur);
    const buf = actx.createBuffer(1, len, actx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const t = i / len;
      const env = Math.pow(Math.sin(Math.PI * Math.min(1, t * 1.4)), 2) * (1 - t);
      d[i] = (Math.random() * 2 - 1) * env * (0.6 + 0.4 * Math.random());
    }
    const src = actx.createBufferSource(); src.buffer = buf;
    const bp = actx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 0.7;
    bp.frequency.setValueAtTime(2600, actx.currentTime);
    bp.frequency.exponentialRampToValueAtTime(700, actx.currentTime + dur);
    const g = actx.createGain(); g.gain.value = soft ? 0.12 : 0.22;
    src.connect(bp).connect(g).connect(actx.destination);
    src.start();
  } catch { /* audio unavailable */ }
}

/* =========================================================
   Modes
   ========================================================= */
/** auto = chosen by the app for a narrow screen (not remembered as the reader's own choice) */
function applyMode(mode, auto) {
  S.mode = mode; S.autoSingle = !!auto && mode === 'single';
  if (!auto) { store.set('mode', mode); store.set('modeChosen', true); }
  $$('#modeSeg button').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
  const scroll = mode === 'scroll';
  el.reader.classList.toggle('mode-scroll', scroll);
  if (!S.pdf) return;
  if (scroll) {
    const p = S.page;
    buildScroll();
    requestAnimationFrame(() => scrollToPage(p, false));
  } else {
    scrollObs && scrollObs.disconnect();
    el.scrollView.replaceChildren();
    layout(); showCurrent();
  }
}
/** Two pages side by side get tiny on narrow screens → suggest single page until the reader picks a mode themselves */
function autoWants() {
  if (!S.pdf || store.get('modeChosen', false) || S.mode === 'scroll') return null;
  const { aw, ah } = stageBox();
  const narrow = aw / (2 * S.aspect) < ah * 0.62;
  if (narrow && S.mode === 'spread') return 'single';
  if (!narrow && S.autoSingle && S.mode === 'single') return 'spread';
  return null;
}
function cycleMode() { const m = ['spread', 'single', 'scroll']; applyMode(m[(m.indexOf(S.mode) + 1) % 3]); }

/* ---------- continuous scroll ---------- */
let scrollObs = null, scrollW = 0, scrollRaf = 0;
function buildScroll() {
  const sv = el.scrollView;
  S.suppressScroll = true;
  scrollObs && scrollObs.disconnect();
  sv.replaceChildren();
  scrollW = Math.round(Math.max(240, Math.min(el.stage.clientWidth - 120, 980)) * S.zoom);
  const frag = document.createDocumentFragment();
  for (let i = 1; i <= S.n; i++) {
    const d = document.createElement('div');
    d.className = 'scroll-page'; d.dataset.page = i;
    d.style.width = scrollW + 'px';
    d.style.height = Math.round(scrollW / (S.ratios[i] || S.aspect)) + 'px';
    frag.append(d);
  }
  sv.append(frag);
  scrollObs = new IntersectionObserver(entries => {
    entries.forEach(e => {
      const t = e.target;
      if (e.isIntersecting) renderScrollPage(t);
      else if (t.dataset.r) { t.replaceChildren(); delete t.dataset.r; }
    });
  }, { root: sv, rootMargin: '1400px 0px' });
  [...sv.children].forEach(c => scrollObs.observe(c));
}
async function renderScrollPage(node) {
  if (node.dataset.r) return;
  node.dataset.r = '1';
  const i = +node.dataset.page, w = scrollW;
  try {
    const c = await renderPage(i, w, 1e6, { useCache: false });
    if (!node.dataset.r || w !== scrollW || !S.pdf) return;
    const h = Math.round(w * c.height / c.width);
    node.style.height = h + 'px';
    const face = document.createElement('div');
    face.className = 'page-face'; face.dataset.page = i;
    face.append(c);
    node.replaceChildren(face);
    if (S.searchTerm) addHighlights(face, i, w, h);
    if (S.hls[i] && S.hls[i].length) hook('drawAnnots', face, i);
    if (S.tts) drawTTS();
  } catch { delete node.dataset.r; }
}
function scrollToPage(p, smooth) {
  const node = el.scrollView.children[p - 1];
  if (!node) return;
  el.scrollView.scrollTo({ top: node.offsetTop - 56, behavior: smooth ? 'smooth' : 'auto' });
  S.page = p;
  afterPageChange();
  requestAnimationFrame(() => requestAnimationFrame(() => { S.suppressScroll = false; }));
}
el.scrollView.addEventListener('scroll', () => {
  if (S.suppressScroll || scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0;
    const sv = el.scrollView, pages = sv.children;
    if (!pages.length) return;
    const y = sv.scrollTop + sv.clientHeight * 0.35;
    let lo = 0, hi = pages.length - 1, ans = 0;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (pages[m].offsetTop <= y) { ans = m; lo = m + 1; } else hi = m - 1; }
    if (ans + 1 !== S.page) { S.page = ans + 1; afterPageChange(); }
  });
}, { passive: true });

/* =========================================================
   After every page change
   ========================================================= */
const savePos = debounce(() => {
  if (!S.key) return;
  const first = visiblePages().filter(Boolean)[0] || S.page;
  store.set('pos:' + S.key, first);
  const rec = store.get('recent', []);
  const r = rec.find(x => x.key === S.key);
  if (r) { r.page = first; r.t = Date.now(); store.set('recent', rec); }
}, 600);

function afterPageChange() {
  if (!S.pdf) return;
  const vis = visiblePages().filter(Boolean);
  const first = vis[0] || S.page, last = vis[vis.length - 1] || S.page;

  if (document.activeElement !== el.pageInput) el.pageInput.value = vis.length > 1 ? `${first}–${last}` : first;
  el.scrubber.value = first; updateRangeFill(el.scrubber);

  // reading speed → time left
  const now = Date.now();
  if (S.lastFirst !== first) {
    const dt = (now - S.lastTurn) / 1000;
    if (S.lastFirst && dt > 2 && dt < 600) { S.dwell.push(dt / Math.max(1, S.lastCount)); if (S.dwell.length > 25) S.dwell.shift(); }
    S.lastTurn = now; S.lastFirst = first; S.lastCount = vis.length;
  }
  const spp = S.dwell.length ? S.dwell.reduce((a, b) => a + b, 0) / S.dwell.length : 50;
  const pct = Math.round(last / S.n * 100);
  $('#progressText').textContent = `${pct}% read · ${fmtMins(Math.max(0, S.n - last) * spp / 60)} left`;

  // bookmarks / notes decorations
  $('#btnBookmark').classList.toggle('active', vis.some(isMarked));
  decorateSlot(el.slotL); decorateSlot(el.slotR);

  // thumbnails
  $$('.thumb.active', el.thumbs).forEach(t => t.classList.remove('active'));
  vis.forEach(p => el.thumbs.children[p - 1] && el.thumbs.children[p - 1].classList.add('active'));
  if (el.reader.classList.contains('sidebar-open') && $('#panelThumbs').classList.contains('active')) {
    const t = el.thumbs.children[first - 1];
    t && t.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  // page-stack thickness
  const before = S.mode === 'spread' && vis.length && visiblePages()[0] ? first - 1 : 0;
  const after = S.mode === 'spread' && visiblePages()[1] ? S.n - last : 0;
  el.book.style.setProperty('--stackL', clamp(Math.ceil(before / 14), 0, 12) + 'px');
  el.book.style.setProperty('--stackR', clamp(Math.ceil(after / 14), 0, 12) + 'px');

  // nav state
  $('#btnPrev').disabled = $('#btnFirst').disabled = $('#zonePrev').disabled = first <= 1;
  $('#btnNext').disabled = $('#btnLast').disabled = $('#zoneNext').disabled = last >= S.n;

  savePos();
  hook('ocrPageShown', vis);
  if (el.reader.classList.contains('panel-open') && el.panel.dataset.view === 'notes') syncNote();
  if (S.tts && !S.ttsPaused && vis.join() !== S.ttsKey && !(S.mode === 'scroll' && Date.now() - S.ttsScrollAt < 1500)) {
    clearTimeout(S.ttsT); S.ttsT = setTimeout(speakCurrent, 350);
  }
  drawTTS();
}

function updateRangeFill(r) {
  const min = +r.min || 0, max = +r.max || 100;
  const pct = max > min ? ((+r.value - min) / (max - min)) * 100 : 0;
  r.style.setProperty('--fill', pct + '%');
}

/* =========================================================
   Zoom
   ========================================================= */
const rerender = debounce(() => { if (S.mode === 'scroll') { const p = S.page; buildScroll(); scrollToPage(p, false); } else showCurrent(); }, 220);
function setZoom(z) {
  if (!S.pdf) return;
  z = clamp(Math.round(z * 100) / 100, 0.5, 3);
  if (z === S.zoom) return;
  S.zoom = z;
  $('#zoomLabel').textContent = Math.round(z * 100) + '%';
  if (S.mode !== 'scroll') layout(); // CSS-scales existing canvases instantly
  rerender();                         // sharp re-render shortly after
}

/* =========================================================
   Thumbnails & table of contents
   ========================================================= */
let thumbObs = null;
function buildThumbs() {
  el.thumbs.replaceChildren();
  thumbObs && thumbObs.disconnect();
  thumbObs = new IntersectionObserver(entries => {
    if (!el.reader.classList.contains('sidebar-open')) return;
    entries.forEach(e => { if (e.isIntersecting) { thumbObs.unobserve(e.target); renderThumb(e.target); } });
  }, { root: $('#panelThumbs'), rootMargin: '300px' });
  const frag = document.createDocumentFragment();
  for (let i = 1; i <= S.n; i++) {
    const b = document.createElement('button');
    b.className = 'thumb'; b.dataset.page = i;
    b.innerHTML = `<div class="thumb-img" style="aspect-ratio:${S.aspect}"></div><span>${i}</span>`;
    b.onclick = () => goto(i);
    frag.append(b);
  }
  el.thumbs.append(frag);
  [...el.thumbs.children].forEach(t => thumbObs.observe(t));
  refreshThumbMarks();
}
function kickThumbs() {
  if (!thumbObs) return;
  thumbObs.disconnect();
  [...el.thumbs.children].forEach(t => { if (!t.dataset.r) thumbObs.observe(t); });
}
async function renderThumb(node) {
  node.dataset.r = '1';
  try {
    const c = await renderPage(+node.dataset.page, 130, 1e6, { useCache: false });
    const box = node.querySelector('.thumb-img');
    box.style.aspectRatio = 'auto';
    box.replaceChildren(c);
  } catch { delete node.dataset.r; }
}
function refreshThumbMarks() {
  [...el.thumbs.children].forEach((t, i) => t.classList.toggle('marked', isMarked(i + 1)));
}

async function destToPage(dest) {
  try {
    if (!dest) return null;
    if (typeof dest === 'string') dest = await S.pdf.getDestination(dest);
    if (!Array.isArray(dest)) return null;
    const ref = dest[0];
    if (ref && typeof ref === 'object') return (await S.pdf.getPageIndex(ref)) + 1;
    if (Number.isInteger(ref)) return ref + 1;
  } catch { }
  return null;
}
async function buildToc() {
  const box = $('#toc');
  let outline = null;
  try { outline = await S.pdf.getOutline(); } catch { }
  if (!outline || !outline.length) { box.innerHTML = '<p class="empty-note">This PDF doesn’t include a table of contents.<br>Use the Pages tab or search instead.</p>'; return; }
  const mkBtn = it => {
    const b = document.createElement('button');
    const t = document.createElement('span'), pg = document.createElement('span');
    t.textContent = it.title || 'Untitled'; pg.className = 'toc-pg';
    b.append(t, pg);
    destToPage(it.dest).then(p => { if (p) pg.textContent = p; });
    b.onclick = async e => {
      e.preventDefault();
      const p = await destToPage(it.dest);
      if (p) goto(p); else if (it.url) window.open(it.url, '_blank', 'noopener');
    };
    return b;
  };
  const mk = items => {
    const ul = document.createElement('ul');
    items.forEach(it => {
      const li = document.createElement('li');
      if (it.items && it.items.length) {
        const det = document.createElement('details');
        const sum = document.createElement('summary');
        sum.append(mkBtn(it)); det.append(sum, mk(it.items));
        li.append(det);
      } else { li.className = 'toc-leaf'; li.append(mkBtn(it)); }
      ul.append(li);
    });
    return ul;
  };
  box.replaceChildren(mk(outline));
}

/* =========================================================
   Bookmarks
   ========================================================= */
const isMarked = p => S.bookmarks.some(b => b.page === p);
function toggleBookmark() {
  if (!S.pdf) return;
  const vis = visiblePages().filter(Boolean);
  const marked = vis.filter(isMarked);
  if (marked.length) { S.bookmarks = S.bookmarks.filter(b => !marked.includes(b.page)); toast('Bookmark removed'); }
  else { S.bookmarks.push({ page: vis[0], t: Date.now() }); toast(`Page ${vis[0]} bookmarked`); }
  store.set('marks:' + S.key, S.bookmarks);
  renderMarks(); afterPageChange();
}
function renderMarks() {
  const box = $('#marks');
  refreshThumbMarks();
  if (!S.bookmarks.length) { box.innerHTML = '<p class="empty-note">No bookmarks yet.<br>Press <kbd>B</kbd> to bookmark the current page.</p>'; return; }
  box.innerHTML = S.bookmarks.slice().sort((a, b) => a.page - b.page).map(b => {
    const note = S.notes[b.page] ? esc(S.notes[b.page].slice(0, 60)) : new Date(b.t).toLocaleString();
    return `<div class="mark-item" data-p="${b.page}"><svg class="ic"><use href="#i-bookmark"/></svg><div><b>Page ${b.page}</b><small${S.notes[b.page] ? '' : ' data-snip'}>${note}</small></div><button class="icon-btn sm" data-del="${b.page}" title="Remove"><svg class="ic"><use href="#i-x"/></svg></button></div>`;
  }).join('');
  // show the first words of each bookmarked page so the list is meaningful
  const key = S.key;
  $$('#marks .mark-item').forEach(row => {
    const sm = row.querySelector('small[data-snip]'); if (!sm) return;
    pageText(+row.dataset.p).then(t => {
      if (key !== S.key) return;
      const snip = t.text.replace(/\s+/g, ' ').trim().slice(0, 70);
      if (snip) sm.textContent = snip + (t.text.length > 70 ? '…' : '');
    }).catch(() => { });
  });
}
$('#marks').addEventListener('click', e => {
  const del = e.target.closest('[data-del]');
  if (del) {
    S.bookmarks = S.bookmarks.filter(b => b.page !== +del.dataset.del);
    store.set('marks:' + S.key, S.bookmarks); renderMarks(); afterPageChange(); return;
  }
  const it = e.target.closest('.mark-item'); if (it) goto(+it.dataset.p);
});

/* =========================================================
   Notes
   ========================================================= */
const saveNotes = debounce(() => {
  store.set('notes:' + S.key, S.notes);
  $('#noteSaved').textContent = 'Saved ✓';
  renderNotesList(); renderMarks();
  decorateSlot(el.slotL); decorateSlot(el.slotR);
}, 500);
function syncNote() {
  const vis = visiblePages().filter(Boolean);
  if (!vis.includes(S.notePage)) S.notePage = vis[0];
  $('#noteChips').innerHTML = vis.map(p => `<button class="chip ${p === S.notePage ? 'active' : ''}" data-p="${p}">Page ${p}</button>`).join('');
  $('#noteText').value = S.notes[S.notePage] || '';
  $('#noteSaved').textContent = '';
}
$('#noteChips').addEventListener('click', e => { const c = e.target.closest('.chip'); if (c) { S.notePage = +c.dataset.p; syncNote(); $('#noteText').focus(); } });
$('#noteText').addEventListener('input', e => {
  const v = e.target.value;
  if (v.trim()) S.notes[S.notePage] = v; else delete S.notes[S.notePage];
  $('#noteSaved').textContent = 'Saving…';
  saveNotes();
});
function renderNotesList() {
  const box = $('#notesList');
  const pages = Object.keys(S.notes).map(Number).sort((a, b) => a - b);
  if (!pages.length) { box.innerHTML = '<p class="empty-note">Your notes will appear here.</p>'; return; }
  box.innerHTML = pages.map(p => `<div class="note-item" data-p="${p}"><div><b>Page ${p}</b><small>${esc(S.notes[p].replace(/\s+/g, ' ').slice(0, 90))}</small></div></div>`).join('');
}
$('#notesList').addEventListener('click', e => { const it = e.target.closest('.note-item'); if (it) { S.notePage = +it.dataset.p; goto(S.notePage); setTimeout(syncNote, 50); } });
$('#exportNotes').onclick = () => {
  const pages = Object.keys(S.notes).map(Number).sort((a, b) => a - b);
  if (!pages.length) { toast('No notes to export yet'); return; }
  const txt = `Notes — ${S.title}\nExported ${new Date().toLocaleString()}\n\n` + pages.map(p => `── Page ${p} ──\n${S.notes[p]}\n`).join('\n');
  downloadBlob(new Blob([txt], { type: 'text/plain' }), `${S.title} — notes.txt`);
};

/* =========================================================
   Quick jump — page number, chapter title or bookmark (G)
   ========================================================= */
async function flatToc() {
  if (S.tocFlat) return S.tocFlat;
  const pdf = S.pdf;
  return (S.tocFlat = (async () => {
    let outline = null;
    try { outline = await pdf.getOutline(); } catch { }
    const out = [];
    const walk = (items, depth) => (items || []).forEach(it => { out.push({ title: it.title || 'Untitled', depth, dest: it.dest, page: null }); walk(it.items, depth + 1); });
    walk(outline, 0);
    await Promise.all(out.map(async o => { o.page = await destToPage(o.dest); }));
    return out.filter(o => o.page);
  })());
}
let jumpItems = [], jumpSel = 0, jumpTok = 0;
function openJump() {
  if (!S.pdf) return;
  openModal('jumpModal');
  const inp = $('#jumpInput'); inp.value = '';
  renderJump('');
  setTimeout(() => inp.focus(), 30);
}
async function renderJump(q) {
  const tok = ++jumpTok;
  q = q.trim(); const ql = q.toLowerCase();
  const sections = [];
  const num = /^\d{1,6}$/.test(q) ? clamp(+q, 1, S.n) : 0;
  if (num) sections.push({ h: '', items: [{ ic: 'i-file', t: `Go to page ${num}`, p: num === +q ? '' : `last page is ${S.n}`, page: num }] });
  const marks = S.bookmarks.slice().sort((a, b) => a.page - b.page).filter(b => !ql || `bookmark page ${b.page}`.includes(ql));
  if (marks.length) sections.push({ h: 'Bookmarks', items: marks.map(b => ({ ic: 'i-bookmark', t: `Page ${b.page}`, p: S.notes[b.page] ? 'has note' : '', page: b.page })) });
  const toc = await flatToc();
  if (tok !== jumpTok) return;
  const hits = toc.filter(o => !ql || o.title.toLowerCase().includes(ql)).slice(0, 80);
  if (hits.length) sections.push({ h: 'Contents', items: hits.map(o => ({ ic: 'i-list', t: o.title, p: 'p. ' + o.page, page: o.page, depth: o.depth })) });
  if (q.length >= 2 && !num) sections.push({ h: '', items: [{ ic: 'i-search', t: `Search the book for “${q}”`, p: '', search: q }] });
  jumpItems = sections.flatMap(x => x.items); jumpSel = 0;
  const box = $('#jumpList');
  if (!jumpItems.length) { box.innerHTML = `<div class="jump-empty">${S.n ? 'Type a page number (1–' + S.n + ') or part of a chapter title.' : ''}</div>`; return; }
  let i = 0;
  box.innerHTML = sections.map(sec => (sec.h ? `<div class="jump-sec">${sec.h}</div>` : '') + sec.items.map(it =>
    `<button class="jump-item${i++ === 0 ? ' sel' : ''}" role="option" data-i="${i - 1}" style="padding-left:${12 + (it.depth || 0) * 14}px"><svg class="ic"><use href="#${it.ic}"/></svg><span class="jt">${esc(it.t)}</span><span class="jp">${esc(it.p)}</span></button>`).join('')).join('');
}
function jumpMove(d) {
  if (!jumpItems.length) return;
  jumpSel = (jumpSel + d + jumpItems.length) % jumpItems.length;
  $$('#jumpList .jump-item').forEach((b, i) => b.classList.toggle('sel', i === jumpSel));
  $$('#jumpList .jump-item')[jumpSel]?.scrollIntoView({ block: 'nearest' });
}
function jumpGo(i) {
  const it = jumpItems[i]; if (!it) return;
  closeModal('jumpModal');
  if (it.search) { openPanel('search', true); $('#searchInput').value = it.search; runSearch(it.search); }
  else goto(it.page);
}
$('#jumpInput').addEventListener('input', e => renderJump(e.target.value));
$('#jumpInput').addEventListener('keydown', e => {
  if (e.key === 'ArrowDown') { e.preventDefault(); jumpMove(1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); jumpMove(-1); }
  else if (e.key === 'Enter') { e.preventDefault(); jumpGo(jumpSel); }
});
$('#jumpList').addEventListener('click', e => { const b = e.target.closest('.jump-item'); if (b) jumpGo(+b.dataset.i); });

/* =========================================================
   Search (with on-page highlights)
   ========================================================= */
async function pageText(i) {
  if (S.textCache.has(i)) return S.textCache.get(i);
  const page = await S.pdf.getPage(i);
  const tc = await page.getTextContent();
  let items = tc.items.filter(it => 'str' in it), bn = null;
  // Bangla engine: legacy Bijoy → Unicode, mis-ordered vowel signs repaired, unreadable pages flagged
  if (window.BN) { try { bn = BN.prepare(items, page, settings); items = bn.items; } catch (e) { console.warn('[Bangla Reader] BN.prepare', e); } }
  let text = '', last = null;
  const segs = [];
  for (const it of items) {
    if (last) {
      const sameLine = Math.abs(it.transform[5] - last.transform[5]) < 2;
      if (!sameLine) text += (Math.abs(it.transform[5] - last.transform[5]) > Math.abs(it.transform[0] || 10) * 2.4 ? '\n\n' : '\n');   // a big vertical gap = new paragraph
      else {
        const gap = Math.max(it.transform[4] - (last.transform[4] + last.width), last.transform[4] - (it.transform[4] + it.width));   // works for right-to-left lines too
        if (gap > Math.abs(last.transform[0] || 10) * 0.15 && !text.endsWith(' ') && !it.str.startsWith(' ')) text += ' ';
      }
    }
    const s0 = text.length; text += it.str; if (it.str) segs.push({ s: s0, e: text.length, it }); last = it;
  }
  let r = { items, text, segs };
  S.nat[i] = bn && bn.junk ? 0 : text.replace(/\s/g, '').length;   // characters of real text in the PDF's own text layer
  S.bn[i] = bn;
  const oc = S.ocr[i], sv = S.saved[i];
  if (oc && typeof ocrToText === 'function' && (oc.force || S.nat[i] < OCR_MIN)) r = ocrToText(oc);
  else if (sv && (sv.s === 'edit' || S.nat[i] < OCR_MIN)) r = { items: [], text: sv.t, segs: [], src: sv.s === 'edit' ? 'edit' : 'saved' };   // text stored on the cloud shelf
  else if (bn && bn.junk) r = { items: [], text: '', segs: [] };                                  // never speak garbage
  if (sv && sv.s === 'edit' && r.src !== 'edit') r = { items: [], text: sv.t, segs: [], src: 'edit' };
  S.textCache.set(i, r);
  if (window.BN && BN.remember && !r.src) BN.remember(i, r.text, r.ocr ? 'ocr' : bn && bn.legacy ? 'bijoy' : bn && bn.kind === 'bn' ? 'bn' : 'pdf');
  return r;
}

/* ---------- text geometry helpers (shared by search, annotations and OCR) ---------- */
async function ensureText(p) { S.pgs[p] = S.pgs[p] || await S.pdf.getPage(p); return pageText(p); }
function pageGeom(p, bw, bh) {
  const pg = S.pgs[p]; if (!pg) return null;
  const v1 = pg.getViewport({ scale: 1 }), sc = Math.min(bw / v1.width, bh / v1.height), vp = pg.getViewport({ scale: sc });
  return { sc, vp, ox: (bw - vp.width) / 2, oy: (bh - vp.height) / 2 };
}
function segBox(g, sg) {
  const it = sg.it, tx = pdfjsLib.Util.transform(g.vp.transform, it.transform), fh = Math.hypot(tx[2], tx[3]);
  return { x: g.ox + tx[4], y: g.oy + tx[5] - fh, w: it.width * g.sc, h: fh * 1.2, fh };
}
/** rectangles (in % of the page box) covering characters a..b of page p's text */
function textRects(p, a, b, bw, bh) {
  const t = S.textCache.get(p), g = pageGeom(p, bw, bh); if (!t || !g) return [];
  const out = [];
  for (const sg of t.segs) {
    if (sg.e <= a || sg.s >= b) continue;
    const n = sg.it.str.length || 1, f = Math.max(a, sg.s) - sg.s, e = Math.min(b, sg.e) - sg.s, bx = segBox(g, sg);
    const x = bx.x + bx.w * f / n, x2 = bx.x + bx.w * e / n, last = out[out.length - 1];
    if (last && Math.abs(last.y - bx.y) < bx.fh * 0.3 && x <= last.x2 + bx.fh * 0.6) last.x2 = Math.max(last.x2, x2); // join pieces on one line
    else out.push({ x, x2, y: bx.y, h: bx.h });
  }
  return out.map(r => ({ l: r.x / bw * 100, t: r.y / bh * 100, w: (r.x2 - r.x) / bw * 100, h: r.h / bh * 100 }));
}
const rectsHtml = (rs, attrs = '') => rs.map(r => `<i ${attrs} style="left:${r.l}%;top:${r.t}%;width:${r.w}%;height:${r.h}%"></i>`).join('');

async function addHighlights(face, num, boxW, boxH) {
  const term = S.searchTerm; if (!term || !S.pdf) return;
  try {
    const t = await ensureText(num);
    if (term !== S.searchTerm) return;
    const re = new RegExp(term.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'), 'gi'); // phrases may wrap across lines
    const html = []; let m;
    while ((m = re.exec(t.text)) && html.length < 200) {
      if (!m[0]) { re.lastIndex++; continue; }
      html.push(rectsHtml(textRects(num, m.index, m.index + m[0].length, boxW, boxH)));
    }
    face.querySelector('.hl-layer')?.remove();
    if (html.length) { const layer = document.createElement('div'); layer.className = 'hl-layer'; layer.innerHTML = html.join(''); face.append(layer); }
  } catch { }
}

function refreshHighlights() {
  if (S.mode === 'scroll') {
    $$('.scroll-page .page-face', el.scrollView).forEach(f => {
      f.querySelector('.hl-layer')?.remove();
      const node = f.parentElement;
      if (S.searchTerm) addHighlights(f, +f.dataset.page, node.clientWidth, node.clientHeight);
    });
  } else showCurrent();
}

async function runSearch(q) {
  const token = ++S.searchToken;
  const res = $('#searchResults'), status = $('#searchStatus');
  res.replaceChildren();
  q = q.trim();
  S.searchTerm = q.length >= 2 ? q : '';
  refreshHighlights();
  if (q.length < 2) { status.textContent = q ? 'Type at least 2 characters' : ''; return; }
  const ql = q.toLowerCase();
  let total = 0, pagesHit = 0;
  for (let i = 1; i <= S.n; i++) {
    if (token !== S.searchToken || !S.pdf) return;
    let text;
    try { text = (await pageText(i)).text.replace(/\s+/g, ' '); } catch { continue; }
    const low = text.toLowerCase();
    let idx = low.indexOf(ql), hits = 0;
    while (idx !== -1) {
      hits++; total++;
      if (hits <= 3) {
        const a = Math.max(0, idx - 50), b = Math.min(text.length, idx + ql.length + 70);
        const snip = (a > 0 ? '…' : '') + esc(text.slice(a, idx)) + '<mark>' + esc(text.slice(idx, idx + ql.length)) + '</mark>' + esc(text.slice(idx + ql.length, b)) + (b < text.length ? '…' : '');
        const btn = document.createElement('button');
        btn.className = 'result';
        btn.innerHTML = `<b>Page ${i}</b>${snip}`;
        btn.onclick = () => { goto(i); flashPage(i); };
        res.append(btn);
      }
      idx = low.indexOf(ql, idx + ql.length);
    }
    if (hits) pagesHit++;
    if (i % 8 === 0 || i === S.n) status.textContent = `Searching… ${i}/${S.n} pages · ${total} matches`;
    if (i % 8 === 0) await sleep(0);
  }
  status.textContent = total ? `${total} match${total > 1 ? 'es' : ''} on ${pagesHit} page${pagesHit > 1 ? 's' : ''}` : 'No matches found';
}
function flashPage(p) {
  setTimeout(() => {
    const f = S.mode === 'scroll' ? el.scrollView.children[p - 1] : [el.slotL, el.slotR].find(s => +s.dataset.page === p)?.querySelector('.page-face');
    if (f) { f.classList.remove('flash'); void f.offsetWidth; f.classList.add('flash'); }
  }, settings.flipMs + 80);
}
const debouncedSearch = debounce(v => runSearch(v), 450);
$('#searchInput').addEventListener('input', e => debouncedSearch(e.target.value));
$('#searchInput').addEventListener('keydown', e => { if (e.key === 'Enter') runSearch(e.target.value); });
$('#searchClear').onclick = () => { $('#searchInput').value = ''; runSearch(''); $('#searchInput').focus(); };

/* =========================================================
   Read aloud — voices, word / sentence highlighting
   ========================================================= */
const FEMALE = new Set('aria jenny michelle ana emma ava libby sonia natasha clara zira hazel susan linda heather catherine samantha karen victoria allison tessa moira fiona veena kate serena amelie alice anna ioana joana paulina monica luciana lekha mariska kyoko yuna milena zosia damayanti nora ellen laura lucia helena sabina sara sarah claire jessica nicky siri amy emily olivia salli joanna kimberly kendra ivy nicole raveena aditi vicki celine lea marlene carmen conchita penelope lupe mia zeina hortense julie maria elsa isabella paola federica mizuki tomoko ayumi haruka sayaka nanami xiaoxiao xiaoyi huihui hanhan yaoyao tracy yating sunhi seoyeon ting mei jia flo grandma sandy shelley nabanita tanishaa swara kalpana neerja heera uzma gul sophie denise eloise brigitte katja amala elke vivienne'.split(' '));
const MALE = new Set('david mark george richard guy ryan christopher eric roger steffan daniel alex fred tom thomas oliver rishi arthur aaron gordon lee albert bruce ralph junior jorge diego juan luca yuri maged xander matthew brian joey justin kevin russell geraint jacques stefan hans markus claude antoine mathieu jean pablo enrique miguel cosimo giorgio ichiro otoya keita naoki kangkang yunyang yunxi zhiwei danny kenny jan jonas conrad florian killian adam liam ravi hemant madhur prabhat eddy grandpa reed rocko bashkar pradeep salman asad henri maxim'.split(' '));
function voiceGender(v) {
  const n = v.name.toLowerCase();
  if (/\b(female|woman)\b/.test(n)) return 'female';
  if (/\b(male|man)\b/.test(n)) return 'male';
  for (const w of n.split(/[^a-zà-ÿ]+/)) { if (FEMALE.has(w)) return 'female'; if (MALE.has(w)) return 'male'; }
  return '';
}
const langOf = v => (v.lang || '').replace('_', '-').split('-')[0].toLowerCase();
const langName = c => { try { return new Intl.DisplayNames([navigator.language || 'en'], { type: 'language' }).of(c) || c; } catch { return c; } };
function pickVoice() {
  if (!('speechSynthesis' in window)) return null;
  return speechSynthesis.getVoices().find(v => v.voiceURI === settings.voiceURI) || null;
}
/* ---- Bangla-aware voice choice: Bangla text is spoken with a Bangla voice automatically ---- */
const isBangla = t => window.BN ? BN.isBangla(t) : (t.match(/[\u0980-\u09FF]/g) || []).length > 2;
const isArabic = t => window.BN ? BN.isArabic(t) : (t.match(/[\u0600-\u06FF]/g) || []).length > 2;
function bestVoice(lang) {
  return speechSynthesis.getVoices().filter(v => langOf(v) === lang)
    .sort((a, b) => ((/natural|online/i.test(b.name) ? 2 : 0) + (b.localService ? 0 : 1) + (/bn-BD/i.test(b.lang) ? 1 : 0)) - ((/natural|online/i.test(a.name) ? 2 : 0) + (a.localService ? 0 : 1) + (/bn-BD/i.test(a.lang) ? 1 : 0)))[0] || null;
}
let noBnWarned = false, noArWarned = false;
function voiceFor(text) {
  const v = pickVoice();
  if (settings.ttsAuto === false) return v;
  if (isBangla(text)) {
    if (v && langOf(v) === 'bn') return v;
    const bn = bestVoice('bn');
    if (!bn && !noBnWarned) { noBnWarned = true; toast('No Bangla voice found. Edge: add the Bangla language pack · Android Chrome: install Google Text‑to‑speech'); }
    return bn || v;
  }
  if (isArabic(text)) {
    if (v && langOf(v) === 'ar') return v;
    const ar = bestVoice('ar');
    if (!ar && !noArWarned) { noArWarned = true; toast('No Arabic voice found on this device — the Natural voice engine can read Arabic'); }
    return ar || v;
  }
  if (v && (langOf(v) === 'bn' || langOf(v) === 'ar')) return bestVoice('en') || null;   // English text, Bangla / Arabic voice selected
  return v;
}

/** fills the Language / Voice dropdowns from the voices installed in this browser */
function refreshVoiceUI(autoPick) {
  if (!('speechSynthesis' in window)) { $('#voiceCount').textContent = 'Not supported in this browser'; return; }
  const all = speechSynthesis.getVoices();
  const langs = [...new Set(all.map(langOf))].filter(Boolean).sort((x, y) => langName(x).localeCompare(langName(y)));
  if (settings.ttsLang !== 'all' && !langs.includes(settings.ttsLang)) settings.ttsLang = 'all';
  $('#setLang').innerHTML = '<option value="all">All languages</option>' + langs.map(c => `<option value="${c}" ${c === settings.ttsLang ? 'selected' : ''}>${esc(langName(c))}</option>`).join('');
  const list = all.filter(v => (settings.ttsLang === 'all' || langOf(v) === settings.ttsLang) && (settings.ttsGender === 'all' || voiceGender(v) === settings.ttsGender))
    .sort((x, y) => x.lang.localeCompare(y.lang) || x.name.localeCompare(y.name));
  if (autoPick && list.length && !list.some(v => v.voiceURI === settings.voiceURI)) settings.voiceURI = list[0].voiceURI;
  saveSettings();
  $('#setVoice').innerHTML = '<option value="">Auto (browser default)</option>' + list.map(v => {
    const g = voiceGender(v);
    return `<option value="${esc(v.voiceURI)}" ${v.voiceURI === settings.voiceURI ? 'selected' : ''}>${esc(v.name)} · ${esc(v.lang)}${g ? ' · ' + g : ''}${v.localService ? '' : ' · online'}</option>`;
  }).join('');
  $('#voiceCount').textContent = list.length ? `${list.length} voice${list.length > 1 ? 's' : ''} available` : all.length ? 'No match on this device — try “All”' : 'Loading voices…';
  $$('#genderSeg button').forEach(b => b.classList.toggle('active', b.dataset.g === settings.ttsGender));
}

const SAMPLE = { bn: 'হ্যালো, আমি এভাবেই আপনার বই পড়ে শোনাব।', hi: 'नमस्ते, मैं आपकी किताब इस तरह पढ़ूँगा।', es: 'Hola, así es como leeré tu libro.', fr: 'Bonjour, voici comment je lirai votre livre.', de: 'Hallo, so werde ich dein Buch vorlesen.', ar: 'مرحبًا، هكذا سأقرأ كتابك.' };
function previewVoice(lang) {
  lang = lang === 'ar' ? 'ar' : 'bn';
  if (S.tts && !S.ttsPaused) pauseTTS();
  cancelSpeech();
  if (natOn()) {
    unlockAudio();
    natFetch(SAMPLE[lang], lang === 'ar' ? settings.natVoiceAr : settings.natVoice).then(u => { const a = natAudio(); a.onended = a.onerror = a.ontimeupdate = null; a.src = u; a.playbackRate = natEng.get(u) === 'google' ? settings.ttsRate : 1; a.play().catch(() => { }); })
      .catch(() => { natDown.until = Date.now() + 60000; toast('Natural voice is unavailable — using your device voice'); });
    return;
  }
  if (!('speechSynthesis' in window)) return;
  const v = pickVoice(), ut = new SpeechSynthesisUtterance(SAMPLE[v && langOf(v)] || (lang === 'ar' && bestVoice('ar') ? SAMPLE.ar : null) || (settings.ttsAuto !== false && !v && bestVoice('bn') ? SAMPLE.bn : 'Hello! This is how I will read your book aloud.'));
  ut.rate = settings.ttsRate; ut.pitch = settings.ttsPitch; if (v) { ut.voice = v; ut.lang = v.lang; }
  S.ttsUt = ut; setTimeout(() => speechSynthesis.speak(ut), 60);
}

/* ---------- split page text into sentences (with offsets into the page text) ---------- */
/* =========================================================
   Natural (neural) voices — free, via /api/tts. Falls back to the device voice if unavailable.
   ========================================================= */
const NAT_VOICES = [
  ['bn-BD-NabanitaNeural', 'Nabanita · Bangla · female', 'female'], ['bn-BD-PradeepNeural', 'Pradeep · Bangla · male', 'male'],
  ['bn-IN-TanishaaNeural', 'Tanishaa · Bangla (India) · female', 'female'], ['bn-IN-BashkarNeural', 'Bashkar · Bangla (India) · male', 'male']
];
const NAT_VOICES_AR = [
  ['ar-SA-ZariyahNeural', 'Zariyah · Arabic (Saudi) · female', 'female'], ['ar-SA-HamedNeural', 'Hamed · Arabic (Saudi) · male', 'male'],
  ['ar-EG-SalmaNeural', 'Salma · Arabic (Egypt) · female', 'female'], ['ar-EG-ShakirNeural', 'Shakir · Arabic (Egypt) · male', 'male']
];
const natG = () => (NAT_VOICES.find(v => v[0] === settings.natVoice) || NAT_VOICES[0])[2];
const natDown = { until: 0 };
const natOn = () => settings.ttsEngine !== 'device' && location.protocol !== 'file:' && Date.now() > natDown.until;
/* which neural voice speaks this text? null → use the device voice (e.g. other scripts) */
function natVoiceFor(text) {
  if (isBangla(text)) return settings.natVoice;
  if (isArabic(text)) return settings.natVoiceAr || 'ar-SA-ZariyahNeural';
  if ((text.match(/[A-Za-z]/g) || []).length >= 2) return natG() === 'male' ? 'en-US-GuyNeural' : 'en-US-AriaNeural';
  return null;
}
const natEng = new Map();              // blob url → which engine made it (the Google fallback voice has no speed control, so speed is applied while playing)
let natWhy = '';
const natCache = new Map();            // "voice|rate|text" → Promise<objectURL>
function natFetch(text, voice) {
  text = window.BN ? BN.speech(text) : text;
  const rate = Math.round((settings.ttsRate - 1) * 100), k = voice + '|' + rate + '|' + text;
  if (natCache.has(k)) return natCache.get(k);
  const hdr = {}; const key = store.get('cloudKey', ''); if (key) hdr['x-access-key'] = key;
  const p = fetch(`/api/tts?v=${voice}&r=${rate}&t=${encodeURIComponent(text)}`, { headers: hdr })
    .then(async r => {
      if (!r.ok) { let d = ''; try { d = (await r.json()).detail; } catch { } throw new Error(d || ('voice service answered ' + r.status)); }
      const eng = r.headers.get('X-TTS-Engine') || 'edge', u = URL.createObjectURL(await r.blob());
      natEng.set(u, eng); return u;
    });
  p.catch(e => { natCache.delete(k); natWhy = String(e && e.message || '').slice(0, 160); console.warn('[Bangla Reader] voice service:', natWhy); });
  natCache.set(k, p);
  if (natCache.size > 24) { const o = natCache.keys().next().value; natCache.get(o).then(u => URL.revokeObjectURL(u), () => { }); natCache.delete(o); }
  return p;
}
/* one shared <audio> element: unlocked by the first click, so later sentences are allowed to play on iOS/Safari */
let natEl = null;
function natAudio() { return natEl || (natEl = new Audio()); }
function unlockAudio() { try { const a = natAudio(); a.src = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA='; a.play().catch(() => { }); } catch { } }
function killAudio() { if (natEl) { natEl.onended = natEl.onerror = natEl.ontimeupdate = null; try { natEl.pause(); } catch { } } }
function cancelSpeech() { try { speechSynthesis.cancel(); } catch { } killAudio(); }

function runNatural(i, gen, voice) {
  const u = S.ttsUnits[i]; S.ttsIdx = i; S.ttsSent = u; S.ttsWord = null; drawTTS();
  for (let k = 1; k <= 2; k++) { const n = S.ttsUnits[i + k], v = n && natVoiceFor(n.text); if (v) natFetch(n.text, v).catch(() => { }); }   // prefetch → no gaps
  natFetch(u.text, voice).then(url => {
    if (gen !== S.ttsGen || !S.tts) return;
    const a = natAudio(), words = []; let m; const re = /\S+/g; while ((m = re.exec(u.text))) words.push([m.index, m[0].length]);
    const total = u.text.replace(/\s/g, '').length || 1; let wi = -1;
    a.onended = a.onerror = null; a.src = url; a.playbackRate = natEng.get(url) === 'google' ? settings.ttsRate : 1;
    a.ontimeupdate = () => {                       // word highlight, estimated from the playback position
      if (gen !== S.ttsGen || !a.duration) return;
      const f = a.currentTime / a.duration; let acc = 0, idx = 0;
      for (; idx < words.length - 1; idx++) { acc += words[idx][1] / total; if (acc >= f) break; }
      if (idx !== wi && (settings.hlMode === 'word' || settings.hlMode === 'both')) { wi = idx; const [o, l] = words[idx]; S.ttsWord = { page: u.page, a: u.a + o, b: u.a + o + l }; drawTTS(); }
    };
    a.onended = () => { if (gen === S.ttsGen) runUnit(i + 1, gen); };
    a.onerror = () => { if (gen === S.ttsGen) runDevice(i, gen); };
    a.play().catch(() => { if (gen === S.ttsGen) { toast('Tap the play button to start the natural voice'); pauseTTS(); } });
  }).catch(() => {
    if (gen !== S.ttsGen) return;
    natDown.until = Date.now() + 60000;
    toast('Natural voice is unavailable — using your device voice' + (natWhy ? ' (' + natWhy + ')' : ''));
    runDevice(i, gen);
  });
}
function runUnit(i, gen) {
  if (gen !== S.ttsGen || !S.tts) return;
  if (i >= S.ttsUnits.length) { ttsAdvance(); return; }
  const v = natOn() && natVoiceFor(S.ttsUnits[i].text);
  if (v) runNatural(i, gen, v); else runDevice(i, gen);
}

const SENT_RE = /(?:[^.!?।॥؟۔]|[.!?](?![\s"'”’)\]]|$))+(?:[.!?।॥؟۔]+["'”’)\]]*)?\s*/g;
const ABBR = /(?:\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|No|Fig|e\.g|i\.e)|\b[A-Z])\.$/;
function sentenceUnits(page, text) {
  const rs = []; let m; SENT_RE.lastIndex = 0;
  while ((m = SENT_RE.exec(text))) {
    const prev = rs[rs.length - 1], end = m.index + m[0].length;
    if (prev && ABBR.test(text.slice(prev[0], prev[1]).trim())) prev[1] = end; else rs.push([m.index, end]);
  }
  const out = [];
  const paras = [];                                                     // a paragraph break always ends a sentence (headings, lines without "।")
  for (const [a, b] of rs) { let from = a, m2; const re = /\n[ \t]*\n/g; re.lastIndex = a; while ((m2 = re.exec(text)) && m2.index < b - 1) { if (m2.index > from) paras.push([from, m2.index]); from = m2.index + m2[0].length; } if (from < b) paras.push([from, b]); }
  for (let [a, b] of paras) {
    while (b - a > 240) { // very long sentences are spoken in pieces (browsers cut long utterances)
      const seg = text.slice(a, a + 240); let k = Math.max(seg.lastIndexOf(', '), seg.lastIndexOf('; '), seg.lastIndexOf('— '), seg.lastIndexOf('، '), seg.lastIndexOf('؛ '));
      if (k < 100) k = seg.lastIndexOf(' '); if (k < 40) k = 239;
      out.push([a, a + k + 1]); a += k + 1;
    }
    out.push([a, b]);
  }
  const runs = out.flatMap(([a, b]) => {       // Bangla and English parts of one sentence are spoken by their own voices
    if (!window.BN) return [[a, b]];
    const seg = text.slice(a, b); if (seg.length < 30) return [[a, b]];
    return BN.scriptRuns(seg).map(([x, y]) => [a + x, a + y]);
  });
  return runs.map(([a, b]) => {
    while (a < b && /\s/.test(text[a])) a++; while (b > a && /\s/.test(text[b - 1])) b--;
    return { page, a, b, text: text.slice(a, b).replace(/\s/g, ' ') }; // same length → speech charIndex maps 1:1
  }).filter(u => /[\p{L}\p{M}\p{N}]/u.test(u.text));
}

/* ---------- drawing the highlight on the page ---------- */
const RTL_RE = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
function rectsFor(p, a, b, face) {
  const t = S.textCache.get(p), pg = S.pgs[p];
  if (!t || !pg) return '';
  const bw = face.clientWidth, bh = face.clientHeight; if (!bw || !bh) return '';
  const v1 = pg.getViewport({ scale: 1 }), sc = Math.min(bw / v1.width, bh / v1.height), vp = pg.getViewport({ scale: sc });
  const ox = (bw - vp.width) / 2, oy = (bh - vp.height) / 2, out = [];
  for (const sg of t.segs) {
    if (sg.e <= a || sg.s >= b) continue;
    const it = sg.it, n = it.str.length, f = Math.max(a, sg.s) - sg.s, e = Math.min(b, sg.e) - sg.s;
    const tx = pdfjsLib.Util.transform(vp.transform, it.transform), fh = Math.hypot(tx[2], tx[3]), w = it.width * sc;
    // Arabic / Hebrew text runs right-to-left: character 0 sits at the item's RIGHT edge, so the highlighted part is measured from the right
    const rtl = RTL_RE.test(it.str), x0 = ox + tx[4], y = oy + tx[5] - fh, last = out[out.length - 1];
    const x = rtl ? x0 + w * (n - e) / n : x0 + w * f / n, x2 = rtl ? x0 + w * (n - f) / n : x0 + w * e / n;
    if (last && Math.abs(last.y - y) < fh * 0.3 && x <= last.x2 + fh * 0.6 && x2 >= last.x - fh * 0.6) { last.x = Math.min(last.x, x); last.x2 = Math.max(last.x2, x2); } // join pieces on one line (either direction)
    else out.push({ x, x2, y, h: fh * 1.2 });
  }
  return out.map(r => `<i style="left:${r.x / bw * 100}%;top:${r.y / bh * 100}%;width:${(r.x2 - r.x) / bw * 100}%;height:${r.h / bh * 100}%"></i>`).join('');
}
function faceFor(p) {
  if (S.mode === 'scroll') return el.scrollView.children[p - 1]?.querySelector('.page-face');
  return [el.slotL, el.slotR].find(s => +s.dataset.page === p)?.querySelector('.page-face');
}
function drawTTS() {
  $$('.tts-layer').forEach(n => n.remove());
  if (!S.tts || !S.ttsSent) return;
  const m = settings.hlMode, s = S.ttsSent, w = S.ttsWord, face = faceFor(s.page);
  if (!face) return;
  let first = null;
  [['sent', m === 'sentence' || m === 'both', s], ['word', (m === 'word' || m === 'both') && w, w]].forEach(([cls, on, r]) => {
    if (!on) return;
    const html = rectsFor(r.page, r.a, r.b, face); if (!html) return;
    const layer = document.createElement('div'); layer.className = 'tts-layer ' + cls; layer.innerHTML = html;
    face.append(layer); first = first || layer.firstElementChild;
  });
  if (first) hook('rulerTo', first);
  if (first && (S.mode === 'scroll' || S.zoom > 1.01)) { // keep the spoken text in view
    const c = S.mode === 'scroll' ? el.scrollView : el.bookWrap, cr = c.getBoundingClientRect(), r = first.getBoundingClientRect();
    if (r.top < cr.top + 70 || r.bottom > cr.bottom - 90) { S.ttsScrollAt = Date.now(); c.scrollBy({ top: r.top - cr.top - cr.height * 0.35, behavior: 'smooth' }); }
  }
}
const HL_MODES = ['off', 'word', 'sentence', 'both'];
function setHlMode(m, say) {
  settings.hlMode = m; saveSettings();
  $$('[data-hl]').forEach(b => { b.classList.toggle('active', b.dataset.hl === m); b.setAttribute('aria-pressed', b.dataset.hl === m); });
  drawTTS(); if (say) toast('Reading highlight: ' + m);
}

/* ---------- speaking ---------- */
function runDevice(i, gen) {
  if (gen !== S.ttsGen || !S.tts) return;
  const u = S.ttsUnits[i]; S.ttsIdx = i; S.ttsSent = u; S.ttsWord = null; drawTTS();
  const ut = new SpeechSynthesisUtterance(u.text), v = voiceFor(u.text);
  ut.rate = settings.ttsRate; ut.pitch = settings.ttsPitch; if (v) { ut.voice = v; ut.lang = v.lang; } else if (isArabic(u.text)) ut.lang = 'ar-SA';
  let got = false;
  const wantWord = () => settings.hlMode === 'word' || settings.hlMode === 'both';
  const estimate = () => { // some voices (e.g. online ones) send no word events → estimate timing instead
    const re = /\S+/g, words = []; let m, k = 0;
    while ((m = re.exec(u.text))) words.push([m.index, m[0].length]);
    const step = () => {
      if (gen !== S.ttsGen || got || k >= words.length) return;
      const [o, l] = words[k++]; S.ttsWord = { page: u.page, a: u.a + o, b: u.a + o + l }; drawTTS();
      S.ttsEst = setTimeout(step, (l + 1) * 1000 / (14 * settings.ttsRate));
    };
    step();
  };
  ut.onstart = () => { S.ttsEst = setTimeout(() => { if (gen === S.ttsGen && !got && wantWord()) estimate(); }, 600); };
  ut.onboundary = ev => {
    if (ev.name && ev.name !== 'word') return;
    got = true; clearTimeout(S.ttsEst);
    let len = ev.charLength || (/^\S+/.exec(u.text.slice(ev.charIndex)) || [''])[0].length || 1;
    len = Math.max(1, u.text.substr(ev.charIndex, len).replace(/[.,;:!?)"”’]+$/, '').length);
    S.ttsWord = { page: u.page, a: u.a + ev.charIndex, b: u.a + ev.charIndex + len }; drawTTS();
  };
  ut.onend = () => { clearTimeout(S.ttsEst); runUnit(i + 1, gen); };
  ut.onerror = ev => { if (ev.error === 'interrupted' || ev.error === 'canceled') return; clearTimeout(S.ttsEst); runUnit(i + 1, gen); };
  S.ttsUt = ut; // keep a reference so the browser can't garbage-collect it mid-speech
  speechSynthesis.speak(ut);
}
function ttsStartAt(i) {
  const gen = ++S.ttsGen; clearTimeout(S.ttsEst); cancelSpeech();
  setTimeout(() => runUnit(i, gen), 60);
}
async function speakCurrent() {
  if (!S.tts || !S.pdf) return;
  const gen = ++S.ttsGen; clearTimeout(S.ttsEst); cancelSpeech();
  const vis = visiblePages().filter(Boolean);
  let texts;
  try { texts = await Promise.all(vis.map(async p => { S.pgs[p] = S.pgs[p] || await S.pdf.getPage(p); return pageText(p); })); } catch { return; }
  if (gen !== S.ttsGen || !S.tts) return;
  S.ttsKey = vis.join(); S.ttsPages = vis; S.ttsSent = S.ttsWord = null;
  S.ttsUnits = vis.flatMap((p, k) => sentenceUnits(p, texts[k].text));
  if (!S.ttsUnits.length) {
    if (typeof bnNeedOcr === 'function' && bnNeedOcr(vis)) return;   // unreadable Bangla font: offer OCR instead of skipping the page
    if (typeof ocrWaitFor === 'function' && ocrWaitFor(vis)) return; // scanned page: OCR is running, reading resumes when it finishes
    setTimeout(() => { if (gen === S.ttsGen && S.tts) ttsAdvance(); }, 1500); return;
  }
  setTimeout(() => runUnit(0, gen), 60);
}
function ttsAdvance() {
  const last = S.ttsPages[S.ttsPages.length - 1] || S.page;
  if (last >= S.n) { stopTTS(); toast('Finished reading the book'); return; }
  if (S.mode === 'scroll') goto(last + 1); else flip(1);
}
function ttsStep(d) {
  if (!S.tts) return;
  const i = S.ttsIdx + d;
  S.ttsPaused = false; setTTSIcon();
  if (i < 0) { if (S.mode === 'scroll') goto((S.ttsPages[0] || S.page) - 1); else flip(-1); return; }
  if (i >= S.ttsUnits.length) { ttsAdvance(); return; }
  ttsStartAt(i);
}
/* ---- sleep timer & quick speed ---- */
const SLEEP_OPTS = [0, 15, 30, 60]; let sleepI = 0, sleepT = null;
function cycleSleep() {
  sleepI = (sleepI + 1) % SLEEP_OPTS.length; clearTimeout(sleepT);
  const m = SLEEP_OPTS[sleepI];
  if (m) sleepT = setTimeout(() => { if (S.tts) { stopTTS(); toast('Sleep timer — reading stopped'); } sleepI = 0; updateTTSChips(); }, m * 60000);
  updateTTSChips(); toast(m ? `Sleep timer: ${m} min` : 'Sleep timer off');
}
const RATES = [0.8, 1, 1.2, 1.5, 1.8];
function cycleRate() {
  const i = RATES.findIndex(r => Math.abs(r - settings.ttsRate) < 0.05);
  settings.ttsRate = RATES[(i + 1) % RATES.length]; saveSettings();
  const r = $('#setRate'); if (r) { r.value = settings.ttsRate; updateRangeFill(r); $('#rateVal').textContent = settings.ttsRate.toFixed(1) + '×'; }
  updateTTSChips(); restartTTSSoon();
}
function updateTTSChips() {
  $('#ttsRateChip').textContent = (+settings.ttsRate).toFixed(1).replace(/\.0$/, '') + '×';
  $('#ttsSleepChip').textContent = SLEEP_OPTS[sleepI] ? SLEEP_OPTS[sleepI] + 'm' : 'Sleep';
  $('#ttsSleepChip').classList.toggle('on', !!SLEEP_OPTS[sleepI]);
}
function setTTSIcon() { $('#ttsPlay use').setAttribute('href', S.ttsPaused ? '#i-play' : '#i-pause'); }
function pauseTTS() { S.ttsPaused = true; S.ttsGen++; clearTimeout(S.ttsEst); cancelSpeech(); setTTSIcon(); }
function resumeTTS() {
  S.ttsPaused = false; setTTSIcon(); unlockAudio();
  if (S.ttsUnits.length && S.ttsKey === visiblePages().filter(Boolean).join()) ttsStartAt(S.ttsIdx); else speakCurrent();
}
const restartTTSSoon = debounce(() => { if (S.tts && !S.ttsPaused && S.ttsUnits.length) ttsStartAt(S.ttsIdx); }, 350);
function setTTSUI(on) { $('#btnTTS').classList.toggle('active', on); $('#ttsBar').hidden = !on; setTTSIcon(); updateTTSChips(); }
function toggleTTS() {
  if (!('speechSynthesis' in window) && !natOn()) { toast('Read‑aloud isn’t supported in this browser'); return; }
  if (S.tts) { stopTTS(); toast('Read‑aloud stopped'); return; }
  S.tts = true; S.ttsPaused = false; S.ttsKey = ''; setTTSUI(true); unlockAudio();
  toast('Reading aloud — press R to stop');
  speakCurrent();
}
function stopTTS() {
  S.tts = false; S.ttsPaused = false; S.ttsGen++; clearTimeout(S.ttsEst); clearTimeout(S.ttsT);
  S.ttsSent = S.ttsWord = null; S.ttsUnits = []; S.ttsKey = '';
  if ('speechSynthesis' in window) cancelSpeech();
  setTTSUI(false); $$('.tts-layer').forEach(n => n.remove());
}

/* =========================================================
   Auto page-turn, focus, fullscreen
   ========================================================= */
function toggleAuto() {
  if (S.autoTimer) { stopAuto(); toast('Auto page‑turn off'); return; }
  S.autoTimer = setInterval(() => {
    const vis = visiblePages().filter(Boolean);
    if (vis[vis.length - 1] >= S.n) { stopAuto(); return; }
    flip(1);
  }, settings.autoSec * 1000);
  $('#btnAuto').classList.add('active');
  toast(`Auto page‑turn every ${settings.autoSec}s`);
}
function stopAuto() { clearInterval(S.autoTimer); S.autoTimer = null; $('#btnAuto').classList.remove('active'); }

/* ---------- keep the screen awake while reading (Screen Wake Lock API) ----------
   Needs https:// or localhost. Where unsupported (older Safari) it silently does nothing. */
let wakeLock = null, wakeBusy = false;
async function updateWake() {
  if (wakeBusy || !('wakeLock' in navigator)) return;
  wakeBusy = true;
  try {
    const want = settings.keepAwake && S.pdf && el.reader.classList.contains('active') && document.visibilityState === 'visible';
    if (want && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!want && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { wakeLock = null; /* denied (battery saver, etc.) */ }
  wakeBusy = false;
}
document.addEventListener('visibilitychange', updateWake); // the lock is dropped when the tab is hidden → take it again

/* ---------- auto-hiding toolbars ----------
   Toolbars, the floating read-aloud bar and the ✕ button fade out after `hideSec` seconds
   without activity. Mouse movement, a tap on the page, or Tab brings them back. They stay
   put while a panel / dialog / menu is open, while the pointer is over them, or while typing. */
const uiState = { last: Date.now(), hover: 0, drag: false, x: -1, y: -1 };
const chromeOff = () => el.reader.classList.contains('chrome-off');
const hideDelay = () => (settings.hideSec || 5) * 1000;
function chromePinned() {
  const r = el.reader, focus = r.classList.contains('focus');
  if (!S.pdf || !r.classList.contains('active')) return true;
  if (!settings.autoHide && !focus) return true;
  if (!focus && (r.classList.contains('sidebar-open') || r.classList.contains('panel-open'))) return true;
  if (anyModalOpen() || !$('#moreMenu').hidden) return true;
  if (uiState.hover > 0 || uiState.drag) return true;
  const a = document.activeElement;
  return !!(a && a.matches && a.matches('.topbar input, .bottombar input'));
}
function showChrome() { uiState.last = Date.now(); el.reader.classList.remove('chrome-off'); }
function hideChrome() {
  if (chromePinned()) return;
  const a = document.activeElement;
  if (a && a.closest && a.closest('.topbar, .bottombar, .tts-bar, .close-btn')) a.blur();
  el.reader.classList.add('chrome-off');
}
setInterval(() => {
  if (!el.reader.classList.contains('active')) return;
  if (chromePinned()) { uiState.last = Date.now(); return; }
  if (!chromeOff() && Date.now() - uiState.last >= hideDelay()) hideChrome();
}, 300);

$$('.topbar, .bottombar, .tts-bar, .close-btn').forEach(n => {
  n.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse') uiState.hover++; });
  n.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') { uiState.hover = Math.max(0, uiState.hover - 1); uiState.last = Date.now(); } });
});
$('#bottombar').addEventListener('pointerdown', () => { uiState.drag = true; });
['pointerup', 'pointercancel'].forEach(t => window.addEventListener(t, () => { if (uiState.drag) { uiState.drag = false; uiState.last = Date.now(); } }));
document.addEventListener('pointermove', e => {
  if (e.pointerType === 'touch' || !el.reader.classList.contains('active')) return;
  if (Math.abs(e.clientX - uiState.x) + Math.abs(e.clientY - uiState.y) < 5) return; // ignore synthetic / jittery moves
  uiState.x = e.clientX; uiState.y = e.clientY; showChrome();
}, { passive: true });
document.addEventListener('pointerdown', e => { if (e.pointerType === 'mouse' && el.reader.classList.contains('active')) showChrome(); else uiState.last = Date.now(); }, { passive: true });

// touch: a single tap on the page toggles the toolbars (double-tap still zooms)
let tapT = 0;
el.stage.addEventListener('click', e => {
  if (e.pointerType === 'mouse' || !S.pdf) return;
  if (S.pen || e.target.closest('.nav-zone, .tts-bar, .note-badge, .ann-layer i, .ann-pop, .ocr-chip, .pen-bar')) return;
  clearTimeout(tapT);
  tapT = setTimeout(() => { if (chromeOff()) showChrome(); else hideChrome(); }, 260);
});

function toggleFocus() {
  const on = el.reader.classList.toggle('focus');
  $('#btnFocus').classList.toggle('active', on);
  toast(on ? 'Focus mode — move the mouse to show the toolbars' : 'Focus mode off');
  showChrome();
  if (on) uiState.last = Date.now() - Math.max(0, hideDelay() - 1200); // hide in ~1 s
}

function toggleFullscreen() {
  if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => toast('Fullscreen not available'));
  else document.exitFullscreen();
}
document.addEventListener('fullscreenchange', () => $('#btnFull').classList.toggle('active', !!document.fullscreenElement));

/* =========================================================
   Sidebar & panel
   ========================================================= */
function toggleSidebar(force) {
  const on = el.reader.classList.toggle('sidebar-open', force);
  store.set('sidebar', on);
  $('#btnSidebar').classList.toggle('active', on);
  showChrome();
  if (on) setTimeout(kickThumbs, 320);
}
function openPanel(view, forceOpen) {
  const open = el.reader.classList.contains('panel-open');
  if (open && el.panel.dataset.view === view && !forceOpen) { closePanel(); return; }
  el.panel.dataset.view = view;
  el.reader.classList.add('panel-open'); showChrome();
  $('#btnSearch').classList.toggle('active', view === 'search');
  $('#btnNotes').classList.toggle('active', view === 'notes');
  if (view === 'search') setTimeout(() => { $('#searchInput').focus(); $('#searchInput').select(); }, 60);
  if (view === 'notes') { syncNote(); setTimeout(() => $('#noteText').focus(), 60); }
}
function closePanel() {
  el.reader.classList.remove('panel-open');
  $('#btnSearch').classList.remove('active'); $('#btnNotes').classList.remove('active');
}
$$('[data-panel-close]').forEach(b => b.onclick = closePanel);
$('#sideTabs').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  $$('#sideTabs button').forEach(x => x.classList.toggle('active', x === b));
  $$('.tab-panel').forEach(p => p.classList.toggle('active', p.id === b.dataset.tab));
  if (b.dataset.tab === 'panelThumbs') setTimeout(kickThumbs, 30);
});

/* =========================================================
   Download / print / share
   ========================================================= */
function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
/* =========================================================
   Download the natural-voice audio as one MP3 file
   Menu → "Download audio (MP3)". Asks for a page range (default: the page(s) on screen),
   fetches every sentence from /api/tts (already MP3) a few at a time, and joins them.
   ========================================================= */
let mp3Job = null;
const mp3Msg = m => { toast(m); clearTimeout(toastT); };            // progress message that stays until replaced
function mp3Parse(str, n, dflt) {                                    // "5", "5-8", "3,5-6" → sorted page list
  const out = new Set();
  for (const part of String(str || '').split(/[,;\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d+)(?:\s*[-–to]+\s*(\d+))?$/); if (!m) return null;
    let a = +m[1], b = m[2] ? +m[2] : a; if (a > b) [a, b] = [b, a];
    if (a < 1 || b > n) return null;
    for (let i = a; i <= b; i++) out.add(i);
  }
  return out.size ? [...out].sort((x, y) => x - y) : dflt;
}
function mp3StripId3(b) {                                            // drop a leading ID3v2 tag so joined pieces play cleanly
  if (b.length > 10 && b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) {
    const size = ((b[6] & 127) << 21) | ((b[7] & 127) << 14) | ((b[8] & 127) << 7) | (b[9] & 127);
    return b.subarray(10 + size);
  }
  return b;
}
async function mp3Piece(text, voice, rate, signal) {
  const hdr = {}; const key = store.get('cloudKey', ''); if (key) hdr['x-access-key'] = key;
  for (let tries = 0; ; tries++) {
    try {
      const r = await fetch(`/api/tts?v=${voice}&r=${rate}&t=${encodeURIComponent(text)}`, { headers: hdr, signal });
      if (!r.ok) { let d = ''; try { d = (await r.json()).detail; } catch { } throw new Error(d || ('voice service answered ' + r.status)); }
      return new Uint8Array(await r.arrayBuffer());
    } catch (e) { if (signal.aborted || tries >= 2) throw e; await new Promise(res => setTimeout(res, 600 * (tries + 1))); }
  }
}
async function downloadAudioMp3() {
  if (mp3Job) { if (confirm('Audio is being prepared. Cancel it?')) mp3Job.abort(); return; }
  if (!S.pdf) { toast('Open a book first'); return; }
  if (location.protocol === 'file:') { toast('Audio download needs the deployed site (natural voice)'); return; }
  const cur = visiblePages().filter(Boolean), dflt = cur.length ? cur : [S.page];
  const def = dflt.length > 1 ? dflt[0] + '-' + dflt[dflt.length - 1] : String(dflt[0]);
  const ans = prompt(`Download MP3 audio of which pages?\nExamples: 5 · 5-8 · 1-${S.n} (whole book)`, def);
  if (ans === null) return;
  const pages = mp3Parse(ans, S.n, dflt);
  if (!pages) { toast('Please enter pages like 5 or 5-8 (1–' + S.n + ')'); return; }

  const job = new AbortController(); mp3Job = job;
  try {
    mp3Msg('Reading the text…');
    const units = [];
    for (const p of pages) {
      S.pgs[p] = S.pgs[p] || await S.pdf.getPage(p);
      const t = await pageText(p);
      units.push(...sentenceUnits(p, t.text));
      if (job.signal.aborted) throw new Error('cancelled');
    }
    const jobs = units.map(u => ({ u, voice: natVoiceFor(u.text) })).filter(x => x.voice);
    const skipped = units.length - jobs.length;
    if (!jobs.length) { toast(units.length ? 'No natural-voice text on these pages' : 'These pages have no readable text (try OCR first)'); return; }
    if (jobs.length > 400 && !confirm(`This is about ${jobs.length} sentences and may take several minutes. Continue?`)) return;

    const rate = Math.round((settings.ttsRate - 1) * 100), parts = new Array(jobs.length);
    let next = 0, done = 0;
    const worker = async () => {
      while (next < jobs.length && !job.signal.aborted) {
        const i = next++, { u, voice } = jobs[i];
        parts[i] = await mp3Piece(window.BN ? BN.speech(u.text) : u.text, voice, rate, job.signal);
        mp3Msg(`Preparing audio… ${++done} / ${jobs.length} sentences`);
      }
    };
    mp3Msg(`Preparing audio… 0 / ${jobs.length} sentences`);
    await Promise.all([worker(), worker(), worker()]);
    if (job.signal.aborted) throw new Error('cancelled');

    const clean = parts.map((b, i) => i ? mp3StripId3(b) : b);
    const name = ((S.title || 'audio').replace(/\.(pdf|txt)$/i, '').replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'audio')
      + ' — ' + (pages.length === 1 ? 'page ' + pages[0] : pages.length === S.n ? 'full book' : 'pages ' + pages[0] + '-' + pages[pages.length - 1]) + '.mp3';
    downloadBlob(new Blob(clean, { type: 'audio/mpeg' }), name);
    toast('MP3 downloaded' + (skipped ? ` (${skipped} part${skipped > 1 ? 's' : ''} in other scripts skipped)` : ''));
  } catch (e) {
    if (job.signal.aborted || (e && e.message === 'cancelled')) toast('Audio download cancelled');
    else toast('Could not make the audio: ' + String(e && e.message || e).slice(0, 120));
  } finally { mp3Job = null; }
}

function menuAction(act) {
  $('#moreMenu').hidden = true;
  if (act === 'mp3') downloadAudioMp3();
  if (act === 'download' && S.bytes) downloadBlob(new Blob([S.bytes], { type: S.isText ? 'text/plain;charset=utf-8' : 'application/pdf' }), (S.title || 'document') + (S.isText ? '.txt' : '.pdf'));
  if (act === 'print' && S.bytes) {
    const url = URL.createObjectURL(new Blob([S.bytes], { type: S.isText ? 'text/plain;charset=utf-8' : 'application/pdf' }));
    if (!window.open(url, '_blank')) toast('Allow pop‑ups to open the original');
  }
  if (act === 'share') {
    let link;
    if (S.source && S.source.type === 'drive') link = `${baseUrl()}?drive=${driveParam(S.source)}&page=${visiblePages().filter(Boolean)[0] || S.page}`;
    else if (S.source && S.source.type === 'url') link = S.source.link;
    if (!link) { toast('Local files can’t be shared by link'); return; }
    navigator.clipboard.writeText(link).then(() => toast('Link copied — opens at this page'), () => prompt('Copy this link:', link));
  }
  if (act === 'jump') openJump();
  hook('ocrMenu annMenu cloudMenu bnMenu', act);
  if (act === 'notes') openPanel('notes', true);
  if (act === 'keys') openModal('keysModal');
  if (act === 'settings') openModal('settingsModal');
}
$('#moreMenu').addEventListener('click', e => {
  const b = e.target.closest('[data-act]'); if (b) menuAction(b.dataset.act);
  const c = e.target.closest('[data-click]');            // menu entries that simply press a toolbar button (used on small screens)
  if (c) { $('#moreMenu').hidden = true; const t = document.querySelector(c.dataset.click); if (t) t.click(); }
});
$('#btnMore').addEventListener('click', e => { e.stopPropagation(); $('#moreMenu').hidden = !$('#moreMenu').hidden; });

/* =========================================================
   Recent books (library)
   ========================================================= */
async function saveRecent() {
  let thumb = '';
  try {
    const c = await renderPage(1, 170, 1e6, { useCache: false });
    thumb = c.toDataURL('image/jpeg', 0.72);
  } catch { }
  const rec = store.get('recent', []).filter(r => r.key !== S.key);
  rec.unshift({ key: S.key, title: S.title, source: S.source, page: S.page, n: S.n, thumb, t: Date.now() });
  store.set('recent', rec.slice(0, 10));
}
function renderRecent() {
  const rec = store.get('recent', []);
  $('#recentWrap').hidden = !rec.length;
  $('#recentGrid').innerHTML = rec.map((r, i) => `
    <div class="rcard" tabindex="0" data-i="${i}" title="${esc(r.title)}">
      <div class="cover">${r.thumb ? `<img src="${r.thumb}" alt="">` : '<svg class="ic"><use href="#i-file"/></svg>'}</div>
      <span class="chip-src">${r.source.type === 'drive' ? 'DRIVE' : r.source.type === 'local' ? 'LOCAL' : r.source.type === 'cloud' ? 'CLOUD' : 'WEB'}</span>
      <button class="icon-btn sm rdel" data-del="${i}" title="Remove"><svg class="ic"><use href="#i-x"/></svg></button>
      <h4>${esc(r.title)}</h4>
      <small>Page ${r.page} of ${r.n} · ${relTime(r.t)}</small>
      <div class="rbar"><i style="width:${Math.round(r.page / r.n * 100)}%"></i></div>
    </div>`).join('');
}
function openRecent(r) {
  if (r.source.type === 'drive') loadFromInput(r.source.link || r.source.id, r.page);
  else if (r.source.type === 'url') loadFromInput(r.source.link, r.page);
  else if (r.source.type === 'cloud' && typeof cloudOpen === 'function') cloudOpen(r.source.id, r.page).then(ok => { if (!ok) $('#fileInput').click(); });
  else if (typeof cloudFind === 'function' && r.source.type === 'local' && cloudFind(r.source.name, r.source.size)) cloudOpen(cloudFind(r.source.name, r.source.size).id, r.page);   // picked on another device, but synced to the shelf
  else { toast(`Choose “${r.source.name}” again to continue`); $('#fileInput').click(); }
}
$('#recentGrid').addEventListener('click', e => {
  const rec = store.get('recent', []);
  const del = e.target.closest('[data-del]');
  if (del) { e.stopPropagation(); rec.splice(+del.dataset.del, 1); store.set('recent', rec); renderRecent(); return; }
  const card = e.target.closest('.rcard'); if (card) openRecent(rec[+card.dataset.i]);
});
$('#recentGrid').addEventListener('keydown', e => {
  if (e.key !== 'Enter') return;
  const card = e.target.closest('.rcard'); if (card) openRecent(store.get('recent', [])[+card.dataset.i]);
});
$('#clearRecent').onclick = () => { store.set('recent', []); renderRecent(); };

/* =========================================================
   Settings modal
   ========================================================= */
function initSettingsUI() {
  $$('#themeSeg button').forEach(b => { b.onclick = () => { settings.theme = b.dataset.theme; saveSettings(); applyTheme(); syncThemeSeg(); }; });
  syncThemeSeg();
  $('#setApiKey').value = settings.apiKey;
  $('#setSound').checked = settings.sound;
  $('#setCover').checked = settings.cover;
  $('#setHideOn').checked = settings.autoHide;
  $('#setAwake').checked = settings.keepAwake;
  $('#setAwake').addEventListener('change', e => { settings.keepAwake = e.target.checked; saveSettings(); updateWake(); toast(settings.keepAwake ? 'Screen stays awake while reading' : 'Screen may sleep normally'); });
  const bindRange = (id, key, labelId, fmt, after) => {
    const r = $(id); r.value = settings[key]; updateRangeFill(r); $(labelId).textContent = fmt(settings[key]);
    r.addEventListener('input', () => {
      settings[key] = +r.value; updateRangeFill(r); $(labelId).textContent = fmt(settings[key]);
      saveSettings(); after && after();
    });
  };
  bindRange('#setBright', 'brightness', '#brightVal', v => v + '%', applyPageLook);
  bindRange('#setSpeed', 'flipMs', '#speedVal', v => v + ' ms', applyPageLook);
  bindRange('#setHide', 'hideSec', '#hideVal', v => v + ' s', showChrome);
  bindRange('#setAuto', 'autoSec', '#autoVal', v => v + ' s', () => { if (S.autoTimer) { stopAuto(); toggleAuto(); } });
  bindRange('#setRate', 'ttsRate', '#rateVal', v => (+v).toFixed(1) + '×', restartTTSSoon);
  bindRange('#setPitch', 'ttsPitch', '#pitchVal', v => (+v).toFixed(1), restartTTSSoon);
  $$('#toneSeg button').forEach(b => {
    b.classList.toggle('active', b.dataset.tone === settings.tone);
    b.onclick = () => {
      settings.tone = b.dataset.tone; saveSettings(); applyPageLook();
      $$('#toneSeg button').forEach(x => x.classList.toggle('active', x === b));
    };
  });
  $('#setApiKey').addEventListener('change', e => { settings.apiKey = e.target.value.trim(); saveSettings(); toast(settings.apiKey ? 'API key saved' : 'API key removed'); });
  $('#setHideOn').addEventListener('change', e => { settings.autoHide = e.target.checked; saveSettings(); showChrome(); toast(settings.autoHide ? `Toolbars hide after ${settings.hideSec} s` : 'Toolbars always visible'); });
  $('#setSound').addEventListener('change', e => { settings.sound = e.target.checked; saveSettings(); if (settings.sound) playFlipSound(); });
  $('#setCover').addEventListener('change', e => { settings.cover = e.target.checked; saveSettings(); if (S.pdf && S.mode === 'spread') showCurrent(); });
  $('#clearAll').onclick = () => {
    if (!confirm('Delete all recent books, reading positions, bookmarks and notes?')) return;
    Object.keys(localStorage).filter(k => k.startsWith('bnr:') && k !== 'bnr:settings').forEach(k => localStorage.removeItem(k));
    S.bookmarks = []; S.notes = {}; S.hls = {}; S.ocr = {}; S.textCache.clear(); renderMarks(); renderNotesList(); renderRecent();
    hook('ocrCleared annCleared');
    toast('Saved data cleared');
  };
  // voices
  $('#setVoice').addEventListener('change', e => { settings.voiceURI = e.target.value; saveSettings(); restartTTSSoon(); });
  $('#setLang').addEventListener('change', e => { settings.ttsLang = e.target.value; refreshVoiceUI(true); restartTTSSoon(); });
  $('#genderSeg').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    settings.ttsGender = b.dataset.g; refreshVoiceUI(true); restartTTSSoon();
  });
  $('#voicePreview').onclick = previewVoice;
  $('#setNat').innerHTML = NAT_VOICES.map(v => `<option value="${v[0]}" ${v[0] === settings.natVoice ? 'selected' : ''}>${v[1]}</option>`).join('');
  $('#setNat').onchange = e => { settings.natVoice = e.target.value; saveSettings(); restartTTSSoon(); previewVoice(); };
  $('#setNatAr').innerHTML = NAT_VOICES_AR.map(v => `<option value="${v[0]}" ${v[0] === settings.natVoiceAr ? 'selected' : ''}>${v[1]}</option>`).join('');
  $('#setNatAr').onchange = e => { settings.natVoiceAr = e.target.value; saveSettings(); restartTTSSoon(); previewVoice('ar'); };
  $$('#engineSeg button').forEach(b => {
    b.classList.toggle('active', b.dataset.e === (settings.ttsEngine || 'natural'));
    b.onclick = () => { settings.ttsEngine = b.dataset.e; natDown.until = 0; saveSettings(); $$('#engineSeg button').forEach(x => x.classList.toggle('active', x === b)); $('#natRow').hidden = b.dataset.e === 'device'; restartTTSSoon(); };
  });
  $('#natRow').hidden = $('#natRowAr').hidden = settings.ttsEngine === 'device';
  $('#setTtsAuto').checked = settings.ttsAuto !== false;
  $('#setLegacy').value = settings.legacyMode || 'convert';
  $('#setLegacy').addEventListener('change', e => { settings.legacyMode = e.target.value; saveSettings(); S.textCache.clear(); if (S.tts && !S.ttsPaused) speakCurrent(); });
  $('#setTtsAuto').addEventListener('change', e => { settings.ttsAuto = e.target.checked; saveSettings(); restartTTSSoon(); });
  $('#ttsRateChip').onclick = cycleRate; $('#ttsSleepChip').onclick = cycleSleep;
  refreshVoiceUI(false);
  if ('speechSynthesis' in window) {
    speechSynthesis.onvoiceschanged = () => refreshVoiceUI(false);
    let tries = 0; const poll = setInterval(() => { refreshVoiceUI(false); if (speechSynthesis.getVoices().length || ++tries > 10) clearInterval(poll); }, 400);
  }
  // highlight + leather
  $$('[data-hl]').forEach(b => b.onclick = () => setHlMode(b.dataset.hl));
  setHlMode(settings.hlMode);
  const swatches = (sel, key) => $$(sel + ' button').forEach(b => {
    b.classList.toggle('active', b.dataset.c === settings[key]);
    b.onclick = () => { settings[key] = b.dataset.c; saveSettings(); applyPageLook(); $$(sel + ' button').forEach(x => x.classList.toggle('active', x === b)); };
  });
  swatches('#hlColors', 'hlColor'); swatches('#leatherColors', 'leatherColor');
  $('#setLeather').checked = settings.leather;
  $('#setLeather').addEventListener('change', e => { settings.leather = e.target.checked; saveSettings(); applyPageLook(); });
}

/* =========================================================
   Event wiring
   ========================================================= */
// landing
$('#linkForm').addEventListener('submit', e => { e.preventDefault(); loadFromInput($('#linkInput').value); });
$('#fileInput').addEventListener('change', e => { openLocal(e.target.files[0]); e.target.value = ''; });
$('#landSettings').onclick = () => openModal('settingsModal');
$('#hintSettings').onclick = e => { e.preventDefault(); openModal('settingsModal'); setTimeout(() => $('#setApiKey').focus(), 50); };
$('#landTheme').onclick = cycleTheme;
const dz = $('#dropZone');
['dragenter', 'dragover'].forEach(t => document.addEventListener(t, e => {
  e.preventDefault(); // always, otherwise the browser navigates away to a dropped file
  if (el.landing.classList.contains('active')) dz.classList.add('over');
}));
['dragleave', 'drop'].forEach(t => document.addEventListener(t, e => { if (t === 'dragleave' && e.relatedTarget) return; dz.classList.remove('over'); }));
document.addEventListener('drop', e => {
  e.preventDefault();
  const f = e.dataTransfer && e.dataTransfer.files[0];
  if (f) openLocal(f);
  else { const txt = e.dataTransfer && e.dataTransfer.getData('text'); if (txt) { $('#linkInput').value = txt; loadFromInput(txt); } }
});

// reader top bar
$('#btnClose').onclick = goHome;
$('#btnJump').onclick = openJump;
$('#btnSidebar').onclick = () => toggleSidebar();
$('#modeSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (b && b.dataset.mode !== S.mode) applyMode(b.dataset.mode); });
$('#btnSearch').onclick = () => openPanel('search');
$('#btnNotes').onclick = () => openPanel('notes');
$('#btnBookmark').onclick = toggleBookmark;
$('#btnTTS').onclick = toggleTTS;
$('#ttsPlay').onclick = () => S.ttsPaused ? resumeTTS() : pauseTTS();
$('#ttsPrev').onclick = () => ttsStep(-1);
$('#ttsNext').onclick = () => ttsStep(1);
$('#ttsStop').onclick = toggleTTS;
$('#ttsVoice').onclick = () => openModal('settingsModal');
$('#btnAuto').onclick = toggleAuto;
$('#btnTheme').onclick = cycleTheme;
$('#btnFocus').onclick = toggleFocus;
$('#btnFull').onclick = toggleFullscreen;

// bottom bar
$('#btnPrev').onclick = () => flip(-1);
$('#btnNext').onclick = () => flip(1);
$('#btnFirst').onclick = () => goto(1);
$('#btnLast').onclick = () => goto(S.n);
$('#zonePrev').onclick = () => flip(-1);
$('#zoneNext').onclick = () => flip(1);
$('#btnZoomIn').onclick = () => setZoom(S.zoom + 0.15);
$('#btnZoomOut').onclick = () => setZoom(S.zoom - 0.15);
$('#btnFit').onclick = () => setZoom(1);
$('#zoomLabel').onclick = () => setZoom(1);
el.pageInput.addEventListener('focus', () => el.pageInput.select());
el.pageInput.addEventListener('keydown', e => {
  if (e.key === 'Enter') { const n = parseInt(el.pageInput.value, 10); if (n) goto(n); el.pageInput.blur(); }
});
el.pageInput.addEventListener('blur', () => afterPageChange());

const scrubTip = $('#scrubTip');
el.scrubber.addEventListener('input', () => {
  const r = el.scrubber, v = +r.value;
  const pct = (v - r.min) / Math.max(1, r.max - r.min);
  scrubTip.textContent = `Page ${v} of ${S.n}`;
  scrubTip.style.left = `calc(${pct * 100}% + ${(0.5 - pct) * 18}px)`;
  scrubTip.classList.add('show');
  updateRangeFill(r);
});
el.scrubber.addEventListener('change', () => { scrubTip.classList.remove('show'); goto(+el.scrubber.value); });
el.scrubber.addEventListener('pointerup', () => scrubTip.classList.remove('show'));

// stage gestures
el.stage.addEventListener('wheel', e => {
  if (!S.pdf) return;
  if (e.ctrlKey || e.metaKey) { e.preventDefault(); setZoom(S.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1)); return; }
  if (S.mode === 'scroll') return;
  if (el.bookWrap.scrollHeight > el.bookWrap.clientHeight + 2 || el.bookWrap.scrollWidth > el.bookWrap.clientWidth + 2) return;
  e.preventDefault();
  const now = Date.now(), d = Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
  if (now - S.lastWheel < 450 || Math.abs(d) < 8) return;
  S.lastWheel = now;
  flip(d > 0 ? 1 : -1);
}, { passive: false });

let swipe = null;
el.bookWrap.addEventListener('pointerdown', e => { if (e.pointerType === 'mouse' && e.button !== 0) return; swipe = { x: e.clientX, y: e.clientY, t: Date.now() }; });
el.bookWrap.addEventListener('pointerup', e => {
  if (!swipe) return;
  const dx = e.clientX - swipe.x, dy = e.clientY - swipe.y, dt = Date.now() - swipe.t;
  swipe = null;
  if (S.zoom > 1.01) return;
  if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5 && dt < 800) flip(dx < 0 ? 1 : -1);
});
// double-click / double-tap anywhere on the page area brings the toolbars back (zoom: buttons, +/-, Ctrl+scroll)
el.stage.addEventListener('dblclick', e => {
  if (!S.pdf || e.target.closest('.tts-bar')) return;
  clearTimeout(tapT); showChrome();
  window.getSelection && window.getSelection().removeAllRanges();
});

new ResizeObserver(debounce(() => {
  if (!el.reader.classList.contains('active')) return;
  const auto = S.flipping ? null : autoWants();
  if (auto) applyMode(auto, true); else relayout();
}, 140)).observe(el.stage);

// keyboard
document.addEventListener('keydown', e => {
  const t = e.target, typing = t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable;
  if (e.key === 'Tab') showChrome();
  if (e.key === 'Escape') {
    if (closeTopModal()) return;
    if (!$('#moreMenu').hidden) { $('#moreMenu').hidden = true; return; }
    if (typing) { t.blur(); return; }
    if (typeof annEsc === 'function' && annEsc()) return;
    if (el.reader.classList.contains('panel-open')) { closePanel(); return; }
    if (el.reader.classList.contains('focus')) { toggleFocus(); return; }
    return;
  }
  if (!el.reader.classList.contains('active') || !S.pdf) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); openPanel('search', true); return; }
  if (typing || anyModalOpen()) return;
  if (e.ctrlKey || e.metaKey) {
    if (e.key === '=' || e.key === '+') { e.preventDefault(); setZoom(S.zoom + 0.15); }
    else if (e.key === '-') { e.preventDefault(); setZoom(S.zoom - 0.15); }
    else if (e.key === '0') { e.preventDefault(); setZoom(1); }
    return;
  }
  if (e.altKey) return;
  const k = e.key;
  if (k === ' ' && t.tagName === 'BUTTON') t.blur(); // avoid Space both clicking a focused button and flipping
  const bookFit = S.mode !== 'scroll' && S.zoom <= 1.01;
  switch (k) {
    case 'ArrowRight': case 'PageDown': e.preventDefault(); flip(1); break;
    case 'ArrowLeft': case 'PageUp': e.preventDefault(); flip(-1); break;
    case ' ': if (S.mode !== 'scroll') { e.preventDefault(); flip(e.shiftKey ? -1 : 1); } break;
    case 'ArrowDown': if (bookFit) { e.preventDefault(); flip(1); } break;
    case 'ArrowUp': if (bookFit) { e.preventDefault(); flip(-1); } break;
    case 'Home': e.preventDefault(); goto(1); break;
    case 'End': e.preventDefault(); goto(S.n); break;
    case '+': case '=': setZoom(S.zoom + 0.15); break;
    case '-': case '_': setZoom(S.zoom - 0.15); break;
    case '0': setZoom(1); break;
    case '1': applyMode('spread'); break;
    case '2': applyMode('single'); break;
    case '3': applyMode('scroll'); break;
    case '/': e.preventDefault(); openPanel('search', true); break;
    case '?': openModal('keysModal'); break;
    default:
      switch (k.toLowerCase()) {
        case 'f': toggleFullscreen(); break;
        case 'g': e.preventDefault(); openJump(); break;
        case 'b': toggleBookmark(); break;
        case 'n': openPanel('notes'); break;
        case 't': toggleSidebar(); break;
        case 'm': cycleMode(); break;
        case 'r': toggleTTS(); break;
        case 'h': setHlMode(HL_MODES[(HL_MODES.indexOf(settings.hlMode) + 1) % 4], true); break;
        case 'l': settings.leather = !settings.leather; saveSettings(); applyPageLook(); $('#setLeather').checked = settings.leather; break;
        case 'a': toggleAuto(); break;
        case 'd': cycleTheme(); break;
        case 'z': toggleFocus(); break;
        case 'o': typeof openOcr === 'function' && openOcr(); break;
        case 'e': typeof togglePen === 'function' && togglePen(); break;
        case 'u': typeof toggleRuler === 'function' && toggleRuler(); break;
      }
  }
});

window.addEventListener('beforeunload', () => { if ('speechSynthesis' in window) cancelSpeech(); });

/* =========================================================
   Boot
   ========================================================= */
(function boot() {
  applyTheme();
  applyPageLook();
  initSettingsUI();
  renderRecent();
  if (store.get('sidebar', false)) toggleSidebar(true);
  $$('#modeSeg button').forEach(b => b.classList.toggle('active', b.dataset.mode === S.mode));
  // deep link: ?drive=FILE_ID&page=N  or  ?url=https://…pdf
  const q = new URLSearchParams(location.search);
  const page = parseInt(q.get('page'), 10) || undefined;
  if (q.get('drive')) loadFromInput(q.get('drive'), page);
  else if (q.get('url')) loadFromInput(q.get('url'), page);
})();
