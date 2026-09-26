// Reads YouTube's normal public pages (the same ones your browser loads when you
// search by hand). No API key, no quota, no cost.

const YT = 'https://www.youtube.com';

// Tracks what worked and what didn't during a search, so a broken data source
// (YouTube changed something) is reported clearly instead of silently giving worse results.
export const health = {
  stats: {},
  reset() {
    this.stats = {};
  },
  ok(kind) {
    (this.stats[kind] ||= { ok: 0, fail: 0 }).ok++;
  },
  fail(kind, err) {
    const st = (this.stats[kind] ||= { ok: 0, fail: 0 });
    st.fail++;
    st.err ||= String(err?.message || err || '');
  },
  // Human-readable problems, only when a source failed often enough to matter.
  problems() {
    const out = [];
    const bad = (kind, min = 3) => {
      const st = this.stats[kind];
      return st && st.fail >= min && st.fail > st.ok ? st : null;
    };
    if (bad('search-empty', 2)) out.push("YouTube's search page looked different than expected, so TrueFind may need an update. Results may be incomplete.");
    if (bad('search', 2)) out.push("Some YouTube searches failed. Check your internet connection or open youtube.com once and retry.");
    if (bad('details')) out.push("Couldn't read most video pages; YouTube may have changed something. Judging by titles only.");
    if (bad('comments')) out.push("Couldn't read comments (YouTube may have changed something); results skip that clue.");
    if (bad('captions')) out.push("Couldn't read captions (YouTube may have changed something); results skip that clue.");
    if (bad('frames')) out.push("Couldn't load preview frames from most videos; frame checking was limited.");
    return out;
  },
};

// Returns { videos, corrected } — `corrected` is YouTube's spelling fix
// ("Showing results for dastaan om shanti"), or null. `pages` > 1 also reads the next
// result pages (about 20 videos each) so small, obscure uploads can be found. Shorts are included.
export async function searchYouTube(query, pages = 1) {
  const html = await fetchText(`${YT}/results?search_query=${encodeURIComponent(query)}&hl=en`);
  const first = collectResults(extractJson(html, 'ytInitialData'));
  if (!first.videos.length) health.fail('search-empty', 'no results parsed');
  else health.ok('search-empty');

  const key = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/)?.[1];
  const version = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/)?.[1];
  const videos = [...first.videos];
  let token = first.token;
  for (let p = 1; p < pages && token && key; p++) {
    try {
      const res = await fetch(`${YT}/youtubei/v1/search?key=${key}&prettyPrint=false`, {
        method: 'POST',
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion: version, hl: 'en' } }, continuation: token }),
      });
      if (!res.ok) throw new Error(`page ${p + 1}: ${res.status}`);
      const more = collectResults(await res.json());
      videos.push(...more.videos);
      token = more.token;
    } catch (e) {
      console.warn('more results failed', e);
      break;
    }
  }
  const seen = new Set();
  return { videos: videos.filter((v) => !seen.has(v.id) && seen.add(v.id)), corrected: first.corrected };
}

// Videos, Shorts, spelling fix and the "next page" token from a search response.
function collectResults(data) {
  const videos = [];
  let corrected = null;
  let token = null;
  walk(data, (node) => {
    if (node.videoRenderer) {
      const v = parseVideoRenderer(node.videoRenderer);
      if (v) videos.push(v);
    }
    if (node.shortsLockupViewModel) {
      const v = parseShort(node.shortsLockupViewModel);
      if (v) videos.push(v);
    }
    const fix = node.showingResultsForRenderer || node.didYouMeanRenderer;
    if (fix && !corrected) corrected = text(fix.correctedQuery) || null;
    const t = node.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;
    if (t) token = t;
  });
  return { videos, corrected, token };
}

// A Short in search results only carries an id and an accessibility line:
// "<title>, 799 thousand views - play Short".
function parseShort(s) {
  const id = s.onTap?.innertubeCommand?.reelWatchEndpoint?.videoId || s.entityId?.replace('shorts-shelf-item-', '');
  if (!id) return null;
  const acc = s.accessibilityText || '';
  const m = acc.match(/^(.*),\s*([\d.,]+\s*(?:thousand|million|billion|[KMB])?\s*views?)\s*-\s*play Short$/i);
  return {
    id,
    title: (m ? m[1] : acc.replace(/\s*-\s*play Short$/i, '')).replace(/\s+/g, ' ').trim(),
    channel: '',
    snippet: '',
    length: '',
    lengthSeconds: null,
    views: m ? m[2] : '',
    published: '',
    thumbnail: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
    url: `${YT}/shorts/${id}`,
    isShort: true,
  };
}

