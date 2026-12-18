/* =========================================================
   Bangla Reader — OCR (text recognition for scanned PDFs)  ·  ocr.js
   Runs entirely in the browser with Tesseract.js (loaded on first use).
   Results are cached in IndexedDB and merged into the page text, so
   search, highlights, read-aloud and copy all work on scanned pages.
   Loaded after app.js — uses its globals (S, el, $, settings, pageText …).
   ========================================================= */
'use strict';

const TESS_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
const OCR_MIN = 20;   // pages with fewer text characters than this are treated as image-only
const OCR_LANGS = [
  ['eng+ben+ara', 'English + Bengali + Arabic (বাংলা · العربية)'], ['eng', 'English'], ['ben', 'Bengali (বাংলা)'], ['ara', 'Arabic (العربية)'],
  ['eng+ben', 'English + Bengali'], ['eng+ara', 'English + Arabic'], ['ben+ara', 'Bengali + Arabic'], ['hin', 'Hindi (हिन्दी)'],
  ['urd', 'Urdu'], ['spa', 'Spanish'], ['fra', 'French'], ['deu', 'German'], ['ita', 'Italian'],
  ['por', 'Portuguese'], ['rus', 'Russian'], ['tur', 'Turkish'], ['chi_sim', 'Chinese (Simplified)'], ['jpn', 'Japanese'], ['kor', 'Korean']
];

