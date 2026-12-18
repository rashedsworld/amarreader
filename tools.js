/* =========================================================
   Bangla Reader — reading tools  ·  tools.js
   Highlighter (works on scanned books too, via OCR text), highlights drawer
   + Markdown export, reading ruler, copy page text, data backup, accessibility.
   Loaded after app.js — uses its globals (S, el, $, store, settings …).
   ========================================================= */
'use strict';

const PEN_COLORS = ['yellow', 'green', 'blue', 'pink'];
const saveHls = () => store.set('hls:' + S.key, S.hls);
function copyText(t) {
  if (!t) return;
  (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(() => toast('Copied'), () => prompt('Copy this text:', t));
}

/* ---------- drawing highlights on a page face ---------- */
async function drawAnnots(face, p) {
  const list = S.hls[p];
  if (!list || !list.length) { face.querySelector('.ann-layer:not(.live)')?.remove(); return; }
  try { await ensureText(p); } catch { return; }
  const bw = face.clientWidth || S.pw, bh = face.clientHeight || S.ph;
  face.querySelector('.ann-layer:not(.live)')?.remove();
  const layer = document.createElement('div'); layer.className = 'ann-layer';
  layer.innerHTML = list.map(h => rectsHtml(textRects(p, h.a, h.b, bw, bh), `data-h="${h.id}" data-c="${h.c}"`)).join('');
  face.append(layer);
}
const redrawAnnots = p => $$(`.page-face[data-page="${p}"]`).forEach(f => drawAnnots(f, p));

/* ---------- highlighter pen ---------- */
function togglePen(force) { setPen(force === undefined ? !S.pen : force); }
function setPen(on, silent) {
  if (on && !S.pdf) return;
  S.pen = !!on;
  el.reader.classList.toggle('pen-on', S.pen);
  $('#btnPen').classList.toggle('active', S.pen);
  $('#penBar').hidden = !S.pen;
  $$('#penBar .sw').forEach(b => b.classList.toggle('on', b.dataset.c === settings.penColor));
  hidePop();
  if (S.pen && !silent) toast('Highlighter on — drag across text · Esc to stop');
}

const WORDCH = /[\p{L}\p{M}\p{N}]/u, CJK = /[぀-ヿ㐀-鿿가-힯]/;
function snapWords(text, a, b) {
  const w = c => !!c && WORDCH.test(c) && !CJK.test(c);
  while (a > 0 && w(text[a - 1]) && w(text[a])) a--;
  while (b < text.length && w(text[b]) && w(text[b - 1])) b++;
  while (a < b && /\s/.test(text[a])) a++;
  while (b > a && /\s/.test(text[b - 1])) b--;
  return [a, b];
}
function facePoint(face, cx, cy) {
  const r = face.getBoundingClientRect();
  return [(cx - r.left) * face.clientWidth / (r.width || 1), (cy - r.top) * face.clientHeight / (r.height || 1)];
}
function offsetAt(boxes, x, y) {
  let best = null, bd = Infinity;
  for (const o of boxes) {
    const b = o.b, dx = x < b.x ? b.x - x : x > b.x + b.w ? x - b.x - b.w : 0, dy = y < b.y ? b.y - y : y > b.y + b.h ? y - b.y - b.h : 0, d = Math.hypot(dx, dy * 1.6);
    if (d < bd) { bd = d; best = o; }
  }
  if (!best) return null;
  const f = best.b.w > 0 ? clamp((x - best.b.x) / best.b.w, 0, 1) : 0;
  return best.sg.s + Math.round(f * best.sg.it.str.length);
}

let drag = null;
el.stage.addEventListener('pointerdown', async e => {
  if (!S.pen || !S.pdf || S.flipping) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const face = e.target.closest && e.target.closest('.page-face');
  if (!face || !face.dataset.page || face.closest('.leaf')) return;
  e.preventDefault(); e.stopPropagation();
  const d = drag = { face, p: +face.dataset.page, id: e.pointerId, x: e.clientX, y: e.clientY, moved: false, ready: false, raf: 0, boxes: null, range: null };
  try {
    const t = await ensureText(d.p);
    if (!t.text.trim()) { toast(S.nat[d.p] < OCR_MIN ? 'No text on this page yet — press O to recognise it (OCR)' : 'No selectable text on this page'); return; }
    const g = pageGeom(d.p, face.clientWidth, face.clientHeight);
    d.boxes = t.segs.map(sg => ({ sg, b: segBox(g, sg) }));
    d.start = offsetAt(d.boxes, ...facePoint(face, d.x, d.y));
    d.ready = d.start !== null;
  } catch { }
}, true);

function penRange(d, cx, cy) {
  if (!d.ready) return null;
  const end = offsetAt(d.boxes, ...facePoint(d.face, cx, cy)); if (end === null) return null;
  const text = S.textCache.get(d.p).text, [a, b] = snapWords(text, Math.min(d.start, end), Math.max(d.start, end));
  return a < b ? [a, b] : null;
}
function penLive(d, cx, cy) {
  d.range = penRange(d, cx, cy);
  d.live = d.live || Object.assign(document.createElement('div'), { className: 'ann-layer live' });
  if (!d.live.isConnected) d.face.append(d.live);
  d.live.innerHTML = d.range ? rectsHtml(textRects(d.p, d.range[0], d.range[1], d.face.clientWidth, d.face.clientHeight), `data-c="${settings.penColor}"`) : '';
}
window.addEventListener('pointermove', e => {
  if (!drag || e.pointerId !== drag.id) return;
  if (!drag.moved) drag.moved = Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 4;
  if (!drag.moved || !drag.ready || drag.raf) return;
  const d = drag, cx = e.clientX, cy = e.clientY;
  d.raf = requestAnimationFrame(() => { d.raf = 0; if (drag === d) penLive(d, cx, cy); });
}, { passive: true });
function penEnd(e) {
  if (!drag || e.pointerId !== drag.id) return;
  const d = drag; drag = null; cancelAnimationFrame(d.raf);
  d.live?.remove();
  if (e.type === 'pointercancel' || !d.moved || !d.ready) return;
  const r = penRange(d, e.clientX, e.clientY); if (!r) return;
  addHighlight(d.p, r[0], r[1]);
}
window.addEventListener('pointerup', penEnd);
window.addEventListener('pointercancel', penEnd);

function addHighlight(p, a, b) {
  const text = S.textCache.get(p).text, color = settings.penColor;
  const list = S.hls[p] = S.hls[p] || [];
  for (let i = list.length - 1; i >= 0; i--) {       // merge overlapping highlights of the same colour
    const h = list[i];
    if (h.c === color && h.a <= b && h.b >= a) { a = Math.min(a, h.a); b = Math.max(b, h.b); list.splice(i, 1); }
  }
  list.push({ id: Math.random().toString(36).slice(2, 9), a, b, c: color, t: text.slice(a, b).replace(/\s+/g, ' ').trim().slice(0, 800), ts: Date.now() });
  list.sort((x, y) => x.a - y.a);
  saveHls(); redrawAnnots(p); renderHls();
}
function deleteHl(p, id) {
  S.hls[p] = (S.hls[p] || []).filter(h => h.id !== id);
  if (!S.hls[p].length) delete S.hls[p];
  saveHls(); redrawAnnots(p); renderHls();
}

/* ---------- click an existing highlight: colour / copy / delete ---------- */
let pop = null;
function hidePop() { pop && pop.remove(); pop = null; }
function showPop(p, id, x, y) {
  hidePop();
  const h = (S.hls[p] || []).find(q => q.id === id); if (!h) return;
  pop = document.createElement('div'); pop.className = 'ann-pop'; pop.setAttribute('role', 'toolbar');
  pop.innerHTML = PEN_COLORS.map(c => `<button class="sw${c === h.c ? ' on' : ''}" data-c="${c}" aria-label="${c}"></button>`).join('') +
    `<span class="sep"></span><button class="icon-btn sm" data-a="copy" aria-label="Copy text"><svg class="ic"><use href="#i-copy"/></svg></button>` +
    `<button class="icon-btn sm" data-a="del" aria-label="Delete highlight"><svg class="ic"><use href="#i-trash"/></svg></button>`;
  document.body.append(pop);
  const w = pop.offsetWidth, hh = pop.offsetHeight;
  pop.style.left = clamp(x - w / 2, 8, innerWidth - w - 8) + 'px';
  pop.style.top = clamp(y - hh - 14, 8, innerHeight - hh - 8) + 'px';
  pop.onclick = ev => {
    const b = ev.target.closest('button'); if (!b) return; ev.stopPropagation();
    if (b.dataset.c) { h.c = b.dataset.c; saveHls(); redrawAnnots(p); renderHls(); }
    else if (b.dataset.a === 'copy') copyText(h.t);
    else if (b.dataset.a === 'del') deleteHl(p, id);
    hidePop();
  };
}
el.stage.addEventListener('click', e => {
  const i = e.target.closest && e.target.closest('.ann-layer i');
  if (!i || S.pen || !i.dataset.h) return;
  showPop(+i.closest('.page-face').dataset.page, i.dataset.h, e.clientX, e.clientY);
});
document.addEventListener('pointerdown', e => { if (pop && !e.target.closest('.ann-pop')) hidePop(); }, true);
function annEsc() { if (pop) { hidePop(); return true; } if (S.pen) { setPen(false); return true; } return false; }

/* ---------- highlights drawer (sidebar tab) ---------- */
let hlFilter = 'all';
function allHls() { return Object.entries(S.hls).flatMap(([p, l]) => l.map(h => ({ ...h, p: +p }))).sort((x, y) => x.p - y.p || x.a - y.a); }
function renderHls() {
  const box = $('#hlList'); if (!box) return;
  const all = allHls(), rows = all.filter(h => hlFilter === 'all' || h.c === hlFilter);
  $('#hlCount').textContent = all.length ? `${all.length} highlight${all.length > 1 ? 's' : ''}` : '';
  box.innerHTML = rows.length ? rows.map(h =>
    `<div class="hl-item" data-p="${h.p}" data-id="${h.id}"><span class="dot" data-c="${h.c}"></span><div><b>Page ${h.p}</b><small>${esc(h.t)}</small></div><button class="icon-btn sm" data-del aria-label="Delete highlight"><svg class="ic"><use href="#i-x"/></svg></button></div>`).join('')
    : `<p class="empty-note">${all.length ? 'No highlights in this colour.' : 'No highlights yet.<br>Press <kbd>E</kbd>, then drag across text.'}</p>`;
}
$('#hlList').addEventListener('click', e => {
  const row = e.target.closest('.hl-item'); if (!row) return;
  if (e.target.closest('[data-del]')) { deleteHl(+row.dataset.p, row.dataset.id); return; }
  goto(+row.dataset.p); flashPage(+row.dataset.p);
});
$('#hlFilter').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  hlFilter = b.dataset.f; $$('#hlFilter button').forEach(x => x.classList.toggle('active', x === b)); renderHls();
});

