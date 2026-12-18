// Finds Chinese / Japanese / Korean text on the page and replaces it with English,
// including text that appears later (clicks, infinite scroll, single-page-app navigation).
//
// Text is translated a paragraph at a time: each run of text and inline elements (links,
// bold, spans…) is sent to the engine as a small piece of HTML, so sentences that are split
// by links still translate as whole sentences, and the links land in the right place.
(() => {
  if (window.__cjkTranslatorLoaded) return;
  window.__cjkTranslatorLoaded = true;

  const HTML_NS = 'http://www.w3.org/1999/xhtml';
  const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af\u1100-\u11ff\u3130-\u318f\uff66-\uff9f]/;
  const CJK_G = new RegExp(CJK.source, 'g');
  const HANGUL = /[\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]/;
  const KANA = /[\u3040-\u30ff\uff66-\uff9f]/;
  const KANA_G = /[\u3040-\u30ff\uff66-\uff9f]/g;
  const LATIN_G = /[A-Za-z]/g;
  // Characters that only appear in one of the two Chinese scripts.
  const TRAD_ONLY = /[們這個會來時說國學對過還麼為開關點發與書車門問題實現話記讀當從樣種體機業動頭經長廣電場無見產專費買賣網頁價區號務應麗韓華灣臺]/g;
  const SIMP_ONLY = /[们这个会来时说国学对过还么为开关点发与书车门问题实现话记读当从样种体机业动头经长广电场无见产专费买卖网页价区号务应丽韩华湾台]/g;

  // Never look inside these.
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'CODE', 'KBD', 'SAMP', 'VAR', 'TEMPLATE', 'MATH', 'CANVAS', 'OBJECT', 'IFRAME', 'PRE']);
  // Inline elements: part of the surrounding sentence.
  const INLINE = new Set(['A', 'ABBR', 'B', 'BDI', 'BDO', 'BIG', 'BR', 'CITE', 'DATA', 'DEL', 'DFN', 'EM', 'FONT', 'I', 'INS', 'LABEL', 'MARK', 'NOBR', 'Q', 'RP', 'RT', 'RUBY', 'S', 'SMALL', 'SPAN', 'STRIKE', 'STRONG', 'SUB', 'SUP', 'TIME', 'TT', 'U', 'WBR']);
  // Inline things that sit inside a sentence but whose content is not translated.
  const INLINE_OPAQUE = new Set(['IMG', 'INPUT', 'SELECT', 'CODE', 'KBD', 'SAMP', 'VAR', 'MATH', 'PICTURE', 'VIDEO', 'AUDIO', 'CANVAS', 'IFRAME', 'OBJECT', 'TEXTAREA', 'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);
  const VOID = new Set(['BR', 'WBR', 'IMG', 'INPUT']);
  const ATTRS = ['placeholder', 'title', 'alt', 'aria-label'];
  const BUTTON_TYPES = new Set(['button', 'submit', 'reset']);
  const MAX_UNIT_CHARS = 3000;

  const recOf = new WeakMap();   // node -> translated unit record
  const attrRec = new WeakMap(); // element -> { [attr]: { orig, shown } }
  const liveRecs = new Set();
  const pendingText = new Set();
  const pendingAttr = new Set();
  const pageCache = new Map();   // lang + source html -> translated html
  const inflight = new Map();    // same key -> Promise
  const observedRoots = new WeakSet();
  const forceSingle = new WeakSet(); // text nodes the paragraph pass missed: translate them on their own

  let settingsOn = false;   // enabled globally and for this site
  let active = false;       // page has enough CJK text to be worth translating
  let showingOriginal = false;
  let hanLang = null;       // language for text that is only Chinese characters
  let flushTimer = null;

  // Counters, readable from the extension's isolated world when debugging.
  const stats = window.__cjkStats = { flushes: 0, units: 0, sent: 0, applied: 0, stale: 0, errors: [] };
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  // ---------- language detection ----------
  function sampleStats() {
    let cjk = 0, latin = 0, kana = 0, trad = 0, simp = 0, chars = 0;
    const w = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT, {
      acceptNode: n => (n.parentElement && SKIP.has(n.parentElement.tagName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
    });
    let n;
    while ((n = w.nextNode()) && chars < 60000) {
      const rec = recOf.get(n);
      const s = rec && rec.textOrig.has(n) ? rec.textOrig.get(n) : n.nodeValue;
      chars += s.length;
      latin += (s.match(LATIN_G) || []).length;
      const c = (s.match(CJK_G) || []).length;
      if (!c) continue;
      cjk += c;
      kana += (s.match(KANA_G) || []).length;
      trad += (s.match(TRAD_ONLY) || []).length;
      simp += (s.match(SIMP_ONLY) || []).length;
    }
    return { cjk, latin, kana, trad, simp };
  }

  function pickHanLang(st) {
    const lang = (document.documentElement.lang || '').toLowerCase();
    if (lang.startsWith('ja')) return 'ja';
    if (/^zh-(tw|hk|mo|hant)/.test(lang)) return 'zh-Hant';
    if (/^zh-(cn|sg|hans)/.test(lang)) return 'zh-Hans';
    if (st.kana > st.cjk * 0.05) return 'ja';
    return st.trad > st.simp ? 'zh-Hant' : 'zh-Hans';
  }

  // A paragraph's language comes from its mix of scripts, so a Chinese paragraph that quotes
  // one Japanese or Korean name still goes to the Chinese model.
  const HANGUL_G = /[\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]/g;
  function langOf(text) {
    const cjk = (text.match(CJK_G) || []).length || 1;
    const hangul = (text.match(HANGUL_G) || []).length;
    const kana = (text.match(KANA_G) || []).length;
    if (hangul / cjk >= 0.3) return 'ko';
    if (hanLang === 'ja' ? kana > 0 : kana / cjk >= 0.15) return 'ja';
    if (hangul > kana && hangul > 0) return 'ko';
    return hanLang || 'zh-Hans';
  }

  function checkActivation() {
    const st = sampleStats();
    hanLang = pickHanLang(st);
    // Only switch on for pages actually written in CJK, not an English page with one name in Chinese.
    return st.cjk >= 20 && st.cjk >= (st.cjk + st.latin) * 0.15;
  }

  // ---------- element classes ----------
  const isHtml = (el) => el.namespaceURI === HTML_NS;
  const editable = (el) => { const ce = el.getAttribute('contenteditable'); return ce !== null && ce !== 'false'; };
  function skipEl(el) {
    if (!isHtml(el)) return el.tagName.toLowerCase() === 'svg' ? false : true;
    return SKIP.has(el.tagName) || el.getAttribute('translate') === 'no' || editable(el);
  }
  const isInline = (el) => isHtml(el) && INLINE.has(el.tagName) && el.getAttribute('translate') !== 'no' && !editable(el);
  const inRun = (n) => n.nodeType === Node.TEXT_NODE || n.nodeType === Node.COMMENT_NODE ||
    (n.nodeType === Node.ELEMENT_NODE && (isInline(n) || (isHtml(n) && INLINE_OPAQUE.has(n.tagName))));

  // ---------- collecting ----------
  function considerText(node) {
    const v = node.nodeValue;
    if (!v || !CJK.test(v)) return;
    const rec = recOf.get(node);
    if (rec) return; // translated already; page changes come through the observer
    const p = node.parentElement;
    if (!p || p.closest('[translate="no"],script,style,textarea,code,pre,[contenteditable=""],[contenteditable="true"]')) return;
    pendingText.add(node);
    schedule();
  }

  function considerAttrs(el) {
    const recs = attrRec.get(el);
    const names = (el.tagName === 'INPUT' && BUTTON_TYPES.has((el.getAttribute('type') || '').toLowerCase())) ? [...ATTRS, 'value'] : ATTRS;
    for (const a of names) {
      const v = el.getAttribute(a);
      if (!v || !CJK.test(v)) continue;
      const r = recs && recs[a];
      if (r && (v === r.shown || (showingOriginal && v === r.orig))) continue;
      pendingAttr.add(el);
      schedule();
      return;
    }
  }

  function scan(root) {
    if (root.nodeType === Node.TEXT_NODE) { considerText(root); return; }
    if (root.nodeType === Node.ELEMENT_NODE) {
      if (skipEl(root) || root.closest('[translate="no"]')) return;
      considerAttrs(root);
      if (root.shadowRoot) watchRoot(root.shadowRoot);
    } else if (root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE) return;
    const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: n => (n.nodeType === Node.ELEMENT_NODE && skipEl(n) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
    });
    let n;
    while ((n = w.nextNode())) {
      if (n.nodeType === Node.TEXT_NODE) considerText(n);
      else {
        considerAttrs(n);
        if (n.shadowRoot) watchRoot(n.shadowRoot);
      }
    }
  }

  // A unit is a run of sibling nodes (text + inline elements) inside one block element.
  function unitFor(textNode) {
    if (forceSingle.has(textNode)) return { container: textNode.parentNode, nodes: [textNode], first: textNode, single: true };
    let block = textNode.parentNode;
    while (block && block.nodeType === Node.ELEMENT_NODE && isInline(block) && block !== document.body) block = block.parentNode;
    if (!block) return null;
    let top = textNode;
    while (top.parentNode !== block) top = top.parentNode;
    let first = top, last = top;
    while (first.previousSibling && inRun(first.previousSibling)) first = first.previousSibling;
    while (last.nextSibling && inRun(last.nextSibling)) last = last.nextSibling;
    const nodes = [];
    for (let n = first; ; n = n.nextSibling) { nodes.push(n); if (n === last) break; }
    let len = 0;
    for (const n of nodes) len += (n.textContent || '').length;
    if (len > MAX_UNIT_CHARS) return { container: textNode.parentNode, nodes: [textNode], first: textNode, single: true };
    return { container: block, nodes, first, single: false };
  }

  function serialize(unit) {
    const els = [];
    const texts = [];
    let plain = '';
    const walk = (nodes) => {
      let s = '';
      for (const n of nodes) {
        if (n.nodeType === Node.TEXT_NODE) {
          texts.push([n, n.nodeValue]);
          plain += n.nodeValue;
          s += esc(n.nodeValue);
        } else if (n.nodeType === Node.ELEMENT_NODE) {
          const k = els.push(n) - 1;
          const tag = n.tagName;
          if (VOID.has(tag)) s += `<${tag === 'BR' || tag === 'WBR' ? tag.toLowerCase() : 'img'} data-t="${k}">`;
          else if (isInline(n)) {
            const t = tag.toLowerCase();
            s += `<${t} data-t="${k}">` + walk([...n.childNodes]) + `</${t}>`;
          } else s += `<span data-t="${k}"></span>`; // kept as-is, not translated
        }
      }
      return s;
    };
    let html;
    let lead = '', trail = '';
    if (unit.single) {
      const v = unit.first.nodeValue;
      const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(v);
      lead = m[1]; trail = m[3];
      texts.push([unit.first, v]);
      plain = m[2];
      html = esc(m[2]);
    } else {
      html = walk(unit.nodes).trim();
    }
    return { html, els, texts, plain, lead, trail };
  }

  // ---------- applying a translation ----------
  let selfMutating = false;
  function mutateSelf(fn) {
    const before = observer.takeRecords();
    selfMutating = true;
    try { fn(); } finally {
      selfMutating = false;
      observer.takeRecords(); // drop the records our own edits made
      if (before.length) handleRecords(before);
    }
  }

  function setText(rec, t, value) {
    if (!rec.textOrig.has(t)) rec.textOrig.set(t, t.nodeValue);
    t.nodeValue = value;
    rec.textShown.set(t, value);
    recOf.set(t, rec);
  }

  function placeInto(rec, parent, outParent, runNodes, ser, nested) {
    // An inline element with no CJK in it (a footnote "[12]", an emoji, an English name) stays exactly as it was.
    if (nested && !runNodes.some(n => CJK.test(n.textContent || ''))) return;
    const runSet = new Set(runNodes);
    const origTexts = runNodes.filter(n => n.nodeType === Node.TEXT_NODE);
    const origEls = runNodes.filter(n => n.nodeType === Node.ELEMENT_NODE);
    const desired = [];
    for (const oc of outParent.childNodes) {
      if (oc.nodeType === Node.TEXT_NODE) {
        if (typeof desired[desired.length - 1] === 'string') desired[desired.length - 1] += oc.nodeValue;
        else desired.push(oc.nodeValue);
      } else if (oc.nodeType === Node.ELEMENT_NODE) {
        const el = ser.els[+oc.getAttribute('data-t')];
        if (el && runSet.has(el) && !desired.includes(el)) {
          desired.push(el);
          if (isInline(el) && !VOID.has(el.tagName)) placeInto(rec, el, oc, [...el.childNodes], ser, true);
        } else if (el && el.isConnected && isInline(el) && !VOID.has(el.tagName)) {
          placeInto(rec, el, oc, [...el.childNodes], ser, true); // the model nested it elsewhere: fill it, don't move it
        } else if (oc.textContent) {
          desired.push(oc.textContent);
        }
      }
    }
    const placed = desired.filter(d => typeof d !== 'string');
    if (placed.length === origEls.length) {
      // Same elements, maybe in a new order (English word order differs): reuse text nodes, reorder siblings.
      let ti = 0;
      const seq = [];
      for (const d of desired) {
        if (typeof d === 'string') {
          let t = origTexts[ti++];
          if (!t) { t = document.createTextNode(''); rec.created.push(t); rec.textOrig.set(t, ''); }
          setText(rec, t, d);
          seq.push(t);
        } else seq.push(d);
      }
      for (; ti < origTexts.length; ti++) setText(rec, origTexts[ti], '');
      const orderChanged = seq.some((n, i) => n !== runNodes[i]);
      if (orderChanged) {
        rec.orders.push({ parent, children: runNodes.slice() });
        let cursor = runNodes[0];
        for (const n of seq) {
          if (n === cursor) cursor = cursor.nextSibling;
          else parent.insertBefore(n, cursor && cursor.parentNode === parent ? cursor : null);
        }
      }
    } else {
      // Fallback: keep the structure, pour the text into the existing text nodes in order.
      const segs = desired.filter(d => typeof d === 'string');
      origTexts.forEach((t, i) => {
        if (i < segs.length) setText(rec, t, i === origTexts.length - 1 ? segs.slice(i).join(' ') : segs[i]);
        else setText(rec, t, '');
      });
    }
  }

  function applyUnit(item) {
    const out = pageCache.get(item.key);
    if (out == null || !settingsOn || showingOriginal) return;
    const { unit, ser } = item;
    // Skip if the page changed this text while we were translating; it gets picked up again.
    for (const [t, v] of ser.texts) if (!t.isConnected || t.nodeValue !== v || recOf.has(t)) { stats.stale++; return; }
    stats.applied++;
    const rec = { textOrig: new Map(), textShown: new Map(), created: [], orders: [], nodes: new Set() };
    mutateSelf(() => {
      if (unit.single) {
        const tpl = document.createElement('template');
        tpl.innerHTML = out;
        setText(rec, unit.first, ser.lead + tpl.content.textContent + ser.trail);
      } else {
        const tpl = document.createElement('template');
        tpl.innerHTML = out;
        const lastRun = unit.nodes[unit.nodes.length - 1];
        if (!lastRun.parentNode) return;
        mergeDuplicates(tpl.content);
        placeInto(rec, unit.container, tpl.content, unit.nodes, ser);
      }
    });
    rec.els = ser.els;
    for (const el of ser.els) recOf.set(el, rec);
    liveRecs.add(rec);
    // Anything the engine dropped from the paragraph gets translated on its own.
    for (const [t] of ser.texts) {
      if (!rec.textShown.has(t) && t.isConnected && CJK.test(t.nodeValue)) { forceSingle.add(t); pendingText.add(t); }
    }
    if (pendingText.size) schedule();
  }

  // The engine sometimes splits one link into two copies ("<a>the Republic</a> of <a>China</a>").
  // Join them back into one, including the words in between.
  function mergeDuplicates(root) {
    const first = new Map();
    for (const el of [...root.querySelectorAll('[data-t]')]) {
      if (!el.isConnected && el.getRootNode() !== root) continue;
      const k = el.getAttribute('data-t');
      const f = first.get(k);
      if (!f) { first.set(k, el); continue; }
      if (f.contains(el) || el.contains(f)) continue;
      // Only join when the copies are a few words apart; otherwise keep the first copy and
      // leave the second one's words where they are, as plain text.
      let gap = '', between = true;
      if (el.parentNode === f.parentNode) {
        for (let n = f.nextSibling; n && n !== el; n = n.nextSibling) {
          if (n.nodeType !== Node.TEXT_NODE) { between = false; break; }
          gap += n.nodeValue;
        }
      } else between = false;
      if (between && gap.trim().split(/\s+/).filter(Boolean).length <= 3) {
        let n = f.nextSibling;
        while (n && n !== el) { const next = n.nextSibling; f.appendChild(n); n = next; }
        while (el.firstChild) f.appendChild(el.firstChild);
        el.remove();
      } else {
        el.replaceWith(...el.childNodes);
      }
    }
  }

  function revertRec(rec, hard) {
    for (const [t, orig] of rec.textOrig) {
      if (t.nodeValue === rec.textShown.get(t)) t.nodeValue = orig;
      recOf.delete(t);
    }
    for (const el of rec.els || []) if (recOf.get(el) === rec) recOf.delete(el);
    for (const t of rec.created) if (t.parentNode) t.parentNode.removeChild(t);
    if (hard) {
      for (const { parent, children } of rec.orders.slice().reverse()) {
        if (!children.every(c => c.parentNode === parent)) continue;
        let cursor = children[0];
        for (const c of children) {
          if (c === cursor) cursor = cursor.nextSibling;
          else parent.insertBefore(c, cursor);
        }
      }
    }
    liveRecs.delete(rec);
  }

  // The page changed something inside a translated paragraph: put the original back and redo it.
  function dirty(rec) {
    const texts = [...rec.textOrig.keys()];
    mutateSelf(() => revertRec(rec, false));
    for (const t of texts) if (t.isConnected) considerText(t);
  }

  // ---------- sending work to the engine ----------
  function schedule() {
    if (!active || !settingsOn || showingOriginal || flushTimer) return;
    flushTimer = setTimeout(flush, 25);
  }

  function isVisible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    return r.bottom > -100 && r.top < innerHeight + 300 && r.right > 0 && r.left < innerWidth && (r.width > 0 || r.height > 0);
  }

  const lowQueue = [];
  let lowInflight = 0;

  function flush() {
    try { flushInner(); } catch (err) { stats.errors.push(String(err && err.stack || err)); console.error('[CJK translator]', err); }
  }
  function flushInner() {
    stats.flushes++;
    flushTimer = null;
    if (!active || !settingsOn || showingOriginal) return;
    const units = new Map(); // first node -> unit
    for (const node of pendingText) {
      if (!node.isConnected || recOf.has(node)) continue;
      const u = unitFor(node);
      if (u && !units.has(u.first)) units.set(u.first, u);
    }
    pendingText.clear();
    const items = [];
    for (const unit of units.values()) {
      if (unit.nodes.some(n => recOf.has(n))) continue;
      const ser = serialize(unit);
      if (!CJK.test(ser.plain)) continue;
      const lang = langOf(ser.plain);
      stats.units++;
      items.push({ kind: 'unit', unit, ser, lang, html: ser.html, key: lang + '\u0001' + ser.html, el: unit.container });
    }
    for (const el of pendingAttr) {
      if (!el.isConnected) continue;
      const names = el.tagName === 'INPUT' ? [...ATTRS, 'value'] : ATTRS;
      for (const a of names) {
        const v = el.getAttribute(a);
        if (!v || !CJK.test(v)) continue;
        const r = (attrRec.get(el) || {})[a];
        if (r && v === r.shown) continue;
        const lang = langOf(v);
        const html = esc(v.trim());
        items.push({ kind: 'attr', el, attr: a, orig: v, lang, html, key: lang + '\u0001' + html });
      }
    }
    pendingAttr.clear();
    if (!items.length) return;

    const now = [], visible = [];
    for (const it of items) {
      if (pageCache.has(it.key)) now.push(it);
      else if (it.el && (it.el.tagName === 'TITLE' || isVisible(it.el))) visible.push(it);
      else lowQueue.push(it);
    }
    now.forEach(apply);
    // What's on screen goes first, in small batches so it comes back fast.
    request(visible, 12, true);
    pumpLow();
  }

  // Off-screen text is translated in the background, nearest to the viewport first.
  function promoteVisible() {
    const pick = [];
    for (let i = 0; i < lowQueue.length && i < 600 && pick.length < 36; i++) {
      if (isVisible(lowQueue[i].el)) { pick.push(lowQueue[i]); lowQueue.splice(i, 1); i--; }
    }
    if (pick.length) request(pick, 12, true);
  }
  function pumpLow() {
    if (!settingsOn || showingOriginal) return;
    promoteVisible();
    while (lowInflight < 2 && lowQueue.length) {
      const pick = lowQueue.splice(0, 32);
      lowInflight++;
      request(pick, 32, false).finally(() => { lowInflight--; pumpLow(); });
    }
  }
  let scrollTimer = null;
  addEventListener('scroll', () => {
    if (!lowQueue.length || scrollTimer) return;
    scrollTimer = setTimeout(() => { scrollTimer = null; promoteVisible(); }, 80);
  }, { passive: true, capture: true });

  function request(items, chunkSize, high) {
    const byLang = new Map();
    for (const it of items) {
      if (!byLang.has(it.lang)) byLang.set(it.lang, []);
      byLang.get(it.lang).push(it);
    }
    const all = [];
    for (const [lang, list] of byLang) {
      const need = [];
      const seen = new Set();
      for (const it of list) {
        if (!inflight.has(it.key) && !pageCache.has(it.key) && !seen.has(it.html)) { seen.add(it.html); need.push(it.html); }
      }
      // Chunks are capped by count and by length, so on-screen text comes back quickly.
      const maxChars = high ? 1200 : 2000;
      const chunks = [];
      let cur = [], size = 0;
      for (const h of need) {
        if (cur.length && (cur.length >= chunkSize || size + h.length > maxChars)) { chunks.push(cur); cur = []; size = 0; }
        cur.push(h); size += h.length;
      }
      if (cur.length) chunks.push(cur);
      for (const chunk of chunks) {
        stats.sent += chunk.length;
        const p = sendTranslate(lang, chunk, high);
        all.push(p.catch(() => {}));
        chunk.forEach((h, j) => {
          const key = lang + '\u0001' + h;
          const one = p.then(arr => arr[j]);
          inflight.set(key, one);
          one.then(tr => { if (tr != null) pageCache.set(key, tr); }, () => {}).finally(() => inflight.delete(key));
        });
      }
      for (const it of list) {
        if (pageCache.has(it.key)) { apply(it); continue; }
        const p = inflight.get(it.key);
        if (p) p.then(tr => { if (tr != null) apply(it); }, () => {});
      }
    }
    return Promise.all(all);
  }

  async function sendTranslate(lang, texts, high) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await chrome.runtime.sendMessage({ type: 'translate', lang, texts, high });
        if (res && res.translations) return res.translations;
        if (res && res.error) throw new Error(res.error);
      } catch (err) {
        if (attempt === 2) { toast('Translation failed: ' + (err.message || err), 6000); throw err; }
        await new Promise(r => setTimeout(r, 800 * (attempt + 1)));
      }
    }
    throw new Error('no response');
  }

  function apply(it) {
    try { applyInner(it); } catch (err) { stats.errors.push(String(err && err.stack || err)); console.error('[CJK translator]', err); }
  }
  function applyInner(it) {
    if (!settingsOn || showingOriginal) return;
    if (it.kind === 'unit') { applyUnit(it); return; }
    const tr = pageCache.get(it.key);
    if (tr == null || it.el.getAttribute(it.attr) !== it.orig) return;
    const tpl = document.createElement('template');
    tpl.innerHTML = tr;
    const shown = tpl.content.textContent;
    const recs = attrRec.get(it.el) || {};
    recs[it.attr] = { orig: it.orig, shown };
    attrRec.set(it.el, recs);
    mutateSelf(() => it.el.setAttribute(it.attr, shown));
  }

  // ---------- show original / show English ----------
  function attrWalk(fn) {
    const roots = [document];
    while (roots.length) {
      const w = document.createTreeWalker(roots.pop(), NodeFilter.SHOW_ELEMENT);
      let n;
      while ((n = w.nextNode())) {
        const r = attrRec.get(n);
        if (r) for (const a in r) fn(n, a, r[a]);
        if (n.shadowRoot) roots.push(n.shadowRoot);
      }
    }
  }

  function showOriginal() {
    showingOriginal = true;
    clearTimeout(flushTimer); flushTimer = null;
    pendingText.clear(); pendingAttr.clear(); lowQueue.length = 0;
    mutateSelf(() => {
      for (const rec of [...liveRecs]) revertRec(rec, true);
      attrWalk((el, a, r) => { if (el.getAttribute(a) === r.shown) el.setAttribute(a, r.orig); });
    });
  }

  function showTranslation() {
    showingOriginal = false;
    scan(document.documentElement); // cached, so this is instant
  }

  // ---------- watching the page ----------
  let activationCheckAt = 0;

  function handleRecords(mutations) {
    if (!settingsOn || selfMutating) return;
    if (!active) {
      // Single-page apps often start empty: check again once content arrives.
      const t = Date.now();
      if (t - activationCheckAt > 700) { activationCheckAt = t; setTimeout(tryActivate, 50); }
      return;
    }
    const dirtyRecs = new Set();
    const added = [];
    for (const m of mutations) {
      if (m.type === 'characterData') {
        const rec = recOf.get(m.target);
        if (rec) dirtyRecs.add(rec); else considerText(m.target);
      } else if (m.type === 'attributes') {
        considerAttrs(m.target);
      } else {
        const rec = recOf.get(m.target);
        if (rec) dirtyRecs.add(rec);
        for (const n of m.addedNodes) {
          added.push(n);
          const nb = (n.previousSibling && recOf.get(n.previousSibling)) || (n.nextSibling && recOf.get(n.nextSibling));
          if (nb && inRun(n)) dirtyRecs.add(nb);
        }
        for (const n of m.removedNodes) {
          const r = recOf.get(n);
          if (r && m.target.isConnected) dirtyRecs.add(r);
        }
      }
    }
    for (const rec of dirtyRecs) if (liveRecs.has(rec)) dirty(rec);
    for (const n of added) if (n.isConnected) scan(n);
  }

  const observer = new MutationObserver(handleRecords);

  function watchRoot(root) {
    if (observedRoots.has(root)) return;
    observedRoots.add(root);
    observer.observe(root, {
      childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: [...ATTRS, 'value']
    });
    if (root !== document.documentElement && active) scan(root);
  }

  function tryActivate() {
    if (active || !settingsOn) return;
    if (!checkActivation()) return;
    active = true;
    scan(document.documentElement);
  }

  // Forget records for content the page threw away.
  setInterval(() => {
    for (const rec of liveRecs) {
      const any = [...rec.textShown.keys()].some(t => t.isConnected);
      if (!any) liveRecs.delete(rec);
    }
  }, 30000);

  // ---------- on-page notice (errors) ----------
  let toastEl = null, toastTimer = null;
  function toast(text, ms) {
    if (window.top !== window) return;
    if (!toastEl) {
      const host = document.createElement('div');
      host.setAttribute('translate', 'no');
      host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;right:16px;bottom:16px;';
      const sh = host.attachShadow({ mode: 'closed' });
      toastEl = document.createElement('div');
      toastEl.style.cssText = 'font:500 13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#fff;background:#1f2430;padding:10px 14px;border-radius:10px;box-shadow:0 6px 24px rgba(0,0,0,.25);max-width:320px;';
      sh.appendChild(toastEl);
      (document.body || document.documentElement).appendChild(host);
      toastEl._host = host;
    }
    toastEl.textContent = text;
    toastEl._host.style.display = 'block';
    clearTimeout(toastTimer);
    if (ms) toastTimer = setTimeout(() => { toastEl._host.style.display = 'none'; }, ms);
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || window.top !== window) return false;
    if (msg.type === 'getState') {
      sendResponse({ host: location.hostname, active, showingOriginal, settingsOn, lang: hanLang });
      return false;
    }
    if (msg.type === 'toggleOriginal') {
      showingOriginal ? showTranslation() : showOriginal();
      broadcastFrames();
      sendResponse({ showingOriginal });
      return false;
    }
    if (msg.type === 'translateNow') {
      // Manual override for pages below the automatic threshold.
      if (!settingsOn) { sendResponse({ ok: false }); return false; }
      active = true; showingOriginal = false;
      hanLang = pickHanLang(sampleStats());
      scan(document.documentElement);
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });

  // Keep child frames in step with "show original".
  function broadcastFrames() {
    for (const f of document.querySelectorAll('iframe')) {
      try { f.contentWindow.postMessage({ __cjkTranslator: showingOriginal ? 'original' : 'english' }, '*'); } catch (_) {}
    }
  }
  if (window.top !== window) {
    window.addEventListener('message', (e) => {
      const d = e.data && e.data.__cjkTranslator;
      if (d === 'original' && !showingOriginal) showOriginal();
      if (d === 'english' && showingOriginal) showTranslation();
    });
  }

  // ---------- settings ----------
  async function applySettings() {
    const s = await chrome.storage.local.get(['enabled', 'blockedSites']);
    const on = s.enabled !== false && !(s.blockedSites || []).includes(location.hostname);
    if (on === settingsOn) return;
    settingsOn = on;
    if (on) {
      showingOriginal = false;
      if (active) showTranslation(); else tryActivate();
    } else if (active) {
      showOriginal();
      showingOriginal = false;
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.enabled || changes.blockedSites)) applySettings();
  });

  watchRoot(document.documentElement);
  applySettings();
})();
