# TrueFind for YouTube

Describe the video you have in mind, the way you'd tell a friend. Typos and Hinglish are fine:

> that performance of dastaan e om shanti om by some college band, recorded live, not the movie clip

> that video where a guy plays guitar on the street in india and a crowd starts singing along

TrueFind works out what you mean, searches YouTube many different ways (several result pages each,
Shorts included), then checks each promising video:

1. **Looks inside it.** It takes 8 preview frames from across the video and checks what they show
   (band on stage, singer, crowd, movie scene, lyrics on screen, and so on).
2. **Compares meaning, not words.** A small language model scores how close each video's title,
   description, comments and captions are *in meaning* to what you asked for.
3. **Reads the comments and captions**, which often say what the title doesn't. Applause and
   cheering in the captions count as a sign of a real live audience.

It shows only the videos that really match, with evidence such as *"band on stage in 7/8 frames"*.

## Using it

- **From YouTube:** type in YouTube's search bar and click the **🎯 TrueFind** button next to it. TrueFind
  opens in a side panel beside the video page, with your text already filled in.
- **From the toolbar:** click the TrueFind icon (also opens the side panel). "Open in a tab" gives a
  full-width view. Browsers without a side panel open a tab automatically.
- **Filters:** upload date, length, and whether to include Shorts.
- **Not quite right?** Use **＋ More like this** or **✕ Not this** on any result, or type what to
  change in the "Not quite?" box. It searches again using your feedback, and reuses what it already
  checked, so refining is faster than the first search.
- **Recent searches** are kept in this browser, with their top results.
- **Something looks wrong?** Click **Copy a report of this search** and paste it to whoever maintains
  TrueFind. It has no key and no personal data.
- If YouTube changes its pages and a data source stops working, TrueFind says so in a yellow box
  instead of quietly giving worse results.

## Two modes, both free

| | Offline mode (default) | Smart mode (free Gemini key) |
|---|---|---|
| Understands your request | Rules, spelling fixes, YouTube autocomplete | Google Gemini: works out the exact video you mean, even from a vague description |
| Picks what to examine | Meaning match on titles | Gemini shortlists from all results |
| Checks results | Frames + meaning + comments + captions | The same, and Gemini **watches the frames itself** and double-checks every top result |
| Too few good matches | - | Gemini suggests new searches from what the best results have in common |
| Setup | None | 2 minutes, once |
| Leaves your computer | Only YouTube requests | Your request + candidate titles, descriptions and frames go to Google |

**To turn on smart mode:** open *Smart mode* on the TrueFind page, then:

1. Go to https://aistudio.google.com/apikey and sign in with Google.
2. Click **Create API key** and copy it. **No card or billing is needed, so it can't charge anything.**
3. Paste it and click **Save**.

A search makes 3 to 5 Gemini requests, far inside the free daily limit. If the limit is ever reached,
TrueFind says so and carries on in offline mode.

## Completely free

- No payments, no credits. YouTube is read the same way your browser does when you search by hand.
- The on-device models (image AI ~150 MB, meaning model ~23 MB) download once, for free, from Hugging
  Face on the first search. After that the browser keeps them.
- Works in Chrome, Edge and Brave.

## Install

See the top-level `README.md`, or in short: `chrome://extensions` -> turn on **Developer mode** ->
**Load unpacked** -> pick this `extension` folder.

A search takes about 1 minute (a bit longer the first time, while the models download).

## Files

| File | What it does |
|---|---|
| `app.html/css/js` | The search page and the steps it runs in order |
| `content.js/css`, `background.js` | The button on youtube.com, and opening the side panel (or a tab as a fallback) |
| `lib/youtube.js` | YouTube search (pages, Shorts), autocomplete, descriptions, frames, comments, captions, health checks |
| `lib/intent.js` | Offline understanding: what you want, what to avoid, which searches to run |
| `lib/gemini.js` | Smart mode: understanding, shortlisting and judging with your free Gemini key |
| `lib/semantic.js` | Meaning-based matching (all-MiniLM-L6-v2, on device) |
| `lib/vision.js` | Looks at frames inside videos (CLIP image AI, on device) |
| `lib/text.js` | Spelling-tolerant matching (dastaan = dastan = daastan) |
| `lib/score.js` | Text evidence score, with reasons |
| `vendor/` | transformers.js + ONNX runtime (runs the models locally) |
| `rules.json` | Lets the extension read YouTube comments |
