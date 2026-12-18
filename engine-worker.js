// One translation engine (Bergamot / Marian, compiled to wasm). Runs in a web worker.
/* global loadBergamot */
importScripts('vendor/bergamot-translator.js');

const ALIGN = { model: 256, lex: 64, vocab: 64, srcvocab: 64, trgvocab: 64 };
let B = null;
let service = null;
const models = {};

function textConfig(o) {
  const indent = '            ';
  return '\n' + Object.entries(o).map(([k, v]) => `${indent}${k}: ${v}\n`).join('') + indent;
}

function initWasm(wasmBinary) {
  return new Promise((resolve, reject) => {
    const b = loadBergamot({
      INITIAL_MEMORY: 41943040,
      print() {}, printErr() {},
      onAbort() { reject(new Error('Could not start the translation engine.')); },
      onRuntimeInitialized() { Promise.resolve().then(() => resolve(b)); },
      wasmBinary
    });
  });
}

function buildModel(lang, files, modelName) {
  const mem = {};
  for (const [type, buf] of Object.entries(files)) {
    const m = new B.AlignedMemory(buf.byteLength, ALIGN[type]);
    m.getByteArrayView().set(new Uint8Array(buf));
    mem[type] = m;
  }
  const vocabs = new B.AlignedMemoryList();
  if (mem.vocab) vocabs.push_back(mem.vocab);
  else { vocabs.push_back(mem.srcvocab); vocabs.push_back(mem.trgvocab); }
  const config = textConfig({
    'beam-size': '1', normalize: '1.0', 'word-penalty': '0', 'max-length-break': '128',
    'mini-batch-words': '1024', workspace: '128', 'max-length-factor': '2.0', 'skip-cost': 'true',
    'cpu-threads': '0', quiet: 'true', 'quiet-translation': 'true',
    'gemm-precision': modelName.endsWith('intgemm8.bin') ? 'int8shiftAll' : 'int8shiftAlphaAll',
    alignment: 'soft'
  });
  return new B.TranslationModel(lang, 'en', config, mem.model, mem.lex || null, vocabs, null);
}

function translateMany(model, texts, html) {
  const msgs = new B.VectorString();
  const opts = new B.VectorResponseOptions();
  for (const t of texts) {
    msgs.push_back(t);
    opts.push_back({ qualityScores: false, alignment: !!html, html: !!html });
  }
  let res;
  try {
    res = service.translate(model, msgs, opts);
    const out = [];
    for (let i = 0; i < res.size(); i++) out.push(res.get(i).getTranslatedText());
    return out;
  } finally {
    msgs.delete(); opts.delete(); if (res) res.delete();
  }
}

self.onmessage = async (e) => {
  const { id, type } = e.data;
  try {
    let result = true;
    if (type === 'init') {
      B = await initWasm(e.data.wasm);
      service = new B.BlockingService({ cacheSize: 0 });
    } else if (type === 'load') {
      if (!models[e.data.lang]) models[e.data.lang] = buildModel(e.data.lang, e.data.files, e.data.modelName);
    } else if (type === 'translate') {
      const model = models[e.data.lang];
      const texts = e.data.texts;
      try {
        result = translateMany(model, texts, e.data.html);
      } catch (err) {
        // One bad string can sink the batch: retry one by one. A string that still fails comes
        // back as null, and the engine asks to be replaced.
        let broken = false;
        result = texts.map(t => { try { return translateMany(model, [t], e.data.html)[0]; } catch (_) { broken = true; return null; } });
        self.postMessage({ id, result, broken });
        return;
      }
    }
    self.postMessage({ id, result });
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message || err) });
  }
};