/* ---------- IndexedDB cache (key: <doc key>\u0001<page>) ---------- */
const OCR_SEP = '\u0001';
let idbP = null;
function idb() {
  return idbP || (idbP = new Promise((res, rej) => {
    if (!window.indexedDB) return rej(new Error('IndexedDB unavailable'));
    const r = indexedDB.open('folio', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('ocr');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
}
async function idbLoad(key) {
  const out = {};
  try {
    const db = await idb();
    await new Promise((res, rej) => {
      const q = db.transaction('ocr').objectStore('ocr').openCursor(IDBKeyRange.bound(key + OCR_SEP, key + '\u0002'));
      q.onsuccess = () => { const c = q.result; if (c) { out[+String(c.key).slice(key.length + 1)] = c.value; c.continue(); } else res(); };
      q.onerror = () => rej(q.error);
    });
  } catch { /* private mode etc. — OCR still works, just isn't remembered */ }
  return out;
}
function idbPut(key, p, v) { idb().then(db => db.transaction('ocr', 'readwrite').objectStore('ocr').put(v, key + OCR_SEP + p)).catch(() => { }); }
function idbDelDoc(key) {
  idb().then(db => {
    const q = db.transaction('ocr', 'readwrite').objectStore('ocr').openCursor(IDBKeyRange.bound(key + OCR_SEP, key + '\u0002'));
    q.onsuccess = () => { const c = q.result; if (c) { c.delete(); c.continue(); } };
  }).catch(() => { });
}
function idbClear() { idb().then(db => db.transaction('ocr', 'readwrite').objectStore('ocr').clear()).catch(() => { }); }

/* ---------- OCR result → page text (same shape pageText() returns) ---------- */
function ocrToText(o) {
  const items = [], segs = [];
  let text = '', lastLine = -1;
  for (const w0 of o.w) {
    const w = (window.BN && BN.fixUnicode) ? Object.assign({}, w0, { s: BN.fixUnicode(w0.s) }) : w0;   // NFC, danda written as "|" …
    if (items.length) text += w.l !== lastLine ? '\n' : ' ';
    lastLine = w.l;
    const it = { str: w.s, transform: [w.h, 0, 0, w.h, w.x, w.y], width: w.w };
    const s0 = text.length; text += w.s; items.push(it); segs.push({ s: s0, e: text.length, it });
  }
  return { items, text, segs, ocr: true };
}

/* ---------- engine ---------- */
let tessP = null;
function loadTesseract() {
  if (window.Tesseract) return Promise.resolve();
  return tessP || (tessP = new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = TESS_URL; s.async = true; s.onload = res;
    s.onerror = () => { tessP = null; rej(Object.assign(new Error('Could not load the OCR engine — check your connection'), { fatal: true })); };
    document.head.append(s);
  }));
}

const OCR = { q: [], running: false, gen: 0, total: 0, done: 0, skipped: 0, failed: 0, cur: 0, sub: '', idle: 0 };
let ocrWorker = null, ocrWorkerLang = '';

async function getOcrWorker() {
  const lang = settings.ocrLang || 'eng';
  if (ocrWorker && ocrWorkerLang === lang) return ocrWorker;
  if (ocrWorker) { const w = ocrWorker; ocrWorker = null; try { await w.terminate(); } catch { } }
  await loadTesseract();
  OCR.sub = 'Loading OCR engine & language data…'; ocrUI();
  ocrWorker = await Tesseract.createWorker(lang, 1, {
    logger: m => {
      if (!m || !m.status) return;
      const pct = m.progress ? ' ' + Math.round(m.progress * 100) + '%' : '';
      OCR.sub = m.status.replace(/^./, c => c.toUpperCase()) + pct; ocrUI();
    }
  });
  ocrWorkerLang = lang; OCR.sub = '';
  return ocrWorker;
}

async function renderForOcr(pdf, num) {
  const page = await pdf.getPage(num);
  const v1 = page.getViewport({ scale: 1 });
  const sc = clamp(2400 / Math.max(v1.width, v1.height), 1, 4);   // ≈ 200 dpi for a normal book page
  const vp = page.getViewport({ scale: sc });
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(vp.width); canvas.height = Math.floor(vp.height);
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  return { canvas, vp, sc };
}
function ocrLines(d) {
  if (d.lines && d.lines.length) return d.lines;
  const out = [];
  (d.blocks || []).forEach(b => (b.paragraphs || []).forEach(pg => (pg.lines || []).forEach(l => out.push(l))));
  return out;
}

async function ocrPage(p) {
  const pdf = S.pdf;
  const { canvas, vp, sc } = await renderForOcr(pdf, p);
  let worker;
  try { worker = await getOcrWorker(); } catch (e) { e.fatal = true; canvas.width = canvas.height = 0; throw e; }
  const { data } = await worker.recognize(canvas);
  canvas.width = canvas.height = 0;   // release the memory right away
  const w = [];
  ocrLines(data).forEach((ln, li) => (ln.words || []).forEach(wd => {
    const t = (wd.text || '').trim(), b = wd.bbox;
    if (!t || !b || wd.confidence < 20) return;             // drop noise
    const bh = b.y1 - b.y0, bw = b.x1 - b.x0;
    if (bh <= 0 || bw <= 0) return;
    // store in PDF units so the result doesn't depend on the render size
    const [x, y] = vp.convertToPdfPoint(b.x0, b.y1 - bh * 0.15);
    w.push({ s: t, x: +x.toFixed(2), y: +y.toFixed(2), w: +(bw / sc).toFixed(2), h: +(bh * 0.85 / sc).toFixed(2), l: li });
  }));
  return { w, lang: settings.ocrLang };
}

/* ---------- queue ---------- */
function ocrQueue(pages, { force = false, front = false } = {}) {
  if (!S.pdf) return;
  if (!OCR.running && !OCR.q.length) OCR.total = OCR.done = OCR.skipped = OCR.failed = 0;
  const queued = new Set(OCR.q.map(j => j.p));
  const jobs = [...new Set(pages)].filter(p => p >= 1 && p <= S.n && !queued.has(p) && p !== OCR.cur && (force || !S.ocr[p])).map(p => ({ p, force }));
  if (!jobs.length) return;
  OCR.q = front ? [...jobs, ...OCR.q] : [...OCR.q, ...jobs];
  OCR.total += jobs.length;
  ocrUI();
  if (!OCR.running) ocrRun();
}

async function ocrRun() {
  OCR.running = true;
  const gen = OCR.gen, key = S.key;
  clearTimeout(OCR.idle);
  try {
    while (OCR.q.length && gen === OCR.gen && S.pdf && key === S.key) {
      const { p, force } = OCR.q.shift();
      OCR.cur = p; ocrUI();
      try {
        await pageText(p);                                  // makes sure S.nat[p] is known
        if (!force && S.nat[p] >= OCR_MIN) OCR.skipped++;   // page already has real text
        else {
          const rec = await ocrPage(p);
          if (gen !== OCR.gen || key !== S.key) break;
          rec.force = force;
          S.ocr[p] = rec; S.textCache.delete(p); idbPut(key, p, rec);
          OCR.done++; afterOcr(p);
        }
      } catch (e) {
        console.warn('[Bangla Reader] OCR page', p, e);
        OCR.failed++;
        if (e && e.fatal) { OCR.q = []; OCR.total = OCR.done + OCR.skipped + OCR.failed; toast('OCR couldn’t start: ' + e.message); }
      }
      OCR.cur = 0; ocrUI();
    }
  } finally {
    OCR.running = false; OCR.cur = 0; OCR.sub = '';
    ocrUI();
    if (OCR.q.length && S.pdf) ocrRun();                   // jobs added while stopping
    else {
      if (gen === OCR.gen && OCR.done) { onOcrFinished(); }
      OCR.idle = setTimeout(() => { if (!OCR.running && ocrWorker) { ocrWorker.terminate().catch(() => { }); ocrWorker = null; } }, 90000);
    }
  }
}
function onOcrFinished() {
  if (OCR.total > 2) toast(`OCR finished — ${OCR.done} page${OCR.done > 1 ? 's' : ''} recognised`);
  const q = $('#searchInput').value.trim();
  if (q.length >= 2 && el.reader.classList.contains('panel-open')) runSearch(q);   // refresh results with the new text
}
function ocrStop() {
  OCR.gen++; OCR.q = [];
  OCR.total = OCR.done + OCR.skipped + OCR.failed + (OCR.running ? 1 : 0);
  ocrUI();
}

function afterOcr(p) {
  ocrUI();
  const vis = visiblePages();
  if (!vis.includes(p)) return;
  if (S.searchTerm) refreshHighlights();
  if (S.tts && !S.ttsPaused) speakCurrent();                // a scanned page was waiting to be read
  $('#btnOCR').classList.remove('attn');
}

/* scanned page while reading aloud: queue it and wait */
function ocrWaitFor(vis) {
  if (!settings.ocrOk) return false;
  const need = vis.filter(p => !S.ocr[p] && (S.nat[p] || 0) < OCR_MIN);
  if (!need.length) return false;
  ocrQueue(need, { front: true });
  toast('Recognising text on this page…');
  return true;
}

/* ---------- automatic OCR while reading ---------- */
const autoNear = debounce(async vis => {
  if (!S.pdf || !vis.length) return;
  const key = S.key, last = vis[vis.length - 1], need = [];
  const list = [...vis]; for (let k = 1; k <= 3; k++) if (last + k <= S.n) list.push(last + k);
  for (const p of list) {
    if (S.ocr[p]) continue;
    try { await pageText(p); } catch { continue; }
    if (key !== S.key) return;
    if (S.nat[p] < OCR_MIN) need.push(p);
  }
  const auto = settings.ocrOk && settings.ocrAuto;
  $('#btnOCR').classList.toggle('attn', !auto && need.some(p => vis.includes(p)));
  if (auto && need.length) ocrQueue(need, { front: true });
}, 400);
function ocrPageShown(vis) { autoNear(vis.filter(Boolean)); }

/* ---------- first-run detection of scanned books ---------- */
async function detectScanned() {
  if (settings.ocrOk || S.ocrHinted || !S.pdf) return;
  const key = S.key, n = S.n, idx = new Set(), k = Math.min(n, 6);
  for (let i = 0; i < k; i++) idx.add(Math.max(1, Math.round(1 + (n - 1) * i / Math.max(1, k - 1))));
  let empty = 0, tot = 0;
  for (const p of idx) {
    if (S.ocr[p]) return;
    try { await pageText(p); } catch { continue; }
    if (key !== S.key) return;
    tot++; if (S.nat[p] < OCR_MIN) empty++;
  }
  if (!tot || empty / tot < 0.6 || key !== S.key) return;
  S.ocrHinted = true;
  const opts = OCR_LANGS.map(([c, n2]) => `<option value="${c}"${c === settings.ocrLang ? ' selected' : ''}>${esc(n2)}</option>`).join('');
  const oddFont = Object.values(S.bn || {}).some(b => b && b.junk);
  openDialog(oddFont ? 'Bangla text can’t be read directly' : 'This looks like a scanned book', `
    <p>${oddFont ? 'These pages use an old Bangla font (or have no real text), so their text can’t be spoken correctly.' : 'Its pages are pictures, so search, copy and read‑aloud can’t see the text yet.'}</p>
    <p style="margin-top:8px">Bangla Reader can recognise the text <b>on your device</b> — nothing is uploaded. The first run downloads the OCR engine and language data (about 10&nbsp;MB per language, once).</p>
    <div class="set-row" style="border:0;padding-bottom:0"><label><b>Book language</b></label><select id="dlgOcrLang" class="text-input select">${opts}</select></div>`,
    [{ label: 'Not now' },
     { label: 'Recognise this book', primary: true, action: () => { settings.ocrLang = $('#dlgOcrLang').value; settings.ocrOk = true; saveSettings(); ocrAllFromHere(); } }]);
}
function ocrAllFromHere(force) {
  const cur = visiblePages().filter(Boolean)[0] || S.page, order = [];
  for (let i = cur; i <= S.n; i++) order.push(i);
  for (let i = 1; i < cur; i++) order.push(i);
  ocrQueue(order, { force: !!force });
  toast('Recognising text — you can keep reading');
}

/* ---------- export all text ---------- */
async function exportText() {
  if (!S.pdf) return;
  toast('Collecting text…');
  const key = S.key; let out = `${S.title}\n\n`;
  for (let i = 1; i <= S.n; i++) {
    if (key !== S.key) return;
    try { out += `── Page ${i} ──\n${(await pageText(i)).text.trim()}\n\n`; } catch { }
    if (i % 10 === 0) await sleep(0);
  }
  downloadBlob(new Blob([out], { type: 'text/plain' }), `${S.title} — text.txt`);
}

/* ---------- UI ---------- */
function ocrUI() {
  const busy = OCR.running || OCR.q.length > 0;
  const doneN = OCR.done + OCR.skipped + OCR.failed;
  const chip = $('#ocrChip');
  if (chip) {
    chip.hidden = !busy;
    if (busy) $('#ocrChipText').textContent = OCR.total > 1 ? `OCR ${Math.min(doneN + 1, OCR.total)}/${OCR.total}` : 'OCR…';
  }
  const m = $('#ocrModal'); if (!m || m.hidden) return;
  const have = S.pdf ? Object.keys(S.ocr).length : 0;
  let status;
  if (busy) status = `Recognising page ${OCR.cur || '…'} · ${doneN} of ${OCR.total} done${OCR.sub ? ' — ' + OCR.sub : ''}`;
  else if (OCR.total) status = `Finished: ${OCR.done} page${OCR.done === 1 ? '' : 's'} recognised${OCR.skipped ? `, ${OCR.skipped} already had text` : ''}${OCR.failed ? `, ${OCR.failed} failed` : ''}.`;
  else status = S.pdf ? `${have} of ${S.n} pages have recognised text.` : '';
  $('#ocrStatus').textContent = status;
  $('#ocrBar').style.width = (busy || OCR.total ? (OCR.total ? doneN / OCR.total : 0) : (S.n ? have / S.n : 0)) * 100 + '%';
  $('#ocrStop').disabled = !busy;
}
function openOcr() {
  if (!S.pdf) return;
  $('#ocrLang').value = settings.ocrLang; $('#ocrAuto').checked = !!settings.ocrAuto;
  openModal('ocrModal'); ocrUI();
}

function initOcrUI() {
  $('#ocrLang').innerHTML = OCR_LANGS.map(([c, n]) => `<option value="${c}">${esc(n)}</option>`).join('');
  $('#ocrLang').onchange = e => { settings.ocrLang = e.target.value; saveSettings(); };
  $('#ocrAuto').onchange = e => { settings.ocrAuto = e.target.checked; saveSettings(); if (settings.ocrAuto && settings.ocrOk) autoNear(visiblePages().filter(Boolean)); };
  $('#ocrPage').onclick = () => { settings.ocrOk = true; saveSettings(); ocrQueue(visiblePages().filter(Boolean), { force: $('#ocrForce').checked, front: true }); };
  $('#ocrAll').onclick = () => { settings.ocrOk = true; saveSettings(); ocrAllFromHere($('#ocrForce').checked); };
  $('#ocrStop').onclick = ocrStop;
  $('#ocrExport').onclick = exportText;
  $('#ocrClear').onclick = () => {
    if (!S.pdf || !confirm('Remove recognised text for this book? (The PDF itself is not changed.)')) return;
    ocrStop(); idbDelDoc(S.key); S.ocr = {}; S.textCache.clear(); OCR.total = 0; ocrUI();
    if (S.searchTerm) refreshHighlights();
    toast('Recognised text removed');
  };
  $('#btnOCR').onclick = openOcr;
  $('#ocrChip').onclick = openOcr;
}

/* ---------- hooks called from app.js ---------- */
function ocrDocOpened() { OCR.total = OCR.done = OCR.skipped = OCR.failed = 0; ocrUI(); detectScanned(); }
function ocrDocClosed() {
  OCR.gen++; OCR.q = []; OCR.cur = 0; OCR.total = OCR.done = OCR.skipped = OCR.failed = 0;
  const c = $('#ocrChip'); if (c) c.hidden = true;
  const m = $('#ocrModal'); if (m) m.hidden = true;
  $('#btnOCR') && $('#btnOCR').classList.remove('attn');
}
function ocrMenu(act) { if (act === 'ocr') openOcr(); else if (act === 'exporttxt') exportText(); }
function ocrCleared() { idbClear(); }

initOcrUI();

/* v5: books now default to English + Bengali + Arabic. Settings saved by older versions that still hold the old default are upgraded once. */
if (settings.ocrLang === 'eng+ben' && !settings.ocrAraMigrated) { settings.ocrLang = 'eng+ben+ara'; }
if (!settings.ocrAraMigrated) { settings.ocrAraMigrated = true; saveSettings(); }
