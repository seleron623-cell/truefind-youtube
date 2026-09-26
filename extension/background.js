// Opens the TrueFind page in a tab (reuses it if already open). `q` pre-fills and starts a search.
async function openApp(q) {
  const base = chrome.runtime.getURL('app.html');
  const url = q ? `${base}?q=${encodeURIComponent(q)}` : base;
  const [existing] = await chrome.tabs.query({ url: `${base}*` });
  if (existing) {
    // Only reload the tab when there's a new search to run, so nothing in progress is lost.
    await chrome.tabs.update(existing.id, q ? { url, active: true } : { active: true });
    await chrome.windows.update(existing.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url });
  }
}

chrome.action.onClicked.addListener(() => openApp(''));

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'open') openApp(msg.q || '');
});
