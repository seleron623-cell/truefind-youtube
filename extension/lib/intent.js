// Turns a plain-language request into search queries + what a match must / must not have.
// Works with no AI at all; the on-device AI (if available) only refines it.

import { tokens, phonetic } from './text.js';

const STOP = new Set(
  (
    'i im me my we us you want wanna wana need to watch see find show looking look for a an the of by ' +
    'that this these those is was were be been being which who whom happen happened happens happening ' +
    'and or in on at from with it its some any please where can cant could type there here just like ' +
    'one video videos clip clips song songs track music recorded record recording done did do does ' +
    'something someone somewhere really actually exact exactly proper properly good best nice real ' +
    'e ka ki ke se'
  ).split(' ')
);

// Generic words that make poor search terms when someone describes a video.
const WEAK = new Set(
  ('guy guys man men woman women girl girls boy boys person people someone somebody everyone thing things ' +
    'plays play gathers gather starts start goes go comes come falls fall makes make gets get takes take says say ' +
    'gives give sees tries try becomes become turns turn keeps keep along when then after before while suddenly ' +
    'old new other another very much many lot lots around over under into onto about his her their them they he she')
    .split(' ')
);

// Words that carry no meaning for "what does the video look like / contain".
const FILLER = new Set('i im me my we us you want wanna wana need to watch see find show looking look please can cant could type there here just like that this video videos clip where which one remember saw seen once happen happened happens happening recorded record recording something really actually exact exactly'.split(' '));

const NEGATORS = new Set(['not', 'no', 'without', 'except', 'avoid', 'exclude', 'excluding', 'skip', 'dont', 'nahi']);

// Aspects of *how* the video should be, beyond the song/topic itself.
const ASPECTS = [
  { label: 'live', words: ['live', 'concert', 'gig', 'stage', 'onstage'], search: 'live', match: ['live', 'concert', 'gig', 'stage', 'festival', 'fest', 'tour', 'show', 'crowd'] },
  { label: 'performance', words: ['performance', 'perform', 'performing', 'performed'], search: 'live performance', match: ['performance', 'performing', 'performed', 'live', 'concert', 'stage', 'fest', 'festival', 'annual day', 'gig', 'cover'] },
  { label: 'band', words: ['band', 'bands'], search: 'band', match: ['band', 'jam', 'ensemble', 'collective', 'music society', 'music club', 'orchestra', 'symphony', 'crew', 'group'] },
  { label: 'cover', words: ['cover', 'covers', 'rendition', 'tribute'], search: 'cover', match: ['cover', 'rendition', 'tribute', 'covered'] },
  { label: 'unplugged', words: ['unplugged', 'acoustic'], search: 'unplugged', match: ['unplugged', 'acoustic'] },
  { label: 'instrumental', words: ['instrumental'], search: 'instrumental', match: ['instrumental'] },
  { label: 'orchestra', words: ['orchestra', 'symphony', 'orchestral'], search: 'orchestra', match: ['orchestra', 'symphony', 'orchestral'] },
  { label: 'piano', words: ['piano', 'keyboard'], search: 'piano', match: ['piano', 'keys'] },
  { label: 'guitar', words: ['guitar'], search: 'guitar', match: ['guitar'] },
  { label: 'violin', words: ['violin'], search: 'violin', match: ['violin'] },
  { label: 'flute', words: ['flute'], search: 'flute', match: ['flute'] },
  { label: 'drums', words: ['drum', 'drums', 'drummer'], search: 'drum cover', match: ['drum', 'drums', 'drummer'] },
  { label: 'female', words: ['female', 'girl', 'woman'], search: 'female version', match: ['female', 'girl', 'she'] },
  { label: 'mashup', words: ['mashup'], search: 'mashup', match: ['mashup'] },
  { label: 'remix', words: ['remix'], search: 'remix', match: ['remix'] },
  { label: 'lyrics', words: ['lyrics', 'lyrical'], search: 'lyrics', match: ['lyrics', 'lyrical'] },
  { label: 'reaction', words: ['reaction', 'reacts', 'reacting'], search: 'reaction', match: ['reaction', 'reacts', 'reacting'] },
  { label: 'tutorial', words: ['tutorial', 'lesson', 'learn', 'chords'], search: 'tutorial', match: ['tutorial', 'lesson', 'learn', 'chords'] },
  { label: 'full', words: ['full', 'complete', 'entire'], search: 'full', match: ['full', 'complete', 'entire'] },
  { label: 'college', words: ['college', 'university', 'campus', 'school'], search: 'college fest', match: ['college', 'university', 'campus', 'fest', 'school'] },
  { label: 'wedding', words: ['wedding', 'sangeet', 'shaadi'], search: 'wedding', match: ['wedding', 'sangeet', 'shaadi'] },
  { label: 'dance', words: ['dance', 'dancing', 'choreography', 'choreo'], search: 'dance', match: ['dance', 'dancing', 'choreography', 'choreo'] },
  { label: 'movie scene', words: ['movie', 'film', 'scene'], search: 'movie scene', match: ['movie', 'film', 'scene'] },
];

const GENERAL_NOISE = ['sound effect', 'sound effects', 'sfx', 'stock footage', 'no copyright', 'background music', 'ringtone', 'compilation'];

// When someone wants a live/cover/performance version, these are almost always noise.
const PERFORMANCE_NOISE = ['lyrics', 'lyrical', 'slowed', 'reverb', '8d', 'karaoke', 'ringtone', 'status', 'teaser', 'trailer', 'jukebox', 'full movie', 'scene', 'audio song', 'official video', 'whatsapp'];

