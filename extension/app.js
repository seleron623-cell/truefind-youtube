import { searchYouTube, getVideoDetails, getComments, getTranscript, suggest, health } from './lib/youtube.js';
import { parseIntent, applyCorrection, fromGemini, seedPhrases, withSuggestions, withLikes } from './lib/intent.js';
import { scoreVideo } from './lib/score.js';
import { getKey, setKey, testKey, understand, shortlist, judge } from './lib/gemini.js';

const $ = (id) => document.getElementById(id);
const SHORTLIST = 26; // videos worth a close look (descriptions, comments, captions, frames)
const VISION_LIMIT = 30; // most videos we look inside
const JUDGE_LIMIT = 25; // videos Gemini double-checks (one request)
const POOL_LIMIT = 100; // most search results considered at all
const BEST = 60;
const MAYBE = 35;
const HISTORY_MAX = 15;

let models = null; // lazily imported { vision, semantic } modules
let runId = 0;
let last = null; // { need, intent, videos, problems } of the latest finished search
let pendingNot = null; // a video the user marked "Not this", waiting for a reason

// What the user has said about earlier results, kept while refining one search.
const state = { base: '', refinements: [], excluded: new Set() };
// Network evidence per video, kept across refinements so refining is fast.
const cache = new Map();

init();

async function init() {
  $('form').addEventListener('submit', (e) => {
    e.preventDefault();
    newSearch($('need').value.trim());
  });
  $('need').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      $('form').requestSubmit();
    }
  });
  $('refineForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('refineText').value.trim();
    if (!text) return;
    $('refineText').value = '';
    const r = pendingNot ? { kind: 'not', text, about: pendingNot.title } : { kind: 'note', text };
    pendingNot = null;
    resetRefinePlaceholder();
    refine(r);
  });
  $('saveKey').addEventListener('click', saveKey);
  $('removeKey').addEventListener('click', async () => {
    await setKey('');
    $('key').value = '';
    $('keyStatus').textContent = 'Key removed. Using offline mode.';
    showMode();
  });
  $('clearHistory').addEventListener('click', async () => {
    await store('history', []);
    showHistory();
  });
  $('copyReport').addEventListener('click', copyReport);
  for (const id of ['fDate', 'fLength', 'fShorts']) $(id).addEventListener('change', saveFilters);

  const key = await getKey();
  if (key) $('key').value = key;
  showMode();
  await loadFilters();
  showHistory();

  // Opened from the button on youtube.com. In the side panel the text arrives through storage;
  // in a tab (fallback) it arrives as ?q=.
  startFrom(new URLSearchParams(location.search).get('q'));
  takePendingQuery();
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.pendingQuery?.newValue) takePendingQuery();
  });
}

function startFrom(q) {
  if (q) {
    $('need').value = q;
    newSearch(q);
  } else {
    $('need').focus();
  }
}

async function takePendingQuery() {
  const pending = await load('pendingQuery', null);
  if (!pending || Date.now() - pending.t > 15000) return; // ignore stale ones
  try {
    await chrome.storage.local.remove('pendingQuery');
  } catch {
    // fine
  }
  startFrom(pending.q);
}

// ---------- settings, filters, history ----------

async function store(key, value) {
  try {
    await chrome.storage.local.set({ [key]: value });
  } catch (e) {
    console.warn('storage failed', e);
  }
}

async function load(key, fallback) {
  try {
    const got = await chrome.storage.local.get(key);
    return got[key] ?? fallback;
  } catch {
    return fallback;
  }
}

async function saveFilters() {
  await store('filters', { date: $('fDate').value, length: $('fLength').value, shorts: $('fShorts').value });
}

async function loadFilters() {
  const f = await load('filters', {});
  if (f.date) $('fDate').value = f.date;
  if (f.length) $('fLength').value = f.length;
  if (f.shorts) $('fShorts').value = f.shorts;
}

const AGE_DAYS = { second: 0, sec: 0, s: 0, minute: 0, min: 0, m: 0, hour: 0, hr: 0, h: 0, day: 1, d: 1, week: 7, w: 7, month: 30, mo: 30, year: 365, yr: 365, y: 365 };

