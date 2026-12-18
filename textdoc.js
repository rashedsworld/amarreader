/* =========================================================
   Bangla Reader — plain-text books  ·  textdoc.js
   Turns a .txt file into a "document" with the same interface as a pdf.js document
   (numPages, getPage → viewport / render / getTextContent), so the reader's page turning,
   Bangla read-aloud with highlighting, search, bookmarks, notes and the MongoDB text store
   all work on text files without special cases.
   ========================================================= */
'use strict';
(function (root) {
  const W = 612, H = 792, MX = 56, MY = 60, FS = 16, LH = 28;          // page size and layout in "points"
  const FONT = family => `${FS}px ${family}`;
  const FAMILY = '"Noto Sans Bengali","Noto Serif Bengali",Inter,"Nirmala UI","Segoe UI",Kalpurush,sans-serif';
  const LINES = Math.floor((H - 2 * MY) / LH), MAXW = W - 2 * MX, MAX_BYTES = 6 * 1048576;

  /** bytes → string: honours a BOM, tries UTF-8, falls back to Windows-1252 (old ANSI / Bijoy .txt files) */
  function decode(bytes) {
    if (bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) return new TextDecoder('utf-8').decode(bytes.subarray(3));
    if (bytes[0] === 0xFF && bytes[1] === 0xFE) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
    if (bytes[0] === 0xFE && bytes[1] === 0xFF) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); }
  }

  /** wraps the text into pages of lines: [{ s: text, x, y (top), w, gap }] */
  function paginate(text, ctx) {
    ctx.font = FONT(FAMILY);
    const cache = new Map(), meas = s => { let w = cache.get(s); if (w === undefined) { w = ctx.measureText(s).width; if (cache.size < 60000) cache.set(s, w); } return w; };
    const space = meas(' '), pages = []; let page = [], row = 0;
    const push = (s, blank) => {
      if (row >= LINES) { pages.push(page); page = []; row = 0; }
      if (!blank && s) page.push({ s, x: MX, row, w: meas(s) });
      row++;
    };
    const paras = text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n');
    for (const para of paras) {
      if (!para.trim()) { if (row > 0) push('', true); continue; }              // blank line = paragraph gap (never at the top of a page)
      let line = '', lw = 0;
      for (const w0 of para.trim().split(/\s+/)) {
        let word = w0, ww = meas(word);
        while (ww > MAXW) {                                                  // a "word" wider than the page (URLs, no-space scripts): cut it
          let k = Math.max(1, Math.floor(word.length * MAXW / ww)); const part = word.slice(0, k);
          if (line) { push(line); line = ''; lw = 0; }
          push(part); word = word.slice(k); ww = meas(word);
        }
        if (!word) continue;
        if (line && lw + space + ww > MAXW) { push(line); line = word; lw = ww; }
        else if (line) { line += ' ' + word; lw += space + ww; }
        else { line = word; lw = ww; }
      }
      if (line) push(line);
    }
    if (page.length || !pages.length) pages.push(page);
    return pages;
  }

  function makeDoc(text, title) {
    const cv = document.createElement('canvas').getContext('2d');
    const pages = paginate(text, cv);
    const toItems = pg => pg.map(l => ({ str: l.s, dir: 'ltr', width: l.w, height: FS, transform: [FS, 0, 0, FS, l.x, H - (MY + l.row * LH + FS)], fontName: 'txt' }));
    const makePage = n => {
      const pg = pages[n - 1];
      return {
        isText: true, commonObjs: { has: () => false },
        getViewport: ({ scale = 1 } = {}) => ({ scale, width: W * scale, height: H * scale, rotation: 0, transform: [scale, 0, 0, -scale, 0, H * scale], convertToPdfPoint: (x, y) => [x / scale, H - y / scale] }),
        getTextContent: async () => ({ items: toItems(pg), styles: {} }),
        render: ({ canvasContext: c, viewport: vp }) => ({
          promise: (async () => {
            const t = vp.transform, sc = vp.scale || t[0];
            c.save(); c.fillStyle = '#fff'; c.fillRect(0, 0, vp.width, vp.height);
            c.fillStyle = '#1b1b1f'; c.textBaseline = 'alphabetic'; c.font = `${FS * sc}px ${FAMILY}`;
            for (const l of pg) c.fillText(l.s, t[0] * l.x + t[4], t[3] * (H - (MY + l.row * LH + FS)) + t[5]);
            c.font = `${11 * sc}px ${FAMILY}`; c.fillStyle = '#8a8a93'; c.textAlign = 'center';
            c.fillText(String(n), vp.width / 2, vp.height - 24 * sc);
            c.restore();
          })(), cancel() { }
        })
      };
    };
    const made = {};
    return {
      isText: true, numPages: pages.length,
      getPage: async n => made[n] || (made[n] = makePage(n)),
      getMetadata: async () => ({ info: { Title: title || '' } }),
      getOutline: async () => null, getDestination: async () => null, getPageIndex: async () => 0,
      destroy() { }
    };
  }

  /** file bytes → document (waits briefly for the Bangla web font so lines are measured with it) */
  async function fromBytes(bytes, name) {
    if (bytes.length > MAX_BYTES) throw new Error(`This text file is larger than ${MAX_BYTES / 1048576} MB — split it into smaller files.`);
    const text = decode(bytes);
    if (!text.trim()) throw new Error('This text file is empty.');
    try { await Promise.race([Promise.all([document.fonts.load(FONT('"Noto Sans Bengali"'), 'আ'), document.fonts.load(FONT('Inter'), 'A')]), new Promise(r => setTimeout(r, 2500))]); } catch { }
    return makeDoc(text, (name || '').replace(/\.txt$/i, ''));
  }

  root.TXT = { fromBytes, decode, makeDoc, paginate };
})(window);
