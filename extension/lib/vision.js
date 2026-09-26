// "Looks inside" videos: takes preview frames from across each video and asks a small
// image AI (OpenAI CLIP, run locally with transformers.js) what each frame shows.
// The model (~150 MB) downloads once from Hugging Face for free, then is cached by the
// browser. Everything runs on this computer.

import {
  env,
  AutoTokenizer,
  AutoProcessor,
  CLIPTextModelWithProjection,
  CLIPVisionModelWithProjection,
  RawImage,
} from '../vendor/transformers.min.js';
import { storyboardFrames, health } from './youtube.js';
import { parseIntent } from './intent.js';

env.allowLocalModels = false;
env.backends.onnx.wasm.wasmPaths = {
  mjs: chrome.runtime.getURL('vendor/ort-wasm-simd-threaded.asyncify.mjs'),
  wasm: chrome.runtime.getURL('vendor/ort-wasm-simd-threaded.asyncify.wasm'),
};
// Several threads need a cross-origin-isolated page (the manifest asks for it); else fall back to one.
env.backends.onnx.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 2) / 2))) : 1;

const MODEL = 'Xenova/clip-vit-base-patch32';
const FRAMES_PER_VIDEO = 8;

// What a frame can look like. Keys are used below; names are shown to the user.
const CONCEPTS = [
  { key: 'band_stage', name: 'band on stage', prompt: 'a photo of a band performing live on stage with guitars and drums' },
  { key: 'singer_stage', name: 'singer on stage', prompt: 'a photo of a singer performing on a stage with a microphone and stage lights' },
  { key: 'crowd', name: 'concert crowd', prompt: 'a photo of a crowd of people watching a concert' },
  { key: 'orchestra', name: 'orchestra', prompt: 'a photo of an orchestra of many musicians playing on stage' },
  { key: 'musician_home', name: 'musician at home', prompt: 'a photo of a musician playing an instrument at home' },
  { key: 'singer_room', name: 'singing in a room', prompt: 'a photo of a person singing into a microphone in a room' },
  { key: 'dance', name: 'dancing', prompt: 'a photo of people dancing' },
  { key: 'movie', name: 'movie scene', prompt: 'a scene from a Bollywood movie with actors' },
  { key: 'lyrics', name: 'lyrics on screen', prompt: 'song lyrics written as text on a plain background' },
  { key: 'still', name: 'still picture', prompt: 'a poster or album cover with text' },
  { key: 'talking', name: 'person talking', prompt: 'a person talking to the camera' },
];

const STAGE = ['band_stage', 'singer_stage', 'crowd', 'orchestra'];
const PLAYING = [...STAGE, 'musician_home', 'singer_room'];

// For each thing the user asked for, which frame types count as evidence.
const ASPECT_CONCEPTS = {
  live: STAGE,
  performance: PLAYING,
  band: ['band_stage', 'orchestra'],
  cover: PLAYING,
  unplugged: PLAYING,
  instrumental: PLAYING,
  orchestra: ['orchestra'],
  piano: ['musician_home', 'band_stage', 'orchestra', 'singer_stage'],
  guitar: ['musician_home', 'band_stage', 'singer_stage'],
  violin: ['musician_home', 'orchestra', 'band_stage'],
  flute: ['musician_home', 'orchestra', 'band_stage'],
  drums: ['band_stage', 'musician_home'],
  dance: ['dance'],
  lyrics: ['lyrics'],
  reaction: ['talking'],
  tutorial: ['talking', 'musician_home'],
  college: [...STAGE, 'dance'],
  wedding: [...STAGE, 'dance'],
  'movie scene': ['movie'],
};

const AVOID_WORDS = {
  movie: ['movie', 'film', 'scene', 'original'],
  lyrics: ['lyrics', 'lyrical', 'lyric'],
  still: ['poster', 'picture', 'still', 'static', 'image'],
  talking: ['reaction', 'talking', 'vlog'],
};

const byKey = Object.fromEntries(CONCEPTS.map((c) => [c.key, c]));
const promptsOf = (keys) => keys.map((k) => byKey[k].prompt);

// What to look for in frames, from the offline understanding. null if nothing visual was asked.
// Shape: { groups: [{ label, prompts }], avoid: [prompts] }
export function visualTargets(intent) {
  const aspects = intent.aspects.filter((a) => ASPECT_CONCEPTS[a.label]);
  // A described video: compare frames with the whole description as well.
  const described = intent.descriptive ? [{ label: 'your description', prompts: [photo(intent.want)], name: 'your description' }] : [];
  if (!aspects.length && !described.length) return null;

  const wanted = new Set(aspects.flatMap((a) => ASPECT_CONCEPTS[a.label]));
  const avoid = new Set();
  const performing = [...wanted].some((c) => PLAYING.includes(c));
  if (performing) ['movie', 'lyrics', 'still'].forEach((c) => avoid.add(c));
  for (const [concept, words] of Object.entries(AVOID_WORDS)) {
    if (intent.avoid.some((w) => words.includes(w))) avoid.add(concept);
  }
  for (const c of wanted) avoid.delete(c);
  return {
    weak: described.length > 0,
    groups: [...described, ...aspects.map((a) => ({ label: a.label, prompts: promptsOf(ASPECT_CONCEPTS[a.label]) }))],
    avoid: promptsOf([...avoid]),
  };
}

