// Service worker: keeps the offscreen engine page alive and relays messages to it.
let creating = null;

async function ensureOffscreen() {
  const existing = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (existing.length) return;
  if (!creating) {
    creating = chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['WORKERS'],
      justification: 'Runs the on-device translation engine in web workers.'
    }).finally(() => { creating = null; });
  }
  await creating;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target === 'offscreen') return false;

  if (msg.type === 'translate' || msg.type === 'status') {
    (async () => {
      await ensureOffscreen();
      const res = await chrome.runtime.sendMessage({ ...msg, target: 'offscreen' });
      sendResponse(res);
    })().catch(err => sendResponse({ error: String(err && err.message || err) }));
    return true;
  }

  return false;
});

chrome.runtime.onInstalled.addListener(async () => {
  const s = await chrome.storage.local.get(['enabled', 'blockedSites']);
  if (s.enabled === undefined) await chrome.storage.local.set({ enabled: true });
  if (!s.blockedSites) await chrome.storage.local.set({ blockedSites: [] });
  ensureOffscreen();
});
chrome.runtime.onStartup.addListener(() => { ensureOffscreen(); });