/* ---------- Markdown export: highlights + notes + bookmarks ---------- */
function exportMarkdown() {
  if (!S.pdf) return;
  const hls = allHls(), notePages = Object.keys(S.notes).map(Number).sort((a, b) => a - b), marks = S.bookmarks.slice().sort((a, b) => a.page - b.page);
  if (!hls.length && !notePages.length && !marks.length) { toast('Nothing to export yet'); return; }
  let md = `# ${S.title}\n\n_Exported from Bangla Reader · ${new Date().toLocaleString()}_\n`;
  if (hls.length) md += `\n## Highlights\n\n` + hls.map(h => `- **p. ${h.p}** — “${h.t}”`).join('\n') + '\n';
  if (notePages.length) md += `\n## Notes\n\n` + notePages.map(p => `### Page ${p}\n\n${S.notes[p]}\n`).join('\n');
  if (marks.length) md += `\n## Bookmarks\n\n` + marks.map(b => `- Page ${b.page}`).join('\n') + '\n';
  downloadBlob(new Blob([md], { type: 'text/markdown' }), `${S.title} — annotations.md`);
}
$('#exportHls').onclick = exportMarkdown;

/* ---------- copy page text ---------- */
async function copyPageText() {
  if (!S.pdf) return;
  const vis = visiblePages().filter(Boolean);
  const texts = await Promise.all(vis.map(p => pageText(p)));
  const t = texts.map(x => x.text.trim()).filter(Boolean).join('\n\n');
  if (!t) { toast('No text on this page yet — press O to recognise it (OCR)'); return; }
  copyText(t);
}

