// Meaning-based text matching, fully offline. A small sentence-embedding model
// (all-MiniLM-L6-v2, ~23 MB, downloaded once) turns text into "meaning vectors", so
// "recorded performance by a band" matches "college music club live concert cover"
// even though they share no words.

import { env, pipeline } from '../vendor/transformers.min.js';

env.allowLocalModels = false;
env.backends.onnx.wasm.wasmPaths = {
  mjs: chrome.runtime.getURL('vendor/ort-wasm-simd-threaded.asyncify.mjs'),
  wasm: chrome.runtime.getURL('vendor/ort-wasm-simd-threaded.asyncify.wasm'),
};
// Several threads need a cross-origin-isolated page (the manifest asks for it); else fall back to one.
env.backends.onnx.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 2) / 2))) : 1;

const MODEL = 'Xenova/all-MiniLM-L6-v2';
let embedder = null;

export function loadSemantic() {
  embedder ||= pipeline('feature-extraction', MODEL, { dtype: 'q8', device: 'wasm' });
  embedder.catch(() => (embedder = null));
  return embedder;
}

// Embeddings are remembered by text, so refining a search doesn't re-read the same videos.
const memo = new Map();

async function embed(texts) {
  const run = await embedder;
  const missing = [...new Set(texts.filter((t) => !memo.has(t)))];
  for (let i = 0; i < missing.length; i += 32) {
    const batch = missing.slice(i, i + 32);
    const vecs = (await run(batch, { pooling: 'mean', normalize: true })).tolist();
    batch.forEach((t, j) => memo.set(t, vecs[j]));
  }
  const out = texts.map((t) => memo.get(t));
  if (memo.size > 5000) memo.clear(); // keep memory bounded (after reading what we need)
  return out;
}

// Scores each video 0-100 for how close its text is *in meaning* to what the user wants.
// Looks at the title, the start of the description and the comments separately and
// keeps the best, so one long off-topic description can't drown a good title.
export async function semanticScores(want, videos, { quick = false } = {}) {
  const [wantVec] = await embed([want]);
  const chunks = [];
  const owner = [];
  videos.forEach((v, i) => {
    const desc = (v.details?.description || v.snippet || '').replace(/\s+/g, ' ').slice(0, 400);
    // Quick pass (many videos, titles only): one chunk each. Full pass adds description and comments.
    const parts = quick
      ? [`${v.title}. ${v.channel || ''} ${desc.slice(0, 120)}`]
      : [
          `${v.title}. ${v.channel || v.details?.author || ''}`,
          `${v.title}. ${desc}`,
          v.comments?.length ? `${v.title}. ${v.comments.slice(0, 8).join(' ').slice(0, 400)}` : null,
          v.transcript?.text ? `${v.title}. ${v.transcript.text.slice(0, 500)}` : null,
        ].filter(Boolean);
    for (const p of parts) {
      chunks.push(p);
      owner.push(i);
    }
  });

  const best = new Array(videos.length).fill(0);
  const vecs = await embed(chunks);
  vecs.forEach((vec, j) => {
    const k = owner[j];
    best[k] = Math.max(best[k], dot(wantVec, vec));
  });
  // MiniLM cosine: ~0.15 unrelated, ~0.4 same topic, 0.6+ very close.
  return best.map((c) => Math.round(Math.max(0, Math.min(1, (c - 0.15) / 0.5)) * 100));
}

function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}
