// TrueFind opens in Chrome's side panel, next to the YouTube page you're on. If the browser has
// no side panel (or it can't be opened), it falls back to a normal tab.

const APP = chrome.runtime.getURL('app.html');

// Clicking the toolbar icon opens the panel. (When this isn't available, action.onClicked below runs.)
chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

async function openTab(q) {
  const url = q ? `${APP}?q=${encodeURIComponent(q)}` : APP;
  const [existing] = await chrome.tabs.query({ url: `${APP}*` });
  if (existing) {
    // Only reload the tab when there's a new search to run, so nothing in progress is lost.
    await chrome.tabs.update(existing.id, q ? { url, active: true } : { active: true });
    await chrome.windows.update(existing.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url });
  }
}

chrome.action.onClicked.addListener(() => openTab(''));

// The button on youtube.com sends the search-box text here.
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type !== 'open') return;
  const q = msg.q || '';
  const tabId = sender.tab?.id;
  // Open the panel first, straight away: browsers only allow it right after a click.
  const opened = chrome.sidePanel && tabId != null ? chrome.sidePanel.open({ tabId }) : Promise.reject(new Error('no side panel'));
  opened.then(
    () => chrome.storage.local.set({ pendingQuery: { q, t: Date.now() } }), // the panel picks this up
    () => openTab(q)
  );
});