// YouTube's own autocomplete: what real people search for, starting with `q`.
export async function suggest(q) {
  const url = `https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&hl=en&q=${encodeURIComponent(q)}`;
  const res = await fetch(url, { credentials: 'omit' });
  if (!res.ok) return [];
  const data = await res.json();
  return Array.isArray(data?.[1]) ? data[1] : [];
}

// Full description, tags, preview-frame sheets and the comments token from the watch page.
export async function getVideoDetails(id) {
  let html;
  try {
    html = await fetchText(`${YT}/watch?v=${id}&hl=en`);
  } catch (e) {
    health.fail('details', e);
    throw e;
  }
  const player = extractJson(html, 'ytInitialPlayerResponse');
  const d = player?.videoDetails;
  if (!d) {
    health.fail('details', 'no player data');
    return null;
  }
  health.ok('details');
  const micro = player.microformat?.playerMicroformatRenderer;
  return {
    author: d.author || '',
    description: d.shortDescription || '',
    keywords: d.keywords || [],
    isLiveContent: !!d.isLiveContent,
    lengthSeconds: Number(d.lengthSeconds) || null,
    category: micro?.category || '',
    storyboard: parseStoryboard(player.storyboards?.playerStoryboardSpecRenderer?.spec),
    comments: findCommentsRequest(html),
  };
}

// The timeline-hover preview images: sprite sheets of small frames spread across the video.
// spec = "baseUrl|w#h#count#cols#rows#intervalMs#name#sigh|..." (one section per size level).
function parseStoryboard(spec) {
  if (!spec) return null;
  const [base, ...levels] = spec.split('|');
  const L = levels.length - 1; // biggest frames
  const [w, h, count, cols, rows, , name, sigh] = levels[L].split('#');
  if (!Number(count) || !name.includes('$M')) return null;
  return {
    width: Number(w),
    height: Number(h),
    count: Number(count),
    cols: Number(cols),
    rows: Number(rows),
    sheetUrl: (n) => `${base.replace('$L', L).replace('$N', name.replace('$M', n))}&sigh=${sigh}`,
  };
}

// Picks `n` frames evenly across the video (skipping the very start/end).
export function storyboardFrames(sb, n) {
  const perSheet = sb.cols * sb.rows;
  const frames = [];
  for (let i = 0; i < n; i++) {
    const k = Math.floor(((i + 0.5) / n) * sb.count);
    const sheet = Math.floor(k / perSheet);
    const pos = k % perSheet;
    frames.push({
      url: sb.sheetUrl(sheet),
      x: (pos % sb.cols) * sb.width,
      y: Math.floor(pos / sb.cols) * sb.height,
      width: sb.width,
      height: sb.height,
    });
  }
  return frames;
}

function findCommentsRequest(html) {
  const key = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/)?.[1];
  const version = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/)?.[1];
  const data = extractJson(html, 'ytInitialData');
  let token = null;
  walk(data, (node) => {
    if (!token && node.itemSectionRenderer?.sectionIdentifier === 'comment-item-section') {
      walk(node.itemSectionRenderer.contents, (n) => {
        token ||= n.continuationCommand?.token;
      });
    }
  });
  return key && version && token ? { key, version, token } : null;
}

// Top comments (what YouTube shows first). Returns plain strings.
export async function getComments(req, max = 30) {
  try {
    const out = await fetchComments(req, max);
    health.ok('comments');
    return out;
  } catch (e) {
    health.fail('comments', e);
    throw e;
  }
}

async function fetchComments(req, max) {
  const res = await fetch(`${YT}/youtubei/v1/next?key=${req.key}&prettyPrint=false`, {
    method: 'POST',
    credentials: 'omit',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      context: { client: { clientName: 'WEB', clientVersion: req.version, hl: 'en' } },
      continuation: req.token,
    }),
  });
  if (!res.ok) throw new Error(`comments ${res.status}`);
  const data = await res.json();
  const out = [];
  walk(data, (node) => {
    // current layout
    const c = node.commentEntityPayload?.properties?.content?.content;
    if (c) out.push(c);
    // older layout
    if (node.commentRenderer) out.push(text(node.commentRenderer.contentText));
  });
  return out.slice(0, max);
}

