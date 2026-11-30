chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.kind === 'probe') {
    chrome.tabs.query({active:true,currentWindow:true}, tabs => respond({
      worker: true, action: typeof chrome.action?.setBadgeText === 'function',
      tabId: tabs[0]?.id ?? null, browserAction: typeof globalThis.browser?.action?.setBadgeText === 'function'
    }));
    return true;
  }
});
if (chrome.action?.setBadgeText) chrome.action.setBadgeText({text:'OK'});