// Picks what to look for. With Gemini, its requirements ("performed by a band", "live") are
// mapped onto our tested frame types, which tell a stage band from a bedroom drum cover far
// better than free-form captions. Gemini's own frame descriptions are used when nothing maps.
export function targetsFor(intent) {
  const g = intent.gemini;
  if (!g) return visualTargets(intent);
  if (!intent.descriptive) {
    const aspects = parseIntent((g.must || []).join(', ')).aspects;
    const t = aspects.length && visualTargets({ ...intent, aspects, descriptive: false });
    if (t) return t;
  }
  return geminiTargets({ ...g, descriptive: intent.descriptive });
}

// From Gemini's understanding: it describes the right/wrong frames in its own words.
function geminiTargets(understood) {
  const looks = (understood.looksLike || []).filter(Boolean).slice(0, 4);
  if (!looks.length) return null;
  return {
    groups: [{ label: 'looks right', prompts: looks.map(photo) }],
    // Frames can only loosely confirm a described scene; don't let them dominate.
    weak: !!understood.descriptive,
    avoid: (understood.notLooksLike || []).filter(Boolean).slice(0, 4).map(photo),
  };
}

const photo = (s) => (/^(a|an) (photo|picture|scene)/i.test(s) ? s : `a photo of ${s.replace(/^(a|an|the)\s+/i, (m) => m.toLowerCase())}`);

let model = null;

// Loads (downloading once) the image AI. onProgress(fraction 0..1).
export function loadVision(onProgress) {
  model ||= (async () => {
    const files = new Map();
    const progress_callback = (e) => {
      if (e.status === 'progress' && e.total) {
        files.set(e.file, { loaded: e.loaded, total: e.total });
        let loaded = 0;
        let total = 0;
        for (const f of files.values()) {
          loaded += f.loaded;
          total += f.total;
        }
        onProgress?.(loaded / total);
      }
    };
    const opts = { dtype: 'q8', device: 'wasm', progress_callback };
    const [tokenizer, processor, textModel, visionModel] = await Promise.all([
      AutoTokenizer.from_pretrained(MODEL),
      AutoProcessor.from_pretrained(MODEL),
      CLIPTextModelWithProjection.from_pretrained(MODEL, opts),
      CLIPVisionModelWithProjection.from_pretrained(MODEL, opts),
    ]);
    return { tokenizer, processor, textModel, visionModel };
  })();
  model.catch(() => (model = null));
  return model;
}

const textCache = new Map();
export const timing = []; // [fetch+crop, preprocess, model] ms per inspected video (for tuning)

async function textEmbeddings(prompts) {
  const { tokenizer, textModel } = await model;
  const missing = prompts.filter((p) => !textCache.has(p));
  if (missing.length) {
    const tokens = tokenizer(missing, { padding: true, truncation: true });
    const { text_embeds } = await textModel(tokens);
    text_embeds.tolist().forEach((e, i) => textCache.set(missing[i], unit(e)));
  }
  return prompts.map((p) => textCache.get(p));
}

// The full label set for a search: what we want, what we don't, plus general "other"
// frame types so every frame has somewhere sensible to go. Background labels that mean
// the same as a wanted/avoided one are dropped so they don't split its votes.
async function labelSet(targets) {
  const wanted = targets.groups.flatMap((g) => g.prompts);
  const chosen = [...new Set([...wanted, ...targets.avoid])];
  const chosenEmb = await textEmbeddings(chosen);
  const background = [];
  for (const c of CONCEPTS) {
    if (chosen.includes(c.prompt)) continue;
    const [e] = await textEmbeddings([c.prompt]);
    if (chosenEmb.every((x) => dot(x, e) < 0.9)) background.push(c.prompt);
  }
  const prompts = [...chosen, ...background];
  return { prompts, emb: await textEmbeddings(prompts) };
}

