// Optional "smart mode": Google Gemini with the user's own FREE API key
// (aistudio.google.com -> Get API key; no card, no billing, so it can't charge anything).
// Each search makes 2 calls: one to understand the request, one to judge the candidates.

const API = 'https://generativelanguage.googleapis.com/v1beta';
const FALLBACK_MODELS = ['gemini-2.5-flash', 'gemini-2.5-flash-lite'];

export async function getKey() {
  const { geminiKey } = await chrome.storage.local.get('geminiKey');
  return geminiKey || '';
}

export async function setKey(key) {
  await chrome.storage.local.set({ geminiKey: key.trim() });
  modelCache = null;
}

let modelCache = null;

// Picks the newest stable "flash" models this key can use (names change over time).
async function models(key) {
  if (modelCache) return modelCache;
  try {
    const res = await fetch(`${API}/models?pageSize=200`, { headers: { 'x-goog-api-key': key } });
    if (res.ok) {
      const { models: list = [] } = await res.json();
      const flash = list
        .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
        .map((m) => m.name.replace('models/', ''))
        .filter((n) => /^gemini-\d+(\.\d+)?-flash(-lite)?$/.test(n))
        .sort((a, b) => version(b) - version(a) || a.length - b.length); // newest first, non-lite first
      if (flash.length) return (modelCache = flash.slice(0, 3));
    }
  } catch {
    // fall through
  }
  return FALLBACK_MODELS;
}

function version(name) {
  return parseFloat(name.match(/gemini-(\d+(\.\d+)?)/)[1]);
}

// Checks a key works. Returns { ok, message }.
export async function testKey(key) {
  try {
    const out = await call(key, 'Reply with {"ok":true}', { type: 'OBJECT', properties: { ok: { type: 'BOOLEAN' } } });
    return { ok: !!out.ok, message: 'Key works. Smart mode is on.' };
  } catch (e) {
    return { ok: false, message: e.message };
  }
}

// `prompt` is text, or an array of parts (text and images) for multimodal requests.
async function call(key, prompt, schema) {
  const parts = typeof prompt === 'string' ? [{ text: prompt }] : prompt;
  let lastErr;
  for (const model of await models(key)) {
    const res = await fetch(`${API}/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: { temperature: 0.2, responseMimeType: 'application/json', responseSchema: schema },
      }),
    });
    if (res.ok) {
      const data = await res.json();
      const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
      return JSON.parse(text);
    }
    const err = await res.json().catch(() => ({}));
    const msg = err.error?.message || `HTTP ${res.status}`;
    if (res.status === 400 && /api key/i.test(msg)) throw new Error('That key is not valid. Copy it again from aistudio.google.com.');
    if (res.status === 403) throw new Error('This key is not allowed to use Gemini. Create a new key in aistudio.google.com.');
    // 429 = this model's free quota used up for now; 404/5xx = try the next model.
    lastErr = new Error(res.status === 429 ? 'Free Gemini limit reached for now; using offline mode.' : msg);
  }
  throw lastErr;
}

const UNDERSTAND_SCHEMA = {
  type: 'OBJECT',
  properties: {
    subject: { type: 'STRING', description: 'The song / show / topic name, correctly spelled. Empty if none.' },
    want: { type: 'STRING', description: 'One clear sentence describing the exact video they want.' },
    must: { type: 'ARRAY', items: { type: 'STRING' }, description: 'Short requirements, e.g. "live", "performed by a band".' },
    avoid: { type: 'ARRAY', items: { type: 'STRING' }, description: 'Kinds of videos that would be wrong.' },
    looksLike: { type: 'ARRAY', items: { type: 'STRING' }, description: '2-4 short photo descriptions of frames from the RIGHT video.' },
    notLooksLike: { type: 'ARRAY', items: { type: 'STRING' }, description: '2-4 short photo descriptions of frames from WRONG videos.' },
    queries: { type: 'ARRAY', items: { type: 'STRING' }, description: '5-8 YouTube searches.' },
  },
  required: ['subject', 'want', 'must', 'avoid', 'looksLike', 'notLooksLike', 'queries'],
};

// `feedback` = lines like 'more like "Title" by Channel' / 'not this: solo singer' from earlier results.
export async function understand(key, need, feedback = []) {
  const fb = feedback.length
    ? `\nThey have already seen results and gave this feedback. Obey it — it overrides the first request where they conflict:\n${feedback.map((f) => `- ${f}`).join('\n')}\n`
    : '';
  const prompt = `Someone typed this while trying to find a YouTube video. It may be vague, misspelled or in Hinglish:

"${need}"
${fb}
Work out what they really mean — the actual video they have in mind — not just the words they typed.
- Fix misspelled names (e.g. "dastann e om shnait om" = the song "Dastaan-E-Om Shanti Om").
- If they describe a video without naming it (e.g. "that viral cat video where..."), infer the likely name/topic.
- "queries": searches that real uploaders' titles would match. Use different phrasings, spellings and the words
  such uploads usually carry (e.g. "live", "cover", "college fest", "unplugged"). Keep each under 8 words.
- "looksLike" / "notLooksLike": describe what you'd SEE in frames, like photo captions
  (e.g. "a band playing guitars and drums on a stage", "a Bollywood movie scene with actors").`;
  return call(key, prompt, UNDERSTAND_SCHEMA);
}

const SHORTLIST_SCHEMA = {
  type: 'OBJECT',
  properties: {
    keep: {
      type: 'ARRAY',
      items: { type: 'INTEGER' },
      description: 'Numbers of the videos worth examining closely, best first. At most 25.',
    },
  },
  required: ['keep'],
};

// Cheap first pass over many candidates using titles alone: which are worth a close look?
// Returns an array of video ids, best first.
export async function shortlist(key, need, understood, videos, max = 25) {
  const list = videos
    .map((v, i) => `#${i + 1} ${v.title} | ${v.channel || '?'} | ${v.isShort ? 'Short' : v.length || '?'} | ${v.views || ''} | ${v.published || ''}`)
    .join('\n');
  const prompt = `The user typed: "${need}"
What they want: ${understood?.want || need}

Below are ${videos.length} YouTube search results (title | channel | length | views | age). Pick the ones that COULD be
exactly what they want and are worth examining closely. Skip clear mismatches (wrong song, wrong kind of video).
When unsure, keep it. Return at most ${max} numbers, best first.

${list}`;
  const out = await call(key, prompt, SHORTLIST_SCHEMA);
  const seen = new Set();
  return (out.keep || [])
    .map((n) => videos[n - 1]?.id)
    .filter((id) => id && !seen.has(id) && seen.add(id))
    .slice(0, max);
}

const JUDGE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    results: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          n: { type: 'INTEGER' },
          score: { type: 'INTEGER', description: '0 = wrong video, 10 = exactly what they want' },
          reason: { type: 'STRING', description: 'Max 14 words. Mention what you saw in the frames when it matters.' },
        },
        required: ['n', 'score', 'reason'],
      },
    },
    moreQueries: {
      type: 'ARRAY',
      items: { type: 'STRING' },
      description: '3-5 NEW YouTube searches likely to find more videos like the best matches (use channel/event names, how those videos are titled). Empty if not useful.',
    },
  },
  required: ['results', 'moreQueries'],
};