/* ---------- reading ruler (dims everything but a band around the pointer / spoken line) ---------- */
function toggleRuler(force) {
  const on = force === undefined ? !el.reader.classList.contains('ruler-on') : force;
  el.reader.classList.toggle('ruler-on', on);
  toast(on ? 'Reading ruler on — it follows your pointer or the spoken line (U to turn off)' : 'Reading ruler off');
}
document.addEventListener('pointermove', e => {
  if (!el.reader.classList.contains('ruler-on') || (S.tts && !S.ttsPaused)) return;
  el.reader.style.setProperty('--ry', e.clientY + 'px');
}, { passive: true });
function rulerTo(node) {
  if (!el.reader.classList.contains('ruler-on')) return;
  const r = node.getBoundingClientRect();
  el.reader.style.setProperty('--ry', (r.top + r.height / 2) + 'px');
}

/* ---------- backup / restore of notes, bookmarks, highlights, positions ---------- */
function exportData() {
  const o = {};
  Object.keys(localStorage).filter(k => k.startsWith('bnr:') && k !== 'bnr:settings').forEach(k => { o[k] = localStorage.getItem(k); });
  downloadBlob(new Blob([JSON.stringify({ bnr: 1, exported: Date.now(), data: o })], { type: 'application/json' }), 'bangla-reader-backup.json');
  toast('Backup saved');
}
async function importData(file) {
  try {
    const j = JSON.parse(await file.text());
    if (!j || !j.bnr || !j.data) throw new Error('not a Bangla Reader backup');
    Object.entries(j.data).forEach(([k, v]) => { if (k.startsWith('bnr:') && k !== 'bnr:settings' && typeof v === 'string') localStorage.setItem(k, v); });
    renderRecent(); toast('Backup restored — reopen your book to see it');
  } catch (e) { toast('That file isn’t a valid Bangla Reader backup'); }
}

