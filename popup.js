const $ = (id) => document.getElementById(id);
let tabId = null;
let host = null;

async function tabMessage(msg) {
  try { return await chrome.tabs.sendMessage(tabId, msg, { frameId: 0 }); } catch (_) { return null; }
}

async function refreshPage() {
  const s = await chrome.storage.local.get(['enabled', 'blockedSites']);
  $('enabled').checked = s.enabled !== false;
  const state = await tabMessage({ type: 'getState' });
  if (!state) {
    $('pageStatus').textContent = 'Not available on this page.';
    $('siteRow').classList.add('hidden');
    $('toggleOriginal').classList.add('hidden');
    $('translateNow').classList.add('hidden');
    return;
  }
  $('siteRow').classList.remove('hidden');
  host = state.host;
  $('host').textContent = host;
  $('site').disabled = !host;
  $('site').checked = !(s.blockedSites || []).includes(host);
  const on = state.settingsOn;
  $('toggleOriginal').classList.toggle('hidden', !(on && state.active));
  $('translateNow').classList.toggle('hidden', !(on && !state.active));
  $('toggleOriginal').textContent = state.showingOriginal ? 'Show English' : 'Show original';
  $('pageStatus').textContent = !on ? 'Translation is off here.'
    : state.active ? (state.showingOriginal ? 'Showing the original page.' : 'This page is translated to English.')
    : 'No Chinese, Japanese or Korean text found.';
}

async function refreshLangs() {
  const res = await chrome.runtime.sendMessage({ type: 'status' }).catch(() => null);
  const box = $('langs');
  box.innerHTML = '';
  const langs = (res && res.langs) || {};
  for (const l of Object.values(langs)) {
    const row = document.createElement('div');
    row.className = 'lang';
    const name = document.createElement('span');
    name.textContent = l.name;
    const st = document.createElement('span');
    st.className = 'state' + (l.loaded ? ' ready' : '');
    st.textContent = l.loaded ? 'Loaded' : 'Loads when needed';
    row.append(name, st);
    box.appendChild(row);
  }
  if (!res) box.textContent = 'Engine is starting…';
}

$('enabled').onchange = async (e) => {
  await chrome.storage.local.set({ enabled: e.target.checked });
  setTimeout(refreshPage, 150);
};
$('site').onchange = async (e) => {
  const s = await chrome.storage.local.get('blockedSites');
  const set = new Set(s.blockedSites || []);
  e.target.checked ? set.delete(host) : set.add(host);
  await chrome.storage.local.set({ blockedSites: [...set] });
  setTimeout(refreshPage, 150);
};
$('toggleOriginal').onclick = async () => { await tabMessage({ type: 'toggleOriginal' }); refreshPage(); };
$('translateNow').onclick = async () => { await tabMessage({ type: 'translateNow' }); setTimeout(refreshPage, 200); };

(async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab && tab.id;
  refreshPage();
  refreshLangs();
})();