// Rates candidates in one call, looking at each video's frames when available.
// Returns { verdicts: Map(id -> { score 0-10, reason }), moreQueries }.
export async function judge(key, need, understood, videos, withImages = true) {
  const parts = [
    {
      text: `The user typed: "${need}"
What they want: ${understood?.want || need}

Below are candidate YouTube videos. After each one's details there may be an image: 8 frames taken
evenly from start to end of that video (left to right, top to bottom). LOOK at the frames — they show
what the video really is, whatever the title claims.

Judge each: is it EXACTLY the video they want? Be strict about every requirement (e.g. real band vs a
singer with a backing track, live stage vs studio, fan cover vs original movie clip, right song).
Use the frames, title, channel, description, captions and comments together.`,
    },
  ];
  videos.forEach((v, i) => {
    const desc = (v.details?.description || v.snippet || '').replace(/\s+/g, ' ').slice(0, 300);
    const comments = (v.comments || []).slice(0, 5).map((c) => c.replace(/\s+/g, ' ').slice(0, 100)).join(' | ');
    const t = v.transcript;
    const captions = t
      ? `captions (${t.lang}${t.crowd ? `, ${t.crowd} applause/cheering marks` : ''}): ${t.text.slice(0, 200)} … ${t.text.slice(Math.floor(t.text.length / 2), Math.floor(t.text.length / 2) + 200)}`
      : '';
    parts.push({
      text: [
        `\n#${i + 1} ${v.title}`,
        `channel: ${v.channel || v.details?.author || '?'} · ${v.isShort ? 'YouTube Short' : `length: ${v.length || '?'}`} · ${v.views || ''} · ${v.published || ''}`,
        desc ? `description: ${desc}` : '',
        captions,
        comments ? `top comments: ${comments}` : '',
        v.vision?.strip && withImages ? `frames of #${i + 1}:` : v.vision ? `frames show (auto-detected): ${v.vision.summary}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    });
    if (v.vision?.strip && withImages) parts.push({ inlineData: { mimeType: 'image/jpeg', data: v.vision.strip } });
  });

  let out;
  try {
    out = await call(key, parts, JUDGE_SCHEMA);
  } catch (e) {
    // Some models/limits reject big image requests; try once more with text only.
    if (!withImages || /key|limit/i.test(e.message)) throw e;
    return judge(key, need, understood, videos, false);
  }
  const verdicts = new Map();
  for (const r of out.results || []) {
    const v = videos[r.n - 1];
    if (v) verdicts.set(v.id, { score: Math.max(0, Math.min(10, r.score)), reason: r.reason });
  }
  return { verdicts, moreQueries: (out.moreQueries || []).slice(0, 5) };
}
