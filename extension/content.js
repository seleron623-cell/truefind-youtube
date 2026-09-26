// Adds a "TrueFind" button next to YouTube's search bar. It opens TrueFind with whatever is
// typed in the search box. YouTube redraws its header as you navigate, so we re-add it if needed.

const ID = 'truefind-button';

function searchText() {
  const input = document.querySelector('input[name="search_query"], input#search');
  return (input && input.value.trim()) || '';
}

function openTrueFind() {
  chrome.runtime.sendMessage({ type: 'open', q: searchText() });
}

function makeButton(floating) {
  const b = document.createElement('button');
  b.id = ID;
  b.type = 'button';
  b.className = floating ? 'truefind-floating' : 'truefind-inline';
  b.title = 'Find it exactly with TrueFind. Uses what you typed in the search box.';
  b.textContent = '🎯 TrueFind';
  b.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    openTrueFind();
  });
  return b;
}

function mount() {
  const existing = document.getElementById(ID);
  const box = document.querySelector('#center, ytd-searchbox, yt-searchbox');
  const home = box && (box.id === 'center' ? box : box.parentElement);
  if (existing && (existing.className === 'truefind-floating') === !home) return;
  existing?.remove();
  if (home) home.append(makeButton(false));
  else if (document.body) document.body.append(makeButton(true));
}

let timer = null;
new MutationObserver(() => {
  clearTimeout(timer);
  timer = setTimeout(mount, 400);
}).observe(document.documentElement, { childList: true, subtree: true });
mount();
