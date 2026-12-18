// Engine host: loads the bundled models, runs a small pool of engine workers,
// and keeps a translation cache so repeated text (menus, buttons) is instant.
/* global MODELS */

const LANG_NAMES = { ko: 'Korean', ja: 'Japanese', 'zh-Hans': 'Chinese (Simplified)', 'zh-Hant': 'Chinese (Traditional)' };
// Each worker holds its own copy of a model (~150 MB of memory per language), so cap the count.
const WORKER_COUNT = Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 2) / 3)));
const MAX_CACHE_TEXT = 1000;

// ---------- IndexedDB ----------
const dbReady = new Promise((resolve, reject) => {
  const req = indexedDB.open('cjk-translator', 1);
  req.onupgradeneeded = () => { req.result.createObjectStore('cache'); };
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

async function idb(store, mode, fn) {
  const db = await dbReady;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const result = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(result && 'result' in result ? result.result : result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

async function idbGetMany(store, keys) {
  const db = await dbReady;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const os = tx.objectStore(store);
    const out = new Array(keys.length);
    keys.forEach((k, i) => { const r = os.get(k); r.onsuccess = () => { out[i] = r.result; }; });
    tx.oncomplete = () => resolve(out);
    tx.onerror = () => reject(tx.error);
  });
}

// ---------- Model files (bundled inside the extension) ----------
const fileCache = {};
function getModelFiles(lang) {
  if (!fileCache[lang]) {
    fileCache[lang] = (async () => {
      const files = {};
      await Promise.all(Object.entries(MODELS[lang]).map(async ([type, f]) => {
        files[type] = await (await fetch(chrome.runtime.getURL(f.path))).arrayBuffer();
      }));
      return files;
    })().catch(err => { delete fileCache[lang]; throw err; });
    // Drop the raw bytes once every engine has its own copy.
    fileCache[lang].then(() => setTimeout(() => { delete fileCache[lang]; }, 60000));
  }
  return fileCache[lang];
}

// ---------- Worker pool ----------
let wasmBytes = null;
async function getWasm() {
  if (!wasmBytes) wasmBytes = await (await fetch(chrome.runtime.getURL('vendor/bergamot.wasm'))).arrayBuffer();
  return wasmBytes;
}

// One worker = one engine holding ONE language model. (A wasm engine is capped at 2 GB of
// memory, so several big models in one worker eventually run out.)
class Engine {
  constructor(lang) {
    this.lang = lang;
    this.queue = [];
    this.busy = false;
    this.loadedDone = false;
    this.start();
  }
  start() {
    this.worker = new Worker('engine-worker.js');
    this.seq = 0;
    this.calls = new Map();
    this.worker.onmessage = (e) => {
      const { id, result, error, broken } = e.data;
      const c = this.calls.get(id);
      if (!c) return;
      this.calls.delete(id);
      error ? c.reject(new Error(error)) : c.resolve({ result, broken });
    };
    this.worker.onerror = () => this.restart();
    this.ready = (async () => {
      const wasm = await getWasm();
      await this.call({ type: 'init', wasm: wasm.slice(0) });
      const files = await getModelFiles(this.lang);
      const copies = {};
      for (const [t, b] of Object.entries(files)) copies[t] = b.slice(0);
      await this.call({ type: 'load', lang: this.lang, files: copies, modelName: MODELS[this.lang].model.name }, Object.values(copies));
      this.loadedDone = true;
    })();
    this.ready.catch(() => {});
  }
  restart() {
    this.loadedDone = false;
    try { this.worker.terminate(); } catch (_) {}
    for (const c of this.calls.values()) c.reject(new Error('Translation engine restarted'));
    this.start();
  }
  terminate() { try { this.worker.terminate(); } catch (_) {} }
  call(msg, transfer) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      this.calls.set(id, { resolve, reject });
      this.worker.postMessage({ ...msg, id }, transfer || []);
    });
  }
  // Jobs wait here (not in the worker) so on-screen text can jump ahead of background text.
  enqueue(texts, high) {
    return new Promise((resolve, reject) => {
      const job = { texts, high, resolve, reject };
      if (high) {
        const i = this.queue.findIndex(j => !j.high);
        i < 0 ? this.queue.push(job) : this.queue.splice(i, 0, job);
      } else this.queue.push(job);
      this.pump();
    });
  }
  async pump() {
    if (this.busy || !this.queue.length) return;
    const job = this.queue.shift();
    this.busy = true;
    try {
      await this.ready;
      const { result, broken } = await this.call({ type: 'translate', lang: this.lang, texts: job.texts, html: true });
      job.resolve(result);
      if (broken) this.restart(); // the engine hit an internal error: start a fresh one
    } catch (err) {
      job.reject(err);
      this.restart();
    } finally { this.busy = false; this.pump(); }
  }
  get load() { return this.queue.length + (this.busy ? 1 : 0); }
}

