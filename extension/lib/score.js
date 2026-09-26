// Rule-based relevance score (0-100) with human-readable reasons.

import { prepare, wordMatch, phraseMatch } from './text.js';

export function scoreVideo(video, intent) {
  const title = prepare(video.title);
  const all = prepare(
    [video.title, video.channel, video.snippet, video.details?.description, (video.details?.keywords || []).join(' ')].join(' ')
  );

  // Viewers often say what the title doesn't ("which college fest is this?", "that drummer!").
  // Captions say what is actually spoken/sung, which titles often don't.
  const extra = [...(video.comments || []), video.transcript?.text || ''].join(' ').trim();
  const comments = extra ? prepare(extra) : null;

  let score = 0;
  let coverage = 1;
  const reasons = [];
  const problems = [];

  // 1. Is it about the right thing? (song / topic words)
  if (intent.descriptive) {
    // They described a video rather than naming it: words are weak evidence, meaning and
    // frames decide. Just reward overlap with the strongest words.
    const kw = intent.keywords.length ? intent.keywords : intent.core;
    const found = kw.reduce((s, w) => s + wordMatch(w, all), 0);
    score += 35 * (found / kw.length) + 10;
    if (found / kw.length >= 0.5) reasons.push('similar words');
  } else if (intent.core.length) {
    let found = 0;
    let inTitle = 0;
    const missing = [];
    for (const w of intent.core) {
      const m = wordMatch(w, all);
      found += m;
      inTitle += wordMatch(w, title);
      if (!m) missing.push(w);
    }
    const cov = found / intent.core.length;
    coverage = cov;
    // With extra requirements (live, band...), being the right song alone isn't enough.
    const coreWeight = intent.aspects.length ? 45 : 55;
    score += coreWeight * cov + 10 * (inTitle / intent.core.length);
    if (cov >= 0.99) reasons.push('right song/topic');
    else if (missing.length) problems.push(`missing "${missing.join(', ')}"`);
  } else {
    score += 40;
  }

  // 2. Is it the right *kind* of video? (live, band, cover...)
  if (intent.aspects.length) {
    const per = 40 / intent.aspects.length;
    for (const a of intent.aspects) {
      const m = Math.max(...a.match.map((p) => phraseMatch(p, all)));
      const fromComments = !m && comments && Math.max(...a.match.map((p) => phraseMatch(p, comments)));
      if (m) {
        score += per * m;
        reasons.push(a.label);
      } else if (fromComments) {
        score += per * 0.4 * fromComments;
        reasons.push(`${a.label} (comments)`);
      } else {
        score -= 8;
        problems.push(`no sign of "${a.label}"`);
      }
    }
  } else {
    score += 20;
  }

  // 3. Things you said you don't want. In the title it's decisive; descriptions
  // often mention things in passing (e.g. printed lyrics), so that counts less.
  for (const bad of intent.avoid) {
    if (phraseMatch(bad, title)) {
      score -= 30;
      problems.push(`title has "${bad}"`);
    } else if (phraseMatch(bad, all)) {
      score -= 8;
      problems.push(`mentions "${bad}"`);
    }
  }
  // Common noise for performance searches — only counts when it's in the title.
  for (const bad of intent.softAvoid || []) {
    if (phraseMatch(bad, title)) {
      score -= 15;
      problems.push(`looks like ${bad}`);
    }
  }

  // Applause/cheering in the captions is a strong sign of a real live audience.
  const liveAsked = intent.aspects.some((a) => ['live', 'performance', 'college', 'wedding'].includes(a.label));
  if (liveAsked && video.transcript?.crowd >= 2) {
    score += 6;
    reasons.push('audience heard in captions');
  }

  // 4. Small signals.
  const secs = video.details?.lengthSeconds || video.lengthSeconds;
  if (intent.aspects.length && secs && secs < 60) {
    score -= 10;
    problems.push('under a minute');
  }
  if (video.hits > 1) score += Math.min(8, (video.hits - 1) * 2);

  return {
    score: Math.max(0, Math.min(100, Math.round(score))),
    coverage, // how much of the song/topic name matched (0-1)
    reasons,
    problems,
  };
}
