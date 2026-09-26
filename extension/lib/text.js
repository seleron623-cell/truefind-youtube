// Spelling-tolerant text matching, tuned for romanised Hindi/Urdu titles
// (dastaan / dastan / daastan, shanti / shaanti, etc.) and small typos.

export function normalize(s) {
  return (s || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokens(s) {
  return normalize(s).split(' ').filter(Boolean);
}

// Collapses spelling variants to one "sound" form.
export function phonetic(word) {
  return word
    .replace(/ph/g, 'f')
    .replace(/ck/g, 'k')
    .replace(/q/g, 'k')
    .replace(/w/g, 'v')
    .replace(/ee/g, 'i')
    .replace(/oo/g, 'u')
    .replace(/(.)\1+/g, '$1');
}

// Optimal-string-alignment distance (counts a swapped pair of letters as 1 edit).
export function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}

// Prepared text for fast repeated matching.
export function prepare(s) {
  const words = tokens(s).map(phonetic);
  return { words, set: new Set(words), joined: words.join('') };
}

// How well a single word appears in prepared text: 1 exact, 0.8 fuzzy, 0 absent.
export function wordMatch(word, prepared) {
  const p = phonetic(normalize(word).replace(/\s/g, ''));
  if (!p) return 0;
  if (prepared.set.has(p)) return 1;
  // hashtags / joined words like #DastaanEOmShantiOm
  if (p.length >= 6 && prepared.joined.includes(p)) return 1;
  if (p.length < 4) return 0;
  const allowed = p.length >= 6 ? 2 : 1;
  for (const w of prepared.words) {
    if (Math.abs(w.length - p.length) > allowed) continue;
    if (w[0] !== p[0]) continue;
    if (editDistance(p, w) <= allowed) return 0.8;
  }
  return 0;
}

// A phrase matches if all its words match (weakest word decides).
export function phraseMatch(phrase, prepared) {
  const ws = tokens(phrase);
  if (!ws.length) return 0;
  let min = 1;
  for (const w of ws) {
    min = Math.min(min, wordMatch(w, prepared));
    if (!min) return 0;
  }
  return min;
}