/* ---------- hooks / menu ---------- */
function annDocOpened() { setPen(false, true); renderHls(); }
function annDocClosed() { setPen(false, true); hidePop(); const b = $('#hlList'); b && b.replaceChildren(); $('#hlCount').textContent = ''; }
function annCleared() { renderHls(); }
function annMenu(act) {
  if (act === 'pen') togglePen();
  else if (act === 'ruler') toggleRuler();
  else if (act === 'copytext') copyPageText();
  else if (act === 'exportmd') exportMarkdown();
}

/* ---------- init ---------- */
(function initTools() {
  $$('#penBar .sw').forEach(b => b.onclick = () => { settings.penColor = b.dataset.c; saveSettings(); $$('#penBar .sw').forEach(x => x.classList.toggle('on', x === b)); });
  $('#penDone').onclick = () => setPen(false);
  $('#btnPen').onclick = () => togglePen();
  $('#setRelays').checked = settings.relays !== false;
  $('#setRelays').addEventListener('change', e => { settings.relays = e.target.checked; saveSettings(); toast(settings.relays ? 'Public relays allowed as a fallback' : 'Relays off — files load directly or not at all'); });
  $('#hintSettings2').onclick = e => { e.preventDefault(); openModal('settingsModal'); };
  $('#exportData').onclick = exportData;
  $('#importData').onclick = () => $('#importFile').click();
  $('#importFile').addEventListener('change', e => { if (e.target.files[0]) importData(e.target.files[0]); e.target.value = ''; });
  // accessibility: every icon button gets an accessible name; dialogs are announced as dialogs
  $$('[data-tip]').forEach(b => { if (!b.getAttribute('aria-label')) b.setAttribute('aria-label', b.dataset.tip.replace(/\s*\(.*\)$/, '')); });
  $$('.modal, .jump, .loader-card').forEach(m => { m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true'); });
})();