// Looks at one video. Returns { score 0-100, summary, frames, aspectHits } or null if no frames.
export async function inspectVideo(video, targets) {
  const { processor, visionModel } = await model;
  targets.labels ||= await labelSet(targets);
  const { prompts, emb } = targets.labels;

  const frames = framesFor(video);

  const t0 = performance.now();
  const images = (await Promise.all(frames.map(cropFrame))).filter(Boolean);
  if (!images.length) return null;
  const t1 = performance.now();

  const inputs = await processor(images);
  const t2 = performance.now();
  const { image_embeds } = await visionModel(inputs);
  const t3 = performance.now();
  timing.push([t1 - t0, t2 - t1, t3 - t2]);
  const probs = image_embeds.tolist().map((e) => {
    const u = unit(e);
    return softmax(emb.map((t) => 100 * dot(u, t)));
  });

  const idx = new Map(prompts.map((p, i) => [p, i]));
  const mass = (p, list) => list.reduce((s, x) => s + p[idx.get(x)], 0);
  const n = probs.length;

  // How many frames clearly show each requested thing.
  const aspectHits = targets.groups.map((g) => ({
    label: g.label,
    hits: probs.filter((p) => mass(p, g.prompts) >= 0.5).length,
  }));
  const badHits = targets.avoid.length ? probs.filter((p) => mass(p, targets.avoid) >= 0.5).length : 0;

  const want = aspectHits.reduce((s, a) => s + a.hits / n, 0) / aspectHits.length;
  const score = Math.round(Math.max(0, Math.min(100, 100 * want - 70 * (badHits / n))));

  // Human summary: the most common frame types.
  const counts = new Map();
  for (const p of probs) {
    const top = labelName(prompts[p.indexOf(Math.max(...p))], targets);
    counts.set(top, (counts.get(top) || 0) + 1);
  }
  const summary = [...counts]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([name, c]) => `${name} in ${c}/${n} frames`)
    .join(' · ');

  // For smart mode: all frames in one small picture, so Gemini can look at them itself.
  const strip = targets.strips ? await makeStrip(frames).catch(() => null) : null;

  return { score, summary, frames: n, aspectHits, badHits, weak: !!targets.weak, strip };
}

// Tiles the frames into one JPEG (4 per row, in time order). Returns base64, no prefix.
async function makeStrip(frames) {
  const cols = Math.min(4, frames.length);
  const rows = Math.ceil(frames.length / cols);
  const { width: w, height: h } = frames[0];
  const canvas = new OffscreenCanvas(cols * w, rows * h);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    const bmp = await sheets.get(f.url)?.catch(() => null);
    if (bmp) ctx.drawImage(bmp, f.x, f.y, f.width, f.height, (i % cols) * w, Math.floor(i / cols) * h, w, h);
  }
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// Short name for a label: our own concepts have one; Gemini's descriptions are shortened.
function labelName(prompt, targets) {
  const c = CONCEPTS.find((x) => x.prompt === prompt);
  if (c) return c.name;
  const g = targets.groups.find((x) => x.name && x.prompts.includes(prompt));
  if (g) return g.name;
  const s = prompt.replace(/^a (photo|picture) of /i, '');
  return s.length > 48 ? `${s.slice(0, 46)}…` : s;
}

const sheets = new Map();

function framesFor(video) {
  const sb = video.details?.storyboard;
  return sb
    ? storyboardFrames(sb, FRAMES_PER_VIDEO)
    : [{ url: `https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`, x: 0, y: 45, width: 480, height: 270 }];
}

function sheetBitmap(url) {
  if (!sheets.has(url)) {
    sheets.set(
      url,
      fetch(url).then((r) => {
        if (!r.ok) throw new Error(r.status);
        return r.blob().then((b) => createImageBitmap(b));
      })
    );
  }
  return sheets.get(url);
}

// Downloads the preview images of these videos in the background (several at a time), so
// they're ready by the time the image AI gets to each video instead of being fetched one by one.
export function prefetch(videos, concurrency = 6) {
  const urls = [...new Set(videos.flatMap((v) => framesFor(v).map((f) => f.url)))];
  const queue = [...urls];
  for (let i = 0; i < Math.min(concurrency, queue.length); i++) {
    (async () => {
      while (queue.length) await sheetBitmap(queue.shift()).catch(() => {});
    })();
  }
}

async function cropFrame(f) {
  try {
    const bmp = await sheetBitmap(f.url);
    health.ok('frames');
    const canvas = new OffscreenCanvas(f.width, f.height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bmp, f.x, f.y, f.width, f.height, 0, 0, f.width, f.height);
    const { data } = ctx.getImageData(0, 0, f.width, f.height);
    return new RawImage(data, f.width, f.height, 4).rgb();
  } catch (e) {
    health.fail('frames', e);
    sheets.delete(f.url);
    return null;
  }
}

// Frees cached sprite sheets between searches.
export function clearFrameCache() {
  for (const p of sheets.values()) p.then((b) => b.close?.()).catch(() => {});
  sheets.clear();
}

function unit(v) {
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}

function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

function softmax(xs) {
  const m = Math.max(...xs);
  const e = xs.map((x) => Math.exp(x - m));
  const s = e.reduce((a, b) => a + b, 0);
  return e.map((x) => x / s);
}
