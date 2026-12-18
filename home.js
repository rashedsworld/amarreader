/* =========================================================
   Bangla Reader — landing page: tabs, paste & listen  ·  home.js
   Wraps pasted text in a .txt File and opens it through the normal pipeline,
   so highlighting, natural voice, bookmarks and the text store all work on it.
   ========================================================= */
'use strict';
(function () {
  const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
  const get = (k, d) => { try { const v = localStorage.getItem('bnr:' + k); return v === null ? d : JSON.parse(v); } catch { return d; } };
  const set = (k, v) => { try { localStorage.setItem('bnr:' + k, JSON.stringify(v)); } catch { } };

  /* ---- tabs ---- */
  const tabs = $$('.hometabs button'), panels = $$('.home-panel');
  function showTab(name, focus) {
    tabs.forEach(b => { const on = b.dataset.home === name; b.classList.toggle('active', on); b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; });
    panels.forEach(p => { const on = p.dataset.panel === name; p.hidden = !on; p.classList.toggle('active', on); });
    set('homeTab', name);
    if (focus) { const t = name === 'paste' ? $('#pasteInput') : name === 'link' ? $('#linkInput') : null; if (t) t.focus(); }
  }
  tabs.forEach((b, i) => {
    b.addEventListener('click', () => showTab(b.dataset.home, true));
    b.addEventListener('keydown', e => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const n = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length]; n.focus(); showTab(n.dataset.home);
    });
  });
  showTab(get('homeTab', 'file'));

  /* ---- paste & listen ---- */
  const ta = $('#pasteInput'), go = $('#pasteGo'), count = $('#pasteCount');
  const SAMPLE = 'বাংলা আমাদের মাতৃভাষা। এই ভাষার জন্য ১৯৫২ সালের একুশে ফেব্রুয়ারি বাংলার মানুষ রক্ত দিয়েছিল।\n\nআজ বিশ্বের প্রায় তেইশ কোটি মানুষ বাংলায় কথা বলে। লেখা পড়তে চোখ ক্লান্ত হলে শুনে নিন — চোখ বন্ধ করে, চা হাতে নিয়ে, আরাম করে।';
  const toBn = n => String(n).replace(/\d/g, d => '০১২৩৪৫৬৭৮৯'[d]);
  function refresh() {
    const t = ta.value.trim(), w = (t.match(/\S+/g) || []).length;
    count.textContent = w ? `${w.toLocaleString()} words · ${t.length.toLocaleString()} characters` : '0 words';
    go.disabled = !t;
    set('draft', ta.value);
  }
  ta.value = get('draft', '');
  ta.addEventListener('input', refresh);
  ta.addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); listen(); } });
  $('#pasteSample').onclick = () => { ta.value = SAMPLE; refresh(); ta.focus(); };
  $('#pasteClear').onclick = () => { ta.value = ''; refresh(); ta.focus(); };
  refresh();

  async function listen() {
    const text = ta.value.trim();
    if (!text) return;
    const first = text.split(/\n/)[0].replace(/\s+/g, ' ').slice(0, 36);
    const file = new File([text], (first || 'Pasted text') + '.txt', { type: 'text/plain' });
    await openLocal(file);
    // start reading aloud as soon as the book is open
    for (let i = 0; i < 40; i++) {
      if (typeof S !== 'undefined' && S.pdf && !S.tts && typeof toggleTTS === 'function') { try { toggleTTS(); } catch (e) { console.warn('[Bangla Reader] autoplay', e); } return; }
      await new Promise(r => setTimeout(r, 150));
    }
  }
  go.onclick = listen;
})();