export function parseIntent(need) {
  const words = tokens(need);
  const core = [];
  const aspects = [];
  const avoid = [];
  const wantWords = []; // the request minus "not ..." parts, for meaning-based matching
  let negate = 0;

  for (const w of words) {
    if (NEGATORS.has(w)) {
      negate = 2;
      continue;
    }
    if (STOP.has(w)) {
      if (!negate && !FILLER.has(w)) wantWords.push(w);
      continue;
    }
    if (negate > 0) {
      avoid.push(w);
      negate--;
      continue;
    }
    wantWords.push(w);
    const aspect = ASPECTS.find((a) => a.words.includes(w));
    if (aspect) {
      if (!aspects.includes(aspect)) aspects.push(aspect);
      continue;
    }
    if (!core.includes(w)) core.push(w);
  }

  // Rarely what anyone wants, unless they ask for it.
  const generalNoise = GENERAL_NOISE.filter((n) => !words.includes(n.split(' ')[0]));

  const wantsPerformance = aspects.some((a) => ['live', 'performance', 'band', 'cover', 'unplugged', 'orchestra'].includes(a.label));
  const softAvoid = [
    ...generalNoise,
    ...(wantsPerformance ? PERFORMANCE_NOISE.filter((n) => !aspects.some((a) => a.match.includes(n))) : []),
  ];

  // Many topic words = they're describing a video, not naming one.
  const descriptive = core.length >= 4;
  return {
    need,
    want: wantWords.join(' ') || need,
    descriptive,
    keywords: descriptive ? core.filter((w) => !WEAK.has(w)) : core,
    core,
    aspects: aspects.map(({ label, search, match }) => ({ label, search, match })),
    avoid,
    softAvoid,
    queries: descriptive ? describeQueries(core, aspects) : buildQueries(core, aspects),
  };
}

// Short searches from the strongest words of a description (long keyword soup finds nothing).
export function seedPhrases(intent) {
  const kw = intent.keywords.length ? intent.keywords : intent.core;
  const a = intent.aspects.map((x) => x.search.split(' ').at(-1));
  const seeds = [
    [...a.slice(0, 1), ...kw.slice(0, 2)],
    kw.slice(0, 3),
    [...a.slice(0, 1), ...kw.slice(1, 3)],
    kw.slice(2, 5),
  ].map((ws) => [...new Set(ws)].join(' '));
  return dedupe(seeds.filter((s) => s.split(' ').length >= 2));
}

function describeQueries(core, aspects) {
  const kw = core.filter((w) => !WEAK.has(w));
  return seedPhrases({ keywords: kw, core, aspects }).concat(kw.slice(0, 6).join(' ')).slice(0, 8);
}

function buildQueries(core, aspects) {
  const base = core.join(' ');
  if (!base) return aspects.map((a) => a.search);
  const qs = [base];
  if (aspects.length) qs.push(`${base} ${aspects.map((a) => a.search).join(' ')}`);
  for (const a of aspects.slice(0, 3)) qs.push(`${base} ${a.search}`);

  // A spelling variant (dastaann -> dastan) catches uploaders who spell it differently.
  const variant = core.map(phonetic).join(' ');
  if (variant !== base) {
    qs.push(variant);
    if (aspects[0]) qs.push(`${variant} ${aspects[0].search}`);
  }
  return dedupe(qs).slice(0, 8);
}

// Swaps the song/topic words for YouTube's spelling fix and rebuilds the queries.
export function applyCorrection(intent, corrected) {
  const core = tokens(corrected).filter((w) => !STOP.has(w) && !ASPECTS.some((a) => a.words.includes(w)));
  if (!core.length || core.join(' ') === intent.core.join(' ')) return intent;
  return {
    ...intent,
    core,
    spellFix: core.join(' '),
    queries: dedupe([...buildQueries(core, intent.aspects), ...intent.queries.slice(0, 1)]).slice(0, 8),
  };
}

// Adds real YouTube autocomplete searches for a described (unnamed) video.
export function withSuggestions(intent, suggestions) {
  return { ...intent, queries: dedupe([...intent.queries.slice(0, 3), ...suggestions, ...intent.queries.slice(3)]).slice(0, 9) };
}

// "More like this" feedback: lean the meaning match and the searches towards those videos.
export function withLikes(intent, likes) {
  if (!likes.length) return intent;
  const titles = likes.map((l) => l.title.replace(/[|#].*$/, '').trim()).filter(Boolean);
  return {
    ...intent,
    want: `${intent.want}. Similar to: ${titles.join('; ')}`,
    queries: dedupe([...titles.slice(0, 2).map((t) => t.split(/\s+/).slice(0, 8).join(' ')), ...intent.queries]).slice(0, 10),
  };
}

// Builds the working intent from Gemini's understanding (rules still supply fallbacks).
export function fromGemini(intent, g) {
  const subjectCore = tokens(g.subject || '').filter((w) => !STOP.has(w));
  return {
    ...intent,
    core: subjectCore.length ? subjectCore : intent.core,
    descriptive: !subjectCore.length,
    want: [g.want, ...(g.must || [])].filter(Boolean).join('. '),
    queries: dedupe([...(g.queries || []), ...intent.queries.slice(0, 2)]).slice(0, 10),
    gemini: g,
  };
}

function dedupe(list) {
  const seen = new Set();
  return list.filter((x) => {
    const k = x.trim().toLowerCase();
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