// Each language gets its own small pool of workers, started when first needed and
// shut down after 10 idle minutes to give the memory back.
const pools = new Map(); // engine language -> { engines, lastUsed }
function getPool(lang) {
  let p = pools.get(lang);
  if (!p) {
    p = { engines: Array.from({ length: WORKER_COUNT }, () => new Engine(lang)), lastUsed: Date.now() };
    pools.set(lang, p);
  }
  p.lastUsed = Date.now();
  try { localStorage.setItem('lastLang', lang); } catch (_) {}
  return p;
}
setInterval(() => {
  for (const [lang, p] of pools) {
    if (Date.now() - p.lastUsed > 10 * 60 * 1000 && p.engines.every(e => !e.load)) {
      p.engines.forEach(e => e.terminate());
      pools.delete(lang);
    }
  }
}, 60 * 1000);

// ---------- Translation with cache ----------
const memCache = new Map();
const cacheKey = (lang, t) => 'h3\u0001' + lang + '\u0001' + t;
const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;

async function translate(lang, texts, high) {
  // Traditional Chinese is converted to Simplified and run through the (stronger) Simplified model.
  const engineLang = lang === 'zh-Hant' ? 'zh-Hans' : lang;
  const prep = lang === 'zh-Hant' ? toSimplified : (s) => s;
  if (!MODELS[engineLang]) throw new Error('Unsupported language: ' + lang);
  const out = new Array(texts.length).fill(null);
  const missing = [];
  texts.forEach((t, i) => {
    const hit = memCache.get(cacheKey(lang, t));
    if (hit !== undefined) out[i] = hit; else missing.push(i);
  });
  if (!missing.length) return out;
  const stored = await idbGetMany('cache', missing.map(i => cacheKey(lang, texts[i])));
  const still = [];
  missing.forEach((i, j) => {
    if (stored[j] !== undefined) { out[i] = stored[j]; memCache.set(cacheKey(lang, texts[i]), stored[j]); }
    else still.push(i);
  });
  if (!still.length) return out;

  const engines = getPool(engineLang).engines;
  const uniq = [...new Set(still.map(i => texts[i]))];
  // Spread the work over the workers, balanced by text length.
  let parts = [uniq];
  if (uniq.length > 1 && engines.length > 1) {
    const n = Math.min(engines.length, uniq.length);
    parts = Array.from({ length: n }, () => []);
    const sizes = new Array(n).fill(0);
    for (const t of [...uniq].sort((a, b) => b.length - a.length)) {
      const k = sizes.indexOf(Math.min(...sizes));
      parts[k].push(t); sizes[k] += t.length;
    }
  }
  const byLoad = [...engines].sort((a, b) => a.load - b.load);
  const results = new Map();
  await Promise.all(parts.map(async (part, k) => {
    const prepped = part.map(prep);
    const tr = await byLoad[k].enqueue(prepped, high);
    part.forEach((t, j) => {
      let s = tr[j];
      if (typeof s === 'string') s = s.replace(/\uFFFD/g, '');
      // An answer identical to a CJK input means the engine failed: don't keep it.
      if (typeof s !== 'string' || (s === prepped[j] && CJK.test(s))) s = null;
      results.set(t, s);
    });
  }));
  still.forEach(i => { out[i] = results.get(texts[i]); });
  idb('cache', 'readwrite', os => {
    for (const [t, tr] of results) {
      if (tr == null) continue;
      memCache.set(cacheKey(lang, t), tr);
      if (t.length <= MAX_CACHE_TEXT) os.put(tr, cacheKey(lang, t));
    }
  }).catch(() => {});
  if (memCache.size > 50000) memCache.clear();
  return out;
}

function status() {
  const langs = {};
  for (const lang of Object.keys(LANG_NAMES)) {
    const p = pools.get(lang === 'zh-Hant' ? 'zh-Hans' : lang);
    langs[lang] = { name: LANG_NAMES[lang], loaded: !!p && p.engines.some(e => e.loadedDone) };
  }
  return { langs };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target !== 'offscreen') return false;
  (async () => {
    if (msg.type === 'translate') return { translations: await translate(msg.lang, msg.texts, !!msg.high) };
    if (msg.type === 'status') return status();
    return { error: 'unknown message' };
  })().then(sendResponse, err => sendResponse({ error: String(err && err.message || err) }));
  return true;
});

// Warm up the language used last, so the first page after starting Brave is quick.
try { const last = localStorage.getItem('lastLang'); if (last && MODELS[last]) getPool(last); } catch (_) {}
