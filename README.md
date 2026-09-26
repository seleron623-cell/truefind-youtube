# TrueFind for YouTube

A free browser extension for finding the *exact* YouTube video you have in mind. YouTube's search
matches keywords; TrueFind understands what you mean, then actually looks inside the videos.

> "that performance of dastaan e om shanti om by some college band, recorded live, not the movie clip"

It searches YouTube many ways, looks at frames from inside each promising video, reads comments and
captions, and shows only the ones that really match, with evidence like *"band on stage in 7/8 frames"*.

- **100% free.** No accounts, no credits. Everything runs in your browser.
- **Works offline-smart** with on-device models, and gets much sharper if you add a free Gemini key
  (optional, 2 minutes, no card needed).
- Chrome, Edge and Brave.

## Install (2 minutes)

1. Download **`truefind.zip`** (from the Releases page, or ask whoever sent you this) and unzip it
   somewhere it can stay, like your Documents folder. Don't delete the folder afterwards, because the
   browser loads the extension from it.
2. Open `chrome://extensions` (Edge: `edge://extensions`).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the **`extension`** folder inside the unzipped files.
5. Click the puzzle-piece icon in the toolbar and pin **TrueFind**.

Then either click the TrueFind icon (it opens in a side panel next to the page you're on), or search on
YouTube and click the **🎯 TrueFind** button next to YouTube's search bar. Browsers without a side panel
get a normal tab instead.

The first search downloads two small AI models (about 175 MB, once). After that it's about a minute
per search.

## Optional: smart mode (free Gemini key)

1. Go to https://aistudio.google.com/apikey and sign in with Google.
2. **Create API key**, copy it. No card or billing is needed, so it can't charge you anything.
3. In TrueFind, open **Smart mode**, paste it, **Save**.

Gemini then works out what you mean even from a vague description, picks which videos to examine,
looks at the frames itself, and suggests new searches when the first round finds few good matches.
Your key stays in your browser. With a key on, your request and candidate videos' titles,
descriptions and frames are sent to Google.

## Updating

Replace the `extension` folder with the new one, then click the reload icon on TrueFind in
`chrome://extensions`.

## If something looks wrong

Use **Copy a report of this search** at the bottom of the results and send it along. If YouTube
changes its pages, TrueFind shows a yellow warning about which part stopped working.

## For developers

The code is plain JavaScript (no build step) in `extension/`; see `extension/README.md` for the file
map. `./make-zip.sh` builds `truefind.zip`.