// "3 years ago", "11mo ago", "Streamed 2 weeks ago" -> approximate days, or null if unknown.
function ageDays(published) {
  const m = /(\d+)\s*(second|minute|hour|day|week|month|year|mo|yr|hr|min|sec|s|m|h|d|w|y)/i.exec(published || '');
  return m ? Number(m[1]) * AGE_DAYS[m[2].toLowerCase()] : null;
}

function passesFilters(v) {
  const shorts = $('fShorts').value;
  if (shorts === 'exclude' && v.isShort) return false;
  if (shorts === 'only' && !v.isShort) return false;

  const len = $('fLength').value;
  if (len !== 'any') {
    if (v.isShort) return len === 'short'; // Shorts are under a minute
    const s = v.lengthSeconds;
    if (s != null) {
      if (len === 'short' && s >= 240) return false;
      if (len === 'mid' && (s < 240 || s > 1200)) return false;
      if (len === 'long' && s <= 1200) return false;
    }
  }

  const date = $('fDate').value;
  if (date !== 'any') {
    const age = ageDays(v.published);
    if (age == null) return date !== 'old5'; // Shorts show no age: keep them unless asking for old videos
    return date === 'old5' ? age > 5 * 365 : age <= Number(date) * 365;
  }
  return true;
}

async function showHistory() {
  const list = await load('history', []);
  $('history').hidden = !list.length;
  $('historyList').replaceChildren(
    ...list.map((h) => {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'link';
      b.textContent = h.need;
      b.addEventListener('click', () => {
        $('need').value = h.need;
        $('need').focus();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
      const sub = document.createElement('div');
      sub.className = 'h-sub';
      sub.append(document.createTextNode(`${new Date(h.time).toLocaleDateString()} · `));
      h.top.slice(0, 3).forEach((t, i) => {
        if (i) sub.append(document.createTextNode(' · '));
        const a = document.createElement('a');
        a.href = t.url;
        a.target = '_blank';
        a.textContent = t.title.length > 50 ? `${t.title.slice(0, 48)}…` : t.title;
        sub.append(a);
      });
      li.append(b, sub);
      return li;
    })
  );
}

async function saveHistory(need, videos) {
  const top = videos
    .filter((v) => !v.skipped && v.score >= MAYBE)
    .slice(0, 5)
    .map((v) => ({ title: v.title, url: v.url }));
  if (!top.length) return;
  const list = (await load('history', [])).filter((h) => h.need !== need);
  list.unshift({ need, time: Date.now(), top });
  await store('history', list.slice(0, HISTORY_MAX));
  showHistory();
}

async function saveKey() {
  const key = $('key').value.trim();
  if (!key) return;
  $('keyStatus').textContent = 'Checking key…';
  const res = await testKey(key);
  if (res.ok) await setKey(key);
  $('keyStatus').textContent = res.message;
  showMode();
}

async function showMode() {
  const smart = !!(await getKey());
  $('mode').className = `mode${smart ? ' smart' : ''}`;
  $('mode').textContent = smart ? '✦ Smart mode (Gemini)' : 'Offline mode';
}

async function loadModels() {
  models ||= Promise.all([import('./lib/vision.js'), import('./lib/semantic.js')]).then(([vision, semantic]) => ({
    vision,
    semantic,
  }));
  return models;
}

// ---------- refining ----------

function newSearch(need) {
  if (!need) return;
  state.base = need;
  state.refinements = [];
  state.excluded = new Set();
  pendingNot = null;
  resetRefinePlaceholder();
  run();
}

function refine(r) {
  state.refinements.push(r);
  run();
}

function resetRefinePlaceholder() {
  $('refineText').placeholder = 'Tell me what is wrong or what to change, e.g. "these are solo singers, I want a full band"';
}

function notThis(v) {
  state.excluded.add(v.id);
  pendingNot = v;
  $('refineText').placeholder = `Why is "${v.title.slice(0, 50)}" wrong? (e.g. solo singer, movie clip) — then press Refine`;
  $('refineText').focus();
  $('refine').scrollIntoView({ behavior: 'smooth', block: 'center' });
  if (last) render(last.videos, true);
}

function showRefinements() {
  $('refineChips').replaceChildren(
    ...state.refinements.map((r, i) => {
      const c = chip(r.kind === 'like' ? `more like "${r.title.slice(0, 40)}"` : r.kind === 'not' ? `not: ${r.text}` : r.text, r.kind === 'not' ? 'avoid' : 'want');
      const x = document.createElement('button');
      x.type = 'button';
      x.textContent = '×';
      x.title = 'Remove and search again';
      x.addEventListener('click', () => {
        state.refinements.splice(i, 1);
        run();
      });
      c.append(x);
      return c;
    })
  );
}

// ---------- the search ----------

async function run() {
  const need = state.base;
  const id = ++runId;
  const alive = () => id === runId;
  $('go').disabled = true;
  $('refineGo').disabled = true;
  reset();
  health.reset();
  showRefinements();

  try {
    const key = await getKey();
    const notes = [];
    const likes = state.refinements.filter((r) => r.kind === 'like');
    // What Gemini is told about earlier results, and the same feedback as words for offline mode.
    const feedback = state.refinements.map((r) =>
      r.kind === 'like' ? `more like "${r.title}" by ${r.channel || 'unknown'}` : r.kind === 'not' ? `not like "${r.about}": ${r.text}` : r.text
    );
    const offlineNeed = [need, ...state.refinements.filter((r) => r.kind !== 'like').map((r) => (r.kind === 'not' ? `not ${r.text}` : r.text))].join(' ');

    // Start loading the on-device models now, so they're ready when needed.
    let m = null;
    let visionLoad = null;
    let semanticLoad = null;
    let visionProgress = 0;
    try {
      m = await loadModels();
      semanticLoad = m.semantic.loadSemantic();
      semanticLoad.catch((e) => console.warn('meaning model failed to load', e));
      if ($('lookInside').checked) {
        visionLoad = m.vision.loadVision((p) => (visionProgress = p));
        visionLoad.catch((e) => console.warn('image AI failed to load', e));
      }
    } catch (e) {
      console.warn('on-device models unavailable', e);
    }

    // 1. Understand what they mean.
    let intent = parseIntent(offlineNeed);
    if (key) {
      status('Gemini is working out what you mean…');
      try {
        intent = fromGemini(intent, await understand(key, need, feedback));
      } catch (e) {
        notes.push(e.message);
        console.warn('Gemini understand failed', e);
      }
    }
    intent = withLikes(intent, likes);
    // Offline + a described (unnamed) video: borrow real searches from YouTube autocomplete.
    if (!intent.gemini && intent.descriptive) {
      status('Finding how people search for this…');
      const lists = await Promise.all(seedPhrases(intent).slice(0, 3).map((q) => suggest(q).catch(() => [])));
      intent = withSuggestions(intent, lists.flatMap((l) => l.slice(0, 2)));
    }
    if (!alive()) return;
    showIntent(intent);

    // 2. Search YouTube many ways (several result pages each) and merge. Without Gemini, the first
    //    search also gives YouTube's own spelling fix ("dastann om shnait" -> "dastaan om shanti").
    const found = new Map();
    const add = (list) => {
      for (const v of list) {
        const prev = found.get(v.id);
        if (prev) prev.hits++;
        else found.set(v.id, { ...v, hits: 1, ...cache.get(v.id) });
      }
    };
    status('Searching YouTube…');
    try {
      const first = await searchYouTube(intent.queries[0], 3);
      add(first.videos);
      health.ok('search');
      if (first.corrected && !intent.gemini && !intent.descriptive) intent = applyCorrection(intent, first.corrected);
    } catch (e) {
      health.fail('search', e);
      console.warn('search failed', e);
    }
    if (!alive()) return;
    showIntent(intent);
    const rest = intent.queries.slice(1);
    let done = 0;
    await pool(rest, 3, async (q, i) => {
      try {
        add((await searchYouTube(q, i === 0 ? 3 : 2)).videos);
        health.ok('search');
      } catch (e) {
        health.fail('search', e);
        console.warn('search failed', q, e);
      }
      done++;
      if (alive()) status(`Searching YouTube ${done + 1}/${rest.length + 1}… ${found.size} videos so far`);
    });
    if (!alive()) return;

    const all = [...found.values()].filter((v) => !state.excluded.has(v.id) && passesFilters(v));
    if (!all.length) {
      const why = found.size
        ? 'Your filters (upload date, length, Shorts) left nothing. Loosen them and try again.'
        : 'YouTube returned nothing. Check your internet connection, or open youtube.com once in this browser and try again.';
      finish(all, intent, notes, why, need);
      return;
    }
    for (const v of all) v.skipped = true;

    // 3. First look at everything, by meaning, then pick the ones worth a close look.
    rank(all, intent);
    if (semanticLoad) {
      status(`Comparing ${all.length} videos with what you mean…`);
      try {
        await semanticLoad;
        const scores = await m.semantic.semanticScores(intent.want, all, { quick: true });
        all.forEach((v, i) => (v.sem = scores[i]));
      } catch (e) {
        console.warn('meaning match failed', e);
      }
    }
    if (!alive()) return;
    rank(all, intent);

    const candidates = all.slice(0, POOL_LIMIT);
    let picks = candidates.slice(0, SHORTLIST).map((v) => v.id);
    if (intent.gemini) {
      status('Gemini is picking the videos worth a close look…');
      try {
        const chosenByGemini = await shortlist(key, need, intent.gemini, candidates, SHORTLIST);
        // Keep our own top few too, in case Gemini's title-only pick misses a good one.
        picks = [...new Set([...chosenByGemini, ...candidates.slice(0, 6).map((v) => v.id)])];
      } catch (e) {
        if (!notes.includes(e.message)) notes.push(e.message);
        console.warn('Gemini shortlist failed', e);
      }
    }
    const pickSet = new Set(picks);
    const chosen = all.filter((v) => pickSet.has(v.id));
    for (const v of chosen) v.skipped = false;
    if (!alive()) return;

    // 4. Gather evidence for the shortlist: descriptions, comments, captions, frames.
    const targets = visionLoad && m.vision.targetsFor(intent);
    if (targets && intent.gemini) targets.strips = true; // Gemini gets to see the frames too
    // Frame results are reusable across refinements as long as we're looking for the same things.
    const vkey = targets ? JSON.stringify([targets.groups.map((g) => g.prompts), targets.avoid, !!targets.strips]) : '';
    const ctx = { m, intent, targets, vkey, visionLoad, semanticLoad, alive, notes, progress: () => visionProgress };
    await examine(chosen, all, ctx);
    if (!alive()) return;

    // 5. Gemini double-checks the top candidates, looking at their frames (one request).
    if (intent.gemini) {
      status('Gemini is watching the frames and double-checking the best candidates…');
      const first = await geminiJudge(key, need, intent, sorted([...chosen]).slice(0, JUDGE_LIMIT), found, notes);
      if (!alive()) return;

      // 6. Few strong matches? Search again the way Gemini suggests, based on what the good
      //    ones have in common, and check the new finds the same way.
      const strong = all.filter((v) => v.gem?.score >= 8).length;
      if (strong < 5 && first?.moreQueries?.length) {
        status(`Found ${strong} strong match${strong === 1 ? '' : 'es'}; searching more the way Gemini suggests…`);
        const before = new Set(found.keys());
        await pool(first.moreQueries, 3, async (q) => {
          try {
            add((await searchYouTube(q, 2)).videos);
          } catch (e) {
            health.fail('search', e);
            console.warn('search failed', q, e);
          }
        });
        if (!alive()) return;
        const fresh = rank(
          [...found.values()].filter((v) => !before.has(v.id) && !state.excluded.has(v.id) && passesFilters(v)),
          intent
        ).slice(0, 15);
        if (fresh.length) {
          for (const v of fresh) v.skipped = false;
          all.push(...fresh);
          await examine(fresh, all, ctx);
          if (!alive()) return;
          status('Gemini is checking the new finds…');
          await geminiJudge(key, need, intent, fresh, found, notes);
        }
      }
    }

    finish(all, intent, notes, '', need);
  } finally {
    if (alive()) {
      $('go').disabled = false;
      $('refineGo').disabled = false;
    }
  }
}

function finish(all, intent, notes, message, need) {
  const problems = [...notes, ...health.problems()];
  sorted(all);
  render(all, true);
  $('problems').replaceChildren(
    ...problems.map((p) => {
      const li = document.createElement('li');
      li.textContent = p;
      return li;
    })
  );
  $('problems').hidden = !problems.length;
  const visible = all.filter((v) => !v.skipped && !state.excluded.has(v.id));
  const best = visible.filter((v) => v.score >= BEST).length;
  status(message || (best ? '' : 'No exact match found. The closest ones are under "Maybe". Try refining or describing it differently.'));
  $('refine').hidden = !visible.length;
  $('reportRow').hidden = !all.length;
  last = { need, intent, videos: all, problems };
  window.truefindLast = last; // handy for debugging in DevTools
  saveHistory(need, sorted(all));
}

// Reads descriptions/comments/captions, scores meaning and looks inside `list` (a slice of `all`).
async function examine(list, all, ctx) {
  const { m, intent, targets, visionLoad, semanticLoad, alive, notes } = ctx;
  let done = 0;
  await pool(list, 5, async (v) => {
    try {
      if (!v.details) v.details = await getVideoDetails(v.id);
      if (v.details?.comments && !v.comments) v.comments = await getComments(v.details.comments);
    } catch {
      // snippet-only is fine
    }
    if (v.transcript === undefined) v.transcript = await getTranscript(v.id);
    if (!v.channel && v.details?.author) v.channel = v.details.author;
    cache.set(v.id, { ...cache.get(v.id), details: v.details, comments: v.comments, transcript: v.transcript });
    done++;
    if (alive()) status(`Reading descriptions, comments and captions ${done}/${list.length}…`);
  });
  if (!alive()) return;

  // Re-compare meaning now that we have full descriptions, comments and captions.
  if (semanticLoad) {
    status('Comparing videos with what you mean…');
    try {
      await semanticLoad;
      const scores = await m.semantic.semanticScores(intent.want, list);
      list.forEach((v, i) => (v.sem = scores[i]));
    } catch (e) {
      console.warn('meaning match failed', e);
    }
  }
  if (!alive()) return;
  rank(all, intent);
  render(all, false);

  // Look inside: what do the frames actually show?
  if (!targets) return;
  const loaded = await waitWithProgress(visionLoad, () => {
    if (alive()) status(`Downloading the image AI (one time only, ~150 MB)… ${Math.round(ctx.progress() * 100)}%`);
  });
  if (!alive()) return;
  if (!loaded) {
    if (!notes.includes(IMAGE_FAIL)) notes.push(IMAGE_FAIL);
    return;
  }
  // Without Gemini's pick, only look inside videos that plausibly are the right song/topic.
  const eligible = (v) => intent.gemini || v.rule.coverage >= 0.6;
  const toInspect = sorted([...list]).filter(eligible).slice(0, VISION_LIMIT);
  for (const v of toInspect) if (v.vkey !== ctx.vkey) v.vision = undefined; // cached for something else
  const todo = toInspect.filter((v) => !v.vision);
  m.vision.prefetch(todo);
  for (let i = 0; i < todo.length; i++) {
    if (!alive()) return;
    status(`Looking inside videos ${i + 1}/${todo.length}…`);
    try {
      todo[i].vision = await m.vision.inspectVideo(todo[i], targets);
      todo[i].vkey = ctx.vkey;
      cache.set(todo[i].id, { ...cache.get(todo[i].id), vision: todo[i].vision, vkey: ctx.vkey });
    } catch (e) {
      console.warn('inspect failed', todo[i].id, e);
    }
    todo[i].score = combine(todo[i]);
    render(sorted(all), false);
  }
  for (const v of toInspect) v.score = combine(v);
  m.vision.clearFrameCache();
  // Videos we didn't look inside can't be confirmed, so keep them out of "Best".
  for (const v of list) {
    if (!v.vision) {
      v.notLooked = true;
      v.score = combine(v);
    }
  }
}

const IMAGE_FAIL = 'Image AI could not load; judged by text only.';

async function geminiJudge(key, need, intent, candidates, found, notes) {
  try {
    const res = await judge(key, need, intent.gemini, candidates);
    for (const [vid, verdict] of res.verdicts) {
      const v = found.get(vid);
      v.gem = verdict;
      v.score = combine(v);
    }
    return res;
  } catch (e) {
    if (!notes.includes(e.message)) notes.push(e.message);
    console.warn('Gemini judge failed', e);
    return null;
  }
}

function rank(videos, intent) {
  for (const v of videos) {
    v.rule = scoreVideo(v, intent);
    v.score = combine(v);
  }
  return sorted(videos);
}

function sorted(videos) {
  return videos.sort((a, b) => b.score - a.score);
}

// Blends every kind of evidence we have for a video.
function combine(v) {
  const parts = [[v.rule.score, 0.25]];
  if (v.sem != null) parts.push([v.sem, 0.3]);
  if (v.vision) parts.push([v.vision.score, v.vision.weak ? 0.2 : 0.5]);
  if (v.gem) parts.push([v.gem.score * 10, 0.9]);
  let s = parts.reduce((a, [x, w]) => a + x * w, 0) / parts.reduce((a, [, w]) => a + w, 0);

  // Safety checks — unless Gemini, having seen everything, is confident it's right.
  if (!(v.gem?.score >= 8)) {
    // Frames can't tell which song it is; the text has to confirm that.
    if (v.rule.coverage < 0.6) s = Math.min(s, MAYBE);
    if (v.notLooked) s = Math.min(s, BEST - 5);
    // You asked for a band but not one frame shows a band: not a best match.
    if (v.vision?.frames >= 4 && v.vision.aspectHits.some((a) => a.hits === 0)) s = Math.min(s, BEST - 1);
  }
  return Math.round(s);
}

async function waitWithProgress(promise, tick) {
  const timer = setInterval(tick, 300);
  try {
    tick();
    return await promise;
  } catch {
    return null;
  } finally {
    clearInterval(timer);
  }
}

async function pool(items, size, fn) {
  const queue = items.map((item, i) => [item, i]);
  await Promise.all(
    Array.from({ length: Math.min(size, queue.length) }, async () => {
      while (queue.length) await fn(...queue.shift());
    })
  );
}

// ---------- UI ----------

function reset() {
  for (const s of ['understood', 'best', 'maybe', 'hiddenNote', 'refine', 'reportRow', 'problems']) $(s).hidden = true;
  document.querySelectorAll('.grid').forEach((g) => g.replaceChildren());
  $('reportState').textContent = '';
}

function status(msg) {
  $('status').hidden = !msg;
  $('status').textContent = msg || '';
}

function showIntent(intent) {
  const g = intent.gemini;
  $('wantLine').hidden = !g;
  if (g) $('wantLine').textContent = g.want;

  const chips = [];
  if (g) {
    if (g.subject) chips.push(chip(g.subject, 'want'));
    for (const x of g.must || []) chips.push(chip(x, 'want'));
    for (const x of g.avoid || []) chips.push(chip(`not ${x}`, 'avoid'));
  } else {
    if (intent.spellFix) chips.push(chip(`spelling fixed: ${intent.spellFix}`, 'want'));
    for (const w of intent.core) chips.push(chip(w, 'want'));
    for (const a of intent.aspects) chips.push(chip(a.label, 'want'));
    for (const a of intent.avoid) chips.push(chip(`not ${a}`, 'avoid'));
  }
  for (const q of intent.queries) chips.push(chip(`🔍 ${q}`, 'q'));
  $('chips').replaceChildren(...chips);
  $('understood').hidden = false;
}

function chip(text, kind) {
  const el = document.createElement('span');
  el.className = `chip ${kind}`;
  el.textContent = text;
  return el;
}

function render(videos, final) {
  const shown = videos.filter((v) => !v.skipped && !state.excluded.has(v.id));
  const best = shown.filter((v) => v.score >= BEST);
  const maybe = shown.filter((v) => v.score >= MAYBE && v.score < BEST);
  const hidden = shown.length - best.length - maybe.length;

  $('best').querySelector('.grid').replaceChildren(...best.map(card));
  $('best').hidden = !best.length;
  $('maybe').querySelector('.grid').replaceChildren(...maybe.map(card));
  $('maybe').querySelector('.count').textContent = `(${maybe.length})`;
  $('maybe').hidden = !maybe.length;
  if (final) $('maybe').open = !best.length;

  const looked = shown.filter((v) => v.vision).length;
  $('hiddenNote').textContent =
    `Searched ${videos.length} videos, examined ${shown.length}` + (looked ? `, looked inside ${looked}` : '') + `, hid ${hidden} that didn't fit.`;
  $('hiddenNote').hidden = false;
}

function card(v) {
  const el = document.createElement('article');
  el.className = 'card';

  const thumb = document.createElement('a');
  thumb.className = 'thumb';
  thumb.href = v.url;
  thumb.target = '_blank';
  const img = document.createElement('img');
  img.src = v.thumbnail;
  img.alt = '';
  img.loading = 'lazy';
  thumb.append(img);
  if (v.isShort) {
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = 'Short';
    thumb.append(badge);
  }
  const length = v.length || (v.details?.lengthSeconds ? fmt(v.details.lengthSeconds) : '');
  if (length) {
    const len = document.createElement('span');
    len.className = 'len';
    len.textContent = length;
    thumb.append(len);
  }

  const body = document.createElement('div');
  body.className = 'body';

  const title = document.createElement('a');
  title.className = 'title';
  title.href = v.url;
  title.target = '_blank';
  title.textContent = v.title;

  const meta = document.createElement('div');
  meta.className = 'meta';
  meta.textContent = [v.channel || v.details?.author, v.views, v.published].filter(Boolean).join(' · ');

  const score = document.createElement('span');
  score.className = `score${v.score < BEST ? ' mid' : ''}`;
  score.textContent = `${v.score}% match`;

  body.append(score, title, meta);

  if (v.gem) {
    const gem = document.createElement('div');
    gem.className = 'gem';
    gem.textContent = v.gem.reason;
    body.append(gem);
  }

  if (v.vision) {
    const seen = document.createElement('div');
    seen.className = `seen${v.vision.score < 50 ? ' bad' : ''}`;
    seen.textContent = v.vision.summary;
    body.append(seen);
  }

  if (!v.gem) {
    const why = document.createElement('div');
    why.className = 'why';
    const reasons = [...v.rule.reasons];
    if (v.sem >= 60) reasons.unshift('close in meaning');
    why.append(document.createTextNode(reasons.join(' · ')));
    if (v.rule.problems.length) {
      const bad = document.createElement('span');
      bad.className = 'bad';
      bad.textContent = `${reasons.length ? ' · ' : ''}${v.rule.problems.join(' · ')}`;
      why.append(bad);
    }
    body.append(why);
  }

  const actions = document.createElement('div');
  actions.className = 'card-actions';
  const more = document.createElement('button');
  more.type = 'button';
  more.textContent = '＋ More like this';
  more.addEventListener('click', () => refine({ kind: 'like', title: v.title, channel: v.channel || v.details?.author || '', id: v.id }));
  const no = document.createElement('button');
  no.type = 'button';
  no.textContent = '✕ Not this';
  no.addEventListener('click', () => notThis(v));
  actions.append(more, no);
  body.append(actions);

  el.append(thumb, body);
  return el;
}

function fmt(secs) {
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = String(secs % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

// A plain-text summary of the latest search (no key, no personal data) to paste when
// something looks wrong, so it can be tuned.
async function copyReport() {
  if (!last) return;
  const shown = last.videos.filter((v) => !v.skipped).slice(0, 15);
  const report = {
    request: last.need,
    refinements: state.refinements,
    mode: (await getKey()) ? 'smart (Gemini)' : 'offline',
    filters: { date: $('fDate').value, length: $('fLength').value, shorts: $('fShorts').value },
    understood: {
      want: last.intent.want,
      core: last.intent.core,
      queries: last.intent.queries,
      gemini: last.intent.gemini && { subject: last.intent.gemini.subject, must: last.intent.gemini.must, avoid: last.intent.gemini.avoid },
    },
    problems: last.problems,
    results: shown.map((v) => ({
      title: v.title,
      channel: v.channel || v.details?.author,
      short: !!v.isShort,
      score: v.score,
      text: v.rule?.score,
      meaning: v.sem,
      frames: v.vision && { score: v.vision.score, seen: v.vision.summary },
      gemini: v.gem,
      audienceMarks: v.transcript?.crowd,
      reasons: v.rule?.reasons,
      problems: v.rule?.problems,
    })),
  };
  try {
    await navigator.clipboard.writeText(JSON.stringify(report, null, 1));
    $('reportState').textContent = 'Report copied to the clipboard.';
  } catch {
    $('reportState').textContent = 'Could not copy automatically; press F12 and look at window.truefindLast.';
  }
}
