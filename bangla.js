/* =========================================================
   Bangla Reader — Bangla text engine  ·  bangla.js
   1. Detects what kind of text a PDF page really holds (Unicode Bangla, legacy Bijoy/SutonnyMJ,
      English, or unreadable "junk") instead of calling everything that isn't Bangla "English".
   2. Converts legacy Bijoy text to Unicode and repairs mis-ordered Unicode Bangla.
   3. Prepares text for speech and splits it into Bangla / English runs.
   4. Saves the extracted page text to MongoDB (through /api/text) and reads it back, so the
      Bangla voice can read from stored text on any device.
   Works in the browser (global BN) and in Node (module.exports) for testing.
   ========================================================= */
(function (root) {
  'use strict';

  /* ---------- character classes ---------- */
  const BN_RE = /[ঀ-৿]/g;
  const LAT_RE = /[A-Za-z]/g;
  const AR_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/g;   // Arabic script (Arabic, Persian, Urdu …)
  const PUA_RE = /[-�]/g;
  // bytes 0x80-0x9F as Windows-1252 characters (some PDFs expose Bijoy glyph codes as C1 controls)
  const CP1252 = { 0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…', 0x86: '†', 0x87: '‡', 0x88: 'ˆ', 0x89: '‰', 0x8A: 'Š', 0x8B: '‹', 0x8C: 'Œ', 0x8E: 'Ž', 0x91: '‘', 0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—', 0x98: '˜', 0x99: '™', 0x9A: 'š', 0x9B: '›', 0x9C: 'œ', 0x9E: 'ž', 0x9F: 'Ÿ' };
  const cp1252Fix = s => s.replace(/[\u0080-\u009F]/g, c => CP1252[c.charCodeAt(0)] || c);
  // characters that legacy Bijoy text is full of but normal English / Bangla Unicode text is not
  const HI_RE = /[¡-ÿŒœŠšŸƒˆ˜‘-„†-•…‰‹›™]/g;
  const EN_COMMON = new Set('the and that for with are was this from not have which will would their about'.split(' '));

  /* =========================================================
     Bijoy (SutonnyMJ) → Unicode
     Only glyph codes known with confidence are mapped. A page that contains an unmapped glyph
     is reported as "unknown > 0" so the reader can fall back to OCR instead of guessing.
     ========================================================= */
  const T = {};            // glyph → [type, unicode]
  const def = (type, pairs) => { for (const k in pairs) T[k] = [type, pairs[k]]; };
  def('F', { // full consonants / vowels
    A: 'অ', B: 'ই', C: 'ঈ', D: 'উ', E: 'ঊ', F: 'ঋ', G: 'এ', H: 'ঐ', I: 'ও', J: 'ঔ',
    K: 'ক', L: 'খ', M: 'গ', N: 'ঘ', O: 'ঙ', P: 'চ', Q: 'ছ', R: 'জ', S: 'ঝ', T: 'ঞ', U: 'ট', V: 'ঠ', W: 'ড', X: 'ঢ', Y: 'ণ', Z: 'ত',
    _: 'থ', '`': 'দ', a: 'ধ', b: 'ন', c: 'প', d: 'ফ', e: 'ব', f: 'ভ', g: 'ম', h: 'য', i: 'র', j: 'ল', k: 'শ', l: 'ষ', m: 'স', n: 'হ',
    o: 'ড়', p: 'ঢ়', q: 'য়', Av: 'আ',
    '’': 'থ', '^': 'ব', 'ú': 'প', '—': 'ত', '‹': 'ক',                         // alternate glyphs used after a half letter
    '¶': 'ক্ষ', '³': 'ক্ত', 'µ': 'ক্র', '½': 'ঙ্গ', 'Î': 'ত্র', 'Ø': 'দ্ব', 'Á': 'জ্ঞ', 'ó': 'ষ্ট', 'ô': 'ষ্ঠ'
  });
  def('H', { '¯': 'স্', '¤': 'ম্', 'š': 'ন্', '›': 'ন্', '”': 'চ্' });           // half letters (join with the next letter)
  def('P', { '¨': '্য', 'Ö': '্র', 'ª': '্র', '¦': '্ব', '¥': '্ম', '¬': '্ল', 'œ': '্ন' }); // -phala marks
  def('R', { 'v': 'া', 'x': 'ী', 'y': 'ু', 'z': 'ু', '~': 'ূ', '„': 'ৃ', 'Š': 'ৗ' });  // kar after the letter
  def('L', { 'w': 'ি', '‡': 'ে', '†': 'ে', 'ˆ': 'ৈ' });                              // kar typed BEFORE the letter
  def('E', { '©': 'র্' });                                                          // reph, typed after the letter
  def('M', { s: 'ং', t: 'ঃ', u: 'ঁ', r: 'ৎ' });                                      // marks
  const DIG = '০১২৩৪৫৬৭৮৯';
  const PUNCT_KNOWN = new Set(' \t\n\r.,;:?!()[]{}/\\-+=*&%$#@"\'<>~'.split('').concat([' ', ' ', ' ', ' ']));
  const QUOTES = { 'Ô': '‘', 'Õ': '’', 'Ò': '“', 'Ó': '”' };

  function bijoyToUnicode(src) {
    const s = cp1252Fix(src);
    let out = '', cl = null, pre = '', post = '', reph = false, pend = '', unknown = 0, prevRa = false;
    const flush = () => { if (cl !== null) out += (reph ? 'র্' : '') + cl + pre + post; cl = null; pre = ''; post = ''; reph = false; prevRa = false; };
    const open = () => cl !== null && cl.endsWith('্') && !post;
    for (let i = 0; i < s.length; i++) {
      let ch = s[i], t = T[s.substr(i, 2)];                 // "Av" is the only 2-glyph key
      if (t) i++; else t = T[ch];
      if (!t) {
        flush();
        if (pend) { out += pend; pend = ''; }
        if (ch >= '0' && ch <= '9') out += DIG[+ch];
        else if (ch === '|') out += '।';
        else if (QUOTES[ch]) out += QUOTES[ch];
        else if (PUNCT_KNOWN.has(ch)) out += ch;
        else { unknown++; out += '�'; }
        continue;
      }
      const [ty, u] = t;
      if (ty === 'F' || ty === 'H') {
        if (ty === 'F' && /^[অ-ঔ]$/.test(u) || u === 'আ') { flush(); if (pend) { out += pend; pend = ''; } out += u; continue; }
        if (cl !== null && open()) cl += u;
        else { flush(); cl = u; pre = pend; pend = ''; }
      } else if (ty === 'P') {
        if (cl !== null) { cl += (u === '্য' && cl === 'র' ? '‍' : '') + u; } else out += u;
      } else if (ty === 'L') { flush(); pend = u; }
      else if (ty === 'R') { if (cl !== null) post += u; else out += u; }
      else if (ty === 'E') { if (cl !== null) reph = true; else { unknown++; out += '�'; } }
      else if (ty === 'M') { flush(); out += u; }
    }
    flush(); if (pend) out += pend;
    return { text: out.normalize('NFC'), unknown };
  }

  /* ---------- Unicode Bangla clean-up ---------- */
  const CONS = '[ক-হড়ঢ়য়]';
  const CLUSTER = CONS + '(?:্‍?' + CONS + ')*';
  const PRE_FIX = new RegExp('(^|[\\s\\p{P}‌‍])([িেৈ])(' + CLUSTER + ')', 'gu');
  /** Arabic clean-up: presentation forms (ﻣﺮﺣﺒﺎ, common in PDFs) → normal letters, tatweel and bidi marks removed */
  function fixArabic(r) {
    r = r.replace(/[\uFB50-\uFDFF\uFE70-\uFEFF]+/g, m => m.normalize('NFKC'));
    return r.replace(/[\u0640\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '').normalize('NFC');
  }
  function fixUnicode(s) {
    if (!s) return s;
    let r = s.replace(/[​﻿­⁠]/g, '').normalize('NFC');
    if (/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(r)) r = fixArabic(r);
    if (/[ঀ-৿]/.test(r)) {
      r = r.replace(PRE_FIX, '$1$3$2').normalize('NFC');                       // vowel sign typed before the letter → after it
      r = r.replace(/য়/g, 'য়').replace(/ড়/g, 'ড়').replace(/ঢ়/g, 'ঢ়');
      r = r.replace(/(^|\s)\|(?=\s|$)/g, '$1।').replace(/([ঀ-৿])\|(?=\s|$)/g, '$1।');   // OCR writes the danda as "|"
    }
    return r;
  }

  /* ---------- detection ---------- */
  const count = (s, re) => (s.match(re) || []).length;
  const nonSpace = s => s.replace(/\s/g, '').length;
  function looksEnglishItem(s) {
    if (count(s, HI_RE)) return false;
    const w = (s.toLowerCase().match(/[a-z]+/g) || []);
    return w.length >= 2 && w.filter(x => EN_COMMON.has(x)).length >= 1;
  }
  function pageLooksBijoy(text) {
    const n = nonSpace(text); if (n < 12) return false;
    if (count(text, BN_RE) > n * 0.2) return false;
    const hi = count(cp1252Fix(text), HI_RE);
    const words = text.toLowerCase().match(/[a-z]+/g) || [];
    const en = words.filter(x => EN_COMMON.has(x)).length;
    return hi >= 5 && hi >= n * 0.03 && en < words.length * 0.06;
  }
  function isJunk(text) {
    const n = nonSpace(text); if (n < 8) return false;
    const bad = count(text, PUA_RE) + count(text, /[\u0000-\u0008\u000E-\u001F\u007F-\u009F]/g);
    if (bad > n * 0.08) return true;
    const letters = count(text, /\p{L}/gu);
    return n >= 30 && letters < n * 0.35;
  }
  const bnShare = t => { const b = count(t, BN_RE), l = count(t, LAT_RE) + count(t, AR_RE); return b + l ? b / (b + l) : 0; };
  const arShare = t => { const a = count(t, AR_RE), o = count(t, LAT_RE) + count(t, BN_RE); return a + o ? a / (a + o) : 0; };
  /** Arabic-script text: an Arabic-letter share of 35 %+ */
  const isArabic = t => count(t, AR_RE) > 2 && arShare(t) >= 0.35;
  /** Bangla unless clearly English: a Bangla-letter share of 35 %+ (Bangla digits count too) */
  const isBangla = t => count(t, BN_RE) > 2 && bnShare(t) >= 0.35;
  const script = t => count(t, BN_RE) > 2 && bnShare(t) >= 0.35 ? 'bn' : isArabic(t) ? 'ar' : count(t, LAT_RE) >= 2 ? 'en' : 'other';

  /* ---------- page preparation (called by pageText in app.js) ---------- */
  const BIJOY_FONT = /sutonny|bijoy|[a-z]MJ(?![a-z])|\bMJ\b|lekhoni|tonnu/i;
  function prepare(items, page, opts) {
    opts = opts || {};
    const fontBijoy = {};
    const isBijoyFont = fn => {
      if (fn in fontBijoy) return fontBijoy[fn];
      let nm = '';
      try { const o = page && page.commonObjs && page.commonObjs.has(fn) && page.commonObjs.get(fn); nm = (o && (o.name || o.fallbackName)) || ''; } catch { }
      return (fontBijoy[fn] = nm ? BIJOY_FONT.test(nm) : null);
    };
    let known = false; items.forEach(it => { if (isBijoyFont(it.fontName) !== null) known = true; });
    const raw = cp1252Fix(items.map(i => i.str).join(' '));
    const pageBijoy = pageLooksBijoy(raw);
    let bijoyItems = 0, unknown = 0, uni = 0;
    const out = items.map(it => {
      let str = it.str;
      if (!str) return it;
      const fb = isBijoyFont(it.fontName);
      const conv = fb === true || (fb !== false && pageBijoy && !looksEnglishItem(str));
      let r;
      if (conv && !/[ঀ-৿]/.test(str)) { const c = bijoyToUnicode(str); r = c.text; unknown += c.unknown; bijoyItems++; }
      else { r = fixUnicode(str); if (/[ঀ-৿]/.test(r)) uni++; }
      return r === str ? it : Object.assign({}, it, { str: r });
    });
    const text = out.map(i => i.str).join(' ');
    const legacy = bijoyItems > 0;
    let junk = isJunk(text);
    if (legacy && (opts.legacyMode === 'ocr' || unknown > 0)) junk = true;
    if (page && page.isText) junk = false;                                        // a text file has no page image for OCR to fall back on       // unsure → let OCR read the picture of the page
    const kind = junk ? 'junk' : legacy ? 'bijoy' : count(text, BN_RE) > 2 ? 'bn' : 'text';
    return { items: out, kind, legacy, junk, unknown, known };
  }

  /* ---------- speech ---------- */
  /** text → what the neural voice should be sent (symbols that would be read aloud are removed) */
  function speech(t) {
    let s = t.replace(/[​﻿­⁠‌]/g, '').replace(/\s+/g, ' ');
    const bn = isBangla(s), ar = !bn && isArabic(s);
    if (ar) s = fixArabic(s).replace(/[،]/g, '، ').replace(/٪/g, ' في المئة ');
    s = s.replace(/\s*[–—―−]\s*/g, ', ').replace(/(^|\s)-(\s|$)/g, '$1, ').replace(/[•●■▪◦▶►→←↑↓★☆※]/g, ' ')
      .replace(/&/g, bn ? ' এবং ' : ar ? ' و ' : ' and ').replace(/[<>]/g, ' ').replace(/[_~^`|\\]{1,}/g, ' ').replace(/\.{3,}|…/g, bn ? '।' : '.')
      .replace(/\s{2,}/g, ' ').trim();
    return s;
  }
  /** splits a sentence into [start,end) ranges where the script changes: Bangla / English / Arabic
      (a short English run stays inside Bangla or Arabic speech; Bangla and Arabic are never handed to the English voice) */
  function scriptRuns(text) {
    const tokens = []; const re = /\S+/g; let m;
    while ((m = re.exec(text))) {
      const w = m[0], b = count(w, BN_RE), l = count(w, LAT_RE), a = count(w, AR_RE), mx = Math.max(b, l, a);
      tokens.push({ a: m.index, b: m.index + w.length, k: !mx ? null : a === mx ? 'ar' : b === mx ? 'bn' : 'en' });
    }
    if (!tokens.length) return [[0, text.length]];
    let last = (tokens.find(t => t.k) || { k: 'bn' }).k; tokens.forEach(t => { if (!t.k) t.k = last; else last = t.k; });
    const runs = []; tokens.forEach(t => { const r = runs[runs.length - 1]; if (r && r.k === t.k) { r.b = t.b; r.n++; } else runs.push({ k: t.k, a: t.a, b: t.b, n: 1 }); });
    for (let i = 0; i < runs.length; i++) {
      const r = runs[i];
      if (runs.length > 1 && ((r.k === 'en' && r.n < 3) || (r.k !== 'en' && r.n < 2 && r.b - r.a < 4))) {
        const nb = runs[i - 1] || runs[i + 1];
        nb.a = Math.min(nb.a, r.a); nb.b = Math.max(nb.b, r.b); nb.n += r.n; runs.splice(i, 1); i = -1;
      }
    }
    const merged = []; runs.forEach(r => { const p = merged[merged.length - 1]; if (p && p.k === r.k) { p.b = r.b; p.n += r.n; } else merged.push(Object.assign({}, r)); });
    return merged.map((r, i) => [i === 0 ? 0 : r.a, i === merged.length - 1 ? text.length : merged[i + 1].a]);
  }

  /* =========================================================
     Browser only: saved page text in MongoDB (/api/text)
     ========================================================= */
  const BN = { cp1252Fix, bijoyToUnicode, fixUnicode, pageLooksBijoy, isJunk, isBangla, isArabic, fixArabic, script, prepare, speech, scriptRuns, bnShare };

  if (typeof window !== 'undefined' && typeof S !== 'undefined') {
    const ST = { off: false, loaded: false, q: {}, timer: 0, fails: 0, key: null, gen: 0 };
    BN.state = ST;
    const hasApi = () => !ST.off && location.protocol !== 'file:' && typeof cloudApi === 'function';
    const docQ = () => 'doc=' + encodeURIComponent(S.key || '');

    BN.load = async function () {
      const key = S.key, gen = ++ST.gen; ST.loaded = false; ST.q = {}; ST.fails = 0; S.saved = S.saved || {};
      if (!hasApi() || !key) return;
      try {
        const j = await (await cloudApi('text?' + docQ())).json();
        if (key !== S.key || gen !== ST.gen) return;
        S.saved = j.pages || {}; ST.loaded = true;
        Object.keys(S.saved).forEach(p => S.textCache.delete(+p));            // re-evaluate pages whose live text was unreadable
        if (typeof updateTextChip === 'function') updateTextChip();
        if (S.tts && !S.ttsPaused && !S.ttsUnits.length) speakCurrent();
        BN.prefetchAll();
      } catch (e) {
        if ([404, 503].includes(e.status)) ST.off = true;                     // shelf not configured → run without storage
        else if (e.status !== 401) console.warn('[Bangla Reader] text load', e);
      }
    };
    /** a page's final text was computed → queue it for saving */
    BN.remember = function (p, text, src) {
      if (!hasApi() || ST.fails > 3 || !S.key) return;
      const t = text.trim(); if (t.replace(/\s/g, '').length < 15) return;
      const old = S.saved && S.saved[p];
      if (old && (old.t === t || old.s === 'edit')) return;
      ST.q[p] = { p, t: t.slice(0, 20000), s: src };
      clearTimeout(ST.timer); ST.timer = setTimeout(BN.flush, 2500);
    };
    BN.flush = async function () {
      const key = S.key, gen = ST.gen, batch = Object.values(ST.q).slice(0, 25);
      if (!batch.length || !key || !hasApi()) return;
      batch.forEach(b => delete ST.q[b.p]);
      try {
        await cloudApi('text?' + docQ(), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pages: batch }) });
        if (key !== S.key || gen !== ST.gen) return;
        batch.forEach(b => { S.saved[b.p] = { t: b.t, s: b.s }; }); ST.fails = 0;
      } catch (e) { ST.fails++; if ([404, 503].includes(e.status)) ST.off = true; }
      if (Object.keys(ST.q).length) ST.timer = setTimeout(BN.flush, 800);
    };
    /** reads every page's text in the background so the whole book is stored and can be read on any device */
    BN.prefetchAll = async function () {
      const key = S.key, gen = ST.gen;
      for (let p = 1; p <= S.n; p++) {
        if (key !== S.key || gen !== ST.gen || !hasApi()) return;
        if (S.saved[p] || S.textCache.has(p)) continue;
        try { await pageText(p); } catch { }
        await new Promise(r => setTimeout(r, 25));
      }
    };
    BN.forget = function () { if (!hasApi() || !S.key) return; cloudApi('text?' + docQ(), { method: 'DELETE' }).catch(() => { }); S.saved = {}; };
    BN.save = async function (p, text, src) {     // manual fix from the text window
      await cloudApi('text?' + docQ(), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pages: [{ p, t: text, s: src || 'edit' }] }) });
      S.saved[p] = { t: text, s: src || 'edit' }; S.textCache.delete(p);
    };

    /* hooks called by app.js */
    root.bnDocOpened = () => { S.bn = {}; S.saved = {}; BN.load(); };
    root.bnDocClosed = () => { clearTimeout(ST.timer); ST.gen++; ST.q = {}; S.bn = {}; S.saved = {}; };

    /* a page can't be read and OCR isn't switched on yet: ask once instead of silently skipping it */
    let asked = null;
    root.bnNeedOcr = function (vis) {
      const bad = vis.filter(p => S.bn && S.bn[p] && S.bn[p].junk);
      if (!bad.length || settings.ocrOk) return false;
      if (asked !== S.key) {
        asked = S.key; pauseTTS();
        const opts = OCR_LANGS.map(([c, n]) => `<option value="${c}"${c === 'eng+ben' ? ' selected' : ''}>${esc(n)}</option>`).join('');
        openDialog('Bangla text can’t be read directly', `
          <p>This page uses an old Bangla font (or has no real text), so the text inside the PDF can’t be spoken correctly.</p>
          <p style="margin-top:8px">Bangla Reader can <b>recognise the text on your device</b> (OCR, one-time download of about 10–20&nbsp;MB), then read it aloud in Bangla and save it to your cloud shelf.</p>
          <div class="set-row" style="border:0;padding-bottom:0"><label><b>Book language</b></label><select id="dlgBnLang" class="text-input select">${opts}</select></div>`,
          [{ label: 'Not now' }, { label: 'Recognise & read', primary: true, action: () => { settings.ocrLang = $('#dlgBnLang').value; settings.ocrOk = true; saveSettings(); ocrQueue(bad, { front: true, force: true }); toast('Recognising text — reading will start by itself'); } }]);
      }
      return true;
    };

    /* ---------- "Reading text" window: see / correct exactly what is spoken ---------- */
    const KIND = { bn: 'Unicode Bangla', bijoy: 'Old Bangla font (Bijoy) converted to Unicode', text: 'Text', junk: 'Unreadable text — use OCR', ocr: 'Recognised by OCR', saved: 'Saved on the cloud shelf', edit: 'Your corrected text' };
    let tp = 0;
    root.bnShowText = async function () {
      if (!S.pdf) return;
      tp = visiblePages().filter(Boolean)[0] || S.page;
      openModal('textModal'); await renderText();
    };
    async function renderText() {
      const r = await pageText(tp), s = S.saved[tp], kind = r.src || (r.ocr ? 'ocr' : (S.bn[tp] && S.bn[tp].kind) || 'text');
      $('#textPage').textContent = `Page ${tp} of ${S.n}`;
      $('#textKind').textContent = KIND[kind] || kind;
      $('#textArea').value = r.text.trim();
      $('#textArea').lang = isBangla(r.text) ? 'bn' : isArabic(r.text) ? 'ar' : 'en'; $('#textArea').dir = isArabic(r.text) ? 'rtl' : 'auto';
      $('#textStatus').textContent = s ? (s.s === 'edit' ? 'Your corrected version is saved.' : 'This page’s text is stored on your cloud shelf.') : (hasApi() ? 'Not stored yet.' : 'Cloud shelf is off — text is not stored.');
    }
    $('#textPrev').onclick = () => { if (tp > 1) { tp--; renderText(); } };
    $('#textNext').onclick = () => { if (tp < S.n) { tp++; renderText(); } };
    $('#textSave').onclick = async () => {
      const t = fixUnicode($('#textArea').value.trim()); if (!t) return;
      try { if (hasApi()) await BN.save(tp, t, 'edit'); else { S.saved[tp] = { t, s: 'edit' }; S.textCache.delete(tp); } toast('Saved — this page will be read from your version'); if (S.tts) restartTTSSoon(); renderText(); }
      catch (e) { toast('Could not save: ' + e.message); }
    };
    $('#textOcr').onclick = () => {
      if (!settings.ocrOk) { settings.ocrOk = true; saveSettings(); }
      if (S.saved[tp]) { delete S.saved[tp]; }
      ocrQueue([tp], { front: true, force: true }); closeModal('textModal'); toast('Recognising this page…');
    };
    $('#textListen').onclick = () => { closeModal('textModal'); if (!S.tts) toggleTTS(); else speakCurrent(); };
    root.bnMenu = act => { if (act === 'bntext') root.bnShowText(); };
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = BN; else root.BN = BN;
})(typeof window !== 'undefined' ? window : globalThis);