// Captions/transcript. The normal web player hides them behind an anti-bot token, but the
// Android VR player endpoint still serves them. Returns { text, crowd, lang } or null when
// the video simply has no captions (that is normal, not an error).
const ANDROID_VR = {
  clientName: 'ANDROID_VR',
  clientVersion: '1.60.19',
  androidSdkVersion: 32,
  deviceMake: 'Oculus',
  deviceModel: 'Quest 3',
  osName: 'Android',
  osVersion: '12L',
  hl: 'en',
};

export async function getTranscript(id) {
  try {
    const res = await fetch(`${YT}/youtubei/v1/player?prettyPrint=false`, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ context: { client: ANDROID_VR }, videoId: id, contentCheckOk: true, racyCheckOk: true }),
    });
    if (!res.ok) throw new Error(`player ${res.status}`);
    const data = await res.json();
    const tracks = data.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
    if (!tracks.length) {
      health.ok('captions');
      return null;
    }
    const track = tracks.find((t) => /^(en|hi)/.test(t.languageCode)) || tracks[0];
    const body = await (await fetch(track.baseUrl, { credentials: 'omit' })).text();
    const lines = parseCaptions(body);
    if (!lines.length) {
      health.fail('captions', 'empty captions');
      return null;
    }
    health.ok('captions');
    const joined = lines.join(' ');
    return {
      text: joined.slice(0, 6000),
      crowd: (joined.match(/\[(applause|cheering|cheers|whistling|laughter)\]/gi) || []).length,
      lang: track.languageCode,
    };
  } catch (e) {
    health.fail('captions', e);
    return null;
  }
}

function parseCaptions(body) {
  const lines = [];
  if (body.trimStart().startsWith('{')) {
    for (const ev of JSON.parse(body).events || []) {
      const t = (ev.segs || []).map((x) => x.utf8).join('').trim();
      if (t) lines.push(t);
    }
    return lines;
  }
  for (const m of body.matchAll(/<p [^>]*>([\s\S]*?)<\/p>/g)) {
    const t = decodeEntities(m[1].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    if (t) lines.push(t);
  }
  return lines;
}

function decodeEntities(s) {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

async function fetchText(url) {
  const res = await fetch(url, { credentials: 'omit' });
  if (!res.ok) throw new Error(`YouTube returned ${res.status}`);
  return res.text();
}

function parseVideoRenderer(v) {
  if (!v.videoId) return null;
  const snippet =
    (v.detailedMetadataSnippets || []).map((s) => text(s.snippetText)).join(' ') ||
    text(v.descriptionSnippet);
  const length = text(v.lengthText);
  return {
    id: v.videoId,
    title: text(v.title),
    channel: text(v.ownerText) || text(v.longBylineText),
    snippet,
    length,
    lengthSeconds: parseDuration(length),
    views: text(v.shortViewCountText) || text(v.viewCountText),
    published: text(v.publishedTimeText),
    thumbnail: `https://i.ytimg.com/vi/${v.videoId}/mqdefault.jpg`,
    url: `${YT}/watch?v=${v.videoId}`,
  };
}

function text(o) {
  if (!o) return '';
  if (o.simpleText) return o.simpleText;
  if (o.runs) return o.runs.map((r) => r.text).join('');
  return '';
}

function parseDuration(s) {
  if (!s || !/^\d+(:\d+)+$/.test(s)) return null;
  return s.split(':').reduce((acc, n) => acc * 60 + Number(n), 0);
}

function walk(node, visit) {
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit);
  } else if (node && typeof node === 'object') {
    visit(node);
    for (const key in node) walk(node[key], visit);
  }
}

// Pulls `var name = {...};` out of the page HTML by matching braces.
function extractJson(html, name) {
  const markers = [`var ${name} = `, `window["${name}"] = `, `${name} = `];
  for (const marker of markers) {
    const at = html.indexOf(marker);
    if (at === -1) continue;
    const start = html.indexOf('{', at + marker.length);
    const end = matchBrace(html, start);
    if (end === -1) continue;
    try {
      return JSON.parse(html.slice(start, end + 1));
    } catch {
      // try next marker
    }
  }
  return null;
}

function matchBrace(s, start) {
  if (start === -1) return -1;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
    } else if (c === '"') {
      inStr = true;
    } else if (c === '{') {
      depth++;
    } else if (c === '}' && --depth === 0) {
      return i;
    }
  }
  return -1;
}
